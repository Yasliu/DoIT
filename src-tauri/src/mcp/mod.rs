//! Local stdio Model Context Protocol (`doit mcp [--read-only]`) server.
//!
//! Answers both MCP handshakes (`server/discover` for `2026-07-28`, and legacy
//! `initialize`/`ping` for `2025-11-25`..`2024-11-05`). Logs strictly to `stderr` via `writeln!`
//! (never `eprintln!`, which panics on Windows GUI processes without an attached console).

pub mod store;
pub mod tasks;

use std::io::{BufRead, Write};
use std::path::Path;

use serde_json::{json, Value};

use self::store::StoreContext;
use self::tasks::today_local_date;

const MODERN: &[&str] = &["2026-07-28"];
const LEGACY: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const META_VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Runs `<exe> mcp [--read-only]` until stdin closes, and returns the process exit code.
pub fn run(args: &[String]) -> i32 {
    let read_only = args.iter().any(|arg| arg == "--read-only");
    let exe = std::env::current_exe().ok();
    let command = exe
        .as_deref()
        .and_then(Path::file_stem)
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "doit".to_string());

    if let Some(unknown) = args.iter().find(|arg| *arg != "--read-only") {
        log(&format!(
            "{command} mcp: unknown argument `{unknown}`. The only flag is --read-only."
        ));
        return 2;
    }

    if packaged_without_identity(exe.as_deref()) {
        log(&format!(
            "Start it through the `{command}` alias (%LOCALAPPDATA%\\Microsoft\\WindowsApps\\{command}.exe): \
             started by its path, it can't see the app's settings."
        ));
        return 1;
    }

    let ctx = StoreContext::default();
    let notes_folder = store::peek_notes_folder(&ctx);
    log(&format!(
        "{command} mcp {VERSION}: notes {notes_folder:?}, read_only={read_only}"
    ));

    serve(&command, read_only, &ctx);
    0
}

fn packaged_without_identity(exe: Option<&Path>) -> bool {
    let under_windows_apps = exe.is_some_and(|p| {
        p.components()
            .any(|part| part.as_os_str().eq_ignore_ascii_case("WindowsApps"))
    });
    under_windows_apps && !crate::platform::is_store_package()
}

fn serve(command: &str, read_only: bool, ctx: &StoreContext) {
    let mut out = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(msg) => handle_message(&msg, command, read_only, ctx, today_local_date()),
            Err(_) => Some(jsonrpc_error(Value::Null, -32700, "Parse error", None)),
        };
        if let Some(reply) = reply {
            if writeln!(out, "{reply}").and_then(|()| out.flush()).is_err() {
                break;
            }
        }
    }
}

pub fn handle_message(
    message: &Value,
    command: &str,
    read_only: bool,
    ctx: &StoreContext,
    today: chrono::NaiveDate,
) -> Option<Value> {
    let method = message.get("method").and_then(Value::as_str);
    let id = message.get("id").cloned();
    let (Some(method), Some(id)) = (method, id) else {
        return None; // Notifications and stray responses get no reply.
    };

    let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
    if let Some(version) = params
        .pointer("/_meta")
        .and_then(|meta| meta.get(META_VERSION))
        .and_then(Value::as_str)
    {
        if !MODERN.contains(&version) {
            return Some(jsonrpc_error(
                id,
                -32022,
                "Unsupported protocol version",
                Some(json!({ "supported": supported_versions(), "requested": version })),
            ));
        }
    }

    let result = match method {
        "initialize" => {
            let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or("");
            let version = if LEGACY.contains(&asked) { asked } else { LEGACY[0] };
            json!({
                "protocolVersion": version,
                "capabilities": { "tools": {} },
                "serverInfo": { "name": command, "version": VERSION }
            })
        }
        "ping" => json!({}),
        "server/discover" => json!({
            "resultType": "complete",
            "supportedVersions": supported_versions(),
            "capabilities": { "tools": {} },
            "_meta": { "io.modelcontextprotocol/serverInfo": { "name": command, "version": VERSION } },
            "ttlMs": 0,
            "cacheScope": "private"
        }),
        "tools/list" => json!({
            "resultType": "complete",
            "tools": tool_definitions(read_only),
            "ttlMs": 0,
            "cacheScope": "private"
        }),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            return Some(dispatch_tool_call(id, name, &args, read_only, ctx, today));
        }
        _ => return Some(jsonrpc_error(id, -32601, "Method not found", None)),
    };

    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

