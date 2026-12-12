use crate::models::{
    ChapterContent, ChapterSummary, ContentKind, ContentRating, SeriesDetail, SeriesSummary,
};
use reqwest::Client;
use serde_json::Value;

const GUTENDEX_API: &str = "https://gutendex.com/books";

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
    let mut params = vec![("languages", lang_codes.join(","))];
    if !trimmed_q.is_empty() {
        params.push(("search", trimmed_q.to_string()));
    }

    let req_timeout = if trimmed_q.is_empty() {
        std::time::Duration::from_secs(8)
    } else {
        std::time::Duration::from_secs(15)
    };

    let primary_resp = client
        .get(GUTENDEX_API)
        .query(&params)
        .timeout(req_timeout)
        .send()
        .await;

    let resp = match primary_resp {
        Ok(r) if r.status().is_success() => r,
        _ if trimmed_q.is_empty() => {
            // Gutendex's filtered `/books?languages=...` endpoint frequently times out under load,
            // whereas the unfiltered `/books` endpoint is edge-cached and fast.
            let fallback = client
                .get(GUTENDEX_API)
                .timeout(std::time::Duration::from_secs(10))
                .send()
                .await
                .map_err(|e| format!("Error conectando con Gutendex: {e}"))?;
            if !fallback.status().is_success() {
                return Err(format!("Gutendex respondió HTTP {}", fallback.status()));
            }
            fallback
        }
        Ok(r) => return Err(format!("Gutendex respondió HTTP {}", r.status())),
        Err(e) => return Err(format!("Error conectando con Gutendex: {e}")),
    };

    let json: Value = resp
        .json()
        .await
        .map_err(|e| format!("Error leyendo JSON de Gutendex: {e}"))?;

    let all_books: Vec<SeriesSummary> = json
        .get("results")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(parse_book).collect())
        .unwrap_or_default();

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
    let resp = client
        .get(format!("{GUTENDEX_API}/{book_id}"))
        .send()
        .await
        .map_err(|e| format!("Error cargando novela de Gutendex: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Gutendex respondió HTTP {}", resp.status()));
    }

    let json: Value = resp
        .json()
        .await
        .map_err(|e| format!("JSON inválido de Gutendex: {e}"))?;

    let summary = parse_book(&json)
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
        .map_err(|e| format!("Error descargando novela: {e}"))?;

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
