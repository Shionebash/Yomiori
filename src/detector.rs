use crate::models::{
    ChapterRule, ContentKind, CustomSourceScript, DetectionReport, DetectionStats, JsonApiConfig,
    SeriesRule, SuggestedSelectors,
};
use regex::Regex;
use reqwest::Client;
use scraper::{Html, Selector};
use std::collections::HashMap;
use url::Url;

fn slugify(input: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
    }
    out.trim_matches('-').chars().take(36).collect()
}

fn resolve_url(base: &Url, raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with("javascript:") || trimmed.starts_with("data:image/svg") {
        return None;
    }
    base.join(trimmed).ok().map(|u| u.to_string())
}

fn is_likely_content_image(src: &str) -> bool {
    let lower = src.to_lowercase();
    if lower.starts_with("data:") {
        return false;
    }
    for bad in [
        "logo", "favicon", "avatar", "icon", "banner", "spinner", "loading", "pixel", "ads.",
        "/ads/", "gravatar", "emoji", "badge", ".svg",
    ] {
        if lower.contains(bad) {
            return false;
        }
    }
    true
}

fn detect_adult_site_hint(host: &str, title: &str) -> bool {
    let combined = format!("{} {}", host.to_lowercase(), title.to_lowercase());
    [
        "+18",
        "18+",
        "nsfw",
        "hentai",
        "erotica",
        "erotico",
        "erótico",
        "porno",
        "xxx",
        "r18",
        "r-18",
        "adulto",
        "adult",
    ]
    .iter()
    .any(|kw| combined.contains(kw))
}

fn detect_antibot(status: u16, body: &str) -> Option<String> {
    let lower = body.to_lowercase();
    if lower.contains("cf-browser-verification")
        || lower.contains("challenge-platform")
        || lower.contains("just a moment...")
        || (status == 403 && lower.contains("cloudflare"))
    {
        return Some("Cloudflare Anti-Bot / Turnstile".into());
    }
    if lower.contains("ddos-guard") {
        return Some("DDoS-Guard".into());
    }
    if lower.contains("hcaptcha.com") || lower.contains("g-recaptcha") {
        return Some("CAPTCHA / Anti-Bot".into());
    }
    None
}

