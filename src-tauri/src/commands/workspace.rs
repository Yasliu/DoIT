use std::collections::HashMap;
use tauri::{AppHandle, Emitter, State};

use crate::models::{ActivityLog, NoteItem, TrashItem, UserTemplate};
use crate::storage::activity::ActivityStore;
use crate::storage::StorageManager;

#[tauri::command]
pub fn get_activity_log(activity: State<'_, ActivityStore>) -> ActivityLog {
    activity.get_log()
}

#[tauri::command]
pub fn seed_activity_log(
    seed_days: HashMap<String, u32>,
    activity: State<'_, ActivityStore>,
) -> ActivityLog {
    activity.seed_if_needed(seed_days)
}

#[tauri::command]
pub fn record_activity_event(
    day: String,
    kind: String,
    note_id: Option<String>,
    delta: Option<i32>,
    activity: State<'_, ActivityStore>,
) -> ActivityLog {
    activity.record(&day, &kind, note_id.as_deref(), delta.unwrap_or(1))
}

#[tauri::command]
pub fn list_trash(storage: State<'_, StorageManager>) -> Result<Vec<TrashItem>, String> {
    storage.list_trash()
}

#[tauri::command]
pub fn restore_trash_item(
    trash_id: String,
    storage: State<'_, StorageManager>,
    app: AppHandle,
) -> Result<NoteItem, String> {
    let note = storage.restore_from_trash(&trash_id)?;
    let _ = app.emit("note-saved", &note);
    let _ = app.emit("shelves-changed", ());
    Ok(note)
}

#[tauri::command]
pub fn permanently_delete_trash_item(
    trash_id: String,
    storage: State<'_, StorageManager>,
) -> Result<(), String> {
    storage.permanently_delete_trash_item(&trash_id)
}

#[tauri::command]
pub fn empty_trash(storage: State<'_, StorageManager>) -> Result<usize, String> {
    storage.empty_trash()
}

#[tauri::command]
pub fn list_templates(storage: State<'_, StorageManager>) -> Result<Vec<UserTemplate>, String> {
    storage.list_templates()
}

#[tauri::command]
pub fn save_template(
    name: String,
    content: String,
    storage: State<'_, StorageManager>,
) -> Result<UserTemplate, String> {
    storage.save_template(&name, &content)
}

#[tauri::command]
pub fn delete_template(id: String, storage: State<'_, StorageManager>) -> Result<(), String> {
    storage.delete_template(&id)
}
