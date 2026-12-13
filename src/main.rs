#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod connector;
mod detector;
mod merge;
mod models;
mod offline;
mod sources;
mod storage;

use models::{
    AppSettings, AppStateData, ChapterContent, ChapterSummary, ContentKind, CustomSourceScript,
    DetectionReport, DownloadedChapter, ScriptTestResult, SearchResponse, SeriesDetail,
    SeriesSourceRef, SeriesSummary, SourceInfo,
};
use reqwest::Client;
use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::sync::Arc;
use storage::AppStore;
use tauri::{AppHandle, Emitter, State};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri_plugin_updater::UpdaterExt;
use tokio::sync::Mutex;
use url::{Host, Url};

pub(crate) const MAX_PROXY_IMAGE_BYTES: usize = 25 * 1024 * 1024;
const MOTION_ANALYZER_TIMEOUT_SECS: u64 = 600;

struct AppCtx {
    client: Client,
    store: Arc<AppStore>,
    motion_jobs: Arc<Mutex<HashSet<String>>>,
}

fn build_http_client() -> Client {
    Client::builder()
        .user_agent(concat!(
            "Yomiori/",
            env!("CARGO_PKG_VERSION"),
            " (Shiori Yomu Desktop Reader)"
        ))
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .expect("Failed to create HTTP client")
}

fn is_disallowed_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || v4.is_multicast()
                || v4.is_documentation()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_disallowed_ip(IpAddr::V4(mapped));
            }
            let seg0 = v6.segments()[0];
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (seg0 & 0xfe00) == 0xfc00 // unique local fc00::/7
                || (seg0 & 0xffc0) == 0xfe80 // link-local fe80::/10
        }
    }
}

pub(crate) fn is_safe_proxy_url(raw: &str) -> Result<Url, &'static str> {
    let parsed = Url::parse(raw).map_err(|_| "URL inválida")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Solo se permiten URLs http/https");
    }
    let Some(host) = parsed.host() else {
        return Err("URL sin host");
    };
    match host {
        Host::Domain(domain) => {
            let lower = domain.to_lowercase();
            if lower == "localhost"
                || lower.ends_with(".localhost")
                || lower.ends_with(".local")
                || lower.ends_with(".internal")
                || lower.ends_with(".lan")
            {
                return Err("Host local bloqueado");
            }
        }
        Host::Ipv4(v4) => {
            if is_disallowed_ip(IpAddr::V4(v4)) {
                return Err("IP privada o local bloqueada");
            }
        }
        Host::Ipv6(v6) => {
            if is_disallowed_ip(IpAddr::V6(v6)) {
                return Err("IPv6 privada o local bloqueada");
            }
        }
    }
    Ok(parsed)
}

pub(crate) fn has_image_magic(bytes: &[u8]) -> bool {
    if bytes.len() < 4 {
        return false;
    }
    // JPEG, PNG, GIF, WEBP (RIFF....WEBP), AVIF/HEIF (....ftyp)
    bytes.starts_with(&[0xFF, 0xD8, 0xFF])
        || bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47])
        || bytes.starts_with(b"GIF8")
        || (bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP")
        || (bytes.len() >= 12 && &bytes[4..8] == b"ftyp")
}

#[tauri::command]
async fn get_app_state(ctx: State<'_, AppCtx>) -> Result<AppStateData, String> {
    Ok(ctx.store.get_state().await)
}

#[tauri::command]
async fn list_sources(ctx: State<'_, AppCtx>) -> Result<Vec<SourceInfo>, String> {
    let state = ctx.store.get_state().await;
    let disabled = &state.settings.disabled_builtins;

    let mut list = vec![
        SourceInfo {
            id: "mangadex".into(),
            name: "MangaDex (API Oficial)".into(),
            kind: ContentKind::Mixed,
            languages: vec!["es".into(), "es-la".into(), "en".into()],
            builtin: true,
            enabled: !disabled.contains(&"mangadex".to_string()),
            description: "Mangas, Manhwas y Manhuas gratuitos mediante API oficial, sin anuncios ni popups.".into(),
            base_url: "https://mangadex.org".into(),
        },
        SourceInfo {
            id: "gutendex".into(),
            name: "Project Gutenberg (Novelas)".into(),
            kind: ContentKind::Novel,
            languages: vec!["es".into(), "en".into()],
            builtin: true,
            enabled: !disabled.contains(&"gutendex".to_string()),
            description: "Miles de novelas y libros gratuitos de dominio público en Español e Inglés.".into(),
            base_url: "https://gutendex.com".into(),
        },
        SourceInfo {
            id: "local".into(),
            name: "Biblioteca Local".into(),
            kind: ContentKind::Mixed,
            languages: vec!["local".into()],
            builtin: true,
            enabled: !disabled.contains(&"local".to_string()),
            description: "Archivos locales .cbz, .zip, carpetas de imágenes y novelas .txt/.md/.html.".into(),
            base_url: "local://".into(),
        },
    ];

    for custom in state.custom_sources {
        list.push(SourceInfo {
            id: custom.id,
            name: custom.name,
            kind: custom.content_kind,
            languages: custom.languages,
            builtin: false,
            enabled: custom.enabled,
            description: if custom.notes.is_empty() {
                format!("Script personalizado ({})", custom.base_url)
            } else {
                custom.notes
            },
            base_url: custom.base_url,
        });
    }

    Ok(list)
}

