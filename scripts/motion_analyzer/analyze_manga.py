#!/usr/bin/env python3
"""
Yomiori Manga Motion Analyzer (Progressive Page Build)
Analyzes a downloaded manga chapter directory (containing content.json + page images),
splits double-page spreads when appropriate, detects 2D panel cuts (including diagonal
cuts via polygon masks), sorts panels and speech bubbles in Japanese RTL reading order,
and writes a progressive page-reveal timeline with smooth camera focus keyframes to
<chapter_dir>/motion/timeline.json.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional, Tuple

import cv2
import numpy as np
import manga_geometry as geometry
from PIL import Image

IMAGE_EXTS = {".webp", ".jpg", ".jpeg", ".png"}


@dataclass
class BubbleBox:
    x: int  # relative to panel crop
    y: int
    w: int
    h: int
    text_density: float
    mask: np.ndarray  # uint8 (h, w) 0..255
    glyph_count: int = 0


@dataclass
class MangaPanel:
    x: int  # page coordinates
    y: int
    w: int
    h: int
    mask: np.ndarray  # uint8 (h, w) 0..255 polygon/region mask
    image_rgb: np.ndarray  # (h, w, 3) RGB crop from page
    bubbles: List[BubbleBox] = field(default_factory=list)
    focus: Optional[Tuple[int, int, int, int]] = None
    method: str = "page"


@dataclass
class MangaPage:
    index: int
    image_rgb: np.ndarray
    bg_color: Tuple[int, int, int]
    is_dark_gutter: bool
    is_spread: bool
    panels: List[MangaPanel] = field(default_factory=list)


def emit_progress(percent: int, message: str) -> None:
    print(f"PROGRESS:{max(0, min(100, int(percent)))}:{message}", flush=True)


def save_webp_rgb(rgb: np.ndarray, out_path: Path, quality: int = 86) -> None:
    Image.fromarray(rgb, mode="RGB").save(out_path, format="WEBP", quality=quality, method=4)


def save_webp_rgba(rgba: np.ndarray, out_path: Path, quality: int = 88) -> None:
    Image.fromarray(rgba, mode="RGBA").save(out_path, format="WEBP", quality=quality, method=4)


def load_chapter_pages(chapter_dir: Path) -> Tuple[str, List[Path]]:
    """Read content.json if available, otherwise fall back to sorted image files."""
    content_json = chapter_dir / "content.json"
    title = chapter_dir.name
    paths: List[Path] = []

    if content_json.exists():
        data = json.loads(content_json.read_text(encoding="utf-8"))
        title = data.get("title") or title
        for fname in data.get("files", []):
            p = chapter_dir / fname
            if p.exists():
                paths.append(p)
    else:
        for p in sorted(chapter_dir.iterdir()):
            if p.is_file() and p.suffix.lower() in IMAGE_EXTS:
                paths.append(p)

    if not paths:
        raise FileNotFoundError(f"No chapter images found in {chapter_dir}")
    return title, paths


def resize_page(im: Image.Image, max_dim: int = 1280) -> np.ndarray:
    rgb = im.convert("RGB")
    w, h = rgb.size
    longest = max(w, h)
    if longest > max_dim:
        scale = max_dim / float(longest)
        nw = max(1, int(round(w * scale)))
        nh = max(1, int(round(h * scale)))
        rgb = rgb.resize((nw, nh), Image.Resampling.LANCZOS)
    return np.asarray(rgb, dtype=np.uint8)


def detect_gutter_style(page_rgb: np.ndarray) -> Tuple[bool, Tuple[int, int, int]]:
    """Detect whether the page uses light (white) or dark (black) gutters."""
    h, w, _ = page_rgb.shape
    bw = max(4, int(min(h, w) * 0.02))
    border_pixels = np.concatenate(
        [
            page_rgb[:bw, :, :].reshape(-1, 3),
            page_rgb[-bw:, :, :].reshape(-1, 3),
            page_rgb[:, :bw, :].reshape(-1, 3),
            page_rgb[:, -bw:, :].reshape(-1, 3),
        ],
        axis=0,
    )
    med_rgb = np.median(border_pixels, axis=0)
    lum = 0.299 * med_rgb[0] + 0.587 * med_rgb[1] + 0.114 * med_rgb[2]
    if lum < 52.0:
        c = (
            int(np.clip(med_rgb[0], 6, 28)),
            int(np.clip(med_rgb[1], 6, 28)),
            int(np.clip(med_rgb[2], 6, 32)),
        )
        return True, c
    c = (
        int(np.clip(med_rgb[0], 238, 255)),
        int(np.clip(med_rgb[1], 238, 255)),
        int(np.clip(med_rgb[2], 238, 255)),
    )
    return False, c


def maybe_split_spread(page_rgb: np.ndarray) -> List[Tuple[np.ndarray, bool]]:
    """
    If a page is wide (w > h * 1.15), check if it has a clean vertical center gutter.
    If so, split into [right_page, left_page] (Japanese RTL order).
    Otherwise keep as a panoramic double-page spread.
    """
    h, w, _ = page_rgb.shape
    if w <= h * 1.15:
        return [(page_rgb, False)]

    gray = cv2.cvtColor(page_rgb, cv2.COLOR_RGB2GRAY)
    is_dark, _ = detect_gutter_style(page_rgb)
    c0 = int(w * 0.46)
    c1 = int(w * 0.54)
    center = gray[:, c0:c1]

    if is_dark:
        gutter_col_frac = np.mean(center <= 30, axis=0)
    else:
        gutter_col_frac = np.mean(center >= 232, axis=0)

    col_std = np.std(center, axis=0)
    best_rel = int(np.argmax(gutter_col_frac - col_std * 0.005))
    if gutter_col_frac[best_rel] >= 0.90 and col_std[best_rel] < 24.0:
        split_x = c0 + best_rel
        right_half = page_rgb[:, split_x:].copy()
        left_half = page_rgb[:, :split_x].copy()
        # RTL: right page first, then left page
        return [(right_half, False), (left_half, False)]

    return [(page_rgb, True)]


def _gutter_binary_mask(gray: np.ndarray, is_dark: bool) -> np.ndarray:
    """Return uint8 mask (255 = pure gutter pixel, 0 = ink/content)."""
    if is_dark:
        return (gray <= 24).astype(np.uint8) * 255
    return (gray >= 240).astype(np.uint8) * 255


def _ink_binary_mask(gray: np.ndarray, is_dark: bool) -> np.ndarray:
    """Return bool mask of definite ink/artwork pixels."""
    if is_dark:
        return gray >= 65
    return gray <= 185


def _trim_outer_page_margins(gray: np.ndarray, is_dark: bool) -> Tuple[int, int, int, int]:
    """Trim only pure outer margins around the page, preserving all artwork & credits."""
    ph, pw = gray.shape
    ink = _ink_binary_mask(gray, is_dark)
    ys = np.flatnonzero(ink.any(axis=1))
    xs = np.flatnonzero(ink.any(axis=0))
    if len(ys) == 0 or len(xs) == 0:
        return 0, 0, pw, ph
    x0 = max(0, int(xs[0]) - 4)
    x1 = min(pw, int(xs[-1]) + 5)
    y0 = max(0, int(ys[0]) - 4)
    y1 = min(ph, int(ys[-1]) + 5)
    return x0, y0, x1, y1


def _try_diagonal_contour_split(
    page_rgb: np.ndarray,
    gray: np.ndarray,
    is_dark: bool,
    box: Tuple[int, int, int, int],
    page_w: int,
    page_h: int,
) -> Optional[List[MangaPanel]]:
    """
    Inside a single lossless Stage-1 block, check if there are >= 2 distinct framed panels
    separated by a diagonal / slanted / irregular gutter.
    Uses Voronoi (distance-transform) pixel ownership so 100% of the block's pixels are
    assigned cleanly with ZERO lost pixels and razor-sharp diagonal seams.
    Returns None if the block is a single panel or open/borderless art.
    """
    x0, y0, x1, y1 = box
    bw, bh = x1 - x0, y1 - y0
    block_area = float(bw * bh)
    if bw < int(page_w * 0.35) or bh < int(page_h * 0.14):
        return None

    roi_gray = gray[y0:y1, x0:x1]
    gutter = _gutter_binary_mask(roi_gray, is_dark)

    # Flood-fill ONLY from the 1px padded border of this block
    padded = cv2.copyMakeBorder(gutter, 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=255)
    ff_mask = np.zeros((bh + 4, bw + 4), dtype=np.uint8)
    cv2.floodFill(padded, ff_mask, (0, 0), 128)
    connected_gutter = (padded[1:-1, 1:-1] == 128).astype(np.uint8) * 255

    panel_regions = cv2.bitwise_not(connected_gutter)
    # Gentle opening to break 1-2px hairline bridges across a diagonal gutter
    k_open = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
    panel_regions = cv2.morphologyEx(panel_regions, cv2.MORPH_OPEN, k_open)

    contours, _ = cv2.findContours(panel_regions, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    min_panel_area = max(block_area * 0.12, float(page_w * page_h) * 0.025)
    min_pw = max(50, int(page_w * 0.14))
    min_ph = max(50, int(page_h * 0.09))

    valid_cnts = []
    for cnt in contours:
        area = cv2.contourArea(cnt)
        if area < min_panel_area:
            continue
        cx, cy, cw, ch = cv2.boundingRect(cnt)
        if cw < min_pw or ch < min_ph:
            continue
        valid_cnts.append(cnt)

    # Need at least 2 substantial framed panels to justify splitting this block
    if len(valid_cnts) < 2:
        return None

    # Safety check: verify the detected contours cover >= 78% of all ink in this block.
    # Open/borderless panels (where flood-fill leaked inside) fail this check and stay intact!
    roi_ink = _ink_binary_mask(roi_gray, is_dark)
    total_ink = int(np.count_nonzero(roi_ink))
    if total_ink < 200:
        return None

    union_mask = np.zeros((bh, bw), dtype=np.uint8)
    core_masks: List[np.ndarray] = []
    for cnt in valid_cnts:
        m = np.zeros((bh, bw), dtype=np.uint8)
        cv2.drawContours(m, [cnt], -1, 255, thickness=cv2.FILLED)
        core_masks.append(m)
        union_mask = cv2.bitwise_or(union_mask, m)

    covered_ink = int(np.count_nonzero(roi_ink & (union_mask > 0)))
    if (covered_ink / float(total_ink)) < 0.78:
        return None

    # Lossless Voronoi partition of the block: every pixel belongs to its nearest panel contour.
    # This preserves protruding speech bubbles and keeps diagonal seams razor-sharp!
    dist_stack = np.stack(
        [
            cv2.distanceTransform((m == 0).astype(np.uint8), cv2.DIST_L2, 3)
            for m in core_masks
        ],
        axis=0,
    )
    owner = np.argmin(dist_stack, axis=0)  # shape: (bh, bw), values 0..K-1

    result: List[MangaPanel] = []
    for idx_k in range(len(valid_cnts)):
        owned = (owner == idx_k).astype(np.uint8) * 255
        ys, xs = np.nonzero(owned)
        if len(ys) == 0:
            continue
        lx0, lx1 = int(xs.min()), int(xs.max()) + 1
        ly0, ly1 = int(ys.min()), int(ys.max()) + 1
        pw_k, ph_k = lx1 - lx0, ly1 - ly0
        if pw_k < min_pw or ph_k < min_ph:
            continue

        px0, py0 = x0 + lx0, y0 + ly0
        crop_rgb = page_rgb[py0 : py0 + ph_k, px0 : px0 + pw_k].copy()
        crop_mask = owned[ly0:ly1, lx0:lx1].copy()
        result.append(
            MangaPanel(
                x=px0,
                y=py0,
                w=pw_k,
                h=ph_k,
                mask=crop_mask,
                image_rgb=crop_rgb,
            )
        )

    return result if len(result) >= 2 else None


def _panel_core_geom(p: MangaPanel) -> Tuple[float, float, float, float, float, float]:
    """
    Compute robust core bounding box (15th-85th percentile of mask pixels) and centroid
    (core_x0, core_y0, core_x1, core_y1, cx, cy) in page coordinates.
    Using core quantiles prevents slanted/diagonal panel corners from causing false
    bounding-box overlap during RTL sorting.
    """
    ys, xs = np.nonzero(p.mask > 127)
    if len(xs) < 16:
        cx = p.x + p.w * 0.5
        cy = p.y + p.h * 0.5
        return (
            p.x + p.w * 0.15,
            p.y + p.h * 0.15,
            p.x + p.w * 0.85,
            p.y + p.h * 0.85,
            cx,
            cy,
        )
    qx0, qx1 = np.percentile(xs, [15, 85])
    qy0, qy1 = np.percentile(ys, [15, 85])
    return (
        p.x + float(qx0),
        p.y + float(qy0),
        p.x + float(qx1),
        p.y + float(qy1),
        p.x + float(xs.mean()),
        p.y + float(ys.mean()),
    )


def sort_manga_panels_rtl(panels: List[MangaPanel], page_h: int) -> List[MangaPanel]:
    """
    Sort manga panels in strict Japanese reading order:
    top row right-to-left, then bottom row right-to-left (with recursive H/V BSP
    using mask core quantiles so diagonal/slanted panels never invert order).
    """
    if len(panels) <= 1:
        return panels

    items = [(p, *_panel_core_geom(p)) for p in panels]

    def _recurse(group: List[Tuple[MangaPanel, float, float, float, float, float, float]]) -> List[MangaPanel]:
        if len(group) <= 1:
            return [it[0] for it in group]

        # 1. Try horizontal partition (upper row group vs lower row group)
        by_y = sorted(group, key=lambda it: (it[2], it[6], -it[5]))
        best_h_split = None
        best_h_gap = -1e9
        for i in range(1, len(by_y)):
            top_g = by_y[:i]
            bot_g = by_y[i:]
            top_max_y = max(it[4] for it in top_g)
            bot_min_y = min(it[2] for it in bot_g)
            min_ref_h = max(
                1.0,
                min(min(it[4] - it[2] for it in top_g), min(it[4] - it[2] for it in bot_g)),
            )
            gap = bot_min_y - top_max_y
            if gap >= -0.05 * min_ref_h and gap > best_h_gap:
                best_h_gap = gap
                best_h_split = i

        if best_h_split is not None:
            return _recurse(by_y[:best_h_split]) + _recurse(by_y[best_h_split:])

        # 2. Try vertical partition (right column group vs left column group — RTL)
        by_x_rtl = sorted(group, key=lambda it: (-it[3], -it[5], it[6]))
        best_v_split = None
        best_v_gap = -1e9
        for i in range(1, len(by_x_rtl)):
            right_g = by_x_rtl[:i]
            left_g = by_x_rtl[i:]
            right_min_x = min(it[1] for it in right_g)
            left_max_x = max(it[3] for it in left_g)
            min_ref_w = max(
                1.0,
                min(min(it[3] - it[1] for it in right_g), min(it[3] - it[1] for it in left_g)),
            )
            gap = right_min_x - left_max_x
            if gap >= -0.05 * min_ref_w and gap > best_v_gap:
                best_v_gap = gap
                best_v_split = i

        if best_v_split is not None:
            return _recurse(by_x_rtl[:best_v_split]) + _recurse(by_x_rtl[best_v_split:])

        # 3. Fallback for interlocking/pinwheel layouts: cluster into overlapping rows
        # (never arbitrary y // band_h buckets), then sort each row strictly RTL by -cx.
        by_cy = sorted(group, key=lambda it: (it[6], -it[5]))
        rows: List[List[Tuple[MangaPanel, float, float, float, float, float, float]]] = []
        row_max_y = -1e9
        for it in by_cy:
            if not rows or it[2] >= row_max_y:
                rows.append([it])
                row_max_y = it[4]
            else:
                rows[-1].append(it)
                row_max_y = max(row_max_y, it[4])

        ordered: List[MangaPanel] = []
        for row in rows:
            row.sort(key=lambda it: (-it[5], it[6]))
            ordered.extend(it[0] for it in row)
        return ordered

    return _recurse(items)


def _materialize(page, labels, methods, protected):
    """Assign each protected shape atomically, then verify the final masks."""
    h, w = labels.shape
    for x, y, shape in protected:
        bh, bw = shape.shape
        roi = labels[y:y+bh, x:x+bw]
        active = shape > 0
        votes = np.bincount(roi[active])
        if len(votes) > 1:
            roi[active] = 1 + votes[1:].argmax()

    panels = []
    coverage = np.zeros_like(labels, dtype=np.uint8)
    for idx, method in enumerate(methods, 1):
        mask = (labels == idx).astype(np.uint8) * 255
        x, y, pw, ph = cv2.boundingRect(mask)
        count = cv2.countNonZero(mask)
        if min(pw, ph) < 24 or count < max(500, h*w*.002) or count < .14*pw*ph:
            return None
        crop = mask[y:y+ph, x:x+pw]
        rgb = page[y:y+ph, x:x+pw]
        if rgb[crop > 0].std() < 5:
            return None
        coverage[y:y+ph, x:x+pw] += (crop > 0)
        # Ignore only empty gutter padding for the camera. Keep all pixels in the layer.
        gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        visible = cv2.Canny(gray, 50, 140) & crop
        fx, fy, fw, fh = cv2.boundingRect(visible)
        if fw < pw*.50 or fh < ph*.50:
            fx, fy, fw, fh = 0, 0, pw, ph
        pad = max(3, int(min(pw, ph)*.025))
        left, top = max(0, fx-pad), max(0, fy-pad)
        focus = (x+left, y+top, min(pw, fx+fw+pad)-left, min(ph, fy+fh+pad)-top)
        panels.append(MangaPanel(x, y, pw, ph, crop.copy(), rgb.copy(), focus=focus, method=method))
    if not panels or np.any(coverage != (labels > 0)):
        return None
    for x, y, shape in protected:
        bh, bw = shape.shape
        owners = labels[y:y+bh, x:x+bw][shape > 0]
        if owners.size and (owners.min() == 0 or owners.min() != owners.max()):
            return None
    return sort_manga_panels_rtl(panels, h)


def detect_manga_panels(page_rgb: np.ndarray, is_dark: bool) -> List[MangaPanel]:
    ph, pw = page_rgb.shape[:2]
    gray = cv2.cvtColor(page_rgb, cv2.COLOR_RGB2GRAY)
    whole = MangaPanel(0, 0, pw, ph, np.full_like(gray, 255), page_rgb)
    # Detect before cutting: a bubble can bridge two otherwise separate frames.
    protected = list(geometry.enclosed_text(gray))
    protected.extend(geometry.text_regions(gray))
    protected.extend((b.x, b.y, b.mask) for b in detect_manga_bubbles(whole))
    guard = np.zeros_like(gray, dtype=bool)
    for x, y, shape in protected:
        h, w = shape.shape
        guard[y:y+h, x:x+w] |= shape > 0

    active = _trim_outer_page_margins(gray, is_dark)
    x0, y0, x1, y1 = active
    # Include protected pixels even when the outer margin is nearly blank.
    if guard.any():
        gx, gy, gw, gh = cv2.boundingRect(guard.astype(np.uint8))
        active = min(x0, gx), min(y0, gy), max(x1, gx+gw), max(y1, gy+gh)
    boxes = geometry.partition(gray, guard, active, is_dark)
    for refine in (True, False):
        labels = np.zeros_like(gray, dtype=np.int32)
        methods = []
        for box in boxes:
            x, y, r, b = box
            roi = labels[y:b, x:r]
            if refine:
                diagonal = geometry.diagonal(gray[y:b, x:r], guard[y:b, x:r])
                if diagonal is not None:
                    roi[:] = len(methods) + 1 + diagonal.astype(np.int32)
                    methods.extend(["diagonal", "diagonal"])
                    continue
                contours = _try_diagonal_contour_split(page_rgb, gray, is_dark, box, pw, ph)
                if contours:
                    for panel in contours:
                        methods.append("contour")
                        dest = labels[panel.y:panel.y+panel.h, panel.x:panel.x+panel.w]
                        dest[panel.mask > 0] = len(methods)
                    continue
            methods.append("axis" if len(boxes) > 1 else "page")
            roi[:] = len(methods)
        x, y, r, b = active
        if (labels[y:b, x:r] == 0).any():
            continue
        panels = _materialize(page_rgb, labels, methods, protected)
        if panels:
            return panels
        if not refine or all(m in ("axis", "page") for m in methods):
            break
    whole.method = "fallback"
    return [whole]


def detect_manga_bubbles(panel: MangaPanel) -> List[BubbleBox]:
    """
    Detect enclosed white speech bubbles with dark text strokes inside a manga panel.
    Sorted in Japanese RTL reading order (top-to-bottom bands, right-to-left).
    """
    rgb = panel.image_rgb
    ph, pw, _ = rgb.shape
    panel_area = float(ph * pw)
    if panel_area < 8000:
        return []

    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    sat = hsv[:, :, 1]

    # Only look inside the panel's polygon mask
    inside_panel = panel.mask > 127
    bright = ((gray >= 238) & (sat <= 16) & inside_panel).astype(np.uint8) * 255

    # Flood-fill from outer border so open white skies/margins touching the panel edge are excluded
    padded_bright = cv2.copyMakeBorder(bright, 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=255)
    ff_mask = np.zeros((ph + 4, pw + 4), dtype=np.uint8)
    cv2.floodFill(padded_bright, ff_mask, (0, 0), 128)
    interior = (padded_bright[1:-1, 1:-1] == 255).astype(np.uint8) * 255

    k_close = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))
    interior = cv2.morphologyEx(interior, cv2.MORPH_CLOSE, k_close)
    k_open = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    interior = cv2.morphologyEx(interior, cv2.MORPH_OPEN, k_open)

    contours, _ = cv2.findContours(interior, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    candidates: List[BubbleBox] = []

    min_area = max(1200.0, panel_area * 0.006)
    max_area = panel_area * 0.40

    for cnt in contours:
        area = cv2.contourArea(cnt)
        if area < min_area or area > max_area:
            continue

        x, y, w, h = cv2.boundingRect(cnt)
        if w < 36 or h < 34:
            continue
        aspect = w / float(h)
        if aspect < 0.18 or aspect > 4.2:
            continue

        hull = cv2.convexHull(cnt)
        hull_area = cv2.contourArea(hull)
        solidity = area / hull_area if hull_area > 0 else 0.0
        if solidity < 0.60:
            continue

        local_mask = np.zeros((h, w), dtype=np.uint8)
        shifted = cnt - np.array([[[x, y]]])
        cv2.drawContours(local_mask, [shifted], -1, 255, thickness=cv2.FILLED)

        k_erode = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
        inner_mask = cv2.erode(local_mask, k_erode)
        inner_bool = inner_mask > 0
        inner_pixels = int(np.count_nonzero(inner_bool))
        if inner_pixels < 320:
            continue

        roi_gray = gray[y : y + h, x : x + w]
        roi_sat = sat[y : y + h, x : x + w]
        roi_rgb = rgb[y : y + h, x : x + w]

        dark_bool = (roi_gray < 145) & inner_bool
        non_dark_bool = (roi_gray >= 145) & inner_bool
        non_dark_count = int(np.count_nonzero(non_dark_bool))
        if non_dark_count < 220:
            continue

        pure_white_count = int(
            np.count_nonzero((roi_gray >= 234) & (roi_sat <= 18) & non_dark_bool)
        )
        if (pure_white_count / float(non_dark_count)) < 0.78:
            continue

        bg_std = float(roi_rgb[non_dark_bool].std())
        if bg_std > 16.0:
            continue

        dark_in_inner = int(np.count_nonzero(dark_bool))
        text_density = dark_in_inner / float(inner_pixels)
        if text_density < 0.015 or text_density > 0.48:
            continue

        dark_bin = dark_bool.astype(np.uint8)
        num_labels, _, stats, _ = cv2.connectedComponentsWithStats(dark_bin, connectivity=8)
        glyph_count = sum(
            1 for lbl in range(1, num_labels) if 5 <= stats[lbl, cv2.CC_STAT_AREA] <= 3200
        )
        if glyph_count < 2:
            continue

        pad = 5
        px0 = max(0, x - pad)
        py0 = max(0, y - pad)
        px1 = min(pw, x + w + pad)
        py1 = min(ph, y + h + pad)
        bw_b, bh_b = px1 - px0, py1 - py0

        padded_mask = np.zeros((bh_b, bw_b), dtype=np.uint8)
        shifted_p = cnt - np.array([[[px0, py0]]])
        cv2.drawContours(padded_mask, [shifted_p], -1, 255, thickness=cv2.FILLED)
        k_dil = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
        padded_mask = cv2.dilate(padded_mask, k_dil)

        candidates.append(
            BubbleBox(
                x=px0,
                y=py0,
                w=bw_b,
                h=bh_b,
                text_density=round(text_density, 4),
                mask=padded_mask,
                glyph_count=glyph_count,
            )
        )

    # Second pass: enclosed dark/inverted speech bubbles (bright text on dark fill)
    dark_fill = ((gray <= 38) & (sat <= 24) & inside_panel).astype(np.uint8) * 255
    padded_dark = cv2.copyMakeBorder(dark_fill, 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=255)
    ff_dark = np.zeros((ph + 4, pw + 4), dtype=np.uint8)
    cv2.floodFill(padded_dark, ff_dark, (0, 0), 128)
    dark_interior = (padded_dark[1:-1, 1:-1] == 255).astype(np.uint8) * 255
    dark_interior = cv2.morphologyEx(dark_interior, cv2.MORPH_CLOSE, k_close)
    dark_interior = cv2.morphologyEx(dark_interior, cv2.MORPH_OPEN, k_open)

    dark_contours, _ = cv2.findContours(dark_interior, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    for cnt in dark_contours:
        area = cv2.contourArea(cnt)
        if area < min_area or area > max_area:
            continue
        x, y, w, h = cv2.boundingRect(cnt)
        if w < 36 or h < 34:
            continue
        aspect = w / float(h)
        if aspect < 0.18 or aspect > 4.2:
            continue
        hull = cv2.convexHull(cnt)
        hull_area = cv2.contourArea(hull)
        solidity = area / hull_area if hull_area > 0 else 0.0
        if solidity < 0.62:
            continue

        local_mask = np.zeros((h, w), dtype=np.uint8)
        shifted = cnt - np.array([[[x, y]]])
        cv2.drawContours(local_mask, [shifted], -1, 255, thickness=cv2.FILLED)
        k_erode = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
        inner_bool = cv2.erode(local_mask, k_erode) > 0
        inner_pixels = int(np.count_nonzero(inner_bool))
        if inner_pixels < 320:
            continue

        roi_gray = gray[y : y + h, x : x + w]
        roi_sat = sat[y : y + h, x : x + w]
        roi_rgb = rgb[y : y + h, x : x + w]

        light_bool = (roi_gray >= 175) & inner_bool
        bg_dark_bool = (roi_gray < 175) & inner_bool
        bg_dark_count = int(np.count_nonzero(bg_dark_bool))
        if bg_dark_count < 220:
            continue

        pure_dark_count = int(
            np.count_nonzero((roi_gray <= 48) & (roi_sat <= 28) & bg_dark_bool)
        )
        if (pure_dark_count / float(bg_dark_count)) < 0.78:
            continue
        if float(roi_rgb[bg_dark_bool].std()) > 18.0:
            continue

        light_in_inner = int(np.count_nonzero(light_bool))
        text_density = light_in_inner / float(inner_pixels)
        if text_density < 0.015 or text_density > 0.45:
            continue

        num_labels, _, stats, _ = cv2.connectedComponentsWithStats(light_bool.astype(np.uint8), connectivity=8)
        glyph_count = sum(
            1 for lbl in range(1, num_labels) if 5 <= stats[lbl, cv2.CC_STAT_AREA] <= 3200
        )
        if glyph_count < 2:
            continue

        pad = 5
        px0 = max(0, x - pad)
        py0 = max(0, y - pad)
        px1 = min(pw, x + w + pad)
        py1 = min(ph, y + h + pad)
        bw_b, bh_b = px1 - px0, py1 - py0

        if any(
            max(0, min(px1, c.x + c.w) - max(px0, c.x))
            * max(0, min(py1, c.y + c.h) - max(py0, c.y))
            / float(max(1, min(bw_b * bh_b, c.w * c.h)))
            >= 0.35
            for c in candidates
        ):
            continue

        padded_mask = np.zeros((bh_b, bw_b), dtype=np.uint8)
        shifted_p = cnt - np.array([[[px0, py0]]])
        cv2.drawContours(padded_mask, [shifted_p], -1, 255, thickness=cv2.FILLED)
        k_dil = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
        padded_mask = cv2.dilate(padded_mask, k_dil)

        candidates.append(
            BubbleBox(
                x=px0,
                y=py0,
                w=bw_b,
                h=bh_b,
                text_density=round(text_density, 4),
                mask=padded_mask,
                glyph_count=glyph_count,
            )
        )

    # A crop can include pixels from the adjacent diagonal panel. Never reveal
    # those pixels as part of the current balloon or inpaint across its boundary.
    valid = []
    for bubble in candidates:
        x, y, w, h = bubble.x, bubble.y, bubble.w, bubble.h
        clipped = cv2.bitwise_and(bubble.mask, panel.mask[y:y+h, x:x+w])
        # Large blank faces and clothing can pass the density check. Preserve the
        # artwork intact if the candidate lacks a line of similarly sized glyphs.
        if bubble.glyph_count >= 8 and w*h > .07*panel_area:
            patch = gray[y:y+h, x:x+w]
            inverted = np.median(patch[clipped > 0]) < 128 if clipped.any() else False
            if not geometry.aligned_letters(patch, clipped, inverted):
                continue
        if cv2.countNonZero(clipped) >= .97 * cv2.countNonZero(bubble.mask):
            bubble.mask = clipped
            valid.append(bubble)
    return sort_manga_bubbles_rtl(valid)


def estimate_residual_text_bonus_ms(panel: MangaPanel) -> int:
    """
    Estimate extra reading hold for text not captured as enclosed bubbles
    (borderless dialogue, narration boxes, floating text) without modifying artwork.
    """
    rgb = panel.image_rgb
    ph, pw, _ = rgb.shape
    if ph * pw < 8000:
        return 0

    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    active = (panel.mask > 127).copy()
    for b in panel.bubbles:
        active[b.y : b.y + b.h, b.x : b.x + b.w] = False

    if int(np.count_nonzero(active)) < 1000:
        return 0

    binary = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 15, 12
    )
    binary[~active] = 0

    num_labels, _, stats, centroids = cv2.connectedComponentsWithStats(binary, connectivity=8)
    cell_counts: dict[Tuple[int, int], int] = {}
    for lbl in range(1, num_labels):
        area = int(stats[lbl, cv2.CC_STAT_AREA])
        w = int(stats[lbl, cv2.CC_STAT_WIDTH])
        h = int(stats[lbl, cv2.CC_STAT_HEIGHT])
        if area < 6 or area > 450 or w < 2 or w > 36 or h < 5 or h > 42:
            continue
        aspect = w / float(h)
        fill = area / float(w * h)
        if aspect < 0.15 or aspect > 4.0 or fill < 0.15 or fill > 0.85:
            continue
        cx, cy = int(centroids[lbl][0]) // 48, int(centroids[lbl][1]) // 48
        cell_counts[(cx, cy)] = cell_counts.get((cx, cy), 0) + 1

    clustered_glyphs = sum(c for c in cell_counts.values() if c >= 4)
    if clustered_glyphs < 10:
        return 0
    return int(min(2600, (clustered_glyphs - 8) * 32))


def sort_manga_bubbles_rtl(bubbles: List[BubbleBox]) -> List[BubbleBox]:
    """
    Sort speech bubbles inside a manga panel in strict Japanese RTL reading order:
    upper row right-to-left, then lower row right-to-left, and right column before
    left column when bubbles overlap vertically (avoiding arbitrary y // N buckets
    that can push an opening right-side bubble to the end).
    """
    if len(bubbles) <= 1:
        return bubbles

    # 1. Find best horizontal split (upper row vs lower row)
    by_y = sorted(bubbles, key=lambda b: (b.y, -(b.x + b.w * 0.5)))
    best_h_split = None
    best_h_gap = -1e9
    best_h_ref = 1.0
    for i in range(1, len(by_y)):
        top_g = by_y[:i]
        bot_g = by_y[i:]
        top_max_y = max(b.y + b.h for b in top_g)
        bot_min_y = min(b.y for b in bot_g)
        min_ref_h = float(max(1, min(min(b.h for b in top_g), min(b.h for b in bot_g))))
        gap = float(bot_min_y - top_max_y)
        if gap >= -0.10 * min_ref_h and gap > best_h_gap:
            best_h_gap = gap
            best_h_split = i
            best_h_ref = min_ref_h

    # 2. Find best vertical split (right column vs left column — RTL)
    by_x_rtl = sorted(bubbles, key=lambda b: (-(b.x + b.w * 0.5), b.y))
    best_v_split = None
    best_v_gap = -1e9
    for i in range(1, len(by_x_rtl)):
        right_g = by_x_rtl[:i]
        left_g = by_x_rtl[i:]
        right_min_x = min(b.x for b in right_g)
        left_max_x = max(b.x + b.w for b in left_g)
        min_ref_w = float(max(1, min(min(b.w for b in right_g), min(b.w for b in left_g))))
        gap = float(right_min_x - left_max_x)
        if gap >= -0.10 * min_ref_w and gap > best_v_gap:
            best_v_gap = gap
            best_v_split = i

    # Prefer horizontal row split when there is clear vertical separation (>= 25% of bubble height),
    # or when no vertical split exists. Otherwise (slightly staggered side-by-side bubbles), split RTL.
    if best_h_split is not None and (best_v_split is None or best_h_gap >= 0.25 * best_h_ref):
        return sort_manga_bubbles_rtl(by_y[:best_h_split]) + sort_manga_bubbles_rtl(by_y[best_h_split:])

    if best_v_split is not None:
        return sort_manga_bubbles_rtl(by_x_rtl[:best_v_split]) + sort_manga_bubbles_rtl(
            by_x_rtl[best_v_split:]
        )

    # 3. Fallback for interlocking clusters: group by vertical overlap, sort each row strictly RTL
    by_cy = sorted(bubbles, key=lambda b: (b.y + b.h * 0.5, -(b.x + b.w * 0.5)))
    rows: List[List[BubbleBox]] = []
    row_max_y = -1e9
    for b in by_cy:
        if not rows or b.y >= row_max_y - 0.15 * b.h:
            rows.append([b])
            row_max_y = float(b.y + b.h)
        else:
            rows[-1].append(b)
            row_max_y = max(row_max_y, float(b.y + b.h))

    ordered: List[BubbleBox] = []
    for row in rows:
        row.sort(key=lambda b: (-(b.x + b.w * 0.5), b.y))
        ordered.extend(row)
    return ordered


def compute_panel_focus(panel: MangaPanel, page_w: int, page_h: int) -> Tuple[float, float, float]:
    """Compute normalized camera focus (cx, cy, scale) so the active panel reads comfortably."""
    x, y, w, h = panel.focus or (panel.x, panel.y, panel.w, panel.h)
    cx = (x + w * 0.5) / float(page_w)
    cy = (y + h * 0.5) / float(page_h)
    ratio_w = w / float(page_w)
    ratio_h = h / float(page_h)

    # If panel is nearly the entire page, stay near 1.0x
    if ratio_w >= 0.85 and ratio_h >= 0.85:
        return 0.5, 0.5, 1.03

    scale_w = 0.80 / max(0.15, ratio_w)
    scale_h = 0.78 / max(0.15, ratio_h)
    scale = float(np.clip(min(scale_w, scale_h), 1.12, 1.85))
    return round(cx, 4), round(cy, 4), round(scale, 3)


def render_diagnostic(page: MangaPage) -> np.ndarray:
    """Show actual mask borders in reading order, focus in cyan, balloons in yellow."""
    image = page.image_rgb.copy()
    palette = [(0, 202, 105), (240, 78, 104), (154, 93, 255), (255, 134, 32)]
    for number, panel in enumerate(page.panels, 1):
        color = palette[(number-1) % len(palette)]
        contours, _ = cv2.findContours(panel.mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        cv2.drawContours(image, contours, -1, color, 5, offset=(panel.x, panel.y))
        if panel.focus:
            x, y, w, h = panel.focus
            cv2.rectangle(image, (x, y), (x+w-1, y+h-1), (0, 191, 255), 1)
        for bubble in panel.bubbles:
            contours, _ = cv2.findContours(bubble.mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            cv2.drawContours(image, contours, -1, (255, 211, 0), 3,
                             offset=(panel.x+bubble.x, panel.y+bubble.y))
        # Locate the label inside the polygon, even for triangular panels.
        dist = cv2.distanceTransform(np.pad(panel.mask, 1), cv2.DIST_L2, 3)
        _, _, _, (cx, cy) = cv2.minMaxLoc(dist)
        pos = (panel.x+cx-1, panel.y+cy-1)
        cv2.circle(image, pos, 20, color, -1)
        cv2.putText(image, str(number), (pos[0]-9*len(str(number)), pos[1]+9),
                    cv2.FONT_HERSHEY_SIMPLEX, .86, (12, 12, 18), 3, cv2.LINE_AA)
    return image


def build_manga_timeline(
    chapter_title: str,
    pages: List[MangaPage],
    motion_dir: Path,
    use_inpaint: bool = True,
    debug: bool = False,
) -> dict:
    """Export progressive page-build assets and timeline.json."""
    if motion_dir.exists():
        shutil.rmtree(motion_dir)
    motion_dir.mkdir(parents=True, exist_ok=True)
    debug_dir = motion_dir / "_debug"
    if debug:
        debug_dir.mkdir(parents=True, exist_ok=True)

    timeline_pages = []
    cursor_ms = 0
    total_pages = max(1, len(pages))
    total_panels_count = 0
    total_bubbles_count = 0

    for pg_idx, page in enumerate(pages):
        pct = 62 + int(((pg_idx + 1) / total_pages) * 35)
        emit_progress(pct, f"Exportando páginas ({pg_idx + 1}/{total_pages})…")

        ph, pw, _ = page.image_rgb.shape
        pg_id = f"pg{page.index:03d}"

        # Clean paper/gutter background plate (solid color matching page margins)
        bg_plate = np.full((ph, pw, 3), page.bg_color, dtype=np.uint8)
        bg_filename = f"{pg_id}_bg.webp"
        save_webp_rgb(bg_plate, motion_dir / bg_filename, quality=80)

        layers = [
            {
                "role": "bg",
                "src": f"motion/{bg_filename}",
                "enterMs": 0,
                "animMs": 240,
                "anim": "fade-in",
                "x": 0,
                "y": 0,
                "w": pw,
                "h": ph,
            }
        ]

        keyframes = []
        beats_rel_ms: List[int] = []
        local_cursor = 140

        for p_idx, panel in enumerate(page.panels, start=1):
            total_panels_count += 1
            p_filename = f"{pg_id}_p{p_idx:02d}.webp"

            # Inpaint bubbles inside panel if requested so bubbles pop in cleanly
            plate_rgb = panel.image_rgb.copy()
            if use_inpaint and panel.bubbles:
                b_mask = np.zeros((panel.h, panel.w), dtype=np.uint8)
                for b in panel.bubbles:
                    b_mask[b.y : b.y + b.h, b.x : b.x + b.w] = np.maximum(
                        b_mask[b.y : b.y + b.h, b.x : b.x + b.w], b.mask
                    )
                plate_bgr = cv2.cvtColor(plate_rgb, cv2.COLOR_RGB2BGR)
                inpainted = cv2.inpaint(plate_bgr, b_mask, inpaintRadius=4, flags=cv2.INPAINT_TELEA)
                plate_rgb = cv2.cvtColor(inpainted, cv2.COLOR_BGR2RGB)

            # Complementary opaque masks avoid translucent seams in the final page.
            panel_rgba = np.dstack([plate_rgb, panel.mask])
            save_webp_rgba(panel_rgba, motion_dir / p_filename)

            cx, cy, scale = compute_panel_focus(panel, pw, ph)
            move_ms = 0 if p_idx == 1 else 440
            keyframes.append(
                {
                    "atMs": local_cursor,
                    "moveMs": move_ms,
                    "cx": cx,
                    "cy": cy,
                    "scale": scale,
                }
            )

            panel_anim_ms = 360
            layers.append(
                {
                    "role": "panel",
                    "src": f"motion/{p_filename}",
                    "enterMs": local_cursor,
                    "animMs": panel_anim_ms,
                    "anim": "panel-reveal",
                    "x": panel.x,
                    "y": panel.y,
                    "w": panel.w,
                    "h": panel.h,
                    "focusBounds": list(panel.focus or (panel.x, panel.y, panel.w, panel.h)),
                    "detection": panel.method,
                }
            )
            beats_rel_ms.append(local_cursor + panel_anim_ms + 40)

            if panel.bubbles:
                b_cursor = local_cursor + 440
                for b_idx, b in enumerate(panel.bubbles, start=1):
                    total_bubbles_count += 1
                    b_filename = f"{pg_id}_p{p_idx:02d}_b{b_idx:02d}.webp"
                    b_crop = panel.image_rgb[b.y : b.y + b.h, b.x : b.x + b.w]
                    b_alpha = cv2.bitwise_and(cv2.GaussianBlur(b.mask, (5, 5), 0),
                                              panel.mask[b.y:b.y+b.h, b.x:b.x+b.w])
                    save_webp_rgba(np.dstack([b_crop, b_alpha]), motion_dir / b_filename)

                    glyph_ms = b.glyph_count * 42
                    area_ms = ((b.w * b.h * b.text_density) / 13000.0) * 750.0
                    read_ms = int(max(1350, min(4800, 1050 + max(glyph_ms, area_ms))))
                    layers.append(
                        {
                            "role": "bubble",
                            "src": f"motion/{b_filename}",
                            "enterMs": b_cursor,
                            "animMs": 280,
                            "anim": "pop",
                            "x": panel.x + b.x,
                            "y": panel.y + b.y,
                            "w": b.w,
                            "h": b.h,
                            "glyphCount": b.glyph_count,
                        }
                    )
                    beats_rel_ms.append(b_cursor + 300)
                    b_cursor += read_ms
                local_cursor = b_cursor + 650
            else:
                # Visual hold scaled gently by panel area fraction + residual undetected text
                area_frac = (panel.w * panel.h) / float(pw * ph)
                residual_bonus = estimate_residual_text_bonus_ms(panel)
                hold_ms = int(max(1600, min(4200, 1450 + area_frac * 1500 + residual_bonus)))
                local_cursor += hold_ms

        # Final zoom-out to full assembled page when page has >= 2 panels
        if len(page.panels) >= 2:
            keyframes.append(
                {
                    "atMs": local_cursor,
                    "moveMs": 520,
                    "cx": 0.5,
                    "cy": 0.5,
                    "scale": 1.0,
                }
            )
            beats_rel_ms.append(local_cursor + 560)
            local_cursor += 1750
        else:
            local_cursor += 1100

        page_duration_ms = max(3200, local_cursor)
        start_ms = cursor_ms
        end_ms = cursor_ms + page_duration_ms
        cursor_ms = end_ms

        diagnostic = render_diagnostic(page)
        diagnostic_file = f"{pg_id}_diagnostic.webp"
        save_webp_rgb(diagnostic, motion_dir / diagnostic_file, quality=80)
        timeline_pages.append(
            {
                "id": pg_id,
                "index": page.index,
                "startMs": start_ms,
                "endMs": end_ms,
                "durationMs": page_duration_ms,
                "width": pw,
                "height": ph,
                "panelSectionCount": len(page.panels),
                "diagnosticSrc": f"motion/{diagnostic_file}",
                "camera": {
                    "type": "focus-keyframes",
                    "keyframes": keyframes,
                },
                "beats": [start_ms + rel for rel in beats_rel_ms],
                "layers": layers,
            }
        )

        if debug:
            Image.fromarray(diagnostic).save(debug_dir / f"{pg_id}_debug.jpg", quality=90)

    canvas_w = max((p.image_rgb.shape[1] for p in pages), default=960)
    timeline = {
        "version": 1,
        "mode": "manga-page",
        "chapterTitle": chapter_title,
        "canvasWidth": canvas_w,
        "totalDurationMs": cursor_ms,
        "panelCount": len(timeline_pages),
        "sectionCount": total_panels_count,
        "bubbleCount": total_bubbles_count,
        "panels": timeline_pages,
    }

    (motion_dir / "timeline.json").write_text(
        json.dumps(timeline, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return timeline


def main() -> int:
    for _stream in (sys.stdout, sys.stderr):
        if hasattr(_stream, "reconfigure"):
            try:
                _stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass
    parser = argparse.ArgumentParser(
        description="Analyze a downloaded Yomiori manga chapter into progressive page-build panels."
    )
    parser.add_argument("chapter_dir", type=Path, help="Path to downloaded chapter folder")
    parser.add_argument(
        "--max-dim", type=int, default=1280, help="Max page longest side in px (default: 1280)"
    )
    parser.add_argument(
        "--no-inpaint",
        action="store_true",
        help="Keep original panel untouched instead of inpainting behind bubbles",
    )
    parser.add_argument(
        "--debug",
        action="store_true",
        help="Write annotated debug page images to motion/_debug/",
    )
    args = parser.parse_args()

    chapter_dir: Path = args.chapter_dir.resolve()
    if not chapter_dir.is_dir():
        print(f"Error: directory not found: {chapter_dir}", file=sys.stderr)
        return 1

    print(f"[1/4] Loading manga pages from {chapter_dir} ...", flush=True)
    emit_progress(5, "Cargando páginas del manga…")
    title, image_paths = load_chapter_pages(chapter_dir)
    print(f"      Chapter: {title} ({len(image_paths)} source images)", flush=True)

    print("[2/4] Normalizing pages & checking spreads ...", flush=True)
    emit_progress(18, f"Preparando {len(image_paths)} páginas…")
    pages: List[MangaPage] = []
    for img_path in image_paths:
        with Image.open(img_path) as im:
            rgb = resize_page(im, max_dim=args.max_dim)
        for sub_rgb, is_spread in maybe_split_spread(rgb):
            is_dark, bg_color = detect_gutter_style(sub_rgb)
            pages.append(
                MangaPage(
                    index=len(pages) + 1,
                    image_rgb=sub_rgb,
                    bg_color=bg_color,
                    is_dark_gutter=is_dark,
                    is_spread=is_spread,
                )
            )

    if not pages:
        print("Error: no pages could be loaded.", file=sys.stderr, flush=True)
        return 2

    print(f"[3/4] Detecting 2D panel cuts & RTL bubbles across {len(pages)} pages ...", flush=True)
    emit_progress(32, f"Detectando viñetas en {len(pages)} páginas…")
    total_sections = 0
    total_bubbles = 0
    for idx_pg, pg in enumerate(pages):
        pg.panels = detect_manga_panels(pg.image_rgb, pg.is_dark_gutter)
        total_sections += len(pg.panels)
        for panel in pg.panels:
            panel.bubbles = detect_manga_bubbles(panel)
            total_bubbles += len(panel.bubbles)
        if idx_pg == 0 or (idx_pg + 1) % 3 == 0 or idx_pg + 1 == len(pages):
            pct = 32 + int(((idx_pg + 1) / len(pages)) * 28)
            emit_progress(pct, f"Analizando página {idx_pg + 1}/{len(pages)}…")

    print(
        f"      Detected {total_sections} panels and {total_bubbles} bubbles across {len(pages)} pages",
        flush=True,
    )

    motion_dir = chapter_dir / "motion"
    print(f"[4/4] Exporting progressive page layers & timeline to {motion_dir} ...", flush=True)
    emit_progress(62, f"Exportando {len(pages)} páginas y {total_sections} viñetas…")
    timeline = build_manga_timeline(
        chapter_title=title,
        pages=pages,
        motion_dir=motion_dir,
        use_inpaint=not args.no_inpaint,
        debug=args.debug,
    )

    dur_sec = timeline["totalDurationMs"] / 1000.0
    emit_progress(
        100,
        f"Listo: {timeline['panelCount']} págs · {timeline['sectionCount']} viñetas · {timeline['bubbleCount']} globos",
    )
    print(
        f"Done! {timeline['panelCount']} pages, {timeline['sectionCount']} panels, "
        f"{timeline['bubbleCount']} bubbles, total duration "
        f"{int(dur_sec // 60):02d}:{int(dur_sec % 60):02d} ({timeline['totalDurationMs']} ms)",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
