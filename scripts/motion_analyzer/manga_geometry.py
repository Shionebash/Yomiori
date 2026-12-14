"""Panel boundaries in page coordinates. Never erase artwork to create a gutter."""
from __future__ import annotations

import cv2
import numpy as np


def runs(mask):
    return np.flatnonzero(np.diff(np.r_[False, mask, False])).reshape(-1, 2)


def aligned_letters(gray, mask, inverted=False):
    """Require repeated glyph sizes on a row or column before masking large art."""
    ink = gray > 150 if inverted else gray < 145
    _, _, stats, _ = cv2.connectedComponentsWithStats((ink & (mask > 0)).astype(np.uint8))
    x, y, w, h, area = stats[1:].T
    use = ((h >= 6) & (h <= gray.shape[0]*.45) & (w >= 2) & (w <= 1.6*h)
           & (area > 8) & (area > .08*w*h) & (area < .98*w*h))
    if use.sum() < 3:
        return False
    sizes = h[use]
    rows = y[use] + sizes/2
    cols = x[use] + w[use]/2
    for row, col, size in zip(rows, cols, sizes):
        comparable = (sizes >= .70*size) & (sizes <= 1.4*size)
        if ((np.abs(rows-row) < size*.25) & comparable).sum() >= 3:
            return True
        if ((np.abs(cols-col) < size*.25) & comparable).sum() >= 3:
            return True
    return False


