use crate::models::{
    ChapterContent, ChapterSummary, ContentKind, ContentRating, SeriesDetail, SeriesSummary,
};
use reqwest::Client;
use serde_json::Value;
use std::collections::HashSet;
use std::error::Error as _;
use std::time::Duration;

const GUTENDEX_API: &str = "https://gutendex.com/books/";
const GUTENBERG_OPDS_SEARCH: &str = "https://www.gutenberg.org/ebooks/search.opds/";
const GUTENBERG_BASE: &str = "https://www.gutenberg.org";

fn format_reqwest_error(context: &str, err: &reqwest::Error) -> String {
    if err.is_timeout() {
        return format!("{context}: tiempo de espera agotado (el servidor no respondió a tiempo)");
    }
    if let Some(src) = err.source() {
        return format!("{context}: {src}");
    }
    if err.is_connect() {
        return format!("{context}: no se pudo establecer conexión con el servidor");
    }
    format!("{context}: {err}")
}

fn parse_results_array(json: &Value) -> Vec<SeriesSummary> {
    json.get("results")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(parse_book).collect())
        .unwrap_or_default()
}

async fn fetch_books_page(
    client: &Client,
    params: &[(&str, &str)],
    timeout: Duration,
) -> Result<Vec<SeriesSummary>, String> {
    let mut req = client.get(GUTENDEX_API).timeout(timeout);
    if !params.is_empty() {
        req = req.query(params);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format_reqwest_error("Error conectando con Gutendex", &e))?;

    if !resp.status().is_success() {
        return Err(format!("Gutendex respondió HTTP {}", resp.status()));
    }

    let json: Value = resp
        .json()
        .await
        .map_err(|e| format!("Error leyendo JSON de Gutendex: {e}"))?;

    Ok(parse_results_array(&json))
}

fn pick_text_url(formats: &Value) -> Option<String> {
    let obj = formats.as_object()?;
    for key in [
        "text/plain; charset=utf-8",
        "text/plain; charset=us-ascii",
        "text/plain",
        "text/html; charset=utf-8",
        "text/html",
    ] {
        if let Some(url) = obj.get(key).and_then(|v| v.as_str()) {
            if !url.ends_with(".zip") {
                return Some(url.to_string());
            }
        }
    }
    for prefix in ["text/plain", "text/html"] {
        for (k, v) in obj {
            if k.to_lowercase().starts_with(prefix) {
                if let Some(url) = v.as_str() {
                    if !url.ends_with(".zip") {
                        return Some(url.to_string());
                    }
                }
            }
        }
    }
    None
}

fn parse_book(item: &Value) -> Option<SeriesSummary> {
    let id = item.get("id")?.as_u64()?.to_string();
    let title = item.get("title")?.as_str()?.trim().to_string();
    let formats = item.get("formats")?;
    let text_url = pick_text_url(formats)?;

    let cover_url = formats
        .get("image/jpeg")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let author = item
        .get("authors")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|a| a.get("name"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let languages = item
        .get("languages")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .collect::<Vec<_>>()
        })
        .unwrap_or_else(|| vec!["en".into()]);

    let tags = item
        .get("subjects")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .take(4)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let downloads = item
        .get("download_count")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    Some(SeriesSummary {
        id: id.clone(),
        source_id: "gutendex".into(),
        source_name: "Project Gutenberg".into(),
        title,
        alt_title: None,
        cover_url,
        description: format!(
            "Novela de dominio público gratuita ({} descargas). {}",
            downloads,
            tags.join(" · ")
        ),
        kind: ContentKind::Novel,
        languages,
        status: Some("Completa".into()),
        author,
        tags,
        url: text_url,
        content_rating: ContentRating::Safe,
        is_adult: false,
        sources: Vec::new(),
    })
}

fn interleave_unique(a: Vec<SeriesSummary>, b: Vec<SeriesSummary>) -> Vec<SeriesSummary> {
    let mut combined = Vec::with_capacity(a.len() + b.len());
    let mut seen_ids = HashSet::new();
    let mut iter_a = a.into_iter();
    let mut iter_b = b.into_iter();
    loop {
        let next_a = iter_a.next();
        let next_b = iter_b.next();
        if next_a.is_none() && next_b.is_none() {
            break;
        }
        if let Some(item) = next_a {
            if seen_ids.insert(item.id.clone()) {
                combined.push(item);
            }
        }
        if let Some(item) = next_b {
            if seen_ids.insert(item.id.clone()) {
                combined.push(item);
            }
        }
    }
    combined
}

