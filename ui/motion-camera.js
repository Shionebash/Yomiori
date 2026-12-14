// All times are local to one page/panel. Geometry is in source image pixels.
(() => {
  const clamp = (n, limit) => Math.max(-limit, Math.min(limit, n));
  const full = { cx: 0.5, cy: 0.5, scale: 1 };

  function union(a, b) {
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x,
      h: Math.max(a.y + a.h, b.y + b.h) - y };
  }

  function buildCameraPlan(panel, manga, vw, vh, reduced) {
    const { width, height, layers, durationMs } = panel;
    if (![width, height, durationMs, vw, vh].every(n => Number.isFinite(n) && n > 0)
        || !Array.isArray(layers)) return null;
    const sections = layers.filter(l => l.role === "panel");
    const bubbles = layers.filter(l => l.role === "bubble");
    if (manga && !sections.length) return null;
    for (const l of [...sections, ...bubbles]) {
      if (![l.x, l.y, l.w, l.h, l.enterMs].every(Number.isFinite)
          || l.w <= 0 || l.h <= 0 || l.enterMs < 0 || l.enterMs >= durationMs
          || l.x < 0 || l.y < 0 || l.x + l.w > width || l.y + l.h > height) return null;
    }

    const fit = Math.min(vw / width, vh / height);
    const tall = !manga && panel.camera?.type === "pan-down" && height * vw > width * vh;
    // Avoid whipping across several screens during a single bubble reveal.
    // Silent strips have the entire scene to travel, so can use the full width.
    let base = fit;
    if (tall && bubbles.length) base = Math.min(vw / width, 2 * vh / height);
    else if (tall && !reduced) base = vw / width;
    const frames = [];
    const owners = new Map();
    const add = (at, move, focus) => {
      const prev = frames.at(-1);
      if (prev) prev.move = Math.min(prev.move, at - prev.at);
      frames.push({ at, move: reduced || !prev ? 0 : Math.min(move, durationMs - at), ...focus });
    };
    const capacity = box => 0.84 * Math.min(vw / box.w, vh / box.h) / base;
    const focus = (box, cap) => ({
      cx: (box.x + box.w / 2) / width,
      cy: (box.y + box.h / 2) / height,
      scale: Math.max(fit / base, Math.min(cap, capacity(box))),
    });
    function dialogs(items, initial) {
      let current = initial;
      for (let i = 0; i < items.length;) {
        const first = items[i++];
        if (current && visible(first, current)) continue;
        let box = first;
        while (i < items.length) {
          const next = union(box, items[i]);
          if (capacity(next) < Math.min(current?.scale ?? 1, capacity(box))) break;
          box = next;
          i++;
        }
        current = focus(box, manga ? 2.2 : 1);
        add(first.enterMs, Math.min(280, first.animMs || 280), current);
      }
    }
    function visible(box, view) {
      const { x, y, scale } = transform(view, width * base, height * base, vw, vh);
      const px = (box.x + box.w / 2 - width / 2) * base * scale + x;
      const py = (box.y + box.h / 2 - height / 2) * base * scale + y;
      return Math.abs(px) + box.w * base * scale / 2 <= vw * 0.42
          && Math.abs(py) + box.h * base * scale / 2 <= vh * 0.42;
    }

    if (manga) {
      // The analyzer emits each panel followed by its bubbles, in reading order.
      const groups = new Map();
      let owner;
      for (const layer of layers) {
        if (layer.role === "panel") {
          owner = layer;
          groups.set(owner, []);
        } else if (layer.role === "bubble") {
          if (!owner) return null;
          groups.get(owner).push(layer);
        } else continue;
        owners.set(layer, owner);
      }
      for (const [section, items] of groups) {
        // Bounds describe the artwork in page pixels. Keep the original layer
        // rectangle for drawing and for chapters produced by older analyzers.
        const [x, y, w, h] = Array.isArray(section.focusBounds) ? section.focusBounds : [];
        const valid = [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0
          && x >= section.x && y >= section.y
          && x + w <= section.x + section.w && y + h <= section.y + section.h;
        const target = focus(valid ? { x, y, w, h } : section, 2.2);
        add(section.enterMs, 380, target);
        dialogs(items, target);
      }
      const last = panel.camera?.keyframes?.at(-1);
      if (sections.length > 1 && last?.scale === 1 && last.atMs > frames.at(-1).at) {
        add(last.atMs, 520, full);
        frames.at(-1).overview = true;
      }
    } else if (bubbles.length) {
      const start = tall ? { ...full, cy: 0 } : full;
      if (tall) add(0, 0, start);
      dialogs(bubbles, start);
      if (!frames.length) add(0, 0, full);
      // Reserve tail pan only when enough reading time remains after the last bubble.
      const end = frames.at(-1);
      if (tall && !reduced && durationMs - bubbles.at(-1).enterMs >= 1650
          && transform(end, width * base, height * base, vw, vh).y >
             -(height * base * end.scale - vh) / 2 + 1) {
        add(durationMs - 450, 450, { ...full, cy: 1, scale: end.scale });
      }
    } else {
      const stops = tall && !reduced && Array.isArray(panel.camera?.textStops)
        ? panel.camera.textStops.filter(s => Number.isFinite(s?.atMs) && Number.isFinite(s?.cy)
            && s.atMs > 0 && s.atMs < durationMs && s.cy >= 0 && s.cy <= 1)
        : [];
      // Credits and captions can reach the image edges even without a bubble.
      // Ease up to the fitted size so the motion never crops that text.
      add(0, 0, tall ? { ...full, cy: 0 } : { ...full, scale: reduced ? 1 : 0.96 });
      if (!reduced && stops.length) {
        let prevAt = 0;
        for (const s of stops) {
          if (s.atMs <= prevAt) continue;
          add(prevAt, s.atMs - prevAt, { ...full, cy: s.cy });
          const hold = Number.isFinite(s.holdMs) && s.holdMs > 0 ? s.holdMs : 900;
          prevAt = Math.min(durationMs, s.atMs + hold);
        }
        if (prevAt < durationMs) add(prevAt, durationMs - prevAt, { ...full, cy: 1 });
      } else if (!reduced) {
        add(0, durationMs, tall ? { ...full, cy: 1 } : full);
      }
    }
    if (frames.some((f, i) => i && f.at < frames[i - 1].at)) return null;
    return { frames, owners, sections, width: width * base, height: height * base, vw, vh };
  }

  function transform(view, w, h, vw, vh) {
    const { scale, cx, cy } = view;
    return {
      scale,
      x: clamp((0.5 - cx) * w * scale, Math.max(0, (w * scale - vw) / 2)),
      y: clamp((0.5 - cy) * h * scale, Math.max(0, (h * scale - vh) / 2)),
    };
  }

  function evaluateCamera(plan, ms) {
    const { frames, width, height, vw, vh } = plan;
    let i = frames.length - 1;
    while (i > 0 && frames[i].at > ms) i--;
    const target = frames[i];
    const project = f => transform(f, width, height, vw, vh);
    const result = project(target);
    if (i && ms < target.at + target.move) {
      const start = project(frames[i - 1]);
      const t = (1 - Math.cos(Math.PI * (ms - target.at) / target.move)) / 2;
      for (const key of ["x", "y", "scale"]) result[key] = start[key] + (result[key] - start[key]) * t;
    }
    return result;
  }

  const api = { buildCameraPlan, evaluateCamera };
  if (typeof module !== "undefined") module.exports = api;
  else window.MotionCamera = api;
})();