pub fn analyze_document(
    input_url: &str,
    final_url: &str,
    status_code: u16,
    content_type: &str,
    body: &str,
) -> DetectionReport {
    let parsed_url = Url::parse(final_url)
        .or_else(|_| Url::parse(input_url))
        .unwrap_or_else(|_| Url::parse("https://example.org").unwrap());
    let host = parsed_url.host_str().unwrap_or("custom-site").to_string();
    let base_url = format!("{}://{}", parsed_url.scheme(), host);
    let root_host = host.trim_start_matches("www.").to_lowercase();

    // Built-in native sources: guide the user instead of generating a broken HTML scraper
    if root_host == "gutendex.com" || root_host == "gutenberg.org" {
        let mut script = build_fallback_script("Project Gutenberg", "https://gutendex.com", ContentKind::Novel);
        script.id = "gutendex".into();
        script.languages = vec!["es".into(), "en".into()];
        script.json_api = Some(JsonApiConfig {
            search_url: Some("https://gutendex.com/books?search={query}".into()),
            search_items_path: Some("results".into()),
            item_id_path: Some("id".into()),
            item_title_path: Some("title".into()),
            item_cover_path: Some("formats.image/jpeg".into()),
            item_desc_path: None,
            item_kind_path: None,
            item_adult_path: None,
            series_url_template: Some("https://gutendex.com/books/{id}".into()),
            series_title_path: Some("title".into()),
            series_desc_path: None,
            series_cover_path: Some("formats.image/jpeg".into()),
            series_kind_path: None,
            series_adult_path: None,
            chapters_path: None,
            chapter_id_path: None,
            chapter_title_path: None,
            chapter_number_path: None,
            reverse_chapters: false,
            chapter_url_template: None,
            pages_path: None,
            page_url_field: None,
            text_path: None,
        });
        script.notes = "Fuente integrada nativamente en Yomiori (Project Gutenberg / Gutendex).".into();
        return DetectionReport {
            url: input_url.to_string(),
            final_url: final_url.to_string(),
            status_code,
            support_level: "compatible".into(),
            support_reason: "Project Gutenberg (Gutendex) ya está integrada de forma nativa en Yomiori con soporte completo de novelas y limpieza de texto. No necesitas importarla como script: actívala directamente en «3. Fuentes Configuradas».".into(),
            detected_kind: "builtin".into(),
            page_title: "Project Gutenberg (Gutendex)".into(),
            site_name: "Project Gutenberg".into(),
            anti_bot_detected: false,
            anti_bot_vendor: None,
            stats: DetectionStats::default(),
            suggested_selectors: SuggestedSelectors::default(),
            preview_items: vec![
                "Fuente nativa ID: gutendex".into(),
                "Endpoint oficial: https://gutendex.com/books".into(),
                "Usa el botón «Activar Fuente Integrada» para habilitarla sin duplicar scripts.".into(),
            ],
            generated_script: script,
        };
    }

    if root_host == "mangadex.org" || root_host == "api.mangadex.org" {
        let mut script = build_fallback_script("MangaDex", "https://mangadex.org", ContentKind::Mixed);
        script.id = "mangadex".into();
        script.languages = vec!["es".into(), "es-la".into(), "en".into()];
        script.notes = "Fuente integrada nativamente en Yomiori (MangaDex).".into();
        return DetectionReport {
            url: input_url.to_string(),
            final_url: final_url.to_string(),
            status_code,
            support_level: "compatible".into(),
            support_reason: "MangaDex ya está integrada de forma nativa en Yomiori mediante su API oficial. No necesitas importarla como script: actívala directamente en «3. Fuentes Configuradas».".into(),
            detected_kind: "builtin".into(),
            page_title: "MangaDex (API Oficial)".into(),
            site_name: "MangaDex".into(),
            anti_bot_detected: false,
            anti_bot_vendor: None,
            stats: DetectionStats::default(),
            suggested_selectors: SuggestedSelectors::default(),
            preview_items: vec![
                "Fuente nativa ID: mangadex".into(),
                "Usa el botón «Activar Fuente Integrada» para habilitarla sin duplicar scripts.".into(),
            ],
            generated_script: script,
        };
    }

    if let Some(vendor) = detect_antibot(status_code, body) {
        let script = build_fallback_script(&host, &base_url, ContentKind::Manga);
        return DetectionReport {
            url: input_url.to_string(),
            final_url: final_url.to_string(),
            status_code,
            support_level: "blocked".into(),
            support_reason: format!(
                "La página usa protección anti-bot ({vendor}). Yomiori no evade protecciones anti-bot ni CAPTCHAs."
            ),
            detected_kind: "unknown".into(),
            page_title: host.clone(),
            site_name: host,
            anti_bot_detected: true,
            anti_bot_vendor: Some(vendor),
            stats: DetectionStats::default(),
            suggested_selectors: SuggestedSelectors::default(),
            preview_items: Vec::new(),
            generated_script: script,
        };
    }

    // 0. Check JSON API endpoint
    let trimmed = body.trim_start();
    if content_type.contains("json") || trimmed.starts_with('{') || trimmed.starts_with('[') {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
            let mut preview = Vec::new();
            let count = if let Some(arr) = val.as_array() {
                for item in arr.iter().take(5) {
                    preview.push(item.to_string().chars().take(120).collect());
                }
                arr.len()
            } else if let Some(obj) = val.as_object() {
                for (k, v) in obj.iter().take(6) {
                    let kind_label = if v.is_array() {
                        format!("array[{}]", v.as_array().map(|a| a.len()).unwrap_or(0))
                    } else if v.is_object() {
                        "object".into()
                    } else {
                        v.to_string().chars().take(60).collect()
                    };
                    preview.push(format!("{k}: {kind_label}"));
                }
                obj.len()
            } else {
                0
            };

            let sample_obj = val
                .as_array()
                .and_then(|arr| arr.first())
                .and_then(|v| v.as_object())
                .or_else(|| {
                    val.as_object()
                        .and_then(|o| o.get("data"))
                        .and_then(|v| v.as_array())
                        .and_then(|arr| arr.first())
                        .and_then(|v| v.as_object())
                })
                .or_else(|| val.as_object());
            let detected_adult_path = sample_obj.and_then(|obj| {
                find_first_key(
                    obj,
                    &[
                        "_erotico",
                        "erotico",
                        "erotica",
                        "is_adult",
                        "isAdult",
                        "adult",
                        "adulto",
                        "nsfw",
                        "content_rating",
                        "contentRating",
                        "age_rating",
                        "rating",
                    ],
                )
            });

            let mut script = build_fallback_script(&host, &base_url, ContentKind::Manhwa);
            script.default_adult = detect_adult_site_hint(&host, "");
            if let Some(ref ap) = detected_adult_path {
                preview.push(format!("Campo +18 detectado: {ap}"));
            }
            script.json_api = Some(JsonApiConfig {
                search_url: Some(final_url.to_string()),
                search_items_path: Some(if val.is_array() { "".into() } else { "data".into() }),
                item_id_path: Some("id".into()),
                item_title_path: Some("title".into()),
                item_cover_path: Some("cover".into()),
                item_desc_path: Some("description".into()),
                item_kind_path: None,
                item_adult_path: detected_adult_path.clone(),
                series_url_template: Some(format!("{base_url}/api/series/{{id}}")),
                series_title_path: Some("title".into()),
                series_desc_path: Some("description".into()),
                series_cover_path: Some("cover".into()),
                series_kind_path: None,
                series_adult_path: detected_adult_path,
                chapters_path: Some("chapters".into()),
                chapter_id_path: Some("id".into()),
                chapter_title_path: Some("title".into()),
                chapter_number_path: Some("number".into()),
                reverse_chapters: false,
                chapter_url_template: Some(format!("{base_url}/api/chapter/{{id}}")),
                pages_path: Some("pages".into()),
                page_url_field: None,
                text_path: None,
            });
            script.notes = format!("Endpoint JSON API detectado desde {final_url}");

            return DetectionReport {
                url: input_url.to_string(),
                final_url: final_url.to_string(),
                status_code,
                support_level: "compatible".into(),
                support_reason: format!(
                    "API JSON directa detectada ({count} elementos/claves). Compatible sin anuncios ni popups usando el bloque `json_api`."
                ),
                detected_kind: "json_api".into(),
                page_title: format!("JSON API — {host}"),
                site_name: host,
                anti_bot_detected: false,
                anti_bot_vendor: None,
                stats: DetectionStats {
                    feed_entries: count,
                    ..Default::default()
                },
                suggested_selectors: SuggestedSelectors::default(),
                preview_items: preview,
                generated_script: script,
            };
        }
    }

    // 1. Check RSS / Atom / OPDS XML Feed
    if content_type.contains("xml")
        || content_type.contains("rss")
        || content_type.contains("atom")
        || trimmed.starts_with("<?xml")
        || trimmed.starts_with("<rss")
        || trimmed.starts_with("<feed")
    {
        if let Ok(xml) = roxmltree::Document::parse(body) {
            let mut entries = Vec::new();
            let mut feed_title = host.clone();
            for node in xml.descendants() {
                if node.has_tag_name("title") && feed_title == host {
                    if let Some(t) = node.text() {
                        if !t.trim().is_empty() {
                            feed_title = t.trim().to_string();
                        }
                    }
                }
                if node.has_tag_name("item") || node.has_tag_name("entry") {
                    if let Some(t) = node
                        .children()
                        .find(|c| c.has_tag_name("title"))
                        .and_then(|c| c.text())
                    {
                        entries.push(t.trim().to_string());
                    }
                }
            }
            let count = entries.len();
            let mut script = build_fallback_script(&feed_title, &base_url, ContentKind::Novel);
            script.default_adult = detect_adult_site_hint(&host, &feed_title);
            script.feed_url = Some(final_url.to_string());
            script.chapter.mode = "novel".into();
            script.chapter.text_selector = Some("article, main, .entry-content, .chapter-content".into());
            script.notes = "Detectado automáticamente como feed RSS/Atom/OPDS.".into();

            return DetectionReport {
                url: input_url.to_string(),
                final_url: final_url.to_string(),
                status_code,
                support_level: if count > 0 { "compatible" } else { "partial" }.into(),
                support_reason: format!(
                    "Feed RSS/Atom/OPDS limpio detectado ({count} entradas). Compatible sin popups."
                ),
                detected_kind: "feed".into(),
                page_title: feed_title.clone(),
                site_name: feed_title,
                anti_bot_detected: false,
                anti_bot_vendor: None,
                stats: DetectionStats {
                    feed_entries: count,
                    ..Default::default()
                },
                suggested_selectors: SuggestedSelectors::default(),
                preview_items: entries.into_iter().take(6).collect(),
                generated_script: script,
            };
        }
    }

    // 2. Analyze HTML document with scraper
    let doc = Html::parse_document(body);
    let title_sel = Selector::parse("title").unwrap();
    let h1_sel = Selector::parse("h1").unwrap();
    let og_site_sel = Selector::parse(r#"meta[property="og:site_name"]"#).unwrap();

    let page_title = doc
        .select(&h1_sel)
        .next()
        .map(|e| e.text().collect::<Vec<_>>().join(" ").trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            doc.select(&title_sel)
                .next()
                .map(|e| e.text().collect::<Vec<_>>().join(" ").trim().to_string())
        })
        .unwrap_or_else(|| host.clone());

    let site_name = doc
        .select(&og_site_sel)
        .next()
        .and_then(|e| e.value().attr("content"))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| host.clone());

    // Candidate image selectors for manga/manhwa chapters
    let img_candidates = [
        ".reading-content img",
        "#readerarea img",
        ".reader-area img",
        ".chapter-content img",
        ".page-break img",
        ".container-chapter-reader img",
        "main img",
        "article img",
        "img",
    ];

    let mut best_img_sel: Option<String> = None;
    let mut best_img_attr = "data-src,data-lazy-src,src".to_string();
    let mut best_imgs: Vec<String> = Vec::new();

    for cand in img_candidates {
        let Ok(sel) = Selector::parse(cand) else {
            continue;
        };
        let mut found = Vec::new();
        for img in doc.select(&sel) {
            let val = img.value();
            let raw_src = val
                .attr("data-src")
                .or_else(|| val.attr("data-lazy-src"))
                .or_else(|| val.attr("data-original"))
                .or_else(|| val.attr("src"));
            if let Some(src) = raw_src {
                if let Some(full) = resolve_url(&parsed_url, src) {
                    if is_likely_content_image(&full) && !found.contains(&full) {
                        found.push(full);
                    }
                }
            }
        }
        // Prefer more specific selectors unless generic `img` has dramatically more
        if found.len() >= 3 && (best_img_sel.is_none() || (cand != "img" && found.len() > best_imgs.len())) {
            best_img_sel = Some(cand.to_string());
            best_imgs = found;
            if cand != "img" && best_imgs.len() >= 5 {
                break;
            }
        } else if best_img_sel.is_none() && found.len() > best_imgs.len() {
            best_img_sel = Some(cand.to_string());
            best_imgs = found;
        }
    }
    if best_imgs.is_empty() {
        best_img_attr = "src".to_string();
    }

    // Candidate novel text containers
    let text_candidates = [
        ".chapter-content",
        "#chapter-content",
        ".reading-content",
        ".entry-content",
        ".novel-content",
        ".chapter-body",
        "article",
        "main",
    ];
    let p_sel = Selector::parse("p").unwrap();
    let mut best_text_sel: Option<String> = None;
    let mut best_paragraphs: Vec<String> = Vec::new();
    let mut best_word_count: usize = 0;

    for cand in text_candidates {
        let Ok(sel) = Selector::parse(cand) else {
            continue;
        };
        if let Some(container) = doc.select(&sel).next() {
            let paras: Vec<String> = container
                .select(&p_sel)
                .map(|p| p.text().collect::<Vec<_>>().join(" ").trim().to_string())
                .filter(|t| t.len() > 25)
                .collect();
            let words: usize = paras.iter().map(|p| p.split_whitespace().count()).sum();
            if words > best_word_count {
                best_word_count = words;
                best_paragraphs = paras;
                best_text_sel = Some(cand.to_string());
            }
        }
    }

    // Candidate chapter list selectors
    let chapter_re = Regex::new(r"(?i)(cap[ií]tulo|chapter|ch\.?\s*\d|ep\.?\s*\d|episodio|tomo|vol\.?\s*\d)").unwrap();
    let chapter_candidates = [
        ".wp-manga-chapter a",
        "#chapterlist a",
        ".chapter-list a",
        ".chapters-list a",
        ".list-chapter a",
        "ul li a",
        "a[href]",
    ];
    let mut best_ch_sel: Option<String> = None;
    let mut best_chapters: Vec<String> = Vec::new();

    for cand in chapter_candidates {
        let Ok(sel) = Selector::parse(cand) else {
            continue;
        };
        let mut matched = Vec::new();
        for a in doc.select(&sel) {
            let text = a.text().collect::<Vec<_>>().join(" ").trim().to_string();
            let href = a.value().attr("href").unwrap_or("");
            if !text.is_empty() && (chapter_re.is_match(&text) || chapter_re.is_match(href)) {
                matched.push(text);
            }
        }
        if matched.len() >= 3 && (best_ch_sel.is_none() || (cand != "a[href]" && matched.len() > best_chapters.len())) {
            best_ch_sel = Some(cand.to_string());
            best_chapters = matched;
            if cand != "a[href]" && best_chapters.len() >= 5 {
                break;
            }
        }
    }

    // Next / Prev link detection
    let next_sel = detect_nav_selector(&doc, &["a[rel='next']", "a.next_page", "a.btn-next", "a.next"]);
    let prev_sel = detect_nav_selector(&doc, &["a[rel='prev']", "a.prev_page", "a.btn-prev", "a.prev"]);

    // Classify detected kind & support level
    let (detected_kind, content_kind, mode, support_level, support_reason, preview_items) =
        if best_imgs.len() >= 4 && best_imgs.len() * 40 > best_word_count {
            let kind_str = if best_imgs.len() >= 10 { "manhwa" } else { "manga" };
            let ck = if kind_str == "manhwa" {
                ContentKind::Manhwa
            } else {
                ContentKind::Manga
            };
            (
                kind_str.to_string(),
                ck,
                "images".to_string(),
                "compatible".to_string(),
                format!(
                    "Compatible: se detectaron {} imágenes de capítulo con el selector `{}`.",
                    best_imgs.len(),
                    best_img_sel.as_deref().unwrap_or("img")
                ),
                best_imgs.iter().take(5).cloned().collect(),
            )
        } else if best_word_count >= 150 && best_paragraphs.len() >= 3 {
            (
                "novel".to_string(),
                ContentKind::Novel,
                "novel".to_string(),
                "compatible".to_string(),
                format!(
                    "Compatible: se detectó contenido de novela ({} párrafos, ~{} palabras) en `{}`.",
                    best_paragraphs.len(),
                    best_word_count,
                    best_text_sel.as_deref().unwrap_or("article")
                ),
                best_paragraphs
                    .iter()
                    .take(3)
                    .map(|p| {
                        let s: String = p.chars().take(120).collect();
                        if p.len() > 120 { format!("{s}…") } else { s }
                    })
                    .collect(),
            )
        } else if best_chapters.len() >= 3 {
            (
                "manga".to_string(),
                ContentKind::Mixed,
                "images".to_string(),
                "compatible".to_string(),
                format!(
                    "Página índice/serie compatible: se detectaron {} enlaces de capítulos con `{}`. Prueba un enlace de capítulo para afinar el lector.",
                    best_chapters.len(),
                    best_ch_sel.as_deref().unwrap_or("a")
                ),
                best_chapters.iter().take(6).cloned().collect(),
            )
        } else if (200..300).contains(&status_code) {
            let lower_body = body.to_lowercase();
            let is_spa = body.len() < 12000
                && (lower_body.contains("id=\"root\"")
                    || lower_body.contains("id=\"app\"")
                    || lower_body.contains("id=\"__next\"")
                    || lower_body.contains("type=\"module\""));
            if is_spa {
                (
                    "spa_js".to_string(),
                    ContentKind::Manhwa,
                    "images".to_string(),
                    "partial".to_string(),
                    "Página SPA (React/Vite/Vue): el HTML inicial no trae los capítulos porque se cargan vía API JSON por JavaScript. Pega la URL del endpoint JSON de la página en este detector o configura el bloque `json_api` en el editor de scripts.".to_string(),
                    vec!["Consejo: en DevTools (F12 → Red → Fetch/XHR) copia el endpoint JSON del sitio y pégalo aquí.".into()],
                )
            } else {
                (
                    "unknown".to_string(),
                    ContentKind::Mixed,
                    "images".to_string(),
                    "partial".to_string(),
                    "La página carga sin bloqueos, pero el contenido puede cargarse por JavaScript o requerir selectores CSS manuales en el script.".to_string(),
                    Vec::new(),
                )
            }
        } else {
            (
                "unknown".to_string(),
                ContentKind::Mixed,
                "images".to_string(),
                "unsupported".to_string(),
                format!("HTTP {status_code}: la página no devolvió contenido HTML legible."),
                Vec::new(),
            )
        };

    let mut script = build_fallback_script(&site_name, &base_url, content_kind);
    script.default_adult = detect_adult_site_hint(&host, &page_title);
    script.series = best_ch_sel.clone().map(|ch_sel| SeriesRule {
        title_selector: Some("h1".into()),
        description_selector: Some("meta[name='description'], .summary__content, .description".into()),
        cover_selector: Some("meta[property='og:image'], .summary_image img".into()),
        chapter_item_selector: ch_sel,
        chapter_title_selector: None,
        chapter_link_selector: None,
        reverse_chapters: false,
    });
    script.chapter = ChapterRule {
        mode,
        image_selector: best_img_sel.clone(),
        image_attr: Some(best_img_attr.clone()),
        text_selector: best_text_sel.clone(),
        remove_selectors: vec![
            "script".into(),
            "style".into(),
            "iframe".into(),
            "ins".into(),
            ".ads".into(),
        ],
        next_link_selector: next_sel.clone(),
        prev_link_selector: prev_sel.clone(),
    };
    script.notes = format!("Generado automáticamente desde {final_url}");

    DetectionReport {
        url: input_url.to_string(),
        final_url: final_url.to_string(),
        status_code,
        support_level,
        support_reason,
        detected_kind,
        page_title,
        site_name,
        anti_bot_detected: false,
        anti_bot_vendor: None,
        stats: DetectionStats {
            image_count: best_imgs.len(),
            chapter_link_count: best_chapters.len(),
            paragraph_count: best_paragraphs.len(),
            word_count: best_word_count,
            feed_entries: 0,
        },
        suggested_selectors: SuggestedSelectors {
            title: Some("h1".into()),
            chapter_list: best_ch_sel,
            images: best_img_sel,
            image_attr: Some(best_img_attr),
            novel_text: best_text_sel,
            next_link: next_sel,
            prev_link: prev_sel,
        },
        preview_items,
        generated_script: script,
    }
}

