//! Task token parsing and Overview task ordering for `doit mcp`.
//!
//! Mirrors `src/lib/taskDates.ts`, `src/lib/tags.ts`, `src/lib/taskPriority.ts`, and
//! `compareOpenTasks` in `src/lib/workspaceOverview.ts`, and is checked against
//! `src/lib/taskTokens.fixture.json` in tests.

use std::cmp::Ordering;
use std::collections::HashSet;

use chrono::{Datelike, Duration, Local, NaiveDate};

use crate::models::ContentItem;

pub fn today_local_date() -> NaiveDate {
    Local::now().date_naive()
}

pub fn today_local_key() -> String {
    today_local_date().format("%Y-%m-%d").to_string()
}

pub fn format_date_key(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

/// Strict `YYYY-MM-DD` calendar date parsing.
pub fn parse_date_key(raw: &str) -> Option<NaiveDate> {
    let trimmed = raw.trim();
    if trimmed.len() != 10 {
        return None;
    }
    let b = trimmed.as_bytes();
    if b[4] != b'-'
        || b[7] != b'-'
        || !b[0..4].iter().all(u8::is_ascii_digit)
        || !b[5..7].iter().all(u8::is_ascii_digit)
        || !b[8..10].iter().all(u8::is_ascii_digit)
    {
        return None;
    }
    NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").ok()
}

fn mask_inline_code_chars(chars: &mut [char]) {
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '`' {
            let mut j = i + 1;
            while j < chars.len() && chars[j] != '`' {
                j += 1;
            }
            if j < chars.len() && j > i + 1 {
                for ch in &mut chars[i..=j] {
                    *ch = ' ';
                }
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }
}

fn starts_with_ignore_ascii_case(slice: &[char], pat: &str) -> bool {
    let p: Vec<char> = pat.chars().collect();
    if slice.len() < p.len() {
        return false;
    }
    slice[..p.len()]
        .iter()
        .zip(&p)
        .all(|(a, b)| a.to_ascii_lowercase() == b.to_ascii_lowercase())
}

/// Mirrors `stripIgnoredTagContexts` (`src/lib/tags.ts`): replaces inline code spans,
/// Markdown links/images `[label](url)`, and `http(s)://...` URLs with spaces.
pub fn strip_ignored_tag_contexts(text: &str) -> Vec<char> {
    let mut chars: Vec<char> = text.chars().collect();
    mask_inline_code_chars(&mut chars);

    // `!?\[[^\]]*\]\([^)]*\)`
    let mut i = 0;
    while i < chars.len() {
        let bracket = if chars[i] == '!' && chars.get(i + 1) == Some(&'[') {
            Some(i + 1)
        } else if chars[i] == '[' {
            Some(i)
        } else {
            None
        };
        if let Some(br_open) = bracket {
            if let Some(rel_close) = chars[br_open + 1..].iter().position(|&c| c == ']') {
                let br_close = br_open + 1 + rel_close;
                if chars.get(br_close + 1) == Some(&'(') {
                    if let Some(rel_par) = chars[br_close + 2..].iter().position(|&c| c == ')') {
                        let par_close = br_close + 2 + rel_par;
                        for ch in &mut chars[i..=par_close] {
                            *ch = ' ';
                        }
                        i = par_close + 1;
                        continue;
                    }
                }
            }
        }
        i += 1;
    }

    // `https?:\/\/\S+`
    let mut i = 0;
    while i < chars.len() {
        let scheme_len = if starts_with_ignore_ascii_case(&chars[i..], "https://") {
            Some(8)
        } else if starts_with_ignore_ascii_case(&chars[i..], "http://") {
            Some(7)
        } else {
            None
        };
        if let Some(slen) = scheme_len {
            let mut end = i + slen;
            if end < chars.len() && !chars[end].is_whitespace() {
                while end < chars.len() && !chars[end].is_whitespace() {
                    end += 1;
                }
                for ch in &mut chars[i..end] {
                    *ch = ' ';
                }
                i = end;
                continue;
            }
        }
        i += 1;
    }

    chars
}

fn has_leading_boundary(chars: &[char], idx: usize) -> bool {
    if idx == 0 {
        return true;
    }
    let prev = chars[idx - 1];
    prev.is_whitespace() || prev == '('
}

fn has_trailing_boundary(chars: &[char], end: usize) -> bool {
    if end >= chars.len() {
        return true;
    }
    let ch = chars[end];
    if ch.is_whitespace() || ch == ')' {
        return true;
    }
    if matches!(ch, '.' | ',' | ';' | ':' | '!' | '?') {
        return end + 1 >= chars.len() || chars[end + 1].is_whitespace();
    }
    false
}

/// Extracts the first valid inline `@20YY-MM-DD` due date outside inline code.
pub fn extract_task_due_date(text: &str) -> Option<String> {
    if text.is_empty() {
        return None;
    }
    let mut chars: Vec<char> = text.chars().collect();
    mask_inline_code_chars(&mut chars);

    let mut i = 0;
    while i + 11 <= chars.len() {
        if chars[i] == '@' && has_leading_boundary(&chars, i) {
            let tok = &chars[i + 1..i + 11];
            let shape_ok = tok[0] == '2'
                && tok[1] == '0'
                && tok[2].is_ascii_digit()
                && tok[3].is_ascii_digit()
                && tok[4] == '-'
                && tok[5].is_ascii_digit()
                && tok[6].is_ascii_digit()
                && tok[7] == '-'
                && tok[8].is_ascii_digit()
                && tok[9].is_ascii_digit();
            if shape_ok && has_trailing_boundary(&chars, i + 11) {
                let candidate: String = tok.iter().collect();
                if parse_date_key(&candidate).is_some() {
                    return Some(candidate);
                }
            }
        }
        i += 1;
    }
    None
}

/// Classifies a `YYYY-MM-DD` due date relative to `today`:
/// `"overdue" | "today" | "upcoming" | "later" | "none"`.
pub fn classify_due_date(due: Option<&str>, today: NaiveDate) -> &'static str {
    let Some(due_str) = due else { return "none" };
    let Some(target) = parse_date_key(due_str) else { return "none" };
    let diff = (target - today).num_days();
    if diff < 0 {
        "overdue"
    } else if diff == 0 {
        "today"
    } else if diff <= 7 {
        "upcoming"
    } else {
        "later"
    }
}

fn weekday_alias(word: &str) -> Option<i64> {
    match word {
        "sun" | "sunday" => Some(0),
        "mon" | "monday" => Some(1),
        "tue" | "tues" | "tuesday" => Some(2),
        "wed" | "wednesday" => Some(3),
        "thu" | "thur" | "thurs" | "thursday" => Some(4),
        "fri" | "friday" => Some(5),
        "sat" | "saturday" => Some(6),
        _ => None,
    }
}

/// Resolves `@today`, `@tod`, `@tomorrow`, `@tmrw`, `@mon..@sun`, `@next-week` relative to `today`.
pub fn resolve_natural_date_token(token: &str, today: NaiveDate) -> Option<String> {
    let normalized = token.trim().strip_prefix('@').unwrap_or(token.trim()).to_ascii_lowercase();
    if normalized.is_empty() {
        return None;
    }
    match normalized.as_str() {
        "today" | "tod" => Some(format_date_key(today)),
        "tomorrow" | "tmrw" => Some(format_date_key(today + Duration::days(1))),
        "next-week" | "nextweek" => {
            let cur_day = today.weekday().num_days_from_sunday() as i64;
            let mut days_to_next_monday = (8 - cur_day) % 7;
            if days_to_next_monday == 0 {
                days_to_next_monday = 7;
            }
            Some(format_date_key(today + Duration::days(days_to_next_monday)))
        }
        other => {
            if let Some(target_day) = weekday_alias(other) {
                let cur_day = today.weekday().num_days_from_sunday() as i64;
                let mut diff = (target_day - cur_day + 7) % 7;
                if diff == 0 {
                    diff = 7;
                }
                return Some(format_date_key(today + Duration::days(diff)));
            }
            parse_date_key(&normalized).map(format_date_key)
        }
    }
}

/// Expands `@today`/`@tomorrow`/`@fri`/`@next-week` tokens outside inline code spans into `@YYYY-MM-DD`.
pub fn expand_natural_due_dates_in_text(text: &str, today: NaiveDate) -> String {
    if text.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = text.chars().collect();
    let mut masked = chars.clone();
    mask_inline_code_chars(&mut masked);

    let mut out = String::with_capacity(text.len() + 16);
    let mut i = 0;
    while i < chars.len() {
        if masked[i] == '@'
            && has_leading_boundary(&masked, i)
            && chars.get(i + 1).is_some_and(char::is_ascii_alphabetic)
        {
            let mut end = i + 2;
            while end < masked.len()
                && (end - (i + 1)) < 16
                && (masked[end].is_ascii_alphabetic() || masked[end] == '-')
            {
                end += 1;
            }
            let token_len = end - (i + 1);
            if (2..=16).contains(&token_len) && has_trailing_boundary(&masked, end) {
                let word: String = chars[i + 1..end].iter().collect();
                if let Some(resolved) = resolve_natural_date_token(&word, today) {
                    out.push('@');
                    out.push_str(&resolved);
                    i = end;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

pub fn is_likely_hex_color(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    let len = lower.len();
    if !matches!(len, 3 | 6 | 8) || !lower.chars().all(|c| c.is_ascii_hexdigit()) {
        return false;
    }
    if lower.chars().any(|c| c.is_ascii_digit()) {
        return true;
    }
    let mut iter = lower.bytes();
    let Some(first) = iter.next() else { return false };
    iter.all(|b| b == first)
}

/// Extracts lowercase unique `#tags` from a single line of text.
pub fn extract_tags_from_text(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    let chars = strip_ignored_tag_contexts(text);
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '#'
            && has_leading_boundary(&chars, i)
            && chars.get(i + 1).is_some_and(char::is_ascii_alphabetic)
        {
            let mut end = i + 2;
            while end < chars.len()
                && (end - (i + 1)) < 32
                && (chars[end].is_ascii_alphanumeric() || chars[end] == '_' || chars[end] == '-')
            {
                end += 1;
            }
            if has_trailing_boundary(&chars, end) {
                let raw: String = chars[i + 1..end].iter().collect();
                if !is_likely_hex_color(&raw) {
                    let tag = raw.to_ascii_lowercase();
                    if seen.insert(tag.clone()) {
                        out.push(tag);
                    }
                }
                i = end;
                continue;
            }
        }
        i += 1;
    }
    out
}

/// Extracts unique lowercase `#tags` from a note (title + body), skipping fenced code blocks.
pub fn extract_note_tags(title: &str, content: &[ContentItem]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut push_all = |tags: Vec<String>| {
        for tag in tags {
            if seen.insert(tag.clone()) {
                out.push(tag);
            }
        }
    };

    push_all(extract_tags_from_text(title));

    let mut in_fence = false;
    for item in content {
        let trimmed = item.text.trim_start();
        if !item.is_todo && (trimmed.starts_with("```") || trimmed.starts_with("~~~")) {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        push_all(extract_tags_from_text(&item.text));
    }

    out
}

/// Extracts the effective priority (`"high"`, `"low"`, or `"normal"`) of a task line.
pub fn extract_task_priority(text: &str) -> &'static str {
    if text.is_empty() {
        return "normal";
    }
    let chars = strip_ignored_tag_contexts(text);
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '!' && has_leading_boundary(&chars, i) {
            if starts_with_ignore_ascii_case(&chars[i + 1..], "high")
                && has_trailing_boundary(&chars, i + 5)
            {
                return "high";
            }
            if starts_with_ignore_ascii_case(&chars[i + 1..], "low")
                && has_trailing_boundary(&chars, i + 4)
            {
                return "low";
            }
        }
        i += 1;
    }
    "normal"
}

pub struct OpenTaskOrderInput<'a> {
    pub due_bucket: &'a str,
    pub priority: &'a str,
    pub due_date: Option<&'a str>,
    pub last_edited: i64,
}

fn due_rank(bucket: &str) -> u8 {
    match bucket {
        "overdue" => 0,
        "today" => 1,
        "upcoming" => 2,
        "later" => 3,
        _ => 4,
    }
}

fn priority_rank(priority: &str) -> u8 {
    match priority {
        "high" => 0,
        "low" => 2,
        _ => 1,
    }
}

fn is_top_overview_task(t: &OpenTaskOrderInput<'_>) -> bool {
    t.due_bucket == "overdue" || t.due_bucket == "today" || t.priority == "high"
}

/// Shared Overview ordering: overdue, today, and `!high` first; inside each tier sort by due group, priority, date, then note recency.
pub fn compare_open_tasks(a: &OpenTaskOrderInput<'_>, b: &OpenTaskOrderInput<'_>) -> Ordering {
    (!is_top_overview_task(a))
        .cmp(&!is_top_overview_task(b))
        .then_with(|| due_rank(a.due_bucket).cmp(&due_rank(b.due_bucket)))
        .then_with(|| priority_rank(a.priority).cmp(&priority_rank(b.priority)))
        .then_with(|| match (a.due_date, b.due_date) {
            (Some(da), Some(db)) if da != db => da.cmp(db),
            _ => Ordering::Equal,
        })
        .then_with(|| b.last_edited.cmp(&a.last_edited))
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    #[test]
    fn matches_shared_task_tokens_fixture() {
        let raw = include_str!("../../../src/lib/taskTokens.fixture.json");
        let fixture: Value = serde_json::from_str(raw).expect("valid fixture json");
        let today = parse_date_key(fixture["today"].as_str().unwrap()).unwrap();

        for case in fixture["dueDates"].as_array().unwrap() {
            let text = case["text"].as_str().unwrap();
            let expected = case["expected"].as_str().map(str::to_string);
            assert_eq!(extract_task_due_date(text), expected, "dueDates case: {text}");
        }

        for case in fixture["lineTags"].as_array().unwrap() {
            let text = case["text"].as_str().unwrap();
            let expected: Vec<String> = case["expected"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_string())
                .collect();
            assert_eq!(extract_tags_from_text(text), expected, "lineTags case: {text}");
        }

        for case in fixture["noteTags"].as_array().unwrap() {
            let title = case["title"].as_str().unwrap();
            let lines: Vec<ContentItem> = case["lines"]
                .as_array()
                .unwrap()
                .iter()
                .enumerate()
                .map(|(i, l)| ContentItem {
                    id: format!("c{i}"),
                    text: l["text"].as_str().unwrap().to_string(),
                    is_todo: l["is_todo"].as_bool().unwrap(),
                    completed: false,
                    indent: String::new(),
                })
                .collect();
            let expected: Vec<String> = case["expected"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_string())
                .collect();
            assert_eq!(extract_note_tags(title, &lines), expected, "noteTags case: {title}");
        }

        for case in fixture["priorities"].as_array().unwrap() {
            let text = case["text"].as_str().unwrap();
            let expected = case["expected"].as_str().unwrap();
            assert_eq!(extract_task_priority(text), expected, "priorities case: {text}");
        }

        for case in fixture["dateWords"].as_array().unwrap() {
            let text = case["text"].as_str().unwrap();
            let expected = case["expected"].as_str().unwrap();
            assert_eq!(expand_natural_due_dates_in_text(text, today), expected, "dateWords case: {text}");
        }

        for case in fixture["dueGroups"].as_array().unwrap() {
            let due = case["due"].as_str();
            let expected = case["expected"].as_str().unwrap();
            assert_eq!(classify_due_date(due, today), expected, "dueGroups case: {due:?}");
        }

        let mut rows: Vec<_> = fixture["overviewOrder"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| {
                let id = r["id"].as_str().unwrap().to_string();
                let due = r["due"].as_str().map(str::to_string);
                let bucket = classify_due_date(due.as_deref(), today).to_string();
                let priority = r["priority"].as_str().unwrap().to_string();
                let last_edited = r["last_edited"].as_i64().unwrap();
                (id, due, bucket, priority, last_edited)
            })
            .collect();
        rows.sort_by(|a, b| {
            compare_open_tasks(
                &OpenTaskOrderInput {
                    due_bucket: &a.2,
                    priority: &a.3,
                    due_date: a.1.as_deref(),
                    last_edited: a.4,
                },
                &OpenTaskOrderInput {
                    due_bucket: &b.2,
                    priority: &b.3,
                    due_date: b.1.as_deref(),
                    last_edited: b.4,
                },
            )
        });
        let got_ids: Vec<String> = rows.into_iter().map(|r| r.0).collect();
        let expected_ids: Vec<String> = fixture["expectedOrderIds"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        assert_eq!(got_ids, expected_ids);
    }
}
