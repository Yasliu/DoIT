pub mod activity;
mod attachments;
pub mod lanes;
pub mod shelves;
pub mod templates;
pub mod trash;
pub mod watcher;
mod writer;

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use tauri::Emitter;

use crate::models::{
    compute_note_filename, content_version, AppSettings, AppStateData, CategoryInfo,
    ExternalSyncPayload, FolderImport, GridCoordinates, NoteItem, NoteSaveConflictPayload, NoteVersion,
    ScanSummary, TrashItem, UserTemplate, MAX_FILE_SIZE_BYTES,
};

/// Unlinks a single note file (`.md`, `.markdown` or `.txt`, the kinds DoIT opens) and never
/// removes directories or other files. DoIT must never attempt to delete a notes folder on any OS,
/// whether running from source or installed.
pub(crate) fn remove_note_file_safely(path: &Path) {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return;
    };
    // A symlinked note loads like any other, so removing it must work too; that removes only the
    // link. A link to a folder is still refused by `path.is_dir()`, which follows it.
    let kind = meta.file_type();
    if meta.is_dir() || path.is_dir() || !(kind.is_file() || kind.is_symlink()) {
        return;
    }
    let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
        return;
    };
    if !["md", "markdown", "txt"].iter().any(|note| ext.eq_ignore_ascii_case(note)) {
        return;
    }
    let _ = fs::remove_file(path);
}

pub struct StorageManager {
    settings_path: PathBuf,
    settings: Arc<RwLock<AppSettings>>,
    /// The version of settings.json as DoIT last read or wrote it. Any other version on disk was
    /// written by someone else (the MCP server changing the shelves); see `adopt_outside_shelves`.
    settings_seen: Mutex<Option<String>>,
    /// An outside shelf change was taken in and the windows haven't been told yet.
    outside_shelves_taken: std::sync::atomic::AtomicBool,
    notes: Arc<RwLock<Vec<NoteItem>>>,
    shelves: RwLock<shelves::Shelves>,
    file_map: Arc<RwLock<HashMap<String, PathBuf>>>,
    tracker: writer::SelfWriteTracker,
    writer: writer::NoteWriter,
    app_handle: Arc<Mutex<Option<tauri::AppHandle>>>,
}

impl StorageManager {
    pub fn new() -> Self {
        let settings_path = Self::resolve_settings_path();
        let settings_seen = fs::read(&settings_path).ok().map(|bytes| content_version(&bytes));
        let mut settings = Self::load_settings_from_disk(&settings_path).unwrap_or_default();
        let storage_path = PathBuf::from(&settings.storage_path);
        let _ = fs::create_dir_all(&storage_path);
        let _ = trash::purge_expired(&storage_path, trash::now_ms());

        let (notes, file_map) = Self::load_markdown_repository(&storage_path);
        let migrating = settings.shelves.is_none();
        let shelves = shelves::Shelves::load(
            settings.shelves.take(),
            settings.shelf_order.as_deref().unwrap_or_default(),
            &settings.category_icons.clone().unwrap_or_default(),
            notes.iter().map(|n| n.category.as_str()),
        );
        settings.shelves = Some(shelves.list().to_vec());

        let tracker = writer::SelfWriteTracker::default();
        let manager = Self {
            settings_path,
            settings: Arc::new(RwLock::new(settings)),
            settings_seen: Mutex::new(settings_seen),
            outside_shelves_taken: Default::default(),
            notes: Arc::new(RwLock::new(notes)),
            shelves: RwLock::new(shelves),
            file_map: Arc::new(RwLock::new(file_map)),
            writer: writer::NoteWriter::new_with_tracker(tracker.clone()),
            tracker,
            app_handle: Arc::default(),
        };
        manager.install_conflict_handler();
        if migrating {
            // Shelf order and icons now live in `shelves`; drop the settings they came from.
            if let Ok(mut settings) = manager.settings.write() {
                settings.shelf_order = None;
                settings.category_icons = None;
            }
            let _ = manager.persist_settings();
        }
        manager
    }

    pub fn attach_app_handle(&self, app: tauri::AppHandle) {
        if let Ok(mut guard) = self.app_handle.lock() {
            *guard = Some(app);
        }
    }

    fn install_conflict_handler(&self) {
        let notes_arc = self.notes.clone();
        let file_map_arc = self.file_map.clone();
        let app_arc = self.app_handle.clone();
        self.writer.set_conflict_handler(Arc::new(move |note_id, disk_path, attempted| {
            let Some(raw) = Self::read_note_file(&disk_path) else {
                return;
            };
            let mut disk_note = Self::normalize_loaded_note(raw);
            disk_note.id = note_id.clone();
            if let Ok(mut notes_lock) = notes_arc.write() {
                if let Some(existing) = notes_lock.iter_mut().find(|n| n.id == note_id) {
                    *existing = disk_note.clone();
                } else {
                    notes_lock.insert(0, disk_note.clone());
                }
            }
            if let Ok(mut map_lock) = file_map_arc.write() {
                map_lock.insert(note_id.clone(), disk_path);
            }
            let app_opt = app_arc.lock().ok().and_then(|g| g.clone());
            if let Some(app) = app_opt {
                let _ = app.emit(
                    "note-save-conflict",
                    NoteSaveConflictPayload {
                        note_id,
                        disk_note,
                        attempted_note: attempted,
                    },
                );
            }
        }));
    }

    pub(crate) fn settings_path_readonly() -> PathBuf {
        if let Some(dir) = crate::platform::config_dir() {
            return dir.join("settings.json");
        }
        let mut local = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
        local.push("doit_settings.json");
        local
    }

    fn resolve_settings_path() -> PathBuf {
        let path = Self::settings_path_readonly();
        if let Some(dir) = path.parent() {
            if crate::platform::config_dir().is_some() {
                let _ = fs::create_dir_all(dir);
            }
        }
        path
    }

    pub(crate) fn load_settings_from_disk(path: &Path) -> Option<AppSettings> {
        if !path.exists() {
            return None;
        }
        let mut file = File::open(path).ok()?;
        let mut contents = String::new();
        file.read_to_string(&mut contents).ok()?;
        let mut settings: AppSettings = serde_json::from_str(&contents).ok()?;
        if settings.dock_shortcut == crate::models::RETIRED_DOCK_SHORTCUT {
            settings.dock_shortcut = crate::models::DEFAULT_DOCK_SHORTCUT.to_string();
        }
        Some(settings)
    }

    fn persist_settings(&self) -> Result<(), String> {
        // Shelves an agent changed since DoIT last looked are taken in first, not written over.
        self.adopt_outside_shelves();
        let lock = self.settings.read().map_err(|e| e.to_string())?;
        let json = serde_json::to_string_pretty(&*lock).map_err(|e| e.to_string())?;
        drop(lock);

        if let Some(p) = self.settings_path.parent() {
            let _ = fs::create_dir_all(p);
        }

        let mut temp_path = self.settings_path.clone();
        temp_path.set_extension("tmp");
        if let Ok(mut f) = File::create(&temp_path) {
            let _ = f.write_all(json.as_bytes());
            let _ = f.sync_all();
            drop(f);
            if fs::rename(&temp_path, &self.settings_path).is_ok() {
                *self.settings_seen.lock().unwrap_or_else(|e| e.into_inner()) = Some(content_version(json.as_bytes()));
            }
        }

        Ok(())
    }

    /// Takes in the shelf list from settings.json when another process changed that file since
    /// DoIT last read or wrote it: the MCP server creates and deletes shelves there while DoIT
    /// runs. Only the shelves are taken; DoIT owns every other setting. True when they changed.
    pub fn adopt_outside_shelves(&self) -> bool {
        let Ok(bytes) = fs::read(&self.settings_path) else { return false };
        let version = content_version(&bytes);
        {
            let mut seen = self.settings_seen.lock().unwrap_or_else(|e| e.into_inner());
            if seen.as_deref() == Some(version.as_str()) {
                return false;
            }
            *seen = Some(version);
        }
        let Ok(AppSettings { shelves: Some(saved), .. }) = serde_json::from_slice::<AppSettings>(&bytes) else {
            return false;
        };
        // The list on disk, as it is: it holds every shelf DoIT made, and an agent deleting a shelf
        // moves its notes off first, so notes DoIT hasn't seen move yet must not bring it back.
        let fresh = shelves::Shelves::load(Some(saved), &[], &HashMap::new(), std::iter::empty());
        let list = {
            let Ok(mut current) = self.shelves.write() else { return false };
            if *current == fresh {
                return false;
            }
            *current = fresh;
            current.list().to_vec()
        };
        if let Ok(mut settings) = self.settings.write() {
            settings.shelves = Some(list);
        }
        self.outside_shelves_taken.store(true, std::sync::atomic::Ordering::Relaxed);
        true
    }

