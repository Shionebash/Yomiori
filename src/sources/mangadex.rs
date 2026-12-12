use crate::models::{
    ChapterContent, ChapterSummary, ContentKind, ContentRating, ImagePage, SeriesDetail,
    SeriesSummary,
};
use reqwest::Client;
use serde_json::Value;
use std::collections::HashSet;

const API_BASE: &str = "https://api.mangadex.org";

fn pick_localized(map: &Value, preferred: &[&str]) -> Option<String> {
    let obj = map.as_object()?;
    for lang in preferred {
        if let Some(v) = obj.get(*lang).and_then(|v| v.as_str()) {
            if !v.trim().is_empty() {
                return Some(v.trim().to_string());
            }
        }
    }
    obj.values()
        .find_map(|v| v.as_str().map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
}

fn pick_exact_lang(map: &Value, lang: &str) -> Option<String> {
    map.as_object()?
        .get(lang)
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn pick_best_title(attrs: &Value) -> (String, Option<String>) {
    let primary_map = attrs.get("title");
    let alt_arr = attrs.get("altTitles").and_then(|v| v.as_array());

    // Priority: Spanish (es-la, es) -> English (en) from either primary title or altTitles
    let preferred_langs = ["es-la", "es", "en"];
    let mut best: Option<String> = None;

    for lang in preferred_langs {
        if let Some(m) = primary_map {
            if let Some(t) = pick_exact_lang(m, lang) {
                best = Some(t);
                break;
            }
        }
        if let Some(arr) = alt_arr {
            if let Some(t) = arr.iter().find_map(|entry| pick_exact_lang(entry, lang)) {
                best = Some(t);
                break;
            }
        }
    }

    let raw_primary = primary_map
        .and_then(|m| pick_localized(m, &["en", "es-la", "es", "ko-ro", "ja-ro"]))
        .unwrap_or_else(|| "Sin título".into());

    match best {
        Some(localized) => {
            let alt = if raw_primary != localized {
                Some(raw_primary)
            } else {
                alt_arr.and_then(|arr| {
                    arr.iter()
                        .find_map(|entry| pick_localized(entry, &["en", "es-la", "es"]))
                        .filter(|t| t != &localized)
                })
            };
            (localized, alt)
        }
        None => (raw_primary, None),
    }
}

fn parse_series(item: &Value) -> Option<SeriesSummary> {
    let id = item.get("id")?.as_str()?.to_string();
    let attrs = item.get("attributes")?;

    let (title, alt_title) = pick_best_title(attrs);

    let description = attrs
        .get("description")
        .and_then(|d| pick_localized(d, &["es", "es-la", "en"]))
        .unwrap_or_default();

    let orig_lang = attrs
        .get("originalLanguage")
        .and_then(|v| v.as_str())
        .unwrap_or("ja");

    let mut tags = Vec::new();
    let mut is_long_strip = false;
    if let Some(tag_arr) = attrs.get("tags").and_then(|v| v.as_array()) {
        for tag in tag_arr {
            if let Some(name) = tag
                .get("attributes")
                .and_then(|a| a.get("name"))
                .and_then(|n| pick_localized(n, &["es", "en"]))
            {
                if name.eq_ignore_ascii_case("Long Strip") || name.eq_ignore_ascii_case("Web Comic") {
                    is_long_strip = true;
                }
                tags.push(name);
            }
        }
    }

    let kind = if orig_lang == "ko" || orig_lang == "zh" || orig_lang == "zh-hk" || is_long_strip {
        ContentKind::Manhwa
    } else {
        ContentKind::Manga
    };

    let content_rating = attrs
        .get("contentRating")
        .and_then(|v| v.as_str())
        .map(ContentRating::from_str_loose)
        .unwrap_or(ContentRating::Safe);
    let is_adult = content_rating.is_adult();

    let languages = attrs
        .get("availableTranslatedLanguages")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .filter(|l| matches!(l.as_str(), "es" | "es-la" | "en"))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let status = attrs
        .get("status")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let mut cover_url = None;
    let mut author = None;

    if let Some(rels) = item.get("relationships").and_then(|v| v.as_array()) {
        for rel in rels {
            let rtype = rel.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if rtype == "cover_art" {
                if let Some(file_name) = rel
                    .get("attributes")
                    .and_then(|a| a.get("fileName"))
                    .and_then(|v| v.as_str())
                {
                    cover_url = Some(format!(
                        "https://uploads.mangadex.org/covers/{id}/{file_name}.256.jpg"
                    ));
                }
            } else if rtype == "author" && author.is_none() {
                author = rel
                    .get("attributes")
                    .and_then(|a| a.get("name"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
            }
        }
    }

    Some(SeriesSummary {
        id: id.clone(),
        source_id: "mangadex".into(),
        source_name: "MangaDex".into(),
        title,
        alt_title,
        cover_url,
        description,
        kind,
        languages,
        status,
        author,
        tags: tags.into_iter().take(6).collect(),
        url: format!("https://mangadex.org/title/{id}"),
        content_rating,
        is_adult,
        sources: Vec::new(),
    })
}

async fn fetch_external_only_chapter_ids(
    client: &Client,
    chapter_ids: &[String],
) -> HashSet<String> {
    let mut external_only = HashSet::new();
    if chapter_ids.is_empty() {
        return external_only;
    }
    let mut params: Vec<(&str, String)> = vec![("limit", "100".into())];
    for id in chapter_ids.iter().take(100) {
        params.push(("ids[]", id.clone()));
    }
    let Ok(resp) = client
        .get(format!("{API_BASE}/chapter"))
        .query(&params)
        .send()
        .await
    else {
        return external_only;
    };
    if !resp.status().is_success() {
        return external_only;
    }
    let Ok(json) = resp.json::<Value>().await else {
        return external_only;
    };
    if let Some(arr) = json.get("data").and_then(|v| v.as_array()) {
        for ch in arr {
            let Some(cid) = ch.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(attrs) = ch.get("attributes") else {
                continue;
            };
            let pages = attrs.get("pages").and_then(|v| v.as_u64()).unwrap_or(0);
            let has_ext = attrs
                .get("externalUrl")
                .and_then(|v| v.as_str())
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);
            if pages == 0 && has_ext {
                external_only.insert(cid.to_string());
            }
        }
    }
    external_only
}

pub async fn search(
    client: &Client,
    query: &str,
    languages: &[String],
    kind_filter: Option<&str>,
    include_nsfw: bool,
    include_external: bool,
) -> Result<Vec<SeriesSummary>, String> {
    let limit = if include_external { "24" } else { "32" };
    let mut params: Vec<(&str, String)> = vec![
        ("limit", limit.into()),
        ("includes[]", "cover_art".into()),
        ("includes[]", "author".into()),
        ("contentRating[]", "safe".into()),
        ("contentRating[]", "suggestive".into()),
        ("hasAvailableChapters", "true".into()),
    ];

    if include_nsfw {
        params.push(("contentRating[]", "erotica".into()));
        params.push(("contentRating[]", "pornographic".into()));
    }

    if !query.trim().is_empty() {
        params.push(("title", query.trim().to_string()));
        params.push(("order[relevance]", "desc".into()));
    } else {
        params.push(("order[followedCount]", "desc".into()));
    }

    let active_langs: Vec<String> = if languages.is_empty() {
        vec!["es".into(), "es-la".into(), "en".into()]
    } else {
        languages.to_vec()
    };
    for lang in &active_langs {
        params.push(("availableTranslatedLanguage[]", lang.clone()));
    }

    if let Some("manhwa") = kind_filter {
        params.push(("originalLanguage[]", "ko".into()));
        params.push(("originalLanguage[]", "zh".into()));
        params.push(("originalLanguage[]", "zh-hk".into()));
    } else if let Some("manga") = kind_filter {
        params.push(("originalLanguage[]", "ja".into()));
    }

    let resp = client
        .get(format!("{API_BASE}/manga"))
        .query(&params)
        .send()
        .await
        .map_err(|e| format!("Error conectando con MangaDex: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("MangaDex respondió HTTP {}", resp.status()));
    }

    let json: Value = resp
        .json()
        .await
        .map_err(|e| format!("Error leyendo JSON de MangaDex: {e}"))?;

    let raw_items = json
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut paired: Vec<(SeriesSummary, Option<String>)> = raw_items
        .iter()
        .filter_map(|raw| {
            let summary = parse_series(raw)?;
            let latest_ch = raw
                .get("attributes")
                .and_then(|a| a.get("latestUploadedChapter"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            Some((summary, latest_ch))
        })
        .collect();

    if !include_external {
        let latest_ids: Vec<String> = paired
            .iter()
            .filter_map(|(_, ch)| ch.clone())
            .collect();
        let ext_only = fetch_external_only_chapter_ids(client, &latest_ids).await;
        if !ext_only.is_empty() {
            paired.retain(|(_, ch)| {
                ch.as_ref()
                    .map(|id| !ext_only.contains(id))
                    .unwrap_or(true)
            });
        }
    }

    let items = paired.into_iter().map(|(s, _)| s).take(24).collect();
    Ok(items)
}

pub async fn get_series_detail(
    client: &Client,
    manga_id: &str,
    languages: &[String],
    include_nsfw: bool,
    include_external: bool,
) -> Result<SeriesDetail, String> {
    let manga_resp = client
        .get(format!("{API_BASE}/manga/{manga_id}"))
        .query(&[("includes[]", "cover_art"), ("includes[]", "author")])
        .send()
        .await
        .map_err(|e| format!("Error cargando serie de MangaDex: {e}"))?;

    if !manga_resp.status().is_success() {
        return Err(format!(
            "MangaDex respondió HTTP {} al cargar la serie",
            manga_resp.status()
        ));
    }

    let manga_json: Value = manga_resp
        .json()
        .await
        .map_err(|e| format!("JSON inválido en serie MangaDex: {e}"))?;

    let summary = manga_json
        .get("data")
        .and_then(parse_series)
        .ok_or_else(|| "No se pudo interpretar la serie de MangaDex.".to_string())?;

    let active_langs: Vec<String> = if languages.is_empty() {
        vec!["es".into(), "es-la".into(), "en".into()]
    } else {
        languages.to_vec()
    };

    let allow_adult_chapters = include_nsfw || summary.is_adult;
    let ext_flag = if include_external { "1" } else { "0" };

    let mut chapters = Vec::new();
    let mut offset: usize = 0;
    const PAGE_LIMIT: usize = 250;
    const MAX_CHAPTERS: usize = 2000;

    loop {
        let mut feed_params: Vec<(&str, String)> = vec![
            ("limit", PAGE_LIMIT.to_string()),
            ("offset", offset.to_string()),
            ("order[chapter]", "desc".into()),
            ("includes[]", "scanlation_group".into()),
            ("contentRating[]", "safe".into()),
            ("contentRating[]", "suggestive".into()),
            ("includeExternalUrl", ext_flag.into()),
        ];

        if allow_adult_chapters {
            feed_params.push(("contentRating[]", "erotica".into()));
            feed_params.push(("contentRating[]", "pornographic".into()));
        }

        for lang in &active_langs {
            feed_params.push(("translatedLanguage[]", lang.clone()));
        }

        let feed_resp = client
            .get(format!("{API_BASE}/manga/{manga_id}/feed"))
            .query(&feed_params)
            .send()
            .await
            .map_err(|e| format!("Error cargando capítulos de MangaDex: {e}"))?;

        if !feed_resp.status().is_success() {
            return Err(format!(
                "MangaDex respondió HTTP {} al cargar capítulos",
                feed_resp.status()
            ));
        }

        let feed_json: Value = feed_resp
            .json()
            .await
            .map_err(|e| format!("JSON inválido en capítulos MangaDex: {e}"))?;

        let total = feed_json
            .get("total")
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize;

        let arr = feed_json
            .get("data")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let batch_len = arr.len();

        for ch in &arr {
            let Some(cid) = ch.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(attrs) = ch.get("attributes") else {
                continue;
            };
            let pages = attrs.get("pages").and_then(|v| v.as_u64()).unwrap_or(0);
            let ext_url = attrs
                .get("externalUrl")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string());

            let external_url = if pages == 0 {
                if include_external && ext_url.is_some() {
                    ext_url
                } else {
                    continue;
                }
            } else {
                None
            };

            let ch_num = attrs
                .get("chapter")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let vol = attrs
                .get("volume")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let raw_title = attrs
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();

            let title = match (&ch_num, raw_title.is_empty()) {
                (Some(n), false) => format!("Cap. {n} — {raw_title}"),
                (Some(n), true) => format!("Capítulo {n}"),
                (None, false) => raw_title.to_string(),
                (None, true) => "One-shot / Especial".to_string(),
            };

            let lang = attrs
                .get("translatedLanguage")
                .and_then(|v| v.as_str())
                .unwrap_or("en")
                .to_string();

            let published_at = attrs
                .get("publishAt")
                .and_then(|v| v.as_str())
                .map(|s| s.chars().take(10).collect());

            let group = ch
                .get("relationships")
                .and_then(|v| v.as_array())
                .and_then(|rels| {
                    rels.iter().find_map(|r| {
                        if r.get("type").and_then(|t| t.as_str()) == Some("scanlation_group") {
                            r.get("attributes")
                                .and_then(|a| a.get("name"))
                                .and_then(|n| n.as_str())
                                .map(|s| s.to_string())
                        } else {
                            None
                        }
                    })
                });

            chapters.push(ChapterSummary {
                id: cid.to_string(),
                source_id: "mangadex".into(),
                source_name: "MangaDex".into(),
                series_id: manga_id.to_string(),
                title,
                chapter_number: ch_num,
                volume: vol,
                language: lang,
                scanlation_group: group,
                published_at,
                url: external_url
                    .clone()
                    .unwrap_or_else(|| format!("https://mangadex.org/chapter/{cid}")),
                external_url,
            });
        }

        offset += batch_len;
        if batch_len < PAGE_LIMIT || offset >= total || chapters.len() >= MAX_CHAPTERS {
            break;
        }
    }

    Ok(SeriesDetail {
        summary,
        chapters,
        source_errors: Vec::new(),
    })
}

pub async fn get_chapter_content(
    client: &Client,
    chapter_id: &str,
    chapter_title: &str,
    is_manhwa: bool,
) -> Result<ChapterContent, String> {
    let resp = client
        .get(format!("{API_BASE}/at-home/server/{chapter_id}"))
        .send()
        .await
        .map_err(|e| format!("Error obteniendo páginas de MangaDex: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("MangaDex at-home respondió HTTP {}", resp.status()));
    }

    let json: Value = resp
        .json()
        .await
        .map_err(|e| format!("JSON inválido de at-home: {e}"))?;

    let base_url = json
        .get("baseUrl")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Respuesta sin baseUrl en MangaDex.".to_string())?;
    let chapter = json
        .get("chapter")
        .ok_or_else(|| "Respuesta sin datos de capítulo.".to_string())?;
    let hash = chapter
        .get("hash")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Capítulo sin hash.".to_string())?;

    let files = chapter
        .get("data")
        .and_then(|v| v.as_array())
        .filter(|a| !a.is_empty())
        .or_else(|| chapter.get("dataSaver").and_then(|v| v.as_array()))
        .ok_or_else(|| "El capítulo no contiene páginas disponibles.".to_string())?;

    let folder = if chapter
        .get("data")
        .and_then(|v| v.as_array())
        .map(|a| !a.is_empty())
        .unwrap_or(false)
    {
        "data"
    } else {
        "data-saver"
    };

    let pages = files
        .iter()
        .enumerate()
        .filter_map(|(idx, f)| {
            let file = f.as_str()?;
            Some(ImagePage {
                index: idx + 1,
                url: format!("{base_url}/{folder}/{hash}/{file}"),
                referer: Some("https://mangadex.org/".into()),
            })
        })
        .collect::<Vec<_>>();

    Ok(ChapterContent::Images {
        title: chapter_title.to_string(),
        pages,
        default_mode: if is_manhwa {
            "webtoon".into()
        } else {
            "paged".into()
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_prefers_spanish_alt_title_over_korean_romanization() {
        let attrs = json!({
            "title": { "ko-ro": "Cheolhyeolgeomga Sanyanggaeui Hoegwi" },
            "altTitles": [
                { "en": "Revenge of the Baskerville Bloodhound" },
                { "es-la": "La venganza del sabueso de sangre de hierro" }
            ]
        });
        let (title, alt) = pick_best_title(&attrs);
        assert_eq!(title, "La venganza del sabueso de sangre de hierro");
        assert_eq!(alt.as_deref(), Some("Cheolhyeolgeomga Sanyanggaeui Hoegwi"));
    }
}
