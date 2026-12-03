use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State};

use crate::models::{FolderImport, NoteItem, ScanSummary};
use crate::storage::StorageManager;

/// Runs a native picker off the async workers (it blocks until the user answers). `None` means the
/// user cancelled.
async fn pick(dialog: impl FnOnce(rfd::FileDialog) -> Option<std::path::PathBuf> + Send + 'static) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || dialog(rfd::FileDialog::new()).map(|p| p.to_string_lossy().to_string()))
        .await
        .map_err(|e| e.to_string())
}

fn cancelled(what: &str) -> String {
    format!("User cancelled {what} selection")
}

#[tauri::command]
pub async fn select_storage_directory() -> Result<Option<String>, String> {
    pick(|d| d.set_title("Select DoIT Notes Markdown Directory").pick_folder()).await
}

fn parse_byte_array(arr: &[serde_json::Value]) -> Option<Vec<u8>> {
    arr.iter()
        .map(|v| v.as_u64().and_then(|n| u8::try_from(n).ok()))
        .collect()
}

/// Stores a pasted image (raw bytes or JSON byte array, MIME type in `x-mime` or payload) next to the notes.
#[tauri::command]
pub async fn save_attachment(
    request: tauri::ipc::Request<'_>,
    storage: State<'_, StorageManager>,
    app: AppHandle,
) -> Result<String, String> {
    let header_mime = request
        .headers()
        .get("x-mime")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);

    let (bytes, mime): (std::borrow::Cow<'_, [u8]>, String) = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => (
            std::borrow::Cow::Borrowed(bytes.as_slice()),
            header_mime.unwrap_or_default(),
        ),
        tauri::ipc::InvokeBody::Json(serde_json::Value::Array(arr)) => {
            let bytes = parse_byte_array(arr).ok_or_else(|| "Expected image bytes".to_string())?;
            (std::borrow::Cow::Owned(bytes), header_mime.unwrap_or_default())
        }
        tauri::ipc::InvokeBody::Json(serde_json::Value::Object(map)) => {
            let arr = map
                .get("bytes")
                .and_then(|v| v.as_array())
                .ok_or_else(|| "Expected image bytes".to_string())?;
            let bytes = parse_byte_array(arr).ok_or_else(|| "Expected image bytes".to_string())?;
            let mime = map
                .get("mime")
                .and_then(|v| v.as_str())
                .map(str::to_owned)
                .or(header_mime)
                .unwrap_or_default();
            (std::borrow::Cow::Owned(bytes), mime)
        }
        tauri::ipc::InvokeBody::Json(_) => return Err("Expected image bytes".to_string()),
    };

    crate::commands::settings::allow_note_images(&app, &storage);
    storage.save_attachment(&bytes, &mime)
}

#[tauri::command]
pub fn export_data(storage: State<'_, StorageManager>) -> Result<String, String> {
    storage.export_raw_json()
}

#[tauri::command]
pub fn import_data(json: String, storage: State<'_, StorageManager>) -> Result<bool, String> {
    storage.import_raw_json(&json)
}

#[tauri::command]
pub async fn import_single_markdown_file(
    file_path: Option<String>,
    storage: State<'_, StorageManager>,
    app: AppHandle,
) -> Result<NoteItem, String> {
    let target_path = match file_path {
        Some(p) if !p.trim().is_empty() => p,
        _ => pick(|d| d.add_filter("Markdown (*.md)", &["md"]).set_title("Open DoIT Note").pick_file())
            .await?
            .ok_or_else(|| cancelled("file"))?,
    };

    let note = storage.import_single_file(&target_path)?;
    let _ = app.emit("note-saved", &note);
    Ok(note)
}

#[tauri::command]
pub fn scan_markdown_folder(
    folder_path: Option<String>,
    storage: State<'_, StorageManager>,
    app: AppHandle,
) -> Result<ScanSummary, String> {
    crate::commands::settings::allow_note_images(&app, &storage);
    storage.scan_folder(folder_path.as_deref())
}

#[tauri::command]
pub async fn pick_and_scan_folder(
    storage: State<'_, StorageManager>,
    app: AppHandle,
) -> Result<ScanSummary, String> {
    let folder_path = pick(|d| d.set_title("Select Folder to Scan DoIT Notes").pick_folder())
        .await?
        .ok_or_else(|| cancelled("folder"))?;

    crate::commands::settings::allow_note_images(&app, &storage);
    storage.scan_folder(Some(&folder_path))
}

/// Picks a folder and imports its notes as one shelf, named `shelf` or, if that is empty, after the
/// folder.
#[tauri::command]
pub async fn import_folder_as_shelf(
    shelf: Option<String>,
    storage: State<'_, StorageManager>,
    app: AppHandle,
) -> Result<FolderImport, String> {
    let folder = pick(|d| d.set_title("Choose a folder to import as a shelf").pick_folder())
        .await?
        .ok_or_else(|| cancelled("folder"))?;
    crate::commands::settings::allow_note_images(&app, &storage);
    storage.import_folder_as_shelf(&folder, shelf.as_deref())
}