    /// Whether outside shelf changes were taken in since the last ask (by `adopt_outside_shelves`
    /// itself, or on the way into another save), so the watcher can tell the windows once.
    pub fn take_outside_shelf_change(&self) -> bool {
        self.adopt_outside_shelves();
        self.outside_shelves_taken.swap(false, std::sync::atomic::Ordering::Relaxed)
    }

    /// Reads any .md / .txt file into a NoteItem along with its raw disk bytes. Never rejects on
    /// content: invalid UTF-8 is repaired lossily and routed through the defensive sanitizer.
    pub(crate) fn read_note_file_with_bytes(path: &Path) -> Option<(NoteItem, Vec<u8>)> {
        if !path.is_file() {
            return None;
        }
        let ext = path.extension().and_then(|s| s.to_str())?.to_ascii_lowercase();
        if ext != "md" && ext != "txt" {
            return None;
        }
        let metadata = fs::metadata(path).ok()?;
        if metadata.len() > MAX_FILE_SIZE_BYTES {
            return None;
        }
        let modified_ms = metadata
            .modified()
            .ok()
            .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let bytes = fs::read(path).ok()?;
        let version = content_version(&bytes);
        let content = String::from_utf8_lossy(&bytes).into_owned();
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("note");
        let mut note = NoteItem::from_file(&content, stem, &ext, modified_ms);
        note.file_version = Some(version);
        Some((note, bytes))
    }

    pub(crate) fn read_note_file(path: &Path) -> Option<NoteItem> {
        Self::read_note_file_with_bytes(path).map(|(note, _)| note)
    }

    pub(crate) fn normalize_loaded_note(mut note: NoteItem) -> NoteItem {
        // Eliminate all pre-made categories across versions/updates
        if note.category.eq_ignore_ascii_case("Architecture") || note.category.eq_ignore_ascii_case("Ideas") {
            note.category = "Uncategorized".to_string();
        }
        note.title = crate::models::clean_yaml_scalar(&note.title);
        note.category = crate::models::clean_yaml_scalar(&note.category);
        if note.category.trim().is_empty() {
            note.category = "Uncategorized".to_string();
        }
        if let Some(ref f) = note.font_family {
            note.font_family = Some(crate::models::clean_yaml_scalar(f));
        }
        note.content.retain(|c| !(c.text.trim().eq_ignore_ascii_case("Line") && !c.is_todo));
        note
    }

    /// High-speed memory-optimized indexing of all .md / .txt files in the storage directory
    pub(crate) fn load_markdown_repository(dir: &Path) -> (Vec<NoteItem>, HashMap<String, PathBuf>) {
        let mut notes: Vec<NoteItem> = Vec::new();
        let mut file_map = HashMap::new();

        // Originals before sync conflict copies ("Plan (1).md"), then shortest name first, so the
        // original keeps the id on every machine even after a retitle makes its name the longer one;
        // the copy gets an id of its own instead of sharing it.
        let mut paths: Vec<PathBuf> = fs::read_dir(dir).into_iter().flatten().flatten().map(|entry| entry.path()).collect();
        paths.sort_by_key(|path| (looks_like_conflict_copy(path), path.as_os_str().len(), path.clone()));
        for path in paths {
            if let Some(raw_note) = Self::read_note_file(&path) {
                let mut note = Self::normalize_loaded_note(raw_note);
                if file_map.contains_key(&note.id) {
                    note.id = crate::models::copy_id(&note.id, &stem_of(&path));
                }
                file_map.insert(note.id.clone(), path.clone());
                notes.push(note);
            }
        }
        notes.sort_by(|a, b| b.last_edited.cmp(&a.last_edited));
        (notes, file_map)
    }

    pub fn self_write_tracker(&self) -> writer::SelfWriteTracker {
        self.tracker.clone()
    }

    /// Stores an image in the notes folder; returns the relative path a note links to.
    pub fn save_attachment(&self, bytes: &[u8], mime: &str) -> Result<String, String> {
        let notes_dir = PathBuf::from(&self.settings.read().map_err(|e| e.to_string())?.storage_path);
        attachments::save(&notes_dir, bytes, mime)
    }

    /// The folder notes and their images live in.
    pub fn notes_dir(&self) -> Result<PathBuf, String> {
        Ok(PathBuf::from(&self.settings.read().map_err(|e| e.to_string())?.storage_path))
    }

    /// Blocks until every note change is on disk (call before the process exits).
    pub fn flush_writes(&self) {
        self.writer.flush();
    }

    pub fn get_settings(&self) -> Result<AppSettings, String> {
        let lock = self.settings.read().map_err(|e| e.to_string())?;
        Ok((*lock).clone())
    }

    pub fn get_is_maximized(&self) -> bool {
        self.settings.read().map(|s| s.is_maximized).unwrap_or(false)
    }

    pub fn set_is_maximized(&self, is_maximized: bool) -> Result<(), String> {
        let changed = {
            let mut lock = self.settings.write().map_err(|e| e.to_string())?;
            if lock.is_maximized != is_maximized {
                lock.is_maximized = is_maximized;
                true
            } else {
                false
            }
        };
        if changed {
            self.persist_settings()?;
        }
        Ok(())
    }

    pub fn get_dock_on_close(&self) -> bool {
        self.settings.read().map(|s| s.dock_on_close).unwrap_or(true)
    }

    pub fn set_dock_on_close(&self, dock_on_close: bool) -> Result<(), String> {
        let changed = {
            let mut lock = self.settings.write().map_err(|e| e.to_string())?;
            if lock.dock_on_close != dock_on_close {
                lock.dock_on_close = dock_on_close;
                true
            } else {
                false
            }
        };
        if changed {
            self.persist_settings()?;
        }
        Ok(())
    }

    /// Returns a user-facing explanation if `path` points inside a Linux GVFS virtual cloud mount
    /// (such as GNOME Online Accounts Google Drive or OneDrive), where POSIX filenames are opaque
    /// cloud IDs without `.md` extensions and atomic renames / file watching are unsupported.
    pub fn unsupported_virtual_storage_error(path: &Path) -> Option<String> {
        let normalized = path.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
        if normalized.contains("/gvfs/google-drive:") || normalized.contains("/.gvfs/google-drive:") {
            return Some("GNOME's built-in Google Drive mount is a virtual online view that exposes opaque file IDs instead of .md filenames and doesn't support atomic saves or live sync. Choose a real local synced folder (e.g. Syncthing, Insync, Dropbox, Nextcloud, or rclone bisync) instead.".to_string());
        }
        if normalized.contains("/gvfs/onedrive:") || normalized.contains("/.gvfs/onedrive:") {
            return Some("GNOME's built-in OneDrive mount is a virtual online view that doesn't support real .md filenames, atomic saves, or live sync. Choose a real local synced folder instead.".to_string());
        }
        None
    }