#[tauri::command]
async fn search_catalog(
    ctx: State<'_, AppCtx>,
    query: String,
    source_filter: Option<String>,
    kind_filter: Option<String>,
    rating_filter: Option<String>,
    languages: Vec<String>,
) -> Result<SearchResponse, String> {
    let state = ctx.store.get_state().await;
    let active_langs = if languages.is_empty() {
        state.settings.languages.clone()
    } else {
        languages
    };
    let disabled = &state.settings.disabled_builtins;
    let src_filter = source_filter.as_deref().filter(|s| !s.is_empty() && *s != "all");
    let kind_f = kind_filter.as_deref().filter(|s| !s.is_empty() && *s != "all");
    let rating_f = rating_filter.as_deref().filter(|s| !s.is_empty() && *s != "all");
    let include_nsfw = state.settings.show_nsfw && rating_f != Some("safe");
    let include_external = state.settings.show_external_chapters;

    let mut results = Vec::new();
    let mut warnings = Vec::new();

    // 1. MangaDex
    let want_mangadex = (src_filter.is_none() || src_filter == Some("mangadex"))
        && !disabled.contains(&"mangadex".to_string())
        && kind_f != Some("novel");

    // 2. Gutendex
    let want_gutendex = (src_filter.is_none() || src_filter == Some("gutendex"))
        && !disabled.contains(&"gutendex".to_string())
        && (kind_f.is_none() || kind_f == Some("novel"))
        && rating_f != Some("adult");

    let (md_res, gt_res) = tokio::join!(
        async {
            if want_mangadex {
                sources::mangadex::search(
                    &ctx.client,
                    &query,
                    &active_langs,
                    kind_f,
                    include_nsfw,
                    include_external,
                )
                .await
            } else {
                Ok(Vec::new())
            }
        },
        async {
            if want_gutendex {
                sources::gutendex::search(&ctx.client, &query, &active_langs).await
            } else {
                Ok(Vec::new())
            }
        }
    );

    match md_res {
        Ok(items) => results.extend(items),
        Err(err) => warnings.push(format!("MangaDex: {err}")),
    }
    match gt_res {
        Ok(items) => results.extend(items),
        Err(err) => warnings.push(format!("Project Gutenberg: {err}")),
    }

    // 3. Local folders
    let want_local = (src_filter.is_none() || src_filter == Some("local"))
        && !disabled.contains(&"local".to_string());
    if want_local && !state.settings.local_folders.is_empty() {
        let local_items = sources::local::scan_local_folders(&state.settings.local_folders, &query);
        results.extend(local_items);
    }

    // 4. Custom scripts (parallel)
    let mut custom_set = tokio::task::JoinSet::new();
    for script in state.custom_sources.iter().cloned() {
        if !script.enabled {
            continue;
        }
        if let Some(sf) = src_filter {
            if sf != script.id {
                continue;
            }
        }
        let client = ctx.client.clone();
        let q = query.clone();
        let name = script.name.clone();
        custom_set.spawn(async move { (name, connector::search_custom(&client, &script, &q).await) });
    }
    while let Some(joined) = custom_set.join_next().await {
        match joined {
            Ok((_name, Ok(items))) => results.extend(items),
            Ok((name, Err(err))) => warnings.push(format!("{name}: {err}")),
            Err(err) => warnings.push(format!("Error interno en conector: {err}")),
        }
    }

    // Final kind filter check
    if let Some(kf) = kind_f {
        results.retain(|item| match kf {
            "manga" => item.kind == ContentKind::Manga,
            "manhwa" => item.kind == ContentKind::Manhwa,
            "novel" => item.kind == ContentKind::Novel,
            _ => true,
        });
    }

    // Merge matching series across sources first so adult flags propagate across merged entries
    let mut merged = merge::merge_series_results(results);

    // Final +18 content rating filter
    if !state.settings.show_nsfw || rating_f == Some("safe") {
        merged.retain(|item| !item.is_adult);
    } else if rating_f == Some("adult") {
        merged.retain(|item| item.is_adult);
    }

    Ok(SearchResponse {
        items: merged,
        warnings,
    })
}

async fn fetch_single_source_detail(
    client: &Client,
    store: &AppStore,
    source_id: &str,
    series_id: &str,
    active_langs: &[String],
    include_nsfw: bool,
    include_external: bool,
) -> Result<SeriesDetail, String> {
    let mut detail = match source_id {
        "mangadex" => {
            sources::mangadex::get_series_detail(
                client,
                series_id,
                active_langs,
                include_nsfw,
                include_external,
            )
            .await?
        }
        "gutendex" => sources::gutendex::get_series_detail(client, series_id).await?,
        "local" => sources::local::get_local_detail(series_id)?,
        other => {
            let script = store
                .get_custom_source(other)
                .await
                .ok_or_else(|| format!("Fuente personalizada no encontrada: {other}"))?;
            connector::get_series_detail_custom(client, &script, series_id).await?
        }
    };
    merge::ensure_sources_populated(&mut detail.summary);
    for ch in &mut detail.chapters {
        if ch.source_name.is_empty() {
            ch.source_name = detail.summary.source_name.clone();
        }
    }
    merge::sort_chapters(&mut detail.chapters);
    Ok(detail)
}

fn series_cache_key(
    kind: &ContentKind,
    title: &str,
    fallback_source_id: &str,
    fallback_series_id: &str,
) -> String {
    let norm = merge::normalize_title(title);
    if !norm.is_empty() {
        format!("{}:{norm}", merge::kind_bucket(kind))
    } else {
        format!("id:{fallback_source_id}::{fallback_series_id}")
    }
}

fn is_source_active(state: &AppStateData, source_id: &str) -> bool {
    match source_id {
        "mangadex" | "gutendex" | "local" => {
            !state.settings.disabled_builtins.iter().any(|d| d == source_id)
        }
        other => state.custom_sources.iter().any(|c| c.id == other && c.enabled),
    }
}

fn custom_script_fits_kind(script: &CustomSourceScript, kind: &ContentKind) -> bool {
    if *kind == ContentKind::Novel {
        matches!(script.content_kind, ContentKind::Novel | ContentKind::Mixed)
    } else {
        script.content_kind != ContentKind::Novel
    }
}

async fn search_custom_scripts_for_series(
    client: &Client,
    scripts: Vec<CustomSourceScript>,
    series: &SeriesSummary,
) -> (Vec<SeriesSourceRef>, Vec<String>) {
    let mut set = tokio::task::JoinSet::new();
    let primary_q = series.title.trim().to_string();
    let alt_q = series
        .alt_title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case(&primary_q))
        .map(|s| s.to_string());
    let target = series.clone();

    for script in scripts {
        let client = client.clone();
        let q1 = primary_q.clone();
        let q2 = alt_q.clone();
        let target_clone = target.clone();
        let sid = script.id.clone();
        set.spawn(async move {
            let mut matched = Vec::new();
            let mut ok = false;
            if let Ok(items) = connector::search_custom(&client, &script, &q1).await {
                ok = true;
                for cand in items {
                    if merge::matches_series(&target_clone, &cand) {
                        matched.push(merge::series_source_ref(&cand));
                    }
                }
            }
            if matched.is_empty() {
                if let Some(alt) = q2 {
                    if let Ok(items) = connector::search_custom(&client, &script, &alt).await {
                        ok = true;
                        for cand in items {
                            if merge::matches_series(&target_clone, &cand) {
                                matched.push(merge::series_source_ref(&cand));
                            }
                        }
                    }
                }
            }
            (sid, ok, matched)
        });
    }

    let mut found_refs = Vec::new();
    let mut checked_ids = Vec::new();
    while let Some(joined) = set.join_next().await {
        if let Ok((sid, ok, refs)) = joined {
            if ok {
                checked_ids.push(sid);
            }
            for r in refs {
                if !found_refs
                    .iter()
                    .any(|x: &SeriesSourceRef| x.source_id == r.source_id && x.series_id == r.series_id)
                {
                    found_refs.push(r);
                }
            }
        }
    }
    (found_refs, checked_ids)
}

