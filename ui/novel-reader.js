(function (root) {
  "use strict";

  const FONT_STACKS = {
    serif: '"Fraunces", "Georgia", "Times New Roman", serif',
    sans: '"Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif',
    atkinson: '"Atkinson Hyperlegible", "Segoe UI", system-ui, sans-serif',
    lexend: '"Lexend", "Segoe UI", system-ui, sans-serif',
    opendyslexic: '"OpenDyslexic", "Lexend", "Segoe UI", sans-serif',
    mono: '"JetBrains Mono", ui-monospace, monospace',
  };

  const DEFAULT_NOVEL_SETTINGS = {
    novel_font_size: 19,
    novel_theme: "dark",
    novel_font_family: "serif",
    novel_line_height: 1.78,
    novel_paragraph_spacing: 1.05,
    novel_max_width: 66,
    novel_text_align: "left",
    novel_text_indent: false,
    novel_letter_spacing: 0.0,
    novel_word_spacing: 0.0,
    novel_dyslexia_mode: false,
    novel_bionic_reading: false,
    novel_reading_ruler: false,
    novel_immersive_scroll: true,
    novel_tts_rate: 1.0,
    novel_tts_expressiveness: "dramatic",
    novel_tts_language: "auto",
    novel_tts_voice: null,
    novel_tts_dialogue_voice: null,
    novel_tts_voice_en: null,
    novel_tts_dialogue_voice_en: null,
    novel_tts_llm_enabled: false,
    novel_tts_llm_endpoint: "http://127.0.0.1:11434/v1/chat/completions",
    novel_tts_llm_model: "llama3.2",
    novel_tts_llm_api_key: "",
  };

  const THEME_LIST = ["dark", "amoled", "sepia", "paper", "cream", "sage"];

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function formatBionicText(plainText) {
    const escaped = escapeHtml(plainText);
    return escaped.replace(/([A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]{2,})/g, (word) => {
      const lead = word.length <= 3 ? 1 : Math.ceil(word.length * 0.42);
      return `<b class="bionic-lead">${word.slice(0, lead)}</b>${word.slice(lead)}`;
    });
  }

  function highlightQueryHtml(plainText, query, useBionic) {
    if (!query) {
      return useBionic ? formatBionicText(plainText) : escapeHtml(plainText);
    }
    const rx = new RegExp(`(${escapeRegex(query)})`, "gi");
    const parts = plainText.split(rx);
    return parts
      .map((part, idx) => {
        if (idx % 2 === 1) {
          return `<mark class="novel-find-hit">${escapeHtml(part)}</mark>`;
        }
        return useBionic ? formatBionicText(part) : escapeHtml(part);
      })
      .join("");
  }

  class NovelReaderController {
    constructor() {
      this.host = null;
      this.active = false;
      this.paragraphs = [];
      this.wordCount = 0;
      this.seriesKey = "";
      this.seriesTitle = "";
      this.chapterId = "";
      this.chapterTitle = "";
      this.language = "es";

      this.settings = { ...DEFAULT_NOVEL_SETTINGS };
      this.persistTimer = null;
      this.progressTimer = null;
      this.lastScrollTop = 0;
      this.currentProgress = 0;
      this.currentParagraphIndex = 0;
      this.focusedParagraph = -1;

      this.searchQuery = "";
      this.searchHits = [];
      this.searchHitIndex = -1;

      this.tts = null;
      this.bound = false;
    }

    init(host) {
      this.host = host;
      if (this.bound) return;
      this.bound = true;

      if (root.NovelTTS) {
        this.tts = new root.NovelTTS.ExpressiveNovelTTS({
          invokeLlm: (args) => this.host.invoke("analyze_novel_narration_llm", args),
          onStateChange: (state) => this._syncTtsControls(state),
          onSegmentStart: (info) => this._onTtsSegmentStart(info),
          onChapterEnd: () => {
            this._clearTtsHighlight();
            this.host.showToast("Fin de la narración del capítulo.");
          },
          onLlmStatus: (msg) => {
            const el = document.getElementById("tts-llm-status");
            if (el) el.textContent = msg;
          },
        });
      }

      this._bindUiEvents();
      this._bindStageEvents();
      this._bindVoices();
    }

    syncFromAppSettings(appSettings) {
      if (!appSettings) return;
      this.settings = {
        ...DEFAULT_NOVEL_SETTINGS,
        ...Object.fromEntries(
          Object.keys(DEFAULT_NOVEL_SETTINGS)
            .filter((k) => appSettings[k] !== undefined)
            .map((k) => [k, appSettings[k]])
        ),
      };
      this._syncPopoverInputs();
      this._syncTtsOptions();
      if (this.active) {
        this.applyStyles();
      }
    }

    mount({ stage, content, series, chapter }) {
      this.active = true;
      this.paragraphs = Array.isArray(content.paragraphs) ? content.paragraphs : [];
      this.wordCount = this.paragraphs.reduce(
        (acc, p) => acc + String(p || "").trim().split(/\s+/).filter(Boolean).length,
        0
      );
      this.seriesKey = `${series.source_id}:${series.id}`;
      this.seriesTitle = series.title || "";
      this.chapterId = chapter.id || "";
      this.chapterTitle = chapter.title || content.title || "";
      this.language = (chapter.language || "es").toLowerCase();
      this.focusedParagraph = -1;
      this.searchQuery = "";
      this.searchHits = [];
      this.searchHitIndex = -1;

      if (this.tts) {
        this.tts.setChapter(this.paragraphs, chapter.language || "");
        this._syncTtsOptions();
        this._populateVoices();
      }

      this._closeAllPopovers(false);
      document.getElementById("novel-progress-track")?.classList.remove("hidden");
      document.getElementById("reader-bg-select")?.classList.add("hidden");

      this._renderArticle(stage, content.title || this.chapterTitle);
      this.applyStyles();
      this._syncPopoverInputs();
      this._refreshBookmarkBadges();
      this._renderBookmarksDrawer();
      this._restoreProgress(stage);
      this._updateProgressUi(stage);
    }

    unmount() {
      if (this.active) {
        this._flushProgressNow();
      }
      this.active = false;
      this._closeAllPopovers(true);
      if (this.tts) {
        this.tts.stop();
      }
      const stage = document.getElementById("reader-stage");
      if (stage) {
        THEME_LIST.forEach((t) => stage.classList.remove(`is-novel-${t}`));
      }
      document.getElementById("reader-overlay")?.classList.remove("bar-auto-hidden");
      document.getElementById("novel-progress-track")?.classList.add("hidden");
      document.getElementById("novel-reading-ruler")?.classList.add("hidden");
      document.getElementById("reader-bg-select")?.classList.remove("hidden");
    }

    handleKeydown(e) {
      if (!this.active) return false;

      // Ctrl+F -> open in-chapter search
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        this.openSearchBar();
        return true;
      }

      const targetTag = e.target?.tagName;
      const inInput =
        targetTag === "INPUT" ||
        targetTag === "SELECT" ||
        targetTag === "TEXTAREA" ||
        e.target?.isContentEditable;

      if (e.key === "Escape") {
        const anyOpen = this._hasOpenFloatingPanel();
        if (anyOpen) {
          this._closeAllPopovers(false);
          return true;
        }
        return false;
      }

      if (inInput) return false;

      if (e.key === "ArrowDown" && this.settings.novel_reading_ruler) {
        e.preventDefault();
        this._stepRulerParagraph(1);
        return true;
      }
      if (e.key === "ArrowUp" && this.settings.novel_reading_ruler) {
        e.preventDefault();
        this._stepRulerParagraph(-1);
        return true;
      }
      if (e.code === "Space" && !document.getElementById("novel-tts-bar")?.classList.contains("hidden")) {
        e.preventDefault();
        this.tts?.togglePlay();
        return true;
      }
      return false;
    }

    _progressKey() {
      return `${this.seriesKey}::${this.chapterId}`;
    }

    _renderArticle(stage, title) {
      const hasPrev = this.host.hasPrevChapter();
      const hasNext = this.host.hasNextChapter();
      const parasHtml = this.paragraphs.length
        ? this.paragraphs
            .map((p, idx) => {
              const body = highlightQueryHtml(p, this.searchQuery, this.settings.novel_bionic_reading);
              return `
                <div class="novel-para-wrap" data-pidx="${idx}">
                  <p class="novel-para" data-pidx="${idx}">${body}</p>
                  <div class="novel-para-actions" aria-label="Acciones de párrafo">
                    <button type="button" class="novel-para-btn" data-action="tts" data-pidx="${idx}" title="Narrar desde aquí">🔊</button>
                    <button type="button" class="novel-para-btn" data-action="bookmark" data-pidx="${idx}" title="Marcar o añadir nota">🔖</button>
                  </div>
                </div>`;
            })
            .join("")
        : `<p class="novel-para">No se encontró texto legible en este capítulo.</p>`;

      stage.innerHTML = `
        <div class="novel-surface theme-${escapeHtml(this.settings.novel_theme)}" id="novel-surface">
          <article class="novel-article" id="novel-article">
            <h1>${escapeHtml(title)}</h1>
            <div class="novel-meta-line">${this.wordCount.toLocaleString("es-ES")} palabras · ~${Math.max(1, Math.ceil(this.wordCount / 220))} min de lectura</div>
            ${parasHtml}
            <footer class="novel-chapter-footer">
              <button type="button" class="btn-ghost" id="novel-footer-prev" ${hasPrev ? "" : "disabled"}>← Capítulo anterior</button>
              <button type="button" class="btn-ghost" id="novel-footer-top">↑ Volver arriba</button>
              <button type="button" class="btn-primary" id="novel-footer-next" ${hasNext ? "" : "disabled"}>Siguiente capítulo →</button>
            </footer>
          </article>
        </div>
      `;

      stage.querySelector("#novel-footer-prev")?.addEventListener("click", () => this.host.prevChapter());
      stage.querySelector("#novel-footer-next")?.addEventListener("click", () => this.host.nextChapter());
      stage.querySelector("#novel-footer-top")?.addEventListener("click", () => {
        stage.scrollTo({ top: 0, behavior: "smooth" });
      });

      const article = stage.querySelector("#novel-article");
      article?.addEventListener("click", (e) => {
        const btn = e.target.closest(".novel-para-btn");
        if (!btn) return;
        const pidx = Number(btn.dataset.pidx);
        if (btn.dataset.action === "tts") {
          this.openTtsBar();
          this.tts?.play(pidx);
        } else if (btn.dataset.action === "bookmark") {
          this._openBookmarkPrompt(pidx);
        }
      });

      article?.addEventListener("dblclick", (e) => {
        const p = e.target.closest(".novel-para");
        if (!p) return;
        const pidx = Number(p.dataset.pidx);
        if (!Number.isNaN(pidx) && !document.getElementById("novel-tts-bar")?.classList.contains("hidden")) {
          this.tts?.play(pidx);
        }
      });
    }

    _rerenderParagraphBodies() {
      const nodes = document.querySelectorAll("#novel-article .novel-para[data-pidx]");
      nodes.forEach((node) => {
        const idx = Number(node.dataset.pidx);
        const raw = this.paragraphs[idx] ?? "";
        node.innerHTML = highlightQueryHtml(raw, this.searchQuery, this.settings.novel_bionic_reading);
      });
      if (this.searchQuery) {
        this._collectSearchHits();
      }
    }

    applyStyles() {
      const stage = document.getElementById("reader-stage");
      const surface = document.getElementById("novel-surface");
      const article = document.getElementById("novel-article");
      if (!stage || !surface || !article) return;

      const theme = THEME_LIST.includes(this.settings.novel_theme) ? this.settings.novel_theme : "dark";
      THEME_LIST.forEach((t) => {
        stage.classList.remove(`is-novel-${t}`);
        surface.classList.remove(`theme-${t}`);
      });
      stage.classList.add(`is-novel-${theme}`);
      surface.classList.add(`theme-${theme}`);

      const stack = FONT_STACKS[this.settings.novel_font_family] || FONT_STACKS.serif;
      article.style.setProperty("--novel-font-size", `${this.settings.novel_font_size}px`);
      article.style.setProperty("--novel-font-family", stack);
      article.style.setProperty("--novel-line-height", String(this.settings.novel_line_height));
      article.style.setProperty("--novel-para-gap", `${this.settings.novel_paragraph_spacing}em`);
      article.style.setProperty("--novel-max-width", `${this.settings.novel_max_width}ch`);
      article.style.setProperty("--novel-text-align", this.settings.novel_text_align === "justify" ? "justify" : "left");
      article.style.setProperty("--novel-text-indent", this.settings.novel_text_indent ? "1.6em" : "0");
      article.style.setProperty("--novel-letter-spacing", `${this.settings.novel_letter_spacing}em`);
      article.style.setProperty("--novel-word-spacing", `${this.settings.novel_word_spacing}em`);

      article.classList.toggle("is-dyslexia", !!this.settings.novel_dyslexia_mode);
      article.classList.toggle("has-ruler", !!this.settings.novel_reading_ruler);

      const ruler = document.getElementById("novel-reading-ruler");
      if (ruler) {
        ruler.classList.toggle("hidden", !this.active || !this.settings.novel_reading_ruler);
      }
    }

    _patchSettings(patch, rerenderBodies = false) {
      Object.assign(this.settings, patch);
      this.applyStyles();
      if (rerenderBodies) {
        this._rerenderParagraphBodies();
      }
      this._syncPopoverInputs();
      this._syncTtsOptions();

      clearTimeout(this.persistTimer);
      this.persistTimer = setTimeout(() => {
        this.host.persistSettingsPatch({ ...this.settings });
      }, 320);
    }

    _syncPopoverInputs() {
      const s = this.settings;
      const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.value = String(val);
      };
      const setText = (id, txt) => {
        const el = document.getElementById(id);
        if (el) el.textContent = txt;
      };
      const setCheck = (id, checked) => {
        const el = document.getElementById(id);
        if (el) el.checked = !!checked;
      };

      setVal("novel-opt-font-size", s.novel_font_size);
      setText("novel-opt-font-size-val", `${s.novel_font_size}px`);
      setVal("novel-opt-font-family", s.novel_font_family);
      setVal("novel-opt-line-height", s.novel_line_height);
      setText("novel-opt-line-height-val", Number(s.novel_line_height).toFixed(2));
      setVal("novel-opt-para-gap", s.novel_paragraph_spacing);
      setText("novel-opt-para-gap-val", `${Number(s.novel_paragraph_spacing).toFixed(2)}em`);
      setVal("novel-opt-max-width", s.novel_max_width);
      setText("novel-opt-max-width-val", `${s.novel_max_width}ch`);
      setVal("novel-opt-letter-spacing", s.novel_letter_spacing);
      setText("novel-opt-letter-spacing-val", `${Number(s.novel_letter_spacing).toFixed(2)}em`);
      setVal("novel-opt-word-spacing", s.novel_word_spacing);
      setText("novel-opt-word-spacing-val", `${Number(s.novel_word_spacing).toFixed(2)}em`);

      setCheck("novel-opt-indent", s.novel_text_indent);
      setCheck("novel-opt-dyslexia", s.novel_dyslexia_mode);
      setCheck("novel-opt-bionic", s.novel_bionic_reading);
      setCheck("novel-opt-ruler", s.novel_reading_ruler);
      setCheck("novel-opt-immersive", s.novel_immersive_scroll);

      document.querySelectorAll("#novel-theme-swatches .novel-swatch").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.theme === s.novel_theme);
      });
      document.querySelectorAll("#novel-align-group .pill").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.align === s.novel_text_align);
      });

      setVal("tts-rate-range", s.novel_tts_rate);
      setText("tts-rate-val", `${Number(s.novel_tts_rate).toFixed(2)}x`);
      setVal("tts-lang-select", s.novel_tts_language || "auto");
      setVal("tts-expressiveness-select", s.novel_tts_expressiveness);
      setCheck("tts-llm-enabled", s.novel_tts_llm_enabled);
      setVal("tts-llm-endpoint", s.novel_tts_llm_endpoint || "");
      setVal("tts-llm-model", s.novel_tts_llm_model || "");
      setVal("tts-llm-apikey", s.novel_tts_llm_api_key || "");
    }

    _syncTtsOptions() {
      if (!this.tts) return;
      this.tts.updateOptions({
        baseRate: Number(this.settings.novel_tts_rate) || 1.0,
        expressiveness: this.settings.novel_tts_expressiveness || "dramatic",
        languageMode: this.settings.novel_tts_language || "auto",
        narratorVoiceName: this.settings.novel_tts_voice || null,
        dialogueVoiceName: this.settings.novel_tts_dialogue_voice || null,
        narratorVoiceEn: this.settings.novel_tts_voice_en || null,
        dialogueVoiceEn: this.settings.novel_tts_dialogue_voice_en || null,
        llmConfig: {
          enabled: !!this.settings.novel_tts_llm_enabled,
          endpoint: this.settings.novel_tts_llm_endpoint || DEFAULT_NOVEL_SETTINGS.novel_tts_llm_endpoint,
          model: this.settings.novel_tts_llm_model || DEFAULT_NOVEL_SETTINGS.novel_tts_llm_model,
          apiKey: this.settings.novel_tts_llm_api_key || "",
        },
      });
    }

    _activeTtsLang() {
      return this.tts ? this.tts.getEffectiveLanguage() : "es";
    }

    _populateVoices() {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
      const voices = window.speechSynthesis.getVoices() || [];
      const selMain = document.getElementById("tts-voice-select");
      const selDlg = document.getElementById("tts-dialogue-voice-select");
      const warnEl = document.getElementById("tts-voice-warning");
      const lblMain = document.getElementById("tts-voice-label");
      const lblDlg = document.getElementById("tts-dialogue-voice-label");
      if (!selMain || !selDlg) return;

      const activeLang = this._activeTtsLang();
      const isEn = activeLang === "en";
      const langTag = isEn ? "English" : "Español";
      if (lblMain) lblMain.textContent = `Voz narrador (${langTag})`;
      if (lblDlg) lblDlg.textContent = `Voz diálogos (${langTag}, opcional)`;

      const autoOpt = document.querySelector('#tts-lang-select option[value="auto"]');
      if (autoOpt) {
        const detected = (this.tts?.language || "es").toUpperCase();
        autoOpt.textContent = `Idioma: Auto (${detected})`;
      }

      const enVoices = voices.filter((v) => (v.lang || "").toLowerCase().startsWith("en"));
      const esVoices = voices.filter((v) => (v.lang || "").toLowerCase().startsWith("es"));
      const otherVoices = voices.filter((v) => {
        const l = (v.lang || "").toLowerCase();
        return !l.startsWith("en") && !l.startsWith("es");
      });

      const renderGroup = (label, list) => {
        if (!list.length) return "";
        const items = [...list]
          .sort((a, b) => (a.name || "").localeCompare(b.name || ""))
          .map((v) => `<option value="${escapeHtml(v.name)}">${escapeHtml(v.name)} (${escapeHtml(v.lang)})</option>`)
          .join("");
        return `<optgroup label="${label}">${items}</optgroup>`;
      };

      const groups = isEn
        ? renderGroup("English", enVoices) + renderGroup("Español", esVoices) + renderGroup("Otros idiomas", otherVoices)
        : renderGroup("Español", esVoices) + renderGroup("English", enVoices) + renderGroup("Otros idiomas", otherVoices);

      selMain.innerHTML = `<option value="">Automática (mejor voz ${langTag})</option>${groups}`;
      selDlg.innerHTML = `<option value="">Misma voz (variación de tono)</option>${groups}`;

      const savedMain = isEn ? this.settings.novel_tts_voice_en : this.settings.novel_tts_voice;
      const savedDlg = isEn ? this.settings.novel_tts_dialogue_voice_en : this.settings.novel_tts_dialogue_voice;
      if (savedMain) selMain.value = savedMain;
      if (savedDlg) selDlg.value = savedDlg;

      if (warnEl) {
        if (isEn && enVoices.length === 0) {
          warnEl.textContent =
            "No se detectaron voces en inglés instaladas en Windows. Puedes añadirlas gratis en Configuración de Windows → Hora e idioma → Voz → Agregar voces (Inglés).";
          warnEl.classList.remove("hidden");
        } else if (!isEn && esVoices.length === 0) {
          warnEl.textContent =
            "No se detectaron voces en español instaladas en Windows. Puedes añadirlas en Configuración de Windows → Hora e idioma → Voz.";
          warnEl.classList.remove("hidden");
        } else {
          warnEl.classList.add("hidden");
        }
      }
    }

    _bindVoices() {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
      this._populateVoices();
      window.speechSynthesis.onvoiceschanged = () => this._populateVoices();
    }

    _bindUiEvents() {
      // Toolbar buttons
      document.getElementById("btn-novel-aa")?.addEventListener("click", (e) => {
        e.stopPropagation();
        const pop = document.getElementById("novel-aa-popover");
        const willOpen = pop?.classList.contains("hidden");
        this._closeAllPopovers(false);
        if (willOpen) {
          pop.classList.remove("hidden");
          document.getElementById("reader-overlay")?.classList.remove("bar-auto-hidden");
        }
      });

      document.getElementById("btn-novel-tts")?.addEventListener("click", () => {
        const bar = document.getElementById("novel-tts-bar");
        if (bar?.classList.contains("hidden")) {
          this.openTtsBar();
        } else {
          this.tts?.stop();
          bar.classList.add("hidden");
        }
      });

      document.getElementById("btn-novel-search")?.addEventListener("click", () => {
        const bar = document.getElementById("novel-search-bar");
        if (bar?.classList.contains("hidden")) {
          this.openSearchBar();
        } else {
          this.closeSearchBar();
        }
      });

      document.getElementById("btn-novel-bookmarks")?.addEventListener("click", () => {
        const drawer = document.getElementById("novel-bookmarks-drawer");
        const willOpen = drawer?.classList.contains("hidden");
        document.getElementById("novel-aa-popover")?.classList.add("hidden");
        if (willOpen) {
          this._renderBookmarksDrawer();
          drawer.classList.remove("hidden");
        } else {
          drawer.classList.add("hidden");
        }
      });

      // Popover Aa controls
      document.getElementById("novel-opt-font-size")?.addEventListener("input", (e) => {
        this._patchSettings({ novel_font_size: Number(e.target.value) });
      });
      document.getElementById("novel-opt-font-family")?.addEventListener("change", (e) => {
        this._patchSettings({ novel_font_family: e.target.value });
      });
      document.getElementById("novel-opt-line-height")?.addEventListener("input", (e) => {
        this._patchSettings({ novel_line_height: Number(e.target.value) });
      });
      document.getElementById("novel-opt-para-gap")?.addEventListener("input", (e) => {
        this._patchSettings({ novel_paragraph_spacing: Number(e.target.value) });
      });
      document.getElementById("novel-opt-max-width")?.addEventListener("input", (e) => {
        this._patchSettings({ novel_max_width: Number(e.target.value) });
      });
      document.getElementById("novel-opt-letter-spacing")?.addEventListener("input", (e) => {
        this._patchSettings({ novel_letter_spacing: Number(e.target.value) });
      });
      document.getElementById("novel-opt-word-spacing")?.addEventListener("input", (e) => {
        this._patchSettings({ novel_word_spacing: Number(e.target.value) });
      });
      document.getElementById("novel-opt-indent")?.addEventListener("change", (e) => {
        this._patchSettings({ novel_text_indent: e.target.checked });
      });
      document.getElementById("novel-opt-immersive")?.addEventListener("change", (e) => {
        this._patchSettings({ novel_immersive_scroll: e.target.checked });
        if (!e.target.checked) {
          document.getElementById("reader-overlay")?.classList.remove("bar-auto-hidden");
        }
      });

      // Dyslexia master toggle
      document.getElementById("novel-opt-dyslexia")?.addEventListener("change", (e) => {
        const enabled = e.target.checked;
        if (enabled) {
          const nextTheme = this.settings.novel_theme === "paper" ? "cream" : this.settings.novel_theme;
          this._patchSettings({
            novel_dyslexia_mode: true,
            novel_font_family: "opendyslexic",
            novel_text_align: "left",
            novel_text_indent: false,
            novel_line_height: Math.max(1.95, this.settings.novel_line_height),
            novel_paragraph_spacing: Math.max(1.35, this.settings.novel_paragraph_spacing),
            novel_letter_spacing: Math.max(0.05, this.settings.novel_letter_spacing),
            novel_word_spacing: Math.max(0.14, this.settings.novel_word_spacing),
            novel_theme: nextTheme,
          });
          this.host.showToast("Modo Dislexia activado (OpenDyslexic + espaciado amplio).");
        } else {
          this._patchSettings({
            novel_dyslexia_mode: false,
            novel_font_family: "serif",
            novel_line_height: DEFAULT_NOVEL_SETTINGS.novel_line_height,
            novel_paragraph_spacing: DEFAULT_NOVEL_SETTINGS.novel_paragraph_spacing,
            novel_letter_spacing: 0.0,
            novel_word_spacing: 0.0,
          });
        }
      });

      document.getElementById("novel-opt-bionic")?.addEventListener("change", (e) => {
        this._patchSettings({ novel_bionic_reading: e.target.checked }, true);
      });

      document.getElementById("novel-opt-ruler")?.addEventListener("change", (e) => {
        this._patchSettings({ novel_reading_ruler: e.target.checked });
      });

      document.querySelectorAll("#novel-theme-swatches .novel-swatch").forEach((btn) => {
        btn.addEventListener("click", () => {
          this._patchSettings({ novel_theme: btn.dataset.theme });
        });
      });

      document.querySelectorAll("#novel-align-group .pill").forEach((btn) => {
        btn.addEventListener("click", () => {
          this._patchSettings({ novel_text_align: btn.dataset.align });
        });
      });

      document.getElementById("btn-novel-reset-aa")?.addEventListener("click", () => {
        this._patchSettings({ ...DEFAULT_NOVEL_SETTINGS }, true);
        this.host.showToast("Ajustes de novela restablecidos.");
      });

      // TTS Bar controls
      document.getElementById("tts-btn-play")?.addEventListener("click", () => {
        if (!this.tts?.isSupported()) {
          this.host.showToast("Tu sistema no expone voces de síntesis de voz.");
          return;
        }
        const startIdx = this.tts.state === "idle" ? this.currentParagraphIndex : null;
        this.tts.togglePlay(startIdx);
      });
      document.getElementById("tts-btn-stop")?.addEventListener("click", () => {
        this.tts?.stop();
        this._clearTtsHighlight();
      });
      document.getElementById("tts-btn-prev")?.addEventListener("click", () => this.tts?.stepParagraph(-1));
      document.getElementById("tts-btn-next")?.addEventListener("click", () => this.tts?.stepParagraph(1));
      document.getElementById("tts-btn-close")?.addEventListener("click", () => {
        this.tts?.stop();
        this._clearTtsHighlight();
        document.getElementById("novel-tts-bar")?.classList.add("hidden");
      });
      document.getElementById("tts-btn-settings")?.addEventListener("click", () => {
        document.getElementById("tts-advanced-panel")?.classList.toggle("hidden");
      });
      document.getElementById("tts-rate-range")?.addEventListener("input", (e) => {
        this._patchSettings({ novel_tts_rate: Number(e.target.value) });
      });
      document.getElementById("tts-lang-select")?.addEventListener("change", (e) => {
        this._patchSettings({ novel_tts_language: e.target.value });
        this._populateVoices();
        if (this.tts?.state === "playing") {
          this.tts.play(this.tts.paragraphIndex);
        }
      });
      document.getElementById("tts-expressiveness-select")?.addEventListener("change", (e) => {
        this._patchSettings({ novel_tts_expressiveness: e.target.value });
      });
      document.getElementById("tts-voice-select")?.addEventListener("change", (e) => {
        const key = this._activeTtsLang() === "en" ? "novel_tts_voice_en" : "novel_tts_voice";
        this._patchSettings({ [key]: e.target.value || null });
      });
      document.getElementById("tts-dialogue-voice-select")?.addEventListener("change", (e) => {
        const key = this._activeTtsLang() === "en" ? "novel_tts_dialogue_voice_en" : "novel_tts_dialogue_voice";
        this._patchSettings({ [key]: e.target.value || null });
      });
      document.getElementById("tts-llm-enabled")?.addEventListener("change", (e) => {
        this._patchSettings({ novel_tts_llm_enabled: e.target.checked });
        const st = document.getElementById("tts-llm-status");
        if (st) st.textContent = e.target.checked ? "Director LLM listo (analiza al narrar)" : "Motor local activo";
      });
      document.getElementById("tts-llm-endpoint")?.addEventListener("change", (e) => {
        this._patchSettings({ novel_tts_llm_endpoint: e.target.value.trim() });
      });
      document.getElementById("tts-llm-model")?.addEventListener("change", (e) => {
        this._patchSettings({ novel_tts_llm_model: e.target.value.trim() });
      });
      document.getElementById("tts-llm-apikey")?.addEventListener("change", (e) => {
        this._patchSettings({ novel_tts_llm_api_key: e.target.value.trim() });
      });

      // Search bar controls
      const searchInput = document.getElementById("novel-search-input");
      searchInput?.addEventListener("input", (e) => {
        this.searchQuery = e.target.value.trim();
        this._rerenderParagraphBodies();
        this._collectSearchHits();
        if (this.searchHits.length) this._jumpToSearchHit(0);
      });
      searchInput?.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          this._stepSearchHit(e.shiftKey ? -1 : 1);
        } else if (e.key === "Escape") {
          this.closeSearchBar();
        }
      });
      document.getElementById("novel-search-prev")?.addEventListener("click", () => this._stepSearchHit(-1));
      document.getElementById("novel-search-next")?.addEventListener("click", () => this._stepSearchHit(1));
      document.getElementById("novel-search-close")?.addEventListener("click", () => this.closeSearchBar());

      // Bookmarks drawer close
      document.getElementById("btn-bookmarks-close")?.addEventListener("click", () => {
        document.getElementById("novel-bookmarks-drawer")?.classList.add("hidden");
      });

      // Click outside popover closes Aa
      document.addEventListener("click", (e) => {
        if (!this.active) return;
        const pop = document.getElementById("novel-aa-popover");
        if (pop && !pop.classList.contains("hidden")) {
          if (!pop.contains(e.target) && !e.target.closest("#btn-novel-aa")) {
            pop.classList.add("hidden");
          }
        }
      });
    }

    _bindStageEvents() {
      const stage = document.getElementById("reader-stage");
      const overlay = document.getElementById("reader-overlay");
      if (!stage || !overlay) return;

      stage.addEventListener("scroll", () => {
        if (!this.active) return;
        this._updateProgressUi(stage);
        this._scheduleProgressSave();

        if (this.settings.novel_immersive_scroll && !this._hasOpenFloatingPanel()) {
          const top = stage.scrollTop;
          if (top > 120 && top > this.lastScrollTop + 12) {
            overlay.classList.add("bar-auto-hidden");
          } else if (top < this.lastScrollTop - 8 || top <= 40) {
            overlay.classList.remove("bar-auto-hidden");
          }
          this.lastScrollTop = top;
        }
      });

      overlay.addEventListener("mousemove", (e) => {
        if (!this.active) return;
        if (this.settings.novel_immersive_scroll && e.clientY <= 38) {
          overlay.classList.remove("bar-auto-hidden");
        }
        if (this.settings.novel_reading_ruler) {
          const ruler = document.getElementById("novel-reading-ruler");
          if (ruler && !ruler.classList.contains("hidden")) {
            ruler.style.top = `${Math.max(48, e.clientY - 22)}px`;
          }
        }
      });
    }

    _hasOpenFloatingPanel() {
      return (
        !document.getElementById("novel-aa-popover")?.classList.contains("hidden") ||
        !document.getElementById("novel-search-bar")?.classList.contains("hidden") ||
        !document.getElementById("novel-bookmarks-drawer")?.classList.contains("hidden")
      );
    }

    _closeAllPopovers(includeTts) {
      document.getElementById("novel-aa-popover")?.classList.add("hidden");
      document.getElementById("novel-bookmarks-drawer")?.classList.add("hidden");
      this.closeSearchBar();
      if (includeTts) {
        document.getElementById("novel-tts-bar")?.classList.add("hidden");
      }
    }

    openTtsBar() {
      document.getElementById("novel-tts-bar")?.classList.remove("hidden");
      document.getElementById("reader-overlay")?.classList.remove("bar-auto-hidden");
    }

    openSearchBar() {
      const bar = document.getElementById("novel-search-bar");
      bar?.classList.remove("hidden");
      document.getElementById("reader-overlay")?.classList.remove("bar-auto-hidden");
      const input = document.getElementById("novel-search-input");
      input?.focus();
      input?.select();
    }

    closeSearchBar() {
      const bar = document.getElementById("novel-search-bar");
      if (bar) bar.classList.add("hidden");
      if (this.searchQuery) {
        this.searchQuery = "";
        this.searchHits = [];
        this.searchHitIndex = -1;
        this._rerenderParagraphBodies();
      }
      const countEl = document.getElementById("novel-search-count");
      if (countEl) countEl.textContent = "0 / 0";
    }

    _collectSearchHits() {
      this.searchHits = Array.from(document.querySelectorAll("#novel-article mark.novel-find-hit"));
      this.searchHitIndex = this.searchHits.length ? 0 : -1;
      const countEl = document.getElementById("novel-search-count");
      if (countEl) {
        countEl.textContent = this.searchHits.length ? `1 / ${this.searchHits.length}` : "0 / 0";
      }
    }

    _jumpToSearchHit(idx) {
      if (!this.searchHits.length) return;
      this.searchHits.forEach((el) => el.classList.remove("is-current"));
      const safe = ((idx % this.searchHits.length) + this.searchHits.length) % this.searchHits.length;
      this.searchHitIndex = safe;
      const el = this.searchHits[safe];
      el.classList.add("is-current");
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      const countEl = document.getElementById("novel-search-count");
      if (countEl) countEl.textContent = `${safe + 1} / ${this.searchHits.length}`;
    }

    _stepSearchHit(delta) {
      if (!this.searchHits.length) return;
      this._jumpToSearchHit(this.searchHitIndex + delta);
    }

    _stepRulerParagraph(delta) {
      const wraps = document.querySelectorAll("#novel-article .novel-para-wrap");
      if (!wraps.length) return;
      wraps.forEach((w) => w.classList.remove("is-ruler-focus"));
      this.focusedParagraph = Math.min(wraps.length - 1, Math.max(0, this.focusedParagraph + delta));
      const target = wraps[this.focusedParagraph];
      target.classList.add("is-ruler-focus");
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }

    _updateProgressUi(stage) {
      const maxScroll = Math.max(1, stage.scrollHeight - stage.clientHeight);
      const ratio = Math.min(1, Math.max(0, stage.scrollTop / maxScroll));
      this.currentProgress = Number(ratio.toFixed(4));

      // Estimate visible paragraph index
      const wraps = document.querySelectorAll("#novel-article .novel-para-wrap");
      if (wraps.length) {
        const stageTop = stage.getBoundingClientRect().top + 90;
        let visibleIdx = 0;
        for (let i = 0; i < wraps.length; i++) {
          if (wraps[i].getBoundingClientRect().top <= stageTop) {
            visibleIdx = i;
          } else {
            break;
          }
        }
        this.currentParagraphIndex = visibleIdx;
      }

      const pct = Math.round(ratio * 100);
      const fill = document.getElementById("novel-progress-fill");
      if (fill) fill.style.width = `${pct}%`;

      const wordsRemaining = Math.round(this.wordCount * (1 - ratio));
      const minsLeft = Math.max(0, Math.ceil(wordsRemaining / 220));
      const chip = document.getElementById("novel-progress-chip");
      if (chip) {
        chip.textContent = minsLeft > 0 ? `${pct}% · ~${minsLeft} min` : `${pct}%`;
      }
    }

    _scheduleProgressSave() {
      clearTimeout(this.progressTimer);
      this.progressTimer = setTimeout(() => this._flushProgressNow(), 850);
    }

    _flushProgressNow() {
      clearTimeout(this.progressTimer);
      if (!this.active || !this.seriesKey || !this.chapterId) return;
      const key = this._progressKey();
      const entry = {
        key,
        seriesKey: this.seriesKey,
        chapterId: this.chapterId,
        progress: this.currentProgress,
        paragraphIndex: this.currentParagraphIndex,
      };
      this.host.saveNovelProgress(entry);
    }

    _restoreProgress(stage) {
      const saved = this.host.getNovelProgress(this._progressKey());
      if (!saved || saved.progress <= 0.02) {
        stage.scrollTop = 0;
        return;
      }
      requestAnimationFrame(() => {
        const target = stage.querySelector(`.novel-para-wrap[data-pidx="${saved.paragraph_index}"]`);
        if (target) {
          target.scrollIntoView({ behavior: "auto", block: "start" });
          stage.scrollTop = Math.max(0, stage.scrollTop - 72);
        } else {
          const maxScroll = Math.max(0, stage.scrollHeight - stage.clientHeight);
          stage.scrollTop = Math.round(maxScroll * saved.progress);
        }
        this._updateProgressUi(stage);
      });
    }

    _syncTtsControls(state) {
      const playBtn = document.getElementById("tts-btn-play");
      const toolbarBtn = document.getElementById("btn-novel-tts");
      if (playBtn) {
        playBtn.textContent = state === "playing" ? "⏸ Pausar" : "▶ Narrar";
      }
      toolbarBtn?.classList.toggle("active", state === "playing");
      if (state === "idle") {
        this._clearTtsHighlight();
      }
    }

    _clearTtsHighlight() {
      document.querySelectorAll("#novel-article .novel-para-wrap.is-tts-active").forEach((el) => {
        el.classList.remove("is-tts-active");
      });
    }

    _onTtsSegmentStart({ paragraphIndex, segment, moodMeta, source }) {
      this._clearTtsHighlight();
      const wrap = document.querySelector(`#novel-article .novel-para-wrap[data-pidx="${paragraphIndex}"]`);
      if (wrap) {
        wrap.classList.add("is-tts-active");
        const rect = wrap.getBoundingClientRect();
        if (rect.top < 80 || rect.bottom > window.innerHeight - 130) {
          wrap.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }

      const badge = document.getElementById("tts-mood-badge");
      if (badge && moodMeta) {
        const llmTag = source === "llm" ? " · IA" : "";
        const speakerTag = segment?.speaker ? ` (${segment.speaker})` : "";
        badge.textContent = `${moodMeta.icon} ${moodMeta.label}${speakerTag}${llmTag}`;
        badge.dataset.mood = moodMeta.id;
      }

      const paraLabel = document.getElementById("tts-para-counter");
      if (paraLabel) {
        paraLabel.textContent = `Párrafo ${paragraphIndex + 1} / ${this.paragraphs.length}`;
      }
    }

    async _openBookmarkPrompt(paragraphIndex) {
      const existing = this.host
        .getNovelBookmarks()
        .find((b) => b.series_key === this.seriesKey && b.chapter_id === this.chapterId && b.paragraph_index === paragraphIndex);

      const drawer = document.getElementById("novel-bookmarks-drawer");
      drawer?.classList.remove("hidden");
      this._renderBookmarksDrawer(paragraphIndex, existing);
    }

    _refreshBookmarkBadges() {
      const bms = this.host
        .getNovelBookmarks()
        .filter((b) => b.series_key === this.seriesKey && b.chapter_id === this.chapterId);
      const markedSet = new Set(bms.map((b) => b.paragraph_index));
      document.querySelectorAll("#novel-article .novel-para-wrap").forEach((wrap) => {
        const pidx = Number(wrap.dataset.pidx);
        wrap.classList.toggle("is-bookmarked", markedSet.has(pidx));
      });
    }

    _renderBookmarksDrawer(editingParagraphIndex = null, existingBm = null) {
      const body = document.getElementById("novel-bookmarks-body");
      if (!body) return;

      const allSeriesBms = this.host
        .getNovelBookmarks()
        .filter((b) => b.series_key === this.seriesKey);

      let editorHtml = "";
      if (editingParagraphIndex !== null) {
        const excerpt = String(this.paragraphs[editingParagraphIndex] || "").slice(0, 140);
        editorHtml = `
          <div class="bm-editor">
            <div class="bm-editor-title">🔖 Párrafo #${editingParagraphIndex + 1}</div>
            <div class="bm-excerpt">“${escapeHtml(excerpt)}${excerpt.length >= 140 ? "…" : ""}”</div>
            <textarea id="bm-note-input" class="input-field" rows="3" placeholder="Añade una nota opcional sobre este pasaje...">${escapeHtml(existingBm?.note || "")}</textarea>
            <div class="bm-editor-actions">
              <button type="button" class="btn-primary btn-sm" id="bm-save-btn">Guardar marcador</button>
              <button type="button" class="btn-ghost btn-sm" id="bm-cancel-btn">Cancelar</button>
            </div>
          </div>
        `;
      }

      const listHtml = allSeriesBms.length
        ? allSeriesBms
            .map((bm) => {
              const isHere = bm.chapter_id === this.chapterId;
              return `
                <div class="bm-card ${isHere ? "is-current-ch" : ""}" data-bmid="${escapeHtml(bm.id)}">
                  <div class="bm-card-head">
                    <span class="bm-ch-label">${escapeHtml(bm.chapter_title)} · §${bm.paragraph_index + 1}</span>
                    <button type="button" class="btn-ghost btn-xs bm-del-btn" data-bmid="${escapeHtml(bm.id)}" title="Eliminar">✕</button>
                  </div>
                  <div class="bm-excerpt">“${escapeHtml(bm.excerpt)}”</div>
                  ${bm.note ? `<div class="bm-note">${escapeHtml(bm.note)}</div>` : ""}
                  ${isHere ? `<button type="button" class="btn-ghost btn-xs bm-jump-btn" data-pidx="${bm.paragraph_index}">Ir al párrafo →</button>` : ""}
                </div>
              `;
            })
            .join("")
        : `<div class="muted" style="padding:14px 4px;font-size:13px">Pasa el cursor sobre cualquier párrafo y pulsa 🔖 para guardar citas o notas.</div>`;

      body.innerHTML = `${editorHtml}<div class="bm-list">${listHtml}</div>`;

      if (editingParagraphIndex !== null) {
        body.querySelector("#bm-save-btn")?.addEventListener("click", async () => {
          const note = body.querySelector("#bm-note-input")?.value.trim() || "";
          const excerpt = String(this.paragraphs[editingParagraphIndex] || "").slice(0, 140);
          const id = existingBm?.id || `bm-${Date.now()}-${editingParagraphIndex}`;
          await this.host.upsertNovelBookmark({
            id,
            series_key: this.seriesKey,
            series_title: this.seriesTitle,
            chapter_id: this.chapterId,
            chapter_title: this.chapterTitle,
            paragraph_index: editingParagraphIndex,
            excerpt,
            note,
            created_at: existingBm?.created_at || "",
          });
          this._refreshBookmarkBadges();
          this._renderBookmarksDrawer();
          this.host.showToast("Marcador guardado.");
        });
        body.querySelector("#bm-cancel-btn")?.addEventListener("click", () => {
          this._renderBookmarksDrawer();
        });
      }

      body.querySelectorAll(".bm-jump-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const pidx = Number(btn.dataset.pidx);
          const wrap = document.querySelector(`#novel-article .novel-para-wrap[data-pidx="${pidx}"]`);
          wrap?.scrollIntoView({ behavior: "smooth", block: "center" });
          wrap?.classList.add("is-bm-flash");
          setTimeout(() => wrap?.classList.remove("is-bm-flash"), 1400);
        });
      });

      body.querySelectorAll(".bm-del-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
          await this.host.deleteNovelBookmark(btn.dataset.bmid);
          this._refreshBookmarkBadges();
          this._renderBookmarksDrawer();
        });
      });
    }
  }

  root.NovelReader = new NovelReaderController();
})(typeof window !== "undefined" ? window : globalThis);