    /// Merges `patch` (any subset of the settings fields) into the saved settings. Callers send only
    /// what they changed, so two windows saving different fields never undo each other.
    pub fn update_settings(&self, mut patch: serde_json::Map<String, serde_json::Value>) -> Result<AppSettings, String> {
        // Shelves change only through the shelf methods below.
        patch.remove("shelves");
        if let Some(candidate) = patch.get("storage_path").and_then(|v| v.as_str()) {
            if let Some(err) = Self::unsupported_virtual_storage_error(Path::new(candidate.trim())) {
                return Err(err);
            }
        }
        let (old_path, new_settings) = {
            let mut lock = self.settings.write().map_err(|e| e.to_string())?;
            let merged = merge_settings(&lock, patch)?;
            let old = std::mem::replace(&mut *lock, merged.clone());
            (old.storage_path, merged)
        };

        self.persist_settings()?;

        // If storage directory changed, migrate files and re-index
        if old_path != new_settings.storage_path {
            let new_dir = PathBuf::from(&new_settings.storage_path);
            let _ = fs::create_dir_all(&new_dir);

            // Re-index from new directory
            let (new_notes, new_file_map) = Self::load_markdown_repository(&new_dir);
            self.change_shelves(|shelves| {
                for note in &new_notes {
                    shelves.ensure(&note.category);
                }
                Ok(())
            })?;
            {
                let mut notes_lock = self.notes.write().map_err(|e| e.to_string())?;
                *notes_lock = new_notes;
            }
            {
                let mut map_lock = self.file_map.write().map_err(|e| e.to_string())?;
                *map_lock = new_file_map;
            }
        }

        Ok(new_settings)
    }

    pub fn get_all_notes(&self) -> Result<Vec<NoteItem>, String> {
        let lock = self.notes.read().map_err(|e| e.to_string())?;
        Ok(lock.clone())
    }

    /// The note edited most recently.
    pub fn latest_note_id(&self) -> Option<String> {
        let notes = self.notes.read().ok()?;
        notes.iter().max_by_key(|note| note.last_edited).map(|note| note.id.clone())
    }

    /// Runs `change` on the shelves and saves them if it changed anything.
    fn change_shelves<R>(&self, change: impl FnOnce(&mut shelves::Shelves) -> Result<R, String>) -> Result<R, String> {
        // On top of the shelves as they are on disk, which an agent may have changed meanwhile.
        self.adopt_outside_shelves();
        let (result, changed) = {
            let mut shelves = self.shelves.write().map_err(|e| e.to_string())?;
            let before = shelves.clone();
            let result = change(&mut shelves)?;
            (result, (*shelves != before).then(|| shelves.list().to_vec()))
        };
        if let Some(list) = changed {
            self.settings.write().map_err(|e| e.to_string())?.shelves = Some(list);
            self.persist_settings()?;
        }
        Ok(result)
    }

    /// Every shelf in display order ("Uncategorized" last).
    pub fn get_shelves(&self) -> Result<Vec<shelves::Shelf>, String> {
        Ok(self.shelves.read().map_err(|e| e.to_string())?.list().to_vec())
    }

    /// Makes an empty shelf; `false` if it already existed.
    pub fn create_shelf(&self, name: &str) -> Result<bool, String> {
        self.change_shelves(|shelves| shelves.create(name))
    }

    pub fn reorder_shelves(&self, names: &[String]) -> Result<(), String> {
        self.change_shelves(|shelves| {
            shelves.reorder(names);
            Ok(())
        })
    }

    pub fn set_shelf_icon(&self, name: &str, icon: Option<String>) -> Result<(), String> {
        self.change_shelves(|shelves| {
            shelves.set_icon(name, icon);
            Ok(())
        })
    }

    pub fn set_shelf_collapsed(&self, name: &str, collapsed: bool) -> Result<(), String> {
        self.change_shelves(|shelves| {
            shelves.set_collapsed(name, collapsed);
            Ok(())
        })
    }

    /// The shelf's stored spelling, made if it does not exist yet.
    fn shelf_for(&self, name: &str) -> Result<String, String> {
        let name = if name.trim().is_empty() { shelves::UNCATEGORIZED } else { name };
        self.change_shelves(|shelves| {
            shelves.ensure(name);
            Ok(shelves.find(name).unwrap_or(shelves::UNCATEGORIZED).to_string())
        })
    }


    /// Deletes a shelf; its notes move to "Uncategorized".
    pub fn delete_shelf(&self, name: &str) -> Result<Vec<NoteItem>, String> {
        self.change_shelves(|shelves| shelves.delete(name))?;
        let moved: Vec<NoteItem> = {
            let mut lock = self.notes.write().map_err(|e| e.to_string())?;
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as i64;
            lock.iter_mut()
                .filter(|note| note.category.eq_ignore_ascii_case(name))
                .map(|note| {
                    note.category = shelves::UNCATEGORIZED.to_string();
                    note.last_edited = now;
                    note.clone()
                })
                .collect()
        };
        moved.into_iter().map(|note| self.upsert_note(note)).collect()
    }

    /// Opens any .md / .txt file in place (no copy). A file that already belongs to the repository
    /// resolves to its native note instead.
    pub fn open_external(&self, path_str: &str) -> Result<NoteItem, String> {
        let path = PathBuf::from(path_str);
        if !path.is_file() {
            return Err(format!("File does not exist: {path_str}"));
        }
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if ext != "md" && ext != "markdown" && ext != "txt" {
            return Err("Only .md and .txt files can be opened.".to_string());
        }
        if let Ok(canon) = path.canonicalize() {
            let map = self.file_map.read().map_err(|e| e.to_string())?;
            let notes = self.notes.read().map_err(|e| e.to_string())?;
            for (id, p) in map.iter() {
                if p.canonicalize().map(|c| c == canon).unwrap_or(false) {
                    if let Some(n) = notes.iter().find(|n| &n.id == id) {
                        return Ok(n.clone());
                    }
                }
            }
        }
        let metadata = fs::metadata(&path).map_err(|e| format!("Cannot read file metadata: {e}"))?;
        if metadata.len() > MAX_FILE_SIZE_BYTES {
            return Err("File is larger than the 30 MB limit.".to_string());
        }
        let modified_ms = metadata
            .modified()
            .ok()
            .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let bytes = fs::read(&path).map_err(|e| format!("Cannot read file: {e}"))?;
        let content = String::from_utf8_lossy(&bytes).into_owned();
        Ok(NoteItem::from_external_file(&content, path_str, modified_ms))
    }

