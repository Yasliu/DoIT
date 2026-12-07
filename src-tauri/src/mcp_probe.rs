//! A throwaway `doit mcp` for "MCP: Yasin's Windows checks". It answers both MCP handshakes and
//! offers one read-only tool, `doit_probe`, that reports what this process sees. It lives only on
//! the `probe/mcp-windows` branch and is never merged.
//!
//! It never writes a file: it mirrors how the app finds its settings without creating anything.
//! Logs go to stderr through `writeln!`, never `eprintln!`, because `eprintln!` panics when stderr
//! is a console handle this windowless process can't write to.

use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

const MODERN: &[&str] = &["2026-07-28"];
const LEGACY: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const META_VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Runs `<exe> mcp [--read-only]` until stdin closes, and returns the exit code.
pub fn run(args: &[String]) -> i32 {
    let facts = Facts::gather(args.iter().any(|arg| arg == "--read-only"));
    if let Some(unknown) = args.iter().find(|arg| *arg != "--read-only") {
        log(&format!(
            "{} mcp: unknown argument `{unknown}`. The only flag is --read-only.",
            facts.command
        ));
        return 2;
    }
    log(&facts.start_line());
    if facts.packaged_without_identity() {
        log(&format!(
            "Start it through the `{0}` alias (%LOCALAPPDATA%\\Microsoft\\WindowsApps\\{0}.exe): \
             started by its path, it can't see the app's settings.",
            facts.command
        ));
        return 1;
    }
    serve(&facts);
    log("stdin closed, exiting");
    0
}

struct Facts {
    command: String,
    exe: Option<PathBuf>,
    store_package: bool,
    read_only: bool,
    settings_file: PathBuf,
    settings_state: &'static str,
    notes_folder: String,
}

impl Facts {
    fn gather(read_only: bool) -> Self {
        let exe = std::env::current_exe().ok();
        let command = exe
            .as_deref()
            .and_then(Path::file_stem)
            .map(|stem| stem.to_string_lossy().into_owned())
            .unwrap_or_else(|| "doit".to_string());
        // Same lookup as `StorageManager::resolve_settings_path`, minus its `create_dir_all`.
        let settings_file = match doit_lib::platform::config_dir() {
            Some(dir) => dir.join("settings.json"),
            None => std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")).join("doit_settings.json"),
        };
        let (settings_state, notes_folder) = match std::fs::read_to_string(&settings_file) {
            Err(_) => ("missing", doit_lib::models::default_note_storage_path()),
            Ok(text) => match serde_json::from_str::<doit_lib::models::AppSettings>(&text) {
                Ok(settings) => ("read", settings.storage_path),
                Err(_) => ("unreadable, so the default is used", doit_lib::models::default_note_storage_path()),
            },
        };
        Self {
            command,
            exe,
            store_package: doit_lib::platform::is_store_package(),
            read_only,
            settings_file,
            settings_state,
            notes_folder,
        }
    }

    /// A Store install's exe lives under `C:\Program Files\WindowsApps`; started from there by
    /// path rather than through its alias, it runs without the package's identity and so reads a
    /// different `%APPDATA%`.
    fn packaged_without_identity(&self) -> bool {
        let under_windows_apps = self.exe.as_deref().is_some_and(|exe| {
            exe.components().any(|part| part.as_os_str().eq_ignore_ascii_case("WindowsApps"))
        });
        under_windows_apps && !self.store_package
    }

    fn start_line(&self) -> String {
        format!(
            "{} mcp {VERSION} (MCP probe): notes {:?}, store_package={}, exe {:?}, read_only={}",
            self.command,
            self.notes_folder,
            self.store_package,
            self.exe.as_deref().map(Path::display).map(|d| d.to_string()).unwrap_or_default(),
            self.read_only
        )
    }

    fn report(&self, handshake: &str) -> String {
        let env = |name: &str| std::env::var(name).unwrap_or_else(|_| "(not set)".to_string());
        let report = json!({
            "command": self.command,
            "version": VERSION,
            "exe": self.exe.as_deref().map(|exe| exe.display().to_string()),
            "store_package": self.store_package,
            "packaged_without_identity": self.packaged_without_identity(),
            "read_only": self.read_only,
            "settings_file": self.settings_file.display().to_string(),
            "settings_file_state": self.settings_state,
            "notes_folder": self.notes_folder,
            "notes_folder_exists": Path::new(&self.notes_folder).is_dir(),
            "markdown_files_found": count_markdown(Path::new(&self.notes_folder), 3),
            "handshake": handshake,
            "pid": std::process::id(),
            "cwd": std::env::current_dir().ok().map(|dir| dir.display().to_string()),
            "APPDATA": env("APPDATA"),
            "LOCALAPPDATA": env("LOCALAPPDATA"),
            "USERPROFILE": env("USERPROFILE"),
        });
        serde_json::to_string_pretty(&report).unwrap_or_default()
    }
}

