const invoke = window.__TAURI__?.core?.invoke;
const KOFI_URL = "https://ko-fi.com/clarexhareki";

const THEME_LABELS = {
  dark: "Nocturne",
  light: "Washi Paper",
  sepia: "Sepia",
  sakura: "Sakura",
};
const THEME_ORDER = ["dark", "light", "sepia", "sakura"];
const COLOR_KEYS = [
  "bg",
  "surface",
  "elevated",
  "border",
  "text",
  "muted",
  "accent",
  "reader_bg",
  "reader_bar_bg",
];

async function openKofi() {
  try {
    await invoke("open_external_url", { url: KOFI_URL });
    showToast("Abriendo Ko-fi en tu navegador. ¡Muchas gracias por apoyar!", "ready");
  } catch (err) {
    showToast(`No se pudo abrir Ko-fi: ${err}`);
  }
}

const appState = {
  data: null,
  sources: [],
  exploreItems: [],
  activeView: "explore",
  previousView: "explore",
  kindFilter: "all",
  ratingFilter: "all",
  activeLangs: ["es", "en"],
  batchDownload: {
    running: false,
    current: 0,
    total: 0,
  },
  availableUpdate: null,
  installingUpdate: false,
  motionReady: new Set(),
  motionJobs: new Map(),
  motionQueue: [],
  motionQueueRunning: false,
  motionSelected: new Set(),
  cineNoticeShownInReader: false,
  seq: {
    search: 0,
    detail: 0,
    chapter: 0,
    readerRender: 0,
  },
  currentDetail: null,
  detailFilter: {
    source: "all",
    lang: "all",
    sortAsc: false,
  },
  detailRange: {
    open: false,
    startKey: "",
    endKey: "",
  },
  lastDetection: null,
  reader: {
    series: null,
    chapters: [],
    chapterIndex: -1,
    content: null,
    mode: "webtoon",
    userSwitchedMode: false,
    pageIndex: 0,
    widthPct: 78,
    fontSize: 19,
    novelTheme: "dark",
    readerTheme: "auto",
    motionPlayer: null,
  },
};

const TEMPLATE_SCRIPT = {
  id: "mi-fuente-personal",
  name: "Mi Fuente Personal",
  enabled: true,
  base_url: "https://ejemplo.org",
  content_kind: "manhwa",
  default_adult: false,
  languages: ["es", "en"],
  headers: {},
  feed_url: null,
  search: {
    url_template: "https://ejemplo.org/?s={query}",
    item_selector: ".manga-item",
    title_selector: "h3",
    link_selector: "a",
    cover_selector: "img",
    cover_attr: "data-src,src",
  },
  series: {
    title_selector: "h1",
    description_selector: ".summary__content",
    cover_selector: ".summary_image img",
    chapter_item_selector: ".wp-manga-chapter a",
    chapter_title_selector: null,
    chapter_link_selector: null,
    reverse_chapters: false,
  },
  chapter: {
    mode: "images",
    image_selector: ".reading-content img",
    image_attr: "data-src,data-lazy-src,src",
    text_selector: ".chapter-content",
    remove_selectors: ["script", "style", "iframe", ".ads"],
    next_link_selector: "a.next_page",
    prev_link_selector: "a.prev_page",
  },
  notes: "Plantilla editable para sitios HTML limpios (sin anti-bot).",
};

const TEMPLATE_JSON_API_SCRIPT = {
  id: "mi-api-json",
  name: "Mi Fuente JSON API",
  enabled: true,
  base_url: "https://ejemplo.org",
  content_kind: "manhwa",
  default_adult: false,
  languages: ["es"],
  headers: {},
  feed_url: null,
  json_api: {
    search_url: "https://api.ejemplo.org/search?q={query}",
    search_items_path: "data",
    item_id_path: "slug",
    item_title_path: "title",
    item_cover_path: "cover_url",
    item_desc_path: "synopsis",
    item_kind_path: "type",
    item_adult_path: "adult",
    series_url_template: "https://api.ejemplo.org/series/{id}",
    series_title_path: "title",
    series_desc_path: "synopsis",
    series_cover_path: "cover_url",
    series_kind_path: "type",
    series_adult_path: "adult",
    chapters_path: "chapters",
    chapter_id_path: "id",
    chapter_title_path: "title",
    chapter_number_path: "number",
    reverse_chapters: false,
    chapter_url_template: "https://api.ejemplo.org/chapter/{id}",
    pages_path: "pages",
    page_url_field: null,
    text_path: null,
  },
  search: null,
  series: null,
  chapter: {
    mode: "images",
    image_selector: null,
    image_attr: null,
    text_selector: null,
    remove_selectors: [],
    next_link_selector: null,
    prev_link_selector: null,
  },
  notes: "Plantilla para sitios SPA (React/Vite/Vue) que cargan capítulos vía API JSON.",
};

function safeOrigin(url = "") {
  if (!url) return "";
  try {
    return `${new URL(url).origin}/`;
  } catch {
    return "";
  }
}

function proxyImg(url, referer = "") {
  if (!url) return "";
  if (url.startsWith("data:") || url.startsWith("blob:")) return url;
  const isWin = /windows/i.test(navigator.userAgent || "");
  const base = isWin ? "http://tomo-img.localhost" : "tomo-img://localhost";
  if (url.startsWith("offline://")) {
    const rel = encodeURIComponent(url.slice("offline://".length));
    return `${base}/?offline=${rel}`;
  }
  const u = encodeURIComponent(url);
  const r = encodeURIComponent(referer || "");
  return `${base}/?url=${u}&ref=${r}`;
}

function formatBytes(bytes = 0) {
  if (!bytes || bytes <= 0) return "0 KB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function isChapterDownloaded(sourceId, chapterId) {
  const list = appState.data?.downloads || [];
  return list.some((d) => d.source_id === sourceId && d.chapter_id === chapterId);
}

const CINE_NOTICE_DISMISSED_KEY = "yomiori_cine_notice_dismissed";

function extractChapterNumber(title, explicitNumber = null) {
  if (explicitNumber !== null && explicitNumber !== undefined && explicitNumber !== "") {
    const n = Number(explicitNumber);
    if (Number.isFinite(n)) return n;
  }
  const text = String(title || "");
  if (!text) return null;
  const keywordMatch = text.match(
    /(?:cap[íi]tulo|cap\.?|chapter|ch\.?|episodio|ep\.?)\s*#?\s*(\d+(?:[.,]\d+)?)/i
  );
  if (keywordMatch) {
    const n = Number(keywordMatch[1].replace(",", "."));
    if (Number.isFinite(n)) return n;
  }
  const fallbackMatch = text.match(/(\d+(?:[.,]\d+)?)/);
  if (fallbackMatch) {
    const n = Number(fallbackMatch[1].replace(",", "."));
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function sortItemsForMotionQueue(items, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  if (list.length <= 1) return list;

  const reverseTieBreak = Boolean(opts.reverseTieBreak);
  const bySeries = new Map();
  list.forEach((item, idx) => {
    const seriesKey = item.seriesKey || "__single__";
    if (!bySeries.has(seriesKey)) bySeries.set(seriesKey, []);
    bySeries.get(seriesKey).push({ item, idx });
  });

  const sorted = [];
  for (const entries of bySeries.values()) {
    entries.sort((a, b) => {
      const numA = extractChapterNumber(a.item.title, a.item.number);
      const numB = extractChapterNumber(b.item.title, b.item.number);
      if (numA !== null && numB !== null && numA !== numB) {
        return numA - numB;
      }
      if (numA !== null && numB === null) return -1;
      if (numA === null && numB !== null) return 1;
      if (a.item.downloadedAt && b.item.downloadedAt && a.item.downloadedAt !== b.item.downloadedAt) {
        return a.item.downloadedAt.localeCompare(b.item.downloadedAt);
      }
      return reverseTieBreak ? b.idx - a.idx : a.idx - b.idx;
    });
    for (const entry of entries) sorted.push(entry.item);
  }
  return sorted;
}

function isCineNoticeOpen() {
  const modal = document.getElementById("cine-notice-modal");
  return Boolean(modal && !modal.classList.contains("hidden"));
}

function maybeShowCineExperimentalNotice() {
  if (appState.cineNoticeShownInReader) return;
  if (localStorage.getItem(CINE_NOTICE_DISMISSED_KEY) === "1") return;
  const modal = document.getElementById("cine-notice-modal");
  if (!modal) return;
  const checkbox = document.getElementById("cine-notice-dont-show");
  if (checkbox) checkbox.checked = false;
  appState.cineNoticeShownInReader = true;
  modal.classList.remove("hidden");
  document.getElementById("btn-cine-notice-accept")?.focus();
}

function closeCineExperimentalNotice(savePreference = true) {
  const modal = document.getElementById("cine-notice-modal");
  if (!modal || modal.classList.contains("hidden")) return;
  if (savePreference) {
    const checkbox = document.getElementById("cine-notice-dont-show");
    if (checkbox?.checked) {
      localStorage.setItem(CINE_NOTICE_DISMISSED_KEY, "1");
    }
  }
  modal.classList.add("hidden");
}

function motionChapterKey(sourceId, chapterId) {
  return `${sourceId}::${chapterId}`;
}

function isChapterMotionReady(sourceId, chapterId) {
  return appState.motionReady.has(motionChapterKey(sourceId, chapterId));
}

function getMotionQueuePosition(key) {
  const idx = appState.motionQueue.findIndex((item) => item.key === key);
  return idx >= 0 ? idx + 1 : 0;
}

function getRunningMotionJob() {
  for (const [key, job] of appState.motionJobs.entries()) {
    if (job?.running) return { key, job };
  }
  return null;
}

function syncMotionViews() {
  if (appState.activeView === "downloads") renderDownloads();
  if (appState.activeView === "detail" && appState.currentDetail) {
    renderSeriesDetail(appState.currentDetail);
  }
}

function pruneMotionStateForDownloads() {
  const validKeys = new Set(
    (appState.data?.downloads || []).map((d) => motionChapterKey(d.source_id, d.chapter_id))
  );
  for (const key of [...appState.motionSelected]) {
    if (!validKeys.has(key)) appState.motionSelected.delete(key);
  }
  if (appState.motionQueue.length > 0) {
    appState.motionQueue = appState.motionQueue.filter((item) => validKeys.has(item.key));
  }
}

function enqueueMotionAnalysis(items, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  let added = 0;
  for (const item of list) {
    if (!item?.sourceId || !item?.chapterId) continue;
    const key = motionChapterKey(item.sourceId, item.chapterId);
    if (!isChapterDownloaded(item.sourceId, item.chapterId)) continue;
    if (appState.motionJobs.get(key)?.running) continue;
    if (appState.motionQueue.some((q) => q.key === key)) continue;
    appState.motionQueue.push({
      key,
      sourceId: item.sourceId,
      chapterId: item.chapterId,
      title: item.title || "Capítulo",
    });
    added++;
  }

  if (added === 0) {
    if (!opts.silent) {
      showToast("No hay capítulos nuevos para añadir a la cola de Modo Cine.");
    }
    return 0;
  }

  if (!opts.silent) {
    if (added > 1) {
      showToast(`${added} capítulos añadidos a la cola de Modo Cine.`, "ready");
    } else if (appState.motionQueueRunning || getRunningMotionJob()) {
      const last = appState.motionQueue[appState.motionQueue.length - 1];
      showToast(`"${last.title}" añadido a la cola de Modo Cine (#${appState.motionQueue.length}).`);
    }
  }

  syncMotionViews();
  processMotionQueue();
  return added;
}

function removeFromMotionQueue(key) {
  const before = appState.motionQueue.length;
  appState.motionQueue = appState.motionQueue.filter((item) => item.key !== key);
  if (appState.motionQueue.length !== before) {
    syncMotionViews();
  }
}

function clearMotionQueue() {
  if (appState.motionQueue.length === 0) return;
  const count = appState.motionQueue.length;
  appState.motionQueue = [];
  showToast(`Se quitaron ${count} capítulo${count === 1 ? "" : "s"} de la cola de Modo Cine.`);
  syncMotionViews();
}

async function processMotionQueue() {
  if (appState.motionQueueRunning) return;
  appState.motionQueueRunning = true;
  try {
    while (appState.motionQueue.length > 0) {
      const next = appState.motionQueue.shift();
      if (!next) continue;
      if (!isChapterDownloaded(next.sourceId, next.chapterId)) {
        syncMotionViews();
        continue;
      }
      await runMotionAnalysisForChapter(next.sourceId, next.chapterId, next.title, {
        fromQueue: true,
      });
    }
  } finally {
    appState.motionQueueRunning = false;
    syncMotionViews();
  }
}

async function runBatchDownload(series, chaptersToDownload, emptyMsg) {
  if (appState.batchDownload.running) return;
  const pending = (chaptersToDownload || []).filter(
    (c) => c && !c.external_url && !isChapterDownloaded(c.source_id, c.id)
  );
  if (pending.length === 0) {
    showToast(emptyMsg || "Todos los capítulos seleccionados ya están guardados offline.");
    return;
  }

  appState.batchDownload = {
    running: true,
    current: 0,
    total: pending.length,
  };
  if (appState.activeView === "detail" && appState.currentDetail) {
    renderSeriesDetail(appState.currentDetail);
  }

  let okCount = 0;
  for (let i = 0; i < pending.length; i++) {
    if (!appState.batchDownload.running) break;
    const ch = pending[i];
    appState.batchDownload.current = i + 1;
    const cancelBtn = document.getElementById("btn-cancel-batch-dl");
    if (cancelBtn) {
      cancelBtn.textContent = `Detener (${i + 1}/${pending.length})`;
    }
    try {
      await invoke("download_chapter", { series, chapter: ch });
      okCount++;
      await refreshState();
      if (appState.activeView === "detail" && appState.currentDetail) {
        renderSeriesDetail(appState.currentDetail);
      }
    } catch (err) {
      showToast(`Error en "${ch.title}": ${err}`);
    }
  }

  const cancelled = !appState.batchDownload.running;
  appState.batchDownload = { running: false, current: 0, total: 0 };
  showToast(
    cancelled
      ? `Descarga detenida (${okCount} capítulo${okCount === 1 ? "" : "s"} guardado${okCount === 1 ? "" : "s"}).`
      : `Descargados ${okCount} capítulo${okCount === 1 ? "" : "s"} para modo offline.`,
    okCount > 0 ? "ready" : undefined
  );
  if (appState.activeView === "detail" && appState.currentDetail) {
    renderSeriesDetail(appState.currentDetail);
  }
  if (appState.activeView === "downloads") {
    renderDownloads();
  }
}

function renderMotionProgressMarkup(key) {
  const job = appState.motionJobs.get(key);
  if (!job || (!job.running && !job.error)) return "";
  if (job.error) {
    return `<div class="motion-job-progress is-error" data-motion-progress="${escapeHtml(key)}">
      <span class="motion-job-text">Error Cine: ${escapeHtml(job.error)}</span>
    </div>`;
  }
  const pct = Math.max(0, Math.min(100, Number(job.percent) || 0));
  return `<div class="motion-job-progress" data-motion-progress="${escapeHtml(key)}">
    <div class="motion-job-head">
      <span class="motion-job-text">${escapeHtml(job.message || "Analizando capítulo…")}</span>
      <span class="motion-job-pct">${pct}%</span>
    </div>
    <div class="motion-job-track"><div class="motion-job-fill" style="width:${pct}%"></div></div>
  </div>`;
}

async function runMotionAnalysisForChapter(sourceId, chapterId, chapterTitle, opts = {}) {
  const key = motionChapterKey(sourceId, chapterId);
  if (appState.motionJobs.get(key)?.running) return;
  if (!opts.fromQueue) {
    enqueueMotionAnalysis([{ sourceId, chapterId, title: chapterTitle }]);
    return;
  }
  appState.motionJobs.set(key, {
    running: true,
    percent: 2,
    title: chapterTitle || "Capítulo",
    message: "Iniciando analizador de paneles…",
    error: null,
  });
  syncMotionViews();

  try {
    await invoke("analyze_chapter_motion", { sourceId, chapterId });
    appState.motionReady.add(key);
    appState.motionJobs.delete(key);
    showToast(`Modo Cine listo para "${chapterTitle || "el capítulo"}".`, "ready");
  } catch (err) {
    appState.motionJobs.set(key, {
      running: false,
      percent: 0,
      title: chapterTitle || "Capítulo",
      message: "Error durante el análisis",
      error: String(err),
    });
    showToast(`No se pudo preparar Modo Cine: ${err}`);
  }

  syncMotionViews();
  const readerOpen = !document.getElementById("reader-overlay").classList.contains("hidden");
  const activeCh = appState.reader.chapters?.[appState.reader.chapterIndex];
  if (
    readerOpen &&
    appState.reader.mode === "motion" &&
    activeCh &&
    motionChapterKey(activeCh.source_id, activeCh.id) === key &&
    appState.motionReady.has(key)
  ) {
    renderReaderContent();
  }
}

function kindMeta(kind = "manga") {
  const k = String(kind).toLowerCase();
  if (k === "manhwa") return { label: "Manhwa", cls: "kind-manhwa" };
  if (k === "novel") return { label: "Novela", cls: "kind-novel" };
  if (k === "mixed") return { label: "Mixto", cls: "kind-mixed" };
  return { label: "Manga", cls: "kind-manga" };
}

async function persistSettingsPatch(patch) {
  if (!appState.data?.settings) return;
  const settings = { ...structuredClone(appState.data.settings), ...patch };
  await invoke("update_settings", { settings });
  appState.data.settings = settings;
}

function escapeHtml(str = "") {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const MASCOT_ASSETS = {
  loading: { src: "assets/chibi-loading.png", cls: "is-loading", alt: "Shiori cargando" },
  "empty-library": { src: "assets/chibi-empty-library.png", cls: "is-idle", alt: "Biblioteca vacía" },
  "empty-history": { src: "assets/chibi-empty-history.png", cls: "is-idle", alt: "Historial vacío" },
  "no-results": { src: "assets/chibi-no-results.png", cls: "is-idle", alt: "Sin resultados" },
  ready: { src: "assets/chibi-ready.png", cls: "is-idle", alt: "¡Listo!" },
};

function renderMascotState(kind, message) {
  const meta = MASCOT_ASSETS[kind] || MASCOT_ASSETS["no-results"];
  return `<div class="empty-state"><img class="mascot-chibi ${meta.cls}" src="${meta.src}" alt="${meta.alt}" /><div class="mascot-text">${escapeHtml(message)}</div></div>`;
}

let toastTimer = null;
function showToast(msg, variant = "auto") {
  const el = document.getElementById("toast");
  const isSuccess =
    variant === "ready" ||
    (variant === "auto" &&
      /(guardad|sincronizad|activada|añadida|actualizada|disponible|encontraron \d+ fuente|preferencia)/i.test(
        msg
      ));
  if (isSuccess) {
    el.innerHTML = `<img class="toast-chibi" src="${MASCOT_ASSETS.ready.src}" alt="" /><span>${escapeHtml(msg)}</span>`;
  } else {
    el.textContent = msg;
  }
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3200);
}

function switchView(viewName) {
  if (viewName !== "detail") {
    appState.previousView = viewName;
  }
  appState.activeView = viewName;

  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  const target = document.getElementById(`view-${viewName}`);
  if (target) target.classList.add("active");

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });

  if (viewName === "library") renderLibrary();
  if (viewName === "downloads") renderDownloads();
  if (viewName === "history") renderHistory();
  if (viewName === "settings") renderSettingsLists();
}