async fn fetch_multiple_source_details(
    client: &Client,
    store: &Arc<AppStore>,
    targets: &[SeriesSourceRef],
    active_langs: &[String],
    include_nsfw: bool,
    include_external: bool,
) -> (Vec<SeriesDetail>, Vec<String>) {
    let mut set = tokio::task::JoinSet::new();
    for (idx, target) in targets.iter().cloned().enumerate() {
        let client = client.clone();
        let store = store.clone();
        let langs = active_langs.to_vec();
        set.spawn(async move {
            let res = fetch_single_source_detail(
                &client,
                &store,
                &target.source_id,
                &target.series_id,
                &langs,
                include_nsfw,
                include_external,
            )
            .await;
            (idx, target, res)
        });
    }

    let mut ordered_ok: Vec<(usize, SeriesDetail)> = Vec::new();
    let mut source_errors: Vec<String> = Vec::new();

    while let Some(joined) = set.join_next().await {
        match joined {
            Ok((idx, _target, Ok(detail))) => ordered_ok.push((idx, detail)),
            Ok((_idx, target, Err(err))) => {
                source_errors.push(format!("{}: {err}", target.source_name));
            }
            Err(err) => source_errors.push(format!("Error interno al consultar fuente: {err}")),
        }
    }

    ordered_ok.sort_by_key(|(idx, _)| *idx);
    let details: Vec<SeriesDetail> = ordered_ok.into_iter().map(|(_, d)| d).collect();
    (details, source_errors)
}

#[tauri::command]
async fn get_series_detail(
    ctx: State<'_, AppCtx>,
    source_id: String,
    series_id: String,
    languages: Vec<String>,
    sources: Option<Vec<SeriesSourceRef>>,
    title: Option<String>,
    kind: Option<ContentKind>,
) -> Result<SeriesDetail, String> {
    let state = ctx.store.get_state().await;
    let active_langs = if languages.is_empty() {
        state.settings.languages.clone()
    } else {
        languages
    };

    let mut targets: Vec<SeriesSourceRef> = Vec::new();
    if let Some(refs) = sources {
        for r in refs {
            if !targets
                .iter()
                .any(|t| t.source_id == r.source_id && t.series_id == r.series_id)
            {
                targets.push(r);
            }
        }
    }
    if targets.is_empty() {
        targets.push(SeriesSourceRef {
            source_id: source_id.clone(),
            source_name: source_id.clone(),
            series_id: series_id.clone(),
            url: String::new(),
            languages: Vec::new(),
        });
    }

    // 1. Hydrate targets from persistent source-link cache before fetching
    let initial_cache_key = title.as_deref().and_then(|t| {
        let trimmed = t.trim();
        if trimmed.is_empty() {
            None
        } else {
            let k = kind.as_ref().unwrap_or(&ContentKind::Manga);
            Some(series_cache_key(k, trimmed, &source_id, &series_id))
        }
    });
    let ref_pairs: Vec<(String, String)> = targets
        .iter()
        .map(|t| (t.source_id.clone(), t.series_id.clone()))
        .collect();
    let mut checked_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
    if let Some((_k, cached)) = ctx
        .store
        .find_cached_source_link(initial_cache_key.as_deref(), &ref_pairs)
        .await
    {
        for cid in cached.checked_source_ids {
            checked_ids.insert(cid);
        }
        for sref in cached.sources {
            if is_source_active(&state, &sref.source_id)
                && !targets
                    .iter()
                    .any(|t| t.source_id == sref.source_id && t.series_id == sref.series_id)
            {
                targets.push(sref);
            }
        }
    }

    let include_nsfw = state.settings.show_nsfw;
    let include_external = state.settings.show_external_chapters;

    // 2. Fetch all currently known targets in parallel
    let (mut details, mut source_errors) = fetch_multiple_source_details(
        &ctx.client,
        &ctx.store,
        &targets,
        &active_langs,
        include_nsfw,
        include_external,
    )
    .await;

    if details.is_empty() {
        return Err(if source_errors.is_empty() {
            "No se pudo cargar la serie desde ninguna fuente.".into()
        } else {
            source_errors.join(" | ")
        });
    }

    let mut merged = if details.len() == 1 && source_errors.is_empty() {
        details.remove(0)
    } else {
        merge::merge_series_details(details, source_errors.clone())
            .ok_or_else(|| "No se pudo unificar los capítulos.".to_string())?
    };

    // Preserve all known source refs even if one failed transiently
    for t in &targets {
        if !merged
            .summary
            .sources
            .iter()
            .any(|s| s.source_id == t.source_id && s.series_id == t.series_id)
        {
            merged.summary.sources.push(t.clone());
        }
    }

    // 3. Auto-discover enabled custom sources that haven't been checked for this series yet
    let final_cache_key = series_cache_key(
        &merged.summary.kind,
        &merged.summary.title,
        &merged.summary.source_id,
        &merged.summary.id,
    );
    let mut extra_targets: Vec<SeriesSourceRef> = Vec::new();
    if initial_cache_key.as_deref() != Some(final_cache_key.as_str()) {
        if let Some((_k, cached)) = ctx
            .store
            .find_cached_source_link(Some(&final_cache_key), &[])
            .await
        {
            for cid in cached.checked_source_ids {
                checked_ids.insert(cid);
            }
            for sref in cached.sources {
                if is_source_active(&state, &sref.source_id)
                    && !targets
                        .iter()
                        .any(|t| t.source_id == sref.source_id && t.series_id == sref.series_id)
                    && !extra_targets
                        .iter()
                        .any(|t| t.source_id == sref.source_id && t.series_id == sref.series_id)
                {
                    extra_targets.push(sref);
                }
            }
        }
    }

    let existing_source_ids: std::collections::HashSet<String> = merged
        .summary
        .sources
        .iter()
        .map(|s| s.source_id.clone())
        .chain(extra_targets.iter().map(|s| s.source_id.clone()))
        .collect();

    let unchecked_custom: Vec<CustomSourceScript> = state
        .custom_sources
        .iter()
        .filter(|s| {
            s.enabled
                && !existing_source_ids.contains(&s.id)
                && !checked_ids.contains(&s.id)
                && custom_script_fits_kind(s, &merged.summary.kind)
        })
        .cloned()
        .collect();

    let mut newly_checked = Vec::new();
    if !unchecked_custom.is_empty() {
        let (discovered_refs, ok_ids) =
            search_custom_scripts_for_series(&ctx.client, unchecked_custom, &merged.summary).await;
        newly_checked = ok_ids;
        for sref in discovered_refs {
            if !merged
                .summary
                .sources
                .iter()
                .any(|s| s.source_id == sref.source_id && s.series_id == sref.series_id)
                && !extra_targets
                    .iter()
                    .any(|s| s.source_id == sref.source_id && s.series_id == sref.series_id)
            {
                extra_targets.push(sref);
            }
        }
    }

    if !extra_targets.is_empty() {
        let (extra_details, extra_errors) = fetch_multiple_source_details(
            &ctx.client,
            &ctx.store,
            &extra_targets,
            &active_langs,
            include_nsfw,
            include_external,
        )
        .await;
        source_errors.extend(extra_errors);
        if !extra_details.is_empty() {
            let mut all_details = vec![merged];
            all_details.extend(extra_details);
            merged = merge::merge_series_details(all_details, source_errors)
                .ok_or_else(|| "No se pudo unificar los capítulos.".to_string())?;
        } else {
            merged.source_errors = source_errors;
        }
        for t in extra_targets {
            if !merged
                .summary
                .sources
                .iter()
                .any(|s| s.source_id == t.source_id && s.series_id == t.series_id)
            {
                merged.summary.sources.push(t);
            }
        }
    }

    // Persist discovered sources & checked custom source IDs so re-entering is instant
    if !newly_checked.is_empty() || merged.summary.sources.len() > 1 {
        let _ = ctx
            .store
            .upsert_cached_source_link(
                final_cache_key,
                merged.summary.sources.clone(),
                newly_checked,
            )
            .await;
    }

    Ok(merged)
}