fn dispatch_tool_call(
    id: Value,
    name: &str,
    args: &Value,
    read_only: bool,
    ctx: &StoreContext,
    today: chrono::NaiveDate,
) -> Value {
    let write_tool = matches!(
        name,
        "create_note" | "add_task" | "complete_task" | "set_lane" | "create_shelf" | "delete_shelf"
    );
    if read_only && write_tool {
        return jsonrpc_error(id, -32602, "Write tools are disabled in --read-only mode.", None);
    }

    let outcome: Result<Value, Result<String, (i64, String)>> = match name {
        "list_shelves" => match store::list_shelves(ctx) {
            Ok(shelves) => Ok(json!({ "shelves": shelves })),
            Err(e) => Err(Ok(e)),
        },
        "list_lanes" => match store::list_lanes(ctx) {
            Ok(lanes) => Ok(json!({ "lanes": lanes })),
            Err(e) => Err(Ok(e)),
        },
        "list_notes" => {
            let shelf = args.get("shelf").and_then(Value::as_str);
            let tag = args.get("tag").and_then(Value::as_str);
            let query = args.get("query").and_then(Value::as_str);
            let lane = args.get("lane").and_then(Value::as_str);
            let include_settled = args.get("include_settled").and_then(Value::as_bool).unwrap_or(false);
            match store::list_notes(ctx, shelf, tag, query, lane, include_settled) {
                Ok(res) => Ok(json!(res)),
                Err(e) => Err(Ok(e)),
            }
        }
        "read_note" => {
            let Some(note_id) = args.get("note_id").and_then(Value::as_str) else {
                return jsonrpc_error(id, -32602, "Missing required argument `note_id`.", None);
            };
            match store::read_note(ctx, note_id) {
                Ok(res) => Ok(json!(res)),
                Err(e) => Err(Ok(e)),
            }
        }
        "list_tasks" => {
            let text = |key: &str| args.get(key).and_then(Value::as_str);
            let filter = store::TaskFilter {
                due: text("due"),
                shelf: text("shelf"),
                note_id: text("note_id"),
                tag: text("tag"),
                lane: text("lane"),
                include_completed: args.get("include_completed").and_then(Value::as_bool).unwrap_or(false),
            };
            match store::list_tasks(ctx, &filter, today) {
                Ok(res) => Ok(json!(res)),
                Err(e) => Err(Ok(e)),
            }
        }
        "create_note" => {
            let Some(title) = args.get("title").and_then(Value::as_str) else {
                return jsonrpc_error(id, -32602, "Missing required argument `title`.", None);
            };
            let shelf = args.get("shelf").and_then(Value::as_str);
            let body = args.get("body").and_then(Value::as_str);
            match store::create_note(ctx, title, shelf, body, today) {
                Ok(res) => Ok(json!(res)),
                Err(e) => Err(Ok(e)),
            }
        }
        "add_task" => {
            let Some(text) = args.get("text").and_then(Value::as_str) else {
                return jsonrpc_error(id, -32602, "Missing required argument `text`.", None);
            };
            let note_id = args.get("note_id").and_then(Value::as_str);
            let due = args.get("due").and_then(Value::as_str);
            let priority = args.get("priority").and_then(Value::as_str);
            match store::add_task(ctx, text, note_id, due, priority, today) {
                Ok(res) => Ok(json!(res)),
                Err(e) => Err(Ok(e)),
            }
        }
        "complete_task" => {
            let (Some(note_id), Some(task), Some(completed)) = (
                args.get("note_id").and_then(Value::as_str),
                args.get("task").and_then(Value::as_str),
                args.get("completed").and_then(Value::as_bool),
            ) else {
                return jsonrpc_error(
                    id,
                    -32602,
                    "Missing required arguments `note_id`, `task`, and `completed`.",
                    None,
                );
            };
            match store::complete_task(ctx, note_id, task, completed) {
                Ok(res) => Ok(json!(res)),
                Err(e) => Err(Ok(e)),
            }
        }
        "set_lane" => {
            let (Some(note_id), Some(lane)) = (
                args.get("note_id").and_then(Value::as_str),
                args.get("lane").and_then(Value::as_str),
            ) else {
                return jsonrpc_error(id, -32602, "Missing required arguments `note_id` and `lane`.", None);
            };
            match store::set_lane(ctx, note_id, lane) {
                Ok(res) => Ok(json!(res)),
                Err(e) => Err(Ok(e)),
            }
        }
        "create_shelf" | "delete_shelf" => {
            let Some(shelf) = args.get("name").and_then(Value::as_str) else {
                return jsonrpc_error(id, -32602, "Missing required argument `name`.", None);
            };
            let done = if name == "create_shelf" {
                store::create_shelf(ctx, shelf).map(|res| json!(res))
            } else {
                store::delete_shelf(ctx, shelf).map(|res| json!(res))
            };
            done.map_err(Ok)
        }
        _ => return jsonrpc_error(id, -32602, &format!("Unknown tool: {name}"), None),
    };

    let (text, is_error) = match outcome {
        Ok(val) => (serde_json::to_string(&val).unwrap_or_else(|_| "{}".to_string()), false),
        Err(Ok(msg)) => (msg, true),
        Err(Err((code, msg))) => return jsonrpc_error(id, code, &msg, None),
    };

    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "resultType": "complete",
            "content": [{ "type": "text", "text": text }],
            "isError": is_error
        }
    })
}

