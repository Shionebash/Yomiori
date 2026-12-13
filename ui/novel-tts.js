(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.NovelTTS = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const MOOD_PROFILES = {
    neutral: {
      id: "neutral",
      icon: "📖",
      label: "Narración",
      rate: 1.0,
      pitch: 1.0,
      volume: 0.96,
      pauseBefore: 0,
      pauseAfter: 180,
    },
    suspense: {
      id: "suspense",
      icon: "🌑",
      label: "Suspenso",
      rate: 0.84,
      pitch: 0.9,
      volume: 0.86,
      pauseBefore: 240,
      pauseAfter: 520,
    },
    whisper: {
      id: "whisper",
      icon: "🤫",
      label: "Susurro",
      rate: 0.85,
      pitch: 0.92,
      volume: 0.68,
      pauseBefore: 210,
      pauseAfter: 380,
    },
    action: {
      id: "action",
      icon: "⚡",
      label: "Acción",
      rate: 1.13,
      pitch: 1.06,
      volume: 1.0,
      pauseBefore: 40,
      pauseAfter: 100,
    },
    shout: {
      id: "shout",
      icon: "🔥",
      label: "Intenso",
      rate: 1.08,
      pitch: 1.13,
      volume: 1.0,
      pauseBefore: 60,
      pauseAfter: 210,
    },
    sad: {
      id: "sad",
      icon: "😢",
      label: "Melancolía",
      rate: 0.86,
      pitch: 0.91,
      volume: 0.86,
      pauseBefore: 170,
      pauseAfter: 440,
    },
    question: {
      id: "question",
      icon: "❓",
      label: "Intriga",
      rate: 0.98,
      pitch: 1.06,
      volume: 0.95,
      pauseBefore: 70,
      pauseAfter: 290,
    },
    dialogue: {
      id: "dialogue",
      icon: "💬",
      label: "Diálogo",
      rate: 1.02,
      pitch: 1.05,
      volume: 0.98,
      pauseBefore: 90,
      pauseAfter: 200,
    },
  };

  const EXPRESSIVENESS_SCALES = {
    flat: 0.0,
    subtle: 0.5,
    dramatic: 1.0,
    theatrical: 1.4,
  };

  const LEXICON = {
    whisper: [
      "susurró", "susurro", "murmuró", "murmuro", "en voz baja", "calla", "cállate",
      "silencio absoluto", "shh", "musitó", "al oído", "sigilo", "sigiloso",
      "whispered", "whisper", "murmured", "murmur", "softly", "hush", "quietly",
      "under his breath", "under her breath", "muttered",
    ],
    suspense: [
      "silencio", "sombra", "sombras", "pasos", "latido", "latidos", "oscuro", "oscuridad",
      "tinieblas", "alguien", "detrás", "de repente", "de pronto", "espera", "frío",
      "escalofrío", "puerta", "crujió", "crujido", "inmóvil", "respiración", "aliento",
      "peligro", "acechaba", "desapareció", "misterio", "tembló", "temblando", "nervios",
      "silencioso", "mirada fija", "algo se movió", "sin hacer ruido",
      "shadow", "shadows", "silence", "footsteps", "heartbeat", "darkness", "suddenly",
      "behind", "creaked", "breath", "breathing", "frozen", "chills", "cold", "danger",
      "lurking", "vanished", "trembled", "trembling", "slowly", "someone", "watching",
    ],
    shout: [
      "gritó", "grito", "rugió", "rugido", "chilló", "aulló", "exclamó", "bramó",
      "furioso", "furia", "maldición", "basta", "detente", "no puede ser", "cuidado",
      "shouted", "yelled", "screamed", "roared", "bellowed", "furious", "fury",
      "stop!", "enough!", "watch out", "damn it", "no way",
    ],
    action: [
      "corrió", "corriendo", "saltó", "golpeó", "golpe", "esquivó", "atacó", "ataque",
      "explotó", "explosión", "espada", "cuchillo", "disparo", "disparó", "sangre",
      "rápido", "veloz", "lanzó", "chocó", "derrumbó", "huyó", "persiguió", "lucha",
      "batalla", "fuego", "llamas", "impacto", "cortó",
      "ran", "sprinted", "leaped", "jumped", "struck", "dodged", "attacked", "exploded",
      "sword", "blade", "gunshot", "blood", "fast", "swift", "lunged", "crashed",
      "chased", "battle", "flames", "impact", "slashed",
    ],
    sad: [
      "lágrimas", "lágrima", "lloró", "llorando", "sollozó", "adiós", "solo", "soledad",
      "dolor", "murió", "muerte", "recuerdo", "recuerdos", "triste", "tristeza", "vacío",
      "perdido", "pérdida", "suspiró", "nostalgia", "herida", "roto", "despedida",
      "tears", "cried", "crying", "sobbed", "goodbye", "alone", "loneliness", "sorrow",
      "grief", "died", "death", "memory", "memories", "sad", "empty", "lost", "sighed",
      "heartbreak", "farewell",
    ],
  };

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  const EN_STOPWORDS = new Set([
    "the", "and", "was", "were", "that", "with", "from", "have", "had", "this",
    "they", "their", "would", "could", "should", "there", "where", "which", "into",
    "about", "said", "she", "him", "his", "her", "you", "your", "not", "but", "for",
  ]);
  const ES_STOPWORDS = new Set([
    "que", "los", "las", "una", "uno", "por", "con", "para", "pero", "como",
    "estaba", "había", "habia", "dijo", "ella", "ellos", "sus", "del", "más", "mas",
    "todo", "todos", "sin", "sobre", "entre", "cuando", "donde", "también", "tambien", "muy",
  ]);

  function detectTextLanguage(paragraphs, hintLang = "") {
    const sample = (Array.isArray(paragraphs) ? paragraphs : [])
      .slice(0, 12)
      .join(" ")
      .slice(0, 2500);

    if (sample.trim().length >= 25) {
      const lower = sample.toLowerCase();
      const words = lower.match(/[a-záéíóúüñ]+/g) || [];
      let enScore = 0;
      let esScore = 0;

      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        if (EN_STOPWORDS.has(w)) enScore += 1;
        if (ES_STOPWORDS.has(w)) esScore += 1;
      }
      if (/[¿¡ñ]/.test(lower)) esScore += 4;
      if (/[áéíóú]/.test(lower)) esScore += 2;
      if (/\b(i'm|don't|can't|won't|it's|didn't|wasn't|he's|she's)\b/.test(lower)) enScore += 3;

      if (enScore >= esScore + 2) return "en";
      if (esScore >= enScore + 2) return "es";
    }

    const hint = String(hintLang || "").toLowerCase();
    if (hint.startsWith("en")) return "en";
    if (hint.startsWith("es")) return "es";
    return "es";
  }

  function countLexiconHits(lower, words) {
    let hits = 0;
    for (let i = 0; i < words.length; i++) {
      if (lower.includes(words[i])) hits++;
    }
    return hits;
  }

  function hasAllCapsEmphasis(text) {
    const matches = text.match(/\b[A-ZÁÉÍÓÚÑ]{3,}\b/g);
    return !!(matches && matches.length > 0);
  }

  function splitDialogueRuns(paragraph) {
    const trimmed = String(paragraph || "").trim();
    if (!trimmed) return [];

    // Spanish em-dash dialogue: —Hola —dijo él—. ¿Vienes?
    if (/^[—–-]\s*\S/.test(trimmed)) {
      const parts = trimmed.split(/\s*[—–]\s*/).filter(Boolean);
      return parts.map((text, idx) => ({
        text: text.trim(),
        isDialogue: idx % 2 === 0,
      }));
    }

    // Quoted dialogue: "..." / «...» / “...”
    const quoteRegex = /([«“"][^»”"]+[»”"])/g;
    const runs = [];
    let lastIdx = 0;
    let match;
    while ((match = quoteRegex.exec(trimmed)) !== null) {
      if (match.index > lastIdx) {
        const before = trimmed.slice(lastIdx, match.index).trim();
        if (before) runs.push({ text: before, isDialogue: false });
      }
      const quoted = match[1].replace(/^[«“"]+|[»”"]+$/g, "").trim();
      if (quoted) runs.push({ text: quoted, isDialogue: true });
      lastIdx = match.index + match[0].length;
    }
    if (lastIdx < trimmed.length) {
      const tail = trimmed.slice(lastIdx).trim();
      if (tail) runs.push({ text: tail, isDialogue: false });
    }
    return runs.length ? runs : [{ text: trimmed, isDialogue: false }];
  }

  function splitIntoClauses(text, maxLen = 210) {
    // Split on sentence endings and dramatic ellipses while preserving punctuation.
    const rawParts = text
      .split(/(?<=[.!?…])\s+|(?<=\.\.\.)\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const out = [];
    for (const part of rawParts) {
      if (part.length <= maxLen) {
        out.push(part);
        continue;
      }
      // Split long sentences at commas/semicolons/dashes so speechSynthesis stays responsive.
      const subParts = part.split(/(?<=[,;:])\s+|\s+[—–]\s+/);
      let buf = "";
      for (const sub of subParts) {
        if (!buf) {
          buf = sub;
        } else if (buf.length + 1 + sub.length <= maxLen) {
          buf += " " + sub;
        } else {
          out.push(buf.trim());
          buf = sub;
        }
      }
      if (buf.trim()) out.push(buf.trim());
    }
    return out;
  }

  function scaleAround(base, target, scale) {
    return base + (target - base) * scale;
  }

  class NarrativeProsodyAnalyzer {
    constructor(expressiveness = "dramatic") {
      this.expressiveness = expressiveness;
      this.sceneTension = 0.0;
    }

    reset() {
      this.sceneTension = 0.0;
    }

    setExpressiveness(level) {
      this.expressiveness = level in EXPRESSIVENESS_SCALES ? level : "dramatic";
    }

    classifyText(text, isDialogue, paragraphContextLower) {
      const lower = text.toLowerCase();
      const ctx = paragraphContextLower || lower;
      const wordCount = text.split(/\s+/).filter(Boolean).length;

      const hasEllipsis = /(\.\.\.|…)/.test(text);
      const hasExclamation = /[¡!]/.test(text);
      const hasQuestion = /[¿?]/.test(text);
      const hasCaps = hasAllCapsEmphasis(text);

      const scores = {
        whisper: countLexiconHits(lower, LEXICON.whisper) * 2.2 + countLexiconHits(ctx, LEXICON.whisper) * 0.9,
        suspense:
          countLexiconHits(lower, LEXICON.suspense) * 1.5 +
          countLexiconHits(ctx, LEXICON.suspense) * 0.6 +
          (hasEllipsis ? 1.8 : 0) +
          (wordCount <= 6 && !hasExclamation ? 0.6 : 0) +
          this.sceneTension * 1.1,
        shout:
          countLexiconHits(lower, LEXICON.shout) * 2.1 +
          countLexiconHits(ctx, LEXICON.shout) * 0.8 +
          (hasExclamation ? 1.4 : 0) +
          (hasCaps ? 1.5 : 0),
        action:
          countLexiconHits(lower, LEXICON.action) * 1.7 +
          countLexiconHits(ctx, LEXICON.action) * 0.6 +
          (hasExclamation && wordCount <= 12 ? 0.9 : 0),
        sad: countLexiconHits(lower, LEXICON.sad) * 1.8 + countLexiconHits(ctx, LEXICON.sad) * 0.7,
      };

      // Pick dominant mood if above threshold
      let bestMood = "neutral";
      let bestScore = 1.25;
      for (const key of ["whisper", "shout", "suspense", "action", "sad"]) {
        if (scores[key] > bestScore) {
          bestScore = scores[key];
          bestMood = key;
        }
      }

      if (bestMood === "neutral") {
        if (hasQuestion) bestMood = "question";
        else if (isDialogue) bestMood = "dialogue";
      }

      // Update rolling scene tension
      if (bestMood === "suspense" || bestMood === "whisper") {
        this.sceneTension = clamp(this.sceneTension + 0.35, 0, 1);
      } else if (bestMood === "action" || bestMood === "shout") {
        this.sceneTension = clamp(this.sceneTension + 0.25, 0, 1);
      } else {
        this.sceneTension = clamp(this.sceneTension * 0.65, 0, 1);
      }

      return {
        mood: bestMood,
        intensity: clamp(bestScore / 3.5, 0.35, 1.0),
        hasEllipsis,
        hasExclamation,
        hasQuestion,
        isShortBeat: wordCount <= 5,
      };
    }

    analyzeParagraph(paragraphText, paragraphIndex, llmCue = null) {
      const runs = splitDialogueRuns(paragraphText);
      const paragraphLower = String(paragraphText || "").toLowerCase();
      const scale = EXPRESSIVENESS_SCALES[this.expressiveness] ?? 1.0;
      const segments = [];

      for (const run of runs) {
        const clauses = splitIntoClauses(run.text);
        for (let ci = 0; ci < clauses.length; ci++) {
          const clause = clauses[ci];
          const local = this.classifyText(clause, run.isDialogue, paragraphLower);

          const mood = llmCue && llmCue.mood && llmCue.mood !== "neutral" && local.mood === "neutral"
            ? llmCue.mood
            : (llmCue && llmCue.mood && !run.isDialogue && llmCue.intensity >= 0.65 ? llmCue.mood : local.mood);

          const profile = MOOD_PROFILES[mood] || MOOD_PROFILES.neutral;

          let targetRate = profile.rate;
          let targetPitch = profile.pitch;
          let targetVolume = profile.volume;
          let pauseBefore = profile.pauseBefore;
          let pauseAfter = profile.pauseAfter;

          // Dialogue pitch differentiation when using a single voice
          if (run.isDialogue && mood !== "dialogue") {
            targetPitch = clamp(targetPitch + 0.04, 0.78, 1.25);
          }
          // Extra dramatic pause on ellipsis or short staccato beats
          if (local.hasEllipsis) {
            pauseAfter += 260;
            targetRate *= 0.94;
          }
          if (local.isShortBeat && (mood === "suspense" || mood === "action")) {
            pauseAfter += 140;
          }

          // Blend optional LLM cue overrides
          let source = "local";
          if (llmCue) {
            source = "llm";
            if (typeof llmCue.rate_scale === "number" && llmCue.rate_scale > 0) {
              targetRate = (targetRate * 0.35) + (llmCue.rate_scale * 0.65);
            }
            if (typeof llmCue.pitch_scale === "number" && llmCue.pitch_scale > 0) {
              targetPitch = (targetPitch * 0.35) + (llmCue.pitch_scale * 0.65);
            }
            if (ci === 0 && typeof llmCue.pause_before_ms === "number") {
              pauseBefore = Math.max(pauseBefore, llmCue.pause_before_ms);
            }
            if (ci === clauses.length - 1 && typeof llmCue.pause_after_ms === "number") {
              pauseAfter = Math.max(pauseAfter, llmCue.pause_after_ms);
            }
          }

          const finalRate = clamp(scaleAround(1.0, targetRate, scale), 0.65, 1.38);
          const finalPitch = clamp(scaleAround(1.0, targetPitch, scale), 0.72, 1.28);
          const finalVolume = clamp(scaleAround(0.98, targetVolume, scale), 0.45, 1.0);
          const finalPauseBefore = Math.round(pauseBefore * scale);
          const finalPauseAfter = Math.round(110 + (pauseAfter - 110) * scale);

          segments.push({
            paragraphIndex,
            text: clause,
            isDialogue: run.isDialogue,
            mood,
            moodMeta: profile,
            speaker: llmCue?.speaker || null,
            source,
            rate: Number(finalRate.toFixed(3)),
            pitch: Number(finalPitch.toFixed(3)),
            volume: Number(finalVolume.toFixed(3)),
            pauseBeforeMs: clamp(finalPauseBefore, 0, 1200),
            pauseAfterMs: clamp(finalPauseAfter, 60, 1400),
          });
        }
      }

      // Add a natural paragraph breath pause at the end of the last segment
      if (segments.length > 0) {
        const last = segments[segments.length - 1];
        last.pauseAfterMs = clamp(last.pauseAfterMs + Math.round(140 * scale), 90, 1500);
      }

      return segments;
    }

    analyzeChapter(paragraphs, llmCueMap = null) {
      this.reset();
      const result = [];
      for (let i = 0; i < paragraphs.length; i++) {
        const cue = llmCueMap ? llmCueMap.get(i) : null;
        result.push(this.analyzeParagraph(paragraphs[i], i, cue));
      }
      return result;
    }
  }

  class ExpressiveNovelTTS {
    constructor(options = {}) {
      this.analyzer = new NarrativeProsodyAnalyzer(options.expressiveness || "dramatic");
      this.paragraphs = [];
      this.hintLanguage = "es";
      this.languageMode = options.languageMode || "auto"; // auto | es | en
      this.language = "es";
      this.baseRate = options.baseRate || 1.0;
      this.expressiveness = options.expressiveness || "dramatic";
      this.narratorVoiceName = options.narratorVoiceName || null;
      this.dialogueVoiceName = options.dialogueVoiceName || null;
      this.narratorVoiceEn = options.narratorVoiceEn || null;
      this.dialogueVoiceEn = options.dialogueVoiceEn || null;
      this.llmConfig = options.llmConfig || {
        enabled: false,
        endpoint: "http://127.0.0.1:11434/v1/chat/completions",
        model: "llama3.2",
        apiKey: "",
      };
      this.invokeLlm = options.invokeLlm || null;

      this.llmCueCache = new Map();
      this.llmPendingBatches = new Set();

      this.state = "idle"; // idle | playing | paused
      this.paragraphIndex = 0;
      this.segmentIndex = 0;
      this.currentSegments = [];
      this.playToken = 0;
      this.pauseTimer = null;

      this.onStateChange = options.onStateChange || (() => {});
      this.onSegmentStart = options.onSegmentStart || (() => {});
      this.onChapterEnd = options.onChapterEnd || (() => {});
      this.onLlmStatus = options.onLlmStatus || (() => {});
    }

    isSupported() {
      return typeof window !== "undefined" && "speechSynthesis" in window;
    }

    getVoices() {
      if (!this.isSupported()) return [];
      return window.speechSynthesis.getVoices() || [];
    }

    hasVoiceForLanguage(lang) {
      const prefix = String(lang || "es").slice(0, 2).toLowerCase();
      return this.getVoices().some((v) => (v.lang || "").toLowerCase().startsWith(prefix));
    }

    getEffectiveLanguage() {
      if (this.languageMode === "en" || this.languageMode === "es") {
        return this.languageMode;
      }
      return this.language || "es";
    }

    pickVoice(preferredName, fallbackLang) {
      const voices = this.getVoices();
      if (!voices.length) return null;
      const langPrefix = (fallbackLang || "es").slice(0, 2).toLowerCase();
      if (preferredName) {
        const exact = voices.find((v) => v.name === preferredName);
        if (exact) return exact;
      }
      const sameLang = voices.filter((v) => (v.lang || "").toLowerCase().startsWith(langPrefix));
      const natural = sameLang.find((v) => /natural|neural|online|premium|google/i.test(v.name));
      return natural || sameLang[0] || voices[0];
    }

    setChapter(paragraphs, language = "") {
      this.stop();
      this.paragraphs = Array.isArray(paragraphs) ? paragraphs : [];
      this.hintLanguage = language || "";
      this.language = detectTextLanguage(this.paragraphs, this.hintLanguage);
      this.paragraphIndex = 0;
      this.segmentIndex = 0;
      this.currentSegments = [];
      this.llmCueCache.clear();
      this.llmPendingBatches.clear();
      this.analyzer.reset();
    }

    updateOptions(opts = {}) {
      if (typeof opts.baseRate === "number") {
        this.baseRate = clamp(opts.baseRate, 0.65, 2.0);
      }
      if (opts.expressiveness) {
        this.expressiveness = opts.expressiveness;
        this.analyzer.setExpressiveness(opts.expressiveness);
      }
      if (opts.languageMode) {
        this.languageMode = opts.languageMode;
      }
      if ("narratorVoiceName" in opts) {
        this.narratorVoiceName = opts.narratorVoiceName || null;
      }
      if ("dialogueVoiceName" in opts) {
        this.dialogueVoiceName = opts.dialogueVoiceName || null;
      }
      if ("narratorVoiceEn" in opts) {
        this.narratorVoiceEn = opts.narratorVoiceEn || null;
      }
      if ("dialogueVoiceEn" in opts) {
        this.dialogueVoiceEn = opts.dialogueVoiceEn || null;
      }
      if (opts.llmConfig) {
        this.llmConfig = { ...this.llmConfig, ...opts.llmConfig };
      }
    }

    async prefetchLlmBatch(startIndex) {
      if (!this.llmConfig.enabled || !this.invokeLlm || !this.paragraphs.length) return;
      const batchSize = 8;
      const batchStart = Math.floor(startIndex / batchSize) * batchSize;
      if (this.llmPendingBatches.has(batchStart)) return;
      if (this.llmCueCache.has(batchStart)) return;

      const slice = [];
      for (let i = batchStart; i < Math.min(batchStart + batchSize, this.paragraphs.length); i++) {
        if (!this.llmCueCache.has(i) && this.paragraphs[i]?.trim()) {
          slice.push({ index: i, text: this.paragraphs[i] });
        }
      }
      if (!slice.length) return;

      this.llmPendingBatches.add(batchStart);
      this.onLlmStatus("Analizando escena con LLM…");
      try {
        const cues = await this.invokeLlm({
          endpoint: this.llmConfig.endpoint,
          model: this.llmConfig.model,
          apiKey: this.llmConfig.apiKey || "",
          paragraphs: slice,
        });
        if (Array.isArray(cues)) {
          for (const cue of cues) {
            if (typeof cue?.paragraph_index === "number") {
              this.llmCueCache.set(cue.paragraph_index, cue);
            }
          }
          this.onLlmStatus("Director LLM activo");
        }
      } catch (err) {
        this.onLlmStatus(`LLM sin respuesta (usando motor local)`);
      } finally {
        this.llmPendingBatches.delete(batchStart);
      }
    }

    play(fromParagraph = null) {
      if (!this.isSupported() || !this.paragraphs.length) return false;
      if (fromParagraph !== null && fromParagraph >= 0 && fromParagraph < this.paragraphs.length) {
        this.paragraphIndex = fromParagraph;
        this.segmentIndex = 0;
      }
      this._clearTimers();
      window.speechSynthesis.cancel();
      this.playToken++;
      this.state = "playing";
      this.onStateChange(this.state);
      this.prefetchLlmBatch(this.paragraphIndex);
      this._speakParagraph(this.paragraphIndex, this.segmentIndex, this.playToken);
      return true;
    }

    pause() {
      if (this.state !== "playing") return;
      this._clearTimers();
      this.playToken++;
      if (this.isSupported()) {
        window.speechSynthesis.cancel();
      }
      this.state = "paused";
      this.onStateChange(this.state);
    }

    resume() {
      if (this.state !== "paused") return;
      this.play(this.paragraphIndex);
    }

    togglePlay(fromParagraph = null) {
      if (this.state === "playing") {
        this.pause();
      } else if (this.state === "paused" && fromParagraph === null) {
        this.resume();
      } else {
        this.play(fromParagraph !== null ? fromParagraph : this.paragraphIndex);
      }
    }

    stepParagraph(delta) {
      if (!this.paragraphs.length) return;
      const next = clamp(this.paragraphIndex + delta, 0, this.paragraphs.length - 1);
      this.paragraphIndex = next;
      this.segmentIndex = 0;
      if (this.state === "playing") {
        this.play(next);
      } else {
        this.onSegmentStart({
          paragraphIndex: next,
          segment: null,
          moodMeta: MOOD_PROFILES.neutral,
          source: "local",
        });
      }
    }

    stop() {
      this._clearTimers();
      this.playToken++;
      if (this.isSupported()) {
        window.speechSynthesis.cancel();
      }
      this.state = "idle";
      this.segmentIndex = 0;
      this.onStateChange(this.state);
    }

    _clearTimers() {
      if (this.pauseTimer) {
        clearTimeout(this.pauseTimer);
        this.pauseTimer = null;
      }
    }

    _speakParagraph(pIndex, segIndex, token) {
      if (token !== this.playToken || this.state !== "playing") return;
      if (pIndex >= this.paragraphs.length) {
        this.state = "idle";
        this.onStateChange(this.state);
        this.onChapterEnd();
        return;
      }

      // Prefetch upcoming LLM batch ahead of time
      if (this.llmConfig.enabled && pIndex + 4 < this.paragraphs.length) {
        this.prefetchLlmBatch(pIndex + 4);
      }

      const raw = this.paragraphs[pIndex];
      if (!raw || !raw.trim()) {
        this.paragraphIndex = pIndex + 1;
        this.segmentIndex = 0;
        this._speakParagraph(pIndex + 1, 0, token);
        return;
      }

      const llmCue = this.llmConfig.enabled ? this.llmCueCache.get(pIndex) || null : null;
      this.currentSegments = this.analyzer.analyzeParagraph(raw, pIndex, llmCue);
      this.paragraphIndex = pIndex;
      this._speakSegment(segIndex, token);
    }

    _speakSegment(segIdx, token) {
      if (token !== this.playToken || this.state !== "playing") return;
      if (segIdx >= this.currentSegments.length) {
        this.paragraphIndex++;
        this.segmentIndex = 0;
        this._speakParagraph(this.paragraphIndex, 0, token);
        return;
      }

      this.segmentIndex = segIdx;
      const seg = this.currentSegments[segIdx];
      this.onSegmentStart({
        paragraphIndex: seg.paragraphIndex,
        segment: seg,
        moodMeta: seg.moodMeta,
        source: seg.source,
      });

      const startUtterance = () => {
        if (token !== this.playToken || this.state !== "playing") return;
        const utt = new SpeechSynthesisUtterance(seg.text);

        const activeLang = this.getEffectiveLanguage();
        const isEn = activeLang === "en";
        const narratorPref = isEn ? this.narratorVoiceEn : this.narratorVoiceName;
        const dialoguePref = isEn ? this.dialogueVoiceEn : this.dialogueVoiceName;

        const useDialogueVoice = seg.isDialogue && dialoguePref;
        const voice = this.pickVoice(
          useDialogueVoice ? dialoguePref : narratorPref,
          activeLang
        );
        if (voice) {
          utt.voice = voice;
          utt.lang = voice.lang;
        } else {
          utt.lang = isEn ? "en-US" : "es-ES";
        }

        utt.rate = clamp(this.baseRate * seg.rate, 0.55, 2.2);
        utt.pitch = clamp(seg.pitch, 0.5, 1.6);
        utt.volume = clamp(seg.volume, 0.35, 1.0);

        const advance = () => {
          if (token !== this.playToken || this.state !== "playing") return;
          this.pauseTimer = setTimeout(() => {
            this._speakSegment(segIdx + 1, token);
          }, seg.pauseAfterMs);
        };

        utt.onend = advance;
        utt.onerror = (ev) => {
          if (ev?.error === "canceled" || ev?.error === "interrupted") return;
          advance();
        };

        window.speechSynthesis.speak(utt);
      };

      if (seg.pauseBeforeMs > 20) {
        this.pauseTimer = setTimeout(startUtterance, seg.pauseBeforeMs);
      } else {
        startUtterance();
      }
    }
  }

  return {
    MOOD_PROFILES,
    EXPRESSIVENESS_SCALES,
    detectTextLanguage,
    NarrativeProsodyAnalyzer,
    ExpressiveNovelTTS,
  };
});
