import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, FolderInput, X } from "lucide-react";
import type { NoteItem } from "./api/tauriBridge";
import { tauriApi } from "./api/tauriBridge";
import { BentoCanvas } from "./components/BentoCanvas";
import { ContextMenu } from "./components/ContextMenu";
import { CategoryMenu } from "./components/CategoryMenu";
import { IconPickerModal } from "./components/IconPickerModal";
import { contentToMarkdown, setMarkdownBaseDir } from "./lib/format";
import { applyShortcutSettings, canvasShortcut } from "./lib/shortcuts";
import { setCategoryIcon } from "./lib/categoryIcons";
import { suggestShelfIcon } from "./platform/modern/ShelfIcons";
import { NoteSheet } from "./components/NoteSheet";
import { OverviewPanel } from "./components/OverviewPanel";
import { SettingsPanel } from "./components/SettingsPanel";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { TrashPanel } from "./components/TrashPanel";
import { UpdateInfo, UpdateModal } from "./components/UpdateModal";
import { ReleaseLogModal } from "./components/ReleaseLogModal";
import { useWorkspace } from "./hooks/useWorkspace";
import { dismissBootScreen } from "./lib/bootScreen";
import { toLocalDateKey } from "./lib/taskDates";
import { computeWorkspaceTags } from "./lib/tags";
import { dailyNoteTitle, type NoteTemplate } from "./lib/templates";
import { computeWorkspaceOverview } from "./lib/workspaceOverview";
import { APP_VERSION } from "./lib/version";
import { accentFor, cleanText, cx } from "./lib/text";
import { applyThemeSettings, isLinux, isModern } from "./platform";
import { ModernSettings } from "./platform/modern/ModernSettings";
import { ModernShelfDialog } from "./platform/modern/ModernShelfDialog";
import { ModernSidebar } from "./platform/modern/ModernSidebar";
import { ModernSpotlight } from "./platform/modern/ModernSpotlight";
import { ModernNewNoteDialog } from "./platform/modern/ModernNewNoteDialog";
import { ModernNewShelfDialog } from "./platform/modern/ModernNewShelfDialog";
import { ModernNoteMenu } from "./platform/modern/ModernNoteMenu";
import { ModernShelfPicker } from "./platform/modern/ModernShelfPicker";

interface OpenNote {
  note: NoteItem;
  origin: DOMRect;
}

interface Toast {
  id: number;
  message: string;
  undo?: () => void;
  actionLabel?: string;
}

/** The Settled view shows every note whatever the shelves' collapsed state. */
const NOTHING_COLLAPSED: Record<string, boolean> = {};

export const CURRENT_VERSION = APP_VERSION;
const VERSION_TRACKER_KEY = "doit.release_notes_version";

function isVersionLower(current: string | null, target: string): boolean {
  if (!current) return true;
  const c = current.replace(/^v/, "").split(".").map(Number);
  const t = target.replace(/^v/, "").split(".").map(Number);
  const len = Math.max(c.length, t.length, 4);
  for (let i = 0; i < len; i++) {
    const cv = c[i] || 0;
    const tv = t[i] || 0;
    if (cv < tv) return true;
    if (cv > tv) return false;
  }
  return false;
}

export function getAdaptiveMinDrawerWidth(): number {
  // Screen-Adaptive Minimum Threshold: 360px on compact screens, 420px on standard/high-res displays
  return window.innerWidth <= 1280 ? 360 : 420;
}

function getStoredDrawerWidth(): number {
  const minW = getAdaptiveMinDrawerWidth();
  const maxW = Math.max(minW, window.innerWidth - 64 - 480);
  try {
    const raw = localStorage.getItem("doit.drawer_width");
    if (raw) {
      const parsed = parseInt(raw, 10);
      if (!isNaN(parsed) && parsed >= 300) {
        return Math.max(minW, Math.min(maxW, parsed));
      }
    }
  } catch {
    /* ignore */
  }
  return Math.max(minW, Math.min(640, Math.round(window.innerWidth * 0.42)));
}

