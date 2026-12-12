use crate::models::{
    ChapterSummary, ContentKind, ContentRating, SeriesDetail, SeriesSourceRef, SeriesSummary,
};
use regex::Regex;
use std::cmp::Ordering;
use std::collections::HashSet;
use std::sync::OnceLock;

fn fold_diacritic(ch: char) -> char {
    match ch {
        'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' => 'i',
        'ó' | 'ò' | 'ô' | 'ö' | 'õ' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        'ñ' => 'n',
        'ç' => 'c',
        'ý' | 'ÿ' => 'y',
        other => other,
    }
}

fn strip_bracketed_noise(input: &str) -> String {
    static NOISE_RE: OnceLock<Regex> = OnceLock::new();
    let re = NOISE_RE.get_or_init(|| {
        Regex::new(r"(?i)[\(\[](es|es-la|en|eng|esp|spa|manga|manhwa|manhua|novel|novela|webtoon|official|oficial|color|colored|full color|raw)[\)\]]").unwrap()
    });
    re.replace_all(input, " ").into_owned()
}

pub fn normalize_title(raw: &str) -> String {
    let cleaned = strip_bracketed_noise(raw);
    let mut out = String::with_capacity(cleaned.len());
    let mut last_space = true;

    for ch in cleaned.to_lowercase().chars() {
        let folded = fold_diacritic(ch);
        if folded.is_alphanumeric() {
            out.push(folded);
            last_space = false;
        } else if !last_space {
            out.push(' ');
            last_space = true;
        }
    }

    out.trim().to_string()
}

pub fn title_keys(series: &SeriesSummary) -> Vec<String> {
    let mut keys = Vec::new();
    let primary = normalize_title(&series.title);
    if !primary.is_empty() {
        keys.push(primary);
    }
    if let Some(alt) = &series.alt_title {
        let norm_alt = normalize_title(alt);
        if !norm_alt.is_empty() && !keys.contains(&norm_alt) {
            keys.push(norm_alt);
        }
    }
    keys
}

pub fn kind_bucket(kind: &ContentKind) -> u8 {
    match kind {
        ContentKind::Novel => 1,
        ContentKind::Manga | ContentKind::Manhwa | ContentKind::Mixed => 0,
    }
}

fn rating_severity(rating: &ContentRating) -> u8 {
    match rating {
        ContentRating::Unknown => 0,
        ContentRating::Safe => 1,
        ContentRating::Suggestive => 2,
        ContentRating::Erotica => 3,
        ContentRating::Pornographic => 4,
    }
}

pub fn series_source_ref(series: &SeriesSummary) -> SeriesSourceRef {
    SeriesSourceRef {
        source_id: series.source_id.clone(),
        source_name: series.source_name.clone(),
        series_id: series.id.clone(),
        url: series.url.clone(),
        languages: series.languages.clone(),
    }
}

pub fn ensure_sources_populated(series: &mut SeriesSummary) {
    if series.sources.is_empty() {
        series.sources.push(series_source_ref(series));
    }
}

pub fn merge_summary_into(base: &mut SeriesSummary, incoming: SeriesSummary) {
    ensure_sources_populated(base);

    let incoming_refs = if incoming.sources.is_empty() {
        vec![series_source_ref(&incoming)]
    } else {
        incoming.sources.clone()
    };

    for sref in incoming_refs {
        if !base
            .sources
            .iter()
            .any(|s| s.source_id == sref.source_id && s.series_id == sref.series_id)
        {
            base.sources.push(sref);
        }
    }

    if base.cover_url.is_none() && incoming.cover_url.is_some() {
        base.cover_url = incoming.cover_url;
    }

    if incoming.description.trim().len() > base.description.trim().len() {
        base.description = incoming.description;
    }

    if base.author.is_none() && incoming.author.is_some() {
        base.author = incoming.author;
    }

    if base.status.is_none() && incoming.status.is_some() {
        base.status = incoming.status;
    }

    if base.kind == ContentKind::Mixed && incoming.kind != ContentKind::Mixed {
        base.kind = incoming.kind;
    }

    if incoming.is_adult {
        base.is_adult = true;
    }
    if rating_severity(&incoming.content_rating) > rating_severity(&base.content_rating) {
        base.content_rating = incoming.content_rating;
    }

    if base.alt_title.is_none() {
        let base_norm = normalize_title(&base.title);
        if normalize_title(&incoming.title) != base_norm && !incoming.title.trim().is_empty() {
            base.alt_title = Some(incoming.title);
        } else if let Some(alt) = incoming.alt_title {
            if normalize_title(&alt) != base_norm {
                base.alt_title = Some(alt);
            }
        }
    }

    for lang in incoming.languages {
        if !base.languages.iter().any(|l| l.eq_ignore_ascii_case(&lang)) {
            base.languages.push(lang);
        }
    }

    for tag in incoming.tags {
        if base.tags.len() >= 8 {
            break;
        }
        if !base.tags.iter().any(|t| t.eq_ignore_ascii_case(&tag)) {
            base.tags.push(tag);
        }
    }
}