function parseHexColor(hex) {
  if (typeof hex !== "string") return null;
  const m = hex.trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function isLightHex(hex) {
  const rgb = parseHexColor(hex);
  if (!rgb) return false;
  const lum = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
  return lum > 0.56;
}

function shiftHex(hex, delta) {
  const rgb = parseHexColor(hex);
  if (!rgb) return hex;
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v + delta)));
  const toHex = (v) => clamp(v).toString(16).padStart(2, "0");
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

function rgbStringToHex(str) {
  if (!str) return "#000000";
  const trimmed = str.trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
  const m = trimmed.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  if (!m) return "#000000";
  const toHex = (v) => Math.max(0, Math.min(255, Number(v))).toString(16).padStart(2, "0");
  return `#${toHex(m[1])}${toHex(m[2])}${toHex(m[3])}`;
}

function applyTheme(theme = "dark", customColors = null, readerTheme = null) {
  const safeTheme = THEME_LABELS[theme] ? theme : "dark";
  const colors = customColors ?? appState.data?.settings?.custom_colors ?? {};
  const rTheme = readerTheme ?? appState.data?.settings?.reader_theme ?? "auto";
  const root = document.documentElement;

  root.setAttribute("data-theme", safeTheme);

  const managedVars = [
    "--bg",
    "--surface",
    "--elevated",
    "--border",
    "--text",
    "--muted",
    "--accent",
    "--accent-hover",
    "--accent-soft",
    "--accent-fg",
    "--reader-bg",
    "--reader-bar-bg",
    "--reader-bar-border",
    "--reader-text",
    "--reader-muted",
  ];
  managedVars.forEach((v) => root.style.removeProperty(v));

  for (const key of COLOR_KEYS) {
    const val = colors?.[key];
    if (parseHexColor(val)) {
      root.style.setProperty(`--${key.replaceAll("_", "-")}`, val);
    }
  }

  if (parseHexColor(colors?.accent)) {
    const rgb = parseHexColor(colors.accent);
    const lightAccent = isLightHex(colors.accent);
    root.style.setProperty("--accent-hover", shiftHex(colors.accent, lightAccent ? -18 : 18));
    root.style.setProperty("--accent-soft", `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.16)`);
    root.style.setProperty("--accent-fg", lightAccent ? "#141414" : "#fffdf8");
  }

  const readerBarRef = parseHexColor(colors?.reader_bar_bg)
    ? colors.reader_bar_bg
    : parseHexColor(colors?.reader_bg)
      ? colors.reader_bg
      : null;
  if (readerBarRef) {
    const lightBar = isLightHex(readerBarRef);
    root.style.setProperty("--reader-text", lightBar ? "#191816" : "#eceae3");
    root.style.setProperty("--reader-muted", lightBar ? "#5a564d" : "#a19e95");
    root.style.setProperty("--reader-bar-border", shiftHex(readerBarRef, lightBar ? -32 : 28));
  }

  const overlay = document.getElementById("reader-overlay");
  if (overlay) {
    if (rTheme && rTheme !== "auto") {
      overlay.setAttribute("data-reader-theme", rTheme);
    } else {
      overlay.removeAttribute("data-reader-theme");
    }
  }
  appState.reader.readerTheme = rTheme;

  const btn = document.getElementById("btn-theme-toggle");
  if (btn) {
    const hasCustom = Object.keys(colors || {}).length > 0;
    btn.textContent = `Tema: ${THEME_LABELS[safeTheme]}${hasCustom ? " · Custom" : ""}`;
  }

  document.querySelectorAll("#theme-preset-pills .pill").forEach((p) => {
    p.classList.toggle("active", p.dataset.themePreset === safeTheme);
  });

  const prefReaderSel = document.getElementById("pref-reader-theme");
  if (prefReaderSel) prefReaderSel.value = rTheme;
  const readerBgSel = document.getElementById("reader-bg-select");
  if (readerBgSel) readerBgSel.value = rTheme;

  const computed = getComputedStyle(root);
  document.querySelectorAll("#color-customizer-grid input[data-color-key]").forEach((input) => {
    const key = input.dataset.colorKey;
    const cssVar = `--${key.replaceAll("_", "-")}`;
    const raw = colors?.[key] || computed.getPropertyValue(cssVar);
    input.value = rgbStringToHex(raw);
  });
}

function expandLangCodes() {
  const out = [];
  if (appState.activeLangs.includes("es")) {
    out.push("es", "es-la");
  }
  if (appState.activeLangs.includes("en")) {
    out.push("en");
  }
  return out;
}

async function refreshState() {
  appState.data = await invoke("get_app_state");
  appState.sources = await invoke("list_sources");
  try {
    const readyKeys = await invoke("list_motion_ready_chapters");
    appState.motionReady = new Set(Array.isArray(readyKeys) ? readyKeys : []);
  } catch (_) {
    // Keep existing set if command unavailable
  }
  pruneMotionStateForDownloads();

  applyTheme(
    appState.data.settings.theme || "dark",
    appState.data.settings.custom_colors || {},
    appState.data.settings.reader_theme || "auto"
  );
  if (!appState.reader.userSwitchedMode) {
    appState.reader.mode = appState.data.settings.default_manga_mode || "webtoon";
  }
  appState.reader.fontSize = appState.data.settings.novel_font_size || 19;
  appState.reader.novelTheme = appState.data.settings.novel_theme || "dark";
  window.NovelReader?.syncFromAppSettings(appState.data.settings);

  // Sync persisted languages to Explore pills
  const savedLangs = appState.data.settings.languages || ["es", "es-la", "en"];
  const uiLangs = [];
  if (savedLangs.some((l) => l.startsWith("es"))) uiLangs.push("es");
  if (savedLangs.includes("en")) uiLangs.push("en");
  appState.activeLangs = uiLangs.length ? uiLangs : ["es", "en"];
  document.querySelectorAll("#lang-pills .pill").forEach((pill) => {
    pill.classList.toggle("active", appState.activeLangs.includes(pill.dataset.lang));
  });

  // Sync +18 & external chapter preferences
  const showNsfw = Boolean(appState.data.settings.show_nsfw);
  const blurNsfw = appState.data.settings.blur_nsfw_covers !== false;
  const showExternal = Boolean(appState.data.settings.show_external_chapters);
  document.getElementById("pref-show-nsfw").checked = showNsfw;
  document.getElementById("pref-blur-nsfw").checked = blurNsfw;
  document.getElementById("pref-show-external").checked = showExternal;

  const ratingPills = document.getElementById("rating-pills");
  ratingPills.classList.toggle("hidden", !showNsfw);
  if (!showNsfw && appState.ratingFilter !== "all") {
    appState.ratingFilter = "all";
    ratingPills.querySelectorAll(".pill").forEach((p) => {
      p.classList.toggle("active", p.dataset.rating === "all");
    });
  }

  document.getElementById("nav-lib-count").textContent = String(appState.data.library.length);
  const dlBadge = document.getElementById("nav-dl-count");
  if (dlBadge) dlBadge.textContent = String((appState.data.downloads || []).length);
  document.getElementById("pref-manga-mode").value = appState.reader.mode;

  const sel = document.getElementById("source-select");
  const prev = sel.value;
  sel.innerHTML = `<option value="all">Todas las fuentes activas</option>`;
  appState.sources
    .filter((s) => s.enabled)
    .forEach((s) => {
      const opt = document.createElement("option");
      opt.value = s.id;
      opt.textContent = s.name;
      sel.appendChild(opt);
    });
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
}

async function runSearch() {
  const mySeq = ++appState.seq.search;
  const query = document.getElementById("search-input").value.trim();
  const sourceFilter = document.getElementById("source-select").value;
  const statusEl = document.getElementById("explore-status");
  const warnEl = document.getElementById("explore-warnings");
  const grid = document.getElementById("explore-grid");

  statusEl.textContent = query ? `Buscando "${query}"…` : "Cargando catálogo popular…";
  warnEl.classList.add("hidden");
  warnEl.textContent = "";
  grid.innerHTML = renderMascotState("loading", "Consultando fuentes limpias…");

  try {
    const res = await invoke("search_catalog", {
      query,
      sourceFilter,
      kindFilter: appState.kindFilter,
      ratingFilter: appState.ratingFilter,
      languages: expandLangCodes(),
    });
    if (mySeq !== appState.seq.search) return;

    const items = Array.isArray(res) ? res : res.items || [];
    const warnings = Array.isArray(res) ? [] : res.warnings || [];
    appState.exploreItems = items;
    statusEl.textContent = `${items.length} resultados encontrados (sin anuncios ni popups)`;

    if (warnings.length > 0) {
      warnEl.textContent = `Avisos de fuentes: ${warnings.join(" · ")}`;
      warnEl.classList.remove("hidden");
    }

    renderCardsGrid(grid, items, "No se encontraron títulos con estos filtros.");
  } catch (err) {
    if (mySeq !== appState.seq.search) return;
    statusEl.textContent = "Error al buscar.";
    grid.innerHTML = renderMascotState("no-results", err);
  }
}

function renderCardsGrid(container, items, emptyText, emptyKind = "no-results") {
  if (!items || items.length === 0) {
    container.innerHTML = renderMascotState(emptyKind, emptyText);
    return;
  }

  const blurNsfw = appState.data?.settings?.blur_nsfw_covers !== false;

  container.innerHTML = items
    .map((item, idx) => {
      const km = kindMeta(item.kind);
      const blurCls = item.is_adult && blurNsfw ? "nsfw-blur" : "";
      const coverHtml = item.cover_url
        ? `<img class="${blurCls}" loading="lazy" src="${proxyImg(item.cover_url, safeOrigin(item.url))}" alt="${escapeHtml(item.title)}" />`
        : `<div class="cover-fallback">${escapeHtml(item.title)}</div>`;
      const adultBadge = item.is_adult ? `<span class="adult-badge">+18</span>` : "";
      const srcCount = item.sources?.length || 1;
      const srcBadge =
        srcCount > 1 ? `<span class="sources-badge">${srcCount} fuentes</span>` : "";
      const srcLabel =
        srcCount > 1 ? `${item.source_name} +${srcCount - 1}` : item.source_name;
      return `
        <article class="series-card" data-idx="${idx}">
          <div class="cover-wrap">
            ${coverHtml}
            <div class="badge-stack-left">
              <span class="kind-badge ${km.cls}">${escapeHtml(km.label)}</span>
              ${adultBadge}
            </div>
            ${srcBadge}
          </div>
          <div class="card-body">
            <div class="card-title">${escapeHtml(item.title)}</div>
            <div class="card-meta">
              <span>${escapeHtml(srcLabel)}</span>
              <span>${escapeHtml((item.languages || []).slice(0, 3).join("/").toUpperCase())}</span>
            </div>
          </div>
        </article>
      `;
    })
    .join("");

  container.querySelectorAll(".series-card").forEach((card) => {
    card.addEventListener("click", () => {
      const item = items[Number(card.dataset.idx)];
      openSeriesDetail(item);
    });
  });
}

function renderLibrary() {
  const grid = document.getElementById("library-grid");
  const footer = document.getElementById("library-info-footer");
  const items = (appState.data?.library || []).map((l) => l.series);
  renderCardsGrid(
    grid,
    items,
    "Tu biblioteca está vacía. Abre cualquier manga, manhwa o novela y pulsa 'Guardar en Biblioteca'.",
    "empty-library"
  );
  if (footer) footer.classList.toggle("hidden", items.length === 0);
}

