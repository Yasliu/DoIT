use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use harper_core::linting::{LintGroup, Linter, Suggestion};
use harper_core::spell::{FstDictionary, MergedDictionary, MutableDictionary};
use harper_core::{Dialect, DictWordMetadata, Document, remove_overlaps};
use serde::{Deserialize, Serialize};

const MAX_VOCAB_WORD_LEN: usize = 100;
const MAX_BLOCK_CHARS: usize = 20_000;
const MAX_TOTAL_CHARS: usize = 120_000;
const MAX_SUGGESTIONS: usize = 5;

#[derive(Debug, Clone, Deserialize)]
pub struct WritingBlockInput {
    pub block_id: usize,
    pub text: String,
    #[serde(default)]
    pub ignored_ranges: Vec<(usize, usize)>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CheckWritingRequest {
    pub blocks: Vec<WritingBlockInput>,
    #[serde(default = "default_true")]
    pub spelling: bool,
    #[serde(default = "default_true")]
    pub grammar: bool,
    #[serde(default)]
    pub dialect: Option<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct WritingSuggestion {
    pub label: String,
    pub replacement: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct WritingLint {
    pub block_id: usize,
    pub start: usize,
    pub end: usize,
    pub kind: &'static str,
    pub text: String,
    pub message: String,
    pub suggestions: Vec<WritingSuggestion>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DialectChoice {
    American,
    British,
    Canadian,
    Australian,
    Indian,
}

impl DialectChoice {
    fn from_opt(raw: Option<&str>) -> Self {
        match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
            Some("british") | Some("uk") | Some("en-gb") => Self::British,
            Some("canadian") | Some("ca") | Some("en-ca") => Self::Canadian,
            Some("australian") | Some("au") | Some("en-au") => Self::Australian,
            Some("indian") | Some("in") | Some("en-in") => Self::Indian,
            _ => Self::American,
        }
    }

    fn to_harper(self) -> Dialect {
        match self {
            Self::American => Dialect::American,
            Self::British => Dialect::British,
            Self::Canadian => Dialect::Canadian,
            Self::Australian => Dialect::Australian,
            Self::Indian => Dialect::Indian,
        }
    }
}

struct VocabState {
    path: PathBuf,
    words: Vec<String>,
    version: u64,
}

struct CachedEngine {
    vocab_version: u64,
    dialect: DialectChoice,
    spelling: bool,
    grammar: bool,
    dictionary: Arc<MergedDictionary>,
    linter: LintGroup,
    vocab_lower: HashSet<String>,
    multi_vocab_lower: Vec<String>,
}

struct WritingInner {
    vocab: RwLock<VocabState>,
    engine: Mutex<Option<CachedEngine>>,
}

#[derive(Clone)]
pub struct WritingService {
    inner: Arc<WritingInner>,
}

impl WritingService {
    pub fn default_vocab_path() -> PathBuf {
        if let Some(dir) = crate::platform::config_dir() {
            let _ = fs::create_dir_all(&dir);
            return dir.join("vocabulary.txt");
        }
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join("doit_vocabulary.txt")
    }

    /// Loads `vocabulary.txt` if present; never initializes Harper's FST dictionary or linters.
    pub fn new(vocab_path: PathBuf) -> Self {
        let words = load_vocab_file(&vocab_path);
        Self {
            inner: Arc::new(WritingInner {
                vocab: RwLock::new(VocabState {
                    path: vocab_path,
                    words,
                    version: 1,
                }),
                engine: Mutex::new(None),
            }),
        }
    }

    pub fn get_vocabulary(&self) -> Result<Vec<String>, String> {
        let guard = self.inner.vocab.read().map_err(|e| e.to_string())?;
        Ok(guard.words.clone())
    }

    pub fn add_words(&self, raw_words: Vec<String>) -> Result<Vec<String>, String> {
        let mut guard = self.inner.vocab.write().map_err(|e| e.to_string())?;
        let mut seen: HashSet<String> = guard.words.iter().map(|w| w.to_lowercase()).collect();
        let mut changed = false;

        for raw in raw_words {
            if let Some(normalized) = normalize_vocab_word(&raw) {
                let lower = normalized.to_lowercase();
                if seen.insert(lower) {
                    guard.words.push(normalized);
                    changed = true;
                }
            }
        }

        if changed {
            sort_vocab_words(&mut guard.words);
            guard.version = guard.version.wrapping_add(1);
            persist_vocab_file(&guard.path, &guard.words)?;
        }

        Ok(guard.words.clone())
    }

    pub fn remove_word(&self, raw_word: &str) -> Result<Vec<String>, String> {
        let Some(target) = normalize_vocab_word(raw_word) else {
            return self.get_vocabulary();
        };
        let target_lower = target.to_lowercase();

        let mut guard = self.inner.vocab.write().map_err(|e| e.to_string())?;
        let prev_len = guard.words.len();
        guard.words.retain(|w| w.to_lowercase() != target_lower);
        if guard.words.len() != prev_len {
            guard.version = guard.version.wrapping_add(1);
            persist_vocab_file(&guard.path, &guard.words)?;
        }

        Ok(guard.words.clone())
    }

    pub fn check_blocks(&self, req: CheckWritingRequest) -> Result<Vec<WritingLint>, String> {
        if (!req.spelling && !req.grammar) || req.blocks.is_empty() {
            return Ok(Vec::new());
        }

        let dialect = DialectChoice::from_opt(req.dialect.as_deref());
        let (vocab_words, vocab_version) = {
            let guard = self.inner.vocab.read().map_err(|e| e.to_string())?;
            (guard.words.clone(), guard.version)
        };

        let mut engine_guard = self.inner.engine.lock().map_err(|e| e.to_string())?;
        let rebuild = match engine_guard.as_ref() {
            Some(cached) => {
                cached.vocab_version != vocab_version
                    || cached.dialect != dialect
                    || cached.spelling != req.spelling
                    || cached.grammar != req.grammar
            }
            None => true,
        };

        if rebuild {
            *engine_guard = Some(build_engine(
                &vocab_words,
                vocab_version,
                dialect,
                req.spelling,
                req.grammar,
            ));
        }

        let engine = engine_guard
            .as_mut()
            .expect("cached writing engine must be initialized");

        let mut results = Vec::new();
        let mut total_chars = 0usize;

        for block in &req.blocks {
            if block.text.trim().is_empty() {
                continue;
            }
            let char_count = block.text.chars().count();
            if char_count > MAX_BLOCK_CHARS {
                continue;
            }
            if total_chars.saturating_add(char_count) > MAX_TOTAL_CHARS {
                break;
            }
            total_chars += char_count;

            let mut ignored = block.ignored_ranges.clone();
            scan_inline_ignored_ranges(&block.text, &mut ignored);
            normalize_ranges(&mut ignored);

            let chars: Vec<char> = block.text.chars().collect();
            let mut char_to_utf16 = Vec::with_capacity(chars.len() + 1);
            let mut u16_acc = 0usize;
            char_to_utf16.push(0);
            for ch in &chars {
                u16_acc += ch.len_utf16();
                char_to_utf16.push(u16_acc);
            }

            let multi_vocab_spans = find_multi_vocab_spans(&block.text, &engine.multi_vocab_lower);

            let document = Document::new_plain_english(&block.text, engine.dictionary.as_ref());
            let mut lints = engine.linter.lint(&document);
            remove_overlaps(&mut lints);

            for lint in lints {
                let kind = if lint.lint_kind.is_spelling() {
                    "spelling"
                } else {
                    "grammar"
                };

                if (kind == "spelling" && !req.spelling) || (kind == "grammar" && !req.grammar) {
                    continue;
                }

                let start_c = lint.span.start.min(chars.len());
                let end_c = lint.span.end.min(chars.len());
                if start_c >= end_c {
                    continue;
                }

                let start_u16 = char_to_utf16[start_c];
                let end_u16 = char_to_utf16[end_c];
                if start_u16 >= end_u16 || overlaps_any(start_u16, end_u16, &ignored) {
                    continue;
                }

                let matched_text = lint.get_str(&chars);
                if kind == "spelling" {
                    let matched_lower = matched_text.trim().to_lowercase();
                    if engine.vocab_lower.contains(&matched_lower)
                        || overlaps_any(start_u16, end_u16, &multi_vocab_spans)
                    {
                        continue;
                    }
                }

                let suggestions = convert_suggestions(&lint.suggestions, &matched_text);
                results.push(WritingLint {
                    block_id: block.block_id,
                    start: start_u16,
                    end: end_u16,
                    kind,
                    text: matched_text,
                    message: lint.message,
                    suggestions,
                });
            }
        }

        Ok(results)
    }
}

fn build_engine(
    vocab_words: &[String],
    vocab_version: u64,
    dialect: DialectChoice,
    spelling: bool,
    grammar: bool,
) -> CachedEngine {
    let mut merged = MergedDictionary::new();
    // Curated FST dictionary MUST come first so standard English words retain full POS metadata.
    merged.add_dictionary(FstDictionary::curated());

    let mut user_dict = MutableDictionary::new();
    let mut vocab_lower = HashSet::with_capacity(vocab_words.len());
    let mut multi_vocab_lower = Vec::new();

    for word in vocab_words {
        let lower = word.to_lowercase();
        user_dict.append_word_str(word, DictWordMetadata::default());
        if lower != *word {
            user_dict.append_word_str(&lower, DictWordMetadata::default());
        }
        if word.contains(|c: char| c.is_whitespace() || !c.is_alphanumeric()) {
            multi_vocab_lower.push(lower.clone());
        }
        vocab_lower.insert(lower);
    }
    merged.add_dictionary(Arc::new(user_dict));

    let dictionary = Arc::new(merged);
    let harper_dialect = dialect.to_harper();

    let linter = if spelling && !grammar {
        let mut group = LintGroup::new_curated_empty_config(dictionary.clone(), harper_dialect);
        group.config.set_rule_enabled("SpellCheck", true);
        group
    } else {
        let mut group = LintGroup::new_curated(dictionary.clone(), harper_dialect);
        for noisy in [
            "SentenceCapitalization",
            "LongSentences",
            "Spaces",
            "NoFrenchSpaces",
            "UseTitleCase",
            "UnclosedQuotes",
        ] {
            group.config.set_rule_enabled(noisy, false);
        }
        if !spelling {
            group.config.set_rule_enabled("SpellCheck", false);
        }
        group
    };

    CachedEngine {
        vocab_version,
        dialect,
        spelling,
        grammar,
        dictionary,
        linter,
        vocab_lower,
        multi_vocab_lower,
    }
}

fn convert_suggestions(suggestions: &[Suggestion], matched_text: &str) -> Vec<WritingSuggestion> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for suggestion in suggestions {
        let (label, replacement) = match suggestion {
            Suggestion::ReplaceWith(chars) => {
                let s: String = chars.iter().collect();
                (s.clone(), s)
            }
            Suggestion::Remove => ("Remove".to_string(), String::new()),
            Suggestion::InsertAfter(chars) => {
                let ins: String = chars.iter().collect();
                let rep = format!("{matched_text}{ins}");
                (rep.clone(), rep)
            }
        };

        if seen.insert(replacement.clone()) {
            out.push(WritingSuggestion { label, replacement });
            if out.len() >= MAX_SUGGESTIONS {
                break;
            }
        }
    }

    out
}

fn normalize_vocab_word(raw: &str) -> Option<String> {
    let mut out = String::new();
    let mut prev_ws = false;
    for ch in raw.trim().chars() {
        if ch.is_control() {
            continue;
        }
        if ch.is_whitespace() {
            if !prev_ws && !out.is_empty() {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    let trimmed = out.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_VOCAB_WORD_LEN {
        return None;
    }
    Some(trimmed.to_string())
}

fn sort_vocab_words(words: &mut [String]) {
    words.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()).then_with(|| a.cmp(b)));
}

fn load_vocab_file(path: &Path) -> Vec<String> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut words = Vec::new();
    let mut seen = HashSet::new();
    for line in raw.lines() {
        let stripped = line.trim();
        if stripped.is_empty() || stripped.starts_with('#') {
            continue;
        }
        if let Some(norm) = normalize_vocab_word(stripped) {
            if seen.insert(norm.to_lowercase()) {
                words.push(norm);
            }
        }
    }
    sort_vocab_words(&mut words);
    words
}

fn persist_vocab_file(path: &Path, words: &[String]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut body = String::new();
    for word in words {
        body.push_str(word);
        body.push('\n');
    }

    let mut temp_path = path.to_path_buf();
    temp_path.set_extension("tmp");
    let mut file = File::create(&temp_path).map_err(|e| e.to_string())?;
    file.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    fs::rename(&temp_path, path).map_err(|e| e.to_string())?;
    Ok(())
}

fn normalize_ranges(ranges: &mut Vec<(usize, usize)>) {
    ranges.retain(|&(s, e)| s < e);
    ranges.sort_unstable_by_key(|&(s, e)| (s, e));
}

fn overlaps_any(start: usize, end: usize, ranges: &[(usize, usize)]) -> bool {
    for &(rs, re) in ranges {
        if rs >= end {
            break;
        }
        if re > start {
            return true;
        }
    }
    false
}

/// Scans plain text for DoIT inline tokens (`#tag`, `@date`, `!high`/`!low`, `:emoji:`, URLs,
/// emails) and appends their UTF-16 `[start, end)` ranges.
fn scan_inline_ignored_ranges(text: &str, out: &mut Vec<(usize, usize)>) {
    let bytes = text.as_bytes();
    let len = bytes.len();

    // Build byte-offset -> UTF-16-offset lookup only for non-ASCII safety.
    let mut byte_to_u16 = vec![0usize; len + 1];
    let mut u16_pos = 0usize;
    for (idx, ch) in text.char_indices() {
        byte_to_u16[idx] = u16_pos;
        u16_pos += ch.len_utf16();
        let next_idx = idx + ch.len_utf8();
        for b in idx + 1..=next_idx.min(len) {
            byte_to_u16[b] = u16_pos;
        }
    }
    byte_to_u16[len] = u16_pos;

    let mut i = 0usize;
    while i < len {
        let b = bytes[i];
        let at_word_start = i == 0 || bytes[i - 1].is_ascii_whitespace() || matches!(bytes[i - 1], b'(' | b'[' | b'"' | b'\'');

        // URLs: http://, https://, www.
        if text[i..].starts_with("http://") || text[i..].starts_with("https://") || (at_word_start && text[i..].starts_with("www.")) {
            let mut end = i;
            while end < len && !bytes[end].is_ascii_whitespace() && !matches!(bytes[end], b')' | b']' | b'>' | b'"' | b'\'') {
                end += 1;
            }
            out.push((byte_to_u16[i], byte_to_u16[end]));
            i = end;
            continue;
        }

        // Inline #tag, @due, !high, !low when preceded by boundary.
        if at_word_start && b == b'#' {
            let mut end = i + 1;
            while end < len && (bytes[end].is_ascii_alphanumeric() || matches!(bytes[end], b'_' | b'-')) {
                end += 1;
            }
            if end > i + 1 {
                out.push((byte_to_u16[i], byte_to_u16[end]));
                i = end;
                continue;
            }
        }

        if at_word_start && b == b'@' {
            let mut end = i + 1;
            while end < len && (bytes[end].is_ascii_alphanumeric() || matches!(bytes[end], b'-' | b'_')) {
                end += 1;
            }
            if end > i + 1 {
                out.push((byte_to_u16[i], byte_to_u16[end]));
                i = end;
                continue;
            }
        }

        if at_word_start && b == b'!' {
            let rest = &text[i + 1..];
            let lower_start = rest.get(..4).map(|s| s.eq_ignore_ascii_case("high")).unwrap_or(false)
                && rest.as_bytes().get(4).map(|c| !c.is_ascii_alphanumeric()).unwrap_or(true);
            let low_start = rest.get(..3).map(|s| s.eq_ignore_ascii_case("low")).unwrap_or(false)
                && rest.as_bytes().get(3).map(|c| !c.is_ascii_alphanumeric()).unwrap_or(true);
            if lower_start {
                let end = i + 5;
                out.push((byte_to_u16[i], byte_to_u16[end]));
                i = end;
                continue;
            }
            if low_start {
                let end = i + 4;
                out.push((byte_to_u16[i], byte_to_u16[end]));
                i = end;
                continue;
            }
        }

        // Emoji shortcodes :name:
        if b == b':' && i + 2 < len {
            let mut end = i + 1;
            while end < len && (bytes[end].is_ascii_alphanumeric() || matches!(bytes[end], b'_' | b'-' | b'+')) {
                end += 1;
            }
            if end > i + 1 && end < len && bytes[end] == b':' {
                let close = end + 1;
                out.push((byte_to_u16[i], byte_to_u16[close]));
                i = close;
                continue;
            }
        }

        // Advance one UTF-8 char safely.
        let ch_len = text[i..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        i += ch_len;
    }

    // Simple email scan: local@domain.tld
    let mut start = 0usize;
    for part in text.split_inclusive(|c: char| c.is_whitespace()) {
        let trimmed = part.trim_end_matches(|c: char| c.is_whitespace() || matches!(c, '.' | ',' | ';' | ')' | ']' | '>'));
        let leading = part.len() - part.trim_start_matches(|c: char| matches!(c, '(' | '[' | '<')).len();
        let candidate = trimmed.get(leading..).unwrap_or("");
        if let Some(at_pos) = candidate.find('@') {
            if at_pos > 0 && candidate[at_pos + 1..].contains('.') {
                let b_start = start + leading;
                let b_end = start + trimmed.len();
                if b_start < b_end && b_end <= len {
                    out.push((byte_to_u16[b_start], byte_to_u16[b_end]));
                }
            }
        }
        start += part.len();
    }
}

/// Finds UTF-16 spans for multi-word or punctuated custom vocabulary terms (e.g. `Next.js`).
fn find_multi_vocab_spans(text: &str, multi_vocab_lower: &[String]) -> Vec<(usize, usize)> {
    if multi_vocab_lower.is_empty() {
        return Vec::new();
    }
    let text_lower = text.to_lowercase();
    if !text_lower.is_char_boundary(text_lower.len()) {
        return Vec::new();
    }
    let mut spans = Vec::new();
    for term in multi_vocab_lower {
        if term.is_empty() {
            continue;
        }
        let mut search_from = 0usize;
        while let Some(rel) = text_lower.get(search_from..).and_then(|s| s.find(term.as_str())) {
            let match_start_b = search_from + rel;
            let match_end_b = match_start_b + term.len();
            if text_lower.is_char_boundary(match_start_b) && text_lower.is_char_boundary(match_end_b) {
                let start_u16: usize = text_lower[..match_start_b].chars().map(|c| c.len_utf16()).sum();
                let len_u16: usize = text_lower[match_start_b..match_end_b].chars().map(|c| c.len_utf16()).sum();
                spans.push((start_u16, start_u16 + len_u16));
            }
            search_from = match_start_b + term.len().max(1);
        }
    }
    normalize_ranges(&mut spans);
    spans
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vocab_path(name: &str) -> PathBuf {
        let mut p = std::env::temp_dir();
        p.push(format!(
            "doit_writing_test_{name}_{}.txt",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        p
    }

    #[test]
    fn detects_spelling_and_suggests_fix() {
        let path = temp_vocab_path("spelling");
        let svc = WritingService::new(path.clone());
        let lints = svc
            .check_blocks(CheckWritingRequest {
                blocks: vec![WritingBlockInput {
                    block_id: 0,
                    text: "I will recieve the package.".to_string(),
                    ignored_ranges: vec![],
                }],
                spelling: true,
                grammar: true,
                dialect: Some("american".to_string()),
            })
            .unwrap();

        let spelling: Vec<_> = lints.iter().filter(|l| l.kind == "spelling").collect();
        assert_eq!(spelling.len(), 1, "expected one spelling lint: {lints:?}");
        assert_eq!(spelling[0].text, "recieve");
        assert_eq!(&"I will recieve the package."[spelling[0].start..spelling[0].end], "recieve");
        assert!(spelling[0].suggestions.iter().any(|s| s.replacement == "receive"));
        let _ = fs::remove_file(path);
    }

    #[test]
    fn detects_grammar_errors() {
        let path = temp_vocab_path("grammar");
        let svc = WritingService::new(path.clone());
        let lints = svc
            .check_blocks(CheckWritingRequest {
                blocks: vec![WritingBlockInput {
                    block_id: 1,
                    text: "This is an test.".to_string(),
                    ignored_ranges: vec![],
                }],
                spelling: true,
                grammar: true,
                dialect: Some("american".to_string()),
            })
            .unwrap();

        let grammar: Vec<_> = lints.iter().filter(|l| l.kind == "grammar").collect();
        assert!(!grammar.is_empty(), "expected grammar lint: {lints:?}");
        assert!(grammar.iter().any(|l| l.suggestions.iter().any(|s| s.replacement == "a")));
        let _ = fs::remove_file(path);
    }

    #[test]
    fn custom_vocabulary_persists_case_insensitively_and_can_be_removed() {
        let path = temp_vocab_path("vocab");
        let svc = WritingService::new(path.clone());

        let words = svc.add_words(vec!["  Zxqvword  ".to_string(), "zxqvword".to_string()]).unwrap();
        assert_eq!(words, vec!["Zxqvword".to_string()]);

        // Reload from disk to confirm persistence.
        let reloaded = WritingService::new(path.clone());
        assert_eq!(reloaded.get_vocabulary().unwrap(), vec!["Zxqvword".to_string()]);

        let lints = reloaded
            .check_blocks(CheckWritingRequest {
                blocks: vec![WritingBlockInput {
                    block_id: 0,
                    text: "Use Zxqvword and zxqvword today.".to_string(),
                    ignored_ranges: vec![],
                }],
                spelling: true,
                grammar: false,
                dialect: Some("american".to_string()),
            })
            .unwrap();
        assert!(lints.is_empty(), "vocab word should not be flagged: {lints:?}");

        let remaining = reloaded.remove_word("ZXQVWORD").unwrap();
        assert!(remaining.is_empty());

        let after_remove = reloaded
            .check_blocks(CheckWritingRequest {
                blocks: vec![WritingBlockInput {
                    block_id: 0,
                    text: "Use Zxqvword today.".to_string(),
                    ignored_ranges: vec![],
                }],
                spelling: true,
                grammar: false,
                dialect: Some("american".to_string()),
            })
            .unwrap();
        assert_eq!(after_remove.len(), 1);
        assert_eq!(after_remove[0].text, "Zxqvword");

        let _ = fs::remove_file(path);
    }

    #[test]
    fn returns_utf16_offsets_across_astral_emojis() {
        let path = temp_vocab_path("utf16");
        let svc = WritingService::new(path.clone());
        // '🔥' is 1 Rust char, 2 UTF-16 code units; "🔥 recieve" => 'recieve' starts at UTF-16 index 3, ends at 10.
        let lints = svc
            .check_blocks(CheckWritingRequest {
                blocks: vec![WritingBlockInput {
                    block_id: 0,
                    text: "🔥 recieve".to_string(),
                    ignored_ranges: vec![],
                }],
                spelling: true,
                grammar: false,
                dialect: None,
            })
            .unwrap();
        assert_eq!(lints.len(), 1, "lints={lints:?}");
        assert_eq!(lints[0].start, 3);
        assert_eq!(lints[0].end, 10);
        assert_eq!(lints[0].text, "recieve");
        let _ = fs::remove_file(path);
    }

    #[test]
    fn respects_ignored_ranges_and_doit_tokens() {
        let path = temp_vocab_path("ignored");
        let svc = WritingService::new(path.clone());
        let text = "Check foobarbaz and #mytag !high @2026-12-08 https://example.com/typoo here.";
        let start_u16: usize = "Check ".chars().map(|c| c.len_utf16()).sum();
        let end_u16: usize = start_u16 + "foobarbaz".chars().map(|c| c.len_utf16()).sum::<usize>();
        let lints = svc
            .check_blocks(CheckWritingRequest {
                blocks: vec![WritingBlockInput {
                    block_id: 0,
                    text: text.to_string(),
                    ignored_ranges: vec![(start_u16, end_u16)],
                }],
                spelling: true,
                grammar: false,
                dialect: None,
            })
            .unwrap();
        assert!(lints.is_empty(), "expected inline code and tokens ignored, got {lints:?}");
        let _ = fs::remove_file(path);
    }

    #[test]
    fn respects_spelling_grammar_and_off_modes() {
        let path = temp_vocab_path("modes");
        let svc = WritingService::new(path.clone());
        let text = "This is an test for recieve.";

        let off = svc
            .check_blocks(CheckWritingRequest {
                blocks: vec![WritingBlockInput {
                    block_id: 0,
                    text: text.to_string(),
                    ignored_ranges: vec![],
                }],
                spelling: false,
                grammar: false,
                dialect: None,
            })
            .unwrap();
        assert!(off.is_empty());

        let spell_only = svc
            .check_blocks(CheckWritingRequest {
                blocks: vec![WritingBlockInput {
                    block_id: 0,
                    text: text.to_string(),
                    ignored_ranges: vec![],
                }],
                spelling: true,
                grammar: false,
                dialect: None,
            })
            .unwrap();
        assert!(!spell_only.is_empty());
        assert!(spell_only.iter().all(|l| l.kind == "spelling"));

        let grammar_only = svc
            .check_blocks(CheckWritingRequest {
                blocks: vec![WritingBlockInput {
                    block_id: 0,
                    text: text.to_string(),
                    ignored_ranges: vec![],
                }],
                spelling: false,
                grammar: true,
                dialect: None,
            })
            .unwrap();
        assert!(!grammar_only.is_empty());
        assert!(grammar_only.iter().all(|l| l.kind == "grammar"));

        let _ = fs::remove_file(path);
    }

    #[test]
    fn switches_english_dialect() {
        let path = temp_vocab_path("dialect");
        let svc = WritingService::new(path.clone());

        let us = svc
            .check_blocks(CheckWritingRequest {
                blocks: vec![WritingBlockInput {
                    block_id: 0,
                    text: "The colour is bright.".to_string(),
                    ignored_ranges: vec![],
                }],
                spelling: true,
                grammar: false,
                dialect: Some("american".to_string()),
            })
            .unwrap();
        assert_eq!(us.len(), 1, "expected colour flagged in American English: {us:?}");

        let uk = svc
            .check_blocks(CheckWritingRequest {
                blocks: vec![WritingBlockInput {
                    block_id: 0,
                    text: "The colour is bright.".to_string(),
                    ignored_ranges: vec![],
                }],
                spelling: true,
                grammar: false,
                dialect: Some("british".to_string()),
            })
            .unwrap();
        assert!(uk.is_empty(), "expected colour accepted in British English: {uk:?}");

        let _ = fs::remove_file(path);
    }
}
