use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::models::{clean_yaml_scalar, NoteItem, TrashItem};

pub const TRASH_RETENTION_MS: u64 = 30 * 24 * 60 * 60 * 1000;

pub fn trash_dir(storage_dir: &Path) -> PathBuf {
    storage_dir.join(".trash")
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn is_valid_trash_id(id: &str) -> bool {
    let trimmed = id.trim();
    !trimmed.is_empty()
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.contains("..")
        && !trimmed.contains('\0')
        && trimmed == id
}

fn sanitize_trash_token(raw: &str) -> String {
    let mut out = String::new();
    for c in raw.chars() {
        if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
            out.push(c);
        } else {
            out.push('_');
        }
        if out.len() >= 48 {
            break;
        }
    }
    if out.is_empty() {
        "note".to_string()
    } else {
        out
    }
}

fn note_preview(note: &NoteItem) -> String {
    let joined: String = note
        .content
        .iter()
        .map(|item| item.text.trim())
        .filter(|t| !t.is_empty())
        .take(3)
        .collect::<Vec<_>>()
        .join(" · ");
    let mut out: String = joined.chars().take(160).collect();
    if joined.chars().count() > 160 {
        out.push('…');
    }
    out
}

pub fn move_to_trash(
    storage_dir: &Path,
    file_path: &Path,
    note: &NoteItem,
    deleted_at: u64,
) -> Result<TrashItem, String> {
    let Ok(meta) = fs::symlink_metadata(file_path) else {
        return Err("Note file no longer exists on disk.".to_string());
    };
    if meta.is_dir() || file_path.is_dir() || !(meta.file_type().is_file() || meta.file_type().is_symlink()) {
        return Err("Refusing to move a directory or non-file to Trash.".to_string());
    }
    let ext = file_path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_else(|| "md".to_string());
    if !matches!(ext.as_str(), "md" | "markdown" | "txt") {
        return Err("Only note files can be moved to Trash.".to_string());
    }

    let dir = trash_dir(storage_dir);
    fs::create_dir_all(&dir).map_err(|e| format!("Cannot create trash folder: {e}"))?;

    let token = sanitize_trash_token(&note.id);
    let mut trash_id = format!("{deleted_at}_{token}");
    let mut suffix = 1usize;
    while dir.join(format!("{trash_id}.meta.json")).exists() {
        trash_id = format!("{deleted_at}_{token}_{suffix}");
        suffix += 1;
    }

    let payload_ext = if ext == "txt" { "txt" } else { "md" };
    let dest_file = dir.join(format!("{trash_id}.{payload_ext}"));
    if fs::rename(file_path, &dest_file).is_err() {
        fs::copy(file_path, &dest_file).map_err(|e| format!("Cannot copy note to trash: {e}"))?;
        super::remove_note_file_safely(file_path);
    }

    let original_filename = file_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("note.md")
        .to_string();

    let item = TrashItem {
        trash_id: trash_id.clone(),
        original_id: note.id.clone(),
        title: clean_yaml_scalar(&note.title),
        category: clean_yaml_scalar(&note.category),
        format: payload_ext.to_string(),
        original_filename,
        deleted_at,
        expires_at: deleted_at.saturating_add(TRASH_RETENTION_MS),
        preview: note_preview(note),
    };

    let meta_path = dir.join(format!("{trash_id}.meta.json"));
    let json = serde_json::to_string_pretty(&item).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("{trash_id}.meta.tmp"));
    let mut f = File::create(&tmp).map_err(|e| format!("Cannot write trash metadata: {e}"))?;
    f.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
    let _ = f.sync_all();
    drop(f);
    fs::rename(&tmp, &meta_path).map_err(|e| format!("Cannot finalise trash metadata: {e}"))?;

    Ok(item)
}

