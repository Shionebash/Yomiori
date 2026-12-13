use crate::models::{ChapterContent, ChapterSummary, DownloadedChapter, ImagePage, SeriesSummary};
use crate::{has_image_magic, is_safe_proxy_url, MAX_PROXY_IMAGE_BYTES};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum OfflineChapterFile {
    Images {
        title: String,
        files: Vec<String>,
        default_mode: String,
    },
    Text {
        title: String,
        paragraphs: Vec<String>,
        prev_url: Option<String>,
        next_url: Option<String>,
    },
}

/// Deterministic FNV-1a 64-bit hash formatted as 16 lowercase hex chars.
pub fn stable_hash_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in input.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

pub fn series_download_key(series: &SeriesSummary) -> String {
    format!(
        "s_{}",
        stable_hash_hex(&format!("{}::{}", series.source_id, series.id))
    )
}

pub fn chapter_download_key(source_id: &str, chapter_id: &str) -> String {
    format!(
        "c_{}",
        stable_hash_hex(&format!("{source_id}::{chapter_id}"))
    )
}

pub fn is_safe_segment(seg: &str) -> bool {
    !seg.is_empty()
        && seg.len() <= 64
        && seg != "."
        && seg != ".."
        && seg
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.')
}

/// Resolve a relative offline path like `s_abc123/c_def456/p0001.jpg`,
/// `s_abc123/cover.jpg`, or `s_abc123/c_def456/motion/p001_bg.webp`
/// strictly inside `downloads_root`.
pub fn resolve_offline_asset(downloads_root: &Path, rel_path: &str) -> Option<PathBuf> {
    let parts: Vec<&str> = rel_path.split('/').filter(|s| !s.is_empty()).collect();
    let valid_depth = match parts.len() {
        2 | 3 => true,
        4 => parts[2] == "motion",
        _ => false,
    };
    if !valid_depth {
        return None;
    }
    if !parts.iter().all(|seg| is_safe_segment(seg)) {
        return None;
    }
    let mut path = downloads_root.to_path_buf();
    for seg in parts {
        path.push(seg);
    }
    Some(path)
}

pub fn mime_from_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        _ => "image/jpeg",
    }
}

fn ext_from_content_type_or_bytes(ctype: &str, bytes: &[u8]) -> &'static str {
    let lower = ctype.to_ascii_lowercase();
    if lower.contains("png") || bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if lower.contains("webp")
        || (bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP")
    {
        "webp"
    } else if lower.contains("gif") || bytes.starts_with(b"GIF8") {
        "gif"
    } else {
        "jpg"
    }
}

async fn fetch_image_bytes(
    client: &Client,
    url: &str,
    referer: Option<&str>,
) -> Result<(Vec<u8>, &'static str), String> {
    if let Some(rest) = url.strip_prefix("data:") {
        let (meta, b64) = rest
            .split_once(",")
            .ok_or_else(|| "Imagen data URL inválida".to_string())?;
        let bytes = STANDARD
            .decode(b64)
            .map_err(|e| format!("Error decodificando imagen local: {e}"))?;
        let ext = ext_from_content_type_or_bytes(meta, &bytes);
        return Ok((bytes, ext));
    }

    let safe = is_safe_proxy_url(url).map_err(|e| e.to_string())?;
    let mut req = client.get(safe);
    if let Some(r) = referer {
        if !r.is_empty() && is_safe_proxy_url(r).is_ok() {
            req = req.header("Referer", r);
        }
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Error descargando imagen: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {} descargando imagen", resp.status()));
    }
    if let Some(len) = resp.content_length() {
        if len as usize > MAX_PROXY_IMAGE_BYTES {
            return Err("Imagen demasiado grande".to_string());
        }
    }
    let ctype = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Error leyendo imagen: {e}"))?
        .to_vec();
    if bytes.len() > MAX_PROXY_IMAGE_BYTES {
        return Err("Imagen demasiado grande".to_string());
    }
    let is_img = ctype.to_ascii_lowercase().starts_with("image/") || has_image_magic(&bytes);
    if !is_img {
        return Err("Respuesta recibida no es una imagen válida".to_string());
    }
    let ext = ext_from_content_type_or_bytes(&ctype, &bytes);
    Ok((bytes, ext))
}