#[tauri::command]
async fn find_matching_sources(
    ctx: State<'_, AppCtx>,
    mut series: SeriesSummary,
    languages: Vec<String>,
) -> Result<Vec<SeriesSourceRef>, String> {
    merge::ensure_sources_populated(&mut series);
    let state = ctx.store.get_state().await;
    let active_langs = if languages.is_empty() {
        state.settings.languages.clone()
    } else {
        languages
    };
    let disabled = &state.settings.disabled_builtins;
    let existing_ids: std::collections::HashSet<String> =
        series.sources.iter().map(|s| s.source_id.clone()).collect();

    let query = series.title.trim().to_string();
    let mut candidates = Vec::new();
    let mut checked_ids = Vec::new();

    let is_novel = series.kind == ContentKind::Novel;
    let want_mangadex = !is_novel
        && !existing_ids.contains("mangadex")
        && !disabled.contains(&"mangadex".to_string());
    let want_gutendex = is_novel
        && !existing_ids.contains("gutendex")
        && !disabled.contains(&"gutendex".to_string());

    let include_nsfw = state.settings.show_nsfw || series.is_adult;
    let include_external = state.settings.show_external_chapters;
    let (md_res, gt_res) = tokio::join!(
        async {
            if want_mangadex {
                sources::mangadex::search(
                    &ctx.client,
                    &query,
                    &active_langs,
                    None,
                    include_nsfw,
                    include_external,
                )
                .await
            } else {
                Ok(Vec::new())
            }
        },
        async {
            if want_gutendex {
                sources::gutendex::search(&ctx.client, &query, &active_langs).await
            } else {
                Ok(Vec::new())
            }
        }
    );

    if let Ok(items) = md_res {
        if want_mangadex {
            checked_ids.push("mangadex".into());
        }
        candidates.extend(items);
    }
    if let Ok(items) = gt_res {
        if want_gutendex {
            checked_ids.push("gutendex".into());
        }
        candidates.extend(items);
    }

    if !existing_ids.contains("local")
        && !disabled.contains(&"local".to_string())
        && !state.settings.local_folders.is_empty()
    {
        checked_ids.push("local".into());
        candidates.extend(sources::local::scan_local_folders(
            &state.settings.local_folders,
            &query,
        ));
    }

    let custom_scripts: Vec<CustomSourceScript> = state
        .custom_sources
        .iter()
        .filter(|s| s.enabled && !existing_ids.contains(&s.id))
        .cloned()
        .collect();
    let (custom_refs, custom_checked) =
        search_custom_scripts_for_series(&ctx.client, custom_scripts, &series).await;
    checked_ids.extend(custom_checked);

    let mut out = series.sources.clone();
    for cand in candidates {
        if merge::matches_series(&series, &cand)
            && !out
                .iter()
                .any(|s| s.source_id == cand.source_id && s.series_id == cand.id)
        {
            out.push(merge::series_source_ref(&cand));
        }
    }
    for r in custom_refs {
        if !out
            .iter()
            .any(|s| s.source_id == r.source_id && s.series_id == r.series_id)
        {
            out.push(r);
        }
    }

    let cache_key = series_cache_key(&series.kind, &series.title, &series.source_id, &series.id);
    let _ = ctx
        .store
        .upsert_cached_source_link(cache_key, out.clone(), checked_ids)
        .await;

    Ok(out)
}

