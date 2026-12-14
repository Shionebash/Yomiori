const { test } = require("node:test");
const assert = require("node:assert/strict");

class Element {
  children = [];
  style = {};
  classList = { add() {}, remove() {}, toggle() {} };
  clientWidth = 960;
  clientHeight = 540;
  complete = true;
  listeners = {};
  setAttribute() {}
  addEventListener(event, callback) { this.listeners[event] = callback; }
  appendChild(child) { child.parent = this; this.children.push(child); }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
}

const storage = new Map();
global.window = {
  MotionCamera: require("../ui/motion-camera"),
  MotionTransitions: require("../ui/motion-transitions"),
  localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
  addEventListener() {}, removeEventListener() {},
};
global.document = { createElement: () => new Element() };
global.Image = Element;
global.requestAnimationFrame = () => 1;
global.cancelAnimationFrame = () => {};
require("../ui/motion-player");

function createPlayer() {
  const panels = [0, 2000].map((startMs, i) => ({
    index: i + 1, width: 800, height: 900, startMs, endMs: startMs + 2000, durationMs: 2000,
    beats: [startMs + 520, startMs + 940],
    layers: [{ role: "bg", enterMs: 0, src: "bg.webp" }],
  }));
  return new window.YomioriMotionPlayer({
    container: new Element(), timeline: { panels, totalDurationMs: 4000 }, resolveImgUrl: s => s,
  });
}

test("diagnostic pauses, follows page changes and closes on playback", () => {
  const panels = [0, 2000].map((startMs, i) => ({
    index: i + 1, width: 800, height: 900, startMs, endMs: startMs + 2000, durationMs: 2000,
    diagnosticSrc: `page${i}.webp`,
    layers: [{ role: "panel", enterMs: 140, src: "art.webp", x: 0, y: 0, w: 800, h: 900 }],
  }));
  const player = new window.YomioriMotionPlayer({
    container: new Element(), timeline: { panels, mode: "manga-page", totalDurationMs: 4000 },
    resolveImgUrl: s => "offline/" + s,
  });
  player.play();
  player.diagnosticButton.listeners.click();
  assert.equal(player.playing, false);
  assert.equal(player.diagnostic.src, "offline/page0.webp");
  player.stepPanel(1);
  assert.equal(player.diagnostic.src, "offline/page1.webp");
  assert.equal(player.els.viewport.children.length, 2);
  player.play();
  assert.equal(player.diagnostic, null);
  assert.equal(player.els.viewport.children.length, 1);
  player.destroy();
  const legacy = createPlayer();
  assert.equal(legacy.diagnosticButton, undefined);
  legacy.destroy();
});

test("step mode stops at every beat at normal, slow and fast playback", () => {
  for (const fps of [30, 60, 120]) for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 2]) {
    const player = createPlayer();
    player.stepMode = true;
    player.playbackRate = rate;
    for (const beat of [520, 940, 2520, 2940, 4000]) {
      player.play();
      for (let i = 0; player.playing && i < 600; i++) player._tick(i * 1000 / fps);
      assert.equal(player.currentTimeMs, beat);
      assert.equal(player.playing, false);
    }
    player.destroy();
  }
});

test("fade holds for pending images, releases after completion and cancels on seek", () => {
  const player = createPlayer();
  const { viewport } = player.els;
  player._renderAt(2120, true);
  assert.equal(viewport.children.length, 2);
  assert.equal(player.scene.style.opacity, "0.5");
  player.layerEls[0].el.complete = false;
  player.play();
  player._tick(0);
  player._tick(80);
  assert.equal(player.currentTimeMs, 2120);
  player.layerEls[0].el.complete = true;
  player._tick(160);
  player._tick(240);
  assert.equal(viewport.children.length, 1);
  player.seekTo(1900);
  player._renderAt(2020, true);
  player.seekTo(2020);
  assert.equal(viewport.children.length, 1);
  assert.equal(player.scene.style.opacity, "1");
  player.destroy();
});

test("style persists without resetting playback, rate or position", () => {
  const player = createPlayer();
  assert.equal(player.smart, true);
  player.playbackRate = 1.5;
  player.seekTo(700);
  player.play();
  player.els.cameraSelect.listeners.change({ target: { value: "classic" } });
  assert.equal(player.playing, true);
  assert.equal(player.currentTimeMs, 700);
  assert.equal(player.playbackRate, 1.5);
  player.destroy();
  const next = createPlayer();
  assert.equal(next.smart, false);
  next.els.cameraSelect.listeners.change({ target: { value: "smart" } });
  next.stepBeat(1);
  assert.equal(next.currentTimeMs, 520);
  next.stepPanel(1);
  assert.equal(next.activePanelIdx, 1);
  next.stepBeat(-1);
  assert.equal(next.currentTimeMs, 940);
  next.destroy();
});

test("adaptive pacing slows down on bubble reading windows and page-end dwell", () => {
  const panels = [
    {
      index: 1, width: 800, height: 900, startMs: 0, endMs: 4000, durationMs: 4000,
      beats: [520, 920],
      layers: [
        { role: "bg", enterMs: 0, src: "bg.webp" },
        { role: "bubble", enterMs: 600, animMs: 280, x: 100, y: 100, w: 300, h: 200, glyphCount: 40, src: "b1.webp" },
      ],
    },
  ];
  const player = new window.YomioriMotionPlayer({
    container: new Element(), timeline: { panels, totalDurationMs: 4000 }, resolveImgUrl: s => s,
  });
  // During bubble pop-in (600..880), pacing stays 1.0
  assert.equal(player._pacingMultiplier(panels[0], 700), 1);
  // Once settled inside bubble reading window, balanced slows down (< 0.7), relaxed slows even more
  const balancedBubble = player._pacingMultiplier(panels[0], 1400);
  assert.ok(balancedBubble < 0.65 && balancedBubble >= 0.36);
  player.els.paceSelect.listeners.change({ target: { value: "relaxed" } });
  const relaxedBubble = player._pacingMultiplier(panels[0], 1400);
  assert.ok(relaxedBubble < balancedBubble);
  // Off disables braking completely
  player.els.paceSelect.listeners.change({ target: { value: "off" } });
  assert.equal(player._pacingMultiplier(panels[0], 1400), 1);
  player.destroy();

  // Persistence check
  const reloaded = createPlayer();
  assert.equal(reloaded.readingPace, "off");
  reloaded.els.paceSelect.listeners.change({ target: { value: "balanced" } });
  // Page-end dwell brakes near durationMs
  assert.ok(reloaded._pacingMultiplier(reloaded.panels[0], 1700) < 0.6);
  reloaded.destroy();
});

test("page pause mode plays through page 1 and pauses before turning to page 2", () => {
  const player = createPlayer();
  player.els.paceSelect.listeners.change({ target: { value: "off" } });
  // Cycle Auto -> Pausa pág.
  player.els.btnStepMode.listeners.click();
  assert.equal(player.pauseMode, "page");
  assert.equal(player.stepMode, false);

  player.play();
  for (let i = 0; player.playing && i < 200; i++) player._tick(i * 50);
  assert.equal(player.playing, false);
  assert.equal(player.activePanelIdx, 0);
  assert.equal(player.currentTimeMs, 1999);

  // Resuming crosses cleanly into page 2 and finishes at end of timeline
  player.play();
  for (let i = 0; player.playing && i < 200; i++) player._tick(i * 50);
  assert.equal(player.activePanelIdx, 1);
  assert.equal(player.currentTimeMs, 4000);
  player.destroy();
});