fn extract_gutenberg_book_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let after = trimmed.rsplit("/ebooks/").next()?;
    let id = after.strip_suffix(".opds").unwrap_or(after);
    if !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) {
        Some(id.to_string())
    } else {
        None
    }
}

fn language_name_to_code(name: &str) -> Option<&'static str> {
    match name.trim().to_ascii_lowercase().as_str() {
        "spanish" | "español" | "es" => Some("es"),
        "english" | "inglés" | "en" => Some("en"),
        "french" | "français" | "fr" => Some("fr"),
        "german" | "deutsch" | "de" => Some("de"),
        "italian" | "italiano" | "it" => Some("it"),
        "portuguese" | "português" | "pt" => Some("pt"),
        "catalan" | "català" | "ca" => Some("ca"),
        "japanese" | "ja" => Some("ja"),
        "chinese" | "zh" => Some("zh"),
        "latin" | "la" => Some("la"),
        "dutch" | "nl" => Some("nl"),
        "russian" | "ru" => Some("ru"),
        "hungarian" | "hu" => Some("hu"),
        "finnish" | "fi" => Some("fi"),
        "swedish" | "sv" => Some("sv"),
        "polish" | "pl" => Some("pl"),
        "greek" | "el" => Some("el"),
        "esperanto" | "eo" => Some("eo"),
        _ => None,
    }
}

fn infer_language_from_title(raw_title: &str) -> (String, String) {
    let trimmed = raw_title.trim();
    if let Some(open_idx) = trimmed.rfind(" (") {
        if let Some(lang_part) = trimmed[open_idx + 2..].strip_suffix(')') {
            if let Some(code) = language_name_to_code(lang_part) {
                let clean = trimmed[..open_idx].trim().to_string();
                if !clean.is_empty() {
                    return (clean, code.to_string());
                }
            }
        }
    }
    (trimmed.to_string(), "en".to_string())
}

fn gutenberg_cover_url(book_id: &str) -> String {
    format!("{GUTENBERG_BASE}/cache/epub/{book_id}/pg{book_id}.cover.medium.jpg")
}

fn gutenberg_text_url(book_id: &str) -> String {
    format!("{GUTENBERG_BASE}/ebooks/{book_id}.txt.utf-8")
}

fn parse_opds_search_feed(xml: &str) -> Result<Vec<SeriesSummary>, String> {
    let doc = roxmltree::Document::parse(xml)
        .map_err(|e| format!("Error leyendo catálogo OPDS de Project Gutenberg: {e}"))?;

    let mut books = Vec::new();
    for entry in doc.descendants().filter(|n| n.has_tag_name("entry")) {
        let book_id = entry
            .children()
            .find(|n| n.has_tag_name("id"))
            .and_then(|n| n.text())
            .and_then(extract_gutenberg_book_id)
            .or_else(|| {
                entry
                    .children()
                    .filter(|n| n.has_tag_name("link"))
                    .find(|n| n.attribute("rel") == Some("subsection"))
                    .and_then(|n| n.attribute("href"))
                    .and_then(extract_gutenberg_book_id)
            });

        let Some(id) = book_id else {
            continue;
        };

        let Some(raw_title) = entry
            .children()
            .find(|n| n.has_tag_name("title"))
            .and_then(|n| n.text())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        let (title, lang) = infer_language_from_title(raw_title);
        let author = entry
            .children()
            .find(|n| n.has_tag_name("content"))
            .and_then(|n| n.text())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        books.push(SeriesSummary {
            id: id.clone(),
            source_id: "gutendex".into(),
            source_name: "Project Gutenberg".into(),
            title,
            alt_title: None,
            cover_url: Some(gutenberg_cover_url(&id)),
            description: "Novela de dominio público gratuita (Project Gutenberg).".into(),
            kind: ContentKind::Novel,
            languages: vec![lang],
            status: Some("Completa".into()),
            author,
            tags: Vec::new(),
            url: gutenberg_text_url(&id),
            content_rating: ContentRating::Safe,
            is_adult: false,
            sources: Vec::new(),
        });
    }

    Ok(books)
}

