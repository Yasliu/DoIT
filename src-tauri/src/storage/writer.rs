//! Writes note files on one background thread, in the order the edits happened.
//!
//! Each note has at most one pending job. A newer save of a note that is still waiting replaces
//! the waiting one, so a burst of edits (typing a title renames the file on every save) costs one
//! write, and an older version can never land on disk after a newer one.

use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use crate::models::{content_version, NoteItem};

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

pub type ConflictHandler = Arc<dyn Fn(String, PathBuf, NoteItem) + Send + Sync>;

/// A file's length and modification time: how the watcher tells that a file changed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileStamp {
    pub len: u64,
    pub modified_ns: i128,
}

impl FileStamp {
    pub fn from_metadata(meta: &fs::Metadata) -> Self {
        let modified_ns = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as i128)
            .unwrap_or(0);
        Self { len: meta.len(), modified_ns }
    }

    pub fn of(path: &Path) -> Option<Self> {
        fs::metadata(path).ok().map(|meta| Self::from_metadata(&meta))
    }
}

/// When a path was marked, and the stamp it had right after DoIT's write landed.
type Mark = (Instant, Option<FileStamp>);

/// The files DoIT itself is writing or just wrote, so the watcher doesn't read them back as edits
/// from another machine.
#[derive(Clone, Default)]
pub struct SelfWriteTracker {
    recent: Arc<Mutex<HashMap<PathBuf, Mark>>>,
}

impl SelfWriteTracker {
    /// DoIT is about to write or remove `path`.
    pub fn mark(&self, path: &Path) {
        self.record(path, None);
    }

    /// DoIT's write of `path` has landed: from now on only that exact version counts as its own.
    pub fn mark_written(&self, path: &Path) {
        self.record(path, FileStamp::of(path));
    }

    /// DoIT did not write `path` after all (its save was refused): changes to it are someone else's.
    pub fn forget(&self, path: &Path) {
        let key = normalize_watch_key(path);
        self.recent.lock().unwrap_or_else(|e| e.into_inner()).remove(&key);
    }

    fn record(&self, path: &Path, stamp: Option<FileStamp>) {
        let key = normalize_watch_key(path);
        let now = Instant::now();
        let mut guard = self.recent.lock().unwrap_or_else(|e| e.into_inner());
        guard.insert(key, (now, stamp));
        if guard.len() > 128 {
            guard.retain(|_, (ts, _)| now.duration_since(*ts) < Duration::from_secs(15));
        }
    }

    /// Whether DoIT wrote or removed `path` within `window`.
    pub fn was_self_written(&self, path: &Path, window: Duration) -> bool {
        self.entry_within(path, window).is_some()
    }

    /// Whether `path`, as it is now (`current`), is DoIT's own write. Within `window` of a write
    /// that has landed, only the version DoIT wrote is: a sync client that delivers another
    /// machine's edit a moment after a local save changes the stamp, and that edit must not be
    /// taken for DoIT's own and lost.
    pub fn is_own_version(&self, path: &Path, current: Option<&FileStamp>, window: Duration) -> bool {
        match self.entry_within(path, window) {
            Some(Some(written)) => current == Some(&written),
            Some(None) => true,
            None => false,
        }
    }

    fn entry_within(&self, path: &Path, window: Duration) -> Option<Option<FileStamp>> {
        let key = normalize_watch_key(path);
        let guard = self.recent.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .get(&key)
            .filter(|(ts, _)| Instant::now().duration_since(*ts) <= window)
            .map(|(_, stamp)| stamp.clone())
    }
}

pub(crate) fn normalize_watch_key(path: &Path) -> PathBuf {
    if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
        let canon_parent = fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf());
        return canon_parent.join(name);
    }
    path.to_path_buf()
}

pub struct NoteWriter {
    shared: Arc<Shared>,
}

impl NoteWriter {
    #[cfg(test)]
    pub fn new() -> Self {
        Self::new_with_tracker(SelfWriteTracker::default())
    }

    pub fn new_with_tracker(tracker: SelfWriteTracker) -> Self {
        let shared = Arc::new(Shared::with_tracker(tracker));
        let worker = shared.clone();
        std::thread::Builder::new()
            .name("doit-notes".into())
            .spawn(move || worker.run())
            .expect("note writer thread");
        Self { shared }
    }

    pub fn set_conflict_handler(&self, handler: ConflictHandler) {
        if let Ok(mut guard) = self.shared.on_conflict.lock() {
            *guard = Some(handler);
        }
    }

