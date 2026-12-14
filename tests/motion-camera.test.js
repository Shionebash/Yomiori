const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildCameraPlan, evaluateCamera } = require("../ui/motion-camera");
const { reveal, fade } = require("../ui/motion-transitions");

const bubble = (y, enterMs) => ({ role: "bubble", x: 100, y, w: 200, h: 90, enterMs, animMs: 320 });
const strip = {
  width: 800, height: 3200, durationMs: 6000, camera: { type: "pan-down" },
  layers: [bubble(800, 600), bubble(940, 1900), bubble(2900, 3800)],
};

test("tall panels group nearby bubbles and settle before reading", () => {
  for (const [vw, vh] of [[960, 540], [600, 960], [800, 320]]) {
    const plan = buildCameraPlan(strip, false, vw, vh, false);
    for (const b of strip.layers) {
      const view = evaluateCamera(plan, b.enterMs + 300);
      assert.deepEqual(view, evaluateCamera(plan, b.enterMs + 900));
      const top = vh / 2 + view.y + (b.y / strip.height - 0.5) * plan.height * view.scale;
      assert.ok(top >= -0.01 && top + b.h / strip.height * plan.height * view.scale <= vh + 0.01);
    }
    assert.ok(plan.height <= 2 * vh);
    assert.deepEqual(evaluateCamera(plan, 900), evaluateCamera(plan, 2200));
    assert.ok(evaluateCamera(plan, 4100).y < evaluateCamera(plan, 2200).y);
  }
});

test("wide text panels stay entirely visible throughout the zoom", () => {
  const credits = { width: 471, height: 136, durationMs: 2400, layers: [], camera: { type: "ken-burns-in" } };
  const plan = buildCameraPlan(credits, false, 960, 685, false);
  for (const ms of [0, 520, 1200, 2399, 2400]) {
    const view = evaluateCamera(plan, ms);
    assert.ok(plan.width * view.scale + 2 * Math.abs(view.x) <= 960);
    assert.ok(plan.height * view.scale + 2 * Math.abs(view.y) <= 685);
  }
  assert.equal(evaluateCamera(plan, 2400).scale, 1);
});

test("silent strip traverses the entire illustration, reduced motion fits it", () => {
  const panel = { ...strip, layers: [] };
  const plan = buildCameraPlan(panel, false, 800, 400, false);
  const half = (plan.height - 400) / 2;
  assert.equal(evaluateCamera(plan, 0).y, half);
  assert.equal(evaluateCamera(plan, 6000).y, -half);
  const reduced = buildCameraPlan(panel, false, 800, 400, true);
  assert.equal(reduced.height, 400);
  assert.deepEqual(evaluateCamera(reduced, 0), evaluateCamera(reduced, 5000));
});

test("tall panel with residual textStops pauses over text bands during pan-down", () => {
  const panel = {
    ...strip,
    durationMs: 7000,
    camera: {
      type: "pan-down",
      textStops: [
        { atMs: 1600, holdMs: 1400, cy: 0.35 },
        { atMs: 4400, holdMs: 1200, cy: 0.75 },
      ],
    },
    layers: [],
  };
  const plan = buildCameraPlan(panel, false, 800, 400, false);
  assert.ok(plan);
  // Holds steady during the first text stop (1600..3000)
  assert.deepEqual(evaluateCamera(plan, 1600), evaluateCamera(plan, 2800));
  // Moves downward between stops and holds steady during the second stop (4400..5600)
  assert.ok(evaluateCamera(plan, 4400).y < evaluateCamera(plan, 2800).y);
  assert.deepEqual(evaluateCamera(plan, 4400), evaluateCamera(plan, 5400));
  // Reaches bottom by end of panel
  const half = (plan.height - 400) / 2;
  assert.equal(evaluateCamera(plan, 7000).y, -half);
});

test("manga keeps reading order, dims previous artwork and restores overview", () => {
  const right = { role: "panel", x: 500, y: 0, w: 500, h: 500, enterMs: 140 };
  const left = { ...right, x: 0, enterMs: 2000 };
  const dialog = { ...bubble(180, 580), x: 600 };
  const panel = { width: 1000, height: 1000, durationMs: 5100,
    camera: { keyframes: [{ atMs: 4000, scale: 1 }] }, layers: [right, dialog, left] };
  const plan = buildCameraPlan(panel, true, 700, 700, false);
  const el = { style: {} };
  reveal(plan, left, el, 1000, false);
  assert.equal(el.style.opacity, "0");
  assert.ok(evaluateCamera(plan, 540).x < 0);
  assert.ok(evaluateCamera(plan, 2400).x > 0);
  for (const layer of [right, dialog]) {
    reveal(plan, layer, el, 2500, false);
    assert.equal(el.style.filter, "brightness(0.65)");
    reveal(plan, layer, el, 4600, false);
    assert.equal(el.style.filter, "");
  }
  assert.equal(evaluateCamera(plan, 4520).scale, 1);
});

test("invalid geometry falls back and fade is bounded", () => {
  assert.equal(buildCameraPlan({ ...strip, width: 0 }, false, 800, 600), null);
  assert.equal(buildCameraPlan(strip, true, 800, 600), null);
  assert.deepEqual([-1, 120, 241].map(fade), [0, 0.5, 1]);
});

test("manga uses independent focus bounds and ignores invalid metadata", () => {
  const section = { role: "panel", x: 0, y: 0, w: 800, h: 800, enterMs: 140 };
  const page = { width: 800, height: 800, durationMs: 2500, layers: [section] };
  const view = () => evaluateCamera(buildCameraPlan(page, true, 800, 800, false), 540);
  const legacy = view();
  section.focusBounds = [400, 0, 400, 400];
  assert.ok(view().x < 0 && view().scale > legacy.scale);
  assert.equal(section.w, 800);
  section.focusBounds = [600, 600, 400, 400];
  assert.deepEqual(view(), legacy);
});

test("edge and oversized bubbles stay inside the viewport at each reading stop", () => {
  for (const [vw, vh] of [[960, 540], [810, 360], [520, 720]]) {
    for (const height of [1200, 2400, 4200]) {
      for (const w of [120, 380, 800]) {
        for (const h of [60, 260, 960]) {
          const layers = [0, 0.5, 1].map((ratio, i) => ({
            ...bubble((height - h) * ratio, 600 + i * 1600), x: (800 - w) * ratio, w, h,
          }));
          const plan = buildCameraPlan({ ...strip, height, layers }, false, vw, vh, false);
          for (const b of layers) {
            const view = evaluateCamera(plan, b.enterMs + 340);
            assert.deepEqual(view, evaluateCamera(plan, b.enterMs + 1000));
            const sx = plan.width * view.scale / 800;
            const sy = plan.height * view.scale / height;
            assert.ok(Math.abs(view.x + (b.x + w / 2 - 400) * sx) + w * sx / 2 <= vw / 2 + 0.01);
            assert.ok(Math.abs(view.y + (b.y + h / 2 - height / 2) * sy) + h * sy / 2 <= vh / 2 + 0.01);
          }
        }
      }
    }
  }
});