fn parse_opds_book_feed(xml: &str, book_id: &str) -> Result<Option<SeriesSummary>, String> {
    let doc = roxmltree::Document::parse(xml)
        .map_err(|e| format!("Error leyendo ficha OPDS de Project Gutenberg: {e}"))?;

    let Some(entry) = doc.descendants().find(|n| n.has_tag_name("entry")) else {
        return Ok(None);
    };

    let Some(raw_title) = entry
        .children()
        .find(|n| n.has_tag_name("title"))
        .and_then(|n| n.text())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Ok(None);
    };

    let (title, mut lang) = infer_language_from_title(raw_title);

    let author = entry
        .children()
        .find(|n| n.has_tag_name("author"))
        .and_then(|a| a.children().find(|n| n.has_tag_name("name")))
        .and_then(|n| n.text())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let tags: Vec<String> = entry
        .children()
        .filter(|n| {
            n.has_tag_name("category")
                && n.attribute("scheme")
                    .map(|s| s.ends_with("/LCSH"))
                    .unwrap_or(false)
        })
        .filter_map(|n| n.attribute("term").map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
        .take(4)
        .collect();

    let cover_url = entry
        .children()
        .filter(|n| n.has_tag_name("link"))
        .find(|n| n.attribute("rel") == Some("http://opds-spec.org/image"))
        .and_then(|n| n.attribute("href"))
        .map(ToString::to_string)
        .or_else(|| Some(gutenberg_cover_url(book_id)));

    let mut summary_text: Option<String> = None;
    let mut downloads: Option<String> = None;
    if let Some(content) = entry.children().find(|n| n.has_tag_name("content")) {
        for p in content.descendants().filter(|n| n.has_tag_name("p")) {
            let text: String = p
                .descendants()
                .filter(|n| n.is_text())
                .filter_map(|n| n.text())
                .collect::<Vec<_>>()
                .join("")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if let Some(rest) = text.strip_prefix("Language:") {
                if let Some(code) = language_name_to_code(rest) {
                    lang = code.to_string();
                }
            } else if let Some(rest) = text.strip_prefix("Downloads:") {
                let d = rest.trim();
                if !d.is_empty() {
                    downloads = Some(d.to_string());
                }
            } else if let Some(rest) = text.strip_prefix("Summary:") {
                let s = rest.trim();
                if !s.is_empty() {
                    summary_text = Some(s.to_string());
                }
            }
        }
    }

    let description = match (summary_text, downloads) {
        (Some(s), _) => s,
        (None, Some(d)) => format!(
            "Novela de dominio público gratuita ({d} descargas). {}",
            tags.join(" · ")
        )
        .trim()
        .to_string(),
        (None, None) => {
            if tags.is_empty() {
                "Novela de dominio público gratuita (Project Gutenberg).".into()
            } else {
                format!("Novela de dominio público gratuita. {}", tags.join(" · "))
            }
        }
    };

    Ok(Some(SeriesSummary {
        id: book_id.to_string(),
        source_id: "gutendex".into(),
        source_name: "Project Gutenberg".into(),
        title,
        alt_title: None,
        cover_url,
        description,
        kind: ContentKind::Novel,
        languages: vec![lang],
        status: Some("Completa".into()),
        author,
        tags,
        url: gutenberg_text_url(book_id),
        content_rating: ContentRating::Safe,
        is_adult: false,
        sources: Vec::new(),
    }))
}

async fn fetch_opds_search(
    client: &Client,
    params: &[(&str, &str)],
    timeout: Duration,
) -> Result<Vec<SeriesSummary>, String> {
    let mut req = client.get(GUTENBERG_OPDS_SEARCH).timeout(timeout);
    if !params.is_empty() {
        req = req.query(params);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format_reqwest_error("Error conectando con Project Gutenberg", &e))?;

    if !resp.status().is_success() {
        return Err(format!("Project Gutenberg respondió HTTP {}", resp.status()));
    }

    let xml = resp
        .text()
        .await
        .map_err(|e| format!("Error leyendo respuesta de Project Gutenberg: {e}"))?;

    parse_opds_search_feed(&xml)
}