async fn fetch_chapter_content_online(
    ctx: &AppCtx,
    source_id: &str,
    chapter_id: &str,
    chapter_title: &str,
    is_manhwa: bool,
) -> Result<ChapterContent, String> {
    match source_id {
        "mangadex" => {
            sources::mangadex::get_chapter_content(&ctx.client, chapter_id, chapter_title, is_manhwa)
                .await
        }
        "gutendex" => {
            sources::gutendex::get_chapter_content(&ctx.client, chapter_id, chapter_title).await
        }
        "local" => sources::local::read_local_chapter(chapter_id, chapter_title),
        other => {
            let script = ctx
                .store
                .get_custom_source(other)
                .await
                .ok_or_else(|| format!("Fuente personalizada no encontrada: {other}"))?;
            connector::get_chapter_content_custom(&ctx.client, &script, chapter_id, chapter_title)
                .await
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
struct MotionProgressEvent {
    key: String,
    source_id: String,
    chapter_id: String,
    percent: u8,
    message: String,
    done: bool,
    error: Option<String>,
}

#[tauri::command]
async fn list_motion_ready_chapters(ctx: State<'_, AppCtx>) -> Result<Vec<String>, String> {
    let data = ctx.store.get_state().await;
    let dl_root = ctx.store.downloads_root();
    let ready = data
        .downloads
        .iter()
        .filter(|d| offline::has_motion_timeline(&dl_root, d))
        .map(|d| format!("{}::{}", d.source_id, d.chapter_id))
        .collect();
    Ok(ready)
}

#[tauri::command]
async fn analyze_chapter_motion(
    app: tauri::AppHandle,
    ctx: State<'_, AppCtx>,
    source_id: String,
    chapter_id: String,
) -> Result<serde_json::Value, String> {
    let key = format!("{source_id}::{chapter_id}");
    {
        let mut jobs = ctx.motion_jobs.lock().await;
        if !jobs.insert(key.clone()) {
            return Err("Este capítulo ya se está analizando.".to_string());
        }
    }

    let result = run_motion_analysis(&app, &ctx, &key, &source_id, &chapter_id).await;

    {
        let mut jobs = ctx.motion_jobs.lock().await;
        jobs.remove(&key);
    }

    result
}

async fn run_motion_analysis(
    app: &tauri::AppHandle,
    ctx: &State<'_, AppCtx>,
    key: &str,
    source_id: &str,
    chapter_id: &str,
) -> Result<serde_json::Value, String> {
    use tokio::io::{AsyncBufReadExt, BufReader};
    use tokio::process::Command;

    let entry = ctx
        .store
        .find_download(source_id, chapter_id)
        .await
        .ok_or_else(|| "El capítulo debe estar descargado offline primero.".to_string())?;

    let dl_root = ctx.store.downloads_root();
    let chapter_dir = offline::resolve_chapter_dir(&dl_root, &entry)
        .ok_or_else(|| "Ruta de capítulo offline inválida.".to_string())?;

    let mode = offline::select_analyzer_mode(&dl_root, &entry)?;
    let (exe_path, base_args) = offline::resolve_analyzer_command(mode).ok_or_else(|| {
        "No se encontró el analizador de Modo Cine empaquetado ni scripts/motion_analyzer."
            .to_string()
    })?;

    let start_msg = if mode == "manga" {
        "Iniciando analizador de manga (viñetas por página)…".to_string()
    } else {
        "Iniciando analizador de paneles…".to_string()
    };

    let _ = app.emit(
        "motion-progress",
        MotionProgressEvent {
            key: key.to_string(),
            source_id: source_id.to_string(),
            chapter_id: chapter_id.to_string(),
            percent: 2,
            message: start_msg,
            done: false,
            error: None,
        },
    );

    let mut cmd = Command::new(&exe_path);
    for arg in &base_args {
        cmd.arg(arg);
    }
    cmd.arg(&chapter_dir)
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        // CREATE_NO_WINDOW prevents a console window flash on Windows
        cmd.creation_flags(0x08000000);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("No se pudo ejecutar el analizador ({}): {e}", exe_path.display()))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let app_clone = app.clone();
    let key_clone = key.to_string();
    let sid_clone = source_id.to_string();
    let cid_clone = chapter_id.to_string();

    let stdout_task = tokio::spawn(async move {
        if let Some(out) = stdout {
            let mut reader = BufReader::new(out);
            let mut buf = Vec::new();
            while let Ok(n) = reader.read_until(b'\n', &mut buf).await {
                if n == 0 {
                    break;
                }
                let line = String::from_utf8_lossy(&buf);
                if let Some(rest) = line.trim().strip_prefix("PROGRESS:") {
                    if let Some((pct_str, msg)) = rest.split_once(':') {
                        if let Ok(pct) = pct_str.trim().parse::<u8>() {
                            let _ = app_clone.emit(
                                "motion-progress",
                                MotionProgressEvent {
                                    key: key_clone.clone(),
                                    source_id: sid_clone.clone(),
                                    chapter_id: cid_clone.clone(),
                                    percent: pct.min(99),
                                    message: msg.trim().to_string(),
                                    done: false,
                                    error: None,
                                },
                            );
                        }
                    }
                }
                buf.clear();
            }
        }
    });

    let stderr_task = tokio::spawn(async move {
        let mut errs = Vec::new();
        if let Some(err_stream) = stderr {
            let mut reader = BufReader::new(err_stream);
            let mut buf = Vec::new();
            while let Ok(n) = reader.read_until(b'\n', &mut buf).await {
                if n == 0 {
                    break;
                }
                if errs.len() < 40 {
                    errs.push(String::from_utf8_lossy(&buf).trim_end().to_string());
                }
                buf.clear();
            }
        }
        errs.join("\n")
    });

    let wait_res = tokio::time::timeout(
        std::time::Duration::from_secs(MOTION_ANALYZER_TIMEOUT_SECS),
        child.wait(),
    )
    .await;

    let status = match wait_res {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => return Err(format!("Error esperando al analizador: {e}")),
        Err(_) => {
            let _ = child.kill().await;
            let msg = "El analizador superó el tiempo máximo de espera (10 min).".to_string();
            let _ = app.emit(
                "motion-progress",
                MotionProgressEvent {
                    key: key.to_string(),
                    source_id: source_id.to_string(),
                    chapter_id: chapter_id.to_string(),
                    percent: 0,
                    message: "Tiempo de espera agotado".to_string(),
                    done: true,
                    error: Some(msg.clone()),
                },
            );
            return Err(msg);
        }
    };

    let _ = stdout_task.await;
    let stderr_text = stderr_task.await.unwrap_or_default();

    if !status.success() {
        let msg = if stderr_text.trim().is_empty() {
            format!("El analizador terminó con código {:?}", status.code())
        } else {
            stderr_text.trim().to_string()
        };
        let _ = app.emit(
            "motion-progress",
            MotionProgressEvent {
                key: key.to_string(),
                source_id: source_id.to_string(),
                chapter_id: chapter_id.to_string(),
                percent: 0,
                message: "Error durante el análisis".to_string(),
                done: true,
                error: Some(msg.clone()),
            },
        );
        return Err(msg);
    }

    let timeline = offline::load_motion_timeline(&dl_root, &entry)
        .ok_or_else(|| "El analizador terminó pero no se encontró motion/timeline.json.".to_string())?;

    let panel_count = timeline
        .get("panelCount")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let bubble_count = timeline
        .get("bubbleCount")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    let _ = app.emit(
        "motion-progress",
        MotionProgressEvent {
            key: key.to_string(),
            source_id: source_id.to_string(),
            chapter_id: chapter_id.to_string(),
            percent: 100,
            message: format!("Modo Cine listo ({panel_count} paneles, {bubble_count} globos)"),
            done: true,
            error: None,
        },
    );

    Ok(timeline)
}

#[tauri::command]
async fn get_motion_timeline(
    ctx: State<'_, AppCtx>,
    source_id: String,
    chapter_id: String,
) -> Result<Option<serde_json::Value>, String> {
    if let Some(entry) = ctx.store.find_download(&source_id, &chapter_id).await {
        return Ok(offline::load_motion_timeline(
            &ctx.store.downloads_root(),
            &entry,
        ));
    }
    Ok(None)
}

#[tauri::command]
async fn get_chapter_content(
    ctx: State<'_, AppCtx>,
    source_id: String,
    chapter_id: String,
    chapter_title: String,
    is_manhwa: bool,
) -> Result<ChapterContent, String> {
    if let Some(entry) = ctx.store.find_download(&source_id, &chapter_id).await {
        if let Some(content) = offline::load_offline_chapter(&ctx.store.downloads_root(), &entry) {
            return Ok(content);
        }
    }
    fetch_chapter_content_online(&ctx, &source_id, &chapter_id, &chapter_title, is_manhwa).await
}

#[tauri::command]
async fn download_chapter(
    ctx: State<'_, AppCtx>,
    series: SeriesSummary,
    chapter: ChapterSummary,
) -> Result<DownloadedChapter, String> {
    if chapter.external_url.is_some() {
        return Err("Los capítulos externos no se pueden descargar.".to_string());
    }
    let is_manhwa = matches!(series.kind, ContentKind::Manhwa);
    let content = fetch_chapter_content_online(
        &ctx,
        &chapter.source_id,
        &chapter.id,
        &chapter.title,
        is_manhwa,
    )
    .await?;
    let entry = offline::save_offline_chapter(
        &ctx.client,
        &ctx.store.downloads_root(),
        series,
        &chapter,
        content,
    )
    .await?;
    ctx.store.upsert_download(entry).await
}

#[tauri::command]
async fn delete_downloaded_chapter(
    ctx: State<'_, AppCtx>,
    source_id: String,
    chapter_id: String,
) -> Result<(), String> {
    if let Some(removed) = ctx.store.remove_download(&source_id, &chapter_id).await? {
        offline::delete_offline_chapter_dir(&ctx.store.downloads_root(), &removed.rel_dir);
    }
    Ok(())
}

#[tauri::command]
async fn delete_downloaded_series(
    ctx: State<'_, AppCtx>,
    series_key: String,
) -> Result<(), String> {
    let removed = ctx.store.remove_series_downloads(&series_key).await?;
    if !removed.is_empty() {
        offline::delete_offline_series_dir(&ctx.store.downloads_root(), &series_key);
    }
    Ok(())
}

#[tauri::command]
async fn detect_source_url(ctx: State<'_, AppCtx>, url: String) -> Result<DetectionReport, String> {
    detector::detect_url(&ctx.client, &url).await
}

#[tauri::command]
async fn test_source_script(
    ctx: State<'_, AppCtx>,
    script: CustomSourceScript,
    test_input: String,
    test_mode: String,
) -> Result<ScriptTestResult, String> {
    Ok(connector::test_script(&ctx.client, &script, &test_input, &test_mode).await)
}

#[tauri::command]
async fn open_direct_url(
    ctx: State<'_, AppCtx>,
    url: String,
    script: CustomSourceScript,
) -> Result<ChapterContent, String> {
    connector::get_chapter_content_custom(&ctx.client, &script, &url, &script.name).await
}

#[tauri::command]
async fn save_custom_source(
    ctx: State<'_, AppCtx>,
    script: CustomSourceScript,
) -> Result<Vec<CustomSourceScript>, String> {
    ctx.store.save_custom_source(script).await
}

#[tauri::command]
async fn delete_custom_source(
    ctx: State<'_, AppCtx>,
    id: String,
) -> Result<Vec<CustomSourceScript>, String> {
    ctx.store.delete_custom_source(&id).await
}

#[tauri::command]
async fn update_settings(
    ctx: State<'_, AppCtx>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    ctx.store.update_settings(settings).await
}

#[tauri::command]
async fn toggle_library(ctx: State<'_, AppCtx>, series: SeriesSummary) -> Result<bool, String> {
    ctx.store.toggle_library(series).await
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    let parsed = is_safe_proxy_url(&url).map_err(|e| e.to_string())?;
    let target = parsed.as_str().to_string();

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &target])
            .spawn()
            .map_err(|e| format!("No se pudo abrir el navegador: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("No se pudo abrir el navegador: {e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("No se pudo abrir el navegador: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
async fn record_history(
    ctx: State<'_, AppCtx>,
    series: SeriesSummary,
    chapter_id: String,
    chapter_title: String,
    chapter_url: String,
    progress: f32,
) -> Result<(), String> {
    ctx.store
        .record_history(series, chapter_id, chapter_title, chapter_url, progress)
        .await
}

#[tauri::command]
async fn save_novel_progress(
    ctx: State<'_, AppCtx>,
    key: String,
    series_key: String,
    chapter_id: String,
    progress: f32,
    paragraph_index: usize,
) -> Result<models::NovelProgress, String> {
    ctx.store
        .save_novel_progress(
            key,
            models::NovelProgress {
                series_key,
                chapter_id,
                progress,
                paragraph_index,
                updated_at: String::new(),
            },
        )
        .await
}

#[tauri::command]
async fn upsert_novel_bookmark(
    ctx: State<'_, AppCtx>,
    bookmark: models::NovelBookmark,
) -> Result<Vec<models::NovelBookmark>, String> {
    ctx.store.upsert_novel_bookmark(bookmark).await
}

#[tauri::command]
async fn delete_novel_bookmark(
    ctx: State<'_, AppCtx>,
    id: String,
) -> Result<Vec<models::NovelBookmark>, String> {
    ctx.store.delete_novel_bookmark(&id).await
}

#[derive(serde::Deserialize)]
struct LlmParagraphInput {
    index: usize,
    text: String,
}

#[tauri::command]
async fn analyze_novel_narration_llm(
    endpoint: String,
    model: String,
    api_key: String,
    paragraphs: Vec<LlmParagraphInput>,
) -> Result<Vec<models::LlmNarrationCue>, String> {
    let trimmed_endpoint = endpoint.trim();
    if trimmed_endpoint.is_empty() {
        return Err("Configura un endpoint LLM válido (ej. Ollama o API compatible con OpenAI).".into());
    }
    let parsed_url = url::Url::parse(trimmed_endpoint)
        .map_err(|e| format!("URL de endpoint LLM inválida: {e}"))?;
    if !matches!(parsed_url.scheme(), "http" | "https") {
        return Err("El endpoint LLM debe usar http:// o https://.".into());
    }
    if paragraphs.is_empty() {
        return Ok(Vec::new());
    }

    let capped: Vec<LlmParagraphInput> = paragraphs.into_iter().take(12).collect();
    let mut numbered = String::new();
    for p in &capped {
        let snippet: String = p.text.chars().take(600).collect();
        numbered.push_str(&format!("[{}] {}\n", p.index, snippet));
    }

    let system_prompt = "You are a dramatic audiobook director. Analyze each numbered novel paragraph and return ONLY a JSON array of objects (no markdown, no explanation). Each object must have: {\"paragraph_index\": int, \"mood\": \"neutral\"|\"suspense\"|\"whisper\"|\"action\"|\"shout\"|\"sad\"|\"question\"|\"dialogue\", \"intensity\": 0.0-1.0, \"pause_before_ms\": 0-900, \"pause_after_ms\": 80-1100, \"rate_scale\": 0.72-1.25, \"pitch_scale\": 0.80-1.22, \"speaker\": null or short character/narrator tag}. Match suspense with slower rate, lower pitch, longer pauses; action with faster rate; whisper with low pitch/slow rate.";

    let payload = serde_json::json!({
        "model": if model.trim().is_empty() { "llama3.2" } else { model.trim() },
        "temperature": 0.2,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": numbered }
        ]
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(25))
        .build()
        .map_err(|e| format!("Error creando cliente HTTP para LLM: {e}"))?;

    let mut req = client.post(parsed_url).json(&payload);
    if !api_key.trim().is_empty() {
        req = req.bearer_auth(api_key.trim());
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("No se pudo conectar con el endpoint LLM: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        let preview: String = body.chars().take(180).collect();
        return Err(format!("El endpoint LLM devolvió HTTP {status}: {preview}"));
    }

    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Respuesta JSON inválida del LLM: {e}"))?;

    let raw_content = json
        .pointer("/choices/0/message/content")
        .or_else(|| json.pointer("/message/content"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| "El LLM no devolvió contenido en choices[0].message.content".to_string())?;

    let cleaned = raw_content
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();

    let json_slice = if let (Some(start), Some(end)) = (cleaned.find('['), cleaned.rfind(']')) {
        &cleaned[start..=end]
    } else {
        cleaned
    };

    let mut cues: Vec<models::LlmNarrationCue> = serde_json::from_str(json_slice)
        .map_err(|e| format!("No se pudo interpretar el JSON de prosodia del LLM: {e}"))?;

    for cue in &mut cues {
        cue.mood = match cue.mood.trim().to_lowercase().as_str() {
            "suspense" | "whisper" | "action" | "shout" | "sad" | "question" | "dialogue" => {
                cue.mood.trim().to_lowercase()
            }
            _ => "neutral".to_string(),
        };
        cue.intensity = if cue.intensity.is_finite() {
            cue.intensity.clamp(0.0, 1.0)
        } else {
            0.7
        };
        cue.pause_before_ms = cue.pause_before_ms.min(1200);
        cue.pause_after_ms = cue.pause_after_ms.clamp(60, 1400);
        cue.rate_scale = if cue.rate_scale.is_finite() && cue.rate_scale > 0.0 {
            cue.rate_scale.clamp(0.72, 1.28)
        } else {
            1.0
        };
        cue.pitch_scale = if cue.pitch_scale.is_finite() && cue.pitch_scale > 0.0 {
            cue.pitch_scale.clamp(0.78, 1.24)
        } else {
            1.0
        };
    }

    Ok(cues)
}

#[derive(serde::Serialize)]
struct UpdateCheckResult {
    available: bool,
    current_version: String,
    version: Option<String>,
    notes: Option<String>,
    date: Option<String>,
}

#[derive(Clone, serde::Serialize)]
struct UpdateProgressEvent {
    downloaded: u64,
    total: Option<u64>,
    finished: bool,
}

#[tauri::command]
fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
async fn check_for_updates(app: AppHandle) -> Result<UpdateCheckResult, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let updater = app
        .updater()
        .map_err(|e| format!("No se pudo inicializar el actualizador: {e}"))?;
    match updater
        .check()
        .await
        .map_err(|e| format!("Error buscando actualizaciones: {e}"))?
    {
        Some(update) => Ok(UpdateCheckResult {
            available: true,
            current_version,
            version: Some(update.version.clone()),
            notes: update.body.clone(),
            date: update.date.map(|d| d.to_string()),
        }),
        None => Ok(UpdateCheckResult {
            available: false,
            current_version,
            version: None,
            notes: None,
            date: None,
        }),
    }
}

#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    let updater = app
        .updater()
        .map_err(|e| format!("No se pudo inicializar el actualizador: {e}"))?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|e| format!("Error verificando actualización: {e}"))?
    else {
        return Err("No hay actualizaciones pendientes.".to_string());
    };

    let mut downloaded: u64 = 0;
    let progress_app = app.clone();
    let finish_app = app.clone();
    update
        .download_and_install(
            move |chunk_len, content_len| {
                downloaded += chunk_len as u64;
                let _ = progress_app.emit(
                    "update-progress",
                    UpdateProgressEvent {
                        downloaded,
                        total: content_len,
                        finished: false,
                    },
                );
            },
            move || {
                let _ = finish_app.emit(
                    "update-progress",
                    UpdateProgressEvent {
                        downloaded: 0,
                        total: None,
                        finished: true,
                    },
                );
            },
        )
        .await
        .map_err(|e| format!("Error descargando o instalando actualización: {e}"))?;

    app.restart();
}

fn main() {
    let client = build_http_client();
    let proxy_client = client.clone();
    let store = Arc::new(AppStore::load_default());
    let downloads_root = store.downloads_root();

    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppCtx {
            client,
            store,
            motion_jobs: Arc::new(Mutex::new(HashSet::new())),
        })
        .register_asynchronous_uri_scheme_protocol("tomo-img", move |_ctx, request, responder| {
            let client = proxy_client.clone();
            let dl_root = downloads_root.clone();
            let uri_str = request.uri().to_string();

            tauri::async_runtime::spawn(async move {
                let parsed = Url::parse(&uri_str).ok();
                let params: HashMap<String, String> = parsed
                    .as_ref()
                    .map(|u| u.query_pairs().into_owned().collect())
                    .unwrap_or_default();

                if let Some(rel) = params.get("offline") {
                    if let Some(file_path) = offline::resolve_offline_asset(&dl_root, rel) {
                        if let Ok(bytes) = std::fs::read(&file_path) {
                            let ctype = offline::mime_from_path(&file_path);
                            responder.respond(
                                tauri::http::Response::builder()
                                    .status(200)
                                    .header("Content-Type", ctype)
                                    .header("Cache-Control", "public, max-age=86400")
                                    .body(bytes)
                                    .unwrap(),
                            );
                            return;
                        }
                    }
                    responder.respond(
                        tauri::http::Response::builder()
                            .status(404)
                            .body(Vec::new())
                            .unwrap(),
                    );
                    return;
                }

                let Some(target) = params.get("url") else {
                    responder.respond(
                        tauri::http::Response::builder()
                            .status(400)
                            .body(Vec::new())
                            .unwrap(),
                    );
                    return;
                };

                let Ok(safe_url) = is_safe_proxy_url(target) else {
                    responder.respond(
                        tauri::http::Response::builder()
                            .status(403)
                            .body(Vec::new())
                            .unwrap(),
                    );
                    return;
                };

                let mut req = client.get(safe_url);
                if let Some(referer) = params.get("ref") {
                    if !referer.is_empty() && is_safe_proxy_url(referer).is_ok() {
                        req = req.header("Referer", referer);
                    }
                }

                match req.send().await {
                    Ok(resp) if resp.status().is_success() => {
                        if let Some(len) = resp.content_length() {
                            if len as usize > MAX_PROXY_IMAGE_BYTES {
                                responder.respond(
                                    tauri::http::Response::builder()
                                        .status(413)
                                        .body(Vec::new())
                                        .unwrap(),
                                );
                                return;
                            }
                        }
                        let raw_ctype = resp
                            .headers()
                            .get(reqwest::header::CONTENT_TYPE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_lowercase();
                        let bytes = resp.bytes().await.map(|b| b.to_vec()).unwrap_or_default();
                        if bytes.len() > MAX_PROXY_IMAGE_BYTES {
                            responder.respond(
                                tauri::http::Response::builder()
                                    .status(413)
                                    .body(Vec::new())
                                    .unwrap(),
                            );
                            return;
                        }
                        let is_image_header = raw_ctype.starts_with("image/");
                        if !is_image_header && !has_image_magic(&bytes) {
                            responder.respond(
                                tauri::http::Response::builder()
                                    .status(415)
                                    .body(Vec::new())
                                    .unwrap(),
                            );
                            return;
                        }
                        let ctype = if is_image_header {
                            raw_ctype
                        } else {
                            "image/jpeg".to_string()
                        };
                        responder.respond(
                            tauri::http::Response::builder()
                                .status(200)
                                .header("Content-Type", ctype)
                                .header("Cache-Control", "public, max-age=86400")
                                .body(bytes)
                                .unwrap(),
                        );
                    }
                    _ => {
                        responder.respond(
                            tauri::http::Response::builder()
                                .status(502)
                                .body(Vec::new())
                                .unwrap(),
                        );
                    }
                }
            });
        })
        .invoke_handler(tauri::generate_handler![
            get_app_state,
            list_sources,
            search_catalog,
            get_series_detail,
            find_matching_sources,
            get_chapter_content,
            get_motion_timeline,
            list_motion_ready_chapters,
            analyze_chapter_motion,
            download_chapter,
            delete_downloaded_chapter,
            delete_downloaded_series,
            detect_source_url,
            test_source_script,
            open_direct_url,
            save_custom_source,
            delete_custom_source,
            update_settings,
            toggle_library,
            record_history,
            save_novel_progress,
            upsert_novel_bookmark,
            delete_novel_bookmark,
            analyze_novel_narration_llm,
            open_external_url,
            get_app_version,
            check_for_updates,
            install_update
        ])
        .run(tauri::generate_context!())
        .expect("Error iniciando Yomiori");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_ssrf_proxy_url_guard() {
        assert!(is_safe_proxy_url("https://uploads.mangadex.org/covers/abc/1.jpg").is_ok());
        assert!(is_safe_proxy_url("http://localhost:8080/secret").is_err());
        assert!(is_safe_proxy_url("http://127.0.0.1/admin").is_err());
        assert!(is_safe_proxy_url("http://192.168.1.1/router").is_err());
        assert!(is_safe_proxy_url("http://10.0.0.5/internal").is_err());
        assert!(is_safe_proxy_url("http://169.254.169.254/latest/meta-data").is_err());
        assert!(is_safe_proxy_url("http://[::1]/local").is_err());
        assert!(is_safe_proxy_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn test_image_magic_detection() {
        assert!(has_image_magic(&[0xFF, 0xD8, 0xFF, 0xE0]));
        assert!(has_image_magic(&[0x89, 0x50, 0x4E, 0x47, 0x0D]));
        assert!(has_image_magic(b"GIF89a"));
        assert!(has_image_magic(b"RIFF\x00\x00\x00\x00WEBP"));
        assert!(!has_image_magic(b"<html><body>not an image</body></html>"));
    }
}
