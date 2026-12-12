const invoke = window.__TAURI__?.core?.invoke;

const appState = {
  data: null,
  sources: [],
  exploreItems: [],
  activeView: "explore",
  previousView: "explore",
  kindFilter: "all",
  ratingFilter: "all",
  activeLangs: ["es", "en"],
  seq: {
    search: 0,
    detail: 0,
    chapter: 0,
  },
  currentDetail: null,
  detailFilter: {
    source: "all",
    lang: "all",
    sortAsc: false,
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
  const u = encodeURIComponent(url);
  const r = encodeURIComponent(referer || "");
  const isWin = /windows/i.test(navigator.userAgent || "");
  const base = isWin ? "http://tomo-img.localhost" : "tomo-img://localhost";
  return `${base}/?url=${u}&ref=${r}`;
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

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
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
  if (viewName === "history") renderHistory();
  if (viewName === "settings") renderSettingsLists();
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  const btn = document.getElementById("btn-theme-toggle");
  btn.textContent = theme === "dark" ? "Tema: Nocturne" : "Tema: Washi Paper";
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

  applyTheme(appState.data.settings.theme || "dark");
  appState.reader.mode = appState.data.settings.default_manga_mode || "webtoon";
  appState.reader.fontSize = appState.data.settings.novel_font_size || 19;
  appState.reader.novelTheme = appState.data.settings.novel_theme || "dark";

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
  grid.innerHTML = `<div class="empty-state">Consultando fuentes limpias desde Rust…</div>`;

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
    grid.innerHTML = `<div class="empty-state">${escapeHtml(err)}</div>`;
  }
}

