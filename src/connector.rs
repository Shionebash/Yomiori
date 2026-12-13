use crate::models::{
    ChapterContent, ChapterSummary, ContentKind, ContentRating, CustomSourceScript, ImagePage,
    JsonApiConfig, ScriptTestResult, SeriesDetail, SeriesSummary,
};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use reqwest::Client;
use scraper::{ElementRef, Html, Selector};
use serde_json::Value;
use std::collections::HashSet;
use url::Url;

fn extract_slug(raw: &str) -> Option<String> {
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

fn json_at_path<'a>(root: &'a Value, path: &str) -> Option<&'a Value> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Some(root);
    }
    let mut cur = root;
    for part in trimmed.split('.') {
        cur = if let Ok(idx) = part.parse::<usize>() {
            cur.get(idx)?
        } else {
            cur.get(part)?
        };
    }
    Some(cur)
}

fn json_str(root: &Value, path: Option<&str>) -> Option<String> {
    let p = path?.trim();
    if p.is_empty() {
        return None;
    }
    let v = json_at_path(root, p)?;
    match v {
        Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

async fn fetch_json(
    client: &Client,
    url: &str,
    script: &CustomSourceScript,
) -> Result<Value, String> {
    let mut req = client
        .get(url)
        .header("Referer", &script.base_url)
        .header("Accept", "application/json, text/plain, */*");
    for (k, v) in &script.headers {
        req = req.header(k, v);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Error conectando a API JSON {url}: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {} en API JSON {url}", resp.status()));
    }
    resp.json::<Value>()
        .await
        .map_err(|e| format!("Respuesta JSON inválida desde {url}: {e}"))
}

const AUTO_ADULT_KEYS: &[&str] = &[
    "_erotico",
    "erotico",
    "erotica",
    "is_adult",
    "isAdult",
    "adult",
    "adulto",
    "es_adulto",
    "nsfw",
    "is_nsfw",
    "isNsfw",
    "hentai",
    "plus18",
    "over18",
    "content_rating",
    "contentRating",
    "age_rating",
    "ageRating",
    "rating",
];

const AUTO_TAG_KEYS: &[&str] = &[
    "genres",
    "generos",
    "tags",
    "etiquetas",
    "categories",
    "categorias",
    "_generos",
    "_categoris",
];

fn detect_adult_from_text(raw: &str) -> bool {
    let lower = raw.to_lowercase();
    [
        "+18",
        "18+",
        "nsfw",
        "hentai",
        "erotica",
        "erotico",
        "erótico",
        "pornographic",
        "porno",
        "adulto",
        "adult",
        "smut",
        "mature",
        "explicit",
        "explícito",
        "r18",
        "r-18",
        "nc-17",
        "xxx",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

fn json_value_has_adult_tag(v: &Value) -> bool {
    match v {
        Value::String(s) => {
            let trimmed = s.trim();
            !trimmed.is_empty()
                && (detect_adult_from_text(trimmed)
                    || ContentRating::from_str_loose(trimmed).is_adult())
        }
        Value::Array(arr) => arr.iter().any(json_value_has_adult_tag),
        Value::Object(map) => {
            for key in ["name", "nombre", "title", "label", "slug", "value"] {
                if let Some(val) = map.get(key) {
                    if json_value_has_adult_tag(val) {
                        return true;
                    }
                }
            }
            // Handle single-entry id->label objects like {"30": "Hentai"}
            if map.len() == 1 {
                if let Some(val) = map.values().next() {
                    if val.is_string() && json_value_has_adult_tag(val) {
                        return true;
                    }
                }
            }
            false
        }
        _ => false,
    }
}

fn json_is_adult(root: &Value, path: Option<&str>) -> Option<bool> {
    let p = path?.trim();
    if p.is_empty() {
        return None;
    }
    let v = json_at_path(root, p)?;
    match v {
        Value::Bool(b) => Some(*b),
        Value::Number(n) => Some(n.as_i64().unwrap_or(0) > 0),
        Value::String(s) => {
            let trimmed = s.trim().to_lowercase();
            if trimmed == "true"
                || trimmed == "1"
                || trimmed == "yes"
                || trimmed == "si"
                || trimmed == "sí"
            {
                Some(true)
            } else if trimmed == "false" || trimmed == "0" || trimmed == "no" {
                Some(false)
            } else {
                Some(
                    detect_adult_from_text(&trimmed)
                        || ContentRating::from_str_loose(&trimmed).is_adult(),
                )
            }
        }
        Value::Array(_) | Value::Object(_) => Some(json_value_has_adult_tag(v)),
        _ => None,
    }
}

fn detect_adult_from_json(root: &Value, explicit_path: Option<&str>) -> Option<bool> {
    if let Some(explicit) = json_is_adult(root, explicit_path) {
        return Some(explicit);
    }
    for key in AUTO_ADULT_KEYS {
        if let Some(found) = json_is_adult(root, Some(key)) {
            return Some(found);
        }
    }
    for key in AUTO_TAG_KEYS {
        if let Some(val) = json_at_path(root, key) {
            if json_value_has_adult_tag(val) {
                return Some(true);
            }
        }
    }
    None
}

fn detect_adult_from_html_element(el: ElementRef<'_>) -> bool {
    let check_attrs = |node: ElementRef<'_>| -> bool {
        let v = node.value();
        for attr in ["data-adult", "data-nsfw", "data-erotica", "data-is-adult"] {
            if let Some(val) = v.attr(attr) {
                let norm = val.trim().to_lowercase();
                if matches!(norm.as_str(), "true" | "1" | "yes" | "si" | "sí") {
                    return true;
                }
            }
        }
        if let Some(rating) = v
            .attr("data-rating")
            .or_else(|| v.attr("data-content-rating"))
        {
            if detect_adult_from_text(rating) || ContentRating::from_str_loose(rating).is_adult() {
                return true;
            }
        }
        if let Some(cls) = v.attr("class") {
            let lower = cls.to_lowercase();
            if lower.split_whitespace().any(|c| {
                matches!(
                    c,
                    "nsfw"
                        | "adult"
                        | "adulto"
                        | "erotica"
                        | "hentai"
                        | "r18"
                        | "is-adult"
                        | "badge-18"
                        | "adult-badge"
                )
            }) {
                return true;
            }
        }
        false
    };

    if check_attrs(el) {
        return true;
    }

    if let Ok(sel) = Selector::parse("span, div, p, small, em, strong, i, b") {
        for child in el.select(&sel) {
            if check_attrs(child) {
                return true;
            }
            let text = child.text().collect::<Vec<_>>().join(" ");
            let trimmed = text.trim();
            if !trimmed.is_empty() && trimmed.len() <= 24 && detect_adult_from_text(trimmed) {
                return true;
            }
        }
    }
    false
}

fn parse_content_kind(raw: &str, fallback: &ContentKind) -> ContentKind {
    let lower = raw.trim().to_lowercase();
    if lower.contains("novela") || lower.contains("novel") || lower.contains("libro") {
        ContentKind::Novel
    } else if lower.contains("manhwa")
        || lower.contains("manhua")
        || lower.contains("webtoon")
        || lower.contains("comic")
    {
        ContentKind::Manhwa
    } else if lower.contains("manga") || lower.contains("one-shot") || lower.contains("doujin") {
        ContentKind::Manga
    } else {
        fallback.clone()
    }
}

fn parse_search_json(val: &Value, api: &JsonApiConfig, script: &CustomSourceScript) -> Vec<SeriesSummary> {
    let items_path = api.search_items_path.as_deref().unwrap_or("");
    let Some(arr) = json_at_path(val, items_path).and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(id) = json_str(item, api.item_id_path.as_deref().or(Some("id"))) else {
            continue;
        };
        let Some(title) = json_str(item, api.item_title_path.as_deref().or(Some("title"))) else {
            continue;
        };
        let cover_url = json_str(item, api.item_cover_path.as_deref())
            .and_then(|c| resolve(&script.base_url, &c).or(Some(c)));
        let description = json_str(item, api.item_desc_path.as_deref()).unwrap_or_default();
        let raw_kind = json_str(item, api.item_kind_path.as_deref());
        let kind = raw_kind
            .as_deref()
            .map(|raw| parse_content_kind(raw, &script.content_kind))
            .unwrap_or_else(|| script.content_kind.clone());
        let is_adult = detect_adult_from_json(item, api.item_adult_path.as_deref())
            .unwrap_or_else(|| {
                script.default_adult
                    || raw_kind.as_deref().map(detect_adult_from_text).unwrap_or(false)
                    || detect_adult_from_text(&title)
            });
        let content_rating = if is_adult {
            ContentRating::Erotica
        } else {
            ContentRating::Safe
        };
        let url = api
            .series_url_template
            .as_deref()
            .map(|tpl| tpl.replace("{id}", &id))
            .unwrap_or_else(|| id.clone());
        out.push(SeriesSummary {
            id,
            source_id: script.id.clone(),
            source_name: script.name.clone(),
            title,
            alt_title: None,
            cover_url,
            description,
            kind,
            languages: script.languages.clone(),
            status: None,
            author: None,
            tags: vec![script.name.clone()],
            url,
            content_rating,
            is_adult,
            sources: Vec::new(),
        });
    }
    out
}

fn extract_chapter_version_link(ch: &Value) -> Option<String> {
    ch.get("versions")?
        .as_array()?
        .iter()
        .find_map(|v| json_str(v, Some("link")))
}

fn parse_series_json(
    val: &Value,
    series_id: &str,
    series_url: &str,
    api: &JsonApiConfig,
    script: &CustomSourceScript,
) -> SeriesDetail {
    let title = json_str(val, api.series_title_path.as_deref().or(Some("title")))
        .unwrap_or_else(|| script.name.clone());
    let description = json_str(val, api.series_desc_path.as_deref()).unwrap_or_default();
    let cover_url = json_str(val, api.series_cover_path.as_deref())
        .and_then(|c| resolve(&script.base_url, &c).or(Some(c)));

    let mut chapters = Vec::new();
    let raw_series_id = json_str(val, Some("_id"));
    let canonical_series_id = json_str(val, Some("real_id"))
        .or_else(|| {
            if series_id.starts_with("http://") || series_id.starts_with("https://") {
                extract_slug(series_id)
            } else if !series_id.trim().is_empty() {
                Some(series_id.trim().to_string())
            } else {
                extract_slug(series_url)
            }
        });
    let ch_path = api.chapters_path.as_deref().unwrap_or("chapters");
    if let Some(arr) = json_at_path(val, ch_path).and_then(|v| v.as_array()) {
        for ch in arr {
            let id_path = api.chapter_id_path.as_deref().or(Some("id"));
            let Some(raw_cid) = (match id_path {
                Some("link") => extract_chapter_version_link(ch).or_else(|| json_str(ch, id_path)),
                Some("versions.0.link") => json_str(ch, id_path)
                    .or_else(|| extract_chapter_version_link(ch))
                    .or_else(|| json_str(ch, Some("link"))),
                _ => json_str(ch, id_path).or_else(|| extract_chapter_version_link(ch)),
            }) else {
                continue;
            };
            let mut cid = if api
                .chapter_url_template
                .as_deref()
                .map(|t| t.contains("{id}"))
                .unwrap_or(false)
                && (raw_cid.starts_with("http://") || raw_cid.starts_with("https://"))
            {
                extract_slug(&raw_cid).unwrap_or(raw_cid)
            } else {
                raw_cid
            };
            if let (Some(old_id), Some(real_id)) = (raw_series_id.as_deref(), canonical_series_id.as_deref()) {
                if old_id != real_id {
                    if let Some(rest) = cid.strip_prefix(old_id) {
                        if rest.starts_with('-') || rest.starts_with('_') {
                            cid = format!("{real_id}{rest}");
                        }
                    }
                }
            }
            let ch_num = json_str(ch, api.chapter_number_path.as_deref());
            let ch_title = json_str(ch, api.chapter_title_path.as_deref())
                .or_else(|| ch_num.as_ref().map(|n| format!("Capítulo {n}")))
                .unwrap_or_else(|| cid.clone());
            let ch_url = api
                .chapter_url_template
                .as_deref()
                .map(|tpl| tpl.replace("{id}", &cid))
                .unwrap_or_else(|| cid.clone());
            chapters.push(ChapterSummary {
                id: cid,
                source_id: script.id.clone(),
                source_name: script.name.clone(),
                series_id: series_id.to_string(),
                title: ch_title,
                chapter_number: ch_num,
                volume: None,
                language: script.languages.first().cloned().unwrap_or_else(|| "es".into()),
                scanlation_group: Some(script.name.clone()),
                published_at: None,
                url: ch_url,
                external_url: None,
            });
        }
        if api.reverse_chapters {
            chapters.reverse();
        }
    }

    let raw_kind = json_str(
        val,
        api.series_kind_path
            .as_deref()
            .or(api.item_kind_path.as_deref()),
    );
    let kind = raw_kind
        .as_deref()
        .map(|raw| parse_content_kind(raw, &script.content_kind))
        .unwrap_or_else(|| script.content_kind.clone());
    let is_adult = detect_adult_from_json(
        val,
        api.series_adult_path
            .as_deref()
            .or(api.item_adult_path.as_deref()),
    )
    .unwrap_or_else(|| {
        script.default_adult
            || raw_kind.as_deref().map(detect_adult_from_text).unwrap_or(false)
            || detect_adult_from_text(&title)
    });
    let content_rating = if is_adult {
        ContentRating::Erotica
    } else {
        ContentRating::Safe
    };

    SeriesDetail {
        summary: SeriesSummary {
            id: series_id.to_string(),
            source_id: script.id.clone(),
            source_name: script.name.clone(),
            title,
            alt_title: None,
            cover_url,
            description,
            kind,
            languages: script.languages.clone(),
            status: None,
            author: None,
            tags: vec![script.name.clone()],
            url: series_url.to_string(),
            content_rating,
            is_adult,
            sources: Vec::new(),
        },
        chapters,
        source_errors: Vec::new(),
    }
}

fn parse_chapter_json(
    val: &Value,
    title: &str,
    api: &JsonApiConfig,
    script: &CustomSourceScript,
) -> ChapterContent {
    if let Some(tp) = api.text_path.as_deref().filter(|s| !s.trim().is_empty()) {
        if let Some(v) = json_at_path(val, tp) {
            let paragraphs = if let Some(s) = v.as_str() {
                s.replace("\r\n", "\n")
                    .split("\n\n")
                    .map(|p| p.trim().to_string())
                    .filter(|p| !p.is_empty())
                    .collect()
            } else if let Some(arr) = v.as_array() {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                    .filter(|s| !s.is_empty())
                    .collect()
            } else {
                Vec::new()
            };
            return ChapterContent::Text {
                title: title.to_string(),
                paragraphs,
                prev_url: None,
                next_url: None,
            };
        }
    }

    let pages_path = api.pages_path.as_deref().unwrap_or("pages");
    let mut pages = Vec::new();
    if let Some(arr) = json_at_path(val, pages_path).and_then(|v| v.as_array()) {
        for entry in arr {
            let raw_url = if let Some(field) = api.page_url_field.as_deref().filter(|s| !s.is_empty()) {
                json_str(entry, Some(field))
            } else {
                entry.as_str().map(|s| s.to_string())
            };
            if let Some(raw) = raw_url {
                let full = resolve(&script.base_url, &raw).unwrap_or(raw);
                pages.push(ImagePage {
                    index: pages.len() + 1,
                    url: full,
                    referer: Some(script.base_url.clone()),
                });
            }
        }
    }

    ChapterContent::Images {
        title: title.to_string(),
        pages,
        default_mode: if script.content_kind == ContentKind::Manga {
            "paged".into()
        } else {
            "webtoon".into()
        },
    }
}

fn resolve(base_str: &str, raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with("javascript:") {
        return None;
    }
    let base = Url::parse(base_str).ok()?;
    base.join(trimmed).ok().map(|u| u.to_string())
}

async fn fetch_html(
    client: &Client,
    url: &str,
    script: &CustomSourceScript,
) -> Result<String, String> {
    let mut req = client
        .get(url)
        .header("Referer", &script.base_url)
        .header("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");

    for (k, v) in &script.headers {
        req = req.header(k, v);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Error conectando a {url}: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {} al cargar {url}", resp.status()));
    }

    resp.text()
        .await
        .map_err(|e| format!("Error leyendo respuesta de {url}: {e}"))
}

pub async fn search_custom(
    client: &Client,
    script: &CustomSourceScript,
    query: &str,
) -> Result<Vec<SeriesSummary>, String> {
    // 0. JSON API search
    if let Some(api) = &script.json_api {
        if let Some(tpl) = api.search_url.as_deref().filter(|s| !s.trim().is_empty()) {
            let encoded_q = utf8_percent_encode(query.trim(), NON_ALPHANUMERIC).to_string();
            let target_url = tpl.replace("{query}", &encoded_q);
            let val = fetch_json(client, &target_url, script).await?;
            return Ok(parse_search_json(&val, api, script));
        }
    }

    // 1. Feed-based catalog (RSS / Atom / OPDS)
    if let Some(feed_url) = script.feed_url.as_deref().filter(|s| !s.trim().is_empty()) {
        let xml_body = fetch_html(client, feed_url, script).await?;
        let doc = roxmltree::Document::parse(&xml_body)
            .map_err(|e| format!("Feed XML inválido: {e}"))?;
        let q = query.trim().to_lowercase();
        let mut results = Vec::new();

        for node in doc.descendants() {
            if !(node.has_tag_name("item") || node.has_tag_name("entry")) {
                continue;
            }
            let title = node
                .children()
                .find(|c| c.has_tag_name("title"))
                .and_then(|c| c.text())
                .unwrap_or("Sin título")
                .trim()
                .to_string();

            if !q.is_empty() && !title.to_lowercase().contains(&q) {
                continue;
            }

            let link = node
                .children()
                .find(|c| c.has_tag_name("link"))
                .and_then(|c| c.attribute("href").or_else(|| c.text()))
                .and_then(|raw| resolve(feed_url, raw));

            let Some(item_url) = link else { continue };

            let description = node
                .children()
                .find(|c| c.has_tag_name("description") || c.has_tag_name("summary"))
                .and_then(|c| c.text())
                .unwrap_or("")
                .trim()
                .chars()
                .take(240)
                .collect();

            let is_adult = script.default_adult || detect_adult_from_text(&title);
            results.push(SeriesSummary {
                id: item_url.clone(),
                source_id: script.id.clone(),
                source_name: script.name.clone(),
                title,
                alt_title: None,
                cover_url: None,
                description,
                kind: script.content_kind.clone(),
                languages: script.languages.clone(),
                status: None,
                author: None,
                tags: vec!["Feed".into()],
                url: item_url,
                content_rating: if is_adult {
                    ContentRating::Erotica
                } else {
                    ContentRating::Safe
                },
                is_adult,
                sources: Vec::new(),
            });
        }
        return Ok(results.into_iter().take(30).collect());
    }

    // 2. HTML Search rule
    let Some(rule) = &script.search else {
        return Ok(Vec::new());
    };
    let encoded_q = utf8_percent_encode(query.trim(), NON_ALPHANUMERIC).to_string();
    let target_url = rule.url_template.replace("{query}", &encoded_q);
    let html = fetch_html(client, &target_url, script).await?;
    parse_search_html(&html, &target_url, script)
}

pub fn parse_search_html(
    html: &str,
    page_url: &str,
    script: &CustomSourceScript,
) -> Result<Vec<SeriesSummary>, String> {
    let Some(rule) = &script.search else {
        return Ok(Vec::new());
    };
    let doc = Html::parse_document(html);
    let item_sel = Selector::parse(&rule.item_selector)
        .map_err(|_| format!("Selector inválido item_selector: {}", rule.item_selector))?;
    let title_sel = Selector::parse(&rule.title_selector)
        .map_err(|_| format!("Selector inválido title_selector: {}", rule.title_selector))?;
    let link_sel = Selector::parse(&rule.link_selector)
        .map_err(|_| format!("Selector inválido link_selector: {}", rule.link_selector))?;
    let cover_sel = rule
        .cover_selector
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .and_then(|s| Selector::parse(s).ok());

    let cover_attrs: Vec<&str> = rule
        .cover_attr
        .as_deref()
        .unwrap_or("data-src,src")
        .split(',')
        .map(str::trim)
        .collect();

    let mut out = Vec::new();
    for item in doc.select(&item_sel) {
        let title = item
            .select(&title_sel)
            .next()
            .map(|e| e.text().collect::<Vec<_>>().join(" ").trim().to_string())
            .unwrap_or_default();
        let link = item
            .select(&link_sel)
            .next()
            .and_then(|e| e.value().attr("href"))
            .and_then(|href| resolve(page_url, href));

        let (Some(url), false) = (link, title.is_empty()) else {
            continue;
        };

        let cover_url = cover_sel.as_ref().and_then(|csel| {
            item.select(csel).next().and_then(|img| {
                cover_attrs
                    .iter()
                    .find_map(|attr| {
                        img.value()
                            .attr(attr)
                            .map(str::trim)
                            .filter(|v| !v.is_empty())
                    })
                    .and_then(|raw| resolve(page_url, raw))
            })
        });

        let is_adult = script.default_adult
            || detect_adult_from_text(&title)
            || detect_adult_from_html_element(item);
        out.push(SeriesSummary {
            id: url.clone(),
            source_id: script.id.clone(),
            source_name: script.name.clone(),
            title,
            alt_title: None,
            cover_url,
            description: String::new(),
            kind: script.content_kind.clone(),
            languages: script.languages.clone(),
            status: None,
            author: None,
            tags: vec![script.name.clone()],
            url,
            content_rating: if is_adult {
                ContentRating::Erotica
            } else {
                ContentRating::Safe
            },
            is_adult,
            sources: Vec::new(),
        });
    }

    Ok(out)
}

pub async fn get_series_detail_custom(
    client: &Client,
    script: &CustomSourceScript,
    series_url: &str,
) -> Result<SeriesDetail, String> {
    if let Some(api) = &script.json_api {
        if let Some(tpl) = api.series_url_template.as_deref().filter(|s| !s.trim().is_empty()) {
            let api_prefix = tpl.split("{id}").next().unwrap_or("");
            let target = if !api_prefix.is_empty() && series_url.starts_with(api_prefix) {
                series_url.to_string()
            } else if series_url.starts_with("http://") || series_url.starts_with("https://") {
                let slug = extract_slug(series_url).unwrap_or_else(|| series_url.to_string());
                tpl.replace("{id}", &slug)
            } else {
                tpl.replace("{id}", series_url)
            };
            let val = fetch_json(client, &target, script).await?;
            return Ok(parse_series_json(&val, series_url, &target, api, script));
        }
    }

    let html = fetch_html(client, series_url, script).await?;
    let doc = Html::parse_document(&html);

    let title = script
        .series
        .as_ref()
        .and_then(|r| r.title_selector.as_deref())
        .and_then(|s| Selector::parse(s).ok())
        .and_then(|sel| doc.select(&sel).next())
        .map(|e| e.text().collect::<Vec<_>>().join(" ").trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            Selector::parse("h1, title")
                .ok()
                .and_then(|sel| doc.select(&sel).next())
                .map(|e| e.text().collect::<Vec<_>>().join(" ").trim().to_string())
        })
        .unwrap_or_else(|| script.name.clone());

    let description = script
        .series
        .as_ref()
        .and_then(|r| r.description_selector.as_deref())
        .and_then(|s| Selector::parse(s).ok())
        .and_then(|sel| doc.select(&sel).next())
        .map(|e| {
            e.value()
                .attr("content")
                .map(|c| c.to_string())
                .unwrap_or_else(|| e.text().collect::<Vec<_>>().join(" ").trim().to_string())
        })
        .unwrap_or_default();

    let cover_url = script
        .series
        .as_ref()
        .and_then(|r| r.cover_selector.as_deref())
        .and_then(|s| Selector::parse(s).ok())
        .and_then(|sel| doc.select(&sel).next())
        .and_then(|e| {
            e.value()
                .attr("content")
                .or_else(|| e.value().attr("data-src"))
                .or_else(|| e.value().attr("src"))
        })
        .and_then(|raw| resolve(series_url, raw));

    let mut chapters = Vec::new();
    if let Some(rule) = &script.series {
        if let Ok(item_sel) = Selector::parse(&rule.chapter_item_selector) {
            let t_sel = rule
                .chapter_title_selector
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .and_then(|s| Selector::parse(s).ok());
            let l_sel = rule
                .chapter_link_selector
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .and_then(|s| Selector::parse(s).ok());

            for el in doc.select(&item_sel) {
                let href_raw = if let Some(ref ls) = l_sel {
                    el.select(ls).next().and_then(|a| a.value().attr("href"))
                } else {
                    el.value().attr("href")
                };
                let Some(ch_url) = href_raw.and_then(|h| resolve(series_url, h)) else {
                    continue;
                };
                let ch_title = if let Some(ref ts) = t_sel {
                    el.select(ts)
                        .next()
                        .map(|t| t.text().collect::<Vec<_>>().join(" ").trim().to_string())
                        .unwrap_or_default()
                } else {
                    el.text().collect::<Vec<_>>().join(" ").trim().to_string()
                };
                if ch_title.is_empty() {
                    continue;
                }
                chapters.push(ChapterSummary {
                    id: ch_url.clone(),
                    source_id: script.id.clone(),
                    source_name: script.name.clone(),
                    series_id: series_url.to_string(),
                    title: ch_title,
                    chapter_number: None,
                    volume: None,
                    language: script
                        .languages
                        .first()
                        .cloned()
                        .unwrap_or_else(|| "es".into()),
                    scanlation_group: Some(script.name.clone()),
                    published_at: None,
                    url: ch_url,
                    external_url: None,
                });
            }
            if rule.reverse_chapters {
                chapters.reverse();
            }
        }
    }

    // If no chapter list found, allow opening this URL directly as a chapter
    if chapters.is_empty() {
        chapters.push(ChapterSummary {
            id: series_url.to_string(),
            source_id: script.id.clone(),
            source_name: script.name.clone(),
            series_id: series_url.to_string(),
            title: title.clone(),
            chapter_number: Some("1".into()),
            volume: None,
            language: script
                .languages
                .first()
                .cloned()
                .unwrap_or_else(|| "es".into()),
            scanlation_group: Some(script.name.clone()),
            published_at: None,
            url: series_url.to_string(),
            external_url: None,
        });
    }

    let is_adult = script.default_adult || detect_adult_from_text(&title);
    Ok(SeriesDetail {
        summary: SeriesSummary {
            id: series_url.to_string(),
            source_id: script.id.clone(),
            source_name: script.name.clone(),
            title,
            alt_title: None,
            cover_url,
            description,
            kind: script.content_kind.clone(),
            languages: script.languages.clone(),
            status: None,
            author: None,
            tags: vec![script.name.clone()],
            url: series_url.to_string(),
            content_rating: if is_adult {
                ContentRating::Erotica
            } else {
                ContentRating::Safe
            },
            is_adult,
            sources: Vec::new(),
        },
        chapters,
        source_errors: Vec::new(),
    })
}

pub fn parse_chapter_html(
    html: &str,
    chapter_url: &str,
    title: &str,
    script: &CustomSourceScript,
) -> Result<ChapterContent, String> {
    let doc = Html::parse_document(html);
    let rule = &script.chapter;

    let mut excluded_ids = HashSet::new();
    for rem in &rule.remove_selectors {
        if let Ok(rem_sel) = Selector::parse(rem.trim()) {
            for el in doc.select(&rem_sel) {
                excluded_ids.insert(el.id());
                for desc in el.descendants() {
                    excluded_ids.insert(desc.id());
                }
            }
        }
    }

    let next_url = rule
        .next_link_selector
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .and_then(|s| Selector::parse(s).ok())
        .and_then(|sel| doc.select(&sel).next())
        .and_then(|e| e.value().attr("href"))
        .and_then(|h| resolve(chapter_url, h));

    let prev_url = rule
        .prev_link_selector
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .and_then(|s| Selector::parse(s).ok())
        .and_then(|sel| doc.select(&sel).next())
        .and_then(|e| e.value().attr("href"))
        .and_then(|h| resolve(chapter_url, h));

    if rule.mode == "novel" {
        let sel_str = rule
            .text_selector
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("article, main, .chapter-content");
        let container_sel = Selector::parse(sel_str)
            .map_err(|_| format!("Selector inválido text_selector: {sel_str}"))?;
        let p_sel = Selector::parse("p, h2, h3").unwrap();

        let mut paragraphs = Vec::new();
        if let Some(container) = doc.select(&container_sel).next() {
            for p in container.select(&p_sel) {
                if excluded_ids.contains(&p.id()) {
                    continue;
                }
                let txt = p.text().collect::<Vec<_>>().join(" ").trim().to_string();
                if txt.len() > 2 {
                    paragraphs.push(txt);
                }
            }
            if paragraphs.is_empty() {
                let fallback = container.text().collect::<Vec<_>>().join("\n");
                for line in fallback.lines() {
                    let t = line.trim();
                    if t.len() > 20 {
                        paragraphs.push(t.to_string());
                    }
                }
            }
        }

        return Ok(ChapterContent::Text {
            title: title.to_string(),
            paragraphs,
            prev_url,
            next_url,
        });
    }

    let img_sel_str = rule
        .image_selector
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("img");
    let img_sel = Selector::parse(img_sel_str)
        .map_err(|_| format!("Selector inválido image_selector: {img_sel_str}"))?;
    let attrs: Vec<&str> = rule
        .image_attr
        .as_deref()
        .unwrap_or("data-src,data-lazy-src,src")
        .split(',')
        .map(str::trim)
        .collect();

    let mut pages = Vec::new();
    let mut seen = Vec::new();
    for img in doc.select(&img_sel) {
        if excluded_ids.contains(&img.id()) {
            continue;
        }
        let raw = attrs.iter().find_map(|a| {
            img.value()
                .attr(a)
                .map(str::trim)
                .filter(|v| !v.is_empty())
        });
        let Some(full) = raw.and_then(|r| resolve(chapter_url, r)) else {
            continue;
        };
        if full.starts_with("data:image/svg") || seen.contains(&full) {
            continue;
        }
        seen.push(full.clone());
        pages.push(ImagePage {
            index: pages.len() + 1,
            url: full,
            referer: Some(chapter_url.to_string()),
        });
    }

    Ok(ChapterContent::Images {
        title: title.to_string(),
        pages,
        default_mode: if script.content_kind == ContentKind::Manga {
            "paged".into()
        } else {
            "webtoon".into()
        },
    })
}

pub async fn get_chapter_content_custom(
    client: &Client,
    script: &CustomSourceScript,
    chapter_url: &str,
    title: &str,
) -> Result<ChapterContent, String> {
    if let Some(api) = &script.json_api {
        if let Some(tpl) = api.chapter_url_template.as_deref().filter(|s| !s.trim().is_empty()) {
            let api_prefix = tpl.split("{id}").next().unwrap_or("");
            let target = if !api_prefix.is_empty() && chapter_url.starts_with(api_prefix) {
                chapter_url.to_string()
            } else if chapter_url.starts_with("http://") || chapter_url.starts_with("https://") {
                let slug = extract_slug(chapter_url).unwrap_or_else(|| chapter_url.to_string());
                tpl.replace("{id}", &slug)
            } else {
                tpl.replace("{id}", chapter_url)
            };
            let val = fetch_json(client, &target, script).await?;
            return Ok(parse_chapter_json(&val, title, api, script));
        }
    }

    let html = fetch_html(client, chapter_url, script).await?;
    parse_chapter_html(&html, chapter_url, title, script)
}

pub async fn test_script(
    client: &Client,
    script: &CustomSourceScript,
    test_input: &str,
    test_mode: &str,
) -> ScriptTestResult {
    match test_mode {
        "search" => match search_custom(client, script, test_input).await {
            Ok(items) => {
                let adult_count = items.iter().filter(|i| i.is_adult).count();
                let summary = if adult_count > 0 {
                    format!(
                        "Búsqueda completada: {} resultados encontrados ({} marcados como +18).",
                        items.len(),
                        adult_count
                    )
                } else {
                    format!("Búsqueda completada: {} resultados encontrados.", items.len())
                };
                ScriptTestResult {
                    ok: !items.is_empty(),
                    mode: "search".into(),
                    summary,
                    items_found: items.len(),
                    samples: items
                        .into_iter()
                        .take(5)
                        .map(|i| {
                            if i.is_adult {
                                format!("[+18] {} → {}", i.title, i.url)
                            } else {
                                format!("{} → {}", i.title, i.url)
                            }
                        })
                        .collect(),
                    error: None,
                }
            }
            Err(e) => ScriptTestResult {
                ok: false,
                mode: "search".into(),
                summary: "Error ejecutando prueba de búsqueda.".into(),
                items_found: 0,
                samples: Vec::new(),
                error: Some(e),
            },
        },
        "series" => match get_series_detail_custom(client, script, test_input).await {
            Ok(detail) => ScriptTestResult {
                ok: !detail.chapters.is_empty(),
                mode: "series".into(),
                summary: format!(
                    "Serie '{}' ({}): {} capítulos detectados.",
                    detail.summary.title,
                    if detail.summary.is_adult { "+18" } else { "Apto" },
                    detail.chapters.len()
                ),
                items_found: detail.chapters.len(),
                samples: detail
                    .chapters
                    .into_iter()
                    .take(5)
                    .map(|c| format!("{} → {}", c.title, c.url))
                    .collect(),
                error: None,
            },
            Err(e) => ScriptTestResult {
                ok: false,
                mode: "series".into(),
                summary: "Error ejecutando prueba de serie.".into(),
                items_found: 0,
                samples: Vec::new(),
                error: Some(e),
            },
        },
        _ => match get_chapter_content_custom(client, script, test_input, "Prueba").await {
            Ok(ChapterContent::Images { pages, .. }) => ScriptTestResult {
                ok: !pages.is_empty(),
                mode: "chapter-images".into(),
                summary: format!("Lector de imágenes: {} páginas extraídas.", pages.len()),
                items_found: pages.len(),
                samples: pages.into_iter().take(5).map(|p| p.url).collect(),
                error: None,
            },
            Ok(ChapterContent::Text { paragraphs, .. }) => ScriptTestResult {
                ok: !paragraphs.is_empty(),
                mode: "chapter-novel".into(),
                summary: format!("Lector de novela: {} párrafos extraídos.", paragraphs.len()),
                items_found: paragraphs.len(),
                samples: paragraphs
                    .into_iter()
                    .take(3)
                    .map(|p| p.chars().take(120).collect())
                    .collect(),
                error: None,
            },
            Err(e) => ScriptTestResult {
                ok: false,
                mode: "chapter".into(),
                summary: "Error ejecutando prueba de capítulo.".into(),
                items_found: 0,
                samples: Vec::new(),
                error: Some(e),
            },
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ChapterRule, ContentKind, SearchRule};
    use std::collections::HashMap;

    #[test]
    fn test_parse_search_and_chapter_html() {
        let script = CustomSourceScript {
            id: "demo".into(),
            name: "Demo".into(),
            enabled: true,
            base_url: "https://demo.example.org".into(),
            content_kind: ContentKind::Manhwa,
            default_adult: false,
            languages: vec!["es".into()],
            headers: HashMap::new(),
            feed_url: None,
            json_api: None,
            search: Some(SearchRule {
                url_template: "https://demo.example.org/search?q={query}".into(),
                item_selector: ".card".into(),
                title_selector: "h3".into(),
                link_selector: "a".into(),
                cover_selector: Some("img".into()),
                cover_attr: Some("data-src,src".into()),
            }),
            series: None,
            chapter: ChapterRule {
                mode: "images".into(),
                image_selector: Some(".pages img".into()),
                image_attr: Some("data-src,src".into()),
                text_selector: None,
                remove_selectors: vec![],
                next_link_selector: None,
                prev_link_selector: None,
            },
            notes: String::new(),
        };

        let search_html = r#"<div class="card"><a href="/series/solo"><h3>Solo Demo</h3></a><img data-src="/img/cover.jpg"/></div>"#;
        let items = parse_search_html(search_html, "https://demo.example.org/search", &script).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Solo Demo");
        assert_eq!(items[0].url, "https://demo.example.org/series/solo");
        assert_eq!(items[0].cover_url.as_deref(), Some("https://demo.example.org/img/cover.jpg"));

        let ch_html = r#"<div class="pages"><img data-src="" src="/p/1.jpg"/><div class="ads"><img src="/ad.jpg"/></div><img data-src="/p/2.jpg"/></div>"#;
        let mut script_with_rem = script.clone();
        script_with_rem.chapter.remove_selectors = vec![".ads".into()];
        let content = parse_chapter_html(ch_html, "https://demo.example.org/ch/1", "Cap 1", &script_with_rem).unwrap();
        match content {
            ChapterContent::Images { pages, .. } => {
                assert_eq!(pages.len(), 2);
                assert_eq!(pages[0].url, "https://demo.example.org/p/1.jpg");
                assert_eq!(pages[1].url, "https://demo.example.org/p/2.jpg");
            }
            _ => panic!("Expected images"),
        }
    }

    #[test]
    fn test_parse_content_kind_and_adult_hints() {
        assert_eq!(parse_content_kind("Manga +18", &ContentKind::Mixed), ContentKind::Manga);
        assert_eq!(parse_content_kind("Web Manhwa", &ContentKind::Mixed), ContentKind::Manhwa);
        assert_eq!(parse_content_kind("Novela ligera", &ContentKind::Mixed), ContentKind::Novel);
        assert!(detect_adult_from_text("Manga +18"));
        assert!(!detect_adult_from_text("Shonen Aventura"));
        assert!(!detect_adult_from_text("Ecchi"));
        assert!(!detect_adult_from_text("Suggestive"));
    }

    #[test]
    fn test_auto_detects_manhwaweb_erotico_without_explicit_path() {
        let api = JsonApiConfig {
            search_url: Some("https://api.manhwaweb.com/manhwa/library?buscar={query}".into()),
            search_items_path: Some("data".into()),
            item_id_path: Some("real_id".into()),
            item_title_path: Some("the_real_name".into()),
            item_cover_path: Some("_imagen".into()),
            item_kind_path: Some("_tipo".into()),
            item_adult_path: None,
            series_url_template: Some("https://api.manhwaweb.com/manhwa/see/{id}".into()),
            series_title_path: Some("the_real_name".into()),
            series_adult_path: None,
            chapters_path: Some("chapters".into()),
            ..Default::default()
        };
        let script = CustomSourceScript {
            id: "manhwaweb-com".into(),
            name: "manhwaweb.com".into(),
            enabled: true,
            base_url: "https://manhwaweb.com".into(),
            content_kind: ContentKind::Mixed,
            default_adult: false,
            languages: vec!["es".into()],
            headers: HashMap::new(),
            feed_url: None,
            json_api: Some(api.clone()),
            search: None,
            series: None,
            chapter: ChapterRule::default(),
            notes: String::new(),
        };

        let search_json = serde_json::json!({
            "data": [
                {
                    "real_id": "countryside_1681701042099",
                    "the_real_name": "¿Viviremos Juntos en el Campo?",
                    "_imagen": "https://img.example/1.webp",
                    "_tipo": "manhwa",
                    "_erotico": "si",
                    "_categoris": [6, 12, 17, 30]
                },
                {
                    "real_id": "normal_123",
                    "the_real_name": "Aventura Ecchi Normal",
                    "_imagen": "https://img.example/2.webp",
                    "_tipo": "manga",
                    "_erotico": "no",
                    "_categoris": [2, 8, 18, 30]
                }
            ]
        });

        let found = parse_search_json(&search_json, &api, &script);
        assert_eq!(found.len(), 2);
        assert!(found[0].is_adult);
        assert_eq!(found[0].content_rating, ContentRating::Erotica);
        assert!(!found[1].is_adult);
        assert_eq!(found[1].content_rating, ContentRating::Safe);

        let detail_json = serde_json::json!({
            "real_id": "countryside_1681701042099",
            "the_real_name": "¿Viviremos Juntos en el Campo?",
            "_erotico": "si",
            "_categoris": [{ "30": "Ecchi" }],
            "chapters": []
        });
        let detail = parse_series_json(
            &detail_json,
            "countryside_1681701042099",
            "https://api.manhwaweb.com/manhwa/see/countryside_1681701042099",
            &api,
            &script,
        );
        assert!(detail.summary.is_adult);

        // Ecchi-only tags without _erotico="si" must remain non-adult
        let ecchi_only_json = serde_json::json!({
            "real_id": "ecchi_1",
            "the_real_name": "Comedia Escolar",
            "_categoris": [{ "30": "Ecchi" }],
            "chapters": []
        });
        let ecchi_detail = parse_series_json(
            &ecchi_only_json,
            "ecchi_1",
            "https://api.manhwaweb.com/manhwa/see/ecchi_1",
            &api,
            &script,
        );
        assert!(!ecchi_detail.summary.is_adult);
    }

    #[test]
    fn test_json_api_parsers() {
        let api = JsonApiConfig {
            search_url: Some("https://api.example.org/search?q={query}".into()),
            search_items_path: Some("data".into()),
            item_id_path: Some("slug".into()),
            item_title_path: Some("name".into()),
            item_cover_path: Some("cover".into()),
            item_desc_path: None,
            item_kind_path: Some("type".into()),
            item_adult_path: Some("adult".into()),
            series_url_template: Some("https://api.example.org/series/{id}".into()),
            series_title_path: Some("name".into()),
            series_desc_path: Some("sinopsis".into()),
            series_cover_path: Some("cover".into()),
            series_kind_path: Some("type".into()),
            series_adult_path: Some("adult".into()),
            chapters_path: Some("chapters".into()),
            chapter_id_path: Some("id".into()),
            chapter_title_path: Some("title".into()),
            chapter_number_path: Some("num".into()),
            reverse_chapters: false,
            chapter_url_template: Some("https://api.example.org/ch/{id}".into()),
            pages_path: Some("images".into()),
            page_url_field: None,
            text_path: None,
        };
        let script = CustomSourceScript {
            id: "api-demo".into(),
            name: "API Demo".into(),
            enabled: true,
            base_url: "https://example.org".into(),
            content_kind: ContentKind::Mixed,
            default_adult: false,
            languages: vec!["es".into()],
            headers: HashMap::new(),
            feed_url: None,
            json_api: Some(api.clone()),
            search: None,
            series: None,
            chapter: ChapterRule::default(),
            notes: String::new(),
        };

        let search_json = serde_json::json!({ "data": [{ "slug": "sabueso", "name": "Sabueso", "cover": "/c.jpg", "type": "manhwa", "adult": true }] });
        let found = parse_search_json(&search_json, &api, &script);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, "sabueso");
        assert_eq!(found[0].kind, ContentKind::Manhwa);
        assert!(found[0].is_adult);

        let series_json = serde_json::json!({
            "name": "Sabueso",
            "sinopsis": "Demo",
            "type": "manhwa",
            "adult": true,
            "chapters": [{ "id": "c1", "num": 1, "title": "Cap 1" }]
        });
        let detail = parse_series_json(&series_json, "sabueso", "https://api.example.org/series/sabueso", &api, &script);
        assert_eq!(detail.summary.kind, ContentKind::Manhwa);
        assert!(detail.summary.is_adult);
        assert_eq!(detail.chapters.len(), 1);
        assert_eq!(detail.chapters[0].id, "c1");

        let ch_json = serde_json::json!({ "images": ["https://cdn.example.org/1.webp", "https://cdn.example.org/2.webp"] });
        let content = parse_chapter_json(&ch_json, "Cap 1", &api, &script);
        match content {
            ChapterContent::Images { pages, .. } => assert_eq!(pages.len(), 2),
            _ => panic!("Expected images"),
        }
    }

    #[test]
    fn test_rewrites_legacy_series_id_prefix_to_real_id_in_chapter_slugs() {
        let api = JsonApiConfig {
            series_title_path: Some("the_real_name".into()),
            chapters_path: Some("chapters".into()),
            chapter_id_path: Some("link".into()),
            chapter_number_path: Some("chapter".into()),
            chapter_url_template: Some("https://api.manhwaweb.com/chapters/see_new/{id}".into()),
            ..Default::default()
        };
        let script = CustomSourceScript {
            id: "manhwaweb-com".into(),
            name: "manhwaweb.com".into(),
            enabled: true,
            base_url: "https://manhwaweb.com".into(),
            content_kind: ContentKind::Manhwa,
            default_adult: false,
            languages: vec!["es".into()],
            headers: HashMap::new(),
            feed_url: None,
            json_api: Some(api.clone()),
            search: None,
            series: None,
            chapter: ChapterRule::default(),
            notes: String::new(),
        };
        let series_json = serde_json::json!({
            "_id": "lamagiadeunretornadodebeserespecial_1720361311845",
            "real_id": "la_magiadeunretornadodebeserespecial_1720361311845",
            "the_real_name": "La Magia de un Retornado Debe Ser Especial",
            "chapters": [
                {
                    "chapter": 269,
                    "link": "https://manhwaweb.com/leer/lamagiadeunretornadodebeserespecial_1720361311845-269_01"
                }
            ]
        });
        let detail = parse_series_json(
            &series_json,
            "la_magiadeunretornadodebeserespecial_1720361311845",
            "https://api.manhwaweb.com/manhwa/see/la_magiadeunretornadodebeserespecial_1720361311845",
            &api,
            &script,
        );
        assert_eq!(detail.chapters.len(), 1);
        assert_eq!(
            detail.chapters[0].id,
            "la_magiadeunretornadodebeserespecial_1720361311845-269_01"
        );
        assert_eq!(
            detail.chapters[0].url,
            "https://api.manhwaweb.com/chapters/see_new/la_magiadeunretornadodebeserespecial_1720361311845-269_01"
        );
    }

    #[test]
    fn test_prefers_chapter_versions_link_for_manhwaweb_see_new() {
        let api = JsonApiConfig {
            series_title_path: Some("name_esp".into()),
            chapters_path: Some("chapters".into()),
            chapter_id_path: Some("link".into()),
            chapter_number_path: Some("chapter".into()),
            chapter_url_template: Some("https://api.manhwaweb.com/chapters/see_new/{id}".into()),
            ..Default::default()
        };
        let script = CustomSourceScript {
            id: "manhwaweb-com".into(),
            name: "manhwaweb.com".into(),
            enabled: true,
            base_url: "https://manhwaweb.com".into(),
            content_kind: ContentKind::Manhwa,
            default_adult: false,
            languages: vec!["es".into()],
            headers: HashMap::new(),
            feed_url: None,
            json_api: Some(api.clone()),
            search: None,
            series: None,
            chapter: ChapterRule::default(),
            notes: String::new(),
        };
        let slug = "proporcion-de--hombre-por-cada--mujeres_1742793208303";
        let series_json = serde_json::json!({
            "_id": slug,
            "real_id": slug,
            "name_esp": "Serie de prueba",
            "chapters": [
                {
                    "chapter": 1,
                    "link": format!("https://manhwaweb.com/leer/{slug}-1"),
                    "versions": [{ "link": format!("https://manhwaweb.com/leer/{slug}-1_01") }]
                },
                {
                    "chapter": 10.1,
                    "link": format!("https://manhwaweb.com/leer/{slug}-10.1"),
                    "versions": [{ "link": format!("https://manhwaweb.com/leer/{slug}-10.1") }]
                },
                {
                    "chapter": 23,
                    "versions": [{ "link": format!("https://manhwaweb.com/leer/{slug}-23_01") }]
                },
                {
                    "chapter": 24,
                    "link": format!("https://manhwaweb.com/leer/{slug}-24_01")
                }
            ]
        });

        let detail = parse_series_json(
            &series_json,
            slug,
            &format!("https://api.manhwaweb.com/manhwa/see/{slug}"),
            &api,
            &script,
        );

        assert_eq!(detail.chapters.len(), 4);
        assert_eq!(
            detail.chapters[0].url,
            format!("https://api.manhwaweb.com/chapters/see_new/{slug}-1_01")
        );
        assert_eq!(
            detail.chapters[1].url,
            format!("https://api.manhwaweb.com/chapters/see_new/{slug}-10.1")
        );
        assert_eq!(
            detail.chapters[2].url,
            format!("https://api.manhwaweb.com/chapters/see_new/{slug}-23_01")
        );
        assert_eq!(
            detail.chapters[3].url,
            format!("https://api.manhwaweb.com/chapters/see_new/{slug}-24_01")
        );
    }
}