/// Path passed on the command line when the OS launched DoIT for a .md / .txt file
pub struct LaunchFile(pub Mutex<Option<String>>);

pub fn file_from_args(args: &[String]) -> Option<String> {
    args.iter().skip(1).find_map(|a| {
        let p = std::path::Path::new(a);
        let ext = p.extension()?.to_str()?.to_ascii_lowercase();
        if matches!(ext.as_str(), "md" | "markdown" | "txt") && p.is_file() {
            Some(a.clone())
        } else {
            None
        }
    })
}

#[tauri::command]
pub fn take_launch_file(state: State<'_, LaunchFile>) -> Option<String> {
    state.0.lock().ok().and_then(|mut g| g.take())
}

#[tauri::command]
pub fn open_external_file(path: String, storage: State<'_, StorageManager>) -> Result<NoteItem, String> {
    storage.open_external(&path)
}

#[tauri::command]
pub fn save_external_file(note: NoteItem, storage: State<'_, StorageManager>) -> Result<NoteItem, String> {
    storage.save_external(note)
}

fn sanitize_pdf_filename(name: &str) -> String {
    let trimmed = name.trim();
    let cleaned: String = trimmed
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '-',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    let base = cleaned.trim().trim_matches('.').trim();
    let stem = if base.is_empty() { "Untitled" } else { base };
    if stem.to_ascii_lowercase().ends_with(".pdf") {
        stem.to_string()
    } else {
        format!("{stem}.pdf")
    }
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

fn image_mime_for_path(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("bmp") => "image/bmp",
        Some("avif") => "image/avif",
        Some("svg") => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn normalize_path_separators(s: &str) -> String {
    if std::path::MAIN_SEPARATOR == '/' {
        s.replace('\\', "/")
    } else {
        s.to_string()
    }
}

fn strip_asset_or_file_prefix(raw: &str) -> (String, bool) {
    let lower = raw.to_ascii_lowercase();
    for prefix in [
        "asset://localhost/",
        "http://asset.localhost/",
        "https://asset.localhost/",
    ] {
        if lower.starts_with(prefix) {
            return (percent_decode(&raw[prefix.len()..]), true);
        }
    }
    if lower.starts_with("file:///") {
        let rest = percent_decode(&raw["file:///".len()..]);
        let path = if rest.as_bytes().get(1) == Some(&b':') {
            rest
        } else {
            format!("/{rest}")
        };
        return (path, false);
    }
    (percent_decode(raw), false)
}

fn resolve_local_image_path(
    raw: &str,
    notes_dir: Option<&std::path::Path>,
    source_dir: Option<&std::path::Path>,
) -> Option<std::path::PathBuf> {
    let mut trimmed = raw.trim().trim_matches(|c| c == '<' || c == '>').trim();
    if let Some(idx) = trimmed.rfind(" \"") {
        if trimmed.ends_with('"') {
            trimmed = trimmed[..idx].trim();
        }
    } else if let Some(idx) = trimmed.rfind(" '") {
        if trimmed.ends_with('\'') {
            trimmed = trimmed[..idx].trim();
        }
    }
    let trimmed = trimmed.trim_matches(|c| c == '<' || c == '>').trim();
    if trimmed.is_empty() {
        return None;
    }

    let (decoded, from_asset_url) = strip_asset_or_file_prefix(trimmed);
    let normalized = normalize_path_separators(decoded.trim());
    let candidate = std::path::PathBuf::from(&normalized);
    if candidate.is_absolute() && candidate.is_file() {
        return Some(candidate);
    }
    if from_asset_url && !normalized.starts_with('/') && normalized.as_bytes().get(1) != Some(&b':') {
        let rooted = std::path::PathBuf::from(format!("/{normalized}"));
        if rooted.is_file() {
            return Some(rooted);
        }
    }

    let rel = normalized.trim_start_matches("./");
    if let Some(dir) = source_dir {
        let p = dir.join(rel);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Some(dir) = notes_dir {
        let p = dir.join(rel);
        if p.is_file() {
            return Some(p);
        }
        if let Some(file_name) = std::path::Path::new(rel).file_name() {
            let fallback = dir.join("assets").join(file_name);
            if fallback.is_file() {
                return Some(fallback);
            }
        }
    }
    None
}

/// Replaces `data-pdf-local="..."` markers emitted by the PDF HTML builder with inline base64
/// `src="data:..."` attributes so local images render reliably inside off-screen print webviews.
fn inline_local_images(
    html: &str,
    notes_dir: Option<&std::path::Path>,
    source_dir: Option<&std::path::Path>,
) -> String {
    const MARKER: &str = "data-pdf-local=\"";
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(pos) = rest.find(MARKER) {
        out.push_str(&rest[..pos]);
        let after_marker = &rest[pos + MARKER.len()..];
        let Some(end_quote) = after_marker.find('"') else {
            out.push_str(&rest[pos..]);
            return out;
        };
        let raw_attr = &after_marker[..end_quote];
        let unescaped = raw_attr
            .replace("&quot;", "\"")
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">");
        if let Some(path) = resolve_local_image_path(&unescaped, notes_dir, source_dir) {
            if let Ok(bytes) = std::fs::read(&path) {
                let mime = image_mime_for_path(&path);
                let b64 = encode_base64(&bytes);
                out.push_str("src=\"data:");
                out.push_str(mime);
                out.push_str(";base64,");
                out.push_str(&b64);
                out.push('"');
                rest = &after_marker[end_quote + 1..];
                continue;
            }
        }
        // Fallback: keep original path if file could not be read.
        out.push_str("src=\"");
        out.push_str(raw_attr);
        out.push('"');
        rest = &after_marker[end_quote + 1..];
    }
    out.push_str(rest);
    out
}

/// Prompts the user for a destination `.pdf` file and renders the standalone A4 HTML document to
/// PDF natively, leaving the original Markdown note file untouched. Returns `Ok(None)` if cancelled.
#[tauri::command]
pub async fn export_note_pdf(
    html: String,
    default_file_name: String,
    source_path: Option<String>,
    storage: State<'_, StorageManager>,
    app: AppHandle,
) -> Result<Option<String>, String> {
    let file_name = sanitize_pdf_filename(&default_file_name);
    let chosen = pick(move |d| {
        d.add_filter("PDF Document (*.pdf)", &["pdf"])
            .set_title("Export Note as PDF")
            .set_file_name(&file_name)
            .save_file()
    })
    .await?;

    let Some(mut target_str) = chosen else {
        return Ok(None);
    };
    if !target_str.to_ascii_lowercase().ends_with(".pdf") {
        target_str.push_str(".pdf");
    }

    let notes_dir = storage.notes_dir().ok();
    let source_dir = source_path
        .as_deref()
        .and_then(|p| std::path::Path::new(p).parent().map(std::path::Path::to_path_buf));

    let out_path = std::path::PathBuf::from(&target_str);
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let resolved_html = inline_local_images(&html, notes_dir.as_deref(), source_dir.as_deref());
        crate::platform::print_html_to_pdf(&app_handle, resolved_html, &out_path)
    })
    .await
    .map_err(|e| format!("PDF export task failed: {e}"))??;

    Ok(Some(target_str))
}