pub fn merge_series_results(items: Vec<SeriesSummary>) -> Vec<SeriesSummary> {
    struct GroupMeta {
        bucket: u8,
        keys: HashSet<String>,
        source_ids: HashSet<String>,
    }

    let mut merged: Vec<SeriesSummary> = Vec::new();
    let mut metas: Vec<GroupMeta> = Vec::new();

    for mut item in items {
        ensure_sources_populated(&mut item);
        let bucket = kind_bucket(&item.kind);
        let keys = title_keys(&item);

        let match_idx = metas.iter().position(|meta| {
            meta.bucket == bucket
                && !meta.source_ids.contains(&item.source_id)
                && keys.iter().any(|k| meta.keys.contains(k))
        });

        if let Some(idx) = match_idx {
            metas[idx].source_ids.insert(item.source_id.clone());
            for k in keys {
                metas[idx].keys.insert(k);
            }
            merge_summary_into(&mut merged[idx], item);
        } else {
            let mut source_ids = HashSet::new();
            source_ids.insert(item.source_id.clone());
            for s in &item.sources {
                source_ids.insert(s.source_id.clone());
            }
            metas.push(GroupMeta {
                bucket,
                keys: keys.into_iter().collect(),
                source_ids,
            });
            merged.push(item);
        }
    }

    merged
}

pub fn matches_series(target: &SeriesSummary, candidate: &SeriesSummary) -> bool {
    if kind_bucket(&target.kind) != kind_bucket(&candidate.kind) {
        return false;
    }
    let target_keys = title_keys(target);
    let cand_keys = title_keys(candidate);
    target_keys.iter().any(|tk| cand_keys.contains(tk))
}

pub fn parse_chapter_number(ch: &ChapterSummary) -> Option<f64> {
    if let Some(raw) = &ch.chapter_number {
        if let Ok(n) = raw.trim().parse::<f64>() {
            return Some(n);
        }
    }
    static CH_NUM_RE: OnceLock<Regex> = OnceLock::new();
    let re = CH_NUM_RE.get_or_init(|| {
        Regex::new(r"(?i)(?:cap(?:[ií]tulo)?\.?|ch(?:apter)?\.?|ep(?:isode)?\.?|#)\s*(\d+(?:\.\d+)?)")
            .unwrap()
    });
    if let Some(caps) = re.captures(&ch.title) {
        if let Ok(n) = caps[1].parse::<f64>() {
            return Some(n);
        }
    }
    static NUM_ONLY_RE: OnceLock<Regex> = OnceLock::new();
    let re_num = NUM_ONLY_RE.get_or_init(|| Regex::new(r"^\s*(\d+(?:\.\d+)?)\b").unwrap());
    re_num
        .captures(&ch.title)
        .and_then(|caps| caps[1].parse::<f64>().ok())
}

fn lang_rank(lang: &str) -> u8 {
    match lang.to_lowercase().as_str() {
        "es-la" => 0,
        "es" => 1,
        "en" => 2,
        "local" => 3,
        _ => 4,
    }
}

pub fn sort_chapters(chapters: &mut [ChapterSummary]) {
    chapters.sort_by(|a, b| {
        let na = parse_chapter_number(a);
        let nb = parse_chapter_number(b);
        match (na, nb) {
            (Some(va), Some(vb)) => vb
                .partial_cmp(&va)
                .unwrap_or(Ordering::Equal)
                .then_with(|| lang_rank(&a.language).cmp(&lang_rank(&b.language)))
                .then_with(|| a.source_name.cmp(&b.source_name)),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => lang_rank(&a.language)
                .cmp(&lang_rank(&b.language))
                .then_with(|| a.source_name.cmp(&b.source_name)),
        }
    });
}