def enclosed_text(gray):
    """Protect entire lettered fills, even if their texture precludes animation."""
    height, width = gray.shape
    for inverted, binary in enumerate((gray > 224, gray < 32)):
        _, labels, stats, _ = cv2.connectedComponentsWithStats(binary.astype(np.uint8))
        for label, (x, y, w, h, area) in enumerate(stats[1:], 1):
            x, y, w, h = map(int, (x, y, w, h))
            if (min(w, h) < 35 or area < .36*w*h or w*h > .23*height*width
                    or x == 0 or y == 0 or x+w == width or y+h == height):
                continue
            fill = (labels[y:y+h, x:x+w] == label).astype(np.uint8)
            contours, _ = cv2.findContours(fill, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            core = np.zeros_like(fill)
            cv2.drawContours(core, [max(contours, key=cv2.contourArea)], -1, 255, cv2.FILLED)
            if not aligned_letters(gray[y:y+h, x:x+w], core, inverted):
                continue
            pad = min(4, x, y, width-x-w, height-y-h)
            mask = np.zeros((h+2*pad, w+2*pad), np.uint8)
            cv2.drawContours(mask, [max(contours, key=cv2.contourArea)], -1, 255,
                             cv2.FILLED, offset=(pad, pad))
            yield x-pad, y-pad, cv2.dilate(mask, np.ones((7, 7), np.uint8))


def text_regions(gray):
    """Group adjacent glyphs, including captions/SFX outside enclosed bubbles."""
    height, width = gray.shape
    size = min(width, height)
    glyphs = np.zeros_like(gray)
    for binary in (gray < 90, gray > 214):
        _, labels, stats, _ = cv2.connectedComponentsWithStats(binary.astype(np.uint8))
        _, _, w, h, area = stats.T
        use = ((h >= max(6, size * .009)) & (h <= size * .085) &
               (w >= 2) & (w <= 1.5 * h) & (area >= .10 * w * h) & (area < .88 * w * h))
        use[0] = False
        glyphs[use[labels]] = 255
    gap = max(3, int(size * .009))
    joined = cv2.dilate(glyphs, np.ones((3, gap), np.uint8))
    _, _, stats, _ = cv2.connectedComponentsWithStats(joined)
    for x, y, w, h, _ in stats[1:]:
        if 1.35 * h < w < .52 * width and h < .1 * height:
            roi = glyphs[y:y+h, x:x+w]
            if .12 < roi.mean() / 255 < .70 and cv2.connectedComponents(roi)[0] >= 4:
                yield int(x), int(y), np.full((h, w), 255, np.uint8)


def axis_cut(gray, blocked, margin, dark, vertical=False):
    """Score bands perpendicular to the first axis, excluding protected pixels."""
    n, span = gray.shape
    if n < margin * 2:
        return None
    free = ~blocked
    count = free.sum(axis=1).clip(min=1)
    best = None
    for black in (dark, not dark):
        paper = (gray < 36) if black else (gray > 231)
        ink = (gray > 82) if black else (gray < 174)
        purity = (paper & free).sum(axis=1) / count
        strength = (ink & free).sum(axis=1) / count
        raw = ink.mean(axis=1) if not black else strength
        # An interrupted frame is valid only if enough of the line survives.
        if black:
            # A protruding white balloon can occupy part of a black gutter.
            eligible = (paper.mean(axis=1) >= .80)
        else:
            eligible = ((purity >= .88) & (strength <= .08) & (count >= span * .55)
                        & (paper.mean(axis=1) >= .64))
        for s, e in runs(eligible):
            s, e = int(s), int(e)
            if s < margin or n - e < margin or e - s < 2:
                continue
            a = raw[max(0, s-7):s].max()
            b = raw[e:e+7].max()
            # A light gap in a sky or a character's silhouette is not a frame.
            framed = max(a, b) >= .60 and (min(a, b) >= .28 or max(a, b) >= .84)
            if black:
                # A solid black separator can be embedded in a white-margin page.
                # Require two abrupt edges and reject black narration boxes.
                left = np.mean(np.abs(gray[s].astype(np.int16) - gray[s-4]) > 50)
                right = np.mean(np.abs(gray[e-1].astype(np.int16) - gray[e+3]) > 50)
                if not (8 <= e - s <= .16 * n and min(left, right) >= .32
                        and purity[s:e].mean() >= .83):
                    continue
            elif not framed or (vertical and min(a, b) < .4) or (black != dark and min(a, b) < .55):
                continue
            score = min(e-s, span * .055) * (1 + min(a, b)) * purity[s:e].mean()
            if best is None or score > best[0]:
                best = (score, (s + e) // 2)

    # A single shared rule must meet another frame at both ends.
    ink = (gray > 180) if dark else (gray < 75)
    for s, e in runs((ink & free).mean(axis=1) > .94):
        s, e = int(s), int(e)
        if s < margin or n - e < margin or e-s > 6:
            continue
        near = ink[s-12:e+12]
        if (near.mean() < .45 and near[:, :12].mean(axis=0).max() > .78
                and near[:, -12:].mean(axis=0).max() > .78):
            if best is None:
                best = (2., (s+e)//2)
    return best


def partition(gray, blocked, box, dark, depth=0):
    x, y, r, b = box
    w, h = r-x, b-y
    if depth >= 8 or min(w, h) < 42:
        return [box]
    # Scale minima to the current block, with a floor against isolated specks.
    mw, mh = max(32, int(w * .065)), max(32, int(h * .055))
    roi, guard = gray[y:b, x:r], blocked[y:b, x:r]
    row = axis_cut(roi, guard, mh, dark)
    col = axis_cut(roi.T, guard.T, mw, dark, vertical=True)
    if not row and not col:
        return [box]
    if row and (not col or row[0] >= col[0] * .75):
        mid = y + row[1]
        children = [(x, y, r, mid), (x, mid, r, b)]
    else:
        mid = x + col[1]
        children = [(mid, y, r, b), (x, y, mid, b)]
    if any(gray[t:v, l:u].std() < 6 for l, t, u, v in children):
        return [box]
    return [child for part in children for child in partition(gray, blocked, part, dark, depth+1)]


def diagonal(gray, blocked):
    """Find a slanted strip between paired long frame segments, in either direction."""
    if min(gray.shape) < 90:
        return None
    lines = cv2.HoughLinesP(cv2.Canny(gray, 60, 160), 1, np.pi / 360, 45,
                            minLineLength=int(min(gray.shape)*.36), maxLineGap=12)
    if lines is None:
        return None
    best = None
    for flip in (False, True):
        roi = gray.T if flip else gray
        guard = blocked.T if flip else blocked
        h, w = roi.shape
        candidates = []
        for x, y, r, b in lines.reshape(-1, 4):
            if flip:
                x, y, r, b = y, x, b, r
            if abs(b-y) < h * .40:
                continue
            slope = (r-x) / float(b-y)
            if not .045 < abs(slope) < 1.6:
                continue
            start = x - slope*y
            end = start + slope*(h-1)
            if min(start, end) >= 3 and max(start, end) < w-3:
                candidates.append((start, end))
        rows = np.arange(h)
        for i, (a, b) in enumerate(candidates[:48]):
            for c, d in candidates[:i]:
                width = abs(a-c)
                if not 5 <= width < w*.13 or abs((a-c)-(b-d)) > max(3, width*.2):
                    continue
                center = np.linspace((a+c)/2, (b+d)/2, h).round().astype(int)
                if not .11 < center.mean()/w < .89:
                    continue
                half = max(1, int(min(width, abs(b-d))*.28))
                sample = np.clip(center[:, None] + np.array([-half, 0, half]), 0, w-1)
                valid = ~guard[rows[:, None], sample].any(axis=1)
                if valid.mean() < .62:
                    continue
                strip = roi[rows[:, None], sample][valid]
                purity = max((strip > 229).mean(), (strip < 36).mean())
                borders = [roi[rows, np.linspace(u,v,h).round().astype(int)] for u,v in [(a,b),(c,d)]]
                contrast = min(np.mean(np.abs(edge[valid].astype(float)-strip[:, 1]) > 55)
                               for edge in borders)
                if purity < .94 or contrast < .45:
                    continue
                score = purity + contrast
                if best is None or score > best[0]:
                    mask = np.arange(w) < center[:, None]
                    best = score, mask.T if flip else mask
    return best[1] if best else None