fn detect_nav_selector(doc: &Html, candidates: &[&str]) -> Option<String> {
    for c in candidates {
        if let Ok(sel) = Selector::parse(c) {
            if doc.select(&sel).next().is_some() {
                return Some((*c).to_string());
            }
        }
    }
    None
}

fn build_fallback_script(name: &str, base_url: &str, kind: ContentKind) -> CustomSourceScript {
    let id = slugify(name);
    CustomSourceScript {
        id: if id.is_empty() { "custom-source".into() } else { id },
        name: name.to_string(),
        enabled: true,
        base_url: base_url.to_string(),
        content_kind: kind,
        default_adult: false,
        languages: vec!["es".into(), "en".into()],
        headers: HashMap::new(),
        feed_url: None,
        json_api: None,
        search: None,
        series: None,
        chapter: ChapterRule::default(),
        notes: String::new(),
    }
}

fn extract_trailing_slug(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if let Ok(u) = Url::parse(trimmed) {
        return u
            .path_segments()
            .and_then(|mut segs| segs.rfind(|s| !s.is_empty()))
            .map(|s| s.to_string());
    }
    trimmed
        .rsplit('/')
        .find(|s| !s.is_empty())
        .map(|s| s.to_string())
}

fn find_first_key(obj: &serde_json::Map<String, serde_json::Value>, candidates: &[&str]) -> Option<String> {
    for c in candidates {
        if let Some(v) = obj.get(*c) {
            let non_empty = match v {
                serde_json::Value::String(s) => !s.trim().is_empty(),
                serde_json::Value::Number(_) => true,
                _ => false,
            };
            if non_empty {
                return Some((*c).to_string());
            }
        }
    }
    None
}