    /// Writes an external note back to its own path (atomic). A MD <-> Text mode change renames the
    /// extension (.md <-> .txt) in place.
    pub fn save_external(&self, note: NoteItem) -> Result<NoteItem, String> {
        let src = note
            .source_path
            .clone()
            .ok_or_else(|| "This note has no external file path.".to_string())?;
        let path = PathBuf::from(&src);
        let current_kind = match path.extension().and_then(|s| s.to_str()).map(|s| s.to_ascii_lowercase()) {
            Some(e) if e == "txt" => "txt",
            _ => "md",
        };
        let wanted = note.file_extension();
        let target = if current_kind == wanted { path.clone() } else { path.with_extension(wanted) };
        if target != path && target.exists() {
            return Err(format!("{} already exists.", target.display()));
        }

        let text = note.to_external_text();
        let mut tmp = target.clone();
        tmp.set_extension("doit-tmp");
        fs::write(&tmp, text.as_bytes()).map_err(|e| format!("Cannot write file: {e}"))?;
        fs::rename(&tmp, &target).map_err(|e| format!("Cannot finalise file: {e}"))?;
        if target != path {
            remove_note_file_safely(&path);
        }

        let mut saved = note;
        saved.source_path = Some(target.to_string_lossy().to_string());
        Ok(saved)
    }
    /// Renames a shelf and moves its notes along; returns the moved notes.
    pub fn rename_shelf(&self, old: &str, new_name: &str) -> Result<Vec<NoteItem>, String> {
        let new_name = self.change_shelves(|shelves| shelves.rename(old, new_name))?;
        let moved: Vec<NoteItem> = {
            let mut lock = self.notes.write().map_err(|e| e.to_string())?;
            lock.iter_mut()
                .filter(|note| note.category.eq_ignore_ascii_case(old))
                .map(|note| {
                    note.category = new_name.clone();
                    note.clone()
                })
                .collect()
        };
        moved.into_iter().map(|note| self.upsert_note(note)).collect()
    }
    pub fn upsert_note(&self, note: NoteItem) -> Result<NoteItem, String> {
        // External files are edited in place and only ever written by an explicit Save
        if note.source_path.is_some() {
            return Ok(note);
        }
        let mut note = note;
        let expected_version = note.file_version.clone();
        note.title = crate::models::clean_yaml_scalar(&note.title);
        note.category = self.shelf_for(&crate::models::clean_yaml_scalar(&note.category))?;
        if let Some(ref f) = note.font_family {
            note.font_family = Some(crate::models::clean_yaml_scalar(f));
        }
        if note.file_extension() == "txt" {
            note.lane = None;
        }

        let storage_dir = {
            let settings = self.settings.read().map_err(|e| e.to_string())?;
            PathBuf::from(&settings.storage_path)
        };

        // The number that ends the name tells apart notes that would otherwise share a file (same
        // shelf, title and day): the first one no other note and no other file is using. Counting
        // the notes with that title gave two of them the same number, and one overwrote the other.
        let (repeated_num, target_path, previous_path) = {
            let mut map = self.file_map.write().map_err(|e| e.to_string())?;
            let own = map.get(&note.id).cloned();
            let used_by_others: HashSet<String> =
                map.iter().filter(|(id, _)| **id != note.id).map(|(_, path)| name_key(path)).collect();
            let is_own = |path: &Path| own.as_deref().is_some_and(|own| same_file(own, path));
            let name = |number: usize, ext: &str| storage_dir.join(compute_note_filename(&note.category, &note.title, note.last_edited, number, ext));
            // A .txt note is known by its name without the settled mark, so both spellings count.
            let spellings: &[&str] = if note.file_extension() == "txt" { &["txt", "settled.txt"] } else { &["md"] };
            let (number, path) = (0..)
                .map(|number| (number, name(number, note.file_name_extension())))
                .find(|(number, path)| {
                    !used_by_others.contains(&name_key(path))
                        && spellings.iter().map(|ext| name(*number, ext)).all(|path| is_own(&path) || !path.exists())
                })
                .expect("some number is free");
            map.insert(note.id.clone(), path.clone());
            (number, path, own)
        };
        let md_content = if note.file_extension() == "txt" { note.to_plain_text() } else { note.to_markdown(repeated_num) };
        note.file_version = Some(content_version(md_content.as_bytes()));

        {
            let mut lock = self.notes.write().map_err(|e| e.to_string())?;
            let mut found = false;
            for existing in lock.iter_mut() {
                if existing.id == note.id {
                    *existing = note.clone();
                    found = true;
                    break;
                }
            }
            if !found {
                lock.insert(0, note.clone());
            }
        }

        self.writer.write(&note.id, target_path, md_content, previous_path, expected_version, note.clone());

        Ok(note)
    }

    /// Moves a note onto another shelf (made if new).
    pub fn update_category(&self, id: &str, new_category: &str) -> Result<NoteItem, String> {
        let shelf = self.shelf_for(new_category.trim())?;
        let updated = {
            let mut lock = self.notes.write().map_err(|e| e.to_string())?;
            lock.iter_mut().find(|n| n.id == id).map(|existing| {
                existing.category = shelf;
                existing.last_edited = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as i64;
                existing.clone()
            })
        };
        match updated {
            Some(note) => self.upsert_note(note),
            None => Err("Note not found".to_string()),
        }
    }

    /// Moves a note to another Board lane (any lane's id; None or "todo" is To do) without touching
    /// `last_edited`.
    pub fn update_lane(&self, id: &str, lane: Option<String>) -> Result<NoteItem, String> {
        let normalized = lane.as_deref().and_then(lanes::normalize_id);
        if let Some(lane) = &normalized {
            if !lanes::is_writable_id(lane) {
                return Err(format!("Not a lane id: {lane}"));
            }
        }
        enum Lookup {
            External(NoteItem),
            Updated(NoteItem),
            TxtRefused,
            Missing,
        }
        let outcome = {
            let mut lock = self.notes.write().map_err(|e| e.to_string())?;
            match lock.iter_mut().find(|n| n.id == id) {
                None => Lookup::Missing,
                Some(existing) if existing.source_path.is_some() => Lookup::External(existing.clone()),
                Some(existing) if existing.file_extension() == "txt" && normalized.is_some() => Lookup::TxtRefused,
                Some(existing) => {
                    existing.lane = normalized;
                    Lookup::Updated(existing.clone())
                }
            }
        };
        match outcome {
            Lookup::External(note) => Ok(note),
            Lookup::Updated(note) => self.upsert_note(note),
            Lookup::TxtRefused => Err("Text notes stay in To do.".to_string()),
            Lookup::Missing => Err("Note not found".to_string()),
        }
    }

    pub fn update_coordinates(
        &self,
        id: &str,
        coords: GridCoordinates,
    ) -> Result<NoteItem, String> {
        let mut lock = self.notes.write().map_err(|e| e.to_string())?;
        let mut updated: Option<NoteItem> = None;

        for existing in lock.iter_mut() {
            if existing.id == id {
                existing.grid_coordinates = coords.clone();
                updated = Some(existing.clone());
                break;
            }
        }
        drop(lock);

        if let Some(note) = updated {
            self.upsert_note(note)
        } else {
            Err("Note not found".to_string())
        }
    }

    pub fn delete_note(&self, id: &str) -> Result<bool, String> {
        let (removed, _) = self.soft_delete_note_inner(id)?;
        Ok(removed)
    }

    pub fn soft_delete_note(&self, id: &str) -> Result<Option<TrashItem>, String> {
        let (_removed, trash_item) = self.soft_delete_note_inner(id)?;
        Ok(trash_item)
    }

    fn soft_delete_note_inner(&self, id: &str) -> Result<(bool, Option<TrashItem>), String> {
        self.writer.flush();

        let removed_note = {
            let mut lock = self.notes.write().map_err(|e| e.to_string())?;
            let idx = lock.iter().position(|n| n.id == id);
            idx.map(|i| lock.remove(i))
        };

        let path_to_remove = {
            let mut map = self.file_map.write().map_err(|e| e.to_string())?;
            map.remove(id)
        };

        let Some(p) = path_to_remove else {
            return Ok((removed_note.is_some(), None));
        };

        self.tracker.mark(&p);
        let storage_dir = self.notes_dir()?;
        let note_meta = removed_note.clone().unwrap_or_else(|| NoteItem {
            id: id.to_string(),
            title: String::new(),
            content: vec![],
            category: shelves::UNCATEGORIZED.to_string(),
            last_edited: 0,
            grid_coordinates: GridCoordinates::default(),
            font_family: None,
            is_bold: None,
            is_italic: None,
            media_url: None,
            media_urls: vec![],
            is_collapsed: None,
            is_pinned: None,
            is_settled: None,
            lane: None,
            format: None,
            source_path: None,
            external_header: None,
            file_version: None,
        });

        let trashed = if p.is_file() {
            match trash::move_to_trash(&storage_dir, &p, &note_meta, trash::now_ms()) {
                Ok(item) => Some(item),
                Err(_) => {
                    self.writer.delete(id, p);
                    None
                }
            }
        } else {
            None
        };

        Ok((removed_note.is_some() || trashed.is_some(), trashed))
    }

    pub fn list_trash(&self) -> Result<Vec<TrashItem>, String> {
        let dir = self.notes_dir()?;
        Ok(trash::list_trash(&dir, trash::now_ms()))
    }

    pub fn restore_from_trash(&self, trash_id: &str) -> Result<NoteItem, String> {
        let dir = self.notes_dir()?;
        let (_meta, restored_path) = trash::restore_trash_item(&dir, trash_id)?;
        self.tracker.mark(&restored_path);

        let raw = Self::read_note_file(&restored_path)
            .ok_or_else(|| "Restored note file could not be read.".to_string())?;
        let mut note = Self::normalize_loaded_note(raw);
        note.category = self.shelf_for(&note.category)?;

        {
            let lock = self.notes.read().map_err(|e| e.to_string())?;
            if lock.iter().any(|existing| existing.id == note.id) {
                note.id = format!("{}_{}", note.id, trash::now_ms());
            }
        }

        {
            let mut map = self.file_map.write().map_err(|e| e.to_string())?;
            map.insert(note.id.clone(), restored_path);
        }
        {
            let mut lock = self.notes.write().map_err(|e| e.to_string())?;
            lock.insert(0, note.clone());
        }

        Ok(note)
    }