async fn fetch_opds_book_detail(
    client: &Client,
    book_id: &str,
    timeout: Duration,
) -> Result<Option<SeriesSummary>, String> {
    if book_id.is_empty() || !book_id.bytes().all(|b| b.is_ascii_digit()) {
        return Err("ID de libro inválido para Project Gutenberg".into());
    }
    let url = format!("{GUTENBERG_BASE}/ebooks/{book_id}.opds");
    let resp = client
        .get(url)
        .timeout(timeout)
        .send()
        .await
        .map_err(|e| format_reqwest_error("Error cargando novela de Project Gutenberg", &e))?;

    if !resp.status().is_success() {
        return Err(format!("Project Gutenberg respondió HTTP {}", resp.status()));
    }

    let xml = resp
        .text()
        .await
        .map_err(|e| format!("Error leyendo ficha de Project Gutenberg: {e}"))?;

    parse_opds_book_feed(&xml, book_id)
}

pub async fn search(
    client: &Client,
    query: &str,
    languages: &[String],
) -> Result<Vec<SeriesSummary>, String> {
    let mut lang_codes = Vec::new();
    for l in languages {
        if l.starts_with("es") && !lang_codes.contains(&"es") {
            lang_codes.push("es");
        } else if l == "en" && !lang_codes.contains(&"en") {
            lang_codes.push("en");
        }
    }
    if lang_codes.is_empty() {
        lang_codes = vec!["es", "en"];
    }

    let trimmed_q = query.trim();
    let all_books = if trimmed_q.is_empty() {
        // Querying individual single-language endpoints (`/books/?languages=es`, `en`) hits
        // Cloudflare edge cache (~250ms), whereas combined `languages=es,en` bypasses cache
        // and frequently returns HTTP 503 or times out.
        let mut last_err: Option<String> = None;

        let combined = if lang_codes.len() == 2 {
            let params_a = [("languages", lang_codes[0])];
            let params_b = [("languages", lang_codes[1])];
            let (res_a, res_b) = tokio::join!(
                fetch_books_page(client, &params_a, Duration::from_secs(8)),
                fetch_books_page(client, &params_b, Duration::from_secs(8)),
            );
            let items_a = match res_a {
                Ok(items) => items,
                Err(e) => {
                    last_err = Some(e);
                    Vec::new()
                }
            };
            let items_b = match res_b {
                Ok(items) => items,
                Err(e) => {
                    last_err = Some(e);
                    Vec::new()
                }
            };
            interleave_unique(items_a, items_b)
        } else {
            match fetch_books_page(client, &[("languages", lang_codes[0])], Duration::from_secs(8))
                .await
            {
                Ok(items) => items,
                Err(e) => {
                    last_err = Some(e);
                    Vec::new()
                }
            }
        };

        if combined.is_empty() {
            // Fallback to Project Gutenberg's official OPDS catalog (popular downloads).
            match fetch_opds_search(
                client,
                &[("sort_order", "downloads")],
                Duration::from_secs(12),
            )
            .await
            {
                Ok(items) if !items.is_empty() => items,
                Ok(_) => match fetch_books_page(client, &[], Duration::from_secs(8)).await {
                    Ok(items) => items,
                    Err(fallback_err) => return Err(last_err.unwrap_or(fallback_err)),
                },
                Err(opds_err) => match fetch_books_page(client, &[], Duration::from_secs(8)).await {
                    Ok(items) => items,
                    Err(_) => return Err(last_err.unwrap_or(opds_err)),
                },
            }
        } else {
            combined
        }
    } else {
        // Gutendex `?search=` bypasses Cloudflare cache and frequently hangs or returns 503.
        // Use Project Gutenberg's official OPDS search directly (~0.5–1.2s), falling back to
        // Gutendex only if OPDS fails.
        match fetch_opds_search(client, &[("query", trimmed_q)], Duration::from_secs(12)).await {
            Ok(items) => items,
            Err(opds_err) => {
                match fetch_books_page(client, &[("search", trimmed_q)], Duration::from_secs(10))
                    .await
                {
                    Ok(items) => items,
                    Err(_) => return Err(opds_err),
                }
            }
        }
    };

    let filtered: Vec<SeriesSummary> = all_books
        .iter()
        .filter(|b| {
            b.languages
                .iter()
                .any(|bl| lang_codes.iter().any(|lc| bl.eq_ignore_ascii_case(lc)))
        })
        .take(20)
        .cloned()
        .collect();

    let books = if filtered.is_empty() {
        all_books.into_iter().take(20).collect()
    } else {
        filtered
    };

    Ok(books)
}