pub fn has_motion_timeline(downloads_root: &Path, entry: &DownloadedChapter) -> bool {
    resolve_offline_asset(
        downloads_root,
        &format!("{}/motion/timeline.json", entry.rel_dir),
    )
    .map(|p| p.exists())
    .unwrap_or(false)
}

pub fn resolve_chapter_dir(downloads_root: &Path, entry: &DownloadedChapter) -> Option<PathBuf> {
    resolve_offline_asset(downloads_root, &entry.rel_dir)
}

pub fn load_offline_default_mode(
    downloads_root: &Path,
    entry: &DownloadedChapter,
) -> Option<String> {
    let content_path =
        resolve_offline_asset(downloads_root, &format!("{}/content.json", entry.rel_dir))?;
    let raw = fs::read_to_string(content_path).ok()?;
    let parsed: OfflineChapterFile = serde_json::from_str(&raw).ok()?;
    match parsed {
        OfflineChapterFile::Images { default_mode, .. } => Some(default_mode),
        OfflineChapterFile::Text { .. } => None,
    }
}

pub fn select_analyzer_mode(
    downloads_root: &Path,
    entry: &DownloadedChapter,
) -> Result<&'static str, String> {
    use crate::models::ContentKind;
    if entry.content_type != "images" || entry.series.kind == ContentKind::Novel {
        return Err(
            "El Modo Cine solo está disponible para manga y manhwa (capítulos con imágenes)."
                .to_string(),
        );
    }
    let mode = match entry.series.kind {
        ContentKind::Manhwa => "webtoon",
        ContentKind::Manga => "manga",
        ContentKind::Mixed => {
            let default_mode = load_offline_default_mode(downloads_root, entry)
                .unwrap_or_default()
                .to_ascii_lowercase();
            if default_mode == "webtoon" {
                "webtoon"
            } else {
                "manga"
            }
        }
        ContentKind::Novel => unreachable!(),
    };
    Ok(mode)
}

fn find_sidecar_executable() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let exe_name = "yomiori-motion-analyzer.exe";
    #[cfg(not(target_os = "windows"))]
    let exe_name = "yomiori-motion-analyzer";

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join(exe_name));
            // macOS .app bundle: Contents/MacOS/<app> -> Contents/Resources/
            if let Some(contents_dir) = parent.parent() {
                candidates.push(contents_dir.join("Resources").join(exe_name));
            }
        }
    }

    candidates.into_iter().find(|candidate| candidate.is_file())
}

pub fn resolve_analyzer_command(mode: &str) -> Option<(PathBuf, Vec<String>)> {
    // 1. Prefer bundled standalone sidecar binary (end-user installations)
    if let Some(sidecar) = find_sidecar_executable() {
        return Some((sidecar, vec!["--mode".to_string(), mode.to_string()]));
    }

    // 2. Fallback to local Python script + .venv (development workflow)
    let script_name = if mode == "manga" {
        "analyze_manga.py"
    } else {
        "analyze_chapter.py"
    };

    let mut base_dirs: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        base_dirs.push(cwd);
    }
    base_dirs.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")));
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            base_dirs.push(parent.to_path_buf());
        }
    }

    for base in base_dirs {
        let script = base
            .join("scripts")
            .join("motion_analyzer")
            .join(script_name);
        if script.exists() {
            let venv_win = base
                .join("scripts")
                .join("motion_analyzer")
                .join(".venv")
                .join("Scripts")
                .join("python.exe");
            if venv_win.exists() {
                return Some((
                    venv_win,
                    vec!["-u".to_string(), script.to_string_lossy().into_owned()],
                ));
            }
            let venv_unix = base
                .join("scripts")
                .join("motion_analyzer")
                .join(".venv")
                .join("bin")
                .join("python");
            if venv_unix.exists() {
                return Some((
                    venv_unix,
                    vec!["-u".to_string(), script.to_string_lossy().into_owned()],
                ));
            }
            #[cfg(target_os = "windows")]
            let fallback_py = PathBuf::from("python");
            #[cfg(not(target_os = "windows"))]
            let fallback_py = PathBuf::from("python3");
            return Some((
                fallback_py,
                vec!["-u".to_string(), script.to_string_lossy().into_owned()],
            ));
        }
    }
    None
}