    /// Writes the note `id` to `path`, then removes `previous` (its old file name) if that differs.
    /// Checks `expected_version` against the current bytes on disk before overwriting unless `None`.
    pub fn write(
        &self,
        id: &str,
        path: PathBuf,
        content: String,
        previous: Option<PathBuf>,
        expected_version: Option<String>,
        attempted: NoteItem,
    ) {
        self.shared.tracker.mark(&path);
        if let Some(ref prev) = previous {
            self.shared.tracker.mark(prev);
        }
        self.shared
            .enqueue(id, previous, Some((path, content)), expected_version, Some(attempted));
    }

    /// Removes the note `id`, whose file is `path`.
    pub fn delete(&self, id: &str, path: PathBuf) {
        self.shared.tracker.mark(&path);
        self.shared.enqueue(id, Some(path), None, None, None);
    }

    /// Blocks until every queued job is on disk.
    pub fn flush(&self) {
        let mut queue = self.shared.lock();
        while !queue.order.is_empty() || queue.busy {
            queue = self.shared.wake.wait(queue).unwrap_or_else(|e| e.into_inner());
        }
    }
}

#[derive(Default)]
struct Shared {
    queue: Mutex<Queue>,
    wake: Condvar,
    tracker: SelfWriteTracker,
    last_written: Mutex<HashMap<String, String>>,
    on_conflict: Mutex<Option<ConflictHandler>>,
}

#[derive(Default)]
struct Queue {
    order: VecDeque<String>,
    pending: HashMap<String, Job>,
    busy: bool,
}

struct Job {
    id: String,
    /// The note's file as it is on disk now; removed once the new state is written.
    on_disk: Option<PathBuf>,
    /// Where the note goes and what it says; `None` deletes it.
    target: Option<(PathBuf, String)>,
    /// Byte-hash of the disk state this save expects to replace (`None` forces overwrite).
    expected_version: Option<String>,
    attempted: Option<NoteItem>,
}