fn find_payload_path(dir: &Path, item: &TrashItem) -> Option<PathBuf> {
    let preferred = dir.join(format!("{}.{}", item.trash_id, item.format));
    if preferred.is_file() {
        return Some(preferred);
    }
    for ext in ["md", "txt", "markdown"] {
        let candidate = dir.join(format!("{}.{ext}", item.trash_id));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn delete_trash_files(dir: &Path, trash_id: &str) {
    let meta = dir.join(format!("{trash_id}.meta.json"));
    if meta.is_file() {
        let _ = fs::remove_file(meta);
    }
    for ext in ["md", "txt", "markdown"] {
        let candidate = dir.join(format!("{trash_id}.{ext}"));
        if candidate.is_file() {
            let _ = fs::remove_file(candidate);
        }
    }
}

pub fn purge_expired(storage_dir: &Path, current_ms: u64) -> usize {
    let dir = trash_dir(storage_dir);
    if !dir.is_dir() {
        return 0;
    }
    let mut purged = 0usize;
    let Ok(entries) = fs::read_dir(&dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !name.ends_with(".meta.json") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(item) = serde_json::from_str::<TrashItem>(&raw) else {
            continue;
        };
        if item.expires_at <= current_ms && is_valid_trash_id(&item.trash_id) {
            delete_trash_files(&dir, &item.trash_id);
            purged += 1;
        }
    }
    purged
}

pub fn list_trash(storage_dir: &Path, current_ms: u64) -> Vec<TrashItem> {
    let _ = purge_expired(storage_dir, current_ms);
    let dir = trash_dir(storage_dir);
    if !dir.is_dir() {
        return vec![];
    }
    let mut items = Vec::new();
    let Ok(entries) = fs::read_dir(&dir) else {
        return items;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !name.ends_with(".meta.json") {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(item) = serde_json::from_str::<TrashItem>(&raw) {
                if find_payload_path(&dir, &item).is_some() {
                    items.push(item);
                } else if is_valid_trash_id(&item.trash_id) {
                    let _ = fs::remove_file(&path);
                }
            }
        }
    }
    items.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
    items
}

fn non_colliding_target(storage_dir: &Path, original_filename: &str, format: &str) -> PathBuf {
    let safe_name = Path::new(original_filename)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("restored-note.md");
    let direct = storage_dir.join(safe_name);
    if !direct.exists() {
        return direct;
    }
    let ext = Path::new(safe_name)
        .extension()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(format);
    let stem = Path::new(safe_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("restored-note");
    for idx in 1..10_000 {
        let candidate = storage_dir.join(format!("{stem} (restored {idx}).{ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    storage_dir.join(format!("{stem} (restored {}).{ext}", now_ms()))
}

pub fn restore_trash_item(
    storage_dir: &Path,
    trash_id: &str,
) -> Result<(TrashItem, PathBuf), String> {
    if !is_valid_trash_id(trash_id) {
        return Err("Invalid trash item identifier.".to_string());
    }
    let dir = trash_dir(storage_dir);
    let meta_path = dir.join(format!("{trash_id}.meta.json"));
    let raw = fs::read_to_string(&meta_path)
        .map_err(|_| "That trash item could not be found.".to_string())?;
    let item: TrashItem = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let payload_path = find_payload_path(&dir, &item)
        .ok_or_else(|| "The note file in Trash is missing.".to_string())?;

    let _ = fs::create_dir_all(storage_dir);
    let target = non_colliding_target(storage_dir, &item.original_filename, &item.format);
    if fs::rename(&payload_path, &target).is_err() {
        fs::copy(&payload_path, &target).map_err(|e| format!("Cannot restore file: {e}"))?;
        let _ = fs::remove_file(&payload_path);
    }
    let _ = fs::remove_file(&meta_path);

    Ok((item, target))
}

pub fn permanently_delete_trash_item(storage_dir: &Path, trash_id: &str) -> Result<(), String> {
    if !is_valid_trash_id(trash_id) {
        return Err("Invalid trash item identifier.".to_string());
    }
    let dir = trash_dir(storage_dir);
    if dir.is_dir() {
        delete_trash_files(&dir, trash_id);
    }
    Ok(())
}

pub fn empty_trash(storage_dir: &Path) -> Result<usize, String> {
    let dir = trash_dir(storage_dir);
    if !dir.is_dir() {
        return Ok(0);
    }
    let mut removed = 0usize;
    let entries = fs::read_dir(&dir).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
                if name.ends_with(".meta.json") {
                    removed += 1;
                }
            }
            let _ = fs::remove_file(path);
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_note(id: &str, title: &str) -> NoteItem {
        let mut n = NoteItem::from_file("- [ ] finish tests", "Work - Plan - 2026-12-03 - 0", "md", 100);
        n.id = id.to_string();
        n.title = title.to_string();
        n
    }

    #[test]
    fn soft_delete_restore_collision_and_expiry_work() {
        let dir = std::env::temp_dir().join(format!("doit-trash-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let note_file = dir.join("Work - Plan - 2026-12-03 - 0.md");
        fs::write(&note_file, "---\nid: \"n1\"\ntitle: \"Plan\"\n---\nhello").unwrap();

        let item = move_to_trash(&dir, &note_file, &sample_note("n1", "Plan"), 1_000).unwrap();
        assert!(!note_file.exists());

        // Create a colliding file with the same original filename before restoring
        fs::write(&note_file, "newer version").unwrap();
        let listed = list_trash(&dir, 2_000);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].trash_id, item.trash_id);

        let (_meta, restored_path) = restore_trash_item(&dir, &item.trash_id).unwrap();
        assert!(restored_path.is_file());
        assert_ne!(restored_path, note_file);
        assert!(list_trash(&dir, 3_000).is_empty());

        // Expiry purge after 30 days
        let old_file = dir.join("old.md");
        fs::write(&old_file, "old note").unwrap();
        let expired = move_to_trash(&dir, &old_file, &sample_note("n2", "Old"), 5_000).unwrap();
        assert_eq!(list_trash(&dir, 5_000 + TRASH_RETENTION_MS).len(), 0);
        assert!(!trash_dir(&dir).join(format!("{}.md", expired.trash_id)).exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_path_traversal_ids() {
        let dir = std::env::temp_dir().join(format!("doit-trash-safe-{}", std::process::id()));
        assert!(restore_trash_item(&dir, "../etc/passwd").is_err());
        assert!(permanently_delete_trash_item(&dir, "..\\secret").is_err());
    }
}
