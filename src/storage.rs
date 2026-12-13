use crate::models::{
    AppSettings, AppStateData, CachedSourceLink, CustomSourceScript, DownloadedChapter,
    HistoryEntry, LibraryItem, NovelBookmark, NovelProgress, SeriesSourceRef, SeriesSummary,
};
use chrono::Utc;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use tokio::sync::RwLock;

pub struct AppStore {
    path: PathBuf,
    state: RwLock<AppStateData>,
}

fn series_matches(a: &SeriesSummary, b: &SeriesSummary) -> bool {
    if a.source_id == b.source_id && a.id == b.id {
        return true;
    }
    let a_has_b = a
        .sources
        .iter()
        .any(|s| s.source_id == b.source_id && s.series_id == b.id);
    if a_has_b {
        return true;
    }
    let b_has_a = b
        .sources
        .iter()
        .any(|s| s.source_id == a.source_id && s.series_id == a.id);
    if b_has_a {
        return true;
    }
    a.sources.iter().any(|sa| {
        b.sources
            .iter()
            .any(|sb| sa.source_id == sb.source_id && sa.series_id == sb.series_id)
    })
}

impl AppStore {
    pub fn load_default() -> Self {
        let base = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
        let new_path = base.join("Yomiori").join("yomiori_state.json");
        if !new_path.exists() {
            let legacy_path = base.join("TomoReader").join("tomo_state.json");
            if legacy_path.exists() {
                if let Ok(raw) = fs::read_to_string(&legacy_path) {
                    if let Ok(data) = serde_json::from_str::<AppStateData>(&raw) {
                        return Self {
                            path: new_path,
                            state: RwLock::new(data),
                        };
                    }
                }
            }
        }
        Self::load_from_path(new_path)
    }

    pub fn load_from_path(path: PathBuf) -> Self {
        let data = if path.exists() {
            match fs::read_to_string(&path) {
                Ok(raw) => match serde_json::from_str::<AppStateData>(&raw) {
                    Ok(parsed) => parsed,
                    Err(err) => {
                        Self::backup_corrupt_file(&path);
                        eprintln!(
                            "[storage] Failed to parse state file ({err}); backed up and reset to defaults."
                        );
                        AppStateData::default()
                    }
                },
                Err(err) => {
                    eprintln!("[storage] Failed to read state file ({err}); using defaults.");
                    AppStateData::default()
                }
            }
        } else {
            AppStateData::default()
        };
        Self {
            path,
            state: RwLock::new(data),
        }
    }

    fn backup_corrupt_file(path: &Path) {
        let ts = Utc::now().format("%Y%m%d%H%M%S");
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("state.json");
        let backup = path.with_file_name(format!("{file_name}.corrupt.{ts}.bak"));
        if let Err(err) = fs::copy(path, &backup) {
            eprintln!("[storage] Failed to back up corrupt state to {:?}: {err}", backup);
        }
    }

