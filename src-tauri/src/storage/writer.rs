//! Writes note files on one background thread, in the order the edits happened.
//!
//! Each note has at most one pending job. A newer save of a note that is still waiting replaces
//! the waiting one, so a burst of edits (typing a title renames the file on every save) costs one
//! write, and an older version can never land on disk after a newer one.

use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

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

    /// Writes the note `id` to `path`, then removes `previous` (its old file name) if that differs.
    pub fn write(&self, id: &str, path: PathBuf, content: String, previous: Option<PathBuf>) {
        self.shared.tracker.mark(&path);
        if let Some(ref prev) = previous {
            self.shared.tracker.mark(prev);
        }
        self.shared.enqueue(id, previous, Some((path, content)));
    }

    /// Removes the note `id`, whose file is `path`.
    pub fn delete(&self, id: &str, path: PathBuf) {
        self.shared.tracker.mark(&path);
        self.shared.enqueue(id, Some(path), None);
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
}

#[derive(Default)]
struct Queue {
    order: VecDeque<String>,
    pending: HashMap<String, Job>,
    busy: bool,
}

struct Job {
    /// The note's file as it is on disk now; removed once the new state is written.
    on_disk: Option<PathBuf>,
    /// Where the note goes and what it says; `None` deletes it.
    target: Option<(PathBuf, String)>,
}

impl Shared {
    fn with_tracker(tracker: SelfWriteTracker) -> Self {
        Self {
            queue: Mutex::default(),
            wake: Condvar::default(),
            tracker,
        }
    }

    fn lock(&self) -> MutexGuard<'_, Queue> {
        self.queue.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn enqueue(&self, id: &str, on_disk: Option<PathBuf>, target: Option<(PathBuf, String)>) {
        let mut queue = self.lock();
        match queue.pending.get_mut(id) {
            // The waiting job never reached the disk, so its `on_disk` is still the real file.
            Some(waiting) => waiting.target = target,
            None => {
                queue.pending.insert(id.to_string(), Job { on_disk, target });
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
                apply(job, &self.tracker);
            }
            self.lock().busy = false;
            self.wake.notify_all();
        }
    }
}

fn apply(mut job: Job, tracker: &SelfWriteTracker) {
    // A change of capitals only ("plan" to "Plan"): where the file system ignores case both names
    // are one file, and removing the old name afterwards would remove the note. Rename it instead.
    if let (Some(old), Some((new, _))) = (&job.on_disk, &job.target) {
        let lower = |path: &Path| path.to_string_lossy().to_lowercase();
        if old != new && lower(old) == lower(new) {
            tracker.mark(old);
            tracker.mark(new);
            let _ = fs::rename(old, new);
            job.on_disk = None;
        }
    }
    let written = match &job.target {
        Some((path, content)) => {
            tracker.mark(path);
            let ok = write_atomically(path, content);
            if ok {
                tracker.mark_written(path);
            }
            ok.then_some(path.as_path())
        }
        None => None,
    };
    let Some(old) = job.on_disk else { return };
    // Keep the old file when the new one could not be written.
    let replaced = job.target.is_none() || written.is_some_and(|new| new != old);
    if replaced {
        tracker.mark(&old);
        super::remove_note_file_safely(&old);
    }
}

fn write_atomically(path: &Path, content: &str) -> bool {
    let temp = path.with_extension("tmp");
    let Ok(mut file) = File::create(&temp) else { return false };
    if file.write_all(content.as_bytes()).is_err() {
        return false;
    }
    let _ = file.sync_all();
    drop(file);
    fs::rename(&temp, path).is_ok()
}

#[cfg(test)]
mod tests {
    use super::NoteWriter;

    #[test]
    fn a_burst_of_renames_leaves_one_file_with_the_latest_text() {
        let dir = std::env::temp_dir().join(format!("doit-writer-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = |name: &str| dir.join(name);
        let writer = NoteWriter::new();

        writer.write("n1", file("Pl.md"), "v1".into(), None);
        writer.flush();
        // Typing a title renames the note on every save; none of the old names may survive.
        writer.write("n1", file("Pla.md"), "v2".into(), Some(file("Pl.md")));
        writer.write("n1", file("Plan.md"), "v3".into(), Some(file("Pla.md")));
        writer.write("n2", file("Other.md"), "x".into(), None);
        writer.delete("n2", file("Other.md"));
        writer.flush();

        let mut names: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
        names.sort();
        let text = std::fs::read_to_string(file("Plan.md")).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(names, ["Plan.md"]);
        assert_eq!(text, "v3");
    }
}
