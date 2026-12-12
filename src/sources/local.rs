use crate::models::{
    ChapterContent, ChapterSummary, ContentKind, ContentRating, ImagePage, SeriesDetail,
    SeriesSummary,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use scraper::{Html, Selector};
use std::cmp::Ordering;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use zip::ZipArchive;

/// Natural numeric comparison so `2.jpg` sorts before `10.jpg`.
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let mut ai = a.chars().peekable();
    let mut bi = b.chars().peekable();

    loop {
        match (ai.peek(), bi.peek()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(&ac), Some(&bc)) if ac.is_ascii_digit() && bc.is_ascii_digit() => {
                let mut an = String::new();
                while let Some(&c) = ai.peek() {
                    if c.is_ascii_digit() {
                        an.push(c);
                        ai.next();
                    } else {
                        break;
                    }
                }
                let mut bn = String::new();
                while let Some(&c) = bi.peek() {
                    if c.is_ascii_digit() {
                        bn.push(c);
                        bi.next();
                    } else {
                        break;
                    }
                }
                let a_val = an.trim_start_matches('0');
                let b_val = bn.trim_start_matches('0');
                let ord = a_val
                    .len()
                    .cmp(&b_val.len())
                    .then_with(|| a_val.cmp(b_val))
                    .then_with(|| an.len().cmp(&bn.len()));
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (Some(&ac), Some(&bc)) => {
                let ord = ac.to_lowercase().cmp(bc.to_lowercase());
                if ord != Ordering::Equal {
                    return ord;
                }
                ai.next();
                bi.next();
            }
        }
    }
}

fn infer_local_meta(name: &str, default_kind: ContentKind) -> (ContentKind, ContentRating, bool) {
    let lower = name.to_lowercase();
    let is_adult = lower.contains("+18")
        || lower.contains("18+")
        || lower.contains("[nsfw]")
        || lower.contains("(nsfw)")
        || lower.contains("[adult]")
        || lower.contains("[hentai]");
    let rating = if is_adult {
        ContentRating::Erotica
    } else {
        ContentRating::Safe
    };
    let kind = if lower.contains("manhwa") || lower.contains("webtoon") || lower.contains("manhua") {
        ContentKind::Manhwa
    } else if lower.contains("novela") || lower.contains("novel") {
        ContentKind::Novel
    } else {
        default_kind
    };
    (kind, rating, is_adult)
}

fn extract_local_html_paragraphs(raw: &str) -> Vec<String> {
    let doc = Html::parse_document(raw);
    let sel = Selector::parse("p, h1, h2, h3, h4, li").unwrap();
    let paragraphs: Vec<String> = doc
        .select(&sel)
        .map(|el| {
            el.text()
                .collect::<Vec<_>>()
                .join(" ")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        })
        .filter(|t| !t.is_empty())
        .collect();
    if !paragraphs.is_empty() {
        return paragraphs;
    }
    doc.root_element()
        .text()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect()
}

fn is_image_ext(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_lowercase())
            .as_deref(),
        Some("jpg" | "jpeg" | "png" | "webp" | "gif")
    )
}

fn mime_for_name(name: &str) -> &'static str {
    let lower = name.to_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else {
        "image/jpeg"
    }
}

pub fn scan_local_folders(folders: &[String], query: &str) -> Vec<SeriesSummary> {
    let q = query.trim().to_lowercase();
    let mut results = Vec::new();

    for folder in folders {
        let root = PathBuf::from(folder);
        if !root.exists() {
            continue;
        }
        let Ok(entries) = fs::read_dir(&root) else {
            continue;
        };

        for entry in entries.flatten() {
            let path = entry.path();
            let name = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Sin título")
                .to_string();

            if !q.is_empty() && !name.to_lowercase().contains(&q) {
                continue;
            }

            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_lowercase());

            let kind = if path.is_dir() {
                let has_imgs = fs::read_dir(&path)
                    .ok()
                    .map(|rd| rd.flatten().any(|e| is_image_ext(&e.path())))
                    .unwrap_or(false);
                if !has_imgs {
                    continue;
                }
                ContentKind::Manga
            } else if matches!(ext.as_deref(), Some("cbz" | "zip")) {
                ContentKind::Manga
            } else if matches!(ext.as_deref(), Some("txt" | "md" | "html" | "htm")) {
                ContentKind::Novel
            } else {
                continue;
            };

            let (kind, content_rating, is_adult) = infer_local_meta(&name, kind);
            let full_path = path.to_string_lossy().to_string();
            results.push(SeriesSummary {
                id: full_path.clone(),
                source_id: "local".into(),
                source_name: "Biblioteca Local".into(),
                title: name,
                alt_title: None,
                cover_url: None,
                description: format!("Archivo/carpeta local: {full_path}"),
                kind,
                languages: vec!["local".into()],
                status: Some("Local".into()),
                author: None,
                tags: vec!["Local".into()],
                url: full_path,
                content_rating,
                is_adult,
                sources: Vec::new(),
            });
        }
    }

    results
}