export default function App() {
  const workspace = useWorkspace();
  const { notes, shelves, state, create, patch, remove, restore, moveCategory, deleteCategory, createCategory, renameCategory, reorderNote } = workspace;

  const canvasRef = useRef<HTMLElement | null>(null);
  const deletedRef = useRef<NoteItem[]>([]);
  const [query, setQuery] = useState("");
  /** The modern design's Spotlight and create dialogs; only one is open at a time. */
  const [modernDialog, setModernDialog] = useState<null | "search" | "new-note" | "new-shelf">(null);
  /** Modern design: a note on its way to another shelf, by Move to… or Copy to…. */
  const [shelfAction, setShelfAction] = useState<{ kind: "move" | "copy"; note: NoteItem } | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [showSettled, setShowSettled] = useState(false);
  const [showOverview, setShowOverview] = useState(false);
  const [showTrash, setShowTrash] = useState(false);
  const dueReminderChecked = useRef(false);
  const [openNote, setOpenNote] = useState<OpenNote | null>(null);
  const [isNoteMaximized, setIsNoteMaximized] = useState(false);
  const [isVerticalScreen, setIsVerticalScreen] = useState(() => window.innerHeight > window.innerWidth);
  const [isResizingSheet, setIsResizingSheet] = useState(false);
  const [drawerWidth, setDrawerWidth] = useState<number>(getStoredDrawerWidth);

  // The page can mount before GTK has given the window its real size, which left the editor drawer
  // sized for a ~850px window. Re-fit the default (a width the user dragged stays) as the window sizes.
  useEffect(() => {
    if (!isLinux) return;
    const fit = () => setDrawerWidth(getStoredDrawerWidth());
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; note: NoteItem } | null>(null);
  const [categoryMenu, setCategoryMenu] = useState<{ x: number; y: number; shelf: string } | null>(null);
  const [iconPickerShelf, setIconPickerShelf] = useState<string | null>(null);
  const [sheetClosing, setSheetClosing] = useState(false);
  const wasSheetOpen = useRef(false);
  const [isSettings, setIsSettings] = useState(false);
  const [mini] = useState(false);
  const [railOpen, setRailOpen] = useState(true);
  const [toast, setToast] = useState<Toast | null>(null);
  const [themeMode, setThemeMode] = useState<"glass" | "monochrome">("glass");
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [showReleaseModal, setShowReleaseModal] = useState(false);
  const toastTimer = useRef(0);
  const deepLinkUsed = useRef(false);

  // Background update check. It never blocks the UI, but GitHub's release CDN sometimes needs 10s+ for the
  // TLS handshake: one 3s attempt silently missed updates for 6 hours. So retry with growing patience.
  const checkForUpdate = useCallback(async (timeoutMs: number): Promise<"found" | "none" | "unsupported" | "error" | "store"> => {
    if (await tauriApi.isMsStorePackage()) return "store";
    if (typeof navigator !== "undefined" && navigator.onLine === false) return "error";
    try {
      const { check } = await import("@tauri-apps/plugin-updater");
      const update = await check({ timeout: timeoutMs });
      if (update && update.available) {
        setAvailableUpdate({
          version: update.version,
          currentVersion: update.currentVersion,
          notes: update.body,
          date: update.date,
          // Installed by the backend, which can install an rpm the way Fedora's RPM accepts it.
          onInstall: async (onProgress) => {
            onProgress(0);
            await tauriApi.installUpdate(update.rid, onProgress);
            await tauriApi.restartApp();
          },
          onDismiss: () => setAvailableUpdate(null),
        });
        return "found";
      }
      return "none";
    } catch (err) {
      // A newer release exists but ships no package for this OS/bundle (e.g. Linux before its
      // assets are published): retrying would only fail the same way.
      if (/platforms?` object/.test(String(err))) return "unsupported";
      return "error";
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timers: number[] = [];
    const attempts = [
      { delay: 1200, timeout: 15000 },
      { delay: 25000, timeout: 30000 },
      { delay: 120000, timeout: 30000 },
      { delay: 600000, timeout: 30000 },
    ];
    const run = (i: number) => {
      if (cancelled || i >= attempts.length) return;
      timers.push(
        window.setTimeout(async () => {
          if (cancelled) return;
          if ((await checkForUpdate(attempts[i].timeout)) === "error") run(i + 1);
        }, attempts[i].delay),
      );
    };
    run(0);
    // long-running sessions (tray mode) also re-check every 6 hours
    const interval = window.setInterval(() => {
      void checkForUpdate(30000);
    }, 6 * 60 * 60 * 1000);

    return () => {
      cancelled = true;
      timers.forEach((t) => window.clearTimeout(t));
      window.clearInterval(interval);
    };
  }, [checkForUpdate]);

  const handleCloseReleaseModal = useCallback(() => {
    setShowReleaseModal(false);
    try {
      sessionStorage.setItem("doit.release_notes_seen", CURRENT_VERSION);
      localStorage.setItem(VERSION_TRACKER_KEY, CURRENT_VERSION);
      void tauriApi.patchSettings({ last_seen_version: CURRENT_VERSION });
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    try {
      if (sessionStorage.getItem("doit.release_notes_seen") === CURRENT_VERSION) {
        return;
      }
    } catch {
      /* ignore storage errors */
    }

    void tauriApi.getSettings().then((s) => {
      try {
        const localSeen = localStorage.getItem(VERSION_TRACKER_KEY);
        const diskSeen = s.last_seen_version;

        // Fresh install / first boot: quietly initialize version tracker without showing changelog
        if (!diskSeen && !localSeen) {
          localStorage.setItem(VERSION_TRACKER_KEY, CURRENT_VERSION);
          sessionStorage.setItem("doit.release_notes_seen", CURRENT_VERSION);
          void tauriApi.patchSettings({ last_seen_version: CURRENT_VERSION });
          return;
        }

        // Upgrade detection: show modal once if previous version was strictly lower
        const previousVersion = diskSeen || localSeen;
        if (previousVersion && isVersionLower(previousVersion, CURRENT_VERSION)) {
          setShowReleaseModal(true);
          sessionStorage.setItem("doit.release_notes_seen", CURRENT_VERSION);
          localStorage.setItem(VERSION_TRACKER_KEY, CURRENT_VERSION);
          void tauriApi.patchSettings({ last_seen_version: CURRENT_VERSION });
        } else {
          sessionStorage.setItem("doit.release_notes_seen", CURRENT_VERSION);
          if (!diskSeen) {
            void tauriApi.patchSettings({ last_seen_version: CURRENT_VERSION });
          }
        }
      } catch {
        /* ignore storage errors */
      }
    });
  }, []);

  useEffect(() => {
    void tauriApi.getSettings().then((s) => {
      setMarkdownBaseDir(s.storage_path);
      applyShortcutSettings(s);
      applyThemeSettings(s);
      if (s.theme_mode) {
        setThemeMode(s.theme_mode as "glass" | "monochrome");
        document.documentElement.dataset.theme = s.theme_mode;
      }
    });
  }, []);


  const dismissToast = useCallback(() => {
    window.clearTimeout(toastTimer.current);
    deletedRef.current = [];
    setToast(null);
  }, []);

  const notify = useCallback(
    (message: string, undo?: () => void, actionLabel?: string) => {
      window.clearTimeout(toastTimer.current);
      setToast({ id: Date.now(), message, undo, actionLabel });
      toastTimer.current = window.setTimeout(() => {
        deletedRef.current = [];
        setToast(null);
      }, 6200);
    },
    [],
  );

  const originFromCanvas = useCallback((): DOMRect => {
    const bounds = canvasRef.current?.getBoundingClientRect();
    const width = 320;
    const height = 176;
    const left = (bounds?.left ?? 0) + ((bounds?.width ?? window.innerWidth) - width) / 2;
    const top = (bounds?.top ?? 0) + 96;
    return new DOMRect(left, top, width, height);
  }, []);

  // Deep link: ?note=<id> opens a note straight away (handy for previews).
  useEffect(() => {
    if (deepLinkUsed.current || !notes.length || openNote) return;
    const wanted = new URLSearchParams(window.location.search).get("note");
    if (!wanted) {
      deepLinkUsed.current = true;
      return;
    }
    const match = notes.find((note) => note.id === wanted);
    deepLinkUsed.current = true;
    if (match) setOpenNote({ note: match, origin: originFromCanvas() });
  }, [notes, openNote, originFromCanvas]);

  useEffect(() => {
    wasSheetOpen.current = !!openNote;
  }, [openNote]);

  useEffect(() => {
    if (state !== "loading") dismissBootScreen();
  }, [state]);

  // The canvas can be swapped for a blank page while in tray mode: confirm each (re)load so it is revealed
  useEffect(() => {
    void tauriApi.canvasReady();
  }, []);

  useEffect(() => {
    const onManualCheck = async () => {
      const result = await checkForUpdate(30000);
      if (result === "store") notify("Updates are managed automatically by the Microsoft Store.");
      else if (result === "none") notify("You are on the latest version.");
      else if (result === "unsupported") notify("A newer DoIT is out, but there is no update package for this system yet.");
      else if (result === "error") notify("Could not reach the update server. Try again in a moment.");
    };
    const onShowReleaseLog = () => setShowReleaseModal(true);
    window.addEventListener("doit:check-updates", onManualCheck);
    window.addEventListener("doit:show-release-log", onShowReleaseLog);
    return () => {
      window.removeEventListener("doit:check-updates", onManualCheck);
      window.removeEventListener("doit:show-release-log", onShowReleaseLog);
    };
  }, [checkForUpdate, notify]);

  // ---- External files (double-click in Explorer / "Open with DoIT"): opened in place, never copied ----
  const openExternal = useCallback(
    async (path: string) => {
      try {
        const note = await tauriApi.openExternalFile(path);
        setIsSettings(false);
        setShowOverview(false);
        setSheetClosing(false);
        setOpenNote({ note, origin: originFromCanvas() });
      } catch (err: any) {
        notify(typeof err === "string" ? err : err?.message || "Could not open that file.");
      }
    },
    [notify, originFromCanvas],
  );

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    void import("@tauri-apps/api/event").then(({ listen }) =>
      listen<string>("open-external-file", (event) => {
        void openExternal(event.payload);
      }).then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      }),
    ).catch(() => undefined);
    // Taking the path consumes it, so open it even if this effect was already cleaned up
    // (StrictMode's dev double-mount): the re-run would only get null.
    void tauriApi.takeLaunchFile().then((path) => {
      if (path) void openExternal(path);
    });
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [openExternal]);

  useEffect(() => {
    const handleResize = () => {
      setIsVerticalScreen(window.innerHeight > window.innerWidth);
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  const openTile = useCallback((note: NoteItem, rect: DOMRect, maximize = false) => {
    setIsNoteMaximized(maximize);
    setSheetClosing(false);
    setOpenNote({ note, origin: rect });
  }, []);

  const clearPanelViews = useCallback(() => {
    setIsSettings(false);
    setShowSettled(false);
    setShowOverview(false);
    setShowTrash(false);
  }, []);

  const newNote = useCallback(
    (shelf?: string, template?: NoteTemplate) => {
      const target = shelf ?? active ?? shelves.find((s) => s.toLowerCase() !== "uncategorized") ?? shelves[0] ?? "Uncategorized";
      const created = template
        ? workspace.createFromTemplate(
            target,
            template.content,
            template.id === "daily-plan" ? dailyNoteTitle() : "",
          )
        : create(target);
      clearPanelViews();
      setActiveTag(null);
      setIsNoteMaximized(false);
      setSheetClosing(false);
      setOpenNote({ note: created, origin: originFromCanvas() });
      if (shelf) setActive(shelf);
    },
    [active, clearPanelViews, create, shelves, originFromCanvas, workspace],
  );

  const openToday = useCallback(async () => {
    const note = await workspace.openOrCreateDailyNote();
    clearPanelViews();
    setActiveTag(null);
    setIsNoteMaximized(false);
    setSheetClosing(false);
    setOpenNote({ note, origin: originFromCanvas() });
  }, [clearPanelViews, originFromCanvas, workspace]);

  /** The modern design asks which shelf a new note goes on; a given shelf, or the classic design, creates it directly. */
  const requestNewNote = useCallback(
    (shelf?: string) => {
      clearPanelViews();
      if (!shelf && isModern) setModernDialog("new-note");
      else newNote(shelf);
    },
    [clearPanelViews, newNote],
  );

  const closeSheet = useCallback(() => {
    setIsNoteMaximized(false);
    const id = openNote?.note.id;
    setSheetClosing(false);
    setOpenNote(null);
    if (!id) return;
    requestAnimationFrame(() => {
      const tile = document.querySelector<HTMLElement>(`[data-note-id="${id}"]`);
      tile?.focus({ preventScroll: true });
    });
  }, [openNote]);

  const commitSheet = useCallback(
    (next: NoteItem) => {
      // External files are written only by the explicit Save button, never by autosave
      if (next.source_path) {
        setOpenNote((prev) => (prev && prev.note.id === next.id ? { ...prev, note: next } : prev));
        return;
      }
      patch(next);
      setOpenNote((prev) => (prev && prev.note.id === next.id ? { ...prev, note: next } : prev));
    },
    [patch],
  );

  const deleteNote = useCallback(
    (note: NoteItem) => {
      remove(note.id);
      setIsNoteMaximized(false);
      setSheetClosing(false);
      setOpenNote(null);
      deletedRef.current = [...deletedRef.current, note];
      const count = deletedRef.current.length;
      notify(count > 1 ? `${count} notes deleted.` : "Note deleted.", () => {
        deletedRef.current.forEach((entry) => restore(entry));
        deletedRef.current = [];
      });
    },
    [remove, restore, notify],
  );

  /** Saves a note that was just settled or brought back, with a way to change your mind. */
  const applySettled = useCallback(
    (next: NoteItem) => {
      patch(next, true);
      notify(next.is_settled ? "Settled. Search still finds it." : "Back on its shelf.", () =>
        patch({ ...next, is_settled: !next.is_settled }, true),
      );
    },
    [patch, notify],
  );
  const toggleSettled = useCallback((note: NoteItem) => applySettled({ ...note, is_settled: !note.is_settled }), [applySettled]);

  const toggleItem = useCallback(
    (note: NoteItem, itemId: string) => {
      patch({
        ...note,
        content: note.content.map((item) =>
          item.id === itemId ? { ...item, completed: !item.completed } : item,
        ),
        last_edited: Date.now(),
      });
    },
    [patch],
  );

  const { collapsed, toggleCollapsed: toggleCollapse } = workspace;

  const toggleMini = useCallback(() => {
    void tauriApi.openTrayMode(Boolean(openNote), openNote?.note.id);
  }, [openNote]);

  const handleImportNote = useCallback(async () => {
    try {
      const imported = await workspace.importNoteFile();
      notify(`Imported: ${imported.title || "Untitled"}`);
      setSheetClosing(false);
      setOpenNote({ note: imported, origin: originFromCanvas() });
    } catch (err: any) {
      const msg = typeof err === "string" ? err : err?.message || "";
      if (msg && !msg.toLowerCase().includes("cancelled")) {
        notify(msg);
      }
    }
  }, [workspace, notify, originFromCanvas]);

  const handleScanFolder = useCallback(async () => {
    try {
      const summary = await workspace.pickAndScan();
      notify(`Imported ${summary.imported_count} notes (${summary.total_scanned} scanned)`);
    } catch (err: any) {
      const msg = typeof err === "string" ? err : err?.message || "";
      if (msg && !msg.toLowerCase().includes("cancelled")) {
        notify(msg);
      }
    }
  }, [workspace, notify]);

  const deskNotes = useMemo(() => notes.filter((note) => !note.is_settled), [notes]);
  const settledNotes = useMemo(() => notes.filter((note) => note.is_settled), [notes]);

  const counts = useMemo(() => {
    const map: Record<string, number> = {};
    deskNotes.forEach((note) => {
      const key = note.category || "Uncategorized";
      map[key] = (map[key] ?? 0) + 1;
    });
    return map;
  }, [deskNotes]);
  const workspaceTags = useMemo(() => computeWorkspaceTags(deskNotes, false), [deskNotes]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const shortcut = canvasShortcut(event);
      if (!shortcut || (shortcut === "search" && !isModern)) return;
      event.preventDefault();
      if (shortcut === "new-note") {
        if (isSettings) setIsSettings(false);
        if (!openNote) requestNewNote();
      } else if (shortcut === "daily-note") {
        void openToday();
      } else if (shortcut === "search") {
        setModernDialog((d) => (d === "search" ? null : "search"));
      } else if (shortcut === "import-file") {
        void handleImportNote();
      } else if (shortcut === "dock") {
        toggleMini();
      } else {
        setIsSettings((prev) => {
          const next = !prev;
          if (next) {
            setShowOverview(false);
            setShowTrash(false);
          }
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [requestNewNote, openNote, openToday, toggleMini, isSettings, handleImportNote]);

  /** Modern design: import one file onto `shelf` (made first when `created`), then open it. */
  const importFileInto = useCallback(
    async (shelf: string, created: boolean) => {
      setModernDialog(null);
      try {
        const imported = await workspace.importNoteFile();
        if (created) await createCategory(shelf);
        if (imported.category !== shelf) await moveCategory(imported.id, shelf);
        notify(`Imported “${imported.title || "Untitled"}” into ${shelf}.`);
        setIsSettings(false);
        setShowSettled(false);
        setShowOverview(false);
        setSheetClosing(false);
        setOpenNote({ note: { ...imported, category: shelf }, origin: originFromCanvas() });
      } catch (err: any) {
        const msg = typeof err === "string" ? err : err?.message || "";
        if (msg && !msg.toLowerCase().includes("cancelled")) notify(msg);
      }
    },
    [workspace, createCategory, moveCategory, notify, originFromCanvas],
  );

  /** Modern design: import a folder as a shelf, named `name` or after the folder. */
  const importFolderShelf = useCallback(
    async (name: string, icon: string | null) => {
      setModernDialog(null);
      try {
        const result = await workspace.importFolderAsShelf(name || undefined);
        setCategoryIcon(result.shelf, icon ?? suggestShelfIcon(result.shelf));
        setIsSettings(false);
        setShowSettled(false);
        setShowOverview(false);
        setActive(result.shelf);
        const n = result.imported_count;
        notify(`Imported ${n} note${n === 1 ? "" : "s"} into ${result.shelf}.`);
      } catch (err: any) {
        const msg = typeof err === "string" ? err : err?.message || "";
        if (msg && !msg.toLowerCase().includes("cancelled")) notify(msg);
      }
    },
    [workspace, notify],
  );

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const openFresh = openNote ? notes.find((note) => note.id === openNote.note.id) ?? openNote.note : null;

  useEffect(() => {
    workspace.setActiveNoteId(openFresh?.id ?? null);
  }, [openFresh?.id, workspace]);

  // Gentle once-per-day launch reminder when tasks are due today or overdue
  useEffect(() => {
    if (state !== "ready" || dueReminderChecked.current) return;
    dueReminderChecked.current = true;
    const todayKey = toLocalDateKey();
    try {
      if (localStorage.getItem("doit.due_reminder_day") === todayKey) return;
    } catch {}
    void tauriApi.getSettings().then((s) => {
      if (s.due_reminders === false) return;
      const summary = computeWorkspaceOverview(notes, shelves);
      if (summary.overdueTaskCount === 0 && summary.todayTaskCount === 0) return;
      try {
        localStorage.setItem("doit.due_reminder_day", todayKey);
      } catch {}
      const parts: string[] = [];
      if (summary.todayTaskCount > 0) parts.push(`${summary.todayTaskCount} due today`);
      if (summary.overdueTaskCount > 0) parts.push(`${summary.overdueTaskCount} overdue`);
      notify(
        `Tasks: ${parts.join(" · ")}`,
        () => {
          clearPanelViews();
          setShowOverview(true);
        },
        "View",
      );
    });
  }, [clearPanelViews, notes, notify, shelves, state]);

  const jumpToTag = useCallback(
    (tag: string) => {
      clearPanelViews();
      setActive(null);
      setIsNoteMaximized(false);
      setActiveTag(tag);
    },
    [clearPanelViews],
  );

  const toggleTagFilter = useCallback(
    (tag: string | null) => {
      clearPanelViews();
      setIsNoteMaximized(false);
      setActive(null);
      setActiveTag((cur) => (tag && cur === tag ? null : tag));
    },
    [clearPanelViews],
  );

  return (
    <div data-theme={themeMode} className="chassis flex h-full w-full overflow-hidden">
      {!mini && isModern && (
        <ModernSidebar
          shelves={shelves}
          counts={counts}
          total={deskNotes.length}
          active={active}
          tags={workspaceTags}
          activeTag={activeTag}
          isSettings={isSettings}
          open={railOpen}
          settledCount={settledNotes.length}
          settledOpen={showSettled}
          overviewOpen={showOverview}
          trashOpen={showTrash}
          trashCount={workspace.trashItems.length}
          onToday={() => void openToday()}
          onOpenSettled={() => {
            clearPanelViews();
            setActiveTag(null);
            setShowSettled(true);
          }}
          onOpenOverview={() => {
            clearPanelViews();
            setShowOverview(true);
          }}
          onOpenTrash={() => {
            clearPanelViews();
            void workspace.reloadTrash();
            setShowTrash(true);
          }}
          onSelect={(shelf) => {
            clearPanelViews();
            setActiveTag(null);
            setActive(shelf);
          }}
          onSelectTag={toggleTagFilter}
          onNewNote={() => requestNewNote()}
          onNewShelf={() => setModernDialog("new-shelf")}
          onReorderShelves={workspace.reorderShelves}
          onOpenSettings={() =>
            setIsSettings((v) => {
              const next = !v;
              if (next) {
                setShowOverview(false);
                setShowTrash(false);
              }
              return next;
            })
          }
          onShelfMenu={(event, shelf) => {
            const r = (event.currentTarget as HTMLElement).getBoundingClientRect();
            setCategoryMenu({ x: event.clientX || r.right, y: event.clientY || r.bottom, shelf });
          }}
        />
      )}
      {!mini && !isModern && (
        <Sidebar
          shelves={shelves}
          counts={counts}
          total={deskNotes.length}
          active={isSettings ? "SETTINGS" : showOverview ? "OVERVIEW" : active}
          tags={workspaceTags}
          activeTag={activeTag}
          onSelect={(shelf) => {
            clearPanelViews();
            setActiveTag(null);
            setActive(shelf);
          }}
          onSelectTag={toggleTagFilter}
          onNew={() => {
            clearPanelViews();
            setActiveTag(null);
            newNote();
          }}
          onNewCategory={(name) => {
            void createCategory(name);
            clearPanelViews();
            setActiveTag(null);
            setActive(name);
          }}
          open={railOpen}
          onToggle={() => setRailOpen((prev) => !prev)}
          onToday={() => void openToday()}
          onOpenOverview={() => {
            const next = !showOverview;
            clearPanelViews();
            setShowOverview(next);
          }}
          isOverview={showOverview}
          onOpenTrash={() => {
            const next = !showTrash;
            clearPanelViews();
            if (next) void workspace.reloadTrash();
            setShowTrash(next);
          }}
          isTrash={showTrash}
          trashCount={workspace.trashItems.length}
          onOpenSettings={() =>
            setIsSettings((v) => {
              const next = !v;
              if (next) {
                setShowOverview(false);
                setShowTrash(false);
              }
              return next;
            })
          }
          isSettings={isSettings}
          onDeleteCategory={(cat) => void deleteCategory(cat)}
          onCategoryContextMenu={(event, shelf) => setCategoryMenu({ x: event.clientX, y: event.clientY, shelf })}
          onOpenIconPicker={(shelf) => setIconPickerShelf(shelf)}
          onImportFile={handleImportNote}
          onScanFolder={handleScanFolder}
        />
      )}

      <div className="flex flex-1 flex-col min-w-0 h-full overflow-hidden">
        <TitleBar
          query={query}
          onQuery={setQuery}
          mini={mini}
          onToggleMini={toggleMini}
          onOpenSettings={() =>
            setIsSettings((v) => {
              const next = !v;
              if (next) {
                setShowOverview(false);
                setShowTrash(false);
              }
              return next;
            })
          }
          isSettings={isSettings}
          sidebarOpen={railOpen}
          onToggleSidebar={() => setRailOpen((prev) => !prev)}
          onOpenSearch={() => setModernDialog("search")}
        />

        {(() => {
          const isVerticalMode = isVerticalScreen || window.innerWidth < 640;
          const isMaxClosing = sheetClosing && isNoteMaximized;

          return (
            <div className={cx("relative min-h-0 flex-1 px-3 pb-3", isVerticalMode ? "flex flex-col" : "flex")}>
              <main
                ref={canvasRef}
                style={{
                  contain: "layout paint",
                  flex: isNoteMaximized && !isMaxClosing ? "0 0 0px" : "1 1 0%",
                  width: isNoteMaximized && !isMaxClosing ? 0 : "100%",
                  minWidth: 0,
                  opacity: isNoteMaximized && !isMaxClosing ? 0 : 1,
                  pointerEvents: isNoteMaximized && !isMaxClosing ? "none" : "auto",
                  transition: "opacity 200ms ease-out",
                }}
                className="relative min-w-0 min-h-0 overflow-hidden w-full h-full"
              >
                <div aria-hidden="true" className="lightscape" />
                <div className="relative z-10 h-full">
                {isSettings ? (
                  <div className="scroll relative h-full overflow-y-scroll" style={{ scrollbarGutter: "stable" }}>
                    {isModern ? (
                      <ModernSettings onBack={() => setIsSettings(false)} onStoragePathChanged={() => void workspace.reload()} />
                    ) : (
                      <SettingsPanel
                        onBack={() => setIsSettings(false)}
                        onStoragePathChanged={() => void workspace.reload()}
                        onThemeChanged={(mode) => setThemeMode(mode)}
                      />
                    )}
                  </div>
                ) : state === "error" ? (
                  <div className="flex h-full flex-col items-start justify-center px-10">
                    <p className="text-[20px] tracking-[-0.02em] text-ink-2">The workspace did not open.</p>
                    <p className="mt-2 max-w-[46ch] text-[12.5px] leading-relaxed text-ink-4">
                      The local store could not be read. Nothing has been written over it.
                    </p>
                    <button type="button" onClick={() => void workspace.reload()} className="btn mt-5">
                      Try again
                    </button>
                  </div>
                ) : showOverview ? (
                  <div className="scroll relative h-full overflow-y-scroll" style={{ scrollbarGutter: "stable" }}>
                    <OverviewPanel
                      notes={notes}
                      shelves={shelves}
                      activityLog={workspace.activityLog}
                      trashCount={workspace.trashItems.length}
                      onBack={() => setShowOverview(false)}
                      onOpenNote={(note) => openTile(note, originFromCanvas())}
                      onSelectShelf={(shelf) => {
                        clearPanelViews();
                        setActiveTag(null);
                        setActive(shelf);
                      }}
                      onSelectTag={jumpToTag}
                      onOpenSettled={
                        isModern
                          ? () => {
                              clearPanelViews();
                              setActiveTag(null);
                              setShowSettled(true);
                            }
                          : undefined
                      }
                      onOpenTrash={() => {
                        clearPanelViews();
                        void workspace.reloadTrash();
                        setShowTrash(true);
                      }}
                      onToggleTask={toggleItem}
                      onQuickAddTask={(text, targetNoteId, dueDate) => {
                        const updated = workspace.quickAddTask(text, targetNoteId, dueDate);
                        if (updated) notify(`Added task to “${cleanText(updated.title) || "Untitled"}”.`);
                      }}
                      onSettleNote={toggleSettled}
                      onDeleteNote={deleteNote}
                      onToday={() => void openToday()}
                      onNewNote={() => requestNewNote()}
                    />
                  </div>
                ) : showTrash ? (
                  <div className="scroll relative h-full overflow-y-scroll" style={{ scrollbarGutter: "stable" }}>
                    <TrashPanel
                      items={workspace.trashItems}
                      onBack={() => setShowTrash(false)}
                      onRestore={(trashId) => {
                        void workspace.restoreFromTrash(trashId).then((restored) => {
                          notify(`Restored “${cleanText(restored.title) || "Untitled"}”.`);
                        });
                      }}
                      onDeleteForever={(trashId) => void workspace.permanentlyDeleteTrash(trashId)}
                      onEmptyTrash={() => void workspace.emptyTrash().then(() => notify("Trash emptied."))}
                    />
                  </div>
                ) : (
                  <BentoCanvas
                    notes={showSettled ? settledNotes : deskNotes}
                    shelves={shelves}
                    active={showSettled || activeTag ? null : active}
                    settledView={showSettled}
                    activeTag={activeTag}
                    onSelectTag={toggleTagFilter}
                    onToggleSettled={isModern ? toggleSettled : undefined}
                    query={isModern ? "" : query}
                    loading={state === "loading"}
                    locked={false}
                    collapsed={showSettled ? NOTHING_COLLAPSED : collapsed}
                    onToggleCollapse={toggleCollapse}
                    onOpen={openTile}
                    onNewNote={requestNewNote}
                    onNewCategory={(name) => {
                      void createCategory(name);
                      setActive(name);
                    }}
                    onToggleItem={toggleItem}
                    onMoveCategory={(id, shelf) => void moveCategory(id, shelf)}
                    onCopyToShelf={
                      isModern
                        ? (note, shelf) => {
                            workspace.copyNote(note, shelf);
                            notify(`Copied to ${shelf}.`);
                          }
                        : undefined
                    }
                    onDeleteCategory={(cat) => void deleteCategory(cat)}
                    onCategoryContextMenu={(event, shelf) => setCategoryMenu({ x: event.clientX, y: event.clientY, shelf })}
                    onOpenIconPicker={(shelf) => setIconPickerShelf(shelf)}
                    onReorderNotes={(shelf, activeId, overId) => reorderNote(shelf, activeId, overId)}
                    onContextMenu={(event, note) => setContextMenu({ x: event.clientX, y: event.clientY, note })}
                  />
                )}
                </div>
              </main>

              {/* Sliding editor drawer: reserves space so the dashboard stays visible + interactive */}
              <aside
                data-slot="sheet-dock"
                className={cx(
                  isMaxClosing
                    ? "absolute top-0 bottom-3 left-3 right-3 z-30 min-h-0 min-w-0 overflow-hidden pointer-events-none"
                    : isNoteMaximized
                      ? "relative min-h-0 min-w-0 overflow-hidden shrink-0 flex-1 w-full h-full"
                      : "relative min-h-0 min-w-0 overflow-hidden shrink-0",
                )}
                style={{
                  width: isMaxClosing
                    ? undefined
                    : isNoteMaximized
                      ? "100%"
                      : isVerticalMode
                        ? "100%"
                        : openFresh && openNote && !sheetClosing
                          ? drawerWidth
                          : 0,
                  height: isMaxClosing
                    ? undefined
                    : isNoteMaximized
                      ? "100%"
                      : isVerticalMode
                        ? openFresh && openNote && !sheetClosing
                          ? "54vh"
                          : 0
                        : "100%",
                  marginLeft: !isVerticalMode && !isNoteMaximized && !isMaxClosing && openFresh && openNote && !sheetClosing ? 12 : 0,
                  marginTop: isVerticalMode && !isNoteMaximized && !isMaxClosing && openFresh && openNote && !sheetClosing ? 12 : 0,
                  transition: isResizingSheet || isMaxClosing
                    ? "none"
                    : sheetClosing
                      ? isVerticalMode
                        ? "height 240ms cubic-bezier(0.22, 1, 0.36, 1), margin-top 240ms cubic-bezier(0.22, 1, 0.36, 1)"
                        : "width 240ms cubic-bezier(0.22, 1, 0.36, 1), margin-left 240ms cubic-bezier(0.22, 1, 0.36, 1)"
                      : isVerticalMode
                        ? "height 300ms cubic-bezier(0.22, 1, 0.36, 1), margin-top 300ms cubic-bezier(0.22, 1, 0.36, 1)"
                        : "width 300ms cubic-bezier(0.22, 1, 0.36, 1), margin-left 300ms cubic-bezier(0.22, 1, 0.36, 1)",
                }}
              >
                {openFresh && openNote && (
                  <NoteSheet
                    key={openFresh.id}
                    note={openFresh}
                    allNotes={notes}
                    origin={openNote.origin}
                    canvas={canvasRef.current}
                    shelves={shelves}
                    syncVersion={workspace.syncVersions[openFresh.id] ?? 0}
                    externalConflict={workspace.externalConflicts[openFresh.id] ?? null}
                    onResolveConflict={(action) => {
                      const next = workspace.resolveExternalConflict(openFresh.id, action);
                      if (next && (action === "reload" || action === "copy")) {
                        setOpenNote((prev) => (prev ? { ...prev, note: next } : prev));
                      }
                    }}
                    onCarryOverTasks={(priorId, todayId, tasksList, mode) => {
                      const next = workspace.carryOverTasks(priorId, todayId, tasksList, mode);
                      if (next) {
                        setOpenNote((prev) => (prev ? { ...prev, note: next } : prev));
                        notify(mode === "move" ? "Moved tasks to today's note." : "Copied tasks to today's note.");
                      }
                    }}
                    onSelectTag={jumpToTag}
                    onSaveAsTemplate={(name, content) => {
                      void workspace.saveUserTemplate(name, content).then((saved) => {
                        notify(`Saved template “${saved.name}”.`);
                      });
                    }}
                    instant={wasSheetOpen.current}
                    width={isNoteMaximized || isVerticalMode ? undefined : drawerWidth}
                    onResizeWidth={setDrawerWidth}
                    onResizeStateChange={setIsResizingSheet}
                    isMaximized={isNoteMaximized}
                    onToggleMaximize={() => setIsNoteMaximized((v) => !v)}
                    isBottomMode={isVerticalMode}
                    onClosing={() => setSheetClosing(true)}
                    onCommit={commitSheet}
                    onClose={closeSheet}
                    onDelete={deleteNote}
                    onSettledChange={isModern ? applySettled : undefined}
                  />
                )}
              </aside>
            </div>
          );
        })()}
      </div>

      {contextMenu && isModern && (
        <ModernNoteMenu
          x={contextMenu.x}
          y={contextMenu.y}
          settled={!!contextMenu.note.is_settled}
          onClose={() => setContextMenu(null)}
          onOpen={() => openTile(contextMenu.note, originFromCanvas())}
          onOpenFull={() => openTile(contextMenu.note, originFromCanvas(), true)}
          onToggleSettled={contextMenu.note.source_path ? undefined : () => toggleSettled(contextMenu.note)}
          onMove={() => setShelfAction({ kind: "move", note: contextMenu.note })}
          onCopy={() => setShelfAction({ kind: "copy", note: contextMenu.note })}
          onCopyText={() => {
            navigator.clipboard.writeText(contentToMarkdown(contextMenu.note.content)).then(
              () => notify("Copied the note's text."),
              () => notify("Could not copy that note."),
            );
          }}
          onDelete={() => {
            const note = contextMenu.note;
            deleteNote(note);
          }}
        />
      )}
      {isModern && shelfAction && (
        <ModernShelfPicker
          label={shelfAction.kind === "move" ? "Move note" : "Copy note"}
          placeholder={`${shelfAction.kind === "move" ? "Move" : "Copy"} “${cleanText(shelfAction.note.title) || "Untitled"}” to…`}
          icon={shelfAction.kind === "move" ? <FolderInput size={17} /> : <Copy size={17} />}
          enterLabel={shelfAction.kind}
          shelves={shelves}
          current={active}
          exclude={shelfAction.kind === "move" ? shelfAction.note.category || "Uncategorized" : undefined}
          onClose={() => setShelfAction(null)}
          onPick={({ shelf, created }) => {
            const { kind, note } = shelfAction;
            setShelfAction(null);
            void (async () => {
              if (created) await createCategory(shelf);
              if (kind === "move") {
                await moveCategory(note.id, shelf);
                notify(`Moved to ${shelf}.`);
              } else {
                workspace.copyNote(note, shelf);
                notify(`Copied to ${shelf}.`);
              }
            })();
          }}
        />
      )}
      {contextMenu && !isModern && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          note={contextMenu.note}
          shelves={shelves}
          onClose={() => setContextMenu(null)}
          onDelete={(id) => {
            setContextMenu(null);
            const note = notes.find((n) => n.id === id) || contextMenu.note;
            deleteNote(note);
          }}
          onMoveCategory={(id, shelf) => {
            setContextMenu(null);
            void moveCategory(id, shelf);
          }}
        />
      )}

      {categoryMenu && (
        <CategoryMenu
          x={categoryMenu.x}
          y={categoryMenu.y}
          shelf={categoryMenu.shelf}
          onClose={() => setCategoryMenu(null)}
          onOpenIconPicker={(shelf) => setIconPickerShelf(shelf)}
          onDelete={(shelf) => {
            setCategoryMenu(null);
            void deleteCategory(shelf);
          }}
          onRename={async (shelf, newName) => {
            const err = await renameCategory(shelf, newName);
            if (!err) {
              setActive((cur) => (cur === shelf ? newName : cur));
            }
            return err;
          }}
        />
      )}

      {iconPickerShelf && isModern && (
        <ModernShelfDialog
          shelf={iconPickerShelf}
          onClose={() => setIconPickerShelf(null)}
          onRename={async (shelf, newName) => {
            const err = await renameCategory(shelf, newName);
            if (!err && active === shelf) setActive(newName);
            return err;
          }}
          onDelete={(shelf) => {
            setIconPickerShelf(null);
            void deleteCategory(shelf);
          }}
        />
      )}
      {iconPickerShelf && !isModern && (
        <IconPickerModal
          shelf={iconPickerShelf}
          accent={accentFor(iconPickerShelf, shelves)}
          onClose={() => setIconPickerShelf(null)}
          onRename={async (shelf, newName) => {
            const err = await workspace.renameCategory(shelf, newName);
            if (err) return err;
            if (active === shelf) setActive(newName);
            return null;
          }}
          onDelete={(shelf) => {
            setIconPickerShelf(null);
            void deleteCategory(shelf);
          }}
        />
      )}

      {toast && (
        <div
          key={toast.id}
          className="pointer-events-none fixed inset-x-0 bottom-5 z-[90] flex justify-center"
        >
          <div className="glass pointer-events-auto relative flex h-11 items-center gap-3 overflow-hidden rounded-full pl-4 pr-1.5">
            <span className="text-[12px] text-ink-2">{toast.message}</span>
            {toast.undo && (
              <button
                type="button"
                onClick={() => {
                  toast.undo?.();
                  dismissToast();
                }}
                className="h-7 rounded-full bg-white/[0.1] px-2.5 text-[11.5px] font-medium text-ink-1 transition-colors hover:bg-white/[0.16]"
              >
                {toast.actionLabel ?? "Undo"}
              </button>
            )}
            <button
              type="button"
              onClick={dismissToast}
              aria-label="Dismiss"
              className="icon-btn !size-7"
            >
              <X size={12} />
            </button>
            <span
              className="absolute bottom-0 left-0 h-[1.5px] w-full origin-left bg-white/35"
              style={{ animation: "toast-life 6.2s linear forwards" }}
            />
          </div>
        </div>
      )}

      {isModern && modernDialog === "search" && (
        <ModernSpotlight
          notes={notes}
          shelves={shelves}
          onClose={() => setModernDialog(null)}
          onOpenNote={(note) => {
            clearPanelViews();
            openTile(note, originFromCanvas());
          }}
          onOpenShelf={(shelf) => {
            clearPanelViews();
            setActiveTag(null);
            setActive(shelf);
          }}
          onSelectTag={jumpToTag}
          onToday={() => void openToday()}
          onOpenTrash={() => {
            clearPanelViews();
            void workspace.reloadTrash();
            setShowTrash(true);
          }}
          onNewNote={() => setModernDialog("new-note")}
          onNewShelf={() => setModernDialog("new-shelf")}
          onOverview={() => {
            clearPanelViews();
            setShowOverview(true);
          }}
          onSettings={() => {
            clearPanelViews();
            setIsSettings(true);
          }}
          onDock={toggleMini}
        />
      )}
      {isModern && modernDialog === "new-note" && (
        <ModernNewNoteDialog
          shelves={shelves}
          current={active}
          userTemplates={workspace.userTemplates}
          onDeleteTemplate={(id) => void workspace.deleteUserTemplate(id)}
          onClose={() => setModernDialog(null)}
          onCreate={(shelf, created, template) => {
            setModernDialog(null);
            void (async () => {
              if (created) await createCategory(shelf);
              newNote(shelf, template);
            })();
          }}
          onImportFile={(shelf, created) => void importFileInto(shelf, created)}
        />
      )}
      {isModern && modernDialog === "new-shelf" && (
        <ModernNewShelfDialog
          shelves={shelves}
          onClose={() => setModernDialog(null)}
          onCreate={(name, icon) => {
            setModernDialog(null);
            setIsSettings(false);
            setShowSettled(false);
            setShowOverview(false);
            setCategoryIcon(name, icon);
            void createCategory(name);
            setActive(name);
          }}
          onImportFolder={(name, icon) => void importFolderShelf(name, icon)}
        />
      )}

      {availableUpdate && <UpdateModal info={availableUpdate} />}
      {showReleaseModal && <ReleaseLogModal onClose={handleCloseReleaseModal} />}
    </div>
  );
}
