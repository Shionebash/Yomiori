(() => {
  const progress = (ms, duration) => Math.min(1, Math.max(0, ms / duration));
  const smooth = t => t * t * (3 - 2 * t);

  function brightness(plan, layer, ms, reduced) {
    const owner = plan.owners.get(layer);
    if (!owner) return 1;
    const next = plan.sections[plan.sections.indexOf(owner) + 1];
    if (!next || ms < next.enterMs) return 1;
    const last = plan.frames.at(-1);
    if (last.overview && ms >= last.at) {
      return reduced ? 1 : 0.65 + 0.35 * smooth(progress(ms - last.at, last.move));
    }
    return reduced ? 0.65 : 1 - 0.35 * smooth(progress(ms - next.enterMs, 240));
  }

  function reveal(plan, layer, el, ms, reduced) {
    const age = ms - layer.enterMs;
    const bubble = layer.role === "bubble";
    const duration = Math.min(layer.animMs || 280, bubble ? 280 : 360);
    // The scene itself fades in. Show its first artwork immediately, even when paused at 0.
    const base = layer.role === "bg" || layer === plan.sections[0];
    const t = base ? 1 : age < 0 ? 0 : reduced ? 1 : smooth(progress(age, duration));
    el.style.opacity = String(t);
    el.style.transform = bubble && t < 1 && !reduced ? `scale(${0.97 + 0.03 * t})` : "none";
    const light = brightness(plan, layer, ms, reduced);
    el.style.filter = light === 1 ? "" : `brightness(${light})`;
  }

  const api = { reveal, fade: ms => smooth(progress(ms, 240)) };
  if (typeof module !== "undefined") module.exports = api;
  else window.MotionTransitions = api;
})();