function renderDownloads() {
  const listEl = document.getElementById("downloads-list");
  const chipEl = document.getElementById("downloads-storage-chip");
  const downloads = appState.data?.downloads || [];

  const totalBytes = downloads.reduce((acc, d) => acc + (d.size_bytes || 0), 0);
  if (chipEl) {
    chipEl.textContent = `${downloads.length} capítulo${downloads.length === 1 ? "" : "s"} · ${formatBytes(totalBytes)}`;
  }

  if (downloads.length === 0) {
    listEl.innerHTML = renderMascotState(
      "empty-library",
      "Aún no tienes capítulos descargados. Abre cualquier serie y pulsa ⬇ en los capítulos que quieras leer sin conexión."
    );
    return;
  }

  const groups = new Map();
  for (const d of downloads) {
    if (!groups.has(d.series_key)) {
      groups.set(d.series_key, {
        seriesKey: d.series_key,
        series: d.series,
        chapters: [],
        bytes: 0,
      });
    }
    const g = groups.get(d.series_key);
    g.chapters.push(d);
    g.bytes += d.size_bytes || 0;
  }

  const groupArr = [...groups.values()];
  const imageDownloads = downloads.filter(
    (d) => d.content_type === "images" && d.series?.kind !== "novel"
  );
  const pendingCineAll = imageDownloads.filter((d) => {
    const k = motionChapterKey(d.source_id, d.chapter_id);
    return (
      !isChapterMotionReady(d.source_id, d.chapter_id) &&
      !appState.motionJobs.get(k)?.running &&
      getMotionQueuePosition(k) === 0
    );
  });
  const selectedItems = imageDownloads.filter((d) =>
    appState.motionSelected.has(motionChapterKey(d.source_id, d.chapter_id))
  );
  const allImagesSelected =
    imageDownloads.length > 0 && selectedItems.length === imageDownloads.length;
  const runningInfo = getRunningMotionJob();
  const queueLen = appState.motionQueue.length;

  const queueBannerHtml =
    runningInfo || queueLen > 0
      ? `<div class="motion-queue-banner">
          <div class="motion-queue-info">
            <span class="motion-queue-dot"></span>
            <span>
              <strong>Cola Modo Cine:</strong>
              ${
                runningInfo
                  ? `Analizando "${escapeHtml(runningInfo.job.title || "capítulo")}" (<span data-motion-queue-pct="${escapeHtml(runningInfo.key)}">${runningInfo.job.percent || 0}%</span>)`
                  : "Preparando siguiente capítulo…"
              }
              ${queueLen > 0 ? ` · ${queueLen} en espera` : ""}
            </span>
          </div>
          ${
            queueLen > 0
              ? `<button type="button" class="btn-danger btn-xs" id="btn-clear-motion-queue">Vaciar cola (${queueLen})</button>`
              : ""
          }
        </div>`
      : "";

  const toolbarHtml =
    imageDownloads.length > 0
      ? `<div class="downloads-toolbar">
          <div class="downloads-toolbar-actions">
            <button type="button" class="btn-primary btn-sm" id="btn-cine-queue-all" ${
              pendingCineAll.length === 0 ? "disabled" : ""
            } title="Poner en cola todos los capítulos descargados sin Modo Cine">
              🎬 Escanear todos (${pendingCineAll.length})
            </button>
            <button type="button" class="btn-secondary btn-sm" id="btn-cine-select-pending" ${
              pendingCineAll.length === 0 ? "disabled" : ""
            }>Seleccionar pendientes</button>
            <button type="button" class="btn-ghost btn-sm" id="btn-cine-select-all">
              ${allImagesSelected ? "Deseleccionar todos" : "Seleccionar todos"}
            </button>
            ${
              selectedItems.length > 0
                ? `<button type="button" class="btn-motion-chapter is-ready" id="btn-cine-queue-selected">
                    🎬 Poner en cola (${selectedItems.length})
                  </button>
                  <button type="button" class="btn-ghost btn-xs" id="btn-cine-clear-selection">Limpiar</button>`
                : ""
            }
          </div>
          ${queueBannerHtml}
        </div>`
      : "";

  const cardsHtml = groupArr
    .map((g, idx) => {
      const cover = g.series.cover_url
        ? `<img class="download-cover-thumb" src="${proxyImg(g.series.cover_url, safeOrigin(g.series.url))}" alt="${escapeHtml(g.series.title)}" loading="lazy" />`
        : `<div class="download-cover-thumb"></div>`;
      const seriesImageChapters = g.chapters.filter(
        (d) => d.content_type === "images" && g.series.kind !== "novel"
      );
      const seriesPendingCine = seriesImageChapters.filter((d) => {
        const k = motionChapterKey(d.source_id, d.chapter_id);
        return (
          !isChapterMotionReady(d.source_id, d.chapter_id) &&
          !appState.motionJobs.get(k)?.running &&
          getMotionQueuePosition(k) === 0
        );
      });
      const seriesSelectedCount = seriesImageChapters.filter((d) =>
        appState.motionSelected.has(motionChapterKey(d.source_id, d.chapter_id))
      ).length;
      const seriesAllSelected =
        seriesImageChapters.length > 0 && seriesSelectedCount === seriesImageChapters.length;
      const seriesIndeterminate =
        seriesSelectedCount > 0 && seriesSelectedCount < seriesImageChapters.length;

      const chaptersHtml = g.chapters
        .map((d, chIdx) => {
          const isImages = d.content_type === "images" && g.series.kind !== "novel";
          const mKey = motionChapterKey(d.source_id, d.chapter_id);
          const ready = isImages && isChapterMotionReady(d.source_id, d.chapter_id);
          const job = appState.motionJobs.get(mKey);
          const running = Boolean(job?.running);
          const queuePos = isImages ? getMotionQueuePosition(mKey) : 0;
          const isSelected = isImages && appState.motionSelected.has(mKey);
          let motionControls = "";
          if (isImages) {
            if (running) {
              motionControls = `<button type="button" class="btn-motion-chapter is-running" disabled>🎬 ${job.percent || 0}%</button>`;
            } else if (queuePos > 0) {
              motionControls = `
                <span class="btn-motion-chapter is-queued">⏳ En cola #${queuePos}</span>
                <button type="button" class="btn-ghost btn-xs" data-dl-unqueue-cine="${escapeHtml(mKey)}" title="Quitar de la cola">✕</button>
              `;
            } else if (ready) {
              motionControls = `
                <button type="button" class="btn-motion-chapter is-ready" data-dl-open-cine="${idx}:${chIdx}" title="Abrir directamente en Modo Cine">✓ Cine listo</button>
                <button type="button" class="btn-ghost btn-xs" data-dl-analyze-cine="${idx}:${chIdx}" title="Volver a analizar secuencia animada">↻</button>
              `;
            } else {
              motionControls = `<button type="button" class="btn-motion-chapter" data-dl-analyze-cine="${idx}:${chIdx}" title="Analizar paneles y globos para Modo Cine">🎬 Preparar Cine</button>`;
            }
          }
          const checkboxHtml = isImages
            ? `<input type="checkbox" class="cine-select-cb" data-dl-select-ch="${escapeHtml(mKey)}" ${isSelected ? "checked" : ""} aria-label="Seleccionar ${escapeHtml(d.chapter_title)}" title="Seleccionar para cola de Modo Cine" />`
            : "";
          return `
            <div class="download-chapter-item">
              <div class="download-chapter-row ${isSelected ? "is-selected" : ""}">
                <div class="download-chapter-left">
                  ${checkboxHtml}
                  <div class="download-chapter-meta">
                    <span class="download-chapter-title">${escapeHtml(d.chapter_title)}</span>
                    <span class="download-chapter-sub">${escapeHtml(d.source_name)} · ${d.page_count} ${isImages ? "págs" : "párrafos"} · ${formatBytes(d.size_bytes || 0)}</span>
                  </div>
                </div>
                <div class="chapter-actions">
                  ${motionControls}
                  <button type="button" class="btn-ghost btn-xs" data-dl-open-ch="${idx}:${chIdx}">Leer →</button>
                </div>
              </div>
              ${renderMotionProgressMarkup(mKey)}
            </div>
          `;
        })
        .join("");

      return `
        <div class="download-series-card">
          <div class="download-series-header">
            <div class="download-series-left">
              ${cover}
              <div>
                <div class="chapter-main">${escapeHtml(g.series.title)}</div>
                <div class="chapter-sub">
                  ${g.chapters.length} capítulo${g.chapters.length === 1 ? "" : "s"} offline · ${formatBytes(g.bytes)}
                </div>
              </div>
            </div>
            <div class="btn-row">
              ${
                seriesImageChapters.length > 0
                  ? `<label class="cine-series-select" title="Seleccionar todos los capítulos de esta serie">
                      <input type="checkbox" class="cine-select-cb" data-dl-select-series="${idx}" data-indeterminate="${seriesIndeterminate ? "1" : "0"}" ${seriesAllSelected ? "checked" : ""} />
                      <span>Seleccionar</span>
                    </label>`
                  : ""
              }
              ${
                seriesPendingCine.length > 0
                  ? `<button type="button" class="btn-motion-chapter" data-dl-cine-series="${idx}" title="Poner en cola el escaneo de Modo Cine para esta serie">🎬 Escanear serie (${seriesPendingCine.length})</button>`
                  : ""
              }
              <button class="btn-primary btn-sm" data-open-offline="${idx}">Abrir offline</button>
              <button class="btn-danger btn-sm" data-del-offline-series="${escapeHtml(g.seriesKey)}">Eliminar</button>
            </div>
          </div>
          <div class="download-chapters-list">
            ${chaptersHtml}
          </div>
        </div>
      `;
    })
    .join("");

  listEl.innerHTML = `${toolbarHtml}${cardsHtml}`;

  listEl.querySelectorAll("[data-dl-select-series]").forEach((cb) => {
    if (cb.dataset.indeterminate === "1") cb.indeterminate = true;
    cb.addEventListener("change", () => {
      const g = groupArr[Number(cb.dataset.dlSelectSeries)];
      if (!g) return;
      for (const d of g.chapters) {
        if (d.content_type === "images" && g.series.kind !== "novel") {
          const k = motionChapterKey(d.source_id, d.chapter_id);
          if (cb.checked) appState.motionSelected.add(k);
          else appState.motionSelected.delete(k);
        }
      }
      renderDownloads();
    });
  });

  listEl.querySelectorAll("[data-dl-select-ch]").forEach((cb) => {
    cb.addEventListener("change", () => {
      const key = cb.dataset.dlSelectCh;
      if (cb.checked) appState.motionSelected.add(key);
      else appState.motionSelected.delete(key);
      renderDownloads();
    });
  });

  const queueAllBtn = document.getElementById("btn-cine-queue-all");
  if (queueAllBtn) {
    queueAllBtn.addEventListener("click", () => {
      const toQueue = sortItemsForMotionQueue(
        pendingCineAll.map((d) => ({
          sourceId: d.source_id,
          chapterId: d.chapter_id,
          title: d.chapter_title,
          seriesKey: d.series_key,
          downloadedAt: d.downloaded_at,
        })),
        { reverseTieBreak: true }
      );
      enqueueMotionAnalysis(toQueue);
    });
  }

  const selectPendingBtn = document.getElementById("btn-cine-select-pending");
  if (selectPendingBtn) {
    selectPendingBtn.addEventListener("click", () => {
      appState.motionSelected.clear();
      pendingCineAll.forEach((d) =>
        appState.motionSelected.add(motionChapterKey(d.source_id, d.chapter_id))
      );
      renderDownloads();
    });
  }

  const selectAllBtn = document.getElementById("btn-cine-select-all");
  if (selectAllBtn) {
    selectAllBtn.addEventListener("click", () => {
      if (allImagesSelected) {
        appState.motionSelected.clear();
      } else {
        imageDownloads.forEach((d) =>
          appState.motionSelected.add(motionChapterKey(d.source_id, d.chapter_id))
        );
      }
      renderDownloads();
    });
  }

  const queueSelectedBtn = document.getElementById("btn-cine-queue-selected");
  if (queueSelectedBtn) {
    queueSelectedBtn.addEventListener("click", () => {
      const toQueue = sortItemsForMotionQueue(
        selectedItems.map((d) => ({
          sourceId: d.source_id,
          chapterId: d.chapter_id,
          title: d.chapter_title,
          seriesKey: d.series_key,
          downloadedAt: d.downloaded_at,
        })),
        { reverseTieBreak: true }
      );
      appState.motionSelected.clear();
      enqueueMotionAnalysis(toQueue);
    });
  }

  const clearSelBtn = document.getElementById("btn-cine-clear-selection");
  if (clearSelBtn) {
    clearSelBtn.addEventListener("click", () => {
      appState.motionSelected.clear();
      renderDownloads();
    });
  }

  const clearQueueBtn = document.getElementById("btn-clear-motion-queue");
  if (clearQueueBtn) {
    clearQueueBtn.addEventListener("click", () => clearMotionQueue());
  }

  listEl.querySelectorAll("[data-dl-cine-series]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const g = groupArr[Number(btn.dataset.dlCineSeries)];
      if (!g) return;
      const pending = g.chapters.filter((d) => {
        if (d.content_type !== "images" || g.series.kind === "novel") return false;
        const k = motionChapterKey(d.source_id, d.chapter_id);
        return (
          !isChapterMotionReady(d.source_id, d.chapter_id) &&
          !appState.motionJobs.get(k)?.running &&
          getMotionQueuePosition(k) === 0
        );
      });
      const toQueue = sortItemsForMotionQueue(
        pending.map((d) => ({
          sourceId: d.source_id,
          chapterId: d.chapter_id,
          title: d.chapter_title,
          seriesKey: d.series_key,
          downloadedAt: d.downloaded_at,
        })),
        { reverseTieBreak: true }
      );
      enqueueMotionAnalysis(toQueue);
    });
  });

  listEl.querySelectorAll("[data-dl-unqueue-cine]").forEach((btn) => {
    btn.addEventListener("click", () => {
      removeFromMotionQueue(btn.dataset.dlUnqueueCine);
    });
  });

  const buildOfflineDetail = (g) => ({
    summary: g.series,
    chapters: g.chapters.map((d) => ({
      id: d.chapter_id,
      source_id: d.source_id,
      source_name: d.source_name,
      title: d.chapter_title,
      number: null,
      language: d.language,
      url: d.chapter_url,
      published_at: "Guardado offline",
      scanlation_group: null,
      external_url: null,
    })),
    source_errors: [],
  });

  listEl.querySelectorAll("[data-open-offline]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const g = groupArr[Number(btn.dataset.openOffline)];
      if (!g) return;
      const offlineDetail = buildOfflineDetail(g);
      appState.currentDetail = offlineDetail;
      appState.detailFilter = { source: "all", lang: "all", sortAsc: false };
      appState.detailRange = { open: false, startKey: "", endKey: "" };
      switchView("detail");
      document.getElementById("btn-toggle-bookmark").textContent = isBookmarked(g.series)
        ? "✓ En Biblioteca"
        : "Guardar en Biblioteca";
      renderSeriesDetail(offlineDetail);
    });
  });

  listEl.querySelectorAll("[data-dl-open-ch]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [gIdx, cIdx] = btn.dataset.dlOpenCh.split(":").map(Number);
      const g = groupArr[gIdx];
      if (!g) return;
      const detail = buildOfflineDetail(g);
      appState.currentDetail = detail;
      openChapter(detail.chapters[cIdx]);
    });
  });

  listEl.querySelectorAll("[data-dl-open-cine]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [gIdx, cIdx] = btn.dataset.dlOpenCine.split(":").map(Number);
      const g = groupArr[gIdx];
      if (!g) return;
      const detail = buildOfflineDetail(g);
      appState.currentDetail = detail;
      openChapter(detail.chapters[cIdx], { preferredMode: "motion" });
    });
  });

  listEl.querySelectorAll("[data-dl-analyze-cine]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [gIdx, cIdx] = btn.dataset.dlAnalyzeCine.split(":").map(Number);
      const g = groupArr[gIdx];
      const d = g?.chapters?.[cIdx];
      if (!d) return;
      enqueueMotionAnalysis([
        { sourceId: d.source_id, chapterId: d.chapter_id, title: d.chapter_title },
      ]);
    });
  });

  listEl.querySelectorAll("[data-del-offline-series]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const seriesKey = btn.dataset.delOfflineSeries;
      btn.disabled = true;
      try {
        await invoke("delete_downloaded_series", { seriesKey });
        await refreshState();
        renderDownloads();
        showToast("Descargas de la serie eliminadas.");
      } catch (err) {
        showToast(`Error eliminando descargas: ${err}`);
      }
    });
  });
}