    async fn persist_locked(&self, data: &AppStateData) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create data dir: {e}"))?;
        }
        let json = serde_json::to_string_pretty(data)
            .map_err(|e| format!("Failed to serialize state: {e}"))?;
        let tmp_path = self.path.with_extension("json.tmp");
        {
            let mut file = File::create(&tmp_path)
                .map_err(|e| format!("Failed to create temp state file: {e}"))?;
            file.write_all(json.as_bytes())
                .map_err(|e| format!("Failed to write temp state file: {e}"))?;
            file.sync_all()
                .map_err(|e| format!("Failed to sync temp state file: {e}"))?;
        }
        if let Err(err) = fs::rename(&tmp_path, &self.path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Failed to commit state file atomically: {err}"));
        }
        Ok(())
    }

    pub fn downloads_root(&self) -> PathBuf {
        self.path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join("downloads")
    }

    pub async fn get_state(&self) -> AppStateData {
        self.state.read().await.clone()
    }

    pub async fn upsert_download(
        &self,
        item: DownloadedChapter,
    ) -> Result<DownloadedChapter, String> {
        let mut guard = self.state.write().await;
        if let Some(existing) = guard
            .downloads
            .iter_mut()
            .find(|d| d.source_id == item.source_id && d.chapter_id == item.chapter_id)
        {
            *existing = item.clone();
        } else {
            guard.downloads.insert(0, item.clone());
        }
        self.persist_locked(&guard).await?;
        Ok(item)
    }

    pub async fn find_download(
        &self,
        source_id: &str,
        chapter_id: &str,
    ) -> Option<DownloadedChapter> {
        let guard = self.state.read().await;
        guard
            .downloads
            .iter()
            .find(|d| d.source_id == source_id && d.chapter_id == chapter_id)
            .cloned()
    }

    pub async fn remove_download(
        &self,
        source_id: &str,
        chapter_id: &str,
    ) -> Result<Option<DownloadedChapter>, String> {
        let mut guard = self.state.write().await;
        let pos = guard
            .downloads
            .iter()
            .position(|d| d.source_id == source_id && d.chapter_id == chapter_id);
        let removed = pos.map(|i| guard.downloads.remove(i));
        if removed.is_some() {
            self.persist_locked(&guard).await?;
        }
        Ok(removed)
    }

    pub async fn remove_series_downloads(
        &self,
        series_key: &str,
    ) -> Result<Vec<DownloadedChapter>, String> {
        let mut guard = self.state.write().await;
        let mut removed = Vec::new();
        guard.downloads.retain(|d| {
            if d.series_key == series_key {
                removed.push(d.clone());
                false
            } else {
                true
            }
        });
        if !removed.is_empty() {
            self.persist_locked(&guard).await?;
        }
        Ok(removed)
    }

    pub async fn update_settings(&self, settings: AppSettings) -> Result<AppSettings, String> {
        let mut guard = self.state.write().await;
        guard.settings = settings.clone();
        self.persist_locked(&guard).await?;
        Ok(settings)
    }

    pub async fn toggle_library(&self, series: SeriesSummary) -> Result<bool, String> {
        let mut guard = self.state.write().await;
        if let Some(pos) = guard
            .library
            .iter()
            .position(|item| series_matches(&item.series, &series))
        {
            guard.library.remove(pos);
            self.persist_locked(&guard).await?;
            return Ok(false);
        }
        guard.library.insert(
            0,
            LibraryItem {
                series,
                added_at: Utc::now().to_rfc3339(),
                last_chapter_id: None,
                last_chapter_title: None,
                read_chapters: Vec::new(),
            },
        );
        self.persist_locked(&guard).await?;
        Ok(true)
    }

    pub async fn record_history(
        &self,
        series: SeriesSummary,
        chapter_id: String,
        chapter_title: String,
        chapter_url: String,
        progress: f32,
    ) -> Result<(), String> {
        let mut guard = self.state.write().await;
        let now = Utc::now().to_rfc3339();

        // Update history (deduplicate by series across linked sources)
        guard.history.retain(|h| !series_matches(&h.series, &series));
        guard.history.insert(
            0,
            HistoryEntry {
                series: series.clone(),
                chapter_id: chapter_id.clone(),
                chapter_title: chapter_title.clone(),
                chapter_url,
                read_at: now,
                progress,
            },
        );
        if guard.history.len() > 80 {
            guard.history.truncate(80);
        }

        // Also update library entry if bookmarked
        if let Some(lib) = guard
            .library
            .iter_mut()
            .find(|item| series_matches(&item.series, &series))
        {
            for sref in &series.sources {
                if !lib
                    .series
                    .sources
                    .iter()
                    .any(|s| s.source_id == sref.source_id && s.series_id == sref.series_id)
                {
                    lib.series.sources.push(sref.clone());
                }
            }
            lib.last_chapter_id = Some(chapter_id.clone());
            lib.last_chapter_title = Some(chapter_title);
            if !lib.read_chapters.contains(&chapter_id) {
                lib.read_chapters.push(chapter_id);
            }
        }

        self.persist_locked(&guard).await
    }

    pub async fn save_novel_progress(
        &self,
        key: String,
        mut entry: NovelProgress,
    ) -> Result<NovelProgress, String> {
        let mut guard = self.state.write().await;
        entry.progress = entry.progress.clamp(0.0, 1.0);
        entry.updated_at = Utc::now().to_rfc3339();
        if let Some(hist) = guard
            .history
            .iter_mut()
            .find(|h| h.chapter_id == entry.chapter_id)
        {
            hist.progress = entry.progress;
        }
        guard.novel_progress.insert(key.clone(), entry.clone());
        if guard.novel_progress.len() > 400 {
            if let Some(oldest_key) = guard
                .novel_progress
                .iter()
                .filter(|(k, _)| *k != &key)
                .min_by(|a, b| a.1.updated_at.cmp(&b.1.updated_at))
                .map(|(k, _)| k.clone())
            {
                guard.novel_progress.remove(&oldest_key);
            }
        }
        self.persist_locked(&guard).await?;
        Ok(entry)
    }

    pub async fn upsert_novel_bookmark(
        &self,
        mut bookmark: NovelBookmark,
    ) -> Result<Vec<NovelBookmark>, String> {
        if bookmark.id.trim().is_empty() {
            return Err("El marcador debe tener un identificador válido.".into());
        }
        if bookmark.created_at.trim().is_empty() {
            bookmark.created_at = Utc::now().to_rfc3339();
        }
        let mut guard = self.state.write().await;
        if let Some(existing) = guard
            .novel_bookmarks
            .iter_mut()
            .find(|b| b.id == bookmark.id)
        {
            *existing = bookmark;
        } else {
            guard.novel_bookmarks.insert(0, bookmark);
        }
        if guard.novel_bookmarks.len() > 500 {
            guard.novel_bookmarks.truncate(500);
        }
        self.persist_locked(&guard).await?;
        Ok(guard.novel_bookmarks.clone())
    }

    pub async fn delete_novel_bookmark(&self, id: &str) -> Result<Vec<NovelBookmark>, String> {
        let mut guard = self.state.write().await;
        guard.novel_bookmarks.retain(|b| b.id != id);
        self.persist_locked(&guard).await?;
        Ok(guard.novel_bookmarks.clone())
    }

    pub async fn save_custom_source(&self, script: CustomSourceScript) -> Result<Vec<CustomSourceScript>, String> {
        if script.id.trim().is_empty() || script.name.trim().is_empty() {
            return Err("El script debe tener un id y un nombre válidos.".into());
        }
        let mut guard = self.state.write().await;
        if let Some(existing) = guard.custom_sources.iter_mut().find(|s| s.id == script.id) {
            *existing = script;
        } else {
            guard.custom_sources.push(script);
        }
        self.persist_locked(&guard).await?;
        Ok(guard.custom_sources.clone())
    }

    pub async fn delete_custom_source(&self, id: &str) -> Result<Vec<CustomSourceScript>, String> {
        let mut guard = self.state.write().await;
        guard.custom_sources.retain(|s| s.id != id);
        guard.source_link_cache.retain(|_, entry| {
            entry.sources.retain(|s| s.source_id != id);
            entry.checked_source_ids.retain(|cid| cid != id);
            !entry.sources.is_empty()
        });
        self.persist_locked(&guard).await?;
        Ok(guard.custom_sources.clone())
    }

    pub async fn get_custom_source(&self, id: &str) -> Option<CustomSourceScript> {
        let guard = self.state.read().await;
        guard.custom_sources.iter().find(|s| s.id == id).cloned()
    }

    pub async fn find_cached_source_link(
        &self,
        cache_key: Option<&str>,
        refs: &[(String, String)],
    ) -> Option<(String, CachedSourceLink)> {
        let guard = self.state.read().await;
        if let Some(key) = cache_key {
            if let Some(found) = guard.source_link_cache.get(key) {
                return Some((key.to_string(), found.clone()));
            }
        }
        for (k, entry) in &guard.source_link_cache {
            if entry.sources.iter().any(|s| {
                refs.iter()
                    .any(|(sid, ser_id)| s.source_id == *sid && s.series_id == *ser_id)
            }) {
                return Some((k.clone(), entry.clone()));
            }
        }
        None
    }

    pub async fn upsert_cached_source_link(
        &self,
        key: String,
        sources: Vec<SeriesSourceRef>,
        checked_source_ids: Vec<String>,
    ) -> Result<(), String> {
        let mut guard = self.state.write().await;
        let entry = guard.source_link_cache.entry(key.clone()).or_default();
        for sref in &sources {
            if !entry
                .sources
                .iter()
                .any(|s| s.source_id == sref.source_id && s.series_id == sref.series_id)
            {
                entry.sources.push(sref.clone());
            }
        }
        for cid in checked_source_ids {
            if !entry.checked_source_ids.contains(&cid) {
                entry.checked_source_ids.push(cid);
            }
        }
        let merged_sources = entry.sources.clone();

        if guard.source_link_cache.len() > 500 {
            if let Some(evict_key) = guard
                .source_link_cache
                .keys()
                .find(|k| *k != &key)
                .cloned()
            {
                guard.source_link_cache.remove(&evict_key);
            }
        }

        // Keep bookmarked library & history entries in sync with discovered sources
        for lib in &mut guard.library {
            let matches = merged_sources.iter().any(|ms| {
                (lib.series.source_id == ms.source_id && lib.series.id == ms.series_id)
                    || lib
                        .series
                        .sources
                        .iter()
                        .any(|s| s.source_id == ms.source_id && s.series_id == ms.series_id)
            });
            if matches {
                for ms in &merged_sources {
                    if !lib
                        .series
                        .sources
                        .iter()
                        .any(|s| s.source_id == ms.source_id && s.series_id == ms.series_id)
                    {
                        lib.series.sources.push(ms.clone());
                    }
                }
            }
        }
        for hist in &mut guard.history {
            let matches = merged_sources.iter().any(|ms| {
                (hist.series.source_id == ms.source_id && hist.series.id == ms.series_id)
                    || hist
                        .series
                        .sources
                        .iter()
                        .any(|s| s.source_id == ms.source_id && s.series_id == ms.series_id)
            });
            if matches {
                for ms in &merged_sources {
                    if !hist
                        .series
                        .sources
                        .iter()
                        .any(|s| s.source_id == ms.source_id && s.series_id == ms.series_id)
                    {
                        hist.series.sources.push(ms.clone());
                    }
                }
            }
        }

        self.persist_locked(&guard).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ChapterRule, ContentKind};
    use std::collections::HashMap;

    #[tokio::test]
    async fn test_store_roundtrip() {
        let tmp = std::env::temp_dir().join(format!("tomo_test_{}.json", Utc::now().timestamp_nanos_opt().unwrap_or(1)));
        let store = AppStore::load_from_path(tmp.clone());

        let script = CustomSourceScript {
            id: "test-site".into(),
            name: "Test Site".into(),
            enabled: true,
            base_url: "https://example.org".into(),
            content_kind: ContentKind::Manhwa,
            default_adult: false,
            languages: vec!["es".into()],
            headers: HashMap::new(),
            feed_url: None,
            json_api: None,
            search: None,
            series: None,
            chapter: ChapterRule::default(),
            notes: "demo".into(),
        };

        let list = store.save_custom_source(script).await.unwrap();
        assert_eq!(list.len(), 1);

        let reloaded = AppStore::load_from_path(tmp.clone());
        assert_eq!(reloaded.get_state().await.custom_sources.len(), 1);
        let _ = fs::remove_file(tmp);
    }

    #[tokio::test]
    async fn test_legacy_state_defaults() {
        let tmp = std::env::temp_dir().join(format!(
            "yomiori_legacy_{}.json",
            Utc::now().timestamp_nanos_opt().unwrap_or(2)
        ));
        let legacy_json = r#"{
            "settings": {
                "languages": ["es"],
                "theme": "dark",
                "default_manga_mode": "webtoon",
                "novel_font_size": 19,
                "novel_theme": "dark",
                "local_folders": [],
                "disabled_builtins": []
            },
            "library": [],
            "history": [],
            "custom_sources": []
        }"#;
        fs::write(&tmp, legacy_json).unwrap();
        let store = AppStore::load_from_path(tmp.clone());
        let state = store.get_state().await;
        assert!(!state.settings.show_nsfw);
        assert!(state.settings.blur_nsfw_covers);
        assert!(!state.settings.show_external_chapters);
        assert_eq!(state.settings.novel_font_family, "serif");
        assert!((state.settings.novel_paragraph_spacing - 1.05).abs() < 0.001);
        assert_eq!(state.settings.novel_tts_expressiveness, "dramatic");
        assert!(!state.settings.novel_dyslexia_mode);
        let _ = fs::remove_file(tmp);
    }

    #[tokio::test]
    async fn test_novel_progress_and_bookmarks_roundtrip() {
        let tmp = std::env::temp_dir().join(format!(
            "yomiori_novel_{}.json",
            Utc::now().timestamp_nanos_opt().unwrap_or(5)
        ));
        let store = AppStore::load_from_path(tmp.clone());

        let saved = store
            .save_novel_progress(
                "gutendex:gt-1::ch-1".into(),
                NovelProgress {
                    series_key: "gutendex:gt-1".into(),
                    chapter_id: "ch-1".into(),
                    progress: 0.42,
                    paragraph_index: 18,
                    updated_at: String::new(),
                },
            )
            .await
            .unwrap();
        assert!((saved.progress - 0.42).abs() < 0.001);

        let bms = store
            .upsert_novel_bookmark(NovelBookmark {
                id: "bm-1".into(),
                series_key: "gutendex:gt-1".into(),
                series_title: "Don Quijote".into(),
                chapter_id: "ch-1".into(),
                chapter_title: "Capítulo 1".into(),
                paragraph_index: 18,
                excerpt: "En un lugar de la Mancha...".into(),
                note: "Inicio icónico".into(),
                created_at: String::new(),
            })
            .await
            .unwrap();
        assert_eq!(bms.len(), 1);

        let reloaded = AppStore::load_from_path(tmp.clone());
        let state = reloaded.get_state().await;
        assert_eq!(state.novel_progress.get("gutendex:gt-1::ch-1").unwrap().paragraph_index, 18);
        assert_eq!(state.novel_bookmarks.len(), 1);
        assert_eq!(state.novel_bookmarks[0].note, "Inicio icónico");

        let after_del = reloaded.delete_novel_bookmark("bm-1").await.unwrap();
        assert!(after_del.is_empty());
        let _ = fs::remove_file(tmp);
    }

    #[tokio::test]
    async fn test_corrupt_state_creates_backup() {
        let dir = std::env::temp_dir().join(format!(
            "yomiori_corrupt_{}",
            Utc::now().timestamp_nanos_opt().unwrap_or(3)
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("yomiori_state.json");
        fs::write(&path, "{ invalid json").unwrap();

        let store = AppStore::load_from_path(path.clone());
        assert!(store.get_state().await.library.is_empty());

        let has_bak = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .any(|e| e.file_name().to_string_lossy().contains(".corrupt."));
        assert!(has_bak, "Expected a .corrupt.*.bak backup file");
        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn test_source_link_cache_roundtrip_and_cleanup() {
        let tmp = std::env::temp_dir().join(format!(
            "yomiori_cache_{}.json",
            Utc::now().timestamp_nanos_opt().unwrap_or(4)
        ));
        let store = AppStore::load_from_path(tmp.clone());

        let refs = vec![
            SeriesSourceRef {
                source_id: "mangadex".into(),
                source_name: "MangaDex".into(),
                series_id: "md-1".into(),
                url: "https://mangadex.org/title/md-1".into(),
                languages: vec!["es".into()],
            },
            SeriesSourceRef {
                source_id: "manhwaweb-com".into(),
                source_name: "manhwaweb.com".into(),
                series_id: "mw-1".into(),
                url: "https://api.manhwaweb.com/manhwa/see/mw-1".into(),
                languages: vec!["es".into()],
            },
        ];
        store
            .upsert_cached_source_link(
                "0:solo leveling".into(),
                refs,
                vec!["manhwaweb-com".into()],
            )
            .await
            .unwrap();

        let reloaded = AppStore::load_from_path(tmp.clone());
        let found = reloaded
            .find_cached_source_link(None, &[("mangadex".into(), "md-1".into())])
            .await
            .expect("cached link should persist across reloads");
        assert_eq!(found.1.sources.len(), 2);
        assert!(found.1.checked_source_ids.contains(&"manhwaweb-com".to_string()));

        reloaded.delete_custom_source("manhwaweb-com").await.unwrap();
        let after_del = reloaded
            .find_cached_source_link(Some("0:solo leveling"), &[])
            .await
            .unwrap();
        assert_eq!(after_del.1.sources.len(), 1);
        assert!(after_del.1.checked_source_ids.is_empty());

        let _ = fs::remove_file(tmp);
    }
}