fn tool_definitions(read_only: bool) -> Vec<Value> {
    let mut tools = vec![
        json!({
            "name": "list_shelves",
            "title": "List shelves",
            "description": "Lists DoIT shelves in display order with active (unsettled) note counts.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            },
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            }
        }),
        json!({
            "name": "list_lanes",
            "title": "List lanes",
            "description": "Lists the Board's lanes: id, name, whether the lane is on the Board or off it, and its active (unsettled) note count. On-Board lanes come first, in Board order. set_lane and the lane filters take these ids.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            },
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            }
        }),
        json!({
            "name": "list_notes",
            "title": "List notes",
            "description": "Lists notes matching optional shelf, tag, or query filters (newest first, up to 50).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "shelf": { "type": "string", "description": "Filter by shelf name." },
                    "tag": { "type": "string", "description": "Filter by #tag (with or without leading #)." },
                    "query": { "type": "string", "description": "Case-insensitive substring match against note title or body." },
                    "lane": lane_filter_schema(),
                    "include_settled": { "type": "boolean", "description": "Include settled notes (false by default)." }
                },
                "additionalProperties": false
            },
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            }
        }),
        json!({
            "name": "read_note",
            "title": "Read note",
            "description": "Reads one note's title, shelf, Board lane, tags, Markdown body, and tasks with handles for complete_task.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "note_id": { "type": "string", "description": "Note id from list_notes or create_note." }
                },
                "required": ["note_id"],
                "additionalProperties": false
            },
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            }
        }),
        json!({
            "name": "list_tasks",
            "title": "List tasks",
            "description": "Lists tasks across unsettled notes in Overview order (overdue, today, and !high first) with task handles.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "due": {
                        "type": "string",
                        "enum": ["overdue", "today", "upcoming", "later", "none", "any"],
                        "description": "Filter by due group: overdue, today, upcoming (the next 7 days), later, none, or any."
                    },
                    "shelf": { "type": "string", "description": "Filter by shelf name." },
                    "note_id": { "type": "string", "description": "Filter to one note id." },
                    "tag": { "type": "string", "description": "Filter by #tag on the task line." },
                    "lane": lane_filter_schema(),
                    "include_completed": { "type": "boolean", "description": "Include completed tasks (false by default)." }
                },
                "additionalProperties": false
            },
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            }
        }),
    ];

    if !read_only {
        tools.extend([
            json!({
                "name": "create_note",
                "title": "Create note",
                "description": "Creates a Markdown note on an existing shelf (or Uncategorized when omitted), expanding date words on task lines.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "title": { "type": "string", "description": "Note title." },
                        "shelf": { "type": "string", "description": "Existing shelf name (case-insensitive)." },
                        "body": { "type": "string", "description": "Markdown body; task lines may use @today, @tomorrow, @fri, or @next-week." }
                    },
                    "required": ["title"],
                    "additionalProperties": false
                },
                "annotations": {
                    "readOnlyHint": false,
                    "destructiveHint": false,
                    "idempotentHint": false,
                    "openWorldHint": false
                }
            }),
            json!({
                "name": "add_task",
                "title": "Add task",
                "description": "Adds an open task to a note (or Quick Tasks when note_id is omitted), expanding date words.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "text": { "type": "string", "description": "Task text (without `- [ ]`)." },
                        "note_id": { "type": "string", "description": "Target unsettled note id; defaults to Quick Tasks." },
                        "due": { "type": "string", "description": "Optional YYYY-MM-DD due date." },
                        "priority": { "type": "string", "enum": ["high", "low"], "description": "Optional priority mark." }
                    },
                    "required": ["text"],
                    "additionalProperties": false
                },
                "annotations": {
                    "readOnlyHint": false,
                    "destructiveHint": false,
                    "idempotentHint": false,
                    "openWorldHint": false
                }
            }),
            json!({
                "name": "complete_task",
                "title": "Complete task",
                "description": "Sets a task checkbox to completed (true) or open (false) in place using its task handle.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "note_id": { "type": "string", "description": "Note id owning the task." },
                        "task": { "type": "string", "description": "Opaque task handle from read_note, list_tasks, or add_task." },
                        "completed": { "type": "boolean", "description": "Target state: true for [x], false for [ ]." }
                    },
                    "required": ["note_id", "task", "completed"],
                    "additionalProperties": false
                },
                "annotations": {
                    "readOnlyHint": false,
                    "destructiveHint": true,
                    "idempotentHint": true,
                    "openWorldHint": false
                }
            }),
            json!({
                "name": "set_lane",
                "title": "Set Board lane",
                "description": "Moves a note to a Board lane, by the lane's id from list_lanes (todo, doing, done, later, waiting, reference, or one the user made); the lane can be on the Board or off it. A note stays in Done until the user settles it in DoIT. Text notes have no lane and stay in To do. Moving a note never ticks its tasks and doesn't change when it was last edited.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "note_id": { "type": "string", "description": "Note id." },
                        "lane": { "type": "string", "description": "Target lane's id, from list_lanes." }
                    },
                    "required": ["note_id", "lane"],
                    "additionalProperties": false
                },
                "annotations": {
                    "readOnlyHint": false,
                    "destructiveHint": true,
                    "idempotentHint": true,
                    "openWorldHint": false
                }
            }),
            json!({
                "name": "create_shelf",
                "title": "Create shelf",
                "description": "Makes an empty shelf, for create_note to file notes on. A shelf that already exists (any case) is left as it is and reported with created: false. Names are at most 28 characters.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "name": { "type": "string", "description": "The new shelf's name." }
                    },
                    "required": ["name"],
                    "additionalProperties": false
                },
                "annotations": {
                    "readOnlyHint": false,
                    "destructiveHint": false,
                    "idempotentHint": true,
                    "openWorldHint": false
                }
            }),
            json!({
                "name": "delete_shelf",
                "title": "Delete shelf",
                "description": "Deletes a shelf the way DoIT does: none of its notes is deleted; every one, settled ones included, moves to Uncategorized, keeping its text and when it was last edited. Uncategorized itself can't be deleted. Ask the user before deleting a shelf that has notes.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "name": { "type": "string", "description": "The shelf's name, from list_shelves (any case)." }
                    },
                    "required": ["name"],
                    "additionalProperties": false
                },
                "annotations": {
                    "readOnlyHint": false,
                    "destructiveHint": true,
                    "idempotentHint": false,
                    "openWorldHint": false
                }
            }),
        ]);
    }

    tools
}

