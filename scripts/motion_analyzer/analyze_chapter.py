#!/usr/bin/env python3
"""
Yomiori Motion Analyzer (Stage 1)
Analyzes a downloaded webtoon/manhwa chapter directory (containing content.json + page images),
detects panels and speech bubbles, extracts clean panel plates + RGBA bubble layers,
and writes a deterministic timeline manifest to <chapter_dir>/motion/timeline.json.
"""

from __future__ import annotations

import argparse
import json
import math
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
    x: int
    y: int
    w: int
    h: int
    text_density: float
    mask: np.ndarray  # uint8 binary mask (0 or 255) cropped to (h, w)
    glyph_count: int = 0


@dataclass
class PanelItem:
    index: int
    x: int
    y: int
    w: int
    h: int
    image_rgb: np.ndarray
    bubbles: List[BubbleBox] = field(default_factory=list)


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


def stitch_vertical_strip(image_paths: List[Path], max_width: int = 960) -> Tuple[np.ndarray, int]:
    """Load all chapter pages, normalize width, and stitch into one vertical RGB array."""
    pil_images: List[Image.Image] = []
    widths: List[int] = []
    for p in image_paths:
        with Image.open(p) as im:
            rgb = im.convert("RGB")
            widths.append(rgb.width)
            pil_images.append(rgb)

    # Use median width capped at max_width to keep memory/processing lean
    target_w = int(min(max_width, np.median(widths)))
    target_w = max(320, target_w)

    arrays: List[np.ndarray] = []
    for im in pil_images:
        if im.width != target_w:
            new_h = max(1, int(round(im.height * (target_w / im.width))))
            im = im.resize((target_w, new_h), Image.Resampling.LANCZOS)
        arrays.append(np.asarray(im, dtype=np.uint8))

    strip = np.vstack(arrays)
    return strip, target_w


def trim_horizontal_margins(crop: np.ndarray, std_thresh: float = 7.0) -> Tuple[int, int]:
    """Return (x0, x1) trimming uniform left/right sidebars from a panel crop."""
    h, w, _ = crop.shape
    col_std = crop.std(axis=0).mean(axis=1)  # shape: (w,)
    col_diff = np.abs(np.diff(crop.astype(np.int16), axis=1)).mean(axis=(0, 2))
    col_diff = np.pad(col_diff, (1, 0), mode="edge")
    active = (col_std > std_thresh) | (col_diff > 4.0)
    idx = np.flatnonzero(active)
    if len(idx) == 0:
        return 0, w
    x0 = max(0, int(idx[0]) - 2)
    x1 = min(w, int(idx[-1]) + 3)
    if x1 - x0 < int(w * 0.25):
        return 0, w
    return x0, x1


def split_oversized_span(
    strip: np.ndarray, y0: int, y1: int, max_panel_h: int
) -> List[Tuple[int, int]]:
    """If a continuous webtoon scene is extremely tall, softly split at lowest-activity rows."""
    span_h = y1 - y0
    if span_h <= max_panel_h:
        return [(y0, y1)]

    sub = strip[y0:y1]
    gray = cv2.cvtColor(sub, cv2.COLOR_RGB2GRAY)
    # Row visual activity = horizontal gradient magnitude mean
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    row_energy = np.mean(np.abs(gx) + np.abs(gy), axis=1)
    # Smooth row energy
    kernel = np.ones(15, dtype=np.float32) / 15.0
    smooth = np.convolve(row_energy, kernel, mode="same")

    n_parts = int(math.ceil(span_h / max_panel_h))
    cuts = [y0]
    for i in range(1, n_parts):
        ideal = int(span_h * i / n_parts)
        win = int(span_h * 0.12)
        lo = max(120, ideal - win)
        hi = min(span_h - 120, ideal + win)
        if lo >= hi:
            cuts.append(y0 + ideal)
        else:
            best_rel = lo + int(np.argmin(smooth[lo:hi]))
            cuts.append(y0 + best_rel)
    cuts.append(y1)
    return [(cuts[i], cuts[i + 1]) for i in range(len(cuts) - 1)]