pub fn get_local_detail(path_str: &str) -> Result<SeriesDetail, String> {
    let path = PathBuf::from(path_str);
    if !path.exists() {
        return Err(format!("No existe la ruta local: {path_str}"));
    }

    let title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Local")
        .to_string();

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_lowercase());

    let base_kind = if matches!(ext.as_deref(), Some("txt" | "md" | "html" | "htm")) {
        ContentKind::Novel
    } else {
        ContentKind::Manga
    };
    let (kind, content_rating, is_adult) = infer_local_meta(&title, base_kind);

    let summary = SeriesSummary {
        id: path_str.to_string(),
        source_id: "local".into(),
        source_name: "Biblioteca Local".into(),
        title: title.clone(),
        alt_title: None,
        cover_url: None,
        description: format!("Ubicación local: {path_str}"),
        kind,
        languages: vec!["local".into()],
        status: Some("Local".into()),
        author: None,
        tags: vec!["Local".into()],
        url: path_str.to_string(),
        content_rating,
        is_adult,
        sources: Vec::new(),
    };

    let chapters = vec![ChapterSummary {
        id: path_str.to_string(),
        source_id: "local".into(),
        source_name: "Biblioteca Local".into(),
        series_id: path_str.to_string(),
        title,
        chapter_number: Some("1".into()),
        volume: None,
        language: "local".into(),
        scanlation_group: Some("Disco local".into()),
        published_at: None,
        url: path_str.to_string(),
        external_url: None,
    }];

    Ok(SeriesDetail {
        summary,
        chapters,
        source_errors: Vec::new(),
    })
}

pub fn read_local_chapter(path_str: &str, title: &str) -> Result<ChapterContent, String> {
    let path = PathBuf::from(path_str);
    if !path.exists() {
        return Err(format!("Archivo no encontrado: {path_str}"));
    }

    if path.is_dir() {
        let mut imgs: Vec<PathBuf> = fs::read_dir(&path)
            .map_err(|e| format!("Error leyendo carpeta: {e}"))?
            .flatten()
            .map(|e| e.path())
            .filter(|p| is_image_ext(p))
            .collect();
        imgs.sort_by(|a, b| {
            natural_cmp(
                &a.file_name().unwrap_or_default().to_string_lossy(),
                &b.file_name().unwrap_or_default().to_string_lossy(),
            )
        });

        let mut pages = Vec::new();
        for (idx, img_path) in imgs.iter().enumerate() {
            if let Ok(bytes) = fs::read(img_path) {
                let mime = mime_for_name(&img_path.to_string_lossy());
                pages.push(ImagePage {
                    index: idx + 1,
                    url: format!("data:{mime};base64,{}", STANDARD.encode(bytes)),
                    referer: None,
                });
            }
        }
        return Ok(ChapterContent::Images {
            title: title.to_string(),
            pages,
            default_mode: "webtoon".into(),
        });
    }

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_lowercase());

    if matches!(ext.as_deref(), Some("cbz" | "zip")) {
        let file = File::open(&path).map_err(|e| format!("Error abriendo CBZ: {e}"))?;
        let mut archive = ZipArchive::new(file).map_err(|e| format!("CBZ inválido: {e}"))?;
        let mut names = Vec::new();
        for i in 0..archive.len() {
            if let Ok(entry) = archive.by_index(i) {
                let n = entry.name().to_string();
                if is_image_ext(Path::new(&n)) {
                    names.push(n);
                }
            }
        }
        names.sort_by(|a, b| natural_cmp(a, b));

        let mut pages = Vec::new();
        for (idx, name) in names.iter().enumerate() {
            if let Ok(mut entry) = archive.by_name(name) {
                let mut buf = Vec::new();
                if entry.read_to_end(&mut buf).is_ok() {
                    let mime = mime_for_name(name);
                    pages.push(ImagePage {
                        index: idx + 1,
                        url: format!("data:{mime};base64,{}", STANDARD.encode(buf)),
                        referer: None,
                    });
                }
            }
        }

        return Ok(ChapterContent::Images {
            title: title.to_string(),
            pages,
            default_mode: "webtoon".into(),
        });
    }

    let text = fs::read_to_string(&path).map_err(|e| format!("Error leyendo novela local: {e}"))?;
    let is_html = matches!(ext.as_deref(), Some("html" | "htm"))
        || text.trim_start().starts_with('<');
    let paragraphs = if is_html {
        extract_local_html_paragraphs(&text)
    } else {
        text.replace("\r\n", "\n")
            .split("\n\n")
            .map(|b| b.trim().to_string())
            .filter(|b| !b.is_empty())
            .collect()
    };

    Ok(ChapterContent::Text {
        title: title.to_string(),
        paragraphs,
        prev_url: None,
        next_url: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_natural_sort_orders_numeric_filenames() {
        let mut names = vec!["10.jpg", "2.jpg", "1.jpg", "20.jpg", "3.jpg"];
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(names, vec!["1.jpg", "2.jpg", "3.jpg", "10.jpg", "20.jpg"]);
    }

    #[test]
    fn test_extract_local_html_strips_tags() {
        let html = "<html><body><h1>Capítulo 1</h1><p>Hola <b>mundo</b>.</p><script>bad()</script></body></html>";
        let paras = extract_local_html_paragraphs(html);
        assert_eq!(paras, vec!["Capítulo 1", "Hola mundo ."]);
    }

    #[test]
    fn test_infer_local_meta_detects_adult_and_manhwa() {
        let (kind, rating, is_adult) = infer_local_meta("Mi Serie [Manhwa] [+18]", ContentKind::Manga);
        assert_eq!(kind, ContentKind::Manhwa);
        assert_eq!(rating, ContentRating::Erotica);
        assert!(is_adult);
    }
}