function renderHistory() {
  const list = document.getElementById("history-list");
  const footer = document.getElementById("history-info-footer");
  const entries = appState.data?.history || [];
  if (entries.length === 0) {
    list.innerHTML = renderMascotState("empty-history", "Aún no has leído ningún capítulo.");
    if (footer) footer.classList.add("hidden");
    return;
  }
  if (footer) footer.classList.remove("hidden");

  list.innerHTML = entries
    .map(
      (h, idx) => `
      <div class="history-row">
        <div>
          <div class="chapter-main">${escapeHtml(h.series.title)}</div>
          <div class="chapter-sub">${escapeHtml(h.chapter_title)} · ${escapeHtml(h.series.source_name)} · ${escapeHtml(h.read_at.slice(0, 10))}</div>
        </div>
        <div class="btn-row">
          <button class="btn-ghost btn-sm" data-open-series="${idx}">Ver Serie</button>
          <button class="btn-primary btn-sm" data-resume="${idx}">Continuar</button>
        </div>
      </div>
    `
    )
    .join("");

  list.querySelectorAll("[data-open-series]").forEach((btn) => {
    btn.addEventListener("click", () => openSeriesDetail(entries[Number(btn.dataset.openSeries)].series));
  });
  list.querySelectorAll("[data-resume]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const entry = entries[Number(btn.dataset.resume)];
      await openSeriesDetail(entry.series);
      const ch = appState.currentDetail?.chapters?.find((c) => c.id === entry.chapter_id);
      if (ch) openChapter(ch);
    });
  });
}

async function openSeriesDetail(series) {
  const mySeq = ++appState.seq.detail;
  switchView("detail");
  appState.detailFilter = { source: "all", lang: "all", sortAsc: false };
  appState.detailRange = { open: false, startKey: "", endKey: "" };
  const container = document.getElementById("detail-content");
  const srcList = series.sources && series.sources.length > 0 ? series.sources : null;
  const srcCount = srcList ? srcList.length : 1;
  container.innerHTML = renderMascotState(
    "loading",
    `Cargando capítulos de ${series.title}${srcCount > 1 ? ` desde ${srcCount} fuentes` : ""}…`
  );

  try {
    const detail = await invoke("get_series_detail", {
      sourceId: series.source_id,
      seriesId: series.id,
      languages: expandLangCodes(),
      sources: srcList,
      title: series.title || null,
      kind: series.kind || null,
    });
    if (mySeq !== appState.seq.detail) return;
    appState.currentDetail = detail;
    if (detail?.summary?.sources?.length > 1) {
      appState.exploreItems = appState.exploreItems.map((item) =>
        seriesMatches(item, detail.summary)
          ? { ...item, sources: detail.summary.sources }
          : item
      );
    }
    renderSeriesDetail(detail);
  } catch (err) {
    if (mySeq !== appState.seq.detail) return;
    container.innerHTML = renderMascotState("no-results", `Error cargando serie: ${err}`);
  }
}

function seriesMatches(a, b) {
  if (!a || !b) return false;
  if (a.source_id === b.source_id && a.id === b.id) return true;
  const aRefs = a.sources || [];
  const bRefs = b.sources || [];
  if (aRefs.some((s) => s.source_id === b.source_id && s.series_id === b.id)) return true;
  if (bRefs.some((s) => s.source_id === a.source_id && s.series_id === a.id)) return true;
  return aRefs.some((sa) =>
    bRefs.some((sb) => sa.source_id === sb.source_id && sa.series_id === sb.series_id)
  );
}

function isBookmarked(series) {
  return (appState.data?.library || []).some((item) => seriesMatches(item.series, series));
}

function getReadSet(series) {
  const found = (appState.data?.library || []).find((item) => seriesMatches(item.series, series));
  return new Set(found?.read_chapters || []);
}

function renderSeriesDetail(detail) {
  const { summary, chapters } = detail;
  const bookmarkBtn = document.getElementById("btn-toggle-bookmark");
  bookmarkBtn.textContent = isBookmarked(summary) ? "✓ En Biblioteca" : "Guardar en Biblioteca";

  const readSet = getReadSet(summary);
  const km = kindMeta(summary.kind);
  const coverHtml = summary.cover_url
    ? `<img src="${proxyImg(summary.cover_url, safeOrigin(summary.url))}" alt="${escapeHtml(summary.title)}" />`
    : `<div class="cover-fallback">${escapeHtml(summary.title)}</div>`;

  const tagsHtml = (summary.tags || [])
    .map((t) => `<span class="tag-pill">${escapeHtml(t)}</span>`)
    .join("");

  const linkedSources =
    summary.sources && summary.sources.length > 0
      ? summary.sources
      : [{ source_id: summary.source_id, source_name: summary.source_name }];

  const sourceChipsHtml = linkedSources
    .map((s) => `<span class="source-chip">${escapeHtml(s.source_name)}</span>`)
    .join("");

  const errorsHtml =
    detail.source_errors && detail.source_errors.length > 0
      ? `<div class="source-warn">Algunas fuentes no respondieron: ${escapeHtml(
          detail.source_errors.join(" · ")
        )}</div>`
      : "";

  // Collect source and language counts from chapters
  const sourceCounts = new Map();
  const langCounts = new Map();
  for (const ch of chapters) {
    const sKey = ch.source_id;
    const sName = ch.source_name || ch.source_id;
    const prevS = sourceCounts.get(sKey) || { id: sKey, name: sName, count: 0 };
    prevS.count += 1;
    sourceCounts.set(sKey, prevS);

    const lKey = (ch.language || "unknown").toLowerCase();
    langCounts.set(lKey, (langCounts.get(lKey) || 0) + 1);
  }

  // Ensure active filter values still exist
  if (appState.detailFilter.source !== "all" && !sourceCounts.has(appState.detailFilter.source)) {
    appState.detailFilter.source = "all";
  }
  if (appState.detailFilter.lang !== "all" && !langCounts.has(appState.detailFilter.lang)) {
    appState.detailFilter.lang = "all";
  }

  let visibleChapters = chapters.filter((ch) => {
    const matchSource =
      appState.detailFilter.source === "all" || ch.source_id === appState.detailFilter.source;
    const matchLang =
      appState.detailFilter.lang === "all" ||
      (ch.language || "").toLowerCase() === appState.detailFilter.lang;
    return matchSource && matchLang;
  });

  if (appState.detailFilter.sortAsc) {
    visibleChapters = [...visibleChapters].reverse();
  }

  const sourcePillsHtml = [
    `<button class="pill ${appState.detailFilter.source === "all" ? "active" : ""}" data-ch-source="all">Todas (${chapters.length})</button>`,
    ...[...sourceCounts.values()].map(
      (s) =>
        `<button class="pill ${
          appState.detailFilter.source === s.id ? "active" : ""
        }" data-ch-source="${escapeHtml(s.id)}">${escapeHtml(s.name)} (${s.count})</button>`
    ),
  ].join("");

  const langPillsHtml = [
    `<button class="pill ${appState.detailFilter.lang === "all" ? "active" : ""}" data-ch-lang="all">Todos</button>`,
    ...[...langCounts.entries()].map(
      ([lang, count]) =>
        `<button class="pill ${
          appState.detailFilter.lang === lang ? "active" : ""
        }" data-ch-lang="${escapeHtml(lang)}">${escapeHtml(lang.toUpperCase())} (${count})</button>`
    ),
  ].join("");

  const downloadableChrono = (
    appState.detailFilter.sortAsc ? visibleChapters : [...visibleChapters].reverse()
  ).filter((c) => !c.external_url);

  const chronoKeys = downloadableChrono.map((c) => motionChapterKey(c.source_id, c.id));
  if (downloadableChrono.length > 0) {
    if (!chronoKeys.includes(appState.detailRange.startKey)) {
      const firstUndownloaded = downloadableChrono.find(
        (c) => !isChapterDownloaded(c.source_id, c.id)
      );
      appState.detailRange.startKey = firstUndownloaded
        ? motionChapterKey(firstUndownloaded.source_id, firstUndownloaded.id)
        : chronoKeys[0];
    }
    if (!chronoKeys.includes(appState.detailRange.endKey)) {
      appState.detailRange.endKey = chronoKeys[chronoKeys.length - 1];
    }
    const sIdx = chronoKeys.indexOf(appState.detailRange.startKey);
    const eIdx = chronoKeys.indexOf(appState.detailRange.endKey);
    if (sIdx > eIdx) {
      appState.detailRange.endKey = appState.detailRange.startKey;
    }
  } else {
    appState.detailRange.open = false;
  }

  const rangeStartIdx = Math.max(0, chronoKeys.indexOf(appState.detailRange.startKey));
  const rangeEndIdx = Math.max(rangeStartIdx, chronoKeys.indexOf(appState.detailRange.endKey));
  const rangeSlice = downloadableChrono.slice(rangeStartIdx, rangeEndIdx + 1);
  const rangePending = rangeSlice.filter((c) => !isChapterDownloaded(c.source_id, c.id));

  const seriesPendingCine =
    summary.kind === "novel"
      ? []
      : downloadableChrono.filter((c) => {
          const k = motionChapterKey(c.source_id, c.id);
          return (
            isChapterDownloaded(c.source_id, c.id) &&
            !isChapterMotionReady(c.source_id, c.id) &&
            !appState.motionJobs.get(k)?.running &&
            getMotionQueuePosition(k) === 0
          );
        });

  const chaptersHtml =
    visibleChapters.length === 0
      ? renderMascotState("no-results", "No hay capítulos disponibles con los filtros seleccionados.")
      : visibleChapters
          .map((ch, idx) => {
            const srcName = ch.source_name || ch.source_id;
            const showGroup =
              ch.scanlation_group &&
              ch.scanlation_group.toLowerCase() !== srcName.toLowerCase();
            const isExternal = Boolean(ch.external_url);
            const downloaded = !isExternal && isChapterDownloaded(ch.source_id, ch.id);
            const canMotion = downloaded && summary.kind !== "novel";
            const mKey = motionChapterKey(ch.source_id, ch.id);
            const motionReady = canMotion && isChapterMotionReady(ch.source_id, ch.id);
            const motionJob = canMotion ? appState.motionJobs.get(mKey) : null;
            const motionQueuePos = canMotion ? getMotionQueuePosition(mKey) : 0;
            const motionBtnHtml = !canMotion
              ? ""
              : motionJob?.running
                ? `<button type="button" class="btn-motion-chapter is-running" data-motion-idx="${idx}" disabled>🎬 ${motionJob.percent || 0}%</button>`
                : motionQueuePos > 0
                  ? `<button type="button" class="btn-motion-chapter is-queued" data-motion-unqueue-key="${escapeHtml(mKey)}" title="En cola de Modo Cine (clic para quitar)">⏳ #${motionQueuePos}</button>`
                  : motionReady
                    ? `<button type="button" class="btn-motion-chapter is-ready" data-motion-open-idx="${idx}" title="Abrir en Modo Cine">✓ Cine</button>`
                    : `<button type="button" class="btn-motion-chapter" data-motion-idx="${idx}" title="Preparar secuencia animada (Modo Cine)">🎬 Cine</button>`;
            const actionPill = isExternal
              ? `<span class="tag-pill chapter-external">Externo ↗</span>`
              : `<div class="chapter-actions">
                  ${motionBtnHtml}
                  <button type="button" class="btn-dl-from" data-dl-from-idx="${idx}" title="Descargar desde este capítulo en adelante (hasta el último)" ${appState.batchDownload.running ? "disabled" : ""}>⇊</button>
                  <button type="button" class="btn-dl-chapter ${downloaded ? "is-downloaded" : ""}" data-dl-idx="${idx}" title="${downloaded ? "Guardado offline (clic para eliminar)" : "Descargar para leer offline"}">${downloaded ? "✓ Offline" : "⬇"}</button>
                  <span class="tag-pill">${readSet.has(ch.id) ? "Leído" : "Leer →"}</span>
                </div>`;
            return `
          <div class="chapter-row-wrap">
            <div class="chapter-row ${readSet.has(ch.id) ? "read" : ""}" data-ch-idx="${idx}">
              <div>
                <div class="chapter-main">${escapeHtml(ch.title)}</div>
                <div class="chapter-sub">
                  <span class="ch-source-tag">${escapeHtml(srcName)}</span>
                  <span class="ch-lang-tag">${escapeHtml((ch.language || "").toUpperCase())}</span>
                  ${showGroup ? ` · ${escapeHtml(ch.scanlation_group)}` : ""}
                  ${ch.published_at ? ` · ${escapeHtml(ch.published_at)}` : ""}
                </div>
              </div>
              ${actionPill}
            </div>
            ${canMotion ? renderMotionProgressMarkup(mKey) : ""}
          </div>
        `;
          })
          .join("");

  const rangeOptionsHtml = (selectedKey) =>
    downloadableChrono
      .map((c) => {
        const key = motionChapterKey(c.source_id, c.id);
        const dlMark = isChapterDownloaded(c.source_id, c.id) ? " ✓" : "";
        return `<option value="${escapeHtml(key)}" ${key === selectedKey ? "selected" : ""}>${escapeHtml(c.title)}${dlMark}</option>`;
      })
      .join("");

  const rangeBarHtml =
    appState.detailRange.open && downloadableChrono.length > 0
      ? `<div class="chapters-range-bar">
          <div class="range-fields">
            <label class="range-field">
              <span class="filter-label">Desde</span>
              <select id="dl-range-start" class="range-select">${rangeOptionsHtml(appState.detailRange.startKey)}</select>
            </label>
            <label class="range-field">
              <span class="filter-label">Hasta</span>
              <select id="dl-range-end" class="range-select">${rangeOptionsHtml(appState.detailRange.endKey)}</select>
            </label>
          </div>
          <div class="range-actions">
            <span class="range-summary">${rangePending.length} pendiente${rangePending.length === 1 ? "" : "s"} (de ${rangeSlice.length})</span>
            <button type="button" class="btn-primary btn-sm" id="btn-download-range" ${
              rangePending.length === 0 || appState.batchDownload.running ? "disabled" : ""
            }>⬇ Descargar rango (${rangePending.length})</button>
            <button type="button" class="btn-ghost btn-xs" id="btn-close-dl-range" title="Cerrar selector">✕</button>
          </div>
        </div>`
      : "";

  const container = document.getElementById("detail-content");
  container.innerHTML = `
    <div class="detail-hero">
      <div class="detail-cover">${coverHtml}</div>
      <div class="detail-info">
        <h1>${escapeHtml(summary.title)}</h1>
        ${summary.alt_title ? `<div class="muted" style="font-size:13px;margin-bottom:4px">${escapeHtml(summary.alt_title)}</div>` : ""}
        <div class="muted detail-badges-row">
          <span class="kind-badge inline-badge ${km.cls}">${escapeHtml(km.label)}</span>
          ${summary.is_adult ? `<span class="adult-badge inline-badge">+18</span>` : ""}
          ${summary.author ? `<span>· ${escapeHtml(summary.author)}</span>` : ""}
          ${summary.status ? `<span>· ${escapeHtml(summary.status)}</span>` : ""}
        </div>
        <div class="source-chips">${sourceChipsHtml}</div>
        ${errorsHtml}
        <p class="detail-desc">${escapeHtml(summary.description || "Sin descripción disponible.")}</p>
        <div class="tags-row">${tagsHtml}</div>
      </div>
    </div>

    <div class="chapters-box">
      <div class="chapters-head">
        <h3>Capítulos (${visibleChapters.length}${
          visibleChapters.length !== chapters.length ? ` de ${chapters.length}` : ""
        })</h3>
        <div class="btn-row">
          <button class="btn-ghost btn-sm" id="btn-sort-chapters">${
            appState.detailFilter.sortAsc ? "Más antiguos ↑" : "Más nuevos ↓"
          }</button>
          ${
            downloadableChrono.length > 0
              ? appState.batchDownload.running
                ? `<button class="btn-danger btn-sm" id="btn-cancel-batch-dl">Detener (${appState.batchDownload.current}/${appState.batchDownload.total})</button>`
                : `<button class="btn-secondary btn-sm ${appState.detailRange.open ? "is-active" : ""}" id="btn-toggle-dl-range">⬇ Desde capítulo…</button>
                   <button class="btn-secondary btn-sm" id="btn-download-visible">⬇ Descargar visibles</button>`
              : ""
          }
          ${
            seriesPendingCine.length > 0
              ? `<button class="btn-motion-chapter" id="btn-series-cine-queue" title="Poner en cola el escaneo de Modo Cine para los capítulos descargados">🎬 Cola Cine (${seriesPendingCine.length})</button>`
              : ""
          }
          ${
            visibleChapters.length > 0
              ? `<button class="btn-primary btn-sm" id="btn-read-first">Empezar desde el primero</button>`
              : ""
          }
        </div>
      </div>
      ${
        chapters.length > 0
          ? `<div class="chapters-filters">
              <div class="chapters-filter-row">
                <span class="filter-label">Fuente</span>
                <div class="pill-group">${sourcePillsHtml}</div>
              </div>
              <div class="chapters-filter-row">
                <span class="filter-label">Idioma</span>
                <div class="pill-group">${langPillsHtml}</div>
              </div>
            </div>`
          : ""
      }
      ${rangeBarHtml}
      <div id="chapters-list">${chaptersHtml}</div>
    </div>
  `;

  container.querySelectorAll("[data-ch-source]").forEach((btn) => {
    btn.addEventListener("click", () => {
      appState.detailFilter.source = btn.dataset.chSource;
      renderSeriesDetail(detail);
    });
  });

  container.querySelectorAll("[data-ch-lang]").forEach((btn) => {
    btn.addEventListener("click", () => {
      appState.detailFilter.lang = btn.dataset.chLang;
      renderSeriesDetail(detail);
    });
  });

  const sortBtn = document.getElementById("btn-sort-chapters");
  if (sortBtn) {
    sortBtn.addEventListener("click", () => {
      appState.detailFilter.sortAsc = !appState.detailFilter.sortAsc;
      renderSeriesDetail(detail);
    });
  }

  container.querySelectorAll(".chapter-row").forEach((row) => {
    row.addEventListener("click", () => {
      const ch = visibleChapters[Number(row.dataset.chIdx)];
      if (ch) openChapter(ch);
    });
  });

  container.querySelectorAll(".btn-dl-chapter").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const ch = visibleChapters[Number(btn.dataset.dlIdx)];
      if (!ch) return;
      const downloaded = isChapterDownloaded(ch.source_id, ch.id);
      btn.disabled = true;
      btn.textContent = downloaded ? "…" : "⬇…";
      try {
        if (downloaded) {
          await invoke("delete_downloaded_chapter", {
            sourceId: ch.source_id,
            chapterId: ch.id,
          });
          await refreshState();
          showToast(`Capítulo eliminado del modo offline.`);
        } else {
          await invoke("download_chapter", { series: summary, chapter: ch });
          await refreshState();
          showToast(`"${ch.title}" guardado para leer offline.`, "ready");
        }
        renderSeriesDetail(detail);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = downloaded ? "✓ Offline" : "⬇";
        showToast(`Error offline: ${err}`);
      }
    });
  });

  container.querySelectorAll("[data-dl-from-idx]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const ch = visibleChapters[Number(btn.dataset.dlFromIdx)];
      if (!ch) return;
      const key = motionChapterKey(ch.source_id, ch.id);
      const startPos = chronoKeys.indexOf(key);
      if (startPos < 0) return;
      const targetSlice = downloadableChrono.slice(startPos);
      runBatchDownload(
        summary,
        targetSlice,
        `Todos los capítulos desde "${ch.title}" ya están guardados offline.`
      );
    });
  });

  container.querySelectorAll("[data-motion-idx]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const ch = visibleChapters[Number(btn.dataset.motionIdx)];
      if (!ch) return;
      enqueueMotionAnalysis([{ sourceId: ch.source_id, chapterId: ch.id, title: ch.title }]);
    });
  });

  container.querySelectorAll("[data-motion-unqueue-key]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      removeFromMotionQueue(btn.dataset.motionUnqueueKey);
    });
  });

  container.querySelectorAll("[data-motion-open-idx]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const ch = visibleChapters[Number(btn.dataset.motionOpenIdx)];
      if (!ch) return;
      openChapter(ch, { preferredMode: "motion" });
    });
  });

  const cancelBatchBtn = document.getElementById("btn-cancel-batch-dl");
  if (cancelBatchBtn) {
    cancelBatchBtn.addEventListener("click", () => {
      appState.batchDownload.running = false;
      cancelBatchBtn.disabled = true;
      cancelBatchBtn.textContent = "Deteniendo…";
    });
  }

  const toggleRangeBtn = document.getElementById("btn-toggle-dl-range");
  if (toggleRangeBtn) {
    toggleRangeBtn.addEventListener("click", () => {
      appState.detailRange.open = !appState.detailRange.open;
      renderSeriesDetail(detail);
    });
  }

  const closeRangeBtn = document.getElementById("btn-close-dl-range");
  if (closeRangeBtn) {
    closeRangeBtn.addEventListener("click", () => {
      appState.detailRange.open = false;
      renderSeriesDetail(detail);
    });
  }

  const rangeStartSel = document.getElementById("dl-range-start");
  if (rangeStartSel) {
    rangeStartSel.addEventListener("change", () => {
      appState.detailRange.startKey = rangeStartSel.value;
      const sIdx = chronoKeys.indexOf(appState.detailRange.startKey);
      const eIdx = chronoKeys.indexOf(appState.detailRange.endKey);
      if (sIdx > eIdx) appState.detailRange.endKey = appState.detailRange.startKey;
      renderSeriesDetail(detail);
    });
  }

  const rangeEndSel = document.getElementById("dl-range-end");
  if (rangeEndSel) {
    rangeEndSel.addEventListener("change", () => {
      appState.detailRange.endKey = rangeEndSel.value;
      const sIdx = chronoKeys.indexOf(appState.detailRange.startKey);
      const eIdx = chronoKeys.indexOf(appState.detailRange.endKey);
      if (eIdx < sIdx) appState.detailRange.startKey = appState.detailRange.endKey;
      renderSeriesDetail(detail);
    });
  }

  const dlRangeBtn = document.getElementById("btn-download-range");
  if (dlRangeBtn) {
    dlRangeBtn.addEventListener("click", () => {
      runBatchDownload(
        summary,
        rangeSlice,
        "Todos los capítulos del rango seleccionado ya están guardados offline."
      );
    });
  }

  const seriesCineBtn = document.getElementById("btn-series-cine-queue");
  if (seriesCineBtn) {
    seriesCineBtn.addEventListener("click", () => {
      const toQueue = sortItemsForMotionQueue(
        seriesPendingCine.map((c) => ({
          sourceId: c.source_id,
          chapterId: c.id,
          title: c.title,
          number: c.number,
        }))
      );
      enqueueMotionAnalysis(toQueue);
    });
  }

  const dlVisibleBtn = document.getElementById("btn-download-visible");
  if (dlVisibleBtn) {
    dlVisibleBtn.addEventListener("click", () => {
      runBatchDownload(
        summary,
        downloadableChrono,
        "Todos los capítulos visibles ya están guardados offline."
      );
    });
  }

  const firstBtn = document.getElementById("btn-read-first");
  if (firstBtn) {
    firstBtn.addEventListener("click", () => {
      const readable = visibleChapters.filter((c) => !c.external_url);
      const pool = readable.length > 0 ? readable : visibleChapters;
      const target = appState.detailFilter.sortAsc ? pool[0] : pool[pool.length - 1];
      if (target) openChapter(target);
    });
  }
}