fn find_image_array_path(
    val: &serde_json::Value,
    prefix: &str,
    depth: usize,
) -> Option<(String, Option<String>, Vec<String>)> {
    if depth > 4 {
        return None;
    }
    match val {
        serde_json::Value::Array(arr) if arr.len() >= 2 => {
            let imgs: Vec<String> = arr
                .iter()
                .filter_map(|v| v.as_str())
                .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
                .map(|s| s.to_string())
                .collect();
            if imgs.len() >= 2 {
                return Some((prefix.to_string(), None, imgs));
            }
            // Also support arrays of objects like [{"url": "https://..."}]
            for key in ["url", "src", "image", "img", "page", "file"] {
                let obj_imgs: Vec<String> = arr
                    .iter()
                    .filter_map(|v| v.as_object()?.get(key)?.as_str())
                    .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
                    .map(|s| s.to_string())
                    .collect();
                if obj_imgs.len() >= 2 {
                    return Some((prefix.to_string(), Some(key.to_string()), obj_imgs));
                }
            }
            None
        }
        serde_json::Value::Object(map) => {
            for (k, v) in map {
                let next = if prefix.is_empty() {
                    k.clone()
                } else {
                    format!("{prefix}.{k}")
                };
                if let Some(found) = find_image_array_path(v, &next, depth + 1) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

fn find_chapters_array(
    val: &serde_json::Value,
) -> Option<(String, &Vec<serde_json::Value>)> {
    let obj = val.as_object()?;
    for key in ["chapters", "capitulos", "episodes", "data"] {
        if let Some(serde_json::Value::Array(arr)) = obj.get(key) {
            if !arr.is_empty() && arr[0].is_object() {
                return Some((key.to_string(), arr));
            }
        }
    }
    if let Some(serde_json::Value::Object(data_obj)) = obj.get("data") {
        for key in ["chapters", "capitulos", "episodes"] {
            if let Some(serde_json::Value::Array(arr)) = data_obj.get(key) {
                if !arr.is_empty() && arr[0].is_object() {
                    return Some((format!("data.{key}"), arr));
                }
            }
        }
    }
    None
}

async fn try_auto_discover_spa_api(
    client: &Client,
    input_url: &str,
    final_url: &str,
    html_body: &str,
    status_code: u16,
) -> Option<DetectionReport> {
    let parsed_url = Url::parse(final_url).ok()?;
    let host = parsed_url.host_str()?.to_string();
    let base_url = format!("{}://{}", parsed_url.scheme(), host);
    let initial_slug = extract_trailing_slug(final_url);

    // 1. Collect module/app JS bundle URLs from HTML (drop Html before any .await so future stays Send)
    let bundle_urls = {
        let doc = Html::parse_document(html_body);
        let script_sel = Selector::parse("script[src]").ok()?;
        let mut urls = Vec::new();
        for el in doc.select(&script_sel) {
            if let Some(src) = el.value().attr("src") {
                if let Some(full) = resolve_url(&parsed_url, src) {
                    if full.starts_with(&base_url) && full.ends_with(".js") {
                        urls.push(full);
                    }
                }
            }
        }
        urls
    };
    if bundle_urls.is_empty() {
        return None;
    }

    // 2. Inspect up to 5 JS bundles to locate API base variable + template routes
    let base_re = Regex::new(r#"([a-zA-Z0-9_$]{1,10})\s*=\s*["'](https?://[^"']+)["']"#).ok()?;
    let root_domain = host.trim_start_matches("www.").to_string();

    let mut js_text = String::new();
    let mut api_var: Option<String> = None;
    let mut api_base: Option<String> = None;

    for bundle_url in bundle_urls.iter().take(5) {
        let Ok(resp) = client.get(bundle_url).send().await else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(text) = resp.text().await else {
            continue;
        };
        for cap in base_re.captures_iter(&text) {
            let var_name = cap[1].to_string();
            let url_val = cap[2].trim_end_matches('/').to_string();
            if (url_val.contains("api.") || url_val.contains("/api")) && url_val.contains(&root_domain) {
                api_var = Some(var_name);
                api_base = Some(url_val);
                js_text = text;
                break;
            }
        }
        if api_base.is_some() {
            break;
        }
    }

    let api_base = api_base?;
    let mut search_routes: Vec<String> = Vec::new();
    let mut series_routes: Vec<String> = Vec::new();
    let mut chapter_routes: Vec<String> = Vec::new();

    if let Some(var) = api_var {
        let route_pat = format!(r"\$\{{{}\}}(/[a-zA-Z0-9_\-/?=&]+)", regex::escape(&var));
        if let Ok(route_re) = Regex::new(&route_pat) {
            for cap in route_re.captures_iter(&js_text) {
                let r = cap[1].to_string();
                let lower = r.to_lowercase();
                if lower.contains("user")
                    || lower.contains("login")
                    || lower.contains("register")
                    || lower.contains("comment")
                    || lower.contains("follow")
                    || lower.contains("create")
                    || lower.contains("update")
                    || lower.contains("delete")
                    || lower.contains("rank")
                {
                    continue;
                }
                if (lower.contains("buscar=") || lower.contains("search") || lower.contains("library"))
                    && !search_routes.contains(&r)
                {
                    search_routes.push(r);
                } else if (lower.contains("chapter") || lower.contains("cap") || lower.contains("leer"))
                    && lower.ends_with('/')
                    && !chapter_routes.contains(&r)
                {
                    chapter_routes.push(r);
                } else if (lower.contains("see/")
                    || lower.contains("manhwa/")
                    || lower.contains("manga/")
                    || lower.contains("series/"))
                    && lower.ends_with('/')
                    && !series_routes.contains(&r)
                {
                    series_routes.push(r);
                }
            }
        }
    }

    // Add sensible generic fallback chapter/series routes
    for fallback in ["/chapters/see/", "/chapter/see/", "/chapter/", "/chapters/"] {
        if !chapter_routes.iter().any(|r| r == fallback) {
            chapter_routes.push(fallback.to_string());
        }
    }

    // 3. Probe search endpoint first so we have a fallback sample series slug even for homepage/chapter URLs
    let mut search_url = None;
    let mut search_items_path = None;
    let mut item_id_path = Some("id".into());
    let mut item_title_path = Some("title".into());
    let mut item_cover_path = None;
    let mut item_kind_path = None;
    let mut item_adult_path = None;
    let mut detected_kinds_list: Vec<String> = Vec::new();
    let mut sample_series_slug: Option<String> = None;

    for qroute in &search_routes {
        let test_q_url = format!("{api_base}{qroute}a");
        if let Ok(resp) = client.get(&test_q_url).header("Accept", "application/json").send().await {
            if resp.status().is_success() {
                if let Ok(q_json) = resp.json::<serde_json::Value>().await {
                    let (arr_path, items_arr) = if let Some(arr) = q_json.as_array() {
                        (Some("".to_string()), Some(arr))
                    } else if let Some(obj) = q_json.as_object() {
                        ["data", "results", "items", "manhwas"]
                            .iter()
                            .find_map(|k| {
                                obj.get(*k)
                                    .and_then(|v| v.as_array())
                                    .map(|a| (Some((*k).to_string()), Some(a)))
                            })
                            .unwrap_or((None, None))
                    } else {
                        (None, None)
                    };

                    if let (Some(ap), Some(arr)) = (arr_path, items_arr) {
                        if let Some(sample) = arr.first().and_then(|v| v.as_object()) {
                            search_url = Some(format!("{api_base}{qroute}{{query}}"));
                            search_items_path = Some(ap);
                            item_id_path = find_first_key(sample, &["real_id", "_id", "slug", "id"]);
                            item_title_path = find_first_key(
                                sample,
                                &["the_real_name", "name_esp", "title", "name", "_name"],
                            );
                            item_cover_path = find_first_key(
                                sample,
                                &["_imagen", "cover", "cover_url", "image", "imagen"],
                            );
                            item_kind_path = find_first_key(
                                sample,
                                &["_tipo", "tipo", "type", "kind", "format", "category"],
                            );
                            item_adult_path = find_first_key(
                                sample,
                                &[
                                    "_erotico",
                                    "erotico",
                                    "erotica",
                                    "is_adult",
                                    "isAdult",
                                    "adult",
                                    "adulto",
                                    "nsfw",
                                    "content_rating",
                                    "contentRating",
                                    "age_rating",
                                    "rating",
                                ],
                            );
                            if let Some(ref kind_key) = item_kind_path {
                                for entry in arr.iter().take(40) {
                                    if let Some(kval) = entry.get(kind_key).and_then(|v| v.as_str()) {
                                        let norm = kval.trim().to_lowercase();
                                        if !norm.is_empty() && !detected_kinds_list.contains(&norm) {
                                            detected_kinds_list.push(norm);
                                        }
                                    }
                                }
                            }
                            if let Some(ref id_key) = item_id_path {
                                sample_series_slug = sample
                                    .get(id_key)
                                    .and_then(|v| v.as_str().map(|s| s.to_string()));
                            }
                            break;
                        }
                    }
                }
            }
        }
    }

    // Build candidate series slugs:
    // 1) exact URL slug (works for /manhwa/<slug>)
    // 2) chapter slug without trailing -<cap> suffix (works for /leer/<slug>-146_01)
    // 3) sample series slug from search results (works for homepage URLs)
    let mut candidate_series_slugs: Vec<String> = Vec::new();
    if let Some(ref s) = initial_slug {
        candidate_series_slugs.push(s.clone());
        if let Some((prefix, _)) = s.rsplit_once('-') {
            if !prefix.is_empty() && !candidate_series_slugs.iter().any(|x| x == prefix) {
                candidate_series_slugs.push(prefix.to_string());
            }
        }
    }
    if let Some(ref s) = sample_series_slug {
        if !candidate_series_slugs.iter().any(|x| x == s) {
            candidate_series_slugs.push(s.clone());
        }
    }

    // 4. Probe series endpoint in background using candidate slugs
    let mut found_series: Option<(String, String, serde_json::Value)> = None;
    'outer: for cand_slug in &candidate_series_slugs {
        for sr in &series_routes {
            let test_url = format!("{api_base}{sr}{cand_slug}");
            if let Ok(resp) = client.get(&test_url).header("Accept", "application/json").send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        if find_chapters_array(&json).is_some() {
                            found_series = Some((sr.clone(), cand_slug.clone(), json));
                            break 'outer;
                        }
                    }
                }
            }
        }
    }

    let (series_route, resolved_series_slug, series_json) = found_series?;
    let series_obj = series_json.as_object()?;
    let series_title_path = find_first_key(
        series_obj,
        &["the_real_name", "name_esp", "title", "name", "_name", "titulo"],
    );
    let series_cover_path = find_first_key(
        series_obj,
        &["_imagen", "cover", "cover_url", "image", "imagen", "poster", "thumbnail"],
    );
    let series_desc_path = find_first_key(
        series_obj,
        &["_sinopsis", "sinopsis", "synopsis", "description", "descripcion", "summary"],
    );
    let series_adult_path = find_first_key(
        series_obj,
        &[
            "_erotico",
            "erotico",
            "erotica",
            "is_adult",
            "isAdult",
            "adult",
            "adulto",
            "nsfw",
            "content_rating",
            "contentRating",
            "age_rating",
            "rating",
        ],
    )
    .or_else(|| item_adult_path.clone());

    let (chapters_path, chapters_arr) = find_chapters_array(&series_json)?;
    let ch_count = chapters_arr.len();
    let first_ch_obj = chapters_arr.first()?.as_object()?;

    let first_version_link = first_ch_obj
        .get("versions")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.iter().find_map(|item| item.get("link")?.as_str()))
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let chapter_id_path = if first_version_link.is_some() {
        "versions.0.link".into()
    } else {
        find_first_key(first_ch_obj, &["link", "slug", "id", "_id", "url"])
            .unwrap_or_else(|| "id".into())
    };
    let chapter_number_path = find_first_key(first_ch_obj, &["chapter", "number", "numero", "num"]);
    let chapter_title_path = find_first_key(first_ch_obj, &["title", "name", "titulo"]);

    // Detect if chapters are ascending (1, 2, 3...) so we reverse to show newest first
    let reverse_chapters = if chapters_arr.len() >= 2 {
        let first_n = chapter_number_path
            .as_deref()
            .and_then(|k| chapters_arr.first()?.get(k)?.as_f64());
        let last_n = chapter_number_path
            .as_deref()
            .and_then(|k| chapters_arr.last()?.get(k)?.as_f64());
        matches!((first_n, last_n), (Some(a), Some(b)) if b > a)
    } else {
        false
    };

    // 4. Probe chapter endpoint in background using first chapter's slug
    let first_ch_raw_id = if let Some(vlink) = first_version_link {
        vlink.to_string()
    } else {
        first_ch_obj
            .get(&chapter_id_path)
            .and_then(|v| v.as_str().map(|s| s.to_string()).or_else(|| v.as_i64().map(|n| n.to_string())))
            .unwrap_or_default()
    };
    let first_ch_slug = extract_trailing_slug(&first_ch_raw_id).unwrap_or(first_ch_raw_id);

    let mut chapter_url_template = None;
    let mut pages_path = None;
    let mut page_url_field = None;
    let mut probed_page_count = 0usize;

    if !first_ch_slug.is_empty() {
        for cr in &chapter_routes {
            let test_ch_url = format!("{api_base}{cr}{first_ch_slug}");
            if let Ok(resp) = client.get(&test_ch_url).header("Accept", "application/json").send().await {
                if resp.status().is_success() {
                    if let Ok(ch_json) = resp.json::<serde_json::Value>().await {
                        if let Some((p_path, p_field, imgs)) = find_image_array_path(&ch_json, "", 0) {
                            chapter_url_template = Some(format!("{api_base}{cr}{{id}}"));
                            pages_path = Some(p_path);
                            page_url_field = p_field;
                            probed_page_count = imgs.len();
                            break;
                        }
                    }
                }
            }
        }
    }

    let page_title = series_title_path
        .as_deref()
        .and_then(|k| series_obj.get(k))
        .and_then(|v| v.as_str())
        .unwrap_or(&host)
        .to_string();

    let resolved_series_url = format!("{api_base}{series_route}{resolved_series_slug}");

    let mut preview_items = Vec::new();
    preview_items.push(format!("API base descubierta: {api_base}"));
    preview_items.push(format!("Serie detectada: {page_title} ({ch_count} capítulos)"));
    if let Some(ref tpl) = chapter_url_template {
        preview_items.push(format!(
            "Lector de capítulos verificado: {probed_page_count} imágenes ({tpl})"
        ));
    }
    if let Some(ref sq) = search_url {
        preview_items.push(format!("Buscador verificado: {sq}"));
    }
    if !detected_kinds_list.is_empty() {
        preview_items.push(format!(
            "Tipos de contenido detectados: {}",
            detected_kinds_list.join(", ")
        ));
    }
    if let Some(ref ap) = item_adult_path.as_ref().or(series_adult_path.as_ref()) {
        preview_items.push(format!("Campo +18 detectado: {ap}"));
    }

    let site_kind = if detected_kinds_list.len() > 1 {
        ContentKind::Mixed
    } else if detected_kinds_list.iter().any(|k| k.contains("novela") || k.contains("novel")) {
        ContentKind::Novel
    } else if detected_kinds_list.iter().any(|k| k == "manga") {
        ContentKind::Manga
    } else {
        ContentKind::Manhwa
    };

    let mut script = build_fallback_script(&host, &base_url, site_kind);
    script.default_adult = detect_adult_site_hint(&host, &page_title);
    script.languages = vec!["es".into()];
    script.json_api = Some(JsonApiConfig {
        search_url,
        search_items_path,
        item_id_path,
        item_title_path,
        item_cover_path,
        item_desc_path: None,
        item_kind_path: item_kind_path.clone(),
        item_adult_path,
        series_url_template: Some(format!("{api_base}{series_route}{{id}}")),
        series_title_path,
        series_desc_path,
        series_cover_path,
        series_kind_path: item_kind_path,
        series_adult_path,
        chapters_path: Some(chapters_path),
        chapter_id_path: Some(chapter_id_path),
        chapter_title_path,
        chapter_number_path,
        reverse_chapters,
        chapter_url_template,
        pages_path,
        page_url_field,
        text_path: None,
    });
    script.notes = format!(
        "Auto-generado y verificado en segundo plano desde {final_url} ({ch_count} caps, {probed_page_count} págs probadas)."
    );

    Some(DetectionReport {
        url: input_url.to_string(),
        final_url: resolved_series_url,
        status_code,
        support_level: "compatible".into(),
        support_reason: format!(
            "¡Auto-configurado en segundo plano! Se detectó la API JSON de {host}, se verificaron {ch_count} capítulos y {probed_page_count} imágenes del capítulo de prueba sin anuncios ni popups."
        ),
        detected_kind: "json_api".into(),
        page_title,
        site_name: host,
        anti_bot_detected: false,
        anti_bot_vendor: None,
        stats: DetectionStats {
            image_count: probed_page_count,
            chapter_link_count: ch_count,
            paragraph_count: 0,
            word_count: 0,
            feed_entries: 0,
        },
        suggested_selectors: SuggestedSelectors::default(),
        preview_items,
        generated_script: script,
    })
}