pub async fn get_series_detail(client: &Client, book_id: &str) -> Result<SeriesDetail, String> {
    // Prefer Project Gutenberg's official OPDS endpoint (~0.5–1s) over Gutendex which often
    // times out or returns 503 on uncached book lookups.
    let mut summary = match fetch_opds_book_detail(client, book_id, Duration::from_secs(10)).await {
        Ok(Some(item)) => Some(item),
        _ => None,
    };

    if summary.is_none() {
        summary = match fetch_books_page(client, &[("ids", book_id)], Duration::from_secs(8)).await {
            Ok(mut items) if !items.is_empty() => Some(items.remove(0)),
            _ => None,
        };
    }

    if summary.is_none() {
        let resp = client
            .get(format!("{GUTENDEX_API}{book_id}/"))
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format_reqwest_error("Error cargando novela de Project Gutenberg", &e))?;

        if !resp.status().is_success() {
            return Err(format!("Project Gutenberg respondió HTTP {}", resp.status()));
        }

        let json: Value = resp
            .json()
            .await
            .map_err(|e| format!("JSON inválido de Gutendex: {e}"))?;

        summary = parse_book(&json);
    }

    let summary = summary
        .ok_or_else(|| "La novela no tiene un formato de texto directo disponible.".to_string())?;

    let lang = summary
        .languages
        .first()
        .cloned()
        .unwrap_or_else(|| "en".into());

    let chapters = vec![ChapterSummary {
        id: summary.url.clone(),
        source_id: "gutendex".into(),
        source_name: "Project Gutenberg".into(),
        series_id: summary.id.clone(),
        title: format!("Texto completo — {}", summary.title),
        chapter_number: Some("1".into()),
        volume: None,
        language: lang,
        scanlation_group: Some("Project Gutenberg".into()),
        published_at: None,
        url: summary.url.clone(),
        external_url: None,
    }];

    Ok(SeriesDetail {
        summary,
        chapters,
        source_errors: Vec::new(),
    })
}

pub async fn get_chapter_content(
    client: &Client,
    text_url: &str,
    title: &str,
) -> Result<ChapterContent, String> {
    let resp = client
        .get(text_url)
        .send()
        .await
        .map_err(|e| format_reqwest_error("Error descargando novela", &e))?;

    if !resp.status().is_success() {
        return Err(format!("Servidor de texto respondió HTTP {}", resp.status()));
    }

    let raw = resp
        .text()
        .await
        .map_err(|e| format!("Error leyendo texto de novela: {e}"))?;

    let paragraphs = if raw.trim_start().starts_with('<') {
        extract_html_paragraphs(&raw)
    } else {
        clean_gutenberg_text(&raw)
    };

    Ok(ChapterContent::Text {
        title: title.to_string(),
        paragraphs,
        prev_url: None,
        next_url: None,
    })
}

fn clean_gutenberg_text(raw: &str) -> Vec<String> {
    let normalized = raw.replace("\r\n", "\n");
    let start_idx = normalized
        .find("*** START OF")
        .and_then(|i| normalized[i..].find('\n').map(|nl| i + nl + 1))
        .unwrap_or(0);
    let end_idx = normalized
        .find("*** END OF")
        .unwrap_or(normalized.len());

    let body = if end_idx > start_idx {
        &normalized[start_idx..end_idx]
    } else {
        &normalized
    };

    body.split("\n\n")
        .map(|block| {
            block
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .collect::<Vec<_>>()
                .join(" ")
        })
        .filter(|p| p.len() > 2)
        .take(2500)
        .collect()
}