function renderCardsGrid(container, items, emptyText) {
  if (!items || items.length === 0) {
    container.innerHTML = `<div class="empty-state">${escapeHtml(emptyText)}</div>`;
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
  const items = (appState.data?.library || []).map((l) => l.series);
  renderCardsGrid(
    grid,
    items,
    "Tu biblioteca está vacía. Abre cualquier manga, manhwa o novela y pulsa 'Guardar en Biblioteca'."
  );
}

function renderHistory() {
  const list = document.getElementById("history-list");
  const entries = appState.data?.history || [];
  if (entries.length === 0) {
    list.innerHTML = `<div class="empty-state">Aún no has leído ningún capítulo.</div>`;
    return;
  }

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
  const container = document.getElementById("detail-content");
  const srcList = series.sources && series.sources.length > 0 ? series.sources : null;
  const srcCount = srcList ? srcList.length : 1;
  container.innerHTML = `<div class="empty-state">Cargando capítulos de ${escapeHtml(series.title)}${
    srcCount > 1 ? ` desde ${srcCount} fuentes` : ""
  }…</div>`;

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
    container.innerHTML = `<div class="empty-state">Error cargando serie: ${escapeHtml(err)}</div>`;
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

  const chaptersHtml =
    visibleChapters.length === 0
      ? `<div class="empty-state">No hay capítulos disponibles con los filtros seleccionados.</div>`
      : visibleChapters
          .map((ch, idx) => {
            const srcName = ch.source_name || ch.source_id;
            const showGroup =
              ch.scanlation_group &&
              ch.scanlation_group.toLowerCase() !== srcName.toLowerCase();
            const isExternal = Boolean(ch.external_url);
            const actionPill = isExternal
              ? `<span class="tag-pill chapter-external">Externo ↗</span>`
              : `<span class="tag-pill">${readSet.has(ch.id) ? "Leído" : "Leer →"}</span>`;
            return `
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
        `;
          })
          .join("");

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

async function openChapter(ch) {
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
  appState.reader.userSwitchedMode = false;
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
  document.getElementById("reader-chapter-title").textContent = `${ch.title} · ${srcLabel} (${(
    ch.language || ""
  ).toUpperCase()})`;
  document.getElementById("reader-stage").innerHTML = `<div class="empty-state">Cargando capítulo limpio…</div>`;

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

    await invoke("record_history", {
      series,
      chapterId: ch.id,
      chapterTitle: ch.title,
      chapterUrl: ch.url,
      progress: 1.0,
    });
    await refreshState();
  } catch (err) {
    if (mySeq !== appState.seq.chapter) return;
    document.getElementById("reader-stage").innerHTML = `<div class="empty-state">Error cargando capítulo: ${escapeHtml(err)}</div>`;
  }
}

function renderReaderContent() {
  const stage = document.getElementById("reader-stage");
  const content = appState.reader.content;
  const mangaControls = document.getElementById("reader-manga-controls");
  const novelControls = document.getElementById("reader-novel-controls");

  if (!content) return;
  stage.scrollTop = 0;

  if (content.type === "text") {
    mangaControls.classList.add("hidden");
    novelControls.classList.remove("hidden");
    document.getElementById("novel-font-label").textContent = `${appState.reader.fontSize}px`;
    document.getElementById("novel-theme-select").value = appState.reader.novelTheme;

    const paras = (content.paragraphs || [])
      .map((p) => `<p>${escapeHtml(p)}</p>`)
      .join("");

    stage.innerHTML = `
      <div class="novel-surface theme-${escapeHtml(appState.reader.novelTheme)}">
        <article class="novel-article" style="font-size:${appState.reader.fontSize}px">
          <h1>${escapeHtml(content.title)}</h1>
          ${paras || "<p>No se encontró texto legible en este capítulo.</p>"}
        </article>
      </div>
    `;
    return;
  }

  // Manga / Manhwa Images
  novelControls.classList.add("hidden");
  mangaControls.classList.remove("hidden");

  const pages = content.pages || [];
  document.getElementById("btn-mode-webtoon").classList.toggle("active", appState.reader.mode === "webtoon");
  document.getElementById("btn-mode-paged").classList.toggle("active", appState.reader.mode === "paged");

  if (pages.length === 0) {
    document.getElementById("reader-page-counter").textContent = "0 / 0";
    stage.innerHTML = `<div class="empty-state">No se encontraron páginas de imagen para este capítulo.</div>`;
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
// SETTINGS: DETECTOR & CUSTOM SCRIPTS
// ==========================================
async function runDetector() {
  const url = document.getElementById("detect-url-input").value.trim();
  if (!url) return showToast("Ingresa una URL para analizar.");

  const box = document.getElementById("detect-result");
  box.classList.remove("hidden");
  box.innerHTML = `Analizando estructura HTML/Feed de <strong>${escapeHtml(url)}</strong>…`;

  try {
    const report = await invoke("detect_source_url", { url });
    appState.lastDetection = report;

    const badgeClass = `support-${report.support_level}`;
    const sel = report.suggested_selectors || {};
    const previewHtml =
      report.preview_items && report.preview_items.length
        ? `<ul class="preview-list">${report.preview_items.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>`
        : `<div class="muted">Sin vista previa extraída.</div>`;

    box.innerHTML = `
      <div class="panel-head" style="margin-bottom:0">
        <div>
          <span class="support-badge ${badgeClass}">${escapeHtml(report.support_level)}</span>
          <strong style="margin-left:8px">${escapeHtml(report.site_name)}</strong>
          <span class="muted"> (HTTP ${report.status_code} · tipo: ${escapeHtml(report.detected_kind)})</span>
        </div>
        <div class="btn-row">
          ${
            report.detected_kind === "builtin"
              ? `<button class="btn-primary btn-sm" id="btn-enable-builtin-source">Activar Fuente Integrada</button>`
              : `<button class="btn-secondary btn-sm" id="btn-load-detected-script">Ver Script en Editor</button>
          ${report.support_level === "compatible" && report.stats.chapter_link_count > 0 ? `<button class="btn-primary btn-sm" id="btn-save-and-open-series">Guardar Fuente y Abrir Serie</button>` : ""}
          ${report.support_level === "compatible" && report.stats.chapter_link_count === 0 ? `<button class="btn-primary btn-sm" id="btn-read-detected-direct">Leer URL Directamente</button>` : ""}`
          }
        </div>
      </div>

      <div>${escapeHtml(report.support_reason)}</div>

      <div class="stats-row">
        <span class="stat-chip">Imágenes: ${report.stats.image_count}</span>
        <span class="stat-chip">Capítulos: ${report.stats.chapter_link_count}</span>
        <span class="stat-chip">Párrafos: ${report.stats.paragraph_count}</span>
        <span class="stat-chip">Palabras: ${report.stats.word_count}</span>
        <span class="stat-chip">Feed: ${report.stats.feed_entries}</span>
      </div>

      <div class="muted small-note">
        Selectores sugeridos → Imágenes: <code>${escapeHtml(sel.images || "—")}</code> ·
        Texto novela: <code>${escapeHtml(sel.novel_text || "—")}</code> ·
        Capítulos: <code>${escapeHtml(sel.chapter_list || "—")}</code>
      </div>

      ${previewHtml}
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
          showToast(`Fuente integrada "${report.site_name}" activada.`);
        } else {
          showToast(`"${report.site_name}" ya está activa en tus fuentes.`);
        }
        document.getElementById("sources-list")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }

    const loadScriptBtn = document.getElementById("btn-load-detected-script");
    if (loadScriptBtn) {
      loadScriptBtn.addEventListener("click", () => {
        document.getElementById("script-editor").value = JSON.stringify(report.generated_script, null, 2);
        document.getElementById("test-input").value = report.final_url;
        document.getElementById("test-mode").value =
          report.stats.chapter_link_count >= 1 ? "series" : "chapter";
        showToast("Script cargado en el editor. Puedes probarlo o guardarlo.");
      });
    }

    const saveOpenBtn = document.getElementById("btn-save-and-open-series");
    if (saveOpenBtn) {
      saveOpenBtn.addEventListener("click", async () => {
        try {
          await invoke("save_custom_source", { script: report.generated_script });
          await refreshState();
          renderSettingsLists();
          showToast(`Fuente "${report.generated_script.name}" guardada. Abriendo capítulos…`);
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
          showToast(`Error guardando fuente: ${e}`);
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
  out.textContent = "Ejecutando prueba del script en Rust…";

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
        document.getElementById("script-editor").value = JSON.stringify(script, null, 2);
        showToast(`Editando script "${script.name}"`);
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
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
    const settings = structuredClone(appState.data.settings);
    settings.theme = next;
    await invoke("update_settings", { settings });
    await refreshState();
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
    document.getElementById("reader-overlay").classList.add("hidden");
  });
  document.getElementById("btn-mode-webtoon").addEventListener("click", () => {
    appState.reader.mode = "webtoon";
    appState.reader.userSwitchedMode = true;
    renderReaderContent();
  });
  document.getElementById("btn-mode-paged").addEventListener("click", () => {
    appState.reader.mode = "paged";
    appState.reader.userSwitchedMode = true;
    renderReaderContent();
  });
  document.getElementById("reader-width-range").addEventListener("input", (e) => {
    appState.reader.widthPct = Number(e.target.value);
    const strip = document.querySelector(".webtoon-strip");
    if (strip) strip.style.width = `${appState.reader.widthPct}%`;
  });
  document.getElementById("btn-font-dec").addEventListener("click", async () => {
    appState.reader.fontSize = Math.max(14, appState.reader.fontSize - 1);
    renderReaderContent();
    await persistSettingsPatch({ novel_font_size: appState.reader.fontSize });
  });
  document.getElementById("btn-font-inc").addEventListener("click", async () => {
    appState.reader.fontSize = Math.min(30, appState.reader.fontSize + 1);
    renderReaderContent();
    await persistSettingsPatch({ novel_font_size: appState.reader.fontSize });
  });
  document.getElementById("novel-theme-select").addEventListener("change", async (e) => {
    appState.reader.novelTheme = e.target.value;
    renderReaderContent();
    await persistSettingsPatch({ novel_theme: appState.reader.novelTheme });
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
    if (e.key === "Escape") {
      document.getElementById("reader-overlay").classList.add("hidden");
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
      showToast(`Actualización disponible: v${result.version} (Ajustes → Actualizaciones)`);
    } else {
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
    if (checkBtn) checkBtn.disabled = false;
  }
}

async function installUpdate() {
  if (!invoke) return;
  const statusEl = document.getElementById("update-status");
  const checkBtn = document.getElementById("btn-check-update");
  const installBtn = document.getElementById("btn-install-update");

  if (checkBtn) checkBtn.disabled = true;
  if (installBtn) installBtn.disabled = true;
  if (statusEl) statusEl.textContent = "Descargando actualización firmada…";

  try {
    await invoke("install_update");
  } catch (err) {
    if (statusEl) statusEl.textContent = `Error instalando actualización: ${err}`;
    showToast("No se pudo instalar la actualización.");
    if (checkBtn) checkBtn.disabled = false;
    if (installBtn) installBtn.disabled = false;
  }
}

function bindUpdateProgress() {
  const listen = window.__TAURI__?.event?.listen;
  if (!listen) return;
  listen("update-progress", (event) => {
    const statusEl = document.getElementById("update-status");
    if (!statusEl || !event?.payload) return;
    const { downloaded, total, finished } = event.payload;
    if (finished) {
      statusEl.textContent = "Instalando actualización y reiniciando…";
    } else if (total && total > 0) {
      const pct = Math.min(100, Math.round((downloaded / total) * 100));
      statusEl.textContent = `Descargando actualización… ${pct}%`;
    } else {
      const mb = (downloaded / (1024 * 1024)).toFixed(1);
      statusEl.textContent = `Descargando actualización… ${mb} MB`;
    }
  });
}

async function init() {
  document.getElementById("script-editor").value = JSON.stringify(TEMPLATE_SCRIPT, null, 2);
  bindEvents();
  bindUpdateProgress();
  await loadAppVersion();
  await refreshState();
  await runSearch();
  setTimeout(() => checkForUpdates({ silent: true }), 4000);
}

window.addEventListener("DOMContentLoaded", init);
