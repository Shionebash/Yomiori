/**
 * Yomiori Motion Player (Cine Mode)
 * Millisecond-based timeline player for analyzed manhwa and manga chapters.
 * Renders panel camera motions and sequential speech-bubble pop-ins at 60fps
 * with a video-style bottom control bar (scrubber, panel markers, speed, step mode).
 */

(function () {
  const styleKey = "yomiori_motion_camera_style";
  const paceKey = "yomiori_motion_reading_pace";
  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function easeOutCubic(t) {
    const x = clamp(t, 0, 1);
    return 1 - Math.pow(1 - x, 3);
  }

  function easeInOutSine(t) {
    const x = clamp(t, 0, 1);
    return -(Math.cos(Math.PI * x) - 1) / 2;
  }

  function easeOutBack(t) {
    const x = clamp(t, 0, 1);
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }

  function formatTimeMs(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  class YomioriMotionPlayer {
    constructor({ container, timeline, resolveImgUrl, onPanelChange }) {
      this.container = container;
      this.timeline = timeline;
      this.resolveImgUrl = resolveImgUrl;
      this.onPanelChange = onPanelChange || (() => {});

      this.panels = Array.isArray(timeline?.panels) ? timeline.panels : [];
      this.isMangaPage = timeline?.mode === "manga-page";
      this.smart = true;
      this.readingPace = "balanced";
      try {
        this.smart = window.localStorage.getItem(styleKey) !== "classic";
        const savedPace = window.localStorage.getItem(paceKey);
        if (savedPace === "balanced" || savedPace === "relaxed" || savedPace === "off") {
          this.readingPace = savedPace;
        }
      } catch { /* Storage is optional. */ }
      this.totalDurationMs = Math.max(1, Number(timeline?.totalDurationMs) || 1);
      this.allBeats = this._collectBeats();

      this.currentTimeMs = 0;
      this.playing = false;
      this.playbackRate = 1.0;
      this.pauseMode = "auto";
      this.activePanelIdx = -1;
      this.layerEls = [];
      this.preloadCache = new Set();
      this.rafId = null;
      this.lastFrameTs = null;
      this.badgeTimer = null;
      this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches || false;
      this.destroyed = false;

      this._buildDom();
      this._bindEvents();
      this.seekTo(0);
    }

    get stepMode() {
      return this.pauseMode === "step";
    }

    set stepMode(value) {
      this.pauseMode = value ? "step" : (this.pauseMode === "step" ? "auto" : this.pauseMode);
    }

    _collectBeats() {
      const beats = [];
      for (const p of this.panels) {
        if (Array.isArray(p.beats) && p.beats.length > 0) {
          for (const b of p.beats) beats.push(b);
        } else {
          beats.push(p.startMs + Math.min(500, p.durationMs * 0.3));
        }
      }
      beats.sort((a, b) => a - b);
      return beats;
    }

    _buildDom() {
      this.container.innerHTML = "";

      const root = document.createElement("div");
      root.className = "motion-player";

      const stageWrap = document.createElement("div");
      stageWrap.className = "motion-stage-wrap";
      stageWrap.title = "Clic para reproducir / pausar";

      const viewport = document.createElement("div");
      viewport.className = "motion-viewport";

      const badge = document.createElement("div");
      badge.className = "motion-overlay-badge hidden";

      stageWrap.appendChild(viewport);
      stageWrap.appendChild(badge);

      // Video-style bottom bar
      const bar = document.createElement("div");
      bar.className = "motion-controls-bar";

      // Scrubber row
      const scrubberRow = document.createElement("div");
      scrubberRow.className = "motion-scrubber-row";

      const track = document.createElement("div");
      track.className = "motion-scrubber-track";

      const fill = document.createElement("div");
      fill.className = "motion-scrubber-fill";

      const markers = document.createElement("div");
      markers.className = "motion-scrubber-markers";
      for (let i = 1; i < this.panels.length; i++) {
        const pct = (this.panels[i].startMs / this.totalDurationMs) * 100;
        const tick = document.createElement("span");
        tick.className = "motion-scrubber-tick";
        tick.style.left = `${pct.toFixed(3)}%`;
        markers.appendChild(tick);
      }

      const range = document.createElement("input");
      range.type = "range";
      range.className = "motion-scrubber-input";
      range.min = "0";
      range.max = String(this.totalDurationMs);
      range.step = "10";
      range.value = "0";
      range.setAttribute("aria-label", "Línea de tiempo del capítulo");

      const tooltip = document.createElement("div");
      tooltip.className = "motion-scrubber-tooltip hidden";

      track.appendChild(fill);
      track.appendChild(markers);
      track.appendChild(range);
      track.appendChild(tooltip);
      scrubberRow.appendChild(track);

      // Transport row
      const transport = document.createElement("div");
      transport.className = "motion-transport-row";

      const leftGroup = document.createElement("div");
      leftGroup.className = "motion-transport-group";

      const prevUnitTitle = this.isMangaPage ? "Página anterior (Shift + ←)" : "Panel anterior (Shift + ←)";
      const nextUnitTitle = this.isMangaPage ? "Siguiente página (Shift + →)" : "Siguiente panel (Shift + →)";
      const btnPrevPanel = this._makeBtn("⏮", prevUnitTitle, "motion-btn");
      const btnPrevBeat = this._makeBtn("⏪", "Elemento anterior (←)", "motion-btn");
      const btnPlay = this._makeBtn("▶", "Reproducir / Pausar (Espacio)", "motion-btn motion-btn-play");
      const btnNextBeat = this._makeBtn("⏩", "Siguiente elemento (→)", "motion-btn");
      const btnNextPanel = this._makeBtn("⏭", nextUnitTitle, "motion-btn");

      const timeDisplay = document.createElement("span");
      timeDisplay.className = "motion-time-display";
      timeDisplay.textContent = `00:00 / ${formatTimeMs(this.totalDurationMs)}`;

      leftGroup.append(btnPrevPanel, btnPrevBeat, btnPlay, btnNextBeat, btnNextPanel, timeDisplay);

      const rightGroup = document.createElement("div");
      rightGroup.className = "motion-transport-group";

      const panelCounter = document.createElement("span");
      panelCounter.className = "motion-panel-counter";
      panelCounter.textContent = `${this.isMangaPage ? "Pág" : "Panel"} 1 / ${this.panels.length}`;

      const btnStepMode = this._makeBtn("Auto", "Alternar modo: Auto / Pausa pág. / Paso a paso", "motion-pill");

      const paceSelect = document.createElement("select");
      paceSelect.className = "select-input select-sm motion-pace-select";
      paceSelect.setAttribute("aria-label", "Ritmo de lectura");
      for (const [value, label] of [
        ["balanced", "Freno en texto"],
        ["relaxed", "Lectura pausada"],
        ["off", "Ritmo fijo"],
      ]) {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = label;
        paceSelect.appendChild(opt);
      }
      paceSelect.value = this.readingPace;

      const speedSelect = document.createElement("select");
      speedSelect.className = "select-input select-sm motion-speed-select";
      speedSelect.setAttribute("aria-label", "Velocidad de reproducción");
      for (const r of [0.5, 0.75, 1, 1.25, 1.5, 2]) {
        const opt = document.createElement("option");
        opt.value = String(r);
        opt.textContent = `${r}x`;
        if (r === 1) opt.selected = true;
        speedSelect.appendChild(opt);
      }

      const cameraSelect = document.createElement("select");
      cameraSelect.className = "select-input select-sm motion-camera-select";
      cameraSelect.setAttribute("aria-label", "Estilo de cámara");
      for (const [value, label] of [["smart", "Cámara inteligente"], ["classic", "Cámara clásica"]]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        cameraSelect.appendChild(option);
      }
      cameraSelect.value = this.smart ? "smart" : "classic";
      rightGroup.appendChild(panelCounter);
      if (this.isMangaPage && this.panels.some(p => p.diagnosticSrc)) {
        const button = this._makeBtn("Diagnóstico", "Mostrar viñetas numeradas, enfoque en celeste y globos en amarillo", "motion-pill");
        button.setAttribute("aria-pressed", "false");
        button.addEventListener("click", () => this._toggleDiagnostic(!this.diagnostic));
        this.diagnosticButton = button;
        rightGroup.appendChild(button);
      }
      rightGroup.append(cameraSelect, paceSelect, btnStepMode, speedSelect);
      transport.append(leftGroup, rightGroup);

      bar.append(scrubberRow, transport);
      root.append(stageWrap, bar);
      this.container.appendChild(root);

      this.els = {
        root,
        stageWrap,
        viewport,
        cameraSelect,
        paceSelect,
        badge,
        fill,
        range,
        tooltip,
        btnPrevPanel,
        btnPrevBeat,
        btnPlay,
        btnNextBeat,
        btnNextPanel,
        timeDisplay,
        panelCounter,
        btnStepMode,
        speedSelect,
      };
    }

    _makeBtn(label, title, className) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = className;
      btn.textContent = label;
      btn.title = title;
      btn.setAttribute("aria-label", title);
      return btn;
    }

    _bindEvents() {
      const {
        stageWrap,
        range,
        tooltip,
        btnPlay,
        btnPrevPanel,
        btnNextPanel,
        btnPrevBeat,
        btnNextBeat,
        btnStepMode,
        speedSelect,
      } = this.els;

      stageWrap.addEventListener("click", () => {
        if ((this.pauseMode === "step" || this.pauseMode === "page") && !this.playing) {
          this.play();
        } else {
          this.togglePlay();
        }
      });

      btnPlay.addEventListener("click", () => this.togglePlay());
      btnPrevPanel.addEventListener("click", () => this.stepPanel(-1));
      btnNextPanel.addEventListener("click", () => this.stepPanel(1));
      btnPrevBeat.addEventListener("click", () => this.stepBeat(-1));
      btnNextBeat.addEventListener("click", () => this.stepBeat(1));

      const modeOrder = ["auto", "page", "step"];
      const modeLabels = {
        auto: "Auto",
        page: this.isMangaPage ? "Pausa pág." : "Pausa panel",
        step: "Paso a paso",
      };
      const modeBadges = {
        auto: "Modo: Continuo",
        page: this.isMangaPage ? "Modo: Pausa al final de página" : "Modo: Pausa al final de panel",
        step: "Modo: Paso a paso",
      };
      btnStepMode.addEventListener("click", () => {
        const next = modeOrder[(modeOrder.indexOf(this.pauseMode) + 1) % modeOrder.length];
        this.pauseMode = next;
        btnStepMode.textContent = modeLabels[next];
        btnStepMode.classList.toggle("active", next !== "auto");
        this._showBadge(modeBadges[next]);
      });

      this.els.paceSelect.addEventListener("change", (e) => {
        const val = e.target.value;
        if (val === "balanced" || val === "relaxed" || val === "off") {
          this.readingPace = val;
          try {
            window.localStorage.setItem(paceKey, val);
          } catch { /* Keep the selection for this session. */ }
          const paceBadges = {
            balanced: "Ritmo: Freno en texto",
            relaxed: "Ritmo: Lectura pausada",
            off: "Ritmo: Fijo",
          };
          this._showBadge(paceBadges[val]);
        }
      });

      this.els.cameraSelect.addEventListener("change", (e) => {
        this.smart = e.target.value === "smart";
        try {
          window.localStorage.setItem(styleKey, e.target.value);
        } catch { /* Keep the selection for this session. */ }
        this.seekTo(this.currentTimeMs);
      });

      speedSelect.addEventListener("change", (e) => {
        this.playbackRate = Number(e.target.value) || 1.0;
        this._showBadge(`Velocidad ${this.playbackRate}x`);
      });

      range.addEventListener("input", (e) => {
        const targetMs = Number(e.target.value) || 0;
        this.seekTo(targetMs);
      });

      range.addEventListener("mousemove", (e) => {
        const rect = range.getBoundingClientRect();
        if (rect.width <= 0) return;
        const ratio = clamp((e.clientX - rect.left) / rect.width, 0, 1);
        const hoverMs = ratio * this.totalDurationMs;
        const pIdx = this._findPanelIndex(hoverMs);
        const unitLabel = this.isMangaPage ? "Pág" : "Panel";
        tooltip.textContent = `${formatTimeMs(hoverMs)} · ${unitLabel} ${pIdx + 1}`;
        tooltip.style.left = `${(ratio * 100).toFixed(2)}%`;
        tooltip.classList.remove("hidden");
      });

      range.addEventListener("mouseleave", () => {
        tooltip.classList.add("hidden");
      });

      this._onResize = () => this.seekTo(this.currentTimeMs);
      if (window.ResizeObserver) {
        this.observer = new window.ResizeObserver(this._onResize);
        this.observer.observe(this.els.viewport);
      }
      window.addEventListener("resize", this._onResize);
    }

    _showBadge(text) {
      const { badge } = this.els;
      badge.textContent = text;
      badge.classList.remove("hidden");
      if (this.badgeTimer) clearTimeout(this.badgeTimer);
      this.badgeTimer = setTimeout(() => {
        if (!this.destroyed) badge.classList.add("hidden");
      }, 950);
    }

    _findPanelIndex(tMs) {
      if (this.panels.length === 0) return -1;
      let lo = 0;
      let hi = this.panels.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const p = this.panels[mid];
        if (tMs < p.startMs) {
          hi = mid - 1;
        } else if (tMs >= p.endMs) {
          lo = mid + 1;
        } else {
          return mid;
        }
      }
      return clamp(lo, 0, this.panels.length - 1);
    }

    _preloadAround(panelIdx) {
      for (let i = panelIdx; i <= Math.min(this.panels.length - 1, panelIdx + 2); i++) {
        const p = this.panels[i];
        for (const layer of p.layers || []) {
          const url = this.resolveImgUrl(layer.src);
          if (!this.preloadCache.has(url)) {
            this.preloadCache.add(url);
            const img = new Image();
            img.src = url;
          }
        }
      }
    }

    _toggleDiagnostic(enabled) {
      if (!this.diagnosticButton) return;
      this.diagnostic?.remove();
      this.diagnostic = null;
      const panel = this.panels[this.activePanelIdx];
      if (enabled && panel?.diagnosticSrc) {
        this.pause(true);
        this._finishFade();
        const img = document.createElement("img");
        img.className = "motion-diagnostic";
        img.alt = "Viñetas numeradas por orden de lectura, enfoque celeste y globos amarillos";
        img.onerror = () => {
          if (this.diagnostic !== img || this.destroyed) return;
          this._toggleDiagnostic(false);
          this._showBadge("No se pudo cargar el diagnóstico");
        };
        this.diagnostic = img;
        img.src = this.resolveImgUrl(panel.diagnosticSrc);
        this.els.viewport.appendChild(img);
        this._showBadge("Números · orden de lectura   |   Celeste · enfoque   |   Amarillo · globos");
      }
      this.diagnosticButton.classList.toggle("active", !!this.diagnostic);
      this.diagnosticButton.setAttribute("aria-pressed", String(!!this.diagnostic));
    }

    _finishFade() {
      this.outgoing?.remove();
      this.outgoing = null;
      if (this.scene) this.scene.style.opacity = "1";
    }

    _mountPanel(panelIdx, continuous) {
      const panel = this.panels[panelIdx];
      if (!panel) return;
      this._finishFade();
      if (continuous && this.smart && !this.reducedMotion && panelIdx === this.activePanelIdx + 1) {
        this.outgoing = this.scene;
      } else {
        this.scene?.remove();
      }
      this.scene = document.createElement("div");
      this.scene.className = "motion-scene";
      const camera = document.createElement("div");
      camera.className = "motion-camera";
      this.scene.appendChild(camera);
      this.els.viewport.appendChild(this.scene);
      this.els.camera = camera;
      this.plan = undefined;
      this.activePanelIdx = panelIdx;
      const { panelCounter } = this.els;

      this.layerEls = [];

      for (const layer of panel.layers || []) {
        const img = document.createElement("img");
        img.className = `motion-layer role-${layer.role || "bg"}`;
        img.src = this.resolveImgUrl(layer.src);
        img.alt = "";
        img.draggable = false;

        if (layer.role === "bg") {
          img.style.left = "0%";
          img.style.top = "0%";
          img.style.width = "100%";
          img.style.height = "100%";
        } else {
          img.style.left = `${((layer.x / panel.width) * 100).toFixed(4)}%`;
          img.style.top = `${((layer.y / panel.height) * 100).toFixed(4)}%`;
          img.style.width = `${((layer.w / panel.width) * 100).toFixed(4)}%`;
          img.style.height = `${((layer.h / panel.height) * 100).toFixed(4)}%`;
        }

        camera.appendChild(img);
        this.layerEls.push({ layer, el: img });
      }

      const bubblesCount = (panel.layers || []).filter((l) => l.role === "bubble").length;
      if (this.isMangaPage) {
        const sectionsCount =
          Number(panel.panelSectionCount) ||
          (panel.layers || []).filter((l) => l.role === "panel").length;
        const secSuffix = sectionsCount > 0 ? ` · ${sectionsCount} viñeta${sectionsCount > 1 ? "s" : ""}` : "";
        const bubSuffix = bubblesCount > 0 ? ` · ${bubblesCount} globo${bubblesCount > 1 ? "s" : ""}` : "";
        panelCounter.textContent = `Pág ${panel.index} / ${this.panels.length}${secSuffix}${bubSuffix}`;
      } else {
        const bubbleSuffix = bubblesCount > 0 ? ` · ${bubblesCount} globo${bubblesCount > 1 ? "s" : ""}` : "";
        panelCounter.textContent = `Panel ${panel.index} / ${this.panels.length}${bubbleSuffix}`;
      }
      this.onPanelChange(panel, panelIdx);
      this._preloadAround(panelIdx);
    }

    _evalFocusKeyframes(keyframes, localMs) {
      if (!Array.isArray(keyframes) || keyframes.length === 0) {
        return { cx: 0.5, cy: 0.5, scale: 1.0 };
      }
      let cx = Number(keyframes[0].cx ?? 0.5);
      let cy = Number(keyframes[0].cy ?? 0.5);
      let scale = Number(keyframes[0].scale ?? 1.0);

      for (let i = 1; i < keyframes.length; i++) {
        const kf = keyframes[i];
        const atMs = Number(kf.atMs) || 0;
        if (localMs < atMs) break;

        const targetCx = Number(kf.cx ?? 0.5);
        const targetCy = Number(kf.cy ?? 0.5);
        const targetScale = Number(kf.scale ?? 1.0);
        const moveMs = Math.max(0, Number(kf.moveMs ?? 440));

        if (moveMs <= 0 || localMs >= atMs + moveMs) {
          cx = targetCx;
          cy = targetCy;
          scale = targetScale;
        } else {
          const t = easeInOutSine((localMs - atMs) / moveMs);
          cx = cx + (targetCx - cx) * t;
          cy = cy + (targetCy - cy) * t;
          scale = scale + (targetScale - scale) * t;
          break;
        }
      }
      return { cx, cy, scale };
    }

    _renderAt(tMs, continuous = false) {
      if (this.destroyed || this.panels.length === 0) return;
      const t = clamp(tMs, 0, this.totalDurationMs);
      this.currentTimeMs = t;

      const pIdx = this._findPanelIndex(t);
      if (pIdx !== this.activePanelIdx) {
        this._mountPanel(pIdx, continuous);
        if (this.diagnostic) this._toggleDiagnostic(true);
      }

      const panel = this.panels[pIdx];
      const localMs = Math.max(0, t - panel.startMs);
      const durationMs = Math.max(1, panel.durationMs || panel.endMs - panel.startMs);
      const u = clamp(localMs / durationMs, 0, 1);

      const { viewport, camera, fill, range, timeDisplay } = this.els;
      const vpW = Math.max(1, viewport.clientWidth);
      const vpH = Math.max(1, viewport.clientHeight);
      const usePlan = this.smart || (this.reducedMotion && panel.camera?.type === "pan-down");
      if (usePlan &&
          (this.plan === undefined || this.planW !== vpW || this.planH !== vpH)) {
        this.planW = vpW;
        this.planH = vpH;
        this.plan = window.MotionCamera.buildCameraPlan(panel, this.isMangaPage, vpW, vpH, this.reducedMotion);
      }
      if (usePlan && this.plan) {
        const { x, y, scale } = window.MotionCamera.evaluateCamera(this.plan, localMs);
        camera.style.width = `${this.plan.width}px`;
        camera.style.height = `${this.plan.height}px`;
        camera.style.opacity = "1";
        camera.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
        for (const { layer, el } of this.layerEls) {
          window.MotionTransitions.reveal(this.plan, layer, el, localMs, this.reducedMotion);
        }
        if (this.outgoing) {
          const opacity = this._waitingForImage() ? 0 : window.MotionTransitions.fade(localMs);
          if (opacity >= 1) this._finishFade();
          else this.scene.style.opacity = String(opacity);
        }
      } else {
        this._finishFade();
        this._renderClassic(panel, pIdx, localMs, u, vpW, vpH);
      }

      const pct = (t / this.totalDurationMs) * 100;
      fill.style.width = `${pct.toFixed(3)}%`;
      range.value = String(Math.round(t));
      timeDisplay.textContent = `${formatTimeMs(t)} / ${formatTimeMs(this.totalDurationMs)}`;
    }

    _waitingForImage() {
      return this.outgoing && this.layerEls.some(({ layer, el }) =>
        (layer.role === "bg" || (layer.role === "panel" && layer === this.plan?.sections[0])) && !el.complete);
    }

    _renderClassic(panel, pIdx, localMs, u, vpW, vpH) {
      const { camera } = this.els;
      const t = panel.startMs + localMs;
      const panelAspect = panel.width / panel.height;
      const vpAspect = vpW / vpH;
      const camType = panel.camera?.type || "ken-burns-in";

      // Size camera frame cleanly: tall pan-down panels fit width so they stay crisp & readable
      let frameW, frameH;
      if (camType === "pan-down" && panelAspect < vpAspect) {
        frameW = Math.min(vpW, Math.max(vpW * 0.72, Math.min(panel.width, vpW)));
        frameH = frameW / panelAspect;
      } else if (panelAspect > vpAspect) {
        frameW = vpW;
        frameH = vpW / panelAspect;
      } else {
        frameH = vpH;
        frameW = vpH * panelAspect;
      }

      camera.style.width = `${frameW.toFixed(1)}px`;
      camera.style.height = `${frameH.toFixed(1)}px`;

      // Compute camera pan + subtle scale
      let scale = 1.0;
      let panX = 0;
      let panY = 0;
      const overflowY = Math.max(0, frameH - vpH);

      if (camType === "focus-keyframes" && Array.isArray(panel.camera?.keyframes) && panel.camera.keyframes.length > 0) {
        if (!this.reducedMotion) {
          const focus = this._evalFocusKeyframes(panel.camera.keyframes, localMs);
          scale = clamp(focus.scale, 1.0, 2.2);
          const rawPanX = -(focus.cx - 0.5) * frameW * scale;
          const rawPanY = -(focus.cy - 0.5) * frameH * scale;
          const maxPanX = Math.max(0, (frameW * scale - vpW) / 2);
          const maxPanY = Math.max(0, (frameH * scale - vpH) / 2);
          panX = clamp(rawPanX, -maxPanX, maxPanX);
          panY = clamp(rawPanY, -maxPanY, maxPanY);
        }
      } else if (!this.reducedMotion) {
        const fromScale = Number(panel.camera?.fromScale) || 1.0;
        const toScale = Number(panel.camera?.toScale) || 1.04;
        const easedCam = easeInOutSine(u);
        scale = fromScale + (toScale - fromScale) * easedCam;
        if (overflowY > 0) {
          // Pan from top of tall panel to bottom
          const topOffset = overflowY / 2;
          panY = topOffset - overflowY * easedCam;
        }
      } else if (overflowY > 0) {
        panY = overflowY / 2 - overflowY * u;
      }

      // Soft exit fade on last 160ms if not the last panel
      const remainMs = panel.endMs - t;
      const isLast = pIdx === this.panels.length - 1;
      const exitOpacity = !this.reducedMotion && !isLast && remainMs < 160 ? clamp(remainMs / 160, 0, 1) : 1;

      camera.style.opacity = exitOpacity.toFixed(3);
      camera.style.transform = `translate3d(${panX.toFixed(2)}px, ${panY.toFixed(2)}px, 0px) scale(${scale.toFixed(4)})`;

      // Animate individual layers
      for (const { layer, el } of this.layerEls) {
        el.style.filter = "";
        const enterMs = Number(layer.enterMs) || 0;
        const animMs = Math.max(1, Number(layer.animMs) || 320);
        const rel = localMs - enterMs;

        if (rel < 0) {
          el.style.opacity = "0";
          if (layer.role === "bubble") {
            el.style.transform = "scale(0.75)";
          } else if (layer.role === "panel") {
            el.style.transform = "translate3d(0, 10px, 0) scale(0.96)";
          } else {
            el.style.transform = "translate3d(0, 14px, 0)";
          }
          continue;
        }

        const p = clamp(rel / animMs, 0, 1);
        if (this.reducedMotion) {
          el.style.opacity = "1";
          el.style.transform = "none";
        } else if (layer.role === "bubble") {
          const pop = easeOutBack(p);
          const sc = 0.72 + 0.28 * pop;
          el.style.opacity = clamp(p * 1.5, 0, 1).toFixed(3);
          el.style.transform = `scale(${sc.toFixed(4)})`;
        } else if (layer.role === "panel") {
          const e = easeOutCubic(p);
          const sc = 0.96 + 0.04 * e;
          const ty = (1 - e) * 10;
          el.style.opacity = e.toFixed(3);
          el.style.transform = `translate3d(0px, ${ty.toFixed(2)}px, 0px) scale(${sc.toFixed(4)})`;
        } else {
          const e = easeOutCubic(p);
          const ty = layer.anim === "fade-up" ? (1 - e) * 18 : 0;
          el.style.opacity = e.toFixed(3);
          el.style.transform = `translate3d(0px, ${ty.toFixed(2)}px, 0px)`;
        }
      }
    }

    _pacingMultiplier(panel, localMs) {
      if (!panel || this.pauseMode === "step" || this.readingPace === "off") return 1;
      const isRelaxed = this.readingPace === "relaxed";
      const durationMs = Math.max(1, panel.durationMs || panel.endMs - panel.startMs);

      // Keep discrete camera transitions snappy while smart camera is actively moving
      // (ignore full-duration ambient ken-burns / pan-down moves so page-end dwell still brakes)
      if (this.plan && Array.isArray(this.plan.frames)) {
        for (let i = 1; i < this.plan.frames.length; i++) {
          const f = this.plan.frames[i];
          if (f.move > 0 && f.move <= 800 && localMs >= f.at && localMs < f.at + f.move) {
            return 1;
          }
        }
      }

      const layers = Array.isArray(panel.layers) ? panel.layers : [];
      let bubbleCount = 0;
      let activeBubble = null;
      let nextEventMs = durationMs;

      for (let i = 0; i < layers.length; i++) {
        const l = layers[i];
        if (l.role === "bubble") bubbleCount++;
        const enterMs = Number(l.enterMs) || 0;
        if (l.role === "bubble" && localMs >= enterMs) {
          activeBubble = l;
        } else if (activeBubble && enterMs > (Number(activeBubble.enterMs) || 0) && enterMs < nextEventMs) {
          nextEventMs = enterMs;
        }
      }

      if (activeBubble) {
        const enterMs = Number(activeBubble.enterMs) || 0;
        const animMs = Math.min(Number(activeBubble.animMs) || 280, 320);
        if (localMs >= enterMs + animMs && localMs < nextEventMs) {
          const panelArea = Math.max(1, (panel.width || 1) * (panel.height || 1));
          const areaFrac = ((activeBubble.w || 0) * (activeBubble.h || 0)) / panelArea;
          const glyphs = Number(activeBubble.glyphCount) || 0;
          const densityBoost = glyphs >= 35 || areaFrac >= 0.08 ? 0.88 : 1;
          const base = isRelaxed ? 0.46 : 0.62;
          return clamp(base * densityBoost, 0.36, 1);
        }
      }

      // Breathing dwell before switching to the next page/panel
      const tailMs = bubbleCount === 0 && durationMs < 3200 ? Math.min(900, durationMs * 0.45) : 550;
      if (localMs >= Math.max(260, durationMs - tailMs)) {
        return isRelaxed ? 0.38 : 0.48;
      }

      return 1;
    }

    _tick(ts) {
      if (this.destroyed || !this.playing) return;
      if (this.lastFrameTs == null) this.lastFrameTs = ts;
      const dt = Math.min(100, ts - this.lastFrameTs);
      this.lastFrameTs = ts;

      const prevT = this.currentTimeMs;
      const pIdx = this._findPanelIndex(prevT);
      const panel = pIdx >= 0 ? this.panels[pIdx] : null;
      const localMs = panel ? Math.max(0, prevT - panel.startMs) : 0;
      const pace = this._pacingMultiplier(panel, localMs);
      const nextT = this._waitingForImage() ? prevT : prevT + dt * this.playbackRate * pace;

      // In step mode, pause automatically when crossing the next beat
      if (this.pauseMode === "step") {
        const nextBeat = this.allBeats.find((b) => b > prevT);
        if (nextBeat !== undefined && nextT >= nextBeat) {
          this._renderAt(nextBeat, true);
          this.pause(true);
          return;
        }
      } else if (this.pauseMode === "page" && panel && pIdx < this.panels.length - 1) {
        const pageHoldT = Math.max(panel.startMs, panel.endMs - 1);
        if (prevT < pageHoldT && nextT >= pageHoldT) {
          this._renderAt(pageHoldT, true);
          this.pause(true);
          this._showBadge(
            this.isMangaPage ? "Fin de página · Espacio para continuar" : "Fin de panel · Espacio para continuar"
          );
          return;
        }
      }

      if (nextT >= this.totalDurationMs) {
        this._renderAt(this.totalDurationMs);
        this.pause(true);
        return;
      }

      this._renderAt(nextT, true);
      this.rafId = requestAnimationFrame((now) => this._tick(now));
    }

    play() {
      if (this.destroyed || this.playing) return;
      if (this.diagnostic) this._toggleDiagnostic(false);
      if (this.currentTimeMs >= this.totalDurationMs) {
        this.seekTo(0);
      }
      this.playing = true;
      this.lastFrameTs = null;
      this.els.btnPlay.textContent = "⏸";
      this.rafId = requestAnimationFrame((now) => this._tick(now));
    }

    pause(silent = false) {
      this.playing = false;
      this.lastFrameTs = null;
      if (this.rafId != null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.els?.btnPlay) {
        this.els.btnPlay.textContent = "▶";
      }
      if (!silent) this._showBadge("⏸ Pausado");
    }

    togglePlay() {
      if (this.playing) {
        this.pause();
      } else {
        this.play();
      }
    }

    seekTo(ms) {
      this._finishFade();
      this.lastFrameTs = null;
      this._renderAt(ms);
    }

    stepPanel(delta) {
      const nextIdx = clamp(this.activePanelIdx + delta, 0, this.panels.length - 1);
      const target = this.panels[nextIdx];
      if (!target) return;
      this.seekTo(target.startMs + 10);
      const unitLabel = this.isMangaPage ? "Pág" : "Panel";
      this._showBadge(`${unitLabel} ${target.index} / ${this.panels.length}`);
    }

    stepBeat(delta) {
      if (this.allBeats.length === 0) {
        this.stepPanel(delta);
        return;
      }
      if (delta > 0) {
        const next = this.allBeats.find((b) => b > this.currentTimeMs);
        this.seekTo(next !== undefined ? next : this.totalDurationMs);
      } else {
        let prev = 0;
        for (const b of this.allBeats) {
          if (b < this.currentTimeMs) prev = b;
          else break;
        }
        this.seekTo(prev);
      }
    }

    destroy() {
      this.destroyed = true;
      if (this.diagnostic) this._toggleDiagnostic(false);
      this.pause(true);
      this._finishFade();
      this.observer?.disconnect();
      if (this.badgeTimer) clearTimeout(this.badgeTimer);
      if (this._onResize) window.removeEventListener("resize", this._onResize);
    }
  }

  window.YomioriMotionPlayer = YomioriMotionPlayer;
})();