async function openChapter(ch, opts = {}) {
  const detail = appState.currentDetail;
  if (!detail || !ch) return;

  if (ch.external_url) {
    try {
      await invoke("open_external_url", { url: ch.external_url });
      showToast("Abriendo capítulo externo en tu navegador…");
    } catch (err) {
      showToast(`No se pudo abrir el enlace externo: ${err}`);
    }
    return;
  }

  // Keep reader prev/next navigation within readable chapters of the same source & language
  const readableAll = detail.chapters.filter((c) => !c.external_url);
  const sameTrack = readableAll.filter(
    (c) =>
      c.source_id === ch.source_id &&
      (c.language || "").toLowerCase() === (ch.language || "").toLowerCase()
  );
  const track = sameTrack.length > 0 ? sameTrack : readableAll;
  const idx = track.findIndex((c) => c.id === ch.id && c.source_id === ch.source_id);

  appState.reader.series = detail.summary;
  appState.reader.chapters = track;
  if (opts.preferredMode) {
    appState.reader.mode = opts.preferredMode;
    appState.reader.userSwitchedMode = true;
  } else {
    appState.reader.userSwitchedMode = false;
  }
  openChapterAt(idx >= 0 ? idx : 0);
}

async function openChapterAt(index) {
  const chapters = appState.reader.chapters;
  const series = appState.reader.series || appState.currentDetail?.summary;
  if (!series || !chapters || index < 0 || index >= chapters.length) return;

  const mySeq = ++appState.seq.chapter;
  const ch = chapters[index];
  appState.reader.chapterIndex = index;
  appState.reader.pageIndex = 0;

  const overlay = document.getElementById("reader-overlay");
  overlay.classList.remove("hidden");
  const srcLabel = ch.source_name || ch.source_id;
  document.getElementById("reader-series-title").textContent = series.title;
  const offlineTag = isChapterDownloaded(ch.source_id, ch.id) ? " · Offline" : "";
  document.getElementById("reader-chapter-title").textContent = `${ch.title} · ${srcLabel} (${(
    ch.language || ""
  ).toUpperCase()})${offlineTag}`;
  syncReaderDownloadBtn();
  destroyMotionPlayer();
  window.NovelReader?.unmount();
  document.getElementById("reader-stage").innerHTML = renderMascotState("loading", "Cargando capítulo limpio…");

  try {
    const content = await invoke("get_chapter_content", {
      sourceId: ch.source_id,
      chapterId: ch.id,
      chapterTitle: ch.title,
      isManhwa: series.kind === "manhwa",
    });
    if (mySeq !== appState.seq.chapter) return;

    appState.reader.content = content;
    if (content.type === "images" && content.default_mode && !appState.reader.userSwitchedMode) {
      appState.reader.mode = content.default_mode;
    }
    renderReaderContent();

    const savedNovelProgress =
      content.type === "text"
        ? appState.data?.novel_progress?.[`${series.source_id}:${series.id}::${ch.id}`]?.progress ?? 0.05
        : 1.0;

    await invoke("record_history", {
      series,
      chapterId: ch.id,
      chapterTitle: ch.title,
      chapterUrl: ch.url,
      progress: savedNovelProgress,
    });
    await refreshState();
  } catch (err) {
    if (mySeq !== appState.seq.chapter) return;
    document.getElementById("reader-stage").innerHTML = renderMascotState("no-results", `Error cargando capítulo: ${err}`);
  }
}

function destroyMotionPlayer() {
  if (appState.reader.motionPlayer) {
    appState.reader.motionPlayer.destroy();
    appState.reader.motionPlayer = null;
  }
}