    pub fn permanently_delete_trash_item(&self, trash_id: &str) -> Result<(), String> {
        let dir = self.notes_dir()?;
        trash::permanently_delete_trash_item(&dir, trash_id)
    }

    pub fn empty_trash(&self) -> Result<usize, String> {
        let dir = self.notes_dir()?;
        trash::empty_trash(&dir)
    }

    pub fn list_templates(&self) -> Result<Vec<UserTemplate>, String> {
        let dir = self.notes_dir()?;
        Ok(templates::list_templates(&dir))
    }

    pub fn save_template(&self, name: &str, content: &str) -> Result<UserTemplate, String> {
        let dir = self.notes_dir()?;
        templates::save_template(&dir, name, content)
    }

    pub fn delete_template(&self, id: &str) -> Result<(), String> {
        let dir = self.notes_dir()?;
        templates::delete_template(&dir, id)
    }

    pub fn sync_external_changes(
        &self,
        changed: &[PathBuf],
        removed: &[PathBuf],
    ) -> ExternalSyncPayload {
        let mut payload = ExternalSyncPayload::default();

        let map_snapshot = match self.file_map.read() {
            Ok(m) => m.clone(),
            Err(_) => return payload,
        };

        let mut parsed_changes = Vec::new();
        for path in changed {
            if let Some(raw) = Self::read_note_file(path) {
                parsed_changes.push((path.clone(), Self::normalize_loaded_note(raw)));
            }
        }

        for (path, mut incoming) in parsed_changes {
            // A file renamed on another machine (DoIT names files by date, so an edit on a new day
            // renames it) arrives as a new file whose id is a note whose own file is gone: it is
            // that note, moved. Only a second live file with the id is a copy needing its own.
            let moved = map_snapshot.get(&incoming.id).is_some_and(|own| !own.exists() && !same_file(own, &path));
            let existing_id = map_snapshot
                .iter()
                .find(|(_, p)| same_file(p, &path))
                .map(|(id, _)| id.clone())
                .or_else(|| moved.then(|| incoming.id.clone()));

            if let Ok(shelf) = self.shelf_for(&incoming.category) {
                incoming.category = shelf;
            }

            if let Some(id) = existing_id {
                incoming.id = id.clone();
                let mut changed_content = false;
                if let Ok(mut lock) = self.notes.write() {
                    if let Some(existing) = lock.iter_mut().find(|n| n.id == id) {
                        if !notes_semantically_equal(existing, &incoming) {
                            *existing = incoming.clone();
                            changed_content = true;
                        } else if existing.file_version != incoming.file_version {
                            existing.file_version = incoming.file_version.clone();
                            payload.versions.push(NoteVersion { id: id.clone(), file_version: incoming.file_version.clone() });
                        }
                    } else {
                        lock.insert(0, incoming.clone());
                        changed_content = true;
                    }
                }
                if let Ok(mut map) = self.file_map.write() {
                    map.insert(id, path);
                }
                if changed_content {
                    payload.updated.push(incoming);
                }
            } else {
                let id_exists = self
                    .notes
                    .read()
                    .map(|lock| lock.iter().any(|n| n.id == incoming.id))
                    .unwrap_or(false);
                if id_exists {
                    incoming.id = crate::models::copy_id(&incoming.id, &stem_of(&path));
                }
                if let Ok(mut map) = self.file_map.write() {
                    map.insert(incoming.id.clone(), path);
                }
                if let Ok(mut lock) = self.notes.write() {
                    lock.insert(0, incoming.clone());
                }
                payload.added.push(incoming);
            }
        }

        for rem_path in removed {
            let removed_id = {
                let Ok(mut map) = self.file_map.write() else {
                    continue;
                };
                let found = map
                    .iter()
                    .find(|(_, p)| same_file(p, rem_path) || writer::normalize_watch_key(p) == writer::normalize_watch_key(rem_path))
                    .map(|(id, _)| id.clone());
                if let Some(ref id) = found {
                    map.remove(id);
                }
                found
            };
            if let Some(id) = removed_id {
                if let Ok(mut lock) = self.notes.write() {
                    lock.retain(|n| n.id != id);
                }
                payload.removed_ids.push(id);
            }
        }

        payload
    }


    pub fn export_raw_json(&self) -> Result<String, String> {
        let export = AppStateData {
            notes: self.get_all_notes()?,
            categories: self
                .get_shelves()?
                .into_iter()
                .map(|s| CategoryInfo { name: s.name, collapsed: s.collapsed, color_accent: None })
                .collect(),
            search_history: vec![],
        };
        serde_json::to_string_pretty(&export).map_err(|e| e.to_string())
    }

    pub fn import_raw_json(&self, json: &str) -> Result<bool, String> {
        let parsed: AppStateData = serde_json::from_str(json).map_err(|e| e.to_string())?;
        self.change_shelves(|shelves| {
            for category in &parsed.categories {
                shelves.ensure(&category.name);
                shelves.set_collapsed(&category.name, category.collapsed);
            }
            Ok(())
        })?;
        *self.notes.write().map_err(|e| e.to_string())? = parsed.notes.clone();
        for note in parsed.notes {
            let _ = self.upsert_note(note);
        }
        Ok(true)
    }

    /// Single File Ingestion Layer:
    /// Reads the target .md / .txt file,
    /// parses metadata and note body, and ingests into workspace memory pool.
    pub fn import_single_file(&self, path_str: &str) -> Result<NoteItem, String> {
        let path = PathBuf::from(path_str);
        if !path.exists() || !path.is_file() {
            return Err(format!("File does not exist: {path_str}"));
        }
        let metadata = fs::metadata(&path).map_err(|e| format!("Cannot read file metadata: {e}"))?;
        if metadata.len() > MAX_FILE_SIZE_BYTES {
            return Err(format!(
                "File size limit exceeded: maximum allowed note size is 30 MB (file is {:.2} MB).",
                (metadata.len() as f64) / (1024.0 * 1024.0)
            ));
        }
        let note = Self::read_note_file(&path)
            .ok_or_else(|| "Only .md and .txt files can be imported.".to_string())?;
        self.upsert_note(note)
    }
    /// Every .md / .txt file directly inside `dir` as a note, with how many files were looked at and
    /// how many could not be read.
    fn read_note_files(dir: &Path) -> (Vec<NoteItem>, usize, usize) {
        let mut notes = Vec::new();
        let (mut scanned, mut skipped) = (0usize, 0usize);
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            let is_note_file = path.is_file()
                && path
                    .extension()
                    .and_then(|s| s.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("txt"));
            if !is_note_file {
                continue;
            }
            scanned += 1;
            match Self::read_note_file(&path) {
                Some(note) => notes.push(note),
                None => skipped += 1,
            }
        }
        (notes, scanned, skipped)
    }

    /// The notes in `dir`, all filed on one shelf: a folder imports as a shelf.
    fn notes_for_shelf(dir: &Path, shelf: &str) -> (Vec<NoteItem>, usize, usize) {
        let (mut notes, scanned, skipped) = Self::read_note_files(dir);
        for note in &mut notes {
            note.category = shelf.to_string();
        }
        (notes, scanned, skipped)
    }

    /// Imports the .md / .txt files in `dir` as the shelf `shelf`, or, when that is empty, a shelf
    /// named after the folder. The shelf is created even when the folder holds no notes.
    pub fn import_folder_as_shelf(&self, dir: &str, shelf: Option<&str>) -> Result<FolderImport, String> {
        let dir = PathBuf::from(dir.trim());
        if !dir.is_dir() {
            return Err(format!("Directory does not exist: {}", dir.to_string_lossy()));
        }
        let shelf = shelf
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .or_else(|| dir.file_name().map(|n| shelves::fit_name(n.to_string_lossy().trim())))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Imported".to_string());
        let (notes, total_scanned, skipped_count) = Self::notes_for_shelf(&dir, &shelf);
        self.create_shelf(&shelf)?;
        let imported_count = notes.len();
        for note in notes {
            self.upsert_note(note)?;
        }
        Ok(FolderImport {
            shelf,
            total_scanned,
            imported_count,
            skipped_count,
            notes: self.get_all_notes()?,
        })
    }

    /// Automated Folder Scanning Loop:
    /// Iterates through every .md file in the target directory,
    /// ingests every file without requiring any header,
    /// and brings every note into the live workspace memory pool.
    pub fn scan_folder(&self, folder_path_str: Option<&str>) -> Result<ScanSummary, String> {
        let target_dir = match folder_path_str {
            Some(p) if !p.trim().is_empty() => PathBuf::from(p.trim()),
            _ => {
                let lock = self.settings.read().map_err(|e| e.to_string())?;
                PathBuf::from(&lock.storage_path)
            }
        };

        if !target_dir.exists() || !target_dir.is_dir() {
            return Err(format!("Directory does not exist: {}", target_dir.to_string_lossy()));
        }

        let (valid_notes, total_scanned, skipped_count) = Self::read_note_files(&target_dir);
        let imported_count = valid_notes.len();
        // Ingest valid notes into memory pool
        for note in &valid_notes {
            let _ = self.upsert_note(note.clone());
        }

        let all_notes = self.get_all_notes()?;

        Ok(ScanSummary {
            total_scanned,
            imported_count,
            skipped_count,
            imported_notes: all_notes,
        })
    }
}

