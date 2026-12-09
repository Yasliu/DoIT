//! Disk-direct note and shelf access for `doit mcp`.
//!
//! Never constructs `StorageManager`, never writes `activity.json` or trash, and never creates
//! folders. `settings.json` is written only to change the shelf list (`create_shelf`,
//! `delete_shelf`), keeping every other setting as it is. Every tool call reads `settings.json` and
//! the notes folder fresh from disk and edits existing files atomically in place.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use chrono::NaiveDate;
use serde::Serialize;

use crate::models::{
    clean_yaml_scalar, compute_note_filename, content_version, parse_todo_line, AppSettings,
    ContentItem, GridCoordinates, NoteItem,
};
use crate::storage::{
    lanes,
    shelves::{Shelves, UNCATEGORIZED},
    StorageManager,
};

use super::tasks::{
    classify_due_date, compare_open_tasks, expand_natural_due_dates_in_text, extract_note_tags,
    extract_tags_from_text, extract_task_due_date, extract_task_priority, parse_date_key,
    OpenTaskOrderInput,
};

static MCP_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug)]
pub struct StoreContext {
    pub settings_path: PathBuf,
}

impl Default for StoreContext {
    fn default() -> Self {
        Self {
            settings_path: StorageManager::settings_path_readonly(),
        }
    }
}

pub struct LoadedWorkspace {
    pub notes_dir: PathBuf,
    pub shelves: Shelves,
    /// Every Board lane, as the app shows them (see `storage::lanes`).
    pub lanes: Vec<lanes::Lane>,
    pub notes: Vec<NoteItem>,
    pub file_map: HashMap<String, PathBuf>,
}