async function renderReaderContent() {
  const stage = document.getElementById("reader-stage");
  const content = appState.reader.content;
  const mangaControls = document.getElementById("reader-manga-controls");
  const novelControls = document.getElementById("reader-novel-controls");

  destroyMotionPlayer();
  stage.classList.remove("is-motion-mode", "is-novel-dark", "is-novel-sepia", "is-novel-paper");

  if (!content) return;
  stage.scrollTop = 0;

  if (content.type === "text") {
    mangaControls.classList.add("hidden");
    novelControls.classList.remove("hidden");
    const ch = appState.reader.chapters?.[appState.reader.chapterIndex] || {
      id: content.title || "chapter",
      title: content.title || "Capítulo",
      language: "es",
    };
    const series = appState.reader.series || appState.currentDetail?.summary || {
      source_id: "local",
      id: "novel",
      title: content.title || "Novela",
    };
    window.NovelReader?.mount({ stage, content, series, chapter: ch });
    return;
  }

  // Manga / Manhwa Images
  window.NovelReader?.unmount();
  novelControls.classList.add("hidden");
  mangaControls.classList.remove("hidden");

  const pages = content.pages || [];
  document.getElementById("btn-mode-webtoon").classList.toggle("active", appState.reader.mode === "webtoon");
  document.getElementById("btn-mode-paged").classList.toggle("active", appState.reader.mode === "paged");
  document.getElementById("btn-mode-motion")?.classList.toggle("active", appState.reader.mode === "motion");
  document.getElementById("reader-width-wrap")?.classList.toggle("hidden", appState.reader.mode !== "webtoon");

  if (pages.length === 0) {
    document.getElementById("reader-page-counter").textContent = "0 / 0";
    stage.innerHTML = renderMascotState("no-results", "No se encontraron páginas de imagen para este capítulo.");
    return;
  }

  if (appState.reader.mode === "motion") {
    maybeShowCineExperimentalNotice();
    const ch = appState.reader.chapters?.[appState.reader.chapterIndex];
    const renderSeq = appState.seq.chapter;
    const myRenderSeq = ++appState.seq.readerRender;
    stage.innerHTML = renderMascotState("loading", "Cargando secuencia animada…");
    let timeline = null;
    if (ch) {
      try {
        timeline = await invoke("get_motion_timeline", {
          sourceId: ch.source_id,
          chapterId: ch.id,
        });
      } catch (err) {
        console.warn("get_motion_timeline error:", err);
      }
    }
    if (
      myRenderSeq !== appState.seq.readerRender ||
      renderSeq !== appState.seq.chapter ||
      appState.reader.mode !== "motion"
    ) {
      return;
    }

    if (!timeline || !Array.isArray(timeline.panels) || timeline.panels.length === 0) {
      const downloaded = ch && isChapterDownloaded(ch.source_id, ch.id);
      const mKey = ch ? motionChapterKey(ch.source_id, ch.id) : "";
      const job = mKey ? appState.motionJobs.get(mKey) : null;
      document.getElementById("reader-page-counter").textContent = job?.running ? `${job.percent || 0}%` : "Sin análisis";
      stage.innerHTML = `
        <div class="motion-empty-state">
          ${renderMascotState(job?.running ? "loading" : "ready", job?.running ? "Preparando secuencia animada…" : "Este capítulo todavía no tiene secuencia animada.")}
          <p class="motion-empty-hint">
            ${
              downloaded
                ? "Puedes preparar el Modo Cine ahora mismo para detectar paneles y globos de diálogo."
                : "Descarga primero el capítulo con ⬇ Offline y luego prepara su secuencia animada."
            }
          </p>
          ${mKey ? renderMotionProgressMarkup(mKey) : ""}
          <div class="btn-row">
            ${
              downloaded && !job?.running
                ? `<button class="btn-primary btn-sm" id="btn-motion-prepare-now">🎬 Preparar Modo Cine ahora</button>`
                : ""
            }
            <button class="btn-ghost btn-sm" id="btn-motion-back-webtoon">Volver a Webtoon</button>
          </div>
        </div>
      `;
      document.getElementById("btn-motion-prepare-now")?.addEventListener("click", () => {
        if (!ch) return;
        runMotionAnalysisForChapter(ch.source_id, ch.id, ch.title);
        renderReaderContent();
      });
      document.getElementById("btn-motion-back-webtoon")?.addEventListener("click", () => {
        closeCineExperimentalNotice(false);
        appState.cineNoticeShownInReader = false;
        appState.reader.mode = "webtoon";
        renderReaderContent();
      });
      return;
    }

    stage.classList.add("is-motion-mode");
    const offlineBase = timeline.offlineBase || "";
    // Reanalysis can replace the artwork under identical filenames. Keep the
    // same URL for preload and display, but never reuse a previous session's crop.
    const motionRevision = timeline.mode === "manga-page" ? `&revision=${Date.now()}` : "";
    document.getElementById("reader-page-counter").textContent = `1 / ${timeline.panels.length}`;
    destroyMotionPlayer();
    appState.reader.motionPlayer = new window.YomioriMotionPlayer({
      container: stage,
      timeline,
      resolveImgUrl: (relSrc) => proxyImg(`offline://${offlineBase}/${relSrc}`, "") + motionRevision,
      onPanelChange: (panel) => {
        document.getElementById("reader-page-counter").textContent = `${panel.index} / ${timeline.panels.length}`;
      },
    });
    return;
  }

  if (appState.reader.mode === "webtoon") {
    document.getElementById("reader-page-counter").textContent = `${pages.length} págs`;
    stage.innerHTML = `
      <div class="webtoon-strip" style="width:${appState.reader.widthPct}%">
        ${pages
          .map(
            (p) =>
              `<img loading="lazy" src="${proxyImg(p.url, p.referer || "")}" alt="Página ${p.index}" />`
          )
          .join("")}
      </div>
    `;
  } else {
    const idx = Math.max(0, Math.min(appState.reader.pageIndex, pages.length - 1));
    appState.reader.pageIndex = idx;
    const p = pages[idx];
    document.getElementById("reader-page-counter").textContent = `${idx + 1} / ${pages.length}`;
    stage.innerHTML = `
      <div class="paged-stage">
        <img src="${proxyImg(p.url, p.referer || "")}" alt="Página ${p.index}" id="paged-img" />
        <div class="btn-row">
          <button class="btn-ghost btn-sm" id="btn-page-prev">← Página anterior</button>
          <button class="btn-primary btn-sm" id="btn-page-next">Página siguiente →</button>
        </div>
      </div>
    `;
    document.getElementById("btn-page-prev").addEventListener("click", () => stepPage(-1));
    document.getElementById("btn-page-next").addEventListener("click", () => stepPage(1));
    document.getElementById("paged-img").addEventListener("click", () => stepPage(1));
  }
}

function syncReaderDownloadBtn() {
  const btn = document.getElementById("btn-reader-download");
  if (!btn) return;
  const ch = appState.reader.chapters?.[appState.reader.chapterIndex];
  if (!ch || !appState.reader.series?.id) {
    btn.classList.add("hidden");
    return;
  }
  btn.classList.remove("hidden");
  const downloaded = isChapterDownloaded(ch.source_id, ch.id);
  btn.textContent = downloaded ? "✓ Offline" : "⬇ Offline";
  btn.title = downloaded
    ? "Guardado offline (clic para eliminar)"
    : "Descargar capítulo para leer sin conexión";
}

function stepPage(delta) {
  const content = appState.reader.content;
  if (!content || content.type !== "images") return;
  const next = appState.reader.pageIndex + delta;
  if (next >= 0 && next < content.pages.length) {
    appState.reader.pageIndex = next;
    renderReaderContent();
  }
}

// ==========================================
// SETTINGS: SIMPLE WEB IMPORT & ADVANCED EDITOR
// ==========================================
function openAdvancedEditorWithScript(script, testUrl = "", testMode = "series") {
  const drawer = document.getElementById("advanced-source-drawer");
  if (drawer) drawer.open = true;
  if (script) {
    document.getElementById("script-editor").value = JSON.stringify(script, null, 2);
  }
  if (testUrl) document.getElementById("test-input").value = testUrl;
  if (testMode) document.getElementById("test-mode").value = testMode;
  drawer?.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function runDetector() {
  const url = document.getElementById("detect-url-input").value.trim();
  if (!url) return showToast("Pega el enlace de una web para probarlo.");

  const box = document.getElementById("detect-result");
  box.classList.remove("hidden");
  box.innerHTML = `Probando enlace <strong>${escapeHtml(url)}</strong>…`;

  try {
    const report = await invoke("detect_source_url", { url });
    appState.lastDetection = report;

    const badgeClass = `support-${report.support_level}`;
    const levelLabels = {
      compatible: "Compatible",
      partial: "Parcial",
      blocked: "Bloqueada",
      unsupported: "No compatible",
    };
    const sel = report.suggested_selectors || {};
    const previewHtml =
      report.preview_items && report.preview_items.length
        ? `<ul class="preview-list">${report.preview_items.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>`
        : `<div class="muted">Sin vista previa extraída.</div>`;

    const summaryChips = [];
    if (report.stats.chapter_link_count > 0)
      summaryChips.push(`<span class="stat-chip">${report.stats.chapter_link_count} capítulos</span>`);
    if (report.stats.image_count > 0)
      summaryChips.push(`<span class="stat-chip">${report.stats.image_count} imágenes</span>`);
    if (report.stats.word_count > 120)
      summaryChips.push(`<span class="stat-chip">${report.stats.word_count} palabras</span>`);
    if (report.stats.feed_entries > 0)
      summaryChips.push(`<span class="stat-chip">${report.stats.feed_entries} entradas</span>`);
    const adultField =
      report.generated_script?.json_api?.item_adult_path ||
      report.generated_script?.json_api?.series_adult_path;
    if (adultField) {
      summaryChips.push(`<span class="stat-chip">Filtro +18: ${escapeHtml(adultField)}</span>`);
    } else if (report.generated_script?.default_adult) {
      summaryChips.push(`<span class="stat-chip">Sitio +18</span>`);
    }

    const canAdd = report.support_level === "compatible" || report.support_level === "partial";
    let actionsHtml = "";
    if (report.detected_kind === "builtin") {
      actionsHtml = `<button class="btn-primary btn-sm" id="btn-enable-builtin-source">Activar fuente integrada</button>`;
    } else {
      const parts = [];
      if (report.support_level === "compatible" && report.stats.chapter_link_count > 0) {
        parts.push(`<button class="btn-primary btn-sm" id="btn-save-and-open-series">Agregar y abrir</button>`);
        parts.push(`<button class="btn-secondary btn-sm" id="btn-quick-add-source">Solo agregar</button>`);
      } else if (canAdd) {
        parts.push(`<button class="btn-primary btn-sm" id="btn-quick-add-source">Agregar fuente</button>`);
        if (report.support_level === "compatible") {
          parts.push(`<button class="btn-secondary btn-sm" id="btn-read-detected-direct">Leer ahora</button>`);
        }
      }
      parts.push(`<button class="btn-ghost btn-sm" id="btn-load-detected-script">Avanzado</button>`);
      actionsHtml = parts.join("");
    }

    box.innerHTML = `
      <div class="panel-head" style="margin-bottom:0">
        <div>
          <span class="support-badge ${badgeClass}">${escapeHtml(levelLabels[report.support_level] || report.support_level)}</span>
          <strong style="margin-left:8px">${escapeHtml(report.site_name)}</strong>
        </div>
        <div class="btn-row">${actionsHtml}</div>
      </div>

      <div>${escapeHtml(report.support_reason)}</div>

      ${summaryChips.length ? `<div class="stats-row">${summaryChips.join("")}</div>` : ""}

      <details class="detect-tech-details">
        <summary>Ver detalles técnicos (HTTP ${report.status_code} · ${escapeHtml(report.detected_kind)})</summary>
        <div class="muted small-note" style="margin-top:8px">
          Selectores → Imágenes: <code>${escapeHtml(sel.images || "—")}</code> ·
          Texto: <code>${escapeHtml(sel.novel_text || "—")}</code> ·
          Capítulos: <code>${escapeHtml(sel.chapter_list || "—")}</code>
        </div>
        ${previewHtml}
      </details>
    `;

    const enableBuiltinBtn = document.getElementById("btn-enable-builtin-source");
    if (enableBuiltinBtn) {
      enableBuiltinBtn.addEventListener("click", async () => {
        const builtinId = report.generated_script.id;
        const settings = structuredClone(appState.data.settings);
        const idx = settings.disabled_builtins.indexOf(builtinId);
        if (idx >= 0) {
          settings.disabled_builtins.splice(idx, 1);
          await invoke("update_settings", { settings });
          await refreshState();
          renderSettingsLists();
          showToast(`Fuente "${report.site_name}" activada.`);
        } else {
          showToast(`"${report.site_name}" ya está activa en tus fuentes.`);
        }
        document.getElementById("sources-list")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }

    const quickAddBtn = document.getElementById("btn-quick-add-source");
    if (quickAddBtn) {
      quickAddBtn.addEventListener("click", async () => {
        try {
          await invoke("save_custom_source", { script: report.generated_script });
          await refreshState();
          renderSettingsLists();
          showToast(`Fuente "${report.generated_script.name}" agregada correctamente.`, "ready");
        } catch (e) {
          showToast(`Error agregando fuente: ${e}`);
        }
      });
    }

    const loadScriptBtn = document.getElementById("btn-load-detected-script");
    if (loadScriptBtn) {
      loadScriptBtn.addEventListener("click", () => {
        openAdvancedEditorWithScript(
          report.generated_script,
          report.final_url,
          report.stats.chapter_link_count >= 1 ? "series" : "chapter"
        );
        showToast("Conector cargado en opciones avanzadas.");
      });
    }

    const saveOpenBtn = document.getElementById("btn-save-and-open-series");
    if (saveOpenBtn) {
      saveOpenBtn.addEventListener("click", async () => {
        try {
          await invoke("save_custom_source", { script: report.generated_script });
          await refreshState();
          renderSettingsLists();
          showToast(`Fuente "${report.generated_script.name}" agregada. Abriendo capítulos…`);
          const tpl = report.generated_script.json_api?.series_url_template || "";
          let canonicalId = report.final_url;
          if (tpl.includes("{id}")) {
            try {
              const segs = new URL(report.final_url).pathname.split("/").filter(Boolean);
              if (segs.length > 0) canonicalId = segs[segs.length - 1];
            } catch {
              canonicalId = report.final_url;
            }
          }
          openSeriesDetail({
            id: canonicalId,
            source_id: report.generated_script.id,
            source_name: report.generated_script.name,
            title: report.page_title,
            url: report.final_url,
            kind: report.generated_script.content_kind,
          });
        } catch (e) {
          showToast(`Error agregando fuente: ${e}`);
        }
      });
    }

    const directBtn = document.getElementById("btn-read-detected-direct");
    if (directBtn) {
      directBtn.addEventListener("click", async () => {
        try {
          const content = await invoke("open_direct_url", {
            url: report.final_url,
            script: report.generated_script,
          });
          appState.reader.series = { title: report.site_name };
          appState.reader.chapters = [];
          appState.reader.chapterIndex = -1;
          appState.reader.content = content;
          document.getElementById("reader-series-title").textContent = report.site_name;
          document.getElementById("reader-chapter-title").textContent = report.page_title;
          syncReaderDownloadBtn();
          document.getElementById("reader-overlay").classList.remove("hidden");
          renderReaderContent();
        } catch (e) {
          showToast(`Error abriendo URL: ${e}`);
        }
      });
    }
  } catch (err) {
    box.innerHTML = `<div class="support-badge support-unsupported">Error</div><div>${escapeHtml(err)}</div>`;
  }
}

function parseEditorScript() {
  const raw = document.getElementById("script-editor").value;
  return JSON.parse(raw);
}

async function runScriptTest() {
  const out = document.getElementById("script-test-output");
  const testInput = document.getElementById("test-input").value.trim();
  const testMode = document.getElementById("test-mode").value;
  if (!testInput) return showToast("Ingresa una URL o texto de prueba.");

  let script;
  try {
    script = parseEditorScript();
  } catch (e) {
    return showToast(`JSON inválido: ${e.message}`);
  }

  out.classList.remove("hidden");
  out.textContent = "Probando conexión con la web…";

  try {
    const res = await invoke("test_source_script", { script, testInput, testMode });
    out.innerHTML = `
      <div>
        <span class="support-badge ${res.ok ? "support-compatible" : "support-unsupported"}">${res.ok ? "OK" : "Sin resultados"}</span>
        <strong style="margin-left:8px">${escapeHtml(res.summary)}</strong>
      </div>
      ${res.error ? `<div style="color:#f38888;margin-top:6px">${escapeHtml(res.error)}</div>` : ""}
      ${
        res.samples?.length
          ? `<ul class="preview-list" style="margin-top:8px">${res.samples.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>`
          : ""
      }
    `;
  } catch (err) {
    out.textContent = `Error: ${err}`;
  }
}

function renderSettingsLists() {
  const srcList = document.getElementById("sources-list");
  srcList.innerHTML = appState.sources
    .map(
      (s) => `
      <div class="source-item">
        <div>
          <div class="chapter-main">${escapeHtml(s.name)} ${s.builtin ? `<span class="tag-pill">Integrada</span>` : `<span class="tag-pill">Script</span>`}</div>
          <div class="chapter-sub">${escapeHtml(s.description)}</div>
        </div>
        <div class="btn-row">
          <button class="btn-ghost btn-sm" data-toggle-src="${escapeHtml(s.id)}" data-builtin="${s.builtin}">
            ${s.enabled ? "Activa" : "Desactivada"}
          </button>
          ${!s.builtin ? `<button class="btn-ghost btn-sm" data-redetect-src="${escapeHtml(s.id)}" title="Re-detectar y actualizar endpoints automáticamente">↻ Actualizar</button>` : ""}
          ${!s.builtin ? `<button class="btn-secondary btn-sm" data-edit-src="${escapeHtml(s.id)}">Editar</button>` : ""}
          ${!s.builtin ? `<button class="btn-danger btn-sm" data-del-src="${escapeHtml(s.id)}">Eliminar</button>` : ""}
        </div>
      </div>
    `
    )
    .join("");

  srcList.querySelectorAll("[data-toggle-src]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.toggleSrc;
      const isBuiltin = btn.dataset.builtin === "true";
      if (isBuiltin) {
        const settings = structuredClone(appState.data.settings);
        const idx = settings.disabled_builtins.indexOf(id);
        if (idx >= 0) settings.disabled_builtins.splice(idx, 1);
        else settings.disabled_builtins.push(id);
        await invoke("update_settings", { settings });
      } else {
        const script = appState.data.custom_sources.find((c) => c.id === id);
        if (script) {
          script.enabled = !script.enabled;
          await invoke("save_custom_source", { script });
        }
      }
      await refreshState();
      renderSettingsLists();
      showToast("Estado de fuente actualizado.");
    });
  });

  srcList.querySelectorAll("[data-redetect-src]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const script = appState.data.custom_sources.find((c) => c.id === btn.dataset.redetectSrc);
      if (!script) return;
      btn.disabled = true;
      btn.textContent = "Actualizando…";
      try {
        const rep = await invoke("detect_source_url", { url: script.base_url });
        if (rep.support_level === "compatible") {
          const updated = { ...rep.generated_script, id: script.id, enabled: script.enabled };
          await invoke("save_custom_source", { script: updated });
          await refreshState();
          renderSettingsLists();
          showToast(`Fuente "${script.name}" actualizada (${rep.stats.chapter_link_count} caps verificados).`);
        } else {
          showToast(`No se pudo re-detectar automáticamente: ${rep.support_reason}`);
        }
      } catch (e) {
        showToast(`Error actualizando fuente: ${e}`);
      } finally {
        btn.disabled = false;
      }
    });
  });

  srcList.querySelectorAll("[data-edit-src]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const script = appState.data.custom_sources.find((c) => c.id === btn.dataset.editSrc);
      if (script) {
        openAdvancedEditorWithScript(script, script.base_url || "", "series");
        showToast(`Editando "${script.name}" en opciones avanzadas.`);
      }
    });
  });

  srcList.querySelectorAll("[data-del-src]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await invoke("delete_custom_source", { id: btn.dataset.delSrc });
      await refreshState();
      renderSettingsLists();
      showToast("Fuente eliminada.");
    });
  });

  const folderList = document.getElementById("local-folders-list");
  const folders = appState.data?.settings?.local_folders || [];
  folderList.innerHTML =
    folders.length === 0
      ? `<div class="muted small-note">No hay carpetas locales configuradas.</div>`
      : folders
          .map(
            (f, idx) => `
          <div class="folder-item">
            <span class="chapter-sub" style="word-break:break-all">${escapeHtml(f)}</span>
            <button class="btn-danger btn-sm" data-del-folder="${idx}">Quitar</button>
          </div>
        `
          )
          .join("");

  folderList.querySelectorAll("[data-del-folder]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const settings = structuredClone(appState.data.settings);
      settings.local_folders.splice(Number(btn.dataset.delFolder), 1);
      await invoke("update_settings", { settings });
      await refreshState();
      renderSettingsLists();
    });
  });
}

