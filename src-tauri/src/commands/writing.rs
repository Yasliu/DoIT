use tauri::{AppHandle, Emitter, State};

use crate::writing::{CheckWritingRequest, WritingLint, WritingService};

#[tauri::command]
pub async fn check_writing(
    request: CheckWritingRequest,
    service: State<'_, WritingService>,
) -> Result<Vec<WritingLint>, String> {
    let svc = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || svc.check_blocks(request))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn get_vocabulary(service: State<'_, WritingService>) -> Result<Vec<String>, String> {
    service.get_vocabulary()
}

#[tauri::command]
pub fn add_vocabulary_words(
    words: Vec<String>,
    service: State<'_, WritingService>,
    app: AppHandle,
) -> Result<Vec<String>, String> {
    let next = service.add_words(words)?;
    let _ = app.emit("writing-config-changed", ());
    Ok(next)
}

#[tauri::command]
pub fn remove_vocabulary_word(
    word: String,
    service: State<'_, WritingService>,
    app: AppHandle,
) -> Result<Vec<String>, String> {
    let next = service.remove_word(&word)?;
    let _ = app.emit("writing-config-changed", ());
    Ok(next)
}