pub async fn detect_url(client: &Client, raw_url: &str) -> Result<DetectionReport, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("Ingresa una URL válida (ej. https://...).".into());
    }
    let normalized = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };

    let resp = client
        .get(&normalized)
        .header("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
        .header("Accept-Language", "es-ES,es;q=0.9,en;q=0.8")
        .send()
        .await
        .map_err(|e| format!("No se pudo conectar con {normalized}: {e}"))?;

    let status = resp.status().as_u16();
    let final_url = resp.url().to_string();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("text/html")
        .to_lowercase();

    let body = resp
        .text()
        .await
        .map_err(|e| format!("Error leyendo respuesta de {normalized}: {e}"))?;

    let report = analyze_document(&normalized, &final_url, status, &content_type, &body);

    // If the page is a JS SPA, automatically probe its JS bundle & JSON API in the background!
    if report.detected_kind == "spa_js" {
        if let Some(auto_report) =
            try_auto_discover_spa_api(client, &normalized, &final_url, &body, status).await
        {
            return Ok(auto_report);
        }
    }

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_detects_manga_reader_images() {
        let html = r#"
        <html><head><title>Cap 12 - TestManhwa</title></head>
        <body>
            <h1>Capítulo 12</h1>
            <div class="reading-content">
                <img data-src="https://cdn.example.org/p1.jpg" />
                <img data-src="https://cdn.example.org/p2.jpg" />
                <img data-src="https://cdn.example.org/p3.jpg" />
                <img data-src="https://cdn.example.org/p4.jpg" />
                <img data-src="https://cdn.example.org/p5.jpg" />
            </div>
        </body></html>"#;

        let report = analyze_document(
            "https://example.org/ch-12",
            "https://example.org/ch-12",
            200,
            "text/html",
            html,
        );
        assert_eq!(report.support_level, "compatible");
        assert_eq!(report.stats.image_count, 5);
        assert_eq!(report.suggested_selectors.images.as_deref(), Some(".reading-content img"));
        assert_eq!(report.generated_script.chapter.mode, "images");
    }

    #[test]
    fn test_detects_novel_prose() {
        let para = "El viento nocturno recorría los tejados de piedra mientras el protagonista examinaba el antiguo manuscrito encontrado en la biblioteca silenciosa de la ciudad capital. ".repeat(6);
        let html = format!(
            "<html><body><h1>Capítulo 1</h1><div class='chapter-content'><p>{para}</p><p>{para}</p><p>{para}</p></div></body></html>"
        );
        let report = analyze_document(
            "https://novels.example.org/cap-1",
            "https://novels.example.org/cap-1",
            200,
            "text/html",
            &html,
        );
        assert_eq!(report.support_level, "compatible");
        assert_eq!(report.detected_kind, "novel");
        assert_eq!(report.generated_script.chapter.mode, "novel");
    }

    #[test]
    fn test_detects_cloudflare_block() {
        let html = "<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>";
        let report = analyze_document(
            "https://blocked.example.org",
            "https://blocked.example.org",
            403,
            "text/html",
            html,
        );
        assert_eq!(report.support_level, "blocked");
        assert!(report.anti_bot_detected);
    }

    #[test]
    fn test_detects_json_api_and_spa() {
        let json_body = r#"{"data":[{"id":"1","title":"Manhwa Demo"}]}"#;
        let api_rep = analyze_document(
            "https://api.example.org/manhwas",
            "https://api.example.org/manhwas",
            200,
            "application/json",
            json_body,
        );
        assert_eq!(api_rep.support_level, "compatible");
        assert_eq!(api_rep.detected_kind, "json_api");
        assert!(api_rep.generated_script.json_api.is_some());

        let spa_html = r#"<!DOCTYPE html><html><head><script type="module" src="/assets/index.js"></script></head><body><div id="root"></div></body></html>"#;
        let spa_rep = analyze_document(
            "https://spa.example.org/manhwa/demo",
            "https://spa.example.org/manhwa/demo",
            200,
            "text/html",
            spa_html,
        );
        assert_eq!(spa_rep.support_level, "partial");
        assert_eq!(spa_rep.detected_kind, "spa_js");
    }

    #[test]
    fn test_detects_builtin_gutendex_source() {
        let rep = analyze_document(
            "https://gutendex.com/",
            "https://gutendex.com/",
            200,
            "text/html",
            "<!doctype html><html><head><title>Gutendex</title></head><body><h1>Gutendex</h1></body></html>",
        );
        assert_eq!(rep.support_level, "compatible");
        assert_eq!(rep.detected_kind, "builtin");
        assert_eq!(rep.generated_script.id, "gutendex");
    }

    #[tokio::test]
    #[ignore]
    async fn test_live_spa_autodetect() {
        let client = reqwest::Client::builder()
            .user_agent("TomoReader/0.1")
            .build()
            .unwrap();
        let rep = detect_url(
            &client,
            "https://manhwaweb.com/leer/comic-el-men-de-la-venzanza_1694253402800-146_01",
        )
        .await
        .unwrap();
        println!(
            "LIVE RESULT: support={} kind={} title={} caps={} imgs={} reason={}",
            rep.support_level,
            rep.detected_kind,
            rep.page_title,
            rep.stats.chapter_link_count,
            rep.stats.image_count,
            rep.support_reason
        );
        assert_eq!(rep.support_level, "compatible");
        assert!(rep.stats.chapter_link_count > 100);
        assert!(rep.stats.image_count > 5);
    }
}
