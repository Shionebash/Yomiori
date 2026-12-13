use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ContentKind {
    #[default]
    Manga,
    Manhwa,
    Novel,
    Mixed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ContentRating {
    #[default]
    Safe,
    Suggestive,
    Erotica,
    Pornographic,
    Unknown,
}

impl ContentRating {
    pub fn is_adult(&self) -> bool {
        matches!(self, ContentRating::Erotica | ContentRating::Pornographic)
    }

    pub fn from_str_loose(raw: &str) -> Self {
        match raw.trim().to_lowercase().as_str() {
            "safe" | "all" | "general" | "g" | "pg" => ContentRating::Safe,
            "suggestive" | "teen" | "ecchi" | "pg-13" => ContentRating::Suggestive,
            "erotica" | "mature" | "r" | "18+" | "+18" | "adult" | "nsfw" | "smut" => {
                ContentRating::Erotica
            }
            "pornographic" | "hentai" | "xxx" | "nc-17" | "explicit" => {
                ContentRating::Pornographic
            }
            _ => ContentRating::Unknown,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SeriesSourceRef {
    pub source_id: String,
    pub source_name: String,
    pub series_id: String,
    pub url: String,
    #[serde(default)]
    pub languages: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeriesSummary {
    pub id: String,
    pub source_id: String,
    pub source_name: String,
    pub title: String,
    pub alt_title: Option<String>,
    pub cover_url: Option<String>,
    pub description: String,
    pub kind: ContentKind,
    pub languages: Vec<String>,
    pub status: Option<String>,
    pub author: Option<String>,
    pub tags: Vec<String>,
    pub url: String,
    #[serde(default)]
    pub content_rating: ContentRating,
    #[serde(default)]
    pub is_adult: bool,
    #[serde(default)]
    pub sources: Vec<SeriesSourceRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SearchResponse {
    pub items: Vec<SeriesSummary>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChapterSummary {
    pub id: String,
    pub source_id: String,
    #[serde(default)]
    pub source_name: String,
    pub series_id: String,
    pub title: String,
    pub chapter_number: Option<String>,
    pub volume: Option<String>,
    pub language: String,
    pub scanlation_group: Option<String>,
    pub published_at: Option<String>,
    pub url: String,
    #[serde(default)]
    pub external_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeriesDetail {
    pub summary: SeriesSummary,
    pub chapters: Vec<ChapterSummary>,
    #[serde(default)]
    pub source_errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImagePage {
    pub index: usize,
    pub url: String,
    pub referer: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ChapterContent {
    Images {
        title: String,
        pages: Vec<ImagePage>,
        default_mode: String,
    },
    Text {
        title: String,
        paragraphs: Vec<String>,
        prev_url: Option<String>,
        next_url: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceInfo {
    pub id: String,
    pub name: String,
    pub kind: ContentKind,
    pub languages: Vec<String>,
    pub builtin: bool,
    pub enabled: bool,
    pub description: String,
    pub base_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SearchRule {
    pub url_template: String,
    pub item_selector: String,
    pub title_selector: String,
    pub link_selector: String,
    pub cover_selector: Option<String>,
    pub cover_attr: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SeriesRule {
    pub title_selector: Option<String>,
    pub description_selector: Option<String>,
    pub cover_selector: Option<String>,
    pub chapter_item_selector: String,
    pub chapter_title_selector: Option<String>,
    pub chapter_link_selector: Option<String>,
    pub reverse_chapters: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChapterRule {
    pub mode: String, // "images" | "novel"
    pub image_selector: Option<String>,
    pub image_attr: Option<String>,
    pub text_selector: Option<String>,
    #[serde(default)]
    pub remove_selectors: Vec<String>,
    pub next_link_selector: Option<String>,
    pub prev_link_selector: Option<String>,
}

impl Default for ChapterRule {
    fn default() -> Self {
        Self {
            mode: "images".to_string(),
            image_selector: Some("img".to_string()),
            image_attr: Some("data-src,src".to_string()),
            text_selector: None,
            remove_selectors: vec![
                "script".into(),
                "style".into(),
                "iframe".into(),
                "ins".into(),
                ".ads".into(),
            ],
            next_link_selector: None,
            prev_link_selector: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct JsonApiConfig {
    pub search_url: Option<String>,
    pub search_items_path: Option<String>,
    pub item_id_path: Option<String>,
    pub item_title_path: Option<String>,
    pub item_cover_path: Option<String>,
    pub item_desc_path: Option<String>,
    #[serde(default)]
    pub item_kind_path: Option<String>,
    #[serde(default)]
    pub item_adult_path: Option<String>,
    pub series_url_template: Option<String>,
    pub series_title_path: Option<String>,
    pub series_desc_path: Option<String>,
    pub series_cover_path: Option<String>,
    #[serde(default)]
    pub series_kind_path: Option<String>,
    #[serde(default)]
    pub series_adult_path: Option<String>,
    pub chapters_path: Option<String>,
    pub chapter_id_path: Option<String>,
    pub chapter_title_path: Option<String>,
    pub chapter_number_path: Option<String>,
    #[serde(default)]
    pub reverse_chapters: bool,
    pub chapter_url_template: Option<String>,
    pub pages_path: Option<String>,
    pub page_url_field: Option<String>,
    pub text_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomSourceScript {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub base_url: String,
    pub content_kind: ContentKind,
    #[serde(default)]
    pub default_adult: bool,
    pub languages: Vec<String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub feed_url: Option<String>,
    #[serde(default)]
    pub json_api: Option<JsonApiConfig>,
    pub search: Option<SearchRule>,
    pub series: Option<SeriesRule>,
    pub chapter: ChapterRule,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DetectionStats {
    pub image_count: usize,
    pub chapter_link_count: usize,
    pub paragraph_count: usize,
    pub word_count: usize,
    pub feed_entries: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SuggestedSelectors {
    pub title: Option<String>,
    pub chapter_list: Option<String>,
    pub images: Option<String>,
    pub image_attr: Option<String>,
    pub novel_text: Option<String>,
    pub next_link: Option<String>,
    pub prev_link: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectionReport {
    pub url: String,
    pub final_url: String,
    pub status_code: u16,
    pub support_level: String, // "compatible" | "partial" | "blocked" | "unsupported"
    pub support_reason: String,
    pub detected_kind: String, // "manga" | "manhwa" | "novel" | "feed" | "json_api" | "unknown"
    pub page_title: String,
    pub site_name: String,
    pub anti_bot_detected: bool,
    pub anti_bot_vendor: Option<String>,
    pub stats: DetectionStats,
    pub suggested_selectors: SuggestedSelectors,
    pub preview_items: Vec<String>,
    pub generated_script: CustomSourceScript,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScriptTestResult {
    pub ok: bool,
    pub mode: String,
    pub summary: String,
    pub items_found: usize,
    pub samples: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryItem {
    pub series: SeriesSummary,
    pub added_at: String,
    pub last_chapter_id: Option<String>,
    pub last_chapter_title: Option<String>,
    pub read_chapters: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub series: SeriesSummary,
    pub chapter_id: String,
    pub chapter_title: String,
    pub chapter_url: String,
    pub read_at: String,
    pub progress: f32,
}

fn default_true() -> bool {
    true
}

fn default_languages() -> Vec<String> {
    vec!["es".to_string(), "es-la".to_string(), "en".to_string()]
}

fn default_theme() -> String {
    "dark".to_string()
}

fn default_manga_mode() -> String {
    "webtoon".to_string()
}

fn default_novel_font_size() -> u32 {
    19
}

fn default_reader_theme() -> String {
    "auto".to_string()
}

fn default_novel_font_family() -> String {
    "serif".to_string()
}

fn default_novel_line_height() -> f32 {
    1.78
}

fn default_novel_paragraph_spacing() -> f32 {
    1.05
}

fn default_novel_max_width() -> u32 {
    66
}

fn default_novel_text_align() -> String {
    "left".to_string()
}

fn default_novel_tts_rate() -> f32 {
    1.0
}

fn default_novel_tts_expressiveness() -> String {
    "dramatic".to_string()
}

fn default_novel_tts_language() -> String {
    "auto".to_string()
}

fn default_novel_tts_llm_endpoint() -> String {
    "http://127.0.0.1:11434/v1/chat/completions".to_string()
}

fn default_novel_tts_llm_model() -> String {
    "llama3.2".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    #[serde(default = "default_languages")]
    pub languages: Vec<String>,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_reader_theme")]
    pub reader_theme: String,
    #[serde(default)]
    pub custom_colors: HashMap<String, String>,
    #[serde(default = "default_manga_mode")]
    pub default_manga_mode: String,
    #[serde(default = "default_novel_font_size")]
    pub novel_font_size: u32,
    #[serde(default = "default_theme")]
    pub novel_theme: String,
    #[serde(default = "default_novel_font_family")]
    pub novel_font_family: String,
    #[serde(default = "default_novel_line_height")]
    pub novel_line_height: f32,
    #[serde(default = "default_novel_paragraph_spacing")]
    pub novel_paragraph_spacing: f32,
    #[serde(default = "default_novel_max_width")]
    pub novel_max_width: u32,
    #[serde(default = "default_novel_text_align")]
    pub novel_text_align: String,
    #[serde(default)]
    pub novel_text_indent: bool,
    #[serde(default)]
    pub novel_letter_spacing: f32,
    #[serde(default)]
    pub novel_word_spacing: f32,
    #[serde(default)]
    pub novel_dyslexia_mode: bool,
    #[serde(default)]
    pub novel_bionic_reading: bool,
    #[serde(default)]
    pub novel_reading_ruler: bool,
    #[serde(default = "default_true")]
    pub novel_immersive_scroll: bool,
    #[serde(default = "default_novel_tts_rate")]
    pub novel_tts_rate: f32,
    #[serde(default = "default_novel_tts_expressiveness")]
    pub novel_tts_expressiveness: String,
    #[serde(default = "default_novel_tts_language")]
    pub novel_tts_language: String,
    #[serde(default)]
    pub novel_tts_voice: Option<String>,
    #[serde(default)]
    pub novel_tts_dialogue_voice: Option<String>,
    #[serde(default)]
    pub novel_tts_voice_en: Option<String>,
    #[serde(default)]
    pub novel_tts_dialogue_voice_en: Option<String>,
    #[serde(default)]
    pub novel_tts_llm_enabled: bool,
    #[serde(default = "default_novel_tts_llm_endpoint")]
    pub novel_tts_llm_endpoint: String,
    #[serde(default = "default_novel_tts_llm_model")]
    pub novel_tts_llm_model: String,
    #[serde(default)]
    pub novel_tts_llm_api_key: String,
    #[serde(default)]
    pub local_folders: Vec<String>,
    #[serde(default)]
    pub disabled_builtins: Vec<String>,
    #[serde(default)]
    pub show_nsfw: bool,
    #[serde(default = "default_true")]
    pub blur_nsfw_covers: bool,
    #[serde(default)]
    pub show_external_chapters: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            languages: default_languages(),
            theme: default_theme(),
            reader_theme: default_reader_theme(),
            custom_colors: HashMap::new(),
            default_manga_mode: default_manga_mode(),
            novel_font_size: default_novel_font_size(),
            novel_theme: default_theme(),
            novel_font_family: default_novel_font_family(),
            novel_line_height: default_novel_line_height(),
            novel_paragraph_spacing: default_novel_paragraph_spacing(),
            novel_max_width: default_novel_max_width(),
            novel_text_align: default_novel_text_align(),
            novel_text_indent: false,
            novel_letter_spacing: 0.0,
            novel_word_spacing: 0.0,
            novel_dyslexia_mode: false,
            novel_bionic_reading: false,
            novel_reading_ruler: false,
            novel_immersive_scroll: true,
            novel_tts_rate: default_novel_tts_rate(),
            novel_tts_expressiveness: default_novel_tts_expressiveness(),
            novel_tts_language: default_novel_tts_language(),
            novel_tts_voice: None,
            novel_tts_dialogue_voice: None,
            novel_tts_voice_en: None,
            novel_tts_dialogue_voice_en: None,
            novel_tts_llm_enabled: false,
            novel_tts_llm_endpoint: default_novel_tts_llm_endpoint(),
            novel_tts_llm_model: default_novel_tts_llm_model(),
            novel_tts_llm_api_key: String::new(),
            local_folders: Vec::new(),
            disabled_builtins: Vec::new(),
            show_nsfw: false,
            blur_nsfw_covers: true,
            show_external_chapters: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NovelProgress {
    pub series_key: String,
    pub chapter_id: String,
    pub progress: f32,
    pub paragraph_index: usize,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NovelBookmark {
    pub id: String,
    pub series_key: String,
    pub series_title: String,
    pub chapter_id: String,
    pub chapter_title: String,
    pub paragraph_index: usize,
    pub excerpt: String,
    #[serde(default)]
    pub note: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LlmNarrationCue {
    pub paragraph_index: usize,
    #[serde(default)]
    pub mood: String,
    #[serde(default)]
    pub intensity: f32,
    #[serde(default)]
    pub pause_before_ms: u32,
    #[serde(default)]
    pub pause_after_ms: u32,
    #[serde(default)]
    pub rate_scale: f32,
    #[serde(default)]
    pub pitch_scale: f32,
    #[serde(default)]
    pub speaker: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadedChapter {
    pub series_key: String,
    pub series: SeriesSummary,
    pub chapter_id: String,
    pub chapter_title: String,
    pub chapter_url: String,
    pub source_id: String,
    pub source_name: String,
    pub language: String,
    pub content_type: String,
    pub page_count: usize,
    pub size_bytes: u64,
    pub downloaded_at: String,
    pub rel_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CachedSourceLink {
    #[serde(default)]
    pub sources: Vec<SeriesSourceRef>,
    #[serde(default)]
    pub checked_source_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AppStateData {
    #[serde(default)]
    pub settings: AppSettings,
    #[serde(default)]
    pub library: Vec<LibraryItem>,
    #[serde(default)]
    pub history: Vec<HistoryEntry>,
    #[serde(default)]
    pub custom_sources: Vec<CustomSourceScript>,
    #[serde(default)]
    pub source_link_cache: HashMap<String, CachedSourceLink>,
    #[serde(default)]
    pub downloads: Vec<DownloadedChapter>,
    #[serde(default)]
    pub novel_progress: HashMap<String, NovelProgress>,
    #[serde(default)]
    pub novel_bookmarks: Vec<NovelBookmark>,
}