/// `current` with every field named in `patch` replaced; `null` clears an optional field.
/// What a note file's name comes to on any file system: letter case and the settled mark aside.
fn name_key(path: &Path) -> String {
    let name = path.file_name().map(|name| name.to_string_lossy().to_lowercase()).unwrap_or_default();
    match name.strip_suffix(".settled.txt") {
        Some(stem) => format!("{stem}.txt"),
        None => name,
    }
}

/// True when both paths name one file. A file system that ignores case finds a note's own file
/// under a title whose capitals changed, and that must not read as somebody else's file.
fn stem_of(path: &Path) -> String {
    path.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default()
}

/// A name sync clients give the second copy of a file both machines changed: "Plan (1)" (Google
/// Drive, OneDrive), "Plan (conflicted copy …)" (Dropbox), "Plan.sync-conflict-…" (Syncthing).
/// DoIT's own names end in " - <n>", never in ")".
fn looks_like_conflict_copy(path: &Path) -> bool {
    let stem = stem_of(path).to_lowercase();
    let numbered = stem
        .strip_suffix(')')
        .and_then(|rest| rest.rsplit_once(" ("))
        .is_some_and(|(_, n)| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()));
    numbered || stem.contains("conflicted copy") || stem.contains(".sync-conflict-")
}

fn same_file(a: &Path, b: &Path) -> bool {
    a == b || (name_key(a) == name_key(b) && fs::canonicalize(a).ok().zip(fs::canonicalize(b).ok()).is_some_and(|(a, b)| a == b))
}

fn notes_semantically_equal(a: &NoteItem, b: &NoteItem) -> bool {
    a.title == b.title
        && a.category == b.category
        && a.is_settled.unwrap_or(false) == b.is_settled.unwrap_or(false)
        && a.is_pinned.unwrap_or(false) == b.is_pinned.unwrap_or(false)
        && a.lane == b.lane
        && a.format == b.format
        && a.font_family == b.font_family
        && a.content.len() == b.content.len()
        && a.content.iter().zip(b.content.iter()).all(|(x, y)| {
            x.text == y.text
                && x.is_todo == y.is_todo
                && x.completed == y.completed
                && x.indent == y.indent
        })
}