function goHome() {
  document.getElementById("reader-overlay").classList.add("hidden");
  document.getElementById("search-input").value = "";
  document.getElementById("source-select").value = "all";
  appState.kindFilter = "all";
  appState.ratingFilter = "all";
  document.querySelectorAll("#kind-pills .pill").forEach((p) => {
    p.classList.toggle("active", p.dataset.kind === "all");
  });
  document.querySelectorAll("#rating-pills .pill").forEach((p) => {
    p.classList.toggle("active", p.dataset.rating === "all");
  });
  switchView("explore");
  runSearch();
}

function bindEvents() {
  document.getElementById("btn-brand-home").addEventListener("click", goHome);

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  document.getElementById("btn-theme-toggle").addEventListener("click", async () => {
    const current = document.documentElement.getAttribute("data-theme") || "dark";
    const idx = THEME_ORDER.indexOf(current);
    const next = THEME_ORDER[(idx + 1) % THEME_ORDER.length];
    applyTheme(next, appState.data?.settings?.custom_colors || {}, appState.reader.readerTheme);
    await persistSettingsPatch({ theme: next });
  });

  document.getElementById("btn-kofi-sidebar")?.addEventListener("click", openKofi);
  document.getElementById("btn-kofi-about")?.addEventListener("click", openKofi);

  document.querySelectorAll("#theme-preset-pills .pill").forEach((pill) => {
    pill.addEventListener("click", async () => {
      const next = pill.dataset.themePreset;
      applyTheme(next, {}, appState.reader.readerTheme);
      await persistSettingsPatch({ theme: next, custom_colors: {} });
      showToast(`Tema "${THEME_LABELS[next]}" aplicado.`, "ready");
    });
  });

  document.getElementById("pref-reader-theme")?.addEventListener("change", async (e) => {
    const val = e.target.value;
    applyTheme(appState.data?.settings?.theme || "dark", appState.data?.settings?.custom_colors || {}, val);
    await persistSettingsPatch({ reader_theme: val });
    showToast("Fondo del lector actualizado.");
  });

  document.getElementById("reader-bg-select")?.addEventListener("change", async (e) => {
    const val = e.target.value;
    applyTheme(appState.data?.settings?.theme || "dark", appState.data?.settings?.custom_colors || {}, val);
    await persistSettingsPatch({ reader_theme: val });
  });

  document.getElementById("btn-reader-download")?.addEventListener("click", async () => {
    const ch = appState.reader.chapters?.[appState.reader.chapterIndex];
    const series = appState.reader.series;
    if (!ch || !series?.id) return;
    const btn = document.getElementById("btn-reader-download");
    const downloaded = isChapterDownloaded(ch.source_id, ch.id);
    btn.disabled = true;
    btn.textContent = "…";
    try {
      if (downloaded) {
        await invoke("delete_downloaded_chapter", { sourceId: ch.source_id, chapterId: ch.id });
        await refreshState();
        showToast("Capítulo eliminado del modo offline.");
      } else {
        await invoke("download_chapter", { series, chapter: ch });
        await refreshState();
        showToast("Capítulo guardado para leer offline.", "ready");
      }
      syncReaderDownloadBtn();
    } catch (err) {
      showToast(`Error offline: ${err}`);
    } finally {
      btn.disabled = false;
    }
  });

  let colorSaveTimer = null;
  document.querySelectorAll("#color-customizer-grid input[data-color-key]").forEach((input) => {
    input.addEventListener("input", () => {
      const key = input.dataset.colorKey;
      const nextColors = { ...(appState.data?.settings?.custom_colors || {}), [key]: input.value };
      if (appState.data?.settings) appState.data.settings.custom_colors = nextColors;
      applyTheme(appState.data?.settings?.theme || "dark", nextColors, appState.reader.readerTheme);
      clearTimeout(colorSaveTimer);
      colorSaveTimer = setTimeout(() => {
        persistSettingsPatch({ custom_colors: nextColors });
      }, 250);
    });
  });

  document.getElementById("btn-reset-colors")?.addEventListener("click", async () => {
    const theme = appState.data?.settings?.theme || "dark";
    applyTheme(theme, {}, "auto");
    await persistSettingsPatch({ custom_colors: {}, reader_theme: "auto" });
    showToast("Colores restablecidos al tema predeterminado.", "ready");
  });

  document.getElementById("btn-search").addEventListener("click", runSearch);
  document.getElementById("btn-refresh-sources").addEventListener("click", async () => {
    showToast("Actualizando fuentes y catálogo…");
    await refreshState();
    await runSearch();
  });
  document.getElementById("btn-refresh-all-sources").addEventListener("click", async () => {
    await refreshState();
    renderSettingsLists();
    showToast(`Fuentes sincronizadas (${appState.sources.filter((s) => s.enabled).length} activas).`);
  });
  document.getElementById("btn-search-other-sources").addEventListener("click", async () => {
    if (!appState.currentDetail) return;
    const btn = document.getElementById("btn-search-other-sources");
    const prevText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Buscando fuentes…";
    try {
      const summary = appState.currentDetail.summary;
      const beforeCount = summary.sources?.length || 1;
      const mergedSources = await invoke("find_matching_sources", {
        series: summary,
        languages: expandLangCodes(),
      });
      if (mergedSources.length > beforeCount) {
        const added = mergedSources.length - beforeCount;
        showToast(`Se encontraron ${added} fuente(s) nueva(s). Cargando capítulos…`);
        const updatedSummary = { ...summary, sources: mergedSources };
        await openSeriesDetail(updatedSummary);
      } else {
        showToast("No se encontraron coincidencias nuevas en las demás fuentes activas.");
      }
    } catch (err) {
      showToast(`Error buscando otras fuentes: ${err}`);
    } finally {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  });
  document.getElementById("search-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") runSearch();
  });
  document.getElementById("source-select").addEventListener("change", runSearch);

  document.querySelectorAll("#kind-pills .pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      document.querySelectorAll("#kind-pills .pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      appState.kindFilter = pill.dataset.kind;
      runSearch();
    });
  });

  document.querySelectorAll("#rating-pills .pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      document.querySelectorAll("#rating-pills .pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      appState.ratingFilter = pill.dataset.rating;
      runSearch();
    });
  });

  document.querySelectorAll("#lang-pills .pill").forEach((pill) => {
    pill.addEventListener("click", async () => {
      const lang = pill.dataset.lang;
      if (appState.activeLangs.includes(lang)) {
        if (appState.activeLangs.length === 1) return;
        appState.activeLangs = appState.activeLangs.filter((l) => l !== lang);
        pill.classList.remove("active");
      } else {
        appState.activeLangs.push(lang);
        pill.classList.add("active");
      }
      await persistSettingsPatch({ languages: expandLangCodes() });
      runSearch();
    });
  });

  document.getElementById("btn-detail-back").addEventListener("click", () => {
    switchView(appState.previousView || "explore");
  });

  document.getElementById("btn-toggle-bookmark").addEventListener("click", async () => {
    if (!appState.currentDetail) return;
    const saved = await invoke("toggle_library", { series: appState.currentDetail.summary });
    await refreshState();
    document.getElementById("btn-toggle-bookmark").textContent = saved ? "✓ En Biblioteca" : "Guardar en Biblioteca";
    showToast(saved ? "Guardado en tu biblioteca." : "Quitado de tu biblioteca.");
  });

  // Reader events
  document.getElementById("btn-reader-close").addEventListener("click", () => {
    closeCineExperimentalNotice(false);
    appState.cineNoticeShownInReader = false;
    destroyMotionPlayer();
    window.NovelReader?.unmount();
    document.getElementById("reader-overlay").classList.add("hidden");
  });
  document.getElementById("btn-mode-webtoon").addEventListener("click", () => {
    closeCineExperimentalNotice(false);
    appState.cineNoticeShownInReader = false;
    appState.reader.mode = "webtoon";
    appState.reader.userSwitchedMode = true;
    renderReaderContent();
  });
  document.getElementById("btn-mode-paged").addEventListener("click", () => {
    closeCineExperimentalNotice(false);
    appState.cineNoticeShownInReader = false;
    appState.reader.mode = "paged";
    appState.reader.userSwitchedMode = true;
    renderReaderContent();
  });
  document.getElementById("btn-mode-motion")?.addEventListener("click", () => {
    appState.reader.mode = "motion";
    appState.reader.userSwitchedMode = true;
    renderReaderContent();
  });
  document.getElementById("btn-cine-notice-accept")?.addEventListener("click", () => {
    closeCineExperimentalNotice(true);
  });
  document.getElementById("btn-cine-notice-close")?.addEventListener("click", () => {
    closeCineExperimentalNotice(true);
  });
  document.getElementById("btn-cine-notice-webtoon")?.addEventListener("click", () => {
    closeCineExperimentalNotice(true);
    appState.cineNoticeShownInReader = false;
    appState.reader.mode = "webtoon";
    appState.reader.userSwitchedMode = true;
    renderReaderContent();
  });
  document.getElementById("cine-notice-modal")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      closeCineExperimentalNotice(true);
    }
  });
  document.getElementById("reader-width-range").addEventListener("input", (e) => {
    appState.reader.widthPct = Number(e.target.value);
    const strip = document.querySelector(".webtoon-strip");
    if (strip) strip.style.width = `${appState.reader.widthPct}%`;
  });

  window.NovelReader?.init({
    invoke,
    showToast,
    persistSettingsPatch,
    hasPrevChapter: () => appState.reader.chapterIndex + 1 < appState.reader.chapters.length,
    hasNextChapter: () => appState.reader.chapterIndex - 1 >= 0,
    prevChapter: () => {
      if (appState.reader.chapterIndex + 1 < appState.reader.chapters.length) {
        openChapterAt(appState.reader.chapterIndex + 1);
      } else {
        showToast("No hay capítulo anterior.");
      }
    },
    nextChapter: () => {
      if (appState.reader.chapterIndex - 1 >= 0) {
        openChapterAt(appState.reader.chapterIndex - 1);
      } else {
        showToast("Ya estás en el capítulo más reciente.");
      }
    },
    getNovelProgress: (key) => appState.data?.novel_progress?.[key] || null,
    saveNovelProgress: async ({ key, seriesKey, chapterId, progress, paragraphIndex }) => {
      try {
        const saved = await invoke("save_novel_progress", {
          key,
          seriesKey,
          chapterId,
          progress,
          paragraphIndex,
        });
        if (appState.data) {
          if (!appState.data.novel_progress) appState.data.novel_progress = {};
          appState.data.novel_progress[key] = saved;
        }
      } catch (_) {
        // Non-blocking progress save
      }
    },
    getNovelBookmarks: () => appState.data?.novel_bookmarks || [],
    upsertNovelBookmark: async (bookmark) => {
      const updated = await invoke("upsert_novel_bookmark", { bookmark });
      if (appState.data) appState.data.novel_bookmarks = updated;
      return updated;
    },
    deleteNovelBookmark: async (id) => {
      const updated = await invoke("delete_novel_bookmark", { id });
      if (appState.data) appState.data.novel_bookmarks = updated;
      return updated;
    },
  });
  document.getElementById("btn-prev-chapter").addEventListener("click", () => {
    // Chapters are typically descending from API; next index is older/previous chapter
    if (appState.reader.chapterIndex + 1 < appState.reader.chapters.length) {
      openChapterAt(appState.reader.chapterIndex + 1);
    } else {
      showToast("No hay capítulo anterior.");
    }
  });
  document.getElementById("btn-next-chapter").addEventListener("click", () => {
    if (appState.reader.chapterIndex - 1 >= 0) {
      openChapterAt(appState.reader.chapterIndex - 1);
    } else {
      showToast("Ya estás en el capítulo más reciente.");
    }
  });

  window.addEventListener("keydown", (e) => {
    const readerOpen = !document.getElementById("reader-overlay").classList.contains("hidden");
    if (!readerOpen) return;
    if (window.NovelReader?.handleKeydown(e)) {
      return;
    }
    if (e.key === "Escape") {
      if (isCineNoticeOpen()) {
        closeCineExperimentalNotice(true);
        return;
      }
      appState.cineNoticeShownInReader = false;
      destroyMotionPlayer();
      window.NovelReader?.unmount();
      document.getElementById("reader-overlay").classList.add("hidden");
      return;
    }
    if (isCineNoticeOpen()) return;
    const targetTag = e.target?.tagName;
    if (
      targetTag === "INPUT" ||
      targetTag === "SELECT" ||
      targetTag === "TEXTAREA" ||
      e.target?.isContentEditable
    ) {
      return;
    }
    if (appState.reader.mode === "motion" && appState.reader.motionPlayer) {
      if (e.code === "Space") {
        e.preventDefault();
        appState.reader.motionPlayer.togglePlay();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (e.shiftKey) appState.reader.motionPlayer.stepPanel(1);
        else appState.reader.motionPlayer.stepBeat(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (e.shiftKey) appState.reader.motionPlayer.stepPanel(-1);
        else appState.reader.motionPlayer.stepBeat(-1);
      }
    } else if (e.key === "ArrowRight" && appState.reader.mode === "paged") {
      stepPage(1);
    } else if (e.key === "ArrowLeft" && appState.reader.mode === "paged") {
      stepPage(-1);
    }
  });

  // Settings events
  document.getElementById("btn-detect").addEventListener("click", runDetector);
  document.getElementById("detect-url-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") runDetector();
  });
  document.getElementById("btn-new-template").addEventListener("click", () => {
    document.getElementById("script-editor").value = JSON.stringify(TEMPLATE_SCRIPT, null, 2);
  });
  document.getElementById("btn-new-json-template").addEventListener("click", () => {
    document.getElementById("script-editor").value = JSON.stringify(TEMPLATE_JSON_API_SCRIPT, null, 2);
  });
  document.getElementById("btn-format-json").addEventListener("click", () => {
    try {
      const obj = parseEditorScript();
      document.getElementById("script-editor").value = JSON.stringify(obj, null, 2);
    } catch (e) {
      showToast(`JSON inválido: ${e.message}`);
    }
  });
  document.getElementById("btn-test-script").addEventListener("click", runScriptTest);
  document.getElementById("btn-save-script").addEventListener("click", async () => {
    try {
      const script = parseEditorScript();
      await invoke("save_custom_source", { script });
      await refreshState();
      renderSettingsLists();
      showToast(`Fuente "${script.name}" guardada correctamente.`);
    } catch (err) {
      showToast(`No se pudo guardar: ${err}`);
    }
  });

  document.getElementById("btn-add-folder").addEventListener("click", async () => {
    const input = document.getElementById("local-folder-input");
    const folder = input.value.trim();
    if (!folder) return;
    const settings = structuredClone(appState.data.settings);
    if (!settings.local_folders.includes(folder)) {
      settings.local_folders.push(folder);
      await invoke("update_settings", { settings });
      await refreshState();
      renderSettingsLists();
      input.value = "";
      showToast("Carpeta local añadida.");
    }
  });

  document.getElementById("pref-manga-mode").addEventListener("change", async (e) => {
    await persistSettingsPatch({ default_manga_mode: e.target.value });
    await refreshState();
    showToast("Preferencia guardada.");
  });

  document.getElementById("pref-show-nsfw").addEventListener("change", async (e) => {
    await persistSettingsPatch({ show_nsfw: e.target.checked });
    await refreshState();
    showToast(e.target.checked ? "Contenido +18 activado." : "Contenido +18 oculto.");
    runSearch();
  });

  document.getElementById("pref-blur-nsfw").addEventListener("change", async (e) => {
    await persistSettingsPatch({ blur_nsfw_covers: e.target.checked });
    await refreshState();
    renderCardsGrid(
      document.getElementById("explore-grid"),
      appState.exploreItems,
      "No se encontraron títulos con estos filtros."
    );
  });

  document.getElementById("pref-show-external").addEventListener("change", async (e) => {
    await persistSettingsPatch({ show_external_chapters: e.target.checked });
    await refreshState();
    showToast(
      e.target.checked
        ? "Capítulos externos de MangaDex visibles."
        : "Capítulos externos de MangaDex ocultos."
    );
    runSearch();
  });

  document.getElementById("btn-check-update")?.addEventListener("click", () => {
    checkForUpdates({ silent: false });
  });

  document.getElementById("btn-install-update")?.addEventListener("click", () => {
    installUpdate();
  });

  document.getElementById("btn-update-card-install")?.addEventListener("click", () => {
    installUpdate();
  });

  document.getElementById("btn-update-card-later")?.addEventListener("click", () => {
    hideUpdateCard();
  });

  document.getElementById("btn-update-card-close")?.addEventListener("click", () => {
    hideUpdateCard();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !appState.installingUpdate) {
      const card = document.getElementById("update-card");
      if (card && !card.classList.contains("hidden")) {
        hideUpdateCard();
      }
    }
  });
}