#[cfg(test)]
mod pdf_tests {
    use super::{encode_base64, inline_local_images, sanitize_pdf_filename};

    #[test]
    fn sanitizes_pdf_filenames() {
        assert_eq!(sanitize_pdf_filename("My Note"), "My Note.pdf");
        assert_eq!(sanitize_pdf_filename("Q1/Q2: Plan*"), "Q1-Q2- Plan-.pdf");
        assert_eq!(sanitize_pdf_filename("report.pdf"), "report.pdf");
        assert_eq!(sanitize_pdf_filename("   "), "Untitled.pdf");
    }

    #[test]
    fn encodes_base64_rfc4648() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn inlines_local_images_from_notes_dir() {
        let dir = std::env::temp_dir().join(format!("doit-pdf-img-{}", std::process::id()));
        let assets = dir.join("assets");
        std::fs::create_dir_all(&assets).unwrap();
        std::fs::write(assets.join("dot.png"), b"PNGDATA").unwrap();
        std::fs::write(assets.join("my photo.png"), b"PHOTODATA").unwrap();

        let html = r#"<div><img class="md-img" data-pdf-local="assets/dot.png" alt="dot"></div>"#;
        let out = inline_local_images(html, Some(&dir), None);
        assert!(out.contains("src=\"data:image/png;base64,UE5HREFUQQ==\""), "{out}");

        // Backslash separator + percent-encoded space
        let win_html = r#"<div><img class="md-img" data-pdf-local="assets\my%20photo.png" alt="photo"></div>"#;
        let win_out = inline_local_images(win_html, Some(&dir), None);
        assert!(win_out.contains("src=\"data:image/png;base64,UEhPVE9EQVRB\""), "{win_out}");

        // Tauri asset protocol URLs (asset://localhost/ and http://asset.localhost/)
        let encoded_abs = assets.join("dot.png").to_string_lossy().replace('/', "%2F");
        let asset_html = format!(
            r#"<div><img data-pdf-local="asset://localhost/{encoded_abs}"><img data-pdf-local="http://asset.localhost/{encoded_abs}"></div>"#
        );
        let asset_out = inline_local_images(&asset_html, Some(&dir), None);
        assert_eq!(asset_out.matches("src=\"data:image/png;base64,UE5HREFUQQ==\"").count(), 2, "{asset_out}");

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
