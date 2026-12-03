use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::models::{ActivityDayRecord, ActivityLog};

const MAX_LOG_DAYS: usize = 400;
const EDIT_COALESCE_WINDOW: Duration = Duration::from_secs(300);

pub struct ActivityStore {
    inner: Mutex<ActivityState>,
}

struct ActivityState {
    path: PathBuf,
    log: ActivityLog,
    last_edit_touch: HashMap<(String, String), Instant>,
}

impl ActivityStore {
    pub fn load_or_default(path: PathBuf) -> Self {
        let log = fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<ActivityLog>(&s).ok())
            .unwrap_or_default();
        Self {
            inner: Mutex::new(ActivityState {
                path,
                log,
                last_edit_touch: HashMap::new(),
            }),
        }
    }

    pub fn default_path() -> PathBuf {
        if let Some(dir) = crate::platform::config_dir() {
            let _ = fs::create_dir_all(&dir);
            return dir.join("activity.json");
        }
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join("doit_activity.json")
    }

    pub fn get_log(&self) -> ActivityLog {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .log
            .clone()
    }

    pub fn seed_if_needed(&self, seed_days: HashMap<String, u32>) -> ActivityLog {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.log.seeded {
            return guard.log.clone();
        }
        for (day, count) in seed_days {
            if !is_valid_day_key(&day) || count == 0 {
                continue;
            }
            let entry = guard.log.days.entry(day).or_default();
            entry.edits = entry.edits.max(count);
        }
        guard.log.seeded = true;
        prune_old_days(&mut guard.log.days);
        persist_log(&guard.path, &guard.log);
        guard.log.clone()
    }

    pub fn record(
        &self,
        day: &str,
        kind: &str,
        note_id: Option<&str>,
        delta: i32,
    ) -> ActivityLog {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.record_at(day, kind, note_id, delta, Instant::now())
    }
}

impl ActivityState {
    fn record_at(
        &mut self,
        day: &str,
        kind: &str,
        note_id: Option<&str>,
        delta: i32,
        now: Instant,
    ) -> ActivityLog {
        if !is_valid_day_key(day) {
            return self.log.clone();
        }

        let mut changed = false;
        match kind {
            "edit" => {
                let should_count = match note_id.filter(|id| !id.trim().is_empty()) {
                    Some(id) => {
                        let key = (day.to_string(), id.to_string());
                        match self.last_edit_touch.get(&key) {
                            Some(prev) if now.duration_since(*prev) < EDIT_COALESCE_WINDOW => false,
                            _ => {
                                self.last_edit_touch.insert(key, now);
                                true
                            }
                        }
                    }
                    None => true,
                };
                if should_count {
                    let entry = self.log.days.entry(day.to_string()).or_default();
                    entry.edits = entry.edits.saturating_add(1);
                    changed = true;
                }
            }
            "create" => {
                let entry = self.log.days.entry(day.to_string()).or_default();
                entry.created = entry.created.saturating_add(1);
                if let Some(id) = note_id.filter(|id| !id.trim().is_empty()) {
                    self.last_edit_touch
                        .insert((day.to_string(), id.to_string()), now);
                }
                changed = true;
            }
            "task_completed" => {
                let entry = self.log.days.entry(day.to_string()).or_default();
                let next = (entry.tasks_completed as i64 + delta as i64).max(0) as u32;
                if next != entry.tasks_completed {
                    entry.tasks_completed = next;
                    changed = true;
                }
            }
            _ => {}
        }

        if changed {
            self.log.seeded = true;
            prune_old_days(&mut self.log.days);
            persist_log(&self.path, &self.log);
        }

        self.log.clone()
    }
}

pub fn is_valid_day_key(day: &str) -> bool {
    let bytes = day.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    bytes
        .iter()
        .enumerate()
        .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
}

fn prune_old_days(days: &mut BTreeMap<String, ActivityDayRecord>) {
    while days.len() > MAX_LOG_DAYS {
        if let Some(oldest) = days.keys().next().cloned() {
            days.remove(&oldest);
        } else {
            break;
        }
    }
}

fn persist_log(path: &PathBuf, log: &ActivityLog) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let Ok(json) = serde_json::to_string_pretty(log) else {
        return;
    };
    let tmp = path.with_extension("tmp");
    if let Ok(mut file) = File::create(&tmp) {
        if file.write_all(json.as_bytes()).is_ok() {
            let _ = file.sync_all();
            drop(file);
            let _ = fs::rename(&tmp, path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_activity_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("doit-activity-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.join("activity.json")
    }

    #[test]
    fn coalesces_edits_within_five_minutes_and_persists() {
        let path = temp_activity_path("coalesce");
        let store = ActivityStore::load_or_default(path.clone());
        let base = Instant::now();

        {
            let mut guard = store.inner.lock().unwrap();
            guard.record_at("2026-12-03", "edit", Some("n1"), 1, base);
            guard.record_at(
                "2026-12-03",
                "edit",
                Some("n1"),
                1,
                base + Duration::from_secs(60),
            );
            guard.record_at(
                "2026-12-03",
                "edit",
                Some("n2"),
                1,
                base + Duration::from_secs(60),
            );
            guard.record_at(
                "2026-12-03",
                "edit",
                Some("n1"),
                1,
                base + Duration::from_secs(301),
            );
            guard.record_at("2026-12-03", "task_completed", Some("n1"), 2, base);
            guard.record_at("2026-12-03", "task_completed", Some("n1"), -5, base);
        }

        let reloaded = ActivityStore::load_or_default(path.clone());
        let log = reloaded.get_log();
        let day = log.days.get("2026-12-03").unwrap();
        assert_eq!(day.edits, 3);
        assert_eq!(day.tasks_completed, 0);

        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn seeding_runs_once_and_never_overwrites_real_history() {
        let path = temp_activity_path("seed");
        let store = ActivityStore::load_or_default(path.clone());

        let mut initial = HashMap::new();
        initial.insert("2026-11-30".to_string(), 2);
        initial.insert("invalid".to_string(), 9);
        let first = store.seed_if_needed(initial);
        assert!(first.seeded);
        assert_eq!(first.days.get("2026-11-30").unwrap().edits, 2);
        assert!(!first.days.contains_key("invalid"));

        let mut second = HashMap::new();
        second.insert("2026-12-01".to_string(), 5);
        let ignored = store.seed_if_needed(second);
        assert!(!ignored.days.contains_key("2026-12-01"));

        let _ = fs::remove_dir_all(path.parent().unwrap());
    }
}