pub fn load_motion_timeline(
    downloads_root: &Path,
    entry: &DownloadedChapter,
) -> Option<serde_json::Value> {
    let tl_path = resolve_offline_asset(
        downloads_root,
        &format!("{}/motion/timeline.json", entry.rel_dir),
    )?;
    let raw = fs::read_to_string(tl_path).ok()?;
    let mut val: serde_json::Value = serde_json::from_str(&raw).ok()?;
    if let Some(obj) = val.as_object_mut() {
        obj.insert(
            "offlineBase".to_string(),
            serde_json::Value::String(entry.rel_dir.clone()),
        );
    }
    Some(val)
}

pub fn load_offline_chapter(
    downloads_root: &Path,
    entry: &DownloadedChapter,
) -> Option<ChapterContent> {
    let content_path = resolve_offline_asset(downloads_root, &format!("{}/content.json", entry.rel_dir))?;
    let raw = fs::read_to_string(content_path).ok()?;
    let parsed: OfflineChapterFile = serde_json::from_str(&raw).ok()?;
    match parsed {
        OfflineChapterFile::Images {
            title,
            files,
            default_mode,
        } => {
            let pages = files
                .into_iter()
                .enumerate()
                .map(|(i, file)| ImagePage {
                    index: i + 1,
                    url: format!("offline://{}/{}", entry.rel_dir, file),
                    referer: None,
                })
                .collect();
            Some(ChapterContent::Images {
                title,
                pages,
                default_mode,
            })
        }
        OfflineChapterFile::Text {
            title,
            paragraphs,
            prev_url,
            next_url,
        } => Some(ChapterContent::Text {
            title,
            paragraphs,
            prev_url,
            next_url,
        }),
    }
}

