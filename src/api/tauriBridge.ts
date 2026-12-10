import { Channel, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { pick } from "../platform";

export interface GridCoordinates {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ContentItem {
  id: string;
  text: string;
  is_todo: boolean;
  completed: boolean;
  /** A task's leading whitespace, which nests it under the line above. Other lines keep theirs in `text`. */
  indent?: string;
}

export interface NoteItem {
  id: string;
  title: string;
  content: ContentItem[];
  category: string;
  /** Unix milliseconds. The edge strip and every timestamp read from this. */
  last_edited: number;
  grid_coordinates: GridCoordinates;
  font_family?: string;
  is_bold?: boolean;
  is_italic?: boolean;
  media_url?: string;
  media_urls?: string[];
  is_collapsed?: boolean;
  is_pinned?: boolean;
  /** Put away: hidden from the canvas and the shelves, still found by search. */
  is_settled?: boolean;
  /** Board lane written in frontmatter ("doing" | "done" | unknown value; undefined is To do). */
  lane?: string;
  /** source file format; "txt" notes show a Convert to Markdown action */
  format?: "md" | "txt" | string;
  /** absolute path of an external file opened in place (edited only via the Save button) */
  source_path?: string;
  external_header?: string;
  /** FNV-1a hex digest of the file bytes on disk (used for safe conflict detection). */
  file_version?: string;
}

export interface NoteSaveConflictPayload {
  note_id: string;
  disk_note: NoteItem;
  attempted_note: NoteItem;
}

/** The longest shelf name, in characters; the backend's `shelves::NAME_MAX` enforces the same. */
export const SHELF_NAME_MAX = 28;

/** A shelf in display order; the backend keeps "Uncategorized" last. */
export interface Shelf {
  name: string;
  /** An icon name or "dot"; absent lets the app pick one from the name. */
  icon?: string | null;
  collapsed: boolean;
}

/** A folder imported as one shelf (see `importFolderAsShelf`). */
export interface FolderImport {
  shelf: string;
  total_scanned: number;
  imported_count: number;
  skipped_count: number;
  /** Every note in the workspace afterwards. */
  notes: NoteItem[];
}

export interface ScanSummary {
  total_scanned: number;
  imported_count: number;
  skipped_count: number;
  imported_notes: NoteItem[];
}

/** The dock pill's look, measured from CSS for the natively drawn pill (see platform/pillLook.ts). */
export interface PillLook {
  width: number;
  height: number;
  radius: number;
  background: [number, number, number, number];
  border: [number, number, number, number];
  border_width: number;
  text: [number, number, number, number];
  letter_spacing: number;
}

/** A newer release a check found: `notes` is its release notes, in Markdown. */
export interface FoundUpdate {
  rid: number;
  version: string;
  notes: string;
}

export type UpdateCheck =
  | { kind: "available"; update: FoundUpdate }
  | { kind: "none" | "store" | "unsupported" | "error" };

export interface QuadrantInfo {
  grow_x: "right" | "left" | "center";
  grow_y: "down" | "up";
}

export type PerformanceMode = "auto" | "low" | "high";

export type WritingDialect = "american" | "british" | "canadian" | "australian" | "indian";

export interface WritingBlockInput {
  block_id: number;
  text: string;
  ignored_ranges: Array<[number, number]>;
}

export interface CheckWritingRequest {
  blocks: WritingBlockInput[];
  spelling: boolean;
  grammar: boolean;
  dialect?: WritingDialect;
}

export interface WritingSuggestion {
  label: string;
  replacement: string;
}

export interface WritingLint {
  block_id: number;
  start: number;
  end: number;
  kind: "spelling" | "grammar";
  text: string;
  message: string;
  suggestions: WritingSuggestion[];
}

export interface DeviceProfile {
  total_ram_mb: number;
  vram_mb: number | null;
  cpu_threads: number;
  low_end_detected: boolean;
  low_end_active: boolean;
  window_opaque: boolean;
  mode: PerformanceMode;
  reason: string | null;
}

export interface McpSetupInfo {
  server_name: string;
  executable_path: string;
  install_kind: string;
  xdg_config_home: string | null;
  available: boolean;
  unavailable_reason: string | null;
}

export interface AppSettings {
  storage_path: string;
  hotkey_new_note: string;
  hotkey_toggle_tray: string;
  hotkey_search: string;
  hotkey_settings: string;
  hotkey_open_file?: string;
  hotkey_h1?: string;
  hotkey_h2?: string;
  hotkey_h3?: string;
  hotkey_bold?: string;
  hotkey_italic?: string;
  hotkey_table?: string;
  hotkey_table_col?: string;
  hotkey_table_row?: string;
  hotkey_task?: string;
  hotkey_strikethrough?: string;
  hotkey_highlight?: string;
  hotkey_inline_code?: string;
  hotkey_link?: string;
  hotkey_ordered_list?: string;
  hotkey_blockquote?: string;
  hotkey_footnote?: string;
  hotkey_subscript?: string;
  hotkey_superscript?: string;
  theme_mode?: "glass" | "monochrome";
  dock_on_close?: boolean;
  /** Keys that open the dock panel on the latest note from any app; empty is off. Set via `setQuickNoteShortcut`. */
  quick_note_shortcut?: string;
  /** Keys that show or hide the dock panel from any app; empty is off. Set via `setDockShortcut`. */
  dock_shortcut?: string;
  last_seen_version?: string;
  /** Modern design only: colour theme and light/dark choice (see src/platform/modern/theme.ts). */
  palette?: string;
  appearance?: string;
  glass?: boolean;
  /** Modern design only: near-square corners and hairline edges. */
  boxy?: boolean;
  /** Gentle daily toast summary when tasks are due today or overdue. */
  due_reminders?: boolean;
  /** Low-end GPU/VRAM optimization override: "auto", "low", or "high". */
  performance_mode?: PerformanceMode;
  /** The canvas shows the Board when "board"; By shelf, the default, has no key ("shelf" is read too). */
  canvas_layout?: "shelf" | "board" | null;
  /** The Board's lanes in order: presets by id, the user's lanes with names. Absent until one changes. */
  lanes?: SavedLane[] | null;
  /** The Board's Off the board panel; shown when absent. */
  lanes_panel?: boolean | null;
  /** Offline spelling & grammar underlines (default false). */
  writing_checks_enabled?: boolean;
  /** Spelling underlines (default true). */
  writing_check_spelling?: boolean;
  /** Grammar underlines (default true). */
  writing_check_grammar?: boolean;
  /** English dialect for writing checks (default "american"). */
  writing_dialect?: WritingDialect;
}

/** A lane as settings keep it (see `lib/boardLanes`). */
export interface SavedLane {
  id: string;
  name?: string;
  shown?: boolean;
}

export interface ActivityDayRecord {
  edits: number;
  created: number;
  tasks_completed: number;
}

export interface ActivityLog {
  version: number;
  seeded: boolean;
  days: Record<string, ActivityDayRecord>;
}

export interface TrashItem {
  trash_id: string;
  original_id: string;
  title: string;
  category: string;
  format: string;
  original_filename: string;
  deleted_at: number;
  expires_at: number;
  preview: string;
}

export interface UserTemplate {
  id: string;
  name: string;
  content: string;
  updated_at: number;
}

export interface ExternalSyncPayload {
  added: NoteItem[];
  updated: NoteItem[];
  removed_ids: string[];
  /** Files that changed on disk while their notes stayed the same: only the version to save against moves. */
  versions?: { id: string; file_version: string | null }[];
}

export const DEFAULT_SETTINGS: AppSettings = {
  storage_path: "",
  hotkey_new_note: "Ctrl+N",
  hotkey_toggle_tray: "Ctrl+J",
  hotkey_search: "Ctrl+F",
  hotkey_settings: "Ctrl+,",
  hotkey_open_file: "Ctrl+O",
  hotkey_h1: "Ctrl+1",
  hotkey_h2: "Ctrl+2",
  hotkey_h3: "Ctrl+3",
  hotkey_bold: "Ctrl+B",
  hotkey_italic: "Ctrl+I",
  hotkey_table: "Ctrl+T",
  hotkey_table_col: "Ctrl+Alt+ArrowRight",
  hotkey_table_row: "Ctrl+Alt+ArrowDown",
  hotkey_task: "Ctrl+L",
  theme_mode: "glass",
  dock_on_close: true,
  dock_shortcut: "Ctrl+Alt+J",
};

/** The fields of `next` that differ from `prev`, i.e. what a settings screen changed. */
export function settingsChanges(prev: AppSettings, next: AppSettings): Partial<AppSettings> {
  const changes: Partial<Record<keyof AppSettings, unknown>> = {};
  for (const key of Object.keys(next) as (keyof AppSettings)[]) {
    if (JSON.stringify(prev[key]) !== JSON.stringify(next[key])) changes[key] = next[key];
  }
  return changes as Partial<AppSettings>;
}

export const NOTE_FONTS: Array<{ name: string; label: string; stack: string }> = [
  // Linux's interface typeface, offered for notes too.
  ...pick([], [{ name: "Inter", label: "Inter", stack: '"Inter Variable", "Inter", system-ui, sans-serif' }]),
  { name: "Instrument Sans", label: "Instrument Sans", stack: '"Instrument Sans", "DoIT_Default", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif' },
  { name: "Instrument Serif", label: "Instrument Serif", stack: '"Instrument Serif", "DoIT_Default", Georgia, serif' },
  { name: "Newsreader", label: "Newsreader", stack: '"Newsreader", "Instrument Serif", "DoIT_Default", Georgia, serif' },
  { name: "JetBrains Mono", label: "JetBrains Mono", stack: '"JetBrains Mono", "DoIT_Default", monospace' },
  { name: "Bricolage Grotesque", label: "Bricolage Grotesque", stack: '"Bricolage Grotesque", "DoIT_Default", sans-serif' },
];

export function fontStack(name?: string): string {
  if (!name || name === "default" || name === "DoIT_Default") {
    return '"Instrument Sans", "DoIT_Default", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif';
  }
  const found = NOTE_FONTS.find((font) => font.name.toLowerCase() === name.toLowerCase());
  if (found) {
    return found.stack;
  }
  const safe = name.replace(/["\\]/g, "\\$&");
  return `"${safe}", "DoIT_Default", "Instrument Sans", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`;
}

export const isTauri = () =>
  typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

const NOTES_KEY = "doit.notes.v2";
const SHELVES_KEY = "doit.shelves.v1";
const ACTIVITY_KEY = "doit.activity.v1";
const TRASH_KEY = "doit.trash.v1";
const TEMPLATES_KEY = "doit.templates.v1";
const VOCAB_KEY = "doit.vocabulary.v1";

export const WRITING_CONFIG_EVENT = "doit:writing-config-changed";

function emitWritingConfigChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(WRITING_CONFIG_EVENT));
  }
}

const DEFAULT_ACTIVITY_LOG: ActivityLog = { version: 1, seeded: false, days: {} };

const DEFAULT_NOTES: NoteItem[] = [];

const DEFAULT_SHELVES: Shelf[] = [{ name: "Uncategorized", collapsed: false }];

function readLocal<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocal(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked — the in-memory state still works */
  }
}