impl Shared {
    fn with_tracker(tracker: SelfWriteTracker) -> Self {
        Self {
            queue: Mutex::default(),
            wake: Condvar::default(),
            tracker,
            last_written: Mutex::default(),
            on_conflict: Mutex::default(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Queue> {
        self.queue.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn enqueue(
        &self,
        id: &str,
        on_disk: Option<PathBuf>,
        target: Option<(PathBuf, String)>,
        expected_version: Option<String>,
        attempted: Option<NoteItem>,
    ) {
        let mut queue = self.lock();
        match queue.pending.get_mut(id) {
            // The waiting job never reached the disk, so its `on_disk` and initial `expected_version`
            // are still what it expects to replace — unless this newer job forces overwrite (`None`).
            Some(waiting) => {
                waiting.target = target;
                waiting.attempted = attempted;
                if expected_version.is_none() {
                    waiting.expected_version = None;
                }
            }
            None => {
                queue.pending.insert(
                    id.to_string(),
                    Job {
                        id: id.to_string(),
                        on_disk,
                        target,
                        expected_version,
                        attempted,
                    },
                );
                queue.order.push_back(id.to_string());
            }
        }
        self.wake.notify_all();
    }

    fn run(&self) {
        loop {
            let job = {
                let mut queue = self.lock();
                loop {
                    if let Some(id) = queue.order.pop_front() {
                        queue.busy = true;
                        break queue.pending.remove(&id);
                    }
                    queue = self.wake.wait(queue).unwrap_or_else(|e| e.into_inner());
                }
            };
            if let Some(job) = job {
                apply(job, &self.tracker, &self.last_written, &self.on_conflict);
            }
            self.lock().busy = false;
            self.wake.notify_all();
        }
    }
}

fn apply(
    mut job: Job,
    tracker: &SelfWriteTracker,
    last_written: &Mutex<HashMap<String, String>>,
    on_conflict: &Mutex<Option<ConflictHandler>>,
) {
    if let Some((ref path, ref content)) = job.target {
        if let Some(ref expected) = job.expected_version {
            let existing = job.on_disk.as_deref().unwrap_or(path.as_path());
            if existing.is_file() {
                if let Ok(disk_bytes) = fs::read(existing) {
                    let disk_ver = content_version(&disk_bytes);
                    let matches_last_self = last_written
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .get(&job.id)
                        .is_some_and(|v| v == &disk_ver);
                    if disk_ver != *expected && !matches_last_self {
                        // Nothing gets written, so the watcher must see the next outside edit of
                        // these files for what it is, not take it for this save.
                        tracker.forget(path);
                        if let Some(old) = &job.on_disk {
                            tracker.forget(old);
                        }
                        let handler = on_conflict.lock().unwrap_or_else(|e| e.into_inner()).clone();
                        if let (Some(handler), Some(attempted)) = (handler, job.attempted.take()) {
                            handler(job.id.clone(), existing.to_path_buf(), attempted);
                        }
                        return;
                    }
                }
            }
        }

        // A change of capitals only ("plan" to "Plan"): where the file system ignores case both names
        // are one file, and removing the old name afterwards would remove the note. Rename it instead.
        if let Some(old) = &job.on_disk {
            let lower = |p: &Path| p.to_string_lossy().to_lowercase();
            if old != path && lower(old) == lower(path) {
                tracker.mark(old);
                tracker.mark(path);
                let _ = fs::rename(old, path);
                job.on_disk = None;
            }
        }

        tracker.mark(path);
        let ok = write_atomically(path, content);
        if ok {
            tracker.mark_written(path);
            let ver = content_version(content.as_bytes());
            last_written
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(job.id.clone(), ver);
        }
        let Some(old) = job.on_disk else { return };
        if ok && path.as_path() != old.as_path() {
            tracker.mark(&old);
            super::remove_note_file_safely(&old);
        }
        return;
    }

    last_written
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&job.id);
    if let Some(old) = job.on_disk {
        tracker.mark(&old);
        super::remove_note_file_safely(&old);
    }
}

fn write_atomically(path: &Path, content: &str) -> bool {
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("note");
    // Hash the target filename so long note titles (up to 240 bytes) never push the temp name past NAME_MAX (255 bytes).
    let hash = content_version(name.as_bytes());
    let temp = path.with_file_name(format!(".doit-{}.{}.{seq}.doit-tmp", &hash[..8], std::process::id()));
    let Ok(mut file) = File::create(&temp) else { return false };
    if file.write_all(content.as_bytes()).is_err() {
        drop(file);
        let _ = fs::remove_file(&temp);
        return false;
    }
    let _ = file.sync_all();
    drop(file);
    if fs::rename(&temp, path).is_err() {
        let _ = fs::remove_file(&temp);
        return false;
    }
    true
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use crate::models::{content_version, NoteItem};

    use super::{NoteWriter, SelfWriteTracker};

    fn sample_note(id: &str) -> NoteItem {
        let mut n = NoteItem::from_file("v1", "Work - Plan - 2026-12-08 - 0", "md", 10);
        n.id = id.to_string();
        n
    }

    #[test]
    fn a_burst_of_renames_leaves_one_file_with_the_latest_text() {
        let dir = std::env::temp_dir().join(format!("doit-writer-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = |name: &str| dir.join(name);
        let writer = NoteWriter::new();
        let n1 = sample_note("n1");
        let n2 = sample_note("n2");

        writer.write("n1", file("Pl.md"), "v1".into(), None, None, n1.clone());
        writer.flush();
        // Typing a title renames the note on every save; none of the old names may survive.
        writer.write("n1", file("Pla.md"), "v2".into(), Some(file("Pl.md")), None, n1.clone());
        writer.write("n1", file("Plan.md"), "v3".into(), Some(file("Pla.md")), None, n1);
        writer.write("n2", file("Other.md"), "x".into(), None, None, n2);
        writer.delete("n2", file("Other.md"));
        writer.flush();

        let mut names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().into_string().unwrap())
            .collect();
        names.sort();
        let text = std::fs::read_to_string(file("Plan.md")).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(names, ["Plan.md"]);
        assert_eq!(text, "v3");
    }

    #[test]
    fn stale_write_does_not_overwrite_outside_edit_and_reports_conflict() {
        let dir = std::env::temp_dir().join(format!("doit-writer-conflict-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("Plan.md");
        std::fs::write(&path, "initial").unwrap();
        let initial_ver = content_version(b"initial");

        // An external writer changes the file on disk before DoIT's queued save lands.
        std::fs::write(&path, "outside edit").unwrap();

        let conflicts = Arc::new(Mutex::new(Vec::<String>::new()));
        let captured = conflicts.clone();
        let tracker = SelfWriteTracker::default();
        let writer = NoteWriter::new_with_tracker(tracker.clone());
        writer.set_conflict_handler(Arc::new(move |id, _, _| {
            captured.lock().unwrap().push(id);
        }));

        writer.write(
            "n1",
            path.clone(),
            "stale doit write".into(),
            Some(path.clone()),
            Some(initial_ver),
            sample_note("n1"),
        );
        writer.flush();

        assert_eq!(std::fs::read_to_string(&path).unwrap(), "outside edit");
        assert_eq!(&*conflicts.lock().unwrap(), &["n1"]);
        // The refused save wrote nothing, so the next outside edit of the file is not taken for DoIT's.
        assert!(!tracker.was_self_written(&path, Duration::from_secs(3)));

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