pub async fn save_offline_chapter(
    client: &Client,
    downloads_root: &Path,
    mut series: SeriesSummary,
    chapter: &ChapterSummary,
    content: ChapterContent,
) -> Result<DownloadedChapter, String> {
    let s_key = series_download_key(&series);
    let c_key = chapter_download_key(&chapter.source_id, &chapter.id);
    let rel_dir = format!("{s_key}/{c_key}");
    let series_dir = downloads_root.join(&s_key);
    let chapter_dir = series_dir.join(&c_key);

    fs::create_dir_all(&chapter_dir)
        .map_err(|e| format!("No se pudo crear carpeta de descargas: {e}"))?;

    // Best-effort download of series cover for offline display
    if let Some(cover_url) = series.cover_url.clone() {
        if !cover_url.starts_with("offline://") {
            let existing_cover = ["jpg", "png", "webp", "gif"]
                .iter()
                .find(|ext| series_dir.join(format!("cover.{ext}")).exists())
                .copied();
            if let Some(ext) = existing_cover {
                series.cover_url = Some(format!("offline://{s_key}/cover.{ext}"));
            } else if let Ok((bytes, ext)) = fetch_image_bytes(client, &cover_url, Some(&series.url)).await {
                let cover_path = series_dir.join(format!("cover.{ext}"));
                if fs::write(&cover_path, &bytes).is_ok() {
                    series.cover_url = Some(format!("offline://{s_key}/cover.{ext}"));
                }
            }
        }
    }

    let mut total_bytes: u64 = 0;
    let (content_type, page_count, offline_file) = match content {
        ChapterContent::Images {
            title,
            pages,
            default_mode,
        } => {
            if pages.is_empty() {
                let _ = fs::remove_dir_all(&chapter_dir);
                return Err("El capítulo no contiene páginas para descargar.".to_string());
            }
            let mut files = Vec::with_capacity(pages.len());
            for (idx, page) in pages.iter().enumerate() {
                let (bytes, ext) =
                    fetch_image_bytes(client, &page.url, page.referer.as_deref()).await.map_err(
                        |e| {
                            let _ = fs::remove_dir_all(&chapter_dir);
                            format!("Falló la página {}: {e}", idx + 1)
                        },
                    )?;
                let filename = format!("p{:04}.{ext}", idx + 1);
                let out_path = chapter_dir.join(&filename);
                fs::write(&out_path, &bytes).map_err(|e| {
                    let _ = fs::remove_dir_all(&chapter_dir);
                    format!("Error guardando página {}: {e}", idx + 1)
                })?;
                total_bytes += bytes.len() as u64;
                files.push(filename);
            }
            let count = files.len();
            (
                "images".to_string(),
                count,
                OfflineChapterFile::Images {
                    title,
                    files,
                    default_mode,
                },
            )
        }
        ChapterContent::Text {
            title,
            paragraphs,
            prev_url,
            next_url,
        } => {
            let count = paragraphs.len();
            (
                "text".to_string(),
                count,
                OfflineChapterFile::Text {
                    title,
                    paragraphs,
                    prev_url,
                    next_url,
                },
            )
        }
    };

    let json = serde_json::to_string(&offline_file)
        .map_err(|e| format!("Error serializando capítulo offline: {e}"))?;
    total_bytes += json.len() as u64;
    fs::write(chapter_dir.join("content.json"), json.as_bytes())
        .map_err(|e| format!("Error escribiendo capítulo offline: {e}"))?;

    Ok(DownloadedChapter {
        series_key: s_key,
        series,
        chapter_id: chapter.id.clone(),
        chapter_title: chapter.title.clone(),
        chapter_url: chapter.url.clone(),
        source_id: chapter.source_id.clone(),
        source_name: chapter.source_name.clone(),
        language: chapter.language.clone(),
        content_type,
        page_count,
        size_bytes: total_bytes,
        downloaded_at: Utc::now().to_rfc3339(),
        rel_dir,
    })
}

pub fn delete_offline_chapter_dir(downloads_root: &Path, rel_dir: &str) {
    let parts: Vec<&str> = rel_dir.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() != 2 || !parts.iter().all(|s| is_safe_segment(s)) {
        return;
    }
    let ch_dir = downloads_root.join(parts[0]).join(parts[1]);
    if ch_dir.exists() {
        let _ = fs::remove_dir_all(&ch_dir);
    }
    let series_dir = downloads_root.join(parts[0]);
    if let Ok(mut entries) = fs::read_dir(&series_dir) {
        let has_chapters = entries.any(|e| {
            e.ok()
                .map(|en| en.file_type().map(|t| t.is_dir()).unwrap_or(false))
                .unwrap_or(false)
        });
        if !has_chapters {
            let _ = fs::remove_dir_all(&series_dir);
        }
    }
}

pub fn delete_offline_series_dir(downloads_root: &Path, series_key: &str) {
    if !is_safe_segment(series_key) {
        return;
    }
    let series_dir = downloads_root.join(series_key);
    if series_dir.exists() {
        let _ = fs::remove_dir_all(&series_dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_offline_asset_blocks_traversal() {
        let root = Path::new("/tmp/yomiori-dl");
        assert!(resolve_offline_asset(root, "s_1234/c_5678/p0001.jpg").is_some());
        assert!(resolve_offline_asset(root, "s_1234/cover.png").is_some());
        assert!(resolve_offline_asset(root, "s_1234/c_5678/motion/p001_bg.webp").is_some());
        assert!(resolve_offline_asset(root, "s_1234/c_5678/other/p001.webp").is_none());
        assert!(resolve_offline_asset(root, "s_1234/c_5678/motion/../secret.json").is_none());
        assert!(resolve_offline_asset(root, "../evil/p0001.jpg").is_none());
        assert!(resolve_offline_asset(root, "s_1234/../secret.json").is_none());
        assert!(resolve_offline_asset(root, "onlyone").is_none());
    }
}
