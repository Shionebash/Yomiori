use crate::models::{
    ChapterContent, ChapterSummary, ContentKind, ContentRating, SeriesDetail, SeriesSummary,
};
use reqwest::Client;
use serde_json::Value;
use std::collections::HashSet;
use std::error::Error as _;
use std::time::Duration;

const GUTENDEX_API: &str = "https://gutendex.com/books/";

fn format_reqwest_error(context: &str, err: &reqwest::Error) -> String {
    if err.is_timeout() {
        return format!("{context}: tiempo de espera agotado (Gutendex no respondió a tiempo)");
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
                fetch_books_page(client, &params_a, Duration::from_secs(10)),
                fetch_books_page(client, &params_b, Duration::from_secs(10)),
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
            match fetch_books_page(client, &[("languages", lang_codes[0])], Duration::from_secs(10)).await {
                Ok(items) => items,
                Err(e) => {
                    last_err = Some(e);
                    Vec::new()
                }
            }
        };

        if combined.is_empty() {
            // Fallback to the unfiltered `/books/` endpoint (also edge-cached).
            match fetch_books_page(client, &[], Duration::from_secs(10)).await {
                Ok(items) => items,
                Err(fallback_err) => {
                    return Err(last_err.unwrap_or(fallback_err));
                }
            }
        } else {
            combined
        }
    } else {
        // Combining `languages` + `search` bypasses cache and often hangs on Gutendex;
        // query `?search=` directly and filter by language locally below.
        fetch_books_page(client, &[("search", trimmed_q)], Duration::from_secs(15)).await?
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
    // Prefer `/books/?ids={id}` which is much more reliable than `/books/{id}/` under load.
    let mut summary = match fetch_books_page(client, &[("ids", book_id)], Duration::from_secs(10)).await {
        Ok(mut items) if !items.is_empty() => Some(items.remove(0)),
        _ => None,
    };

    if summary.is_none() {
        let resp = client
            .get(format!("{GUTENDEX_API}{book_id}/"))
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| format_reqwest_error("Error cargando novela de Gutendex", &e))?;

        if !resp.status().is_success() {
            return Err(format!("Gutendex respondió HTTP {}", resp.status()));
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
}