function formatUpdateDate(rawDate) {
  if (!rawDate) return "";
  const isoMatch = String(rawDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
  const parsed = isoMatch
    ? new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]))
    : new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleDateString("es", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function setUpdateCardProgress({ text = "", percent = null, indeterminate = false, error = false, visible = true } = {}) {
  const wrap = document.getElementById("update-card-progress");
  const fill = document.getElementById("update-card-progress-fill");
  const textEl = document.getElementById("update-card-progress-text");
  if (!wrap || !fill || !textEl) return;

  wrap.hidden = !visible;
  if (!visible) return;

  fill.classList.toggle("is-indeterminate", Boolean(indeterminate));
  if (!indeterminate && typeof percent === "number") {
    fill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  } else if (!indeterminate) {
    fill.style.width = "0%";
  }

  textEl.textContent = text;
  textEl.classList.toggle("is-error", Boolean(error));
}

function showUpdateCard(result) {
  const card = document.getElementById("update-card");
  if (!card || !result?.available) return;

  const titleEl = document.getElementById("update-card-title");
  const versionsEl = document.getElementById("update-card-versions");
  const dateEl = document.getElementById("update-card-date");
  const notesEl = document.getElementById("update-card-notes");
  const installBtn = document.getElementById("btn-update-card-install");
  const laterBtn = document.getElementById("btn-update-card-later");
  const closeBtn = document.getElementById("btn-update-card-close");

  if (titleEl) titleEl.textContent = `Yomiori v${result.version}`;
  if (versionsEl) versionsEl.textContent = `v${result.current_version} → v${result.version}`;

  if (dateEl) {
    const formattedDate = formatUpdateDate(result.date);
    dateEl.textContent = formattedDate;
    dateEl.hidden = !formattedDate;
  }

  if (notesEl) {
    const cleanNotes = result.notes && result.notes.trim()
      ? result.notes.trim()
      : "Hay una nueva versión lista para instalar con mejoras y correcciones.";
    notesEl.textContent = cleanNotes;
  }

  if (!appState.installingUpdate) {
    setUpdateCardProgress({ visible: false });
    if (installBtn) {
      installBtn.disabled = false;
      installBtn.textContent = "Actualizar ahora";
    }
    if (laterBtn) laterBtn.disabled = false;
    if (closeBtn) closeBtn.disabled = false;
  }

  card.classList.remove("hidden");
}

function hideUpdateCard() {
  if (appState.installingUpdate) return;
  const card = document.getElementById("update-card");
  if (card) card.classList.add("hidden");
}

async function loadAppVersion() {
  const badge = document.getElementById("app-version-badge");
  if (!badge || !invoke) return;
  try {
    const version = await invoke("get_app_version");
    badge.textContent = `v${version}`;
  } catch {
    badge.textContent = "v—";
  }
}

async function checkForUpdates({ silent = false } = {}) {
  if (!invoke) return;
  const statusEl = document.getElementById("update-status");
  const notesEl = document.getElementById("update-notes");
  const checkBtn = document.getElementById("btn-check-update");
  const installBtn = document.getElementById("btn-install-update");

  if (!silent && statusEl) {
    statusEl.textContent = "Buscando actualizaciones…";
  }
  if (checkBtn) checkBtn.disabled = true;

  try {
    const result = await invoke("check_for_updates");
    if (result.available) {
      appState.availableUpdate = result;
      if (statusEl) {
        statusEl.textContent = `Nueva versión disponible: v${result.version} (actual: v${result.current_version}).`;
      }
      if (installBtn) installBtn.hidden = false;
      if (notesEl) {
        if (result.notes && result.notes.trim()) {
          notesEl.textContent = result.notes.trim();
          notesEl.hidden = false;
        } else {
          notesEl.hidden = true;
        }
      }
      showUpdateCard(result);
    } else {
      appState.availableUpdate = null;
      hideUpdateCard();
      if (installBtn) installBtn.hidden = true;
      if (notesEl) notesEl.hidden = true;
      if (!silent && statusEl) {
        statusEl.textContent = `Yomiori v${result.current_version} está actualizado.`;
      }
    }
  } catch (err) {
    if (!silent && statusEl) {
      statusEl.textContent = `No se pudo comprobar actualizaciones: ${err}`;
    }
  } finally {
    if (checkBtn && !appState.installingUpdate) checkBtn.disabled = false;
  }
}

async function installUpdate() {
  if (!invoke || appState.installingUpdate) return;
  appState.installingUpdate = true;

  const statusEl = document.getElementById("update-status");
  const checkBtn = document.getElementById("btn-check-update");
  const installBtn = document.getElementById("btn-install-update");
  const cardInstallBtn = document.getElementById("btn-update-card-install");
  const cardLaterBtn = document.getElementById("btn-update-card-later");
  const cardCloseBtn = document.getElementById("btn-update-card-close");

  if (checkBtn) checkBtn.disabled = true;
  if (installBtn) installBtn.disabled = true;
  if (cardInstallBtn) {
    cardInstallBtn.disabled = true;
    cardInstallBtn.textContent = "Actualizando…";
  }
  if (cardLaterBtn) cardLaterBtn.disabled = true;
  if (cardCloseBtn) cardCloseBtn.disabled = true;

  const startingMsg = "Descargando actualización firmada…";
  if (statusEl) statusEl.textContent = startingMsg;
  setUpdateCardProgress({ text: startingMsg, indeterminate: true, visible: true });

  try {
    await invoke("install_update");
  } catch (err) {
    appState.installingUpdate = false;
    const errMsg = `Error instalando actualización: ${err}`;
    if (statusEl) statusEl.textContent = errMsg;
    setUpdateCardProgress({ text: errMsg, percent: 0, indeterminate: false, error: true, visible: true });
    showToast("No se pudo instalar la actualización.");
    if (checkBtn) checkBtn.disabled = false;
    if (installBtn) installBtn.disabled = false;
    if (cardInstallBtn) {
      cardInstallBtn.disabled = false;
      cardInstallBtn.textContent = "Reintentar";
    }
    if (cardLaterBtn) cardLaterBtn.disabled = false;
    if (cardCloseBtn) cardCloseBtn.disabled = false;
  }
}

function bindMotionProgress() {
  const listen = window.__TAURI__?.event?.listen;
  if (!listen) return;
  listen("motion-progress", (event) => {
    const payload = event?.payload;
    if (!payload?.key) return;
    const { key, percent, message, done, error } = payload;

    if (done && !error) {
      appState.motionReady.add(key);
      appState.motionJobs.delete(key);
      if (appState.activeView === "downloads") renderDownloads();
      if (appState.activeView === "detail" && appState.currentDetail) renderSeriesDetail(appState.currentDetail);
      return;
    }

    const prevJob = appState.motionJobs.get(key);
    appState.motionJobs.set(key, {
      running: !done,
      percent: Number(percent) || 0,
      title: prevJob?.title || "Capítulo",
      message: message || "",
      error: error || null,
    });

    // Live in-place DOM update for smooth progress without full list re-render
    document.querySelectorAll(`[data-motion-progress="${CSS.escape(key)}"]`).forEach((box) => {
      const txt = box.querySelector(".motion-job-text");
      const pctEl = box.querySelector(".motion-job-pct");
      const fill = box.querySelector(".motion-job-fill");
      if (txt) txt.textContent = error ? `Error Cine: ${error}` : message || "Analizando…";
      if (pctEl) pctEl.textContent = `${percent || 0}%`;
      if (fill) fill.style.width = `${Math.max(0, Math.min(100, Number(percent) || 0))}%`;
    });

    document.querySelectorAll(`[data-motion-queue-pct="${CSS.escape(key)}"]`).forEach((el) => {
      el.textContent = `${percent || 0}%`;
    });

    document.querySelectorAll(".btn-motion-chapter.is-running").forEach((btn) => {
      if (btn.closest(".download-chapter-item, .chapter-row-wrap")?.querySelector(`[data-motion-progress="${CSS.escape(key)}"]`)) {
        btn.textContent = `🎬 ${percent || 0}%`;
      }
    });
  });
}

function bindUpdateProgress() {
  const listen = window.__TAURI__?.event?.listen;
  if (!listen) return;
  listen("update-progress", (event) => {
    if (!event?.payload) return;
    const statusEl = document.getElementById("update-status");
    const { downloaded, total, finished } = event.payload;
    if (finished) {
      const msg = "Instalando actualización y reiniciando…";
      if (statusEl) statusEl.textContent = msg;
      setUpdateCardProgress({ text: msg, percent: 100, indeterminate: false, visible: true });
    } else if (total && total > 0) {
      const pct = Math.min(100, Math.round((downloaded / total) * 100));
      const msg = `Descargando actualización… ${pct}%`;
      if (statusEl) statusEl.textContent = msg;
      setUpdateCardProgress({ text: msg, percent: pct, indeterminate: false, visible: true });
    } else {
      const mb = (downloaded / (1024 * 1024)).toFixed(1);
      const msg = `Descargando actualización… ${mb} MB`;
      if (statusEl) statusEl.textContent = msg;
      setUpdateCardProgress({ text: msg, indeterminate: true, visible: true });
    }
  });
}

function applyMascotPreference() {
  const show = localStorage.getItem("yomiori_show_mascot") !== "0";
  document.body.classList.toggle("mascot-hidden", !show);
  const toggle = document.getElementById("pref-show-mascot");
  if (toggle) toggle.checked = show;
}

function applySidebarShioriPreference() {
  const show = localStorage.getItem("yomiori_show_sidebar_shiori") !== "0";
  document.body.classList.toggle("sidebar-shiori-hidden", !show);
  const toggle = document.getElementById("pref-show-sidebar-shiori");
  if (toggle) toggle.checked = show;
}

async function init() {
  document.getElementById("script-editor").value = JSON.stringify(TEMPLATE_SCRIPT, null, 2);
  applyMascotPreference();
  applySidebarShioriPreference();
  const mascotToggle = document.getElementById("pref-show-mascot");
  if (mascotToggle) {
    mascotToggle.addEventListener("change", (e) => {
      localStorage.setItem("yomiori_show_mascot", e.target.checked ? "1" : "0");
      applyMascotPreference();
      showToast(e.target.checked ? "Shiori activada en la interfaz." : "Shiori oculta.", e.target.checked ? "ready" : "plain");
    });
  }
  const sidebarShioriToggle = document.getElementById("pref-show-sidebar-shiori");
  if (sidebarShioriToggle) {
    sidebarShioriToggle.addEventListener("change", (e) => {
      localStorage.setItem("yomiori_show_sidebar_shiori", e.target.checked ? "1" : "0");
      applySidebarShioriPreference();
      showToast(
        e.target.checked ? "Shiori visible en la barra lateral." : "Shiori oculta en la barra lateral.",
        e.target.checked ? "ready" : "plain"
      );
    });
  }
  bindEvents();
  bindUpdateProgress();
  bindMotionProgress();
  await loadAppVersion();
  setTimeout(() => checkForUpdates({ silent: true }), 600);
  await refreshState();
  await runSearch();
}

window.addEventListener("DOMContentLoaded", init);