fn count_markdown(dir: &Path, depth: u32) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    entries
        .flatten()
        .map(|entry| {
            let path = entry.path();
            if path.is_dir() {
                if depth > 1 { count_markdown(&path, depth - 1) } else { 0 }
            } else {
                usize::from(path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("md")))
            }
        })
        .sum()
}

fn serve(facts: &Facts) {
    let mut handshake = "none yet".to_string();
    let mut out = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(message) => handle(&message, facts, &mut handshake),
            Err(_) => Some(error(Value::Null, -32700, "Parse error", None)),
        };
        if let Some(reply) = reply {
            // Compact serde_json output never contains a raw newline, so one line is one message.
            if writeln!(out, "{reply}").and_then(|()| out.flush()).is_err() {
                break;
            }
        }
    }
}

fn handle(message: &Value, facts: &Facts, handshake: &mut String) -> Option<Value> {
    let method = message.get("method").and_then(Value::as_str);
    let id = message.get("id").cloned();
    let (Some(method), Some(id)) = (method, id) else {
        if let Some(method) = method {
            log(&format!("<- {method}"));
        }
        return None; // Notifications and stray responses get no reply.
    };
    let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
    let modern = params.pointer("/_meta").and_then(|meta| meta.get(META_VERSION)).and_then(Value::as_str);
    log(&format!("<- {method}{}", modern.map(|v| format!(" ({v})")).unwrap_or_default()));
    if let Some(version) = modern {
        if !MODERN.contains(&version) {
            let data = json!({ "supported": supported(), "requested": version });
            return Some(error(id, -32022, "Unsupported protocol version", Some(data)));
        }
        *handshake = format!("modern {version}");
    }
    let result = match method {
        "initialize" => {
            let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or("");
            let version = if LEGACY.contains(&asked) { asked } else { LEGACY[0] };
            let client = params.pointer("/clientInfo/name").and_then(Value::as_str).unwrap_or("?");
            let client_version = params.pointer("/clientInfo/version").and_then(Value::as_str).unwrap_or("?");
            *handshake = format!("initialize {version} from {client} {client_version}");
            log(&format!("   {handshake}"));
            json!({
                "protocolVersion": version,
                "capabilities": { "tools": {} },
                "serverInfo": { "name": facts.command, "version": VERSION }
            })
        }
        "ping" => json!({}),
        "server/discover" => json!({
            "resultType": "complete",
            "supportedVersions": supported(),
            "capabilities": { "tools": {} },
            "_meta": { "io.modelcontextprotocol/serverInfo": { "name": facts.command, "version": VERSION } },
            "ttlMs": 0,
            "cacheScope": "private"
        }),
        "tools/list" => json!({
            "resultType": "complete",
            "tools": [{
                "name": "doit_probe",
                "title": "DoIT probe",
                "description": "Reports what DoIT's test MCP server sees: its exe, whether it runs \
                    with Microsoft Store package identity, the settings file it read and the notes \
                    folder. A throwaway for testing DoIT on Windows; it reads no note.",
                "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
                "annotations": {
                    "readOnlyHint": true,
                    "destructiveHint": false,
                    "idempotentHint": true,
                    "openWorldHint": false
                }
            }],
            "ttlMs": 0,
            "cacheScope": "private"
        }),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            if name != "doit_probe" {
                return Some(error(id, -32602, &format!("Unknown tool: {name}"), None));
            }
            json!({
                "resultType": "complete",
                "content": [{ "type": "text", "text": facts.report(handshake) }],
                "isError": false
            })
        }
        _ => return Some(error(id, -32601, "Method not found", None)),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

fn supported() -> Vec<&'static str> {
    MODERN.iter().chain(LEGACY).copied().collect()
}

fn error(id: Value, code: i64, message: &str, data: Option<Value>) -> Value {
    let mut error = json!({ "code": code, "message": message });
    if let Some(data) = data {
        error["data"] = data;
    }
    json!({ "jsonrpc": "2.0", "id": id, "error": error })
}

fn log(line: &str) {
    let _ = writeln!(std::io::stderr(), "{line}");
}
