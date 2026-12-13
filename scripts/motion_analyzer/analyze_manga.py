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


@dataclass
class MangaPanel:
    x: int  # page coordinates
    y: int
    w: int
    h: int
    mask: np.ndarray  # uint8 (h, w) 0..255 polygon/region mask
    image_rgb: np.ndarray  # (h, w, 3) RGB crop from page
    bubbles: List[BubbleBox] = field(default_factory=list)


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


def _has_flanking_border(
    ink_fracs: np.ndarray, start_i: int, end_i: int, min_line_frac: float = 0.42
) -> bool:
    """Check if a gutter band [start_i, end_i) has a strong panel border line right next to it."""
    n = len(ink_fracs)
    lo_a = max(0, start_i - 8)
    hi_b = min(n, end_i + 8)
    before = float(np.max(ink_fracs[lo_a:start_i])) if start_i > lo_a else 0.0
    after = float(np.max(ink_fracs[end_i:hi_b])) if hi_b > end_i else 0.0
    return before >= min_line_frac or after >= min_line_frac


def _find_true_gutter_split(
    gmask: np.ndarray,
    ink_mask: np.ndarray,
    axis: int,
    margin_min: int,
    min_pure_run: int,
) -> Optional[Tuple[int, float]]:
    """
    Find the strongest TRUE gutter split along `axis` (0 = horizontal row split, 1 = vertical col split).
    Returns (split_index, score) where split_index is the midpoint of the gutter so NO pixels are lost.
    Never cuts through white artwork inside a panel: requires either ~98.5%+ pure gutter with near-zero ink,
    or >=88% gutter directly flanked by a strong black panel border line.
    """
    reduce_axis = 1 if axis == 0 else 0
    g_fracs = gmask.mean(axis=reduce_axis)
    ink_fracs = ink_mask.mean(axis=reduce_axis)
    n = len(g_fracs)
    if n <= margin_min * 2:
        return None

    # Strictly pure gutter rows/cols (zero/near-zero ink crossing the entire span)
    pure = (g_fracs >= 0.985) & (ink_fracs <= 0.012)
    # Slightly relaxed gutter rows/cols ONLY valid when flanked by a real panel frame line
    relaxed = (g_fracs >= 0.88) & (ink_fracs <= 0.07)

    def scan_runs(cond: np.ndarray, min_run: int, require_border: bool) -> Optional[Tuple[int, float]]:
        padded = np.pad(cond.astype(np.int8), (1, 1), constant_values=0)
        diff = np.diff(padded)
        starts = np.flatnonzero(diff == 1)
        ends = np.flatnonzero(diff == -1)
        best = None
        for s, e in zip(starts, ends):
            s_i, e_i = int(s), int(e)
            if s_i < margin_min or (n - e_i) < margin_min:
                continue
            run_len = e_i - s_i
            if run_len < min_run:
                continue
            has_border = _has_flanking_border(ink_fracs, s_i, e_i)
            if require_border and not has_border:
                continue
            mid = (s_i + e_i) // 2
            # Score prefers clean, wider gutters flanked by real panel borders
            border_bonus = 2.0 if has_border else 1.0
            score = float(run_len) * float(np.mean(g_fracs[s_i:e_i])) * border_bonus
            if best is None or score > best[1]:
                best = (mid, score)
        return best

    # For vertical splits (axis == 1), ALWAYS require a real flanking vertical panel border
    # so empty white space between a character and a speech bubble inside a panel is never split.
    require_v_border = axis == 1
    best_pure = scan_runs(pure, min_pure_run, require_border=require_v_border)
    if best_pure is not None:
        return best_pure
    # Allow thinner (even 2px) or slightly bubble-overlapped gutters ONLY if directly flanked by a panel border
    best_bordered = scan_runs(relaxed, 2, require_border=True)
    if best_bordered is not None:
        return best_bordered

    # Shared full-span panel divider line (0px gutter between two touching framed panels)
    if axis == 0:
        solid_line = ink_fracs >= 0.82
        padded = np.pad(solid_line.astype(np.int8), (1, 1), constant_values=0)
        diff = np.diff(padded)
        starts = np.flatnonzero(diff == 1)
        ends = np.flatnonzero(diff == -1)
        best_div = None
        for s, e in zip(starts, ends):
            s_i, e_i = int(s), int(e)
            run_len = e_i - s_i
            if run_len < 1 or run_len > 10:
                continue
            if s_i < margin_min or (n - e_i) < margin_min:
                continue
            # Ensure both sides are not just solid black fills
            above_ink = float(np.mean(ink_fracs[max(0, s_i - 12) : s_i])) if s_i > 0 else 1.0
            below_ink = float(np.mean(ink_fracs[e_i : min(n, e_i + 12)])) if e_i < n else 1.0
            if above_ink > 0.70 or below_ink > 0.70:
                continue
            mid = (s_i + e_i) // 2
            score = float(np.mean(ink_fracs[s_i:e_i])) * 4.0
            if best_div is None or score > best_div[1]:
                best_div = (mid, score)
        return best_div
    return None