def detect_panels(
    strip: np.ndarray,
    gutter_std_thresh: float = 8.5,
    gutter_diff_thresh: float = 6.0,
    min_gutter_px: int = 20,
    min_panel_height: int = 120,
) -> List[PanelItem]:
    """Detect vertical webtoon panels by scanning horizontal low-variance gutter bands."""
    h, w, _ = strip.shape
    # Row-wise color std across width (low for solid white/black/colored gutters)
    row_std = strip.std(axis=1).mean(axis=1)  # shape: (h,)
    # Row-to-row vertical difference (low for uniform bands or gentle fades)
    row_mean = strip.mean(axis=1)  # shape: (h, 3)
    row_diff = np.abs(np.diff(row_mean, axis=0)).mean(axis=1)
    row_diff = np.pad(row_diff, (1, 0), mode="edge")

    is_gutter = (row_std < gutter_std_thresh) & (row_diff < gutter_diff_thresh)

    # Find non-gutter runs
    non_gutter = ~is_gutter
    padded = np.pad(non_gutter.astype(np.int8), (1, 1), constant_values=0)
    changes = np.diff(padded)
    starts = np.flatnonzero(changes == 1)
    ends = np.flatnonzero(changes == -1)

    raw_spans: List[Tuple[int, int]] = []
    for s, e in zip(starts, ends):
        s_i, e_i = int(s), int(e)
        if raw_spans and (s_i - raw_spans[-1][1]) < min_gutter_px:
            # Merge spans separated by a thin uniform band inside a panel
            raw_spans[-1] = (raw_spans[-1][0], e_i)
        else:
            raw_spans.append((s_i, e_i))

    # Expand oversized spans so no panel is endlessly tall
    max_panel_h = int(w * 2.8)
    final_spans: List[Tuple[int, int]] = []
    for y0, y1 in raw_spans:
        if (y1 - y0) < min_panel_height:
            continue
        final_spans.extend(split_oversized_span(strip, y0, y1, max_panel_h))

    panels: List[PanelItem] = []
    for y0, y1 in final_spans:
        crop = strip[y0:y1]
        # Skip near-empty/blank panels
        if float(crop.std()) < 10.0:
            continue
        x0, x1 = trim_horizontal_margins(crop)
        tight = crop[:, x0:x1]
        ph, pw, _ = tight.shape
        if ph < min_panel_height or pw < int(w * 0.2):
            continue
        panels.append(
            PanelItem(
                index=len(panels) + 1,
                x=x0,
                y=y0,
                w=pw,
                h=ph,
                image_rgb=tight.copy(),
            )
        )

    return panels