fn lane_filter_schema() -> Value {
    json!({
        "type": "string",
        "description": "Filter by Board lane, by its id from list_lanes. Text notes count as todo."
    })
}

fn supported_versions() -> Vec<&'static str> {
    MODERN.iter().chain(LEGACY).copied().collect()
}

fn jsonrpc_error(id: Value, code: i64, message: &str, data: Option<Value>) -> Value {
    let mut error = json!({ "code": code, "message": message });
    if let Some(data) = data {
        error["data"] = data;
    }
    json!({ "jsonrpc": "2.0", "id": id, "error": error })
}

fn log(line: &str) {
    let _ = writeln!(std::io::stderr(), "{line}");
}

#[cfg(test)]
mod tests {
    use chrono::NaiveDate;
    use serde_json::json;

    use super::*;
    use crate::models::AppSettings;

    fn temp_ctx(name: &str) -> (StoreContext, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("doit-mcp-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let notes = dir.join("notes");
        std::fs::create_dir_all(&notes).unwrap();
        let settings = AppSettings {
            storage_path: notes.to_string_lossy().into_owned(),
            ..AppSettings::default()
        };
        let settings_path = dir.join("settings.json");
        std::fs::write(&settings_path, serde_json::to_string_pretty(&settings).unwrap()).unwrap();
        (StoreContext { settings_path }, dir)
    }

    fn call(ctx: &StoreContext, read_only: bool, method: &str, params: Value) -> Value {
        let req = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        handle_message(
            &req,
            "doit",
            read_only,
            ctx,
            NaiveDate::from_ymd_opt(2026, 12, 4).unwrap(),
        )
        .unwrap()
    }

    fn tool(ctx: &StoreContext, read_only: bool, name: &str, args: Value) -> Value {
        let resp = call(ctx, read_only, "tools/call", json!({ "name": name, "arguments": args }));
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        if resp["result"]["isError"].as_bool() == Some(true) {
            return json!({ "isError": true, "text": text });
        }
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn makes_and_deletes_shelves_and_a_deleted_shelf_sends_its_notes_to_uncategorized() {
        let (ctx, dir) = temp_ctx("shelves");
        let notes = dir.join("notes");
        // A setting DoIT owns, which a shelf change must leave as it is.
        let mut saved: Value = serde_json::from_str(&std::fs::read_to_string(&ctx.settings_path).unwrap()).unwrap();
        saved["palette"] = json!("grove");
        std::fs::write(&ctx.settings_path, serde_json::to_string_pretty(&saved).unwrap()).unwrap();

        let made = tool(&ctx, false, "create_shelf", json!({ "name": "Product" }));
        assert_eq!((made["shelf"].as_str(), made["created"].as_bool()), (Some("Product"), Some(true)));
        assert_eq!(tool(&ctx, false, "create_shelf", json!({ "name": "product" }))["created"], false);
        let shelves = tool(&ctx, false, "list_shelves", json!({}));
        assert!(shelves["shelves"].as_array().unwrap().iter().any(|s| s["name"] == "Product"));

        // On it: a note made by create_note, a Markdown note named only by its file, a text note
        // (its shelf is its file name), and a settled one.
        tool(&ctx, false, "create_note", json!({ "title": "Update request", "shelf": "Product" }));
        std::fs::write(notes.join("Product - Loose - 2026-12-04 - 0.md"), "No frontmatter here").unwrap();
        std::fs::write(notes.join("Product - Plain - 2026-12-04 - 0.txt"), "text body").unwrap();
        std::fs::write(notes.join("Old.md"), "---\ntitle: Old\ncategory: Product\nis_settled: true\n---\nbody").unwrap();

        let deleted = tool(&ctx, false, "delete_shelf", json!({ "name": "PRODUCT" }));
        assert_eq!((deleted["shelf"].as_str(), deleted["moved_to_uncategorized"].as_u64()), (Some("Product"), Some(4)));

        // Nothing was deleted: every note is on Uncategorized, with its title.
        let listed = tool(&ctx, false, "list_notes", json!({ "include_settled": true }));
        let mut on: Vec<(String, String)> = listed["notes"].as_array().unwrap().iter()
            .map(|n| (n["title"].as_str().unwrap().to_string(), n["shelf"].as_str().unwrap().to_string()))
            .collect();
        on.sort();
        let uncategorized = |t: &str| (t.to_string(), "Uncategorized".to_string());
        assert_eq!(on, vec![uncategorized("Loose"), uncategorized("Old"), uncategorized("Plain"), uncategorized("Update request")]);
        assert!(notes.join("Uncategorized - Plain - 2026-12-04 - 0.txt").is_file());

        let after: Value = serde_json::from_str(&std::fs::read_to_string(&ctx.settings_path).unwrap()).unwrap();
        assert_eq!(after["palette"], "grove");
        assert!(after["shelves"].as_array().unwrap().iter().all(|s| s["name"] != "Product"));

        assert_eq!(tool(&ctx, false, "delete_shelf", json!({ "name": "Uncategorized" }))["isError"], true);
        let refused = call(&ctx, true, "tools/call", json!({ "name": "create_shelf", "arguments": { "name": "X" } }));
        assert!(refused["error"].is_object());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn supports_dual_era_handshakes_and_read_only_mode() {
        let (ctx, dir) = temp_ctx("handshake");
        let legacy = call(&ctx, false, "initialize", json!({ "protocolVersion": "2025-11-25" }));
        assert_eq!(legacy["result"]["protocolVersion"], "2025-11-25");

        let modern = call(&ctx, false, "server/discover", json!({
            "_meta": { "io.modelcontextprotocol/protocolVersion": "2026-07-28" }
        }));
        assert_eq!(modern["result"]["resultType"], "complete");
        assert!(modern["result"]["supportedVersions"].as_array().unwrap().contains(&json!("2026-07-28")));

        let bad_ver = call(&ctx, false, "server/discover", json!({
            "_meta": { "io.modelcontextprotocol/protocolVersion": "1999-01-01" }
        }));
        assert_eq!(bad_ver["error"]["code"], -32022);

        let all_tools = call(&ctx, false, "tools/list", json!({}))["result"]["tools"].as_array().unwrap().len();
        let ro_tools = call(&ctx, true, "tools/list", json!({}))["result"]["tools"].as_array().unwrap().len();
        assert_eq!(all_tools, 11);
        assert_eq!(ro_tools, 5);

        let denied = call(&ctx, true, "tools/call", json!({ "name": "create_note", "arguments": { "title": "X" } }));
        assert_eq!(denied["error"]["code"], -32602);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mcp_read_write_workflow_and_guards_work_end_to_end() {
        let (ctx, dir) = temp_ctx("e2e");
        let notes_dir = dir.join("notes");
        // Seed Work shelf + settled note + txt note.
        std::fs::write(
            notes_dir.join("Work - Settled - 2026-12-01 - 0.md"),
            "---\nid: \"s1\"\ncategory: \"Work\"\ntitle: \"Settled\"\nlast_edited: 1000\nis_settled: true\n---\n\n- [ ] archived\n",
        ).unwrap();
        std::fs::write(
            notes_dir.join("Work - Plain - 2026-12-01 - 0.txt"),
            "buy milk",
        ).unwrap();

        // create_note refuses unknown shelf, creates on Work, expands task date word only on task line.
        let bad_shelf = tool(&ctx, false, "create_note", json!({ "title": "Plan", "shelf": "Nope" }));
        assert_eq!(bad_shelf["isError"], true);
        assert!(bad_shelf["text"].as_str().unwrap().contains("Work"));

        let created = tool(&ctx, false, "create_note", json!({
            "title": "Release Plan",
            "shelf": "work",
            "body": "Notes stay @today\n- [ ] Ship v1.2.7 @tomorrow !high #release"
        }));
        let note_id = created["note_id"].as_str().unwrap().to_string();
        assert_eq!(created["shelf"], "Work");
        assert!(created["body"].as_str().unwrap().contains("Notes stay @today"));
        assert!(created["body"].as_str().unwrap().contains("@2026-12-05 !high #release"));

        // add_task without note_id targets/creates Quick Tasks, refuses duplicate due date.
        let dup_due = tool(&ctx, false, "add_task", json!({ "text": "Pay bill @tomorrow", "due": "2026-12-05" }));
        assert_eq!(dup_due["isError"], true);
        let added_quick = tool(&ctx, false, "add_task", json!({ "text": "Follow up @today", "priority": "low" }));
        assert!(added_quick["task"].as_str().unwrap().contains(':'));
        assert!(added_quick["text"].as_str().unwrap().contains("@2026-12-04 !low"));

        // list_tasks returns tasks in Overview order; !high and @2026-12-04 today both appear.
        let listed = tool(&ctx, false, "list_tasks", json!({}));
        assert_eq!(listed["tasks"].as_array().unwrap().len(), 2);

        // read_note + complete_task sets [x], preserves other bytes.
        let read = tool(&ctx, false, "read_note", json!({ "note_id": note_id }));
        let task_handle = read["tasks"][0]["task"].as_str().unwrap().to_string();
        let done_res = tool(&ctx, false, "complete_task", json!({
            "note_id": note_id,
            "task": task_handle,
            "completed": true
        }));
        assert_eq!(done_res["completed"], true);

        // Ticking it again writes nothing: the app would otherwise see new bytes for the same note.
        let ticked_at = tool(&ctx, false, "read_note", json!({ "note_id": note_id }))["last_edited"].as_i64().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        let again = tool(&ctx, false, "complete_task", json!({
            "note_id": note_id,
            "task": done_res["task"].as_str().unwrap(),
            "completed": true
        }));
        assert_eq!(again["completed"], true);
        let reread = tool(&ctx, false, "read_note", json!({ "note_id": note_id }));
        assert_eq!(reread["last_edited"].as_i64().unwrap(), ticked_at);

        // set_lane moves note to doing WITHOUT changing last_edited, refuses txt & settled notes.
        let before_edit = tool(&ctx, false, "read_note", json!({ "note_id": note_id }))["last_edited"]
            .as_i64()
            .unwrap();
        let moved = tool(&ctx, false, "set_lane", json!({ "note_id": note_id, "lane": "doing" }));
        assert_eq!(moved["lane"], "doing");
        let after_read = tool(&ctx, false, "read_note", json!({ "note_id": note_id }));
        assert_eq!(after_read["lane"], "doing");
        assert_eq!(after_read["last_edited"].as_i64().unwrap(), before_edit);

        let cleared = tool(&ctx, false, "set_lane", json!({ "note_id": note_id, "lane": "todo" }));
        assert_eq!(cleared["lane"], "todo");

        let settled_refusal = tool(&ctx, false, "set_lane", json!({ "note_id": "s1", "lane": "doing" }));
        assert_eq!(settled_refusal["isError"], true);

        let notes_list = tool(&ctx, false, "list_notes", json!({}));
        let txt_id = notes_list["notes"].as_array().unwrap().iter()
            .find(|n| n["title"] == "Plain")
            .unwrap()["id"].as_str().unwrap().to_string();
        let txt_refusal = tool(&ctx, false, "set_lane", json!({ "note_id": txt_id, "lane": "doing" }));
        assert_eq!(txt_refusal["isError"], true);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 2026-01-02 00:00 UTC, as a file's modified time.
    const OLD_MS: u64 = 1_767_312_000_000;

    fn write_note(dir: &std::path::Path, name: &str, text: &str) -> std::path::PathBuf {
        let path = dir.join("notes").join(name);
        std::fs::write(&path, text).unwrap();
        path
    }

    fn set_modified_ms(path: &std::path::Path, ms: u64) {
        let file = std::fs::File::options().write(true).open(path).unwrap();
        file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_millis(ms)).unwrap();
    }

    fn modified(path: &std::path::Path) -> std::time::SystemTime {
        std::fs::metadata(path).unwrap().modified().unwrap()
    }

    fn note_md(id: &str, extra: &str) -> String {
        format!("---\nid: \"{id}\"\ncategory: \"Work\"\ntitle: \"Plan {id}\"\nlast_edited: 1000\n{extra}---\n\n- [ ] task in {id}\n")
    }

    #[test]
    fn set_lane_returns_the_title_and_the_lane_it_left() {
        let (ctx, dir) = temp_ctx("lane-result");
        write_note(&dir, "Work - Plan p1 - 2026-12-01 - 0.md", &note_md("p1", "lane: \"doing\"\n"));

        let moved = tool(&ctx, false, "set_lane", json!({ "note_id": "p1", "lane": "done" }));
        assert_eq!(moved, json!({ "note_id": "p1", "title": "Plan p1", "lane": "done", "previous_lane": "doing" }));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn set_lane_writes_nothing_when_the_board_already_shows_the_note_in_that_lane() {
        let (ctx, dir) = temp_ctx("lane-noop");
        let cased = write_note(&dir, "Work - Plan a - 2026-12-01 - 0.md", &note_md("a", "lane: \"Doing\"\n"));
        let unknown = write_note(&dir, "Work - Plan b - 2026-12-01 - 0.md", &note_md("b", "lane: \"blocked\"\n"));
        let text = write_note(&dir, "Work - Shopping - 2026-12-01 - 0.txt", "milk\n");
        let text_id = tool(&ctx, false, "list_notes", json!({ "query": "milk" }))["notes"][0]["id"].clone();
        let cases = [(&cased, json!("a"), "doing"), (&unknown, json!("b"), "blocked"), (&text, text_id, "todo")];
        for (path, _, _) in &cases {
            set_modified_ms(path, OLD_MS);
        }

        for (path, id, lane) in &cases {
            let before = std::fs::read(path).unwrap();
            let result = tool(&ctx, false, "set_lane", json!({ "note_id": id, "lane": lane }));
            assert_eq!(result["previous_lane"], *lane, "{id}");
            assert_eq!(std::fs::read(path).unwrap(), before, "{id}");
            assert_eq!(modified(path), std::time::UNIX_EPOCH + std::time::Duration::from_millis(OLD_MS), "{id}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn set_lane_replaces_every_lane_line_with_one_where_the_last_was() {
        let (ctx, dir) = temp_ctx("lane-twice");
        let path = write_note(
            &dir,
            "Work - Plan t - 2026-12-01 - 0.md",
            "---\nid: \"t\"\nlane: \"done\"\ntitle: \"Plan t\"\nLane: \"blocked\"\nlast_edited: 1000\n---\n\nbody\n",
        );

        tool(&ctx, false, "set_lane", json!({ "note_id": "t", "lane": "doing" }));
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "---\nid: \"t\"\ntitle: \"Plan t\"\nlane: \"doing\"\nlast_edited: 1000\n---\n\nbody\n"
        );
        tool(&ctx, false, "set_lane", json!({ "note_id": "t", "lane": "todo" }));
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "---\nid: \"t\"\ntitle: \"Plan t\"\nlast_edited: 1000\n---\n\nbody\n"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn set_lane_keeps_a_note_dated_by_its_modified_time_where_it_was_in_recent() {
        let (ctx, dir) = temp_ctx("lane-recent");
        let keyed = write_note(&dir, "Work - Keyless - 2026-12-01 - 0.md", "---\nid: \"k\"\ntitle: \"Keyless\"\n---\n\nbody\n");
        let bare = write_note(&dir, "Work - Loose - 2026-12-01 - 0.md", "Just text\n- [ ] a task\n");
        set_modified_ms(&keyed, OLD_MS);
        set_modified_ms(&bare, OLD_MS);
        let bare_id = tool(&ctx, false, "list_notes", json!({ "query": "just text" }))["notes"][0]["id"].clone();

        for id in [json!("k"), bare_id.clone()] {
            tool(&ctx, false, "set_lane", json!({ "note_id": id, "lane": "doing" }));
            let read = tool(&ctx, false, "read_note", json!({ "note_id": id }));
            assert_eq!(read["lane"], "doing", "{id}");
            assert_eq!(read["last_edited"], OLD_MS, "{id}");
        }
        assert_eq!(
            std::fs::read_to_string(&bare).unwrap(),
            format!("---\nlane: \"doing\"\nlast_edited: {OLD_MS}\n---\n\nJust text\n- [ ] a task\n")
        );
        let read = tool(&ctx, false, "read_note", json!({ "note_id": bare_id }));
        assert_eq!((read["title"].as_str(), read["shelf"].as_str()), (Some("Loose"), Some("Work")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn set_lane_refusals_say_what_to_do() {
        let (ctx, dir) = temp_ctx("lane-refusals");
        write_note(&dir, "Work - Plan s - 2026-12-01 - 0.md", &note_md("s", "is_settled: true\n"));
        write_note(&dir, "Work - Shopping - 2026-12-01 - 0.txt", "milk\n");
        let text_id = tool(&ctx, false, "list_notes", json!({ "query": "milk" }))["notes"][0]["id"].clone();

        let settled = tool(&ctx, false, "set_lane", json!({ "note_id": "s", "lane": "done" }));
        assert_eq!(settled["text"], "That note is settled; it keeps its lane until it's brought back.");
        let text = tool(&ctx, false, "set_lane", json!({ "note_id": text_id, "lane": "doing" }));
        assert_eq!(text["text"], "Text notes have no lane and stay in To do; switch it to Markdown in DoIT.");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn list_notes_and_list_tasks_filter_by_lane_as_the_board_places_notes() {
        let (ctx, dir) = temp_ctx("lane-filter");
        write_note(&dir, "Work - Plan d - 2026-12-01 - 0.md", &note_md("d", "lane: \"Doing\"\n"));
        write_note(&dir, "Work - Plan f - 2026-12-01 - 0.md", &note_md("f", "lane: \"done\"\n"));
        write_note(&dir, "Work - Plan u - 2026-12-01 - 0.md", &note_md("u", "lane: \"blocked\"\n"));
        write_note(&dir, "Work - Shopping - 2026-12-01 - 0.txt", "- [ ] task in txt\n");
        let ids = |lane: &str| {
            let notes = tool(&ctx, false, "list_notes", json!({ "lane": lane }))["notes"].clone();
            let mut titles: Vec<String> = notes.as_array().unwrap().iter().map(|n| n["title"].as_str().unwrap().to_string()).collect();
            titles.sort();
            titles
        };
        let tasks = |lane: &str| {
            let listed = tool(&ctx, false, "list_tasks", json!({ "lane": lane }))["tasks"].clone();
            listed.as_array().unwrap().iter().map(|t| t["text"].as_str().unwrap().to_string()).collect::<Vec<_>>()
        };

        assert_eq!(ids("doing"), ["Plan d"]);
        // A lane value DoIT doesn't know is a lane of its own, not To do.
        assert_eq!(ids("todo"), ["Shopping"]);
        assert_eq!(ids("blocked"), ["Plan u"]);
        assert_eq!(tasks("done"), ["task in f"]);
        assert!(ids("later").is_empty());
        assert_eq!(tool(&ctx, false, "list_tasks", json!({ "lane": "someday" }))["isError"], true);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn list_lanes_shows_board_lanes_first_and_set_lane_takes_only_their_ids() {
        let (ctx, dir) = temp_ctx("lane-list");
        write_note(&dir, "Work - Plan a - 2026-12-01 - 0.md", &note_md("a", ""));
        write_note(&dir, "Work - Plan b - 2026-12-01 - 0.md", &note_md("b", "lane: \"on-hold\"\n"));
        let lanes = tool(&ctx, false, "list_lanes", json!({}))["lanes"].clone();
        let rows: Vec<(String, String, bool, u64)> = lanes
            .as_array()
            .unwrap()
            .iter()
            .map(|l| (l["id"].as_str().unwrap().into(), l["name"].as_str().unwrap().into(), l["on_board"].as_bool().unwrap(), l["count"].as_u64().unwrap()))
            .collect();
        assert_eq!(rows[0], ("todo".into(), "To do".into(), true, 1));
        assert_eq!(rows[3], ("later".into(), "Later".into(), false, 0));
        assert_eq!(rows.last().unwrap(), &("on-hold".into(), "On hold".into(), false, 1));

        let moved = tool(&ctx, false, "set_lane", json!({ "note_id": "a", "lane": "Waiting" }));
        assert_eq!((moved["lane"].as_str(), moved["previous_lane"].as_str()), (Some("waiting"), Some("todo")));
        let typo = tool(&ctx, false, "set_lane", json!({ "note_id": "a", "lane": "wating" }));
        assert!(typo["text"].as_str().unwrap().starts_with("Unknown lane \"wating\". Lanes: \"todo\""), "{typo}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_write_removes_mcp_temp_files_any_process_left_over_a_minute_ago() {
        let (ctx, dir) = temp_ctx("stale-temps");
        write_note(&dir, "Work - Plan w - 2026-12-01 - 0.md", &note_md("w", ""));
        let stale = write_note(&dir, ".doit-mcp-deadbeef.4242.0.doit-tmp", "left by a killed process");
        let fresh = write_note(&dir, ".doit-mcp-deadbeef.4242.1.doit-tmp", "another process, mid-write");
        let two_minutes_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(120);
        std::fs::File::options().write(true).open(&stale).unwrap().set_modified(two_minutes_ago).unwrap();

        tool(&ctx, false, "add_task", json!({ "note_id": "w", "text": "Ship it" }));
        assert!(!stale.exists());
        assert!(fresh.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_task_refuses_more_than_one_line_or_its_own_checkbox() {
        let (ctx, dir) = temp_ctx("one-line");
        let path = write_note(&dir, "Work - Plan o - 2026-12-01 - 0.md", &note_md("o", ""));
        let before = std::fs::read(&path).unwrap();

        for text in ["First\nsecond", "First\r\nsecond", "- [ ] Ship it", "- [x] Shipped"] {
            let refused = tool(&ctx, false, "add_task", json!({ "note_id": "o", "text": text }));
            assert_eq!(refused["text"], "Give one line of task text, without `- [ ]`.", "{text:?}");
            let quick = tool(&ctx, false, "add_task", json!({ "text": text }));
            assert_eq!(quick["isError"], true, "{text:?}");
        }
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(tool(&ctx, false, "list_notes", json!({}))["total"], 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tool_descriptions_use_the_glossary_and_say_what_set_lane_leaves_alone() {
        let (ctx, dir) = temp_ctx("descriptions");
        let tools = call(&ctx, false, "tools/list", json!({}))["result"]["tools"].clone();
        let text = tools.to_string().to_lowercase();
        assert!(!text.contains("bucket") && !text.contains("natural"));
        let set_lane = tools.as_array().unwrap().iter().find(|t| t["name"] == "set_lane").unwrap()["description"].as_str().unwrap();
        for fact in ["stays in Done until the user settles it", "stay in To do", "never ticks"] {
            assert!(set_lane.contains(fact), "{fact}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn without_settings_every_tool_asks_for_doit_to_be_opened_and_writes_nothing() {
        let dir = std::env::temp_dir().join(format!("doit-mcp-no-settings-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let ctx = StoreContext { settings_path: dir.join("settings.json") };
        for (name, args) in [
            ("list_notes", json!({})),
            ("create_note", json!({ "title": "X" })),
            ("add_task", json!({ "text": "Y" })),
            ("set_lane", json!({ "note_id": "n", "lane": "doing" })),
        ] {
            let result = tool(&ctx, false, name, args);
            assert_eq!(result["text"], "Open DoIT once first.", "{name}");
        }
        // Neither settings.json nor a notes folder is made: DoIT owns both.
        assert!(!dir.exists());
    }
}