fn merge_settings(current: &AppSettings, patch: serde_json::Map<String, serde_json::Value>) -> Result<AppSettings, String> {
    let mut fields = match serde_json::to_value(current).map_err(|e| e.to_string())? {
        serde_json::Value::Object(map) => map,
        _ => return Err("settings are not an object".to_string()),
    };
    fields.extend(patch);
    serde_json::from_value(serde_json::Value::Object(fields)).map_err(|e| format!("Invalid settings: {e}"))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, RwLock};

    use super::{merge_settings, shelves, writer, StorageManager};
    use crate::models::{AppSettings, NoteItem, NoteVersion};

    #[test]
    fn a_settings_patch_changes_only_the_fields_it_names() {
        let mut current = AppSettings::default();
        current.is_maximized = true;
        current.shelf_order = Some(vec!["Work".into()]);
        let patch = |json: &str| serde_json::from_str(json).unwrap();

        // Two windows each saving their own field: both survive, and backend-owned fields stay put.
        let once = merge_settings(&current, patch(r#"{"category_icons":{"work":"briefcase"}}"#)).unwrap();
        let twice = merge_settings(&once, patch(r#"{"palette":"grove"}"#)).unwrap();
        assert_eq!(twice.shelf_order, Some(vec!["Work".to_string()]));
        assert_eq!(twice.category_icons.unwrap().get("work").map(String::as_str), Some("briefcase"));
        assert_eq!(twice.palette.as_deref(), Some("grove"));
        assert!(twice.is_maximized);

        assert!(merge_settings(&current, patch(r#"{"is_maximized":"yes"}"#)).is_err());
    }

    /// A manager that keeps its notes and settings in a fresh folder, and that folder.
    fn manager_in_temp_dir(name: &str) -> (StorageManager, PathBuf) {
        let dir = std::env::temp_dir().join(format!("doit-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("notes")).unwrap();
        let settings = AppSettings { storage_path: dir.join("notes").to_string_lossy().into_owned(), ..AppSettings::default() };
        let tracker = writer::SelfWriteTracker::default();
        let manager = StorageManager {
            settings_path: dir.join("settings.json"),
            settings: Arc::new(RwLock::new(settings)),
            settings_seen: std::sync::Mutex::default(),
            outside_shelves_taken: Default::default(),
            notes: Arc::default(),
            shelves: RwLock::new(shelves::Shelves::load(None, &[], &HashMap::new(), std::iter::empty())),
            file_map: Arc::default(),
            writer: writer::NoteWriter::new_with_tracker(tracker.clone()),
            tracker,
            app_handle: Arc::default(),
        };
        manager.install_conflict_handler();
        (manager, dir)
    }

    fn note(id: &str, title: &str, body: &str) -> NoteItem {
        let mut note = NoteItem::from_file(body, "Work - x - 2026-11-10 - 0", "md", 1_762_732_800_000);
        note.id = id.to_string();
        note.title = title.to_string();
        note
    }

    /// The text of every note file in the manager's folder, sorted.
    fn saved_bodies(manager: &StorageManager, dir: &Path) -> Vec<String> {
        manager.flush_writes();
        let mut bodies: Vec<String> = std::fs::read_dir(dir.join("notes"))
            .unwrap()
            .flatten()
            .filter_map(|entry| StorageManager::read_note_file(&entry.path()))
            .map(|note| note.content.iter().map(|line| line.text.as_str()).collect::<Vec<_>>().join("\n"))
            .collect();
        bodies.sort();
        std::fs::remove_dir_all(dir).unwrap();
        bodies
    }

    #[test]
    fn notes_with_the_same_title_keep_a_file_each() {
        let (manager, dir) = manager_in_temp_dir("same-title");
        manager.upsert_note(note("a", "", "first")).unwrap();
        manager.upsert_note(note("b", "", "second")).unwrap();
        // Saving the older note again used to give it the newer note's file name.
        manager.upsert_note(note("a", "", "first, edited")).unwrap();
        manager.upsert_note(note("b", "", "second, edited")).unwrap();

        assert_eq!(saved_bodies(&manager, &dir), ["first, edited", "second, edited"]);
    }

    #[test]
    fn a_settled_text_note_and_a_plain_one_do_not_share_a_number() {
        let (manager, dir) = manager_in_temp_dir("settled-txt");
        let text = |id: &str, settled: bool| {
            let mut note = note(id, "Todo", id);
            note.format = Some("txt".to_string());
            note.is_settled = Some(settled);
            note
        };
        manager.upsert_note(text("a", true)).unwrap();
        manager.upsert_note(text("b", false)).unwrap();
        manager.flush_writes();

        // A .txt note is told apart by its name without the settled mark.
        let mut names: Vec<String> =
            std::fs::read_dir(dir.join("notes")).unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().replace(".settled", "")).collect();
        names.sort();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(names.len(), 2);
        assert_ne!(names[0], names[1]);
    }

    #[test]
    fn changing_only_a_titles_capitals_keeps_the_note() {
        let (manager, dir) = manager_in_temp_dir("capitals");
        manager.upsert_note(note("a", "plan", "ship it")).unwrap();
        manager.flush_writes();
        manager.upsert_note(note("a", "Plan", "ship it today")).unwrap();

        assert_eq!(saved_bodies(&manager, &dir), ["ship it today"]);
    }

    #[test]
    fn a_note_with_a_very_long_title_is_saved() {
        let (manager, dir) = manager_in_temp_dir("long-title");
        let title = "long ".repeat(60);
        let saved = manager.upsert_note(note("a", &title, "the body")).unwrap();
        assert_eq!(saved.title, title.trim());

        assert_eq!(saved_bodies(&manager, &dir), ["the body"]);
    }

    #[test]
    fn a_folder_imports_as_one_shelf_whatever_its_files_say() {
        let dir = std::env::temp_dir().join(format!("doit-shelf-import-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("plain.md"), "# Plain\nno front matter").unwrap();
        // A file DoIT exported from another shelf still lands on the folder's shelf.
        std::fs::write(dir.join("Work - Plan - 2026-11-07 - 0.md"), "---\ncategory: \"Work\"\n---\nship it").unwrap();
        std::fs::write(dir.join("todo.txt"), "- [ ] call").unwrap();
        std::fs::write(dir.join("photo.png"), [0u8, 1, 2]).unwrap();

        let (notes, scanned, skipped) = StorageManager::notes_for_shelf(&dir, "Recipes");
        std::fs::remove_dir_all(&dir).unwrap();

        assert_eq!((scanned, skipped, notes.len()), (3, 0, 3));
        assert!(notes.iter().all(|n| n.category == "Recipes"));
    }

    #[test]
    fn remove_note_file_safely_never_deletes_directories_or_non_note_files() {
        let dir = std::env::temp_dir().join(format!("doit-safe-remove-{}", std::process::id()));
        let notes_subdir = dir.join("folder.md");
        let kept_note = notes_subdir.join("keep.md");
        let non_note = dir.join("settings.json");
        let real_note = dir.join("old.md");
        // An opened external file, left behind when it was saved as .txt instead.
        let external_note = dir.join("notes.markdown");

        std::fs::create_dir_all(&notes_subdir).unwrap();
        std::fs::write(&kept_note, "# Keep").unwrap();
        std::fs::write(&non_note, "{}").unwrap();
        std::fs::write(&real_note, "# Old").unwrap();
        std::fs::write(&external_note, "# External").unwrap();

        super::remove_note_file_safely(&dir);
        super::remove_note_file_safely(&notes_subdir);
        super::remove_note_file_safely(&non_note);
        super::remove_note_file_safely(&real_note);
        super::remove_note_file_safely(&external_note);

        assert!(dir.is_dir());
        assert!(notes_subdir.is_dir());
        assert!(kept_note.is_file());
        assert!(non_note.is_file());
        assert!(!real_note.exists());
        assert!(!external_note.exists());

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn soft_delete_moves_to_trash_and_restores_cleanly() {
        let (manager, dir) = manager_in_temp_dir("soft-delete");
        manager.upsert_note(note("n-del", "Trash Me", "important text")).unwrap();
        let trashed = manager.soft_delete_note("n-del").unwrap().unwrap();
        assert_eq!(trashed.original_id, "n-del");
        assert!(manager.get_all_notes().unwrap().is_empty());
        assert_eq!(manager.list_trash().unwrap().len(), 1);

        let restored = manager.restore_from_trash(&trashed.trash_id).unwrap();
        assert_eq!(restored.title, "Trash Me");
        assert_eq!(manager.get_all_notes().unwrap().len(), 1);
        assert!(manager.list_trash().unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Points `manager` at a new folder holding `files` (name, text), the way Settings does.
    fn point_at_folder(manager: &StorageManager, dir: &Path, files: &[(&str, &str)]) -> Vec<NoteItem> {
        let folder = dir.join("synced");
        std::fs::create_dir_all(&folder).unwrap();
        for (name, text) in files {
            std::fs::write(folder.join(name), text).unwrap();
        }
        let mut patch = serde_json::Map::new();
        patch.insert("storage_path".into(), folder.to_string_lossy().into_owned().into());
        manager.update_settings(patch).unwrap();
        manager.get_all_notes().unwrap()
    }

    #[test]
    fn a_byte_order_mark_does_not_hide_the_front_matter() {
        let (manager, dir) = manager_in_temp_dir("bom");
        let notes = point_at_folder(
            &manager,
            &dir,
            &[("Work - Plan - 2026-10-01 - 0.md", "\u{feff}---\r\nid: \"plan-1\"\r\ntitle: \"Plan\"\r\n---\r\n\r\nBody\r\n")],
        );
        assert_eq!(notes[0].id, "plan-1");
        assert_eq!(notes[0].content.iter().map(|c| c.text.as_str()).collect::<Vec<_>>(), ["Body"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_sync_conflict_copy_gets_its_own_id_and_keeps_it() {
        let (manager, dir) = manager_in_temp_dir("conflict-copy");
        let file = |body: &str| format!("---\nid: \"budget\"\ntitle: \"Budget\"\n---\n\n{body}\n");
        let (laptop, desktop) = (file("from the laptop"), file("from the desktop"));
        let files = [("Work - Budget - 2026-10-01 - 0 (1).md", desktop.as_str()), ("Work - Budget - 2026-10-01 - 0.md", laptop.as_str())];
        let ids = |notes: Vec<NoteItem>| {
            let mut ids: Vec<(String, String)> = notes.into_iter().map(|n| (n.id, n.content[0].text.clone())).collect();
            ids.sort();
            ids
        };
        let first = ids(point_at_folder(&manager, &dir, &files));
        assert_eq!(first[0], ("budget".to_string(), "from the laptop".to_string()));
        assert_ne!(first[1].0, "budget");
        // Loading the folder again (a restart, or the other machine) gives the copy the same id.
        let _ = std::fs::remove_dir_all(dir.join("synced"));
        assert_eq!(ids(point_at_folder(&manager, &dir, &files)), first);
        // Retitled on the laptop, the original's name is now the longer one; it still keeps the id.
        // (A fresh manager: pointing at the folder already in use doesn't reload it.)
        let (fresh, fresh_dir) = manager_in_temp_dir("conflict-copy-retitled");
        let retitled = [("Work - Budget - 2026-10-01 - 0 (1).md", desktop.as_str()), ("Work - Budget for Q4 - 2026-10-01 - 0.md", laptop.as_str())];
        let after = ids(point_at_folder(&fresh, &fresh_dir, &retitled));
        assert!(after.contains(&("budget".to_string(), "from the laptop".to_string())), "{after:?}");
        let _ = std::fs::remove_dir_all(&fresh_dir);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_note_renamed_on_another_machine_keeps_its_id() {
        let (manager, dir) = manager_in_temp_dir("renamed-elsewhere");
        let notes = point_at_folder(&manager, &dir, &[("Work - Hiring - 2026-10-01 - 0.md", "---\nid: \"hiring\"\ntitle: \"Hiring\"\n---\n\nTwo interviews\n")]);
        assert_eq!(notes[0].id, "hiring");
        // The other machine edited it on a new day, so its sync client renames the file.
        let (old, new) = (dir.join("synced/Work - Hiring - 2026-10-01 - 0.md"), dir.join("synced/Work - Hiring - 2026-12-05 - 0.md"));
        std::fs::rename(&old, &new).unwrap();
        let payload = manager.sync_external_changes(&[new], &[old]);
        assert!(payload.added.is_empty() && payload.removed_ids.is_empty());
        assert_eq!(manager.get_all_notes().unwrap().iter().map(|n| n.id.as_str()).collect::<Vec<_>>(), ["hiring"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sync_external_changes_handles_create_update_and_delete() {
        let (manager, dir) = manager_in_temp_dir("external-sync");
        let notes_dir = dir.join("notes");
        let ext_file = notes_dir.join("External Note.md");
        std::fs::write(&ext_file, "---\ntitle: \"From Sync\"\ncategory: \"SyncShelf\"\n---\nhello").unwrap();

        let created = manager.sync_external_changes(std::slice::from_ref(&ext_file), &[]);
        assert_eq!(created.added.len(), 1);
        let note_id = created.added[0].id.clone();

        std::fs::write(&ext_file, "---\ntitle: \"From Sync\"\ncategory: \"SyncShelf\"\n---\nupdated body").unwrap();
        let updated = manager.sync_external_changes(std::slice::from_ref(&ext_file), &[]);
        assert_eq!(updated.updated.len(), 1);
        assert_eq!(updated.updated[0].id, note_id);
        assert_eq!(updated.updated[0].content[0].text, "updated body");

        std::fs::remove_file(&ext_file).unwrap();
        let removed = manager.sync_external_changes(&[], &[ext_file]);
        assert_eq!(removed.removed_ids, vec![note_id]);
        assert!(manager.get_all_notes().unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_shelf_an_agent_adds_to_the_settings_is_taken_in_and_never_written_over() {
        let (manager, dir) = manager_in_temp_dir("outside-shelves");
        manager.create_shelf("Work").unwrap();
        let path = dir.join("settings.json");
        let names = |m: &StorageManager| m.get_shelves().unwrap().into_iter().map(|s| s.name).collect::<Vec<_>>();

        // The MCP server, another process, adds a shelf to settings.json.
        let mut saved: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let mut list: Vec<crate::models::Shelf> = serde_json::from_value(saved["shelves"].clone()).unwrap();
        list.insert(0, crate::models::Shelf { name: "Product".into(), icon: None, collapsed: false });
        saved["shelves"] = serde_json::to_value(&list).unwrap();
        std::fs::write(&path, serde_json::to_string_pretty(&saved).unwrap()).unwrap();

        assert!(manager.adopt_outside_shelves());
        assert_eq!(names(&manager), ["Product", "Work", "Uncategorized"]);
        assert!(!manager.adopt_outside_shelves(), "taken once");

        // DoIT's own next save keeps it rather than writing its old list back.
        manager.create_shelf("Later").unwrap();
        let on_disk = std::fs::read_to_string(&path).unwrap();
        assert!(on_disk.contains("\"Product\"") && on_disk.contains("\"Later\""));
        assert!(!manager.adopt_outside_shelves(), "DoIT's own write is not an outside change");
        assert!(manager.take_outside_shelf_change(), "the windows are told once");
        assert!(!manager.take_outside_shelf_change());

        // The agent deletes it again. Its notes move first, but DoIT may still hold one on it: the
        // shelf goes all the same, and that note follows when its file is read.
        if let Ok(mut notes) = manager.notes.write() {
            let mut on_product = NoteItem::from_file("body", "p1", "md", 10);
            on_product.category = "Product".into();
            notes.push(on_product);
        }
        let mut saved: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let list: Vec<crate::models::Shelf> = serde_json::from_value(saved["shelves"].clone()).unwrap();
        saved["shelves"] = serde_json::to_value(list.into_iter().filter(|s| s.name != "Product").collect::<Vec<_>>()).unwrap();
        std::fs::write(&path, serde_json::to_string_pretty(&saved).unwrap()).unwrap();
        assert!(manager.take_outside_shelf_change());
        assert_eq!(names(&manager), ["Later", "Work", "Uncategorized"]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_that_changes_without_changing_its_note_reports_only_the_new_version() {
        let (manager, dir) = manager_in_temp_dir("external-sync-version");
        let file = dir.join("notes").join("Same.md");
        std::fs::write(&file, "---\ntitle: \"Same\"\n---\n- [x] shipped").unwrap();
        let note_id = manager.sync_external_changes(std::slice::from_ref(&file), &[]).added[0].id.clone();

        // A tick on a task that was already ticked, or a trailing newline: new bytes, same note.
        std::fs::write(&file, "---\ntitle: \"Same\"\n---\n- [x] shipped\n").unwrap();
        let synced = manager.sync_external_changes(std::slice::from_ref(&file), &[]);
        assert!(synced.updated.is_empty());
        let stored = manager.get_all_notes().unwrap().into_iter().find(|n| n.id == note_id).unwrap();
        assert_eq!(synced.versions, vec![NoteVersion { id: note_id, file_version: stored.file_version }]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_gvfs_virtual_cloud_mounts() {
        assert!(StorageManager::unsupported_virtual_storage_error(Path::new(
            "/run/user/1000/gvfs/google-drive:host=gmail.com,user=test/0APIWfo"
        ))
        .is_some());
        assert!(StorageManager::unsupported_virtual_storage_error(Path::new(
            "/run/user/1000/gvfs/onedrive:host=live.com/notes"
        ))
        .is_some());
        assert!(StorageManager::unsupported_virtual_storage_error(Path::new(
            "/home/user/Documents/DoIT/Notes"
        ))
        .is_none());
        assert!(StorageManager::unsupported_virtual_storage_error(Path::new(
            "/home/user/Dropbox/Notes"
        ))
        .is_none());
        assert!(StorageManager::unsupported_virtual_storage_error(Path::new(
            "/home/user/GoogleDrive/DoIT"
        ))
        .is_none());

        let (manager, dir) = manager_in_temp_dir("reject-gvfs");
        let original = manager.get_settings().unwrap().storage_path;
        let mut patch = serde_json::Map::new();
        patch.insert(
            "storage_path".into(),
            serde_json::Value::String("/run/user/1000/gvfs/google-drive:host=gmail.com,user=test/0APIWfo".into()),
        );
        assert!(manager.update_settings(patch).is_err());
        assert_eq!(manager.get_settings().unwrap().storage_path, original);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn update_lane_preserves_last_edited_clears_todo_refuses_txt_and_syncs_external_changes() {
        let (manager, dir) = manager_in_temp_dir("lane-ops");
        let notes_dir = dir.join("notes");
        let ts = 1790812800000i64; // 2026-10-01
        let expected_date = crate::models::format_date(ts);
        let md_path = notes_dir.join(format!("Work - Feature - {expected_date} - 0.md"));
        let txt_path = notes_dir.join(format!("Work - Plain - {expected_date} - 0.txt"));
        std::fs::write(&md_path, format!("---\nid: \"m1\"\ntitle: \"Feature\"\ncategory: \"Work\"\nlast_edited: {ts}\n---\n\nbody\n")).unwrap();
        std::fs::write(&txt_path, "plain text").unwrap();

        let _ = manager.sync_external_changes(&[md_path.clone(), txt_path.clone()], &[]);
        let moved = manager.update_lane("m1", Some("doing".into())).unwrap();
        assert_eq!(moved.lane.as_deref(), Some("doing"));
        assert_eq!(moved.last_edited, ts);
        manager.flush_writes();
        let disk = std::fs::read_to_string(&md_path).unwrap();
        assert!(disk.contains("lane: \"doing\"\n"));

        // Moving to To do clears `lane:` from frontmatter without touching `last_edited`.
        let back = manager.update_lane("m1", Some("todo".into())).unwrap();
        assert_eq!(back.lane, None);
        assert_eq!(back.last_edited, ts);
        manager.flush_writes();
        assert!(!std::fs::read_to_string(&md_path).unwrap().contains("lane:"));

        // External edit changing only `lane:` is detected by sync_external_changes.
        std::fs::write(&md_path, format!("---\nid: \"m1\"\ntitle: \"Feature\"\ncategory: \"Work\"\nlast_edited: {ts}\nlane: \"done\"\n---\n\nbody\n")).unwrap();
        let synced = manager.sync_external_changes(&[md_path], &[]);
        assert_eq!(synced.updated.len(), 1);
        assert_eq!(synced.updated[0].lane.as_deref(), Some("done"));

        // `.txt` notes cannot move out of To do.
        let txt_id = manager.get_all_notes().unwrap().into_iter().find(|n| n.format.as_deref() == Some("txt")).unwrap().id;
        assert!(manager.update_lane(&txt_id, Some("doing".into())).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