#[derive(Debug, Clone)]
pub struct DiskTask {
    pub file_line: usize,
    pub checkbox_offset: usize,
    pub completed: bool,
    pub text: String,
    pub handle: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShelfSummary {
    pub name: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct NoteSummary {
    pub id: String,
    pub title: String,
    pub shelf: String,
    pub lane: String,
    pub tags: Vec<String>,
    pub open_task_count: usize,
    pub settled: bool,
    pub last_edited: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ListNotesResult {
    pub notes: Vec<NoteSummary>,
    pub total: usize,
    pub remaining: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct NoteTaskEntry {
    pub task: String,
    pub text: String,
    pub completed: bool,
    pub due: Option<String>,
    pub tags: Vec<String>,
    pub priority: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReadNoteResult {
    pub id: String,
    pub title: String,
    pub shelf: String,
    pub lane: String,
    pub tags: Vec<String>,
    pub settled: bool,
    pub last_edited: i64,
    pub body: String,
    pub tasks: Vec<NoteTaskEntry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ListTaskEntry {
    pub task: String,
    pub text: String,
    pub completed: bool,
    pub due: Option<String>,
    pub due_group: &'static str,
    pub tags: Vec<String>,
    pub priority: &'static str,
    pub note_id: String,
    pub note_title: String,
    pub shelf: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ListTasksResult {
    pub tasks: Vec<ListTaskEntry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CreateNoteResult {
    pub note_id: String,
    pub title: String,
    pub shelf: String,
    pub body: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AddTaskResult {
    pub note_id: String,
    pub task: String,
    pub text: String,
    pub due: Option<String>,
    pub tags: Vec<String>,
    pub priority: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct CompleteTaskResult {
    pub note_id: String,
    pub task: String,
    pub text: String,
    pub completed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SetLaneResult {
    pub note_id: String,
    pub title: String,
    pub lane: String,
    pub previous_lane: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CreateShelfResult {
    /// The shelf's name as stored; a shelf that already existed keeps its own spelling.
    pub shelf: String,
    /// False when a shelf by that name (in any case) was already there.
    pub created: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeleteShelfResult {
    pub shelf: String,
    /// How many of its notes, settled ones included, now sit on Uncategorized.
    pub moved_to_uncategorized: usize,
}

/// A lane given by an agent, as one of the workspace's lane ids; an unknown value lists them, so a
/// typo never makes a new lane.
fn parse_lane(known: &[lanes::Lane], lane: &str) -> Result<String, String> {
    let id = lanes::normalize_id(lane).unwrap_or_else(|| "todo".to_string());
    if known.iter().any(|l| l.id == id) {
        return Ok(id);
    }
    let valid = known.iter().map(|l| format!("\"{}\"", l.id)).collect::<Vec<_>>().join(", ");
    Err(format!("Unknown lane \"{}\". Lanes: {valid}. Call list_lanes for their names.", lane.trim()))
}

/// The lane a note sits in, as the Board places it.
pub fn normalized_lane(note: &NoteItem) -> String {
    lanes::lane_of(note)
}

#[derive(Debug, Clone, Serialize)]
pub struct LaneSummary {
    pub id: String,
    pub name: String,
    pub on_board: bool,
    pub count: usize,
}

/// Every lane in Board order, those on the Board first, with its active (unsettled) note count.
pub fn list_lanes(ctx: &StoreContext) -> Result<Vec<LaneSummary>, String> {
    let ws = load_workspace(ctx)?;
    let mut counts: HashMap<String, usize> = HashMap::new();
    for note in ws.notes.iter().filter(|n| n.is_settled != Some(true)) {
        *counts.entry(normalized_lane(note)).or_insert(0) += 1;
    }
    let (on, off): (Vec<_>, Vec<_>) = ws.lanes.into_iter().partition(|l| l.on_board);
    Ok(on
        .into_iter()
        .chain(off)
        .map(|l| LaneSummary { count: counts.get(&l.id).copied().unwrap_or(0), id: l.id, name: l.name, on_board: l.on_board })
        .collect())
}

pub fn peek_notes_folder(ctx: &StoreContext) -> String {
    if !ctx.settings_path.is_file() {
        return "(DoIT settings missing — open DoIT once first)".to_string();
    }
    match StorageManager::load_settings_from_disk(&ctx.settings_path) {
        Some(s) => s.storage_path,
        None => "(unreadable settings.json)".to_string(),
    }
}

pub fn load_workspace(ctx: &StoreContext) -> Result<LoadedWorkspace, String> {
    if !ctx.settings_path.is_file() {
        return Err("Open DoIT once first.".to_string());
    }
    let mut settings: AppSettings = StorageManager::load_settings_from_disk(&ctx.settings_path)
        .ok_or_else(|| "Open DoIT once first.".to_string())?;
    let notes_dir = PathBuf::from(&settings.storage_path);
    if let Some(err) = StorageManager::unsupported_virtual_storage_error(&notes_dir) {
        return Err(err);
    }
    if !notes_dir.is_dir() {
        return Err("Open DoIT once first.".to_string());
    }

    let (notes, file_map) = StorageManager::load_markdown_repository(&notes_dir);
    let shelves = Shelves::load(
        settings.shelves.take(),
        settings.shelf_order.as_deref().unwrap_or_default(),
        &settings.category_icons.clone().unwrap_or_default(),
        notes.iter().map(|n| n.category.as_str()),
    );
    let lanes = lanes::resolve(settings.lanes.as_deref(), &notes);

    Ok(LoadedWorkspace {
        notes_dir,
        shelves,
        lanes,
        notes,
        file_map,
    })
}

fn fnv1a_32(bytes: &[u8]) -> u32 {
    let mut h: u32 = 0x811c9dc5;
    for &b in bytes {
        h ^= b as u32;
        h = h.wrapping_mul(0x01000193);
    }
    h
}

pub fn task_handle(file_line: usize, text: &str) -> String {
    format!("{file_line}:{:08x}", fnv1a_32(text.trim().as_bytes()))
}

fn parse_task_handle(handle: &str) -> Option<(usize, String)> {
    let (line_s, hash_s) = handle.trim().split_once(':')?;
    let line = line_s.parse::<usize>().ok()?;
    if hash_s.len() != 8 || !hash_s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some((line, hash_s.to_ascii_lowercase()))
}

struct LineSpan<'a> {
    byte_start: usize,
    byte_end: usize, // before \r or \n
    eol_end: usize,    // including \r?\n
    text: &'a str,
}

fn line_spans(raw: &str) -> Vec<LineSpan<'_>> {
    let mut out = Vec::new();
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let start = i;
        while i < bytes.len() && bytes[i] != b'\n' {
            i += 1;
        }
        let mut end = i;
        if end > start && bytes[end - 1] == b'\r' {
            end -= 1;
        }
        let eol_end = if i < bytes.len() && bytes[i] == b'\n' { i + 1 } else { i };
        out.push(LineSpan {
            byte_start: start,
            byte_end: end,
            eol_end,
            text: &raw[start..end],
        });
        i = eol_end;
    }
    out
}

/// Frontmatter line range `(0, closing_dash_idx)` if valid Markdown frontmatter exists.
fn frontmatter_range(spans: &[LineSpan<'_>], ext: &str) -> Option<(usize, usize)> {
    if ext != "md" || spans.is_empty() {
        return None;
    }
    let first = spans[0].text.strip_prefix('\u{feff}').unwrap_or(spans[0].text).trim();
    if first != "---" {
        return None;
    }
    spans
        .iter()
        .enumerate()
        .skip(1)
        .take(60)
        .find(|(_, sp)| sp.text.trim() == "---")
        .map(|(end_idx, _)| (0, end_idx))
}

/// Scans task lines (`- [ ]` / `- [x]` / `- [X]`) directly from a note file, recording exact
/// 1-based file line numbers and checkbox byte offsets.
pub fn extract_disk_tasks(raw: &str, ext: &str) -> Vec<DiskTask> {
    let spans = line_spans(raw);
    let body_idx = match frontmatter_range(&spans, ext) {
        Some((_, close_idx)) => close_idx + 1,
        None => 0,
    };

    let mut out = Vec::new();
    for (idx, sp) in spans.iter().enumerate().skip(body_idx) {
        let slice = if idx == 0 {
            sp.text.strip_prefix('\u{feff}').unwrap_or(sp.text)
        } else {
            sp.text
        };
        let trimmed = slice.trim();
        let Some((completed, text)) = parse_todo_line(trimmed) else {
            continue;
        };
        let dash_rel = slice.find("- [").unwrap_or(0);
        let slice_start = sp.byte_start + (sp.text.len() - slice.len());
        let checkbox_offset = slice_start + dash_rel + 3;
        let file_line = idx + 1;
        let handle = task_handle(file_line, &text);
        out.push(DiskTask {
            file_line,
            checkbox_offset,
            completed,
            text,
            handle,
        });
    }
    out
}

fn note_ext_of_path(path: &Path) -> &'static str {
    match path.extension().and_then(|s| s.to_str()) {
        Some(e) if e.eq_ignore_ascii_case("txt") => "txt",
        _ => "md",
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn to_base36(mut n: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".to_string();
    }
    let mut out = Vec::new();
    while n > 0 {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_else(|_| "0".to_string())
}

fn generate_note_id(now_ms: i64) -> String {
    let seq = MCP_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0) as u64;
    let rand_mix = (nanos ^ ((std::process::id() as u64) << 12) ^ seq.wrapping_mul(0x9e3779b9)) % (36u64.pow(5));
    let mut rand_str = to_base36(rand_mix);
    while rand_str.len() < 5 {
        rand_str.insert(0, '0');
    }
    format!("note-{}-{rand_str}", to_base36(now_ms.max(0) as u64))
}

/// Removes MCP temp files older than a minute, whichever process left them: a killed `doit mcp`
/// never cleans up after itself, and its files would otherwise stay in the notes folder (and in
/// every synced copy of it) for good.
fn cleanup_stale_mcp_temps(dir: &Path) {
    let cutoff = SystemTime::now().checked_sub(Duration::from_secs(60));
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else { continue };
        if !(name_str.starts_with(".doit-mcp-") && name_str.ends_with(".doit-tmp")) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let stale = match (cutoff, meta.modified().ok()) {
            (Some(limit), Some(modified)) => modified < limit,
            _ => false,
        };
        if stale {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Atomically edits an existing note file in place, retrying up to 3 times if concurrent edits
/// change the file between read and write. A transform that returns the text unchanged writes
/// nothing.
fn modify_note_in_place<R, F>(notes_dir: &Path, path: &Path, mut transform: F) -> Result<R, String>
where
    F: FnMut(&str) -> Result<(String, R), String>,
{
    for _attempt in 0..3 {
        let bytes = fs::read(path).map_err(|_| "Note file could not be read.".to_string())?;
        let start_ver = content_version(&bytes);
        let raw = String::from_utf8_lossy(&bytes).into_owned();
        let (updated, result) = transform(&raw)?;
        if updated == raw {
            return Ok(result);
        }

        // Re-check disk bytes right before replacing so an outside edit is never clobbered.
        let latest_bytes = fs::read(path).map_err(|_| "Note file could not be read.".to_string())?;
        if content_version(&latest_bytes) != start_ver {
            continue;
        }

        let seq = MCP_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("note");
        let name_hash = content_version(name.as_bytes());
        let tmp = path.with_file_name(format!(".doit-mcp-{}.{}.{seq}.doit-tmp", &name_hash[..8], std::process::id()));

        let mut file = File::create(&tmp).map_err(|e| format!("Could not write temporary file: {e}"))?;
        if let Err(e) = file.write_all(updated.as_bytes()) {
            drop(file);
            let _ = fs::remove_file(&tmp);
            return Err(format!("Could not write note: {e}"));
        }
        let _ = file.sync_all();
        drop(file);

        // Final check immediately before rename if unchanged; rename replaces atomically.
        let confirm_bytes = fs::read(path).map_err(|_| "Note file disappeared during write.".to_string())?;
        if content_version(&confirm_bytes) != start_ver {
            let _ = fs::remove_file(&tmp);
            continue;
        }
        if let Err(e) = fs::rename(&tmp, path) {
            let _ = fs::remove_file(&tmp);
            return Err(format!("Could not finalize note file: {e}"));
        }
        cleanup_stale_mcp_temps(notes_dir);
        return Ok(result);
    }
    Err("That note is being edited; try again.".to_string())
}

fn update_frontmatter_last_edited(raw: &str, ext: &str, ts_ms: i64) -> String {
    let spans = line_spans(raw);
    let Some((_, close_idx)) = frontmatter_range(&spans, ext) else {
        return raw.to_string();
    };
    for sp in &spans[1..close_idx] {
        if let Some((k, _)) = sp.text.trim().split_once(':') {
            if k.trim().eq_ignore_ascii_case("last_edited") {
                let mut out = String::with_capacity(raw.len() + 16);
                out.push_str(&raw[..sp.byte_start]);
                out.push_str(&format!("last_edited: {ts_ms}"));
                out.push_str(&raw[sp.byte_end..]);
                return out;
            }
        }
    }
    raw.to_string()
}

pub fn list_shelves(ctx: &StoreContext) -> Result<Vec<ShelfSummary>, String> {
    let ws = load_workspace(ctx)?;
    let mut counts: HashMap<String, usize> = HashMap::new();
    for note in ws.notes.iter().filter(|n| n.is_settled != Some(true)) {
        *counts.entry(note.category.to_ascii_lowercase()).or_insert(0) += 1;
    }
    Ok(ws
        .shelves
        .list()
        .iter()
        .map(|s| ShelfSummary {
            name: s.name.clone(),
            count: counts.get(&s.name.to_ascii_lowercase()).copied().unwrap_or(0),
        })
        .collect())
}

/// A list filter's lane, if one was given: a lane's id, matched as `normalized_lane` places notes.
fn lane_filter(known: &[lanes::Lane], lane: Option<&str>) -> Result<Option<String>, String> {
    lane.map(str::trim).filter(|s| !s.is_empty()).map(|l| parse_lane(known, l)).transpose()
}

pub fn list_notes(
    ctx: &StoreContext,
    shelf: Option<&str>,
    tag: Option<&str>,
    query: Option<&str>,
    lane: Option<&str>,
    include_settled: bool,
) -> Result<ListNotesResult, String> {
    let ws = load_workspace(ctx)?;
    let lane_want = lane_filter(&ws.lanes, lane)?;
    let shelf_filter = shelf.map(str::trim).filter(|s| !s.is_empty());
    let tag_filter = tag.map(|t| t.trim().trim_start_matches('#').to_ascii_lowercase()).filter(|s| !s.is_empty());
    let query_filter = query.map(|q| q.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());

    let mut matched: Vec<NoteSummary> = ws
        .notes
        .iter()
        .filter(|n| include_settled || n.is_settled != Some(true))
        .filter(|n| shelf_filter.is_none_or(|s| n.category.eq_ignore_ascii_case(s)))
        .filter(|n| lane_want.as_deref().is_none_or(|l| normalized_lane(n) == l))
        .filter_map(|n| {
            let tags = extract_note_tags(&n.title, &n.content);
            if let Some(ref tf) = tag_filter {
                if !tags.iter().any(|t| t == tf) {
                    return None;
                }
            }
            if let Some(ref qf) = query_filter {
                let in_title = n.title.to_ascii_lowercase().contains(qf);
                let in_body = n.content.iter().any(|c| c.text.to_ascii_lowercase().contains(qf));
                if !in_title && !in_body {
                    return None;
                }
            }
            let open_task_count = n.content.iter().filter(|c| c.is_todo && !c.completed).count();
            Some(NoteSummary {
                id: n.id.clone(),
                title: n.title.clone(),
                shelf: n.category.clone(),
                lane: normalized_lane(n),
                tags,
                open_task_count,
                settled: n.is_settled == Some(true),
                last_edited: n.last_edited,
            })
        })
        .collect();

    matched.sort_by(|a, b| b.last_edited.cmp(&a.last_edited));
    let total = matched.len();
    let kept: Vec<NoteSummary> = matched.into_iter().take(50).collect();
    let remaining = total.saturating_sub(kept.len());

    Ok(ListNotesResult {
        notes: kept,
        total,
        remaining,
    })
}

pub fn read_note(ctx: &StoreContext, note_id: &str) -> Result<ReadNoteResult, String> {
    let ws = load_workspace(ctx)?;
    let note = ws
        .notes
        .iter()
        .find(|n| n.id == note_id)
        .ok_or_else(|| "No note with that id; list the notes again.".to_string())?;
    let path = ws
        .file_map
        .get(&note.id)
        .ok_or_else(|| "No note with that id; list the notes again.".to_string())?;
    let raw = fs::read_to_string(path).unwrap_or_else(|_| String::new());
    let ext = note.file_extension();
    let disk_tasks = extract_disk_tasks(&raw, ext);

    let body = note
        .content
        .iter()
        .map(|item| {
            if item.is_todo {
                let mark = if item.completed { "x" } else { " " };
                format!("{}- [{mark}] {}", item.indent, item.text)
            } else {
                item.text.clone()
            }
        })
        .collect::<Vec<_>>()
        .join("\n");

    let tasks: Vec<NoteTaskEntry> = disk_tasks
        .into_iter()
        .map(|dt| {
            let due = extract_task_due_date(&dt.text);
            let tags = extract_tags_from_text(&dt.text);
            let priority = extract_task_priority(&dt.text);
            NoteTaskEntry {
                task: dt.handle,
                text: dt.text,
                completed: dt.completed,
                due,
                tags,
                priority,
            }
        })
        .collect();

    Ok(ReadNoteResult {
        id: note.id.clone(),
        title: note.title.clone(),
        shelf: note.category.clone(),
        lane: normalized_lane(note),
        tags: extract_note_tags(&note.title, &note.content),
        settled: note.is_settled == Some(true),
        last_edited: note.last_edited,
        body,
        tasks,
    })
}

/// What `list_tasks` narrows to, as an agent gave it.
#[derive(Debug, Default)]
pub struct TaskFilter<'a> {
    pub due: Option<&'a str>,
    pub shelf: Option<&'a str>,
    pub note_id: Option<&'a str>,
    pub tag: Option<&'a str>,
    pub lane: Option<&'a str>,
    pub include_completed: bool,
}

pub fn list_tasks(ctx: &StoreContext, filter: &TaskFilter, today: NaiveDate) -> Result<ListTasksResult, String> {
    let TaskFilter { due: due_filter, shelf: shelf_filter, note_id: note_id_filter, tag: tag_filter, include_completed, .. } =
        *filter;
    if let Some(df) = due_filter {
        let lower = df.trim().to_ascii_lowercase();
        if !matches!(lower.as_str(), "overdue" | "today" | "upcoming" | "later" | "none" | "any") {
            return Err(format!(
                "Invalid due filter \"{df}\". Use overdue, today, upcoming, later, none, or any."
            ));
        }
    }

    let ws = load_workspace(ctx)?;
    let lane_want = lane_filter(&ws.lanes, filter.lane)?;
    let due_want = due_filter.map(|s| s.trim().to_ascii_lowercase());
    let shelf_want = shelf_filter.map(str::trim).filter(|s| !s.is_empty());
    let note_want = note_id_filter.map(str::trim).filter(|s| !s.is_empty());
    let tag_want = tag_filter.map(|t| t.trim().trim_start_matches('#').to_ascii_lowercase()).filter(|s| !s.is_empty());

    let mut rows: Vec<(i64, ListTaskEntry)> = Vec::new();
    for note in ws.notes.iter().filter(|n| n.is_settled != Some(true)) {
        if let Some(nw) = note_want {
            if note.id != nw {
                continue;
            }
        }
        if let Some(sw) = shelf_want {
            if !note.category.eq_ignore_ascii_case(sw) {
                continue;
            }
        }
        if lane_want.as_deref().is_some_and(|l| normalized_lane(note) != l) {
            continue;
        }
        let Some(path) = ws.file_map.get(&note.id) else { continue };
        let Ok(raw) = fs::read_to_string(path) else { continue };
        for dt in extract_disk_tasks(&raw, note.file_extension()) {
            if !include_completed && dt.completed {
                continue;
            }
            let due = extract_task_due_date(&dt.text);
            let due_group = classify_due_date(due.as_deref(), today);
            if let Some(ref dw) = due_want {
                if dw != "any" && dw != due_group {
                    continue;
                }
            }
            let tags = extract_tags_from_text(&dt.text);
            if let Some(ref tw) = tag_want {
                if !tags.iter().any(|t| t == tw) {
                    continue;
                }
            }
            let priority = extract_task_priority(&dt.text);
            rows.push((
                note.last_edited,
                ListTaskEntry {
                    task: dt.handle,
                    text: dt.text,
                    completed: dt.completed,
                    due,
                    due_group,
                    tags,
                    priority,
                    note_id: note.id.clone(),
                    note_title: note.title.clone(),
                    shelf: note.category.clone(),
                },
            ));
        }
    }

    rows.sort_by(|(la, a), (lb, b)| {
        a.completed.cmp(&b.completed).then_with(|| {
            compare_open_tasks(
                &OpenTaskOrderInput {
                    due_bucket: a.due_group,
                    priority: a.priority,
                    due_date: a.due.as_deref(),
                    last_edited: *la,
                },
                &OpenTaskOrderInput {
                    due_bucket: b.due_group,
                    priority: b.priority,
                    due_date: b.due.as_deref(),
                    last_edited: *lb,
                },
            )
        })
    });

    Ok(ListTasksResult {
        tasks: rows.into_iter().map(|(_, entry)| entry).collect(),
    })
}

fn existing_lowercase_filenames(dir: &Path) -> HashSet<String> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .map(|s| s.to_ascii_lowercase())
        .collect()
}

fn create_new_markdown_note(
    notes_dir: &Path,
    shelf: &str,
    title: &str,
    content: Vec<ContentItem>,
    ts: i64,
) -> Result<NoteItem, String> {
    let used = existing_lowercase_filenames(notes_dir);
    let id = generate_note_id(ts);
    let note = NoteItem {
        id,
        title: clean_yaml_scalar(title),
        content,
        category: shelf.to_string(),
        last_edited: ts,
        grid_coordinates: GridCoordinates {
            x: 0.0,
            y: 0.0,
            w: 320.0,
            h: 220.0,
        },
        font_family: Some("Instrument Sans".to_string()),
        is_bold: Some(false),
        is_italic: Some(false),
        media_url: None,
        media_urls: Vec::new(),
        is_collapsed: Some(false),
        is_pinned: Some(false),
        is_settled: Some(false),
        lane: None,
        format: Some("md".to_string()),
        source_path: None,
        external_header: None,
        file_version: None,
    };

    for number in 0usize..10_000 {
        let md_name = compute_note_filename(&note.category, &note.title, ts, number, "md");
        let txt_name = compute_note_filename(&note.category, &note.title, ts, number, "txt");
        let settled_txt = compute_note_filename(&note.category, &note.title, ts, number, "settled.txt");
        if used.contains(&md_name.to_ascii_lowercase())
            || used.contains(&txt_name.to_ascii_lowercase())
            || used.contains(&settled_txt.to_ascii_lowercase())
        {
            continue;
        }
        let target = notes_dir.join(&md_name);
        match OpenOptions::new().write(true).create_new(true).open(&target) {
            Ok(mut f) => {
                let md = note.to_markdown(number);
                f.write_all(md.as_bytes()).map_err(|e| format!("Could not write note: {e}"))?;
                let _ = f.sync_all();
                cleanup_stale_mcp_temps(notes_dir);
                return Ok(note);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Could not create note file: {e}")),
        }
    }
    Err("Could not allocate a unique filename for the note.".to_string())
}

pub fn create_note(
    ctx: &StoreContext,
    title: &str,
    shelf: Option<&str>,
    body: Option<&str>,
    today: NaiveDate,
) -> Result<CreateNoteResult, String> {
    let ws = load_workspace(ctx)?;
    let chosen_shelf = match shelf.map(str::trim).filter(|s| !s.is_empty()) {
        None => "Uncategorized".to_string(),
        Some(wanted) => ws.shelves.find(wanted).map(str::to_string).ok_or_else(|| unknown_shelf(&ws, wanted))?,
    };

    let raw_body = body.unwrap_or("");
    let mut items = Vec::new();
    for (idx, line) in raw_body.lines().enumerate() {
        if let Some((completed, task_text)) = parse_todo_line(line.trim()) {
            let indent = line[..line.len() - line.trim_start().len()].to_string();
            let expanded = expand_natural_due_dates_in_text(&task_text, today);
            items.push(ContentItem {
                id: format!("item_{idx}"),
                text: expanded,
                is_todo: true,
                completed,
                indent,
            });
        } else {
            items.push(ContentItem {
                id: format!("item_{idx}"),
                text: line.trim_end().to_string(),
                is_todo: false,
                completed: false,
                indent: String::new(),
            });
        }
    }
    if items.is_empty() {
        items.push(ContentItem {
            id: "item_0".to_string(),
            text: String::new(),
            is_todo: false,
            completed: false,
            indent: String::new(),
        });
    }

    let written_body = items
        .iter()
        .map(|it| {
            if it.is_todo {
                let mark = if it.completed { "x" } else { " " };
                format!("{}- [{mark}] {}", it.indent, it.text)
            } else {
                it.text.clone()
            }
        })
        .collect::<Vec<_>>()
        .join("\n");

    let created = create_new_markdown_note(&ws.notes_dir, &chosen_shelf, title, items, now_ms())?;
    Ok(CreateNoteResult {
        note_id: created.id,
        title: created.title,
        shelf: created.category,
        body: written_body,
    })
}

pub fn add_task(
    ctx: &StoreContext,
    raw_text: &str,
    note_id: Option<&str>,
    due: Option<&str>,
    priority: Option<&str>,
    today: NaiveDate,
) -> Result<AddTaskResult, String> {
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return Err("Task text cannot be empty.".to_string());
    }
    // A second line would land as a plain line or another task; a leading `- [ ]` would give the
    // task two checkboxes.
    if trimmed.contains(['\n', '\r']) || parse_todo_line(trimmed).is_some() {
        return Err("Give one line of task text, without `- [ ]`.".to_string());
    }

    let due_arg = match due.map(str::trim).filter(|s| !s.is_empty()) {
        Some(d) => {
            if parse_date_key(d).is_none() {
                return Err(format!("Invalid due date \"{d}\". Expected YYYY-MM-DD."));
            }
            Some(d.to_string())
        }
        None => None,
    };

    let prio_arg = match priority.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) if p.eq_ignore_ascii_case("high") => Some("high"),
        Some(p) if p.eq_ignore_ascii_case("low") => Some("low"),
        Some(other) => {
            return Err(format!("Invalid priority \"{other}\". Use \"high\" or \"low\"."));
        }
        None => None,
    };

    let expanded = expand_natural_due_dates_in_text(trimmed, today);
    if due_arg.is_some() && extract_task_due_date(&expanded).is_some() {
        return Err("Give the due date in `due` or in the text, not both.".to_string());
    }
    if prio_arg.is_some() && extract_task_priority(&expanded) != "normal" {
        return Err("Give the priority in `priority` or in the text, not both.".to_string());
    }

    let mut final_text = expanded;
    if let Some(ref d) = due_arg {
        final_text.push_str(&format!(" @{d}"));
    }
    if let Some(p) = prio_arg {
        final_text.push_str(&format!(" !{p}"));
    }

    let ws = load_workspace(ctx)?;
    let target_note: Option<&NoteItem> = match note_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => {
            let n = ws
                .notes
                .iter()
                .find(|n| n.id == id)
                .ok_or_else(|| "No note with that id; list the notes again.".to_string())?;
            if n.is_settled == Some(true) {
                return Err("That note is settled; agents do not modify settled notes.".to_string());
            }
            Some(n)
        }
        None => ws
            .notes
            .iter()
            .filter(|n| n.is_settled != Some(true))
            .find(|n| n.title.trim().eq_ignore_ascii_case("quick tasks")),
    };

    let due_out = extract_task_due_date(&final_text);
    let tags_out = extract_tags_from_text(&final_text);
    let prio_out = extract_task_priority(&final_text);

    if let Some(note) = target_note {
        let path = ws
            .file_map
            .get(&note.id)
            .ok_or_else(|| "No note with that id; list the notes again.".to_string())?
            .clone();
        let ext = note_ext_of_path(&path);
        let ts = now_ms();
        let line_to_add = format!("- [ ] {final_text}");
        let handle = modify_note_in_place(&ws.notes_dir, &path, |raw| {
            let eol = if raw.contains("\r\n") { "\r\n" } else { "\n" };
            let with_ts = update_frontmatter_last_edited(raw, ext, ts);
            let spans = line_spans(&with_ts);
            let body_byte = match frontmatter_range(&spans, ext) {
                Some((_, close_idx)) => spans[close_idx].eol_end,
                None => 0,
            };
            let next_raw = if with_ts[body_byte..].trim().is_empty() {
                if body_byte > 0 {
                    format!("{}{eol}{line_to_add}{eol}", &with_ts[..body_byte])
                } else {
                    format!("{line_to_add}{eol}")
                }
            } else if with_ts.ends_with('\n') {
                format!("{with_ts}{line_to_add}{eol}")
            } else {
                format!("{with_ts}{eol}{line_to_add}{eol}")
            };
            let tasks_now = extract_disk_tasks(&next_raw, ext);
            let handle = tasks_now
                .last()
                .map(|t| t.handle.clone())
                .unwrap_or_else(|| task_handle(1, &final_text));
            Ok((next_raw, handle))
        })?;
        return Ok(AddTaskResult {
            note_id: note.id.clone(),
            task: handle,
            text: final_text,
            due: due_out,
            tags: tags_out,
            priority: prio_out,
        });
    }

    // Create a fresh Quick Tasks note on the first non-Uncategorized shelf.
    let default_shelf = ws
        .shelves
        .list()
        .iter()
        .find(|s| !s.name.eq_ignore_ascii_case("Uncategorized"))
        .or_else(|| ws.shelves.list().first())
        .map(|s| s.name.clone())
        .unwrap_or_else(|| "Uncategorized".to_string());
    let created = create_new_markdown_note(
        &ws.notes_dir,
        &default_shelf,
        "Quick Tasks",
        vec![ContentItem {
            id: "item_0".to_string(),
            text: final_text.clone(),
            is_todo: true,
            completed: false,
            indent: String::new(),
        }],
        now_ms(),
    )?;
    // Frontmatter occupies lines 1..=9, blank line 10, task at line 11.
    let created_md = created.to_markdown(0);
    let handle = extract_disk_tasks(&created_md, "md")
        .last()
        .map(|t| t.handle.clone())
        .unwrap_or_else(|| task_handle(11, &final_text));
    Ok(AddTaskResult {
        note_id: created.id,
        task: handle,
        text: final_text,
        due: due_out,
        tags: tags_out,
        priority: prio_out,
    })
}

pub fn complete_task(
    ctx: &StoreContext,
    note_id: &str,
    task_handle_str: &str,
    completed: bool,
) -> Result<CompleteTaskResult, String> {
    let (wanted_line, wanted_hash) = parse_task_handle(task_handle_str)
        .ok_or_else(|| "That task changed or is gone; read the note again.".to_string())?;
    let ws = load_workspace(ctx)?;
    let note = ws
        .notes
        .iter()
        .find(|n| n.id == note_id)
        .ok_or_else(|| "No note with that id; list the notes again.".to_string())?;
    if note.is_settled == Some(true) {
        return Err("That note is settled; agents do not modify settled notes.".to_string());
    }
    let path = ws
        .file_map
        .get(&note.id)
        .ok_or_else(|| "No note with that id; list the notes again.".to_string())?
        .clone();
    let ext = note_ext_of_path(&path);
    let ts = now_ms();

    let (new_handle, task_text) = modify_note_in_place(&ws.notes_dir, &path, |raw| {
        let tasks = extract_disk_tasks(raw, ext);
        let matching: Vec<&DiskTask> = tasks
            .iter()
            .filter(|dt| format!("{:08x}", fnv1a_32(dt.text.trim().as_bytes())) == wanted_hash)
            .collect();
        let target = match matching.len() {
            0 => return Err("That task changed or is gone; read the note again.".to_string()),
            1 => matching[0],
            _ => matching
                .into_iter()
                .find(|dt| dt.file_line == wanted_line)
                .ok_or_else(|| "Multiple identical tasks match; read the note again.".to_string())?,
        };
        // Already ticked (or not): the file stays as it is, so nothing re-saves an unchanged note.
        if target.completed == completed {
            return Ok((raw.to_string(), (target.handle.clone(), target.text.clone())));
        }
        let mut bytes = raw.as_bytes().to_vec();
        bytes[target.checkbox_offset] = if completed { b'x' } else { b' ' };
        let after_tick = String::from_utf8(bytes).map_err(|_| "Invalid UTF-8 in note.".to_string())?;
        let final_raw = update_frontmatter_last_edited(&after_tick, ext, ts);
        Ok((final_raw, (target.handle.clone(), target.text.clone())))
    })?;

    Ok(CompleteTaskResult {
        note_id: note.id.clone(),
        task: new_handle,
        text: task_text,
        completed,
    })
}

pub fn set_lane(ctx: &StoreContext, note_id: &str, lane: &str) -> Result<SetLaneResult, String> {
    let ws = load_workspace(ctx)?;
    let lane = parse_lane(&ws.lanes, lane)?;
    let note = ws
        .notes
        .iter()
        .find(|n| n.id == note_id)
        .ok_or_else(|| "No note with that id; list the notes again.".to_string())?;
    let path = ws
        .file_map
        .get(&note.id)
        .ok_or_else(|| "No note with that id; list the notes again.".to_string())?
        .clone();
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("note").to_string();
    let ext = note_ext_of_path(&path);

    let previous_lane = modify_note_in_place(&ws.notes_dir, &path, |raw| {
        // Judged on the bytes about to be replaced, by the app's own parser, as the Board judges.
        let current = NoteItem::from_file(raw, &stem, ext, modified_ms(&path));
        if current.is_settled == Some(true) {
            return Err("That note is settled; it keeps its lane until it's brought back.".to_string());
        }
        let previous = normalized_lane(&current);
        if previous == lane {
            // `lane: "Doing"` stays as written for doing, and a text note as it is for todo.
            return Ok((raw.to_string(), previous));
        }
        if ext == "txt" {
            return Err("Text notes have no lane and stay in To do; switch it to Markdown in DoIT.".to_string());
        }
        Ok((write_lane(raw, &lane, current.last_edited), previous))
    })?;

    Ok(SetLaneResult {
        note_id: note.id.clone(),
        title: note.title.clone(),
        lane,
        previous_lane,
    })
}

/// A shelf an agent named that doesn't exist, with the ones that do, so a typo never makes one.
fn unknown_shelf(ws: &LoadedWorkspace, wanted: &str) -> String {
    let valid = ws.shelves.list().iter().map(|s| s.name.as_str()).collect::<Vec<_>>().join(", ");
    format!("Unknown shelf \"{wanted}\". Available shelves: {valid}")
}

/// Makes an empty shelf, as DoIT's New shelf does; one that already exists is left as it is.
pub fn create_shelf(ctx: &StoreContext, name: &str) -> Result<CreateShelfResult, String> {
    change_shelf_list(ctx, |shelves| {
        let created = shelves.create(name)?;
        let shelf = shelves.find(name).unwrap_or(name).trim().to_string();
        Ok(CreateShelfResult { shelf, created })
    })
}

/// Deletes a shelf as DoIT does: none of its notes is deleted, every one (settled ones too) goes to
/// Uncategorized. A Markdown note gets `category: "Uncategorized"`, keeping its text and edit time;
/// a text note, whose shelf is the first part of its file name, is renamed. The notes move first,
/// so the shelf never leaves the list while a note still names it.
pub fn delete_shelf(ctx: &StoreContext, name: &str) -> Result<DeleteShelfResult, String> {
    let ws = load_workspace(ctx)?;
    let shelf = ws.shelves.find(name.trim()).map(str::to_string).ok_or_else(|| unknown_shelf(&ws, name))?;
    if shelf.eq_ignore_ascii_case(UNCATEGORIZED) {
        return Err("Uncategorized always exists; it can't be deleted.".to_string());
    }

    let mut moved = 0;
    for note in ws.notes.iter().filter(|n| n.category.eq_ignore_ascii_case(&shelf)) {
        let Some(path) = ws.file_map.get(&note.id) else { continue };
        if note_ext_of_path(path) == "txt" {
            refile_text_note(path)?;
        } else {
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("note").to_string();
            modify_note_in_place(&ws.notes_dir, path, |raw| {
                let current = NoteItem::from_file(raw, &stem, "md", modified_ms(path));
                if !current.category.eq_ignore_ascii_case(&shelf) {
                    return Ok((raw.to_string(), ()));
                }
                let line = format!("category: \"{UNCATEGORIZED}\"");
                Ok((write_frontmatter_key(raw, "category", Some(line), current.last_edited), ()))
            })?;
        }
        moved += 1;
    }

    change_shelf_list(ctx, |shelves| shelves.delete(&shelf))?;
    Ok(DeleteShelfResult { shelf, moved_to_uncategorized: moved })
}

/// Files a text note on Uncategorized. Its shelf is its file name's first part ("Work - Plan -
/// 2026-12-09 - 0.txt"), so that part is renamed, taking the next free number if the name is taken.
fn refile_text_note(path: &Path) -> Result<(), String> {
    let unreadable = || "A text note's file name could not be read.".to_string();
    let name = path.file_name().and_then(|s| s.to_str()).ok_or_else(unreadable)?;
    let (_, rest) = name.split_once(" - ").ok_or_else(unreadable)?;
    let mut target = path.with_file_name(format!("{UNCATEGORIZED} - {rest}"));
    if target.exists() {
        // "Plan - 2026-12-09 - 0.settled.txt": the number before any settled mark goes up.
        let stem = rest.strip_suffix(".txt").ok_or_else(unreadable)?;
        let (core, mark) = match stem.strip_suffix(".settled") {
            Some(core) => (core, ".settled"),
            None => (stem, ""),
        };
        let (head, number) = core.rsplit_once(" - ").ok_or_else(unreadable)?;
        let start: usize = number.trim().parse().map_err(|_| unreadable())?;
        target = (start + 1..start + 1000)
            .map(|n| path.with_file_name(format!("{UNCATEGORIZED} - {head} - {n}{mark}.txt")))
            .find(|candidate| !candidate.exists())
            .ok_or_else(|| "No free file name on Uncategorized for a text note.".to_string())?;
    }
    fs::rename(path, &target).map_err(|e| format!("Could not move a text note: {e}"))
}

/// Changes the shelf list in settings.json, keeping every other setting as it is on disk. DoIT,
/// when it runs, takes the new list within a few seconds (`StorageManager::adopt_outside_shelves`).
fn change_shelf_list<R>(ctx: &StoreContext, mut change: impl FnMut(&mut Shelves) -> Result<R, String>) -> Result<R, String> {
    let unreadable = || "DoIT's settings could not be read; open DoIT once first.".to_string();
    for _attempt in 0..3 {
        let bytes = fs::read(&ctx.settings_path).map_err(|_| unreadable())?;
        let start = content_version(&bytes);
        let mut settings: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| unreadable())?;
        let mut shelves = load_workspace(ctx)?.shelves;
        let before = shelves.clone();
        let result = change(&mut shelves)?;
        if shelves == before {
            return Ok(result);
        }
        let fields = settings.as_object_mut().ok_or_else(unreadable)?;
        fields.insert("shelves".to_string(), serde_json::to_value(shelves.list()).map_err(|e| e.to_string())?);
        let json = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;

        // Re-read right before replacing, so a setting DoIT saved meanwhile is never lost.
        let latest = fs::read(&ctx.settings_path).map_err(|_| unreadable())?;
        if content_version(&latest) != start {
            continue;
        }
        let seq = MCP_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp = ctx.settings_path.with_file_name(format!(".settings.doit-mcp-{}.{seq}.tmp", std::process::id()));
        let mut file = File::create(&tmp).map_err(|e| format!("Could not write DoIT's settings: {e}"))?;
        if let Err(e) = file.write_all(json.as_bytes()).and_then(|_| file.sync_all()) {
            drop(file);
            let _ = fs::remove_file(&tmp);
            return Err(format!("Could not write DoIT's settings: {e}"));
        }
        drop(file);
        if let Err(e) = fs::rename(&tmp, &ctx.settings_path) {
            let _ = fs::remove_file(&tmp);
            return Err(format!("Could not write DoIT's settings: {e}"));
        }
        return Ok(result);
    }
    Err("DoIT's settings kept changing; try again.".to_string())
}

fn modified_ms(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn is_frontmatter_key(line: &LineSpan<'_>, key: &str) -> bool {
    line.text
        .trim()
        .split_once(':')
        .is_some_and(|(k, _)| k.trim().eq_ignore_ascii_case(key))
}

/// Rewrites a Markdown note's `lane:` lines: a lane other than To do writes one, To do none.
fn write_lane(raw: &str, lane: &str, shown_last_edited: i64) -> String {
    write_frontmatter_key(raw, "lane", (lane != "todo").then(|| format!("lane: \"{lane}\"")), shown_last_edited)
}

/// Rewrites a Markdown note's `key:` lines, read as the parser reads them (key in any case, the
/// last line wins): every one goes, and `line` (when given) is written where the last was, else at
/// the end of the frontmatter. A note whose `last_edited` comes from its modified time (no valid
/// key) gets `shown_last_edited` written, so the write doesn't move it to the top of "recent".
fn write_frontmatter_key(raw: &str, key: &str, new_line: Option<String>, shown_last_edited: i64) -> String {
    let eol = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    let spans = line_spans(raw);
    let Some((_, close_idx)) = frontmatter_range(&spans, "md") else {
        let Some(new_line) = new_line else { return raw.to_string() };
        let (bom, rest) = match raw.strip_prefix('\u{feff}') {
            Some(stripped) => ("\u{feff}", stripped),
            None => ("", raw),
        };
        return format!("{bom}---{eol}{new_line}{eol}last_edited: {shown_last_edited}{eol}---{eol}{eol}{rest}");
    };

    let fields = &spans[1..close_idx];
    let last_edited_is_valid = fields
        .iter()
        .rev()
        .find(|sp| is_frontmatter_key(sp, "last_edited"))
        .and_then(|sp| sp.text.split_once(':'))
        .and_then(|(_, v)| clean_yaml_scalar(v).parse::<i64>().ok())
        .is_some_and(|n| n > 0);
    let last_match = fields.iter().rposition(|sp| is_frontmatter_key(sp, key));

    let mut out = String::with_capacity(raw.len() + 48);
    let mut cursor = 0;
    for (idx, sp) in fields.iter().enumerate() {
        let is_key = is_frontmatter_key(sp, key);
        let is_stale_edit_time = !last_edited_is_valid && is_frontmatter_key(sp, "last_edited");
        if !is_key && !is_stale_edit_time {
            continue;
        }
        out.push_str(&raw[cursor..sp.byte_start]);
        match (&new_line, is_key && Some(idx) == last_match) {
            (Some(line), true) => {
                out.push_str(line);
                cursor = sp.byte_end;
            }
            _ => cursor = sp.eol_end,
        }
    }
    let close_at = spans[close_idx].byte_start;
    out.push_str(&raw[cursor..close_at]);
    if let (Some(line), None) = (&new_line, last_match) {
        out.push_str(&format!("{line}{eol}"));
    }
    if !last_edited_is_valid {
        out.push_str(&format!("last_edited: {shown_last_edited}{eol}"));
    }
    out.push_str(&raw[close_at..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_save_that_lands_mid_edit_is_kept_and_the_edit_is_made_on_top_of_it() {
        let dir = std::env::temp_dir().join(format!("doit-mcp-retry-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("Work - Plan - 2026-12-01 - 0.md");
        fs::write(&path, "---\nid: \"p\"\n---\n\n- [ ] one\n").unwrap();

        let mut reads = 0;
        let made_on = modify_note_in_place(&dir, &path, |raw| {
            reads += 1;
            if reads == 1 {
                // The app saves the note between the agent's read and its write.
                fs::write(&path, format!("{raw}- [ ] typed in the app\n")).unwrap();
            }
            Ok((format!("{raw}- [ ] added by the agent\n"), reads))
        })
        .unwrap();

        assert_eq!(made_on, 2, "the edit is redone on the newer file");
        let disk = fs::read_to_string(&path).unwrap();
        assert!(disk.contains("- [ ] typed in the app\n- [ ] added by the agent\n"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }
}