def _xy_cut_lossless(
    gray: np.ndarray,
    is_dark: bool,
    box: Tuple[int, int, int, int],
    page_w: int,
    page_h: int,
    depth: int = 0,
) -> List[Tuple[int, int, int, int]]:
    """
    Recursively partition a page region along TRUE full-span gutters.
    Splits at the exact gutter midpoint so 100% of page pixels are preserved (never drops slices).
    """
    x0, y0, x1, y1 = box
    bw, bh = x1 - x0, y1 - y0
    min_w = max(60, int(page_w * 0.16))
    min_h = max(60, int(page_h * 0.11))
    if depth >= 5 or (bw < min_w * 2 and bh < min_h * 2):
        return [box]

    roi = gray[y0:y1, x0:x1]
    gmask = (_gutter_binary_mask(roi, is_dark) > 0).astype(np.float32)
    ink_mask = _ink_binary_mask(roi, is_dark).astype(np.float32)

    min_gutter_run = max(5, int(min(page_w, page_h) * 0.006))
    h_split = _find_true_gutter_split(gmask, ink_mask, axis=0, margin_min=min_h, min_pure_run=min_gutter_run)
    v_split = _find_true_gutter_split(gmask, ink_mask, axis=1, margin_min=min_w, min_pure_run=min_gutter_run)

    if h_split is None and v_split is None:
        return [box]

    # Prefer horizontal cuts first (matches manga row structure) unless vertical is clearly stronger
    choose_h = h_split is not None and (v_split is None or h_split[1] >= v_split[1] * 0.70)

    if choose_h:
        mid = h_split[0]  # type: ignore[index]
        top_box = (x0, y0, x1, y0 + mid)
        bot_box = (x0, y0 + mid, x1, y1)
        return _xy_cut_lossless(gray, is_dark, top_box, page_w, page_h, depth + 1) + _xy_cut_lossless(
            gray, is_dark, bot_box, page_w, page_h, depth + 1
        )
    else:
        mid = v_split[0]  # type: ignore[index]
        right_box = (x0 + mid, y0, x1, y1)
        left_box = (x0, y0, x0 + mid, y1)
        # RTL: right box first
        return _xy_cut_lossless(gray, is_dark, right_box, page_w, page_h, depth + 1) + _xy_cut_lossless(
            gray, is_dark, left_box, page_w, page_h, depth + 1
        )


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