def detect_bubbles(panel: PanelItem) -> List[BubbleBox]:
    """
    Detect enclosed pure-white/neutral speech bubbles containing dark text strokes inside a panel.
    Returns bubbles sorted in reading order (top-to-bottom, left-to-right).
    """
    rgb = panel.image_rgb
    ph, pw, _ = rgb.shape
    panel_area = float(ph * pw)

    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    sat = hsv[:, :, 1]

    # Pure white / near-white neutral pixels (excludes tinted white clothing & bright art)
    bright = ((gray >= 240) & (sat <= 14)).astype(np.uint8) * 255

    # Flood-fill outer white margins BEFORE closing so thin black bubble outlines stay intact
    # Pad by 1px of white so all 4 edges connect to a single flood seed at (0, 0)
    padded_bright = cv2.copyMakeBorder(bright, 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=255)
    ff_mask = np.zeros((ph + 4, pw + 4), dtype=np.uint8)
    cv2.floodFill(padded_bright, ff_mask, (0, 0), 128)
    interior = (padded_bright[1:-1, 1:-1] == 255).astype(np.uint8) * 255

    # Close internal text holes inside each protected bubble region
    k_close = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))
    interior = cv2.morphologyEx(interior, cv2.MORPH_CLOSE, k_close)
    k_open = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    interior = cv2.morphologyEx(interior, cv2.MORPH_OPEN, k_open)

    contours, _ = cv2.findContours(interior, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    candidates: List[BubbleBox] = []

    min_area = max(1800.0, panel_area * 0.004)
    max_area = panel_area * 0.36

    for cnt in contours:
        area = cv2.contourArea(cnt)
        if area < min_area or area > max_area:
            continue

        x, y, w, h = cv2.boundingRect(cnt)
        if w < 52 or h < 34:
            continue
        aspect = w / float(h)
        if aspect < 0.25 or aspect > 5.0:
            continue

        hull = cv2.convexHull(cnt)
        hull_area = cv2.contourArea(hull)
        solidity = area / hull_area if hull_area > 0 else 0.0
        if solidity < 0.62:
            continue

        local_mask = np.zeros((h, w), dtype=np.uint8)
        shifted = cnt - np.array([[[x, y]]])
        cv2.drawContours(local_mask, [shifted], -1, 255, thickness=cv2.FILLED)

        # Erode slightly to inspect only the interior (exclude black bubble border)
        k_erode = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
        inner_mask = cv2.erode(local_mask, k_erode)
        inner_bool = inner_mask > 0
        inner_pixels = int(np.count_nonzero(inner_bool))
        if inner_pixels < 450:
            continue

        roi_gray = gray[y : y + h, x : x + w]
        roi_sat = sat[y : y + h, x : x + w]
        roi_rgb = rgb[y : y + h, x : x + w]

        # Check pure-white uniformity of non-text pixels inside the bubble
        dark_bool = (roi_gray < 140) & inner_bool
        non_dark_bool = (roi_gray >= 140) & inner_bool
        non_dark_count = int(np.count_nonzero(non_dark_bool))
        if non_dark_count < 300:
            continue

        pure_white_count = int(np.count_nonzero((roi_gray >= 238) & (roi_sat <= 16) & non_dark_bool))
        white_purity = pure_white_count / float(non_dark_count)
        if white_purity < 0.80:
            continue

        # Background color std among non-dark pixels must be very low (flat bubble fill, not shaded cloth)
        bg_std = float(roi_rgb[non_dark_bool].std())
        if bg_std > 14.0:
            continue

        dark_in_inner = int(np.count_nonzero(dark_bool))
        text_density = dark_in_inner / float(inner_pixels)
        if text_density < 0.012 or text_density > 0.45:
            continue

        # Verify there are >= 2 glyph-sized dark stroke components (catches "?!", "No", etc.)
        dark_bin = dark_bool.astype(np.uint8)
        num_labels, _, stats, _ = cv2.connectedComponentsWithStats(dark_bin, connectivity=8)
        glyph_count = sum(
            1 for lbl in range(1, num_labels) if 6 <= stats[lbl, cv2.CC_STAT_AREA] <= 3500
        )
        if glyph_count < 2:
            continue

        # Pad bounding box slightly so we capture the bubble outline cleanly
        pad = 6
        px0 = max(0, x - pad)
        py0 = max(0, y - pad)
        px1 = min(pw, x + w + pad)
        py1 = min(ph, y + h + pad)
        pw_b, ph_b = px1 - px0, py1 - py0

        padded_mask = np.zeros((ph_b, pw_b), dtype=np.uint8)
        shifted_p = cnt - np.array([[[px0, py0]]])
        cv2.drawContours(padded_mask, [shifted_p], -1, 255, thickness=cv2.FILLED)
        k_dil = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
        padded_mask = cv2.dilate(padded_mask, k_dil)

        candidates.append(
            BubbleBox(
                x=px0,
                y=py0,
                w=pw_b,
                h=ph_b,
                text_density=round(text_density, 4),
                mask=padded_mask,
                glyph_count=glyph_count,
            )
        )

    # Second pass: enclosed dark/inverted speech bubbles (bright text on dark fill)
    dark_fill = ((gray <= 38) & (sat <= 24)).astype(np.uint8) * 255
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
        if w < 52 or h < 34:
            continue
        aspect = w / float(h)
        if aspect < 0.25 or aspect > 5.0:
            continue
        hull = cv2.convexHull(cnt)
        hull_area = cv2.contourArea(hull)
        solidity = area / hull_area if hull_area > 0 else 0.0
        if solidity < 0.62:
            continue

        local_mask = np.zeros((h, w), dtype=np.uint8)
        shifted = cnt - np.array([[[x, y]]])
        cv2.drawContours(local_mask, [shifted], -1, 255, thickness=cv2.FILLED)
        k_erode = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
        inner_bool = cv2.erode(local_mask, k_erode) > 0
        inner_pixels = int(np.count_nonzero(inner_bool))
        if inner_pixels < 450:
            continue

        roi_gray = gray[y : y + h, x : x + w]
        roi_sat = sat[y : y + h, x : x + w]
        roi_rgb = rgb[y : y + h, x : x + w]

        light_bool = (roi_gray >= 175) & inner_bool
        bg_dark_bool = (roi_gray < 175) & inner_bool
        bg_dark_count = int(np.count_nonzero(bg_dark_bool))
        if bg_dark_count < 300:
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
        if text_density < 0.012 or text_density > 0.45:
            continue

        num_labels, _, stats, _ = cv2.connectedComponentsWithStats(light_bool.astype(np.uint8), connectivity=8)
        glyph_count = sum(
            1 for lbl in range(1, num_labels) if 6 <= stats[lbl, cv2.CC_STAT_AREA] <= 3500
        )
        if glyph_count < 2:
            continue

        pad = 6
        px0 = max(0, x - pad)
        py0 = max(0, y - pad)
        px1 = min(pw, x + w + pad)
        py1 = min(ph, y + h + pad)
        pw_b, ph_b = px1 - px0, py1 - py0

        if any(
            max(0, min(px1, c.x + c.w) - max(px0, c.x))
            * max(0, min(py1, c.y + c.h) - max(py0, c.y))
            / float(max(1, min(pw_b * ph_b, c.w * c.h)))
            >= 0.35
            for c in candidates
        ):
            continue

        padded_mask = np.zeros((ph_b, pw_b), dtype=np.uint8)
        shifted_p = cnt - np.array([[[px0, py0]]])
        cv2.drawContours(padded_mask, [shifted_p], -1, 255, thickness=cv2.FILLED)
        k_dil = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
        padded_mask = cv2.dilate(padded_mask, k_dil)

        candidates.append(
            BubbleBox(
                x=px0,
                y=py0,
                w=pw_b,
                h=ph_b,
                text_density=round(text_density, 4),
                mask=padded_mask,
                glyph_count=glyph_count,
            )
        )

    # Sort bubbles in natural reading order: top-to-bottom bands, left-to-right within band
    candidates.sort(key=lambda b: (b.y // 90, b.x))
    return candidates


def detect_residual_text_stops(panel: PanelItem, base_hold_ms: int) -> Tuple[int, List[dict]]:
    """
    Detect clustered text-like strokes outside detected bubbles.
    Returns (bonus_hold_ms, text_stops) where text_stops gives vertical pause points
    for tall pan-down panels that had no enclosed speech bubbles.
    """
    rgb = panel.image_rgb
    ph, pw, _ = rgb.shape
    if ph * pw < 10000:
        return 0, []

    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    binary = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 15, 12
    )
    for b in panel.bubbles:
        binary[b.y : b.y + b.h, b.x : b.x + b.w] = 0

    num_labels, _, stats, centroids = cv2.connectedComponentsWithStats(binary, connectivity=8)
    cell_counts: dict[Tuple[int, int], int] = {}
    glyph_ys: List[Tuple[int, Tuple[int, int]]] = []

    for lbl in range(1, num_labels):
        area = int(stats[lbl, cv2.CC_STAT_AREA])
        w = int(stats[lbl, cv2.CC_STAT_WIDTH])
        h = int(stats[lbl, cv2.CC_STAT_HEIGHT])
        if area < 6 or area > 450 or w < 2 or w > 38 or h < 5 or h > 44:
            continue
        aspect = w / float(h)
        fill = area / float(w * h)
        if aspect < 0.15 or aspect > 4.0 or fill < 0.15 or fill > 0.85:
            continue
        cell = (int(centroids[lbl][0]) // 48, int(centroids[lbl][1]) // 48)
        cell_counts[cell] = cell_counts.get(cell, 0) + 1
        glyph_ys.append((int(centroids[lbl][1]), cell))

    valid_cells = {cell for cell, cnt in cell_counts.items() if cnt >= 4}
    clustered_ys = [y for y, cell in glyph_ys if cell in valid_cells]
    clustered_total = len(clustered_ys)
    if clustered_total < 10:
        return 0, []

    bonus_ms = int(min(2400, (clustered_total - 8) * 32))
    if panel.bubbles or (ph / float(pw)) < 1.45:
        return bonus_ms, []

    # Group clustered glyphs into vertical reading bands for pan-down stops
    band_h = max(220, ph // 6)
    n_bands = max(1, (ph + band_h - 1) // band_h)
    band_ys: List[List[int]] = [[] for _ in range(n_bands)]
    for y in clustered_ys:
        band_ys[min(n_bands - 1, y // band_h)].append(y)

    raw_stops: List[Tuple[float, int]] = []
    idx = 0
    while idx < n_bands:
        if len(band_ys[idx]) >= 10:
            merged = list(band_ys[idx])
            while idx + 1 < n_bands and len(band_ys[idx + 1]) >= 10:
                idx += 1
                merged.extend(band_ys[idx])
            cy = float(np.median(merged)) / float(ph)
            cy = max(0.12, min(0.88, cy))
            raw_stops.append((cy, len(merged)))
        idx += 1

    if not raw_stops:
        return bonus_ms, []

    # Keep up to 3 strongest stops in vertical reading order
    if len(raw_stops) > 3:
        top3 = sorted(raw_stops, key=lambda s: -s[1])[:3]
        raw_stops = sorted(top3, key=lambda s: s[0])

    total_ms = base_hold_ms + bonus_ms
    stops: List[dict] = []
    cursor = 0
    for cy, gcount in raw_stops:
        hold_ms = int(max(950, min(1800, 650 + gcount * 28)))
        ideal_at = int(cy * (total_ms - hold_ms))
        at_ms = max(cursor + 320, min(total_ms - hold_ms - 260, ideal_at))
        if at_ms + hold_ms >= total_ms - 200:
            break
        stops.append({"atMs": at_ms, "holdMs": hold_ms, "cy": round(cy, 4)})
        cursor = at_ms + hold_ms

    return bonus_ms, stops


def emit_progress(percent: int, message: str) -> None:
    print(f"PROGRESS:{max(0, min(100, int(percent)))}:{message}", flush=True)


def save_webp_rgb(rgb: np.ndarray, out_path: Path, quality: int = 88) -> None:
    Image.fromarray(rgb, mode="RGB").save(out_path, format="WEBP", quality=quality, method=4)


def save_webp_rgba(rgba: np.ndarray, out_path: Path, quality: int = 90) -> None:
    Image.fromarray(rgba, mode="RGBA").save(out_path, format="WEBP", quality=quality, method=4)


def build_panel_assets_and_timeline(
    chapter_title: str,
    canvas_width: int,
    panels: List[PanelItem],
    motion_dir: Path,
    use_inpaint: bool = True,
    debug: bool = False,
) -> dict:
    """Export panel/bubble layers and compute deterministic millisecond timeline."""
    if motion_dir.exists():
        shutil.rmtree(motion_dir)
    motion_dir.mkdir(parents=True, exist_ok=True)
    debug_dir = motion_dir / "_debug"
    if debug:
        debug_dir.mkdir(parents=True, exist_ok=True)

    timeline_panels = []
    cursor_ms = 0
    total_panels = max(1, len(panels))

    for idx_i, panel in enumerate(panels):
        if idx_i == 0 or (idx_i + 1) % 10 == 0 or idx_i + 1 == total_panels:
            pct = 62 + int(((idx_i + 1) / total_panels) * 35)
            emit_progress(pct, f"Exportando paneles ({idx_i + 1}/{total_panels})…")
        pid = f"p{panel.index:03d}"
        ph, pw, _ = panel.image_rgb.shape
        aspect_h_w = ph / float(pw)

        # Choose camera motion based on panel geometry
        if aspect_h_w >= 1.45:
            camera = {"type": "pan-down", "fromScale": 1.0, "toScale": 1.04}
            base_hold_ms = int(min(5200, max(2600, aspect_h_w * 1500)))
        elif panel.index % 2 == 0:
            camera = {"type": "ken-burns-in", "fromScale": 1.0, "toScale": 1.06}
            base_hold_ms = 2400
        else:
            camera = {"type": "ken-burns-out", "fromScale": 1.05, "toScale": 1.0}
            base_hold_ms = 2400

        if not panel.bubbles:
            residual_bonus, text_stops = detect_residual_text_stops(panel, base_hold_ms)
            base_hold_ms += residual_bonus
            if text_stops:
                camera["textStops"] = text_stops

        # Prepare clean background plate (inpaint bubble regions if requested)
        bg_rgb = panel.image_rgb.copy()
        if use_inpaint and panel.bubbles:
            full_mask = np.zeros((ph, pw), dtype=np.uint8)
            for b in panel.bubbles:
                full_mask[b.y : b.y + b.h, b.x : b.x + b.w] = np.maximum(
                    full_mask[b.y : b.y + b.h, b.x : b.x + b.w], b.mask
                )
            bg_bgr = cv2.cvtColor(bg_rgb, cv2.COLOR_RGB2BGR)
            inpainted_bgr = cv2.inpaint(bg_bgr, full_mask, inpaintRadius=5, flags=cv2.INPAINT_TELEA)
            bg_rgb = cv2.cvtColor(inpainted_bgr, cv2.COLOR_BGR2RGB)

        bg_filename = f"{pid}_bg.webp"
        save_webp_rgb(bg_rgb, motion_dir / bg_filename)

        layers = [
            {
                "role": "bg",
                "src": f"motion/{bg_filename}",
                "enterMs": 0,
                "animMs": 480,
                "anim": "fade-up" if panel.index > 1 else "fade-in",
                "x": 0,
                "y": 0,
                "w": pw,
                "h": ph,
            }
        ]

        # Extract RGBA bubble layers & compute reading beats
        beats_rel_ms = [520]  # Beat 0: panel settled
        bubble_cursor = 600
        for b_idx, b in enumerate(panel.bubbles, start=1):
            b_filename = f"{pid}_b{b_idx:02d}.webp"
            crop_rgb = panel.image_rgb[b.y : b.y + b.h, b.x : b.x + b.w]
            # Feather mask edges slightly for clean compositing
            alpha = cv2.GaussianBlur(b.mask, (5, 5), 0)
            rgba = np.dstack([crop_rgb, alpha])
            save_webp_rgba(rgba, motion_dir / b_filename)

            # Estimate reading hold from glyph count and ink area
            glyph_ms = b.glyph_count * 42
            area_ms = ((b.w * b.h * b.text_density) / 14000.0) * 750.0
            read_ms = int(max(1350, min(4800, 1050 + max(glyph_ms, area_ms))))

            layers.append(
                {
                    "role": "bubble",
                    "src": f"motion/{b_filename}",
                    "enterMs": bubble_cursor,
                    "animMs": 320,
                    "anim": "pop",
                    "x": b.x,
                    "y": b.y,
                    "w": b.w,
                    "h": b.h,
                    "glyphCount": b.glyph_count,
                }
            )
            beats_rel_ms.append(bubble_cursor + 340)
            bubble_cursor += read_ms

        panel_duration_ms = max(base_hold_ms, bubble_cursor + 850 if panel.bubbles else base_hold_ms)
        start_ms = cursor_ms
        end_ms = cursor_ms + panel_duration_ms
        cursor_ms = end_ms

        timeline_panels.append(
            {
                "id": pid,
                "index": panel.index,
                "startMs": start_ms,
                "endMs": end_ms,
                "durationMs": panel_duration_ms,
                "width": pw,
                "height": ph,
                "camera": camera,
                "beats": [start_ms + rel for rel in beats_rel_ms],
                "layers": layers,
            }
        )

        if debug:
            dbg = cv2.cvtColor(panel.image_rgb.copy(), cv2.COLOR_RGB2BGR)
            cv2.rectangle(dbg, (2, 2), (pw - 3, ph - 3), (80, 220, 100), 3)
            cv2.putText(
                dbg,
                f"P{panel.index:02d} ({pw}x{ph}) {camera['type']}",
                (12, 30),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.7,
                (80, 220, 100),
                2,
                cv2.LINE_AA,
            )
            for b_idx, b in enumerate(panel.bubbles, start=1):
                cv2.rectangle(dbg, (b.x, b.y), (b.x + b.w, b.y + b.h), (255, 220, 40), 2)
                cv2.putText(
                    dbg,
                    f"B{b_idx}",
                    (b.x + 4, max(20, b.y + 20)),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.6,
                    (255, 220, 40),
                    2,
                    cv2.LINE_AA,
                )
            cv2.imwrite(str(debug_dir / f"{pid}_debug.jpg"), dbg, [cv2.IMWRITE_JPEG_QUALITY, 82])

    timeline = {
        "version": 1,
        "chapterTitle": chapter_title,
        "canvasWidth": canvas_width,
        "totalDurationMs": cursor_ms,
        "panelCount": len(timeline_panels),
        "bubbleCount": sum(len(p.bubbles) for p in panels),
        "panels": timeline_panels,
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
        description="Analyze a downloaded Yomiori manhwa chapter into animated panels & bubbles."
    )
    parser.add_argument("chapter_dir", type=Path, help="Path to downloaded chapter folder")
    parser.add_argument(
        "--max-width", type=int, default=960, help="Max normalized strip width (default: 960)"
    )
    parser.add_argument(
        "--no-inpaint",
        action="store_true",
        help="Keep original panel untouched instead of inpainting behind bubbles",
    )
    parser.add_argument(
        "--debug",
        action="store_true",
        help="Write annotated debug panel images to motion/_debug/",
    )
    args = parser.parse_args()

    chapter_dir: Path = args.chapter_dir.resolve()
    if not chapter_dir.is_dir():
        print(f"Error: directory not found: {chapter_dir}", file=sys.stderr)
        return 1

    print(f"[1/4] Loading pages from {chapter_dir} ...", flush=True)
    emit_progress(5, "Cargando páginas del capítulo…")
    title, image_paths = load_chapter_pages(chapter_dir)
    print(f"      Chapter: {title} ({len(image_paths)} pages)", flush=True)

    print("[2/4] Stitching vertical webtoon strip ...", flush=True)
    emit_progress(20, f"Uniendo {len(image_paths)} páginas verticales…")
    strip, canvas_w = stitch_vertical_strip(image_paths, max_width=args.max_width)
    print(f"      Stitched strip size: {strip.shape[1]}x{strip.shape[0]} px", flush=True)

    print("[3/4] Detecting panels and speech bubbles ...", flush=True)
    emit_progress(40, "Detectando paneles y globos de diálogo…")
    panels = detect_panels(strip)
    total_bubbles = 0
    for idx_p, p in enumerate(panels):
        p.bubbles = detect_bubbles(p)
        total_bubbles += len(p.bubbles)
        if panels and ((idx_p + 1) % 25 == 0 or idx_p + 1 == len(panels)):
            pct = 42 + int(((idx_p + 1) / len(panels)) * 18)
            emit_progress(pct, f"Analizando globos ({idx_p + 1}/{len(panels)} paneles)…")
    print(f"      Detected {len(panels)} panels and {total_bubbles} speech bubbles", flush=True)

    if not panels:
        print("Error: no panels were detected.", file=sys.stderr, flush=True)
        return 2

    motion_dir = chapter_dir / "motion"
    print(f"[4/4] Exporting layers & timeline to {motion_dir} ...", flush=True)
    emit_progress(62, f"Exportando {len(panels)} paneles y {total_bubbles} globos…")
    timeline = build_panel_assets_and_timeline(
        chapter_title=title,
        canvas_width=canvas_w,
        panels=panels,
        motion_dir=motion_dir,
        use_inpaint=not args.no_inpaint,
        debug=args.debug,
    )

    dur_sec = timeline["totalDurationMs"] / 1000.0
    emit_progress(100, f"Listo: {timeline['panelCount']} paneles y {timeline['bubbleCount']} globos")
    print(
        f"Done! {timeline['panelCount']} panels, {timeline['bubbleCount']} bubbles, "
        f"total duration {int(dur_sec // 60):02d}:{int(dur_sec % 60):02d} ({timeline['totalDurationMs']} ms)",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