pub fn merge_series_details(
    details: Vec<SeriesDetail>,
    source_errors: Vec<String>,
) -> Option<SeriesDetail> {
    let mut iter = details.into_iter();
    let first = iter.next()?;
    let mut summary = first.summary;
    ensure_sources_populated(&mut summary);

    let mut chapters = Vec::new();
    let mut seen = HashSet::new();

    for ch in first.chapters {
        let key = (ch.source_id.clone(), ch.id.clone());
        if seen.insert(key) {
            chapters.push(ch);
        }
    }

    for detail in iter {
        merge_summary_into(&mut summary, detail.summary);
        for ch in detail.chapters {
            let key = (ch.source_id.clone(), ch.id.clone());
            if seen.insert(key) {
                chapters.push(ch);
            }
        }
    }

    sort_chapters(&mut chapters);

    Some(SeriesDetail {
        summary,
        chapters,
        source_errors,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_series(source_id: &str, source_name: &str, id: &str, title: &str, alt: Option<&str>, kind: ContentKind) -> SeriesSummary {
        SeriesSummary {
            id: id.into(),
            source_id: source_id.into(),
            source_name: source_name.into(),
            title: title.into(),
            alt_title: alt.map(|s| s.into()),
            cover_url: Some(format!("https://{source_id}.example/cover.jpg")),
            description: format!("Desc from {source_name}"),
            kind,
            languages: vec!["es".into()],
            status: None,
            author: None,
            tags: vec![source_name.into()],
            url: format!("https://{source_id}.example/{id}"),
            content_rating: ContentRating::Safe,
            is_adult: false,
            sources: Vec::new(),
        }
    }

    #[test]
    fn normalizes_titles_with_accents_punctuation_and_tags() {
        assert_eq!(normalize_title("One-Punch Man [ES]"), "one punch man");
        assert_eq!(normalize_title("Re:Zero - Starting Life (Manhwa)"), "re zero starting life");
        assert_eq!(normalize_title("Érase una vez"), "erase una vez");
    }

    #[test]
    fn merges_matching_titles_across_different_sources_via_alt_title() {
        let s1 = sample_series("mangadex", "MangaDex", "md-1", "Nivelación en Solitario", Some("Solo Leveling"), ContentKind::Manhwa);
        let mut s2 = sample_series("olympus", "Olympus", "ol-1", "Solo Leveling", None, ContentKind::Manga);
        s2.languages = vec!["es-la".into()];

        let merged = merge_series_results(vec![s1, s2]);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].sources.len(), 2);
        assert!(merged[0].languages.contains(&"es".to_string()));
        assert!(merged[0].languages.contains(&"es-la".to_string()));
    }

    #[test]
    fn does_not_merge_novel_with_manga_or_same_source() {
        let manga = sample_series("mangadex", "MangaDex", "md-1", "Solo Leveling", None, ContentKind::Manhwa);
        let novel = sample_series("gutendex", "Gutenberg", "gt-1", "Solo Leveling", None, ContentKind::Novel);
        let same_src = sample_series("mangadex", "MangaDex", "md-2", "Solo Leveling", None, ContentKind::Manhwa);

        let merged = merge_series_results(vec![manga, novel, same_src]);
        assert_eq!(merged.len(), 3);
    }

    #[test]
    fn sorts_unified_chapters_by_number_desc_then_lang() {
        let mut chs = vec![
            ChapterSummary {
                id: "1".into(),
                source_id: "s1".into(),
                source_name: "MangaDex".into(),
                series_id: "m1".into(),
                title: "Cap. 10".into(),
                chapter_number: Some("10".into()),
                volume: None,
                language: "en".into(),
                scanlation_group: None,
                published_at: None,
                url: "".into(),
                external_url: None,
            },
            ChapterSummary {
                id: "2".into(),
                source_id: "s2".into(),
                source_name: "Olympus".into(),
                series_id: "m2".into(),
                title: "Capítulo 12.5".into(),
                chapter_number: None,
                volume: None,
                language: "es".into(),
                scanlation_group: None,
                published_at: None,
                url: "".into(),
                external_url: None,
            },
            ChapterSummary {
                id: "3".into(),
                source_id: "s2".into(),
                source_name: "Olympus".into(),
                series_id: "m2".into(),
                title: "Capítulo 10".into(),
                chapter_number: Some("10".into()),
                volume: None,
                language: "es".into(),
                scanlation_group: None,
                published_at: None,
                url: "".into(),
                external_url: None,
            },
        ];

        sort_chapters(&mut chs);
        assert_eq!(chs[0].id, "2");
        assert_eq!(chs[1].id, "3");
        assert_eq!(chs[2].id, "1");
    }
}