/**
 * Every write goes through this bridge. In the Tauri shell it hits the Rust
 * commands; in a plain browser preview it degrades to a local cache with the
 * exact same payload shape, so the view layer never learns the difference.
 */
export const tauriApi = {
  async getNotes(): Promise<NoteItem[]> {
    if (isTauri()) {
      try {
        return await invoke<NoteItem[]>("get_notes");
      } catch (err) {
      }
    }
    return readLocal<NoteItem[]>(NOTES_KEY, DEFAULT_NOTES);
  },

  async getShelves(): Promise<Shelf[]> {
    if (isTauri()) {
      try {
        return await invoke<Shelf[]>("get_shelves");
      } catch (err) {
      }
    }
    return readLocal<Shelf[]>(SHELVES_KEY, DEFAULT_SHELVES);
  },

  async getDefaultStoragePath(): Promise<string> {
    if (isTauri()) {
      try {
        return await invoke<string>("get_default_storage_path");
      } catch (err) {
      }
    }
    return "Documents/DoIT";
  },

  async getSettings(): Promise<AppSettings> {
    if (isTauri()) {
      try {
        return await invoke<AppSettings>("get_settings");
      } catch (err) {
      }
    }
    const stored = localStorage.getItem("doit.settings");
    return stored ? JSON.parse(stored) : DEFAULT_SETTINGS;
  },

  /**
   * Saves only the given fields; every other setting keeps its saved value. Never send a whole
   * settings object read earlier: another window may have changed a field since.
   */
  async patchSettings(changes: Partial<AppSettings>): Promise<AppSettings> {
    const writingChanged = Object.keys(changes).some((k) => k.startsWith("writing_"));
    if (isTauri()) {
      try {
        const res = await invoke<AppSettings>("update_settings", { patch: changes });
        if (writingChanged) emitWritingConfigChanged();
        return res;
      } catch (err) {
      }
    }
    const merged = { ...(await tauriApi.getSettings()), ...changes };
    localStorage.setItem("doit.settings", JSON.stringify(merged));
    if (writingChanged) emitWritingConfigChanged();
    return merged;
  },

  async selectStorageDirectory(): Promise<string | null> {
    if (isTauri()) {
      try {
        return await invoke<string | null>("select_storage_directory");
      } catch (err) {
      }
    }
    return null;
  },

  async saveNote(note: NoteItem): Promise<NoteItem> {
    if (isTauri()) {
      try {
        return await invoke<NoteItem>("save_note", { note });
      } catch (err) {
      }
    }
    const notes = readLocal<NoteItem[]>(NOTES_KEY, DEFAULT_NOTES);
    const idx = notes.findIndex((n) => n.id === note.id);
    if (idx >= 0) notes[idx] = note;
    else notes.unshift(note);
    writeLocal(NOTES_KEY, notes);
    return note;
  },

  async updateNoteCategory(id: string, category: string): Promise<NoteItem | null> {
    if (isTauri()) {
      try {
        return await invoke<NoteItem>("update_note_category", { id, category });
      } catch (err) {
      }
    }
    const notes = readLocal<NoteItem[]>(NOTES_KEY, DEFAULT_NOTES);
    const note = notes.find((n) => n.id === id);
    if (!note) return null;
    note.category = category;
    note.last_edited = Date.now();
    writeLocal(NOTES_KEY, notes);
    return note;
  },

  async updateNoteLane(id: string, lane: string | null): Promise<NoteItem | null> {
    if (isTauri()) {
      return await invoke<NoteItem>("update_note_lane", { id, lane });
    }
    const notes = readLocal<NoteItem[]>(NOTES_KEY, DEFAULT_NOTES);
    const note = notes.find((n) => n.id === id);
    if (!note) return null;
    if (note.format === "txt" && lane && lane !== "todo") {
      throw new Error("Text notes stay in To do.");
    }
    if (!lane || lane === "todo") delete note.lane;
    else note.lane = lane;
    writeLocal(NOTES_KEY, notes);
    return note;
  },

  async deleteNote(id: string): Promise<TrashItem | null> {
    if (isTauri()) {
      try {
        return await invoke<TrashItem | null>("delete_note", { id });
      } catch (err) {
      }
    }
    const allNotes = readLocal<NoteItem[]>(NOTES_KEY, DEFAULT_NOTES);
    const removed = allNotes.find((n) => n.id === id);
    const notes = allNotes.filter((n) => n.id !== id);
    writeLocal(NOTES_KEY, notes);
    if (!removed) return null;
    const now = Date.now();
    const item: TrashItem = {
      trash_id: `${now}_${removed.id}`,
      original_id: removed.id,
      title: removed.title,
      category: removed.category,
      format: removed.format || "md",
      original_filename: `${removed.title || "Untitled"}.${removed.format === "txt" ? "txt" : "md"}`,
      deleted_at: now,
      expires_at: now + 30 * 86_400_000,
      preview: removed.content.map((c) => c.text.trim()).filter(Boolean).slice(0, 2).join(" · ").slice(0, 140),
    };
    const trash = readLocal<Array<{ item: TrashItem; note: NoteItem }>>(TRASH_KEY, []);
    writeLocal(TRASH_KEY, [{ item, note: removed }, ...trash]);
    return item;
  },

  async createShelf(name: string): Promise<void> {
    if (!isTauri()) return;
    try {
      await invoke("create_shelf", { name });
    } catch (err) {
    }
  },

  /** Deletes a shelf; returns its notes, now on "Uncategorized". */
  async deleteShelf(name: string): Promise<NoteItem[]> {
    if (!isTauri()) return [];
    try {
      return await invoke<NoteItem[]>("delete_shelf", { name });
    } catch (err) {
      return [];
    }
  },

  /** Renames a shelf; returns its notes, moved along. Rejects with a message the user can read. */
  async renameShelf(name: string, newName: string): Promise<NoteItem[]> {
    if (!isTauri()) return [];
    return await invoke<NoteItem[]>("rename_shelf", { name, newName });
  },

  async reorderShelves(names: string[]): Promise<void> {
    if (!isTauri()) return;
    try {
      await invoke("reorder_shelves", { names });
    } catch (err) {
    }
  },

  async setShelfIcon(name: string, icon: string | null): Promise<void> {
    if (!isTauri()) return;
    try {
      await invoke("set_shelf_icon", { name, icon });
    } catch (err) {
    }
  },

  async setShelfCollapsed(name: string, collapsed: boolean): Promise<void> {
    if (!isTauri()) return;
    try {
      await invoke("set_shelf_collapsed", { name, collapsed });
    } catch (err) {
    }
  },

  async minimize(): Promise<void> {
    if (!isTauri()) return;
    try {
      await invoke("toggle_window_minimize");
    } catch (err) {
    }
  },

  async toggleMaximize(): Promise<void> {
    if (!isTauri()) return;
    try {
      await getCurrentWindow().toggleMaximize();
    } catch (err) {
    }
  },

  async close(): Promise<void> {
    if (!isTauri()) return;
    try {
      // Closes window, triggering CloseRequested event in Rust which honors dock_on_close
      await getCurrentWindow().close();
    } catch (err) {
    }
  },

  async openTrayMode(hasActiveNote?: boolean, noteId?: string): Promise<void> {
    try {
      if (noteId) localStorage.setItem("doit.dock_active_note", noteId);
      else localStorage.removeItem("doit.dock_active_note");
    } catch {}
    if (!isTauri()) return;
    try {
      await invoke("open_tray_mode", { hasActiveNote: hasActiveNote ?? false, noteId: noteId ?? null });
    } catch (err) {
    }
  },

  async openCanvasMode(): Promise<void> {
    try {
      localStorage.removeItem("doit.dock_active_note");
    } catch {}
    if (!isTauri()) return;
    try {
      await invoke("open_canvas_mode");
    } catch (err) {
    }
  },

  async takeLaunchFile(): Promise<string | null> {
    if (!isTauri()) return null;
    try {
      return (await invoke<string | null>("take_launch_file")) ?? null;
    } catch {
      return null;
    }
  },

  async openExternalFile(path: string): Promise<NoteItem> {
    return await invoke<NoteItem>("open_external_file", { path });
  },

  async saveExternalFile(note: NoteItem): Promise<NoteItem> {
    return await invoke<NoteItem>("save_external_file", { note });
  },

  /** Tray page mounted: the backend shows the (pre-positioned) frame and returns the start mode. */
  /** The dock page mounted: the backend shows it and says which shape it is in and which note to open. */
  async trayReady(): Promise<{ shape: "panel" | "pill"; note: string | null; growth: QuadrantInfo | null }> {
    const savedNote = () => {
      try {
        return localStorage.getItem("doit.dock_active_note") || null;
      } catch {
        return null;
      }
    };
    if (!isTauri()) return { shape: "panel", note: savedNote(), growth: null };
    try {
      const ready = await invoke<{ shape: string; note: string | null; growth?: QuadrantInfo | null }>("tray_ready");
      const note = ready.note ?? savedNote();
      if (note) {
        try {
          localStorage.setItem("doit.dock_active_note", note);
        } catch {}
      }
      return { shape: ready.shape === "pill" ? "pill" : "panel", note, growth: ready.growth ?? null };
    } catch {
      return { shape: "panel", note: savedNote(), growth: null };
    }
  },

  /** Stores an image next to the notes; returns its relative path, or null if it could not be saved. */
  async saveAttachment(bytes: ArrayBuffer, mime: string): Promise<string | null> {
    if (!isTauri()) return null;
    const raw = new Uint8Array(bytes);
    try {
      return await invoke<string>("save_attachment", raw, { headers: { "x-mime": mime } });
    } catch {
      try {
        return await invoke<string>("save_attachment", { bytes: Array.from(raw), mime });
      } catch {
        return null;
      }
    }
  },

  async isMsStorePackage(): Promise<boolean> {
    if (!isTauri()) return false;
    try {
      return await invoke<boolean>("is_ms_store_package");
    } catch {
      return false;
    }
  },

  async getDeviceProfile(): Promise<DeviceProfile> {
    const fallback: DeviceProfile = {
      total_ram_mb: 0,
      vram_mb: null,
      cpu_threads: typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 4,
      low_end_detected: false,
      low_end_active: false,
      window_opaque: false,
      mode: "auto",
      reason: null,
    };
    if (!isTauri()) return fallback;
    try {
      return await invoke<DeviceProfile>("get_device_profile");
    } catch {
      return fallback;
    }
  },

  /**
   * Whether the shortcuts DoIT sets work from other apps (through the OS, or through the desktop's
   * own shortcut settings under Wayland), and why a saved one isn't working if DoIT could not take
   * it back when it started.
   */
  async shortcutStatus(): Promise<{ supported: boolean; quickNoteError: string | null; dockError: string | null }> {
    const off = { supported: false, quickNoteError: null, dockError: null };
    if (!isTauri()) return off;
    try {
      const status = await invoke<{ supported: boolean; quick_note_error: string | null; dock_error: string | null }>("shortcut_status");
      return { supported: status.supported, quickNoteError: status.quick_note_error, dockError: status.dock_error };
    } catch {
      return off;
    }
  },

  /** Takes `keys` as the quick-note shortcut ("" turns it off). Rejects with a sentence to show when the keys can't be used. */
  async setQuickNoteShortcut(keys: string): Promise<AppSettings> {
    return await invoke<AppSettings>("set_quick_note_shortcut", { keys });
  },

  /** The same for the shortcut that shows or hides the dock panel. */
  async setDockShortcut(keys: string): Promise<AppSettings> {
    return await invoke<AppSettings>("set_dock_shortcut", { keys });
  },

  async setPillLook(look: PillLook): Promise<void> {
    if (!isTauri()) return;
    try {
      await invoke("set_pill_look", { look });
    } catch {
      /* the pill keeps its previous look */
    }
  },

  /** Mutates the single tray frame between the 380x480 panel and the 180x44 floating bar with dynamic quadrant detection. */
  async setTrayMode(mode: "panel" | "pill", noteId?: string | null): Promise<QuadrantInfo | null> {
    if (mode === "pill" || noteId !== undefined) {
      try {
        if (noteId) localStorage.setItem("doit.dock_active_note", noteId);
        else localStorage.removeItem("doit.dock_active_note");
      } catch {}
    }
    if (!isTauri()) return null;
    try {
      return await invoke<QuadrantInfo>("set_tray_mode", { mode, noteId: noteId ?? null });
    } catch {
      return null;
    }
  },

  /** Canvas page mounted after a (re)load: lets the backend reveal the window. */
  /** Tells the backend this page has saved everything it held after a `flush-pending` request. */
  async flushDone(): Promise<void> {
    if (!isTauri()) return;
    try {
      await invoke("flush_done");
    } catch {
      /* not running under Tauri */
    }
  },

  async canvasReady(): Promise<void> {
    if (!isTauri()) return;
    try {
      await invoke("canvas_ready");
    } catch {
      /* not running under Tauri */
    }
  },

  /** True while an external file has unsaved edits (the canvas is then never swapped for a blank page). */
  async setExternalDirty(dirty: boolean): Promise<void> {
    if (!isTauri()) return;
    try {
      await invoke("set_external_dirty", { dirty });
    } catch {
      /* ignore */
    }
  },
  async beginDrag(): Promise<void> {
    if (!isTauri()) return;
    try {
      await getCurrentWindow().startDragging();
    } catch {
      /* ignore */
    }
  },

  /**
   * Drags the dock window (pill or panel), grabbed at (`grabX`, `grabY`) px from its top-left, and
   * resolves when the drag is over. Where the app runs the drag (Linux under X11) it follows the
   * cursor, never leaving the screen, until the button is released; elsewhere the OS move loop has
   * already finished when `begin_dock_drag` returns.
   */
  async dragDockWindow(grabX: number, grabY: number): Promise<void> {
    if (!isTauri()) return;
    // Listen before asking: a quick flick can release the button while the call is in flight.
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    const events = ["pointerup", "pointercancel", "blur"] as const;
    events.forEach((name) => window.addEventListener(name, release));
    try {
      if (await invoke<boolean>("begin_dock_drag", { grabX, grabY })) {
        await released;
      }
      await invoke("end_dock_drag");
    } catch {
      await this.beginDrag();
      await invoke("end_dock_drag").catch(() => {});
    } finally {
      events.forEach((name) => window.removeEventListener(name, release));
    }
  },

  async ensureDockTopmost(): Promise<void> {
    if (!isTauri()) return;
    try {
      await invoke("ensure_dock_topmost");
    } catch {
      /* ignore */
    }
  },

  async saveTrayPosition(): Promise<void> {
    if (!isTauri()) return;
    try {
      await invoke("save_tray_position");
    } catch {
      /* ignore */
    }
  },

  /**
   * Single File Ingestion Layer:
   * Opens file picker (or uses provided path), reads the Markdown file,
   * and imports it into the active Bento grid canvas. Any .md / .txt file is accepted.
   */
  async importSingleMarkdownFile(filePath?: string): Promise<NoteItem> {
    if (!isTauri()) {
      throw new Error("Tauri runtime not detected");
    }
    return await invoke<NoteItem>("import_single_markdown_file", { filePath });
  },

  /**
   * Automated Folder Scanning:
   * Scans the target or current directory and imports every .md / .txt file.
   */
  async scanMarkdownFolder(folderPath?: string): Promise<ScanSummary> {
    if (!isTauri()) {
      return { total_scanned: 0, imported_count: 0, skipped_count: 0, imported_notes: [] };
    }
    return await invoke<ScanSummary>("scan_markdown_folder", { folderPath });
  },

  /**
   * Native dialog picker to select and scan any folder across the drive.
   */
  async pickAndScanFolder(): Promise<ScanSummary> {
    if (!isTauri()) {
      return { total_scanned: 0, imported_count: 0, skipped_count: 0, imported_notes: [] };
    }
    return await invoke<ScanSummary>("pick_and_scan_folder");
  },

  /** Picks a folder and imports its notes as one shelf, named `shelf` or after the folder. */
  async importFolderAsShelf(shelf?: string): Promise<FolderImport> {
    return await invoke<FolderImport>("import_folder_as_shelf", { shelf: shelf ?? null });
  },

  /**
   * Asks the release server whether a newer DoIT exists. `unsupported`: one does, but it ships no
   * package for this system (retrying fails the same way); `error`: offline or unreachable.
   */
  async checkForUpdate(timeoutMs: number): Promise<UpdateCheck> {
    if (await this.isMsStorePackage()) return { kind: "store" };
    if (typeof navigator !== "undefined" && navigator.onLine === false) return { kind: "error" };
    try {
      const { check } = await import("@tauri-apps/plugin-updater");
      const update = await check({ timeout: timeoutMs });
      if (!update) return { kind: "none" };
      return { kind: "available", update: { rid: update.rid, version: update.version, notes: update.body ?? "" } };
    } catch (err) {
      return { kind: /platforms?` object/.test(String(err)) ? "unsupported" : "error" };
    }
  },

  /**
   * Downloads and verifies the update a check found and keeps it in the backend for `installUpdate`,
   * reporting percent done (null while the size is unknown). Rejects with a sentence to show.
   */
  async downloadUpdate(update: FoundUpdate, onProgress: (percent: number | null) => void): Promise<void> {
    const channel = new Channel<{ received: number; total: number | null }>();
    channel.onmessage = ({ received, total }) => onProgress(total ? Math.min(100, Math.round((received / total) * 100)) : null);
    await invoke("download_update", { rid: update.rid, onProgress: channel });
  },

  /** The version already downloaded in this run (by any page), waiting for `installUpdate`. */
  async downloadedUpdate(): Promise<string | null> {
    return (await invoke<string | null>("downloaded_update")) ?? null;
  },

  /**
   * Saves everything, installs the downloaded update if it is `update`, and restarts into it (a
   * password prompt or the Windows installer may come first). Resolves once the restart is under
   * way; rejects with a sentence to show if the install failed.
   */
  async installUpdate(update: FoundUpdate): Promise<void> {
    await invoke("install_update", { version: update.version });
  },

  /** Names this run of DoIT: the same in every window until the next launch. Null outside Tauri. */
  async launchId(): Promise<string | null> {
    if (!isTauri()) return null;
    try {
      return await invoke<string>("launch_id");
    } catch {
      return null;
    }
  },

  async restartApp(): Promise<void> {
    if (!isTauri()) {
      window.location.reload();
      return;
    }
    try {
      await invoke("restart_app");
    } catch {
      window.location.reload();
    }
  },

  async quitApp(): Promise<void> {
    if (isTauri()) {
      try {
        await invoke("quit_app");
        return;
      } catch {
        /* ignore */
      }
    }
    window.close();
  },

  async showTrayContextMenu(): Promise<void> {
    if (!isTauri()) return;
    try {
      await invoke("show_tray_context_menu");
    } catch {
      /* ignore */
    }
  },

  async exportNotePdf(html: string, defaultFileName: string, sourcePath?: string): Promise<string | null> {
    if (!isTauri()) {
      const win = window.open("", "_blank");
      if (win) {
        win.document.open();
        win.document.write(html);
        win.document.close();
        win.focus();
        win.print();
      }
      return null;
    }
    return await invoke<string | null>("export_note_pdf", {
      html,
      defaultFileName,
      sourcePath: sourcePath ?? null,
    });
  },

  async getSystemFonts(): Promise<string[]> {
    if (isTauri()) {
      try {
        const fonts = await invoke<string[]>("get_system_fonts");
        if (Array.isArray(fonts) && fonts.length > 0) {
          return fonts;
        }
      } catch (err) {
        console.warn("Failed to get system fonts from Tauri backend:", err);
      }
    }
    if ("queryLocalFonts" in window) {
      try {
        const local = await (window as any).queryLocalFonts();
        const names = Array.from(new Set(local.map((f: any) => f.family))).sort() as string[];
        if (names.length > 0) return names;
      } catch {
        /* ignore */
      }
    }
    return [];
  },

  async getActivityLog(): Promise<ActivityLog> {
    if (isTauri()) {
      try {
        return await invoke<ActivityLog>("get_activity_log");
      } catch {
        /* fallback */
      }
    }
    return readLocal<ActivityLog>(ACTIVITY_KEY, DEFAULT_ACTIVITY_LOG);
  },

  async seedActivityLog(seedDays: Record<string, number>): Promise<ActivityLog> {
    if (isTauri()) {
      try {
        return await invoke<ActivityLog>("seed_activity_log", { seedDays });
      } catch {
        /* fallback */
      }
    }
    const cur = readLocal<ActivityLog>(ACTIVITY_KEY, DEFAULT_ACTIVITY_LOG);
    if (cur.seeded) return cur;
    const next: ActivityLog = { version: 1, seeded: true, days: { ...cur.days } };
    for (const [day, count] of Object.entries(seedDays)) {
      if (count > 0) {
        const existing = next.days[day] ?? { edits: 0, created: 0, tasks_completed: 0 };
        next.days[day] = { ...existing, edits: Math.max(existing.edits, count) };
      }
    }
    writeLocal(ACTIVITY_KEY, next);
    return next;
  },

  async recordActivityEvent(
    day: string,
    kind: "edit" | "create" | "task_completed",
    noteId?: string,
    delta = 1,
  ): Promise<ActivityLog> {
    if (isTauri()) {
      try {
        return await invoke<ActivityLog>("record_activity_event", {
          day,
          kind,
          noteId: noteId ?? null,
          delta,
        });
      } catch {
        /* fallback */
      }
    }
    const cur = readLocal<ActivityLog>(ACTIVITY_KEY, DEFAULT_ACTIVITY_LOG);
    const existing = cur.days[day] ?? { edits: 0, created: 0, tasks_completed: 0 };
    const updated = { ...existing };
    if (kind === "edit") updated.edits += 1;
    else if (kind === "create") updated.created += 1;
    else if (kind === "task_completed") updated.tasks_completed = Math.max(0, updated.tasks_completed + delta);
    const next: ActivityLog = { version: 1, seeded: true, days: { ...cur.days, [day]: updated } };
    writeLocal(ACTIVITY_KEY, next);
    return next;
  },

  async listTrash(): Promise<TrashItem[]> {
    if (isTauri()) {
      try {
        return await invoke<TrashItem[]>("list_trash");
      } catch {
        return [];
      }
    }
    const now = Date.now();
    const list = readLocal<Array<{ item: TrashItem; note: NoteItem }>>(TRASH_KEY, []).filter(
      (entry) => entry.item.expires_at > now,
    );
    writeLocal(TRASH_KEY, list);
    return list.map((e) => e.item);
  },

  async restoreTrashItem(trashId: string): Promise<NoteItem> {
    if (isTauri()) {
      return await invoke<NoteItem>("restore_trash_item", { trashId });
    }
    const list = readLocal<Array<{ item: TrashItem; note: NoteItem }>>(TRASH_KEY, []);
    const idx = list.findIndex((e) => e.item.trash_id === trashId);
    if (idx < 0) throw new Error("Trash item not found.");
    const restored = list[idx].note;
    writeLocal(TRASH_KEY, list.filter((_, i) => i !== idx));
    const notes = readLocal<NoteItem[]>(NOTES_KEY, DEFAULT_NOTES);
    writeLocal(NOTES_KEY, [restored, ...notes.filter((n) => n.id !== restored.id)]);
    return restored;
  },

  async permanentlyDeleteTrashItem(trashId: string): Promise<void> {
    if (isTauri()) {
      await invoke("permanently_delete_trash_item", { trashId });
      return;
    }
    const list = readLocal<Array<{ item: TrashItem; note: NoteItem }>>(TRASH_KEY, []);
    writeLocal(TRASH_KEY, list.filter((e) => e.item.trash_id !== trashId));
  },

  async emptyTrash(): Promise<number> {
    if (isTauri()) {
      return await invoke<number>("empty_trash");
    }
    const list = readLocal<Array<{ item: TrashItem; note: NoteItem }>>(TRASH_KEY, []);
    writeLocal(TRASH_KEY, []);
    return list.length;
  },

  async listTemplates(): Promise<UserTemplate[]> {
    if (isTauri()) {
      try {
        return await invoke<UserTemplate[]>("list_templates");
      } catch {
        return [];
      }
    }
    return readLocal<UserTemplate[]>(TEMPLATES_KEY, []);
  },

  async saveTemplate(name: string, content: string): Promise<UserTemplate> {
    if (isTauri()) {
      return await invoke<UserTemplate>("save_template", { name, content });
    }
    const id = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "template";
    const entry: UserTemplate = { id, name: name.trim(), content, updated_at: Date.now() };
    const existing = readLocal<UserTemplate[]>(TEMPLATES_KEY, []).filter((t) => t.id !== id);
    writeLocal(TEMPLATES_KEY, [entry, ...existing]);
    return entry;
  },

  async deleteTemplate(id: string): Promise<void> {
    if (isTauri()) {
      await invoke("delete_template", { id });
      return;
    }
    const existing = readLocal<UserTemplate[]>(TEMPLATES_KEY, []);
    writeLocal(TEMPLATES_KEY, existing.filter((t) => t.id !== id));
  },

  async getMcpSetupInfo(): Promise<McpSetupInfo> {
    if (isTauri()) {
      return await invoke<McpSetupInfo>("get_mcp_setup_info");
    }
    return {
      server_name: "doit",
      executable_path: "/usr/bin/doit",
      install_kind: "linux",
      xdg_config_home: null,
      available: true,
      unavailable_reason: null,
    };
  },

  async checkWriting(request: CheckWritingRequest): Promise<WritingLint[]> {
    if (!request.spelling && !request.grammar) return [];
    if (isTauri()) {
      return await invoke<WritingLint[]>("check_writing", { request });
    }
    return [];
  },

  async getVocabulary(): Promise<string[]> {
    if (isTauri()) {
      return await invoke<string[]>("get_vocabulary");
    }
    return readLocal<string[]>(VOCAB_KEY, []);
  },

  async addVocabularyWords(words: string[]): Promise<string[]> {
    if (isTauri()) {
      const next = await invoke<string[]>("add_vocabulary_words", { words });
      emitWritingConfigChanged();
      return next;
    }
    const existing = readLocal<string[]>(VOCAB_KEY, []);
    const seen = new Set(existing.map((w) => w.toLowerCase()));
    const next = [...existing];
    for (const raw of words) {
      const trimmed = raw.trim().replace(/\s+/g, " ");
      if (!trimmed || trimmed.length > 100) continue;
      const lower = trimmed.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        next.push(trimmed);
      }
    }
    next.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b));
    writeLocal(VOCAB_KEY, next);
    emitWritingConfigChanged();
    return next;
  },

  async removeVocabularyWord(word: string): Promise<string[]> {
    const target = word.trim().toLowerCase();
    if (isTauri()) {
      const next = await invoke<string[]>("remove_vocabulary_word", { word });
      emitWritingConfigChanged();
      return next;
    }
    const existing = readLocal<string[]>(VOCAB_KEY, []);
    const next = existing.filter((w) => w.toLowerCase() !== target);
    writeLocal(VOCAB_KEY, next);
    emitWritingConfigChanged();
    return next;
  },
};
