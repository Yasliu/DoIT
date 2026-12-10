use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

use super::writer::{normalize_watch_key, FileStamp, SelfWriteTracker};
use super::StorageManager;

const POLL_INTERVAL: Duration = Duration::from_millis(2000);
const SETTLE_DELAY: Duration = Duration::from_millis(250);
const SELF_WRITE_WINDOW: Duration = Duration::from_millis(3000);

pub fn is_ignored_sync_filename(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('.')
        || trimmed.starts_with("~$")
        || trimmed.starts_with(".#")
        || trimmed.ends_with('~')
    {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.ends_with(".tmp")
        || lower.ends_with(".swp")
        || lower.ends_with(".swo")
        || lower.ends_with(".part")
        || lower.ends_with(".crdownload")
        || lower.ends_with(".doit-tmp")
        || lower.contains(".syncthing.")
    {
        return true;
    }
    !(lower.ends_with(".md") || lower.ends_with(".txt"))
}

pub fn scan_dir_snapshot(dir: &Path) -> HashMap<PathBuf, FileStamp> {
    let mut map = HashMap::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return map;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if is_ignored_sync_filename(name) {
            continue;
        }
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        map.insert(normalize_watch_key(&path), FileStamp::from_metadata(&meta));
    }
    map
}

pub fn diff_snapshots(
    prev: &HashMap<PathBuf, FileStamp>,
    curr: &HashMap<PathBuf, FileStamp>,
    tracker: &SelfWriteTracker,
    window: Duration,
) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let mut changed = Vec::new();
    let mut removed = Vec::new();

    for (path, stamp) in curr {
        let modified = prev.get(path) != Some(stamp);
        if modified && !tracker.is_own_version(path, Some(stamp), window) {
            changed.push(path.clone());
        }
    }

    for path in prev.keys() {
        if !curr.contains_key(path) && !tracker.was_self_written(path, window) {
            removed.push(path.clone());
        }
    }

    changed.sort();
    removed.sort();
    (changed, removed)
}

pub fn start(app: AppHandle) {
    std::thread::Builder::new()
        .name("doit-sync-watcher".into())
        .spawn(move || run_loop(app))
        .expect("sync watcher thread");
}

fn run_loop(app: AppHandle) {
    let mut watched_dir: Option<PathBuf> = None;
    let mut prev: HashMap<PathBuf, FileStamp> = HashMap::new();

    loop {
        std::thread::sleep(POLL_INTERVAL);

        let storage = app.state::<StorageManager>();
        let Ok(dir) = storage.notes_dir() else {
            continue;
        };
        let canon_dir = fs::canonicalize(&dir).unwrap_or(dir);
        if watched_dir.as_ref() != Some(&canon_dir) {
            prev = scan_dir_snapshot(&canon_dir);
            watched_dir = Some(canon_dir);
            continue;
        }

        let curr = scan_dir_snapshot(&canon_dir);
        let tracker = storage.self_write_tracker();
        let (changed, removed) = diff_snapshots(&prev, &curr, &tracker, SELF_WRITE_WINDOW);
        prev = curr;

        if changed.is_empty() && removed.is_empty() {
            adopt_outside_shelves(&app, &storage);
            continue;
        }

        std::thread::sleep(SETTLE_DELAY);

        // Re-check folder & re-verify paths after settle pause so atomic editor swaps don't false-fire.
        let Ok(latest_dir) = storage.notes_dir() else {
            continue;
        };
        let latest_canon = fs::canonicalize(&latest_dir).unwrap_or(latest_dir);
        if latest_canon != canon_dir {
            prev = scan_dir_snapshot(&latest_canon);
            watched_dir = Some(latest_canon);
            continue;
        }

        let final_changed: Vec<PathBuf> = changed
            .into_iter()
            .filter(|p| p.is_file() && !tracker.is_own_version(p, FileStamp::of(p).as_ref(), SELF_WRITE_WINDOW))
            .collect();
        let final_removed: Vec<PathBuf> = removed
            .into_iter()
            .filter(|p| !p.exists() && !tracker.was_self_written(p, SELF_WRITE_WINDOW))
            .collect();

        if !final_changed.is_empty() || !final_removed.is_empty() {
            let payload = storage.sync_external_changes(&final_changed, &final_removed);
            if !payload.added.is_empty()
                || !payload.updated.is_empty()
                || !payload.removed_ids.is_empty()
                || !payload.versions.is_empty()
            {
                let _ = app.emit("workspace-external-sync", &payload);
            }
            prev = scan_dir_snapshot(&canon_dir);
        }
        // After the notes: an agent deleting a shelf moves its notes first, and the shelf must not
        // be kept for notes that have not arrived yet.
        adopt_outside_shelves(&app, &storage);
    }
}

/// A shelf an agent created or deleted (through the MCP server) shows in every window.
fn adopt_outside_shelves(app: &AppHandle, storage: &StorageManager) {
    if storage.take_outside_shelf_change() {
        let _ = app.emit("shelves-changed", ());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_edit_from_another_machine_just_after_a_save_is_not_taken_for_ours() {
        let tracker = SelfWriteTracker::default();
        let dir = std::env::temp_dir().join(format!("doit-watch-race-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = normalize_watch_key(&dir.join("Work - Plan - 2026-12-05 - 0.md"));

        let before = scan_dir_snapshot(&dir);
        fs::write(&path, "our save").unwrap();
        tracker.mark_written(&path);
        let ours = scan_dir_snapshot(&dir);
        let window = Duration::from_secs(3);
        assert!(diff_snapshots(&before, &ours, &tracker, window).0.is_empty());

        // A second later the sync client delivers the other machine's edit of the same file.
        fs::write(&path, "their edit, a little longer").unwrap();
        let theirs = scan_dir_snapshot(&dir);
        assert_eq!(diff_snapshots(&ours, &theirs, &tracker, window).0, vec![path]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn filters_temp_hidden_and_non_note_files() {
        assert!(is_ignored_sync_filename(".DS_Store"));
        assert!(is_ignored_sync_filename(".trash"));
        assert!(is_ignored_sync_filename("~$plan.md"));
        assert!(is_ignored_sync_filename("plan.md.swp"));
        assert!(is_ignored_sync_filename("note.tmp"));
        assert!(is_ignored_sync_filename("sync.syncthing.md.tmp"));
        assert!(is_ignored_sync_filename("photo.png"));
        assert!(!is_ignored_sync_filename("Work - Plan - 2026-12-03 - 0.md"));
        assert!(!is_ignored_sync_filename("scratch.txt"));
    }

    #[test]
    fn suppresses_self_writes_and_detects_external_edits() {
        let tracker = SelfWriteTracker::default();
        let dir = std::env::temp_dir().join(format!("doit-watch-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let self_path = normalize_watch_key(&dir.join("self.md"));
        let ext_path = normalize_watch_key(&dir.join("external.md"));
        tracker.mark(&self_path);

        let prev = HashMap::new();
        let mut curr = HashMap::new();
        curr.insert(
            self_path.clone(),
            FileStamp {
                len: 10,
                modified_ns: 1,
            },
        );
        curr.insert(
            ext_path.clone(),
            FileStamp {
                len: 20,
                modified_ns: 2,
            },
        );

        let (changed, removed) = diff_snapshots(&prev, &curr, &tracker, Duration::from_secs(3));
        assert_eq!(changed, vec![ext_path]);
        assert!(removed.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