def detect_manga_panels(page_rgb: np.ndarray, is_dark: bool) -> List[MangaPanel]:
    """
    Lossless 2-stage 2D manga panel detector:
    1. Recursively partition the active page along TRUE full-span gutters at their midpoint
       (never cuts through white space inside open/borderless artwork and never drops pixels).
    2. Inside each partitioned block, check for diagonal/irregular framed panels via
       border flood-fill + Voronoi pixel ownership (only accepted if >= 78% of block ink
       is covered, guaranteeing zero lost artwork).
    """
    ph, pw, _ = page_rgb.shape
    gray = cv2.cvtColor(page_rgb, cv2.COLOR_RGB2GRAY)

    active_box = _trim_outer_page_margins(gray, is_dark)
    stage1_boxes = _xy_cut_lossless(gray, is_dark, active_box, pw, ph)

    detected: List[MangaPanel] = []
    for box in stage1_boxes:
        bx0, by0, bx1, by1 = box
        bw, bh = bx1 - bx0, by1 - by0
        if bw < 20 or bh < 20:
            continue

        # Try Stage 2 diagonal/irregular contour split inside this lossless block
        diag_panels = _try_diagonal_contour_split(page_rgb, gray, is_dark, box, pw, ph)
        if diag_panels:
            detected.extend(diag_panels)
        else:
            crop = page_rgb[by0:by1, bx0:bx1]
            if float(crop.std()) < 8.0:
                continue
            detected.append(
                MangaPanel(
                    x=bx0,
                    y=by0,
                    w=bw,
                    h=bh,
                    mask=np.full((bh, bw), 255, dtype=np.uint8),
                    image_rgb=crop.copy(),
                )
            )

    # Safety fallback: never lose a page
    if not detected:
        detected.append(
            MangaPanel(
                x=0,
                y=0,
                w=pw,
                h=ph,
                mask=np.full((ph, pw), 255, dtype=np.uint8),
                image_rgb=page_rgb.copy(),
            )
        )

    return sort_manga_panels_rtl(detected, ph)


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
            )
        )

    return sort_manga_bubbles_rtl(candidates)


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
    cx = (panel.x + panel.w * 0.5) / float(page_w)
    cy = (panel.y + panel.h * 0.5) / float(page_h)
    ratio_w = panel.w / float(page_w)
    ratio_h = panel.h / float(page_h)

    # If panel is nearly the entire page, stay near 1.0x
    if ratio_w >= 0.85 and ratio_h >= 0.85:
        return 0.5, 0.5, 1.03

    scale_w = 0.80 / max(0.15, ratio_w)
    scale_h = 0.78 / max(0.15, ratio_h)
    scale = float(np.clip(min(scale_w, scale_h), 1.12, 1.85))
    return round(cx, 4), round(cy, 4), round(scale, 3)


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

            # Softly feather polygon alpha edges for clean diagonal seams
            alpha = cv2.GaussianBlur(panel.mask, (3, 3), 0)
            panel_rgba = np.dstack([plate_rgb, alpha])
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
                }
            )
            beats_rel_ms.append(local_cursor + panel_anim_ms + 40)

            if panel.bubbles:
                b_cursor = local_cursor + 440
                for b_idx, b in enumerate(panel.bubbles, start=1):
                    total_bubbles_count += 1
                    b_filename = f"{pg_id}_p{p_idx:02d}_b{b_idx:02d}.webp"
                    b_crop = panel.image_rgb[b.y : b.y + b.h, b.x : b.x + b.w]
                    b_alpha = cv2.GaussianBlur(b.mask, (5, 5), 0)
                    save_webp_rgba(np.dstack([b_crop, b_alpha]), motion_dir / b_filename)

                    text_score = (b.w * b.h * b.text_density) / 13000.0
                    read_ms = int(max(1000, min(2600, 900 + text_score * 850)))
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
                        }
                    )
                    beats_rel_ms.append(b_cursor + 300)
                    b_cursor += read_ms
                local_cursor = b_cursor + 260
            else:
                # Visual hold scaled gently by panel area fraction
                area_frac = (panel.w * panel.h) / float(pw * ph)
                hold_ms = int(max(1350, min(2500, 1250 + area_frac * 1400)))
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
            local_cursor += 1100
        else:
            local_cursor += 450

        page_duration_ms = max(1800, local_cursor)
        start_ms = cursor_ms
        end_ms = cursor_ms + page_duration_ms
        cursor_ms = end_ms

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
                "camera": {
                    "type": "focus-keyframes",
                    "keyframes": keyframes,
                },
                "beats": [start_ms + rel for rel in beats_rel_ms],
                "layers": layers,
            }
        )

        if debug:
            dbg = cv2.cvtColor(page.image_rgb.copy(), cv2.COLOR_RGB2BGR)
            for p_idx, panel in enumerate(page.panels, start=1):
                cv2.rectangle(
                    dbg,
                    (panel.x, panel.y),
                    (panel.x + panel.w, panel.y + panel.h),
                    (60, 220, 100),
                    3,
                )
                cv2.putText(
                    dbg,
                    f"#{p_idx}",
                    (panel.x + 10, min(ph - 12, panel.y + 34)),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    1.0,
                    (40, 200, 80),
                    3,
                    cv2.LINE_AA,
                )
                for b_idx, b in enumerate(panel.bubbles, start=1):
                    bx, by = panel.x + b.x, panel.y + b.y
                    cv2.rectangle(dbg, (bx, by), (bx + b.w, by + b.h), (255, 190, 40), 2)
                    cv2.putText(
                        dbg,
                        f"B{b_idx}",
                        (bx + 4, max(18, by + 18)),
                        cv2.FONT_HERSHEY_SIMPLEX,
                        0.55,
                        (255, 190, 40),
                        2,
                        cv2.LINE_AA,
                    )
            cv2.imwrite(str(debug_dir / f"{pg_id}_debug.jpg"), dbg, [cv2.IMWRITE_JPEG_QUALITY, 82])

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