fn extract_html_paragraphs(html: &str) -> Vec<String> {
    use scraper::{Html, Selector};
    let doc = Html::parse_document(html);
    let sel = Selector::parse("p, h1, h2, h3").unwrap();
    doc.select(&sel)
        .map(|el| el.text().collect::<Vec<_>>().join(" ").trim().to_string())
        .filter(|t| t.len() > 2)
        .take(2500)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_results_array_and_interleaves_unique_books() {
        let es = parse_results_array(&json!({
            "results": [
                {
                    "id": 2000,
                    "title": "Don Quijote",
                    "languages": ["es"],
                    "formats": { "text/plain; charset=utf-8": "https://example.com/2000.txt" }
                },
                {
                    "id": 99,
                    "title": "Shared Book",
                    "languages": ["es", "en"],
                    "formats": { "text/plain": "https://example.com/99.txt" }
                }
            ]
        }));
        let en = parse_results_array(&json!({
            "results": [
                {
                    "id": 1342,
                    "title": "Pride and Prejudice",
                    "languages": ["en"],
                    "formats": { "text/plain; charset=utf-8": "https://example.com/1342.txt" }
                },
                {
                    "id": 99,
                    "title": "Shared Book",
                    "languages": ["es", "en"],
                    "formats": { "text/plain": "https://example.com/99.txt" }
                }
            ]
        }));

        let merged = interleave_unique(es, en);
        let ids: Vec<&str> = merged.iter().map(|b| b.id.as_str()).collect();
        assert_eq!(ids, vec!["2000", "1342", "99"]);
    }

    #[test]
    fn parses_opds_search_feed_and_skips_non_book_entries() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>https://www.gutenberg.org/ebooks/2000.opds</id>
    <title>Don Quijote (Spanish)</title>
    <content type="text">Miguel de Cervantes Saavedra</content>
    <link rel="subsection" href="/ebooks/2000.opds"/>
  </entry>
  <entry>
    <id>https://www.gutenberg.org/ebooks/84.opds</id>
    <title>Frankenstein; Or, The Modern Prometheus</title>
    <content type="text">Mary Wollstonecraft Shelley</content>
  </entry>
  <entry>
    <id>https://www.gutenberg.org/ebooks/author/505.opds</id>
    <title>More by Author</title>
  </entry>
</feed>"#;

        let books = parse_opds_search_feed(xml).expect("valid OPDS XML");
        assert_eq!(books.len(), 2);
        assert_eq!(books[0].id, "2000");
        assert_eq!(books[0].title, "Don Quijote");
        assert_eq!(books[0].languages, vec!["es"]);
        assert_eq!(books[0].author.as_deref(), Some("Miguel de Cervantes Saavedra"));
        assert_eq!(books[0].url, "https://www.gutenberg.org/ebooks/2000.txt.utf-8");
        assert_eq!(books[1].id, "84");
        assert_eq!(books[1].languages, vec!["en"]);
    }

    #[test]
    fn parses_opds_book_detail_feed() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>Don Quijote</title>
    <author><name>Cervantes Saavedra, Miguel de</name></author>
    <category scheme="http://purl.org/dc/terms/LCSH" term="Picaresque literature"/>
    <category scheme="http://purl.org/dc/terms/LCSH" term="Romances"/>
    <link rel="http://opds-spec.org/image" href="https://www.gutenberg.org/cache/epub/2000/pg2000.cover.medium.jpg"/>
    <content type="xhtml">
      <div xmlns="http://www.w3.org/1999/xhtml">
        <p>Summary: A classic Spanish novel.</p>
        <p>Downloads: 4894</p>
        <p>Language: Spanish</p>
      </div>
    </content>
  </entry>
</feed>"#;

        let book = parse_opds_book_feed(xml, "2000")
            .expect("valid detail XML")
            .expect("entry present");
        assert_eq!(book.id, "2000");
        assert_eq!(book.title, "Don Quijote");
        assert_eq!(book.languages, vec!["es"]);
        assert_eq!(book.author.as_deref(), Some("Cervantes Saavedra, Miguel de"));
        assert_eq!(book.tags, vec!["Picaresque literature", "Romances"]);
        assert_eq!(book.description, "A classic Spanish novel.");
    }
}
