import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import {
  CopyIcon as Copy,
  ArrowSquareInIcon as FolderInput,
  XIcon as X,
} from "@phosphor-icons/react";
import type { NoteItem } from "./api/tauriBridge";
import { tauriApi } from "./api/tauriBridge";
import { BentoCanvas } from "./components/BentoCanvas";
import { BoardView } from "./components/BoardView";
import type { CanvasLayout } from "./components/LayoutToggle";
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
import { ReleaseLogModal } from "./components/ReleaseLogModal";
import { useAppUpdate, type Notify } from "./hooks/useAppUpdate";
import { useCanvasFlip } from "./hooks/useCanvasFlip";
import { useStableHandlers } from "./hooks/useStableHandlers";
import { useWorkspace } from "./hooks/useWorkspace";
import { dismissBootScreen } from "./lib/bootScreen";
import { adjacentLane, canMoveToLane, laneIdOf, laneName, laneOf, type BoardLane, type Lane } from "./lib/boardLanes";
import { readDrawerWidth, saveDrawerWidth, type DrawerLayout } from "./lib/drawerWidth";
import { useLanes } from "./hooks/useLanes";
import { toLocalDateKey } from "./lib/taskDates";
import { computeWorkspaceTags } from "./lib/tags";
import { dailyNoteTitle, type NoteTemplate } from "./lib/templates";
import { computeWorkspaceOverview } from "./lib/workspaceOverview";
import { APP_VERSION } from "./lib/version";
import { accentFor, cleanText, cx } from "./lib/text";
import { applyPerformanceProfile, applyThemeSettings, isLinux, isModern } from "./platform";
import { ModernSettings } from "./platform/modern/ModernSettings";
import { ModernShelfDialog } from "./platform/modern/ModernShelfDialog";
import { ModernSidebar } from "./platform/modern/ModernSidebar";
import { ModernSpotlight } from "./platform/modern/ModernSpotlight";
import { ModernNewNoteDialog } from "./platform/modern/ModernNewNoteDialog";
import { ModernNewShelfDialog } from "./platform/modern/ModernNewShelfDialog";
import { ModernNoteMenu } from "./platform/modern/ModernNoteMenu";
import { ModernConfirm } from "./platform/modern/ModernConfirm";
import { ModernShelfPicker } from "./platform/modern/ModernShelfPicker";

interface OpenNote {
  note: NoteItem;
  origin: DOMRect;
}

interface Toast {
  id: number;
  message: string;
  action?: Parameters<Notify>[1];
}

/** The Settled view shows every note whatever the shelves' collapsed state. */
const NOTHING_COLLAPSED: Record<string, boolean> = {};

export const CURRENT_VERSION = APP_VERSION;

export default function App() {
  const notifyRef = useRef<Notify | null>(null);
  const workspace = useWorkspace({ onNotify: (msg) => notifyRef.current?.(msg) });
  const { notes, shelves, state, create, patch, remove, restore, moveCategory, deleteCategory, createCategory, renameCategory, reorderNote } = workspace;
  const laneState = useLanes(notes);
  const [laneToDelete, setLaneToDelete] = useState<Lane | null>(null);
  /** The note last moved to a lane by keys or a menu (see BoardView's `keepNoteId`). */
  const [boardKeepId, setBoardKeepId] = useState<string | null>(null);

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
  const [drawerWidth, setDrawerWidth] = useState<number>(() => readDrawerWidth("shelf", window.innerWidth));
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; note: NoteItem } | null>(null);
  const [categoryMenu, setCategoryMenu] = useState<{ x: number; y: number; shelf: string } | null>(null);
  const [iconPickerShelf, setIconPickerShelf] = useState<string | null>(null);
  const [sheetClosing, setSheetClosing] = useState(false);
  const wasSheetOpen = useRef(false);
  const [isSettings, setIsSettings] = useState(false);
  const [canvasLayout, setCanvasLayout] = useState<CanvasLayout>("shelf");
  // The sheet keeps one width on the Board and another By shelf (and in Settled, which lists by shelf).
  const drawerLayout: DrawerLayout = canvasLayout === "board" && !showSettled ? "board" : "shelf";
  const drawerLayoutRef = useRef(drawerLayout);
  drawerLayoutRef.current = drawerLayout;
  useEffect(() => {
    setDrawerWidth(readDrawerWidth(drawerLayout, window.innerWidth));
  }, [drawerLayout]);
  // The page can mount before GTK has given the window its real size, which left the editor drawer
  // sized for a ~850px window. Re-fit the default (a width the user dragged stays) as the window sizes.
  useEffect(() => {
    if (!isLinux) return;
    const fit = () => setDrawerWidth(readDrawerWidth(drawerLayoutRef.current, window.innerWidth));
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  const pendingLaneRef = useRef<BoardLane | null>(null);
  const [mini] = useState(false);
  const [railOpen, setRailOpen] = useState(true);
  const [toast, setToast] = useState<Toast | null>(null);
  const [themeMode, setThemeMode] = useState<"glass" | "monochrome">("glass");
  const toastTimer = useRef(0);
  const deepLinkUsed = useRef(false);

  useEffect(() => {
    void tauriApi.getSettings().then((s) => {
      setMarkdownBaseDir(s.storage_path);
      applyShortcutSettings(s);
      applyThemeSettings(s);
      if (s.theme_mode) {
        setThemeMode(s.theme_mode as "glass" | "monochrome");
        document.documentElement.dataset.theme = s.theme_mode;
      }
      if (s.canvas_layout === "board" || s.canvas_layout === "shelf") {
        setCanvasLayout(s.canvas_layout);
      }
    });
  }, []);


  const dismissToast = useCallback(() => {
    window.clearTimeout(toastTimer.current);
    deletedRef.current = [];
    setToast(null);
  }, []);

  const notify = useCallback<Notify>((message, action) => {
    window.clearTimeout(toastTimer.current);
    setToast({ id: Date.now(), message, action });
    toastTimer.current = window.setTimeout(() => {
      deletedRef.current = [];
      setToast(null);
    }, 6200);
  }, []);
  notifyRef.current = notify;
  const update = useAppUpdate(notify);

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
    if (match) {
      setSheetClosing(false);
      setOpenNote({ note: match, origin: originFromCanvas() });
    }
  }, [notes, openNote, originFromCanvas]);

  useEffect(() => {
    wasSheetOpen.current = Boolean(openNote && !sheetClosing);
  }, [openNote, sheetClosing]);

  useEffect(() => {
    void tauriApi.getDeviceProfile().then((p) => {
      applyPerformanceProfile({
        mode: p.mode,
        detected: p.low_end_detected,
        active: p.low_end_active,
        windowOpaque: p.window_opaque,
      });
    });
  }, []);

  useEffect(() => {
    if (state !== "loading") dismissBootScreen();
  }, [state]);

  // The canvas can be swapped for a blank page while in tray mode: confirm each (re)load so it is revealed
  useEffect(() => {
    void tauriApi.canvasReady();
  }, []);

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

  const updateCanvasLayout = useCallback((next: CanvasLayout) => {
    setCanvasLayout(next);
    // By shelf is the default, stored as no key at all.
    void tauriApi.patchSettings({ canvas_layout: next === "board" ? "board" : null });
  }, []);

  const newNote = useCallback(
    (shelf?: string, template?: NoteTemplate, lane?: BoardLane) => {
      const target = shelf ?? active ?? shelves.find((s) => s.toLowerCase() !== "uncategorized") ?? shelves[0] ?? "Uncategorized";
      const created = template
        ? workspace.createFromTemplate(
            target,
            template.content,
            template.id === "daily-plan" ? dailyNoteTitle() : "",
          )
        : create(target, false, lane);
      if (template && lane && lane !== "todo") {
        void workspace.moveLane(created.id, lane);
      }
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
    (shelf?: string, lane?: BoardLane) => {
      clearPanelViews();
      if (!shelf && isModern) {
        pendingLaneRef.current = lane ?? null;
        setModernDialog("new-note");
      } else {
        pendingLaneRef.current = null;
        newNote(shelf, undefined, lane);
      }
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
      notify(count > 1 ? `${count} notes deleted.` : "Note deleted.", {
        label: "Undo",
        run: () => {
          deletedRef.current.forEach((entry) => restore(entry));
          deletedRef.current = [];
        },
      });
    },
    [remove, restore, notify],
  );

  /** Saves a note that was just settled or brought back, with a way to change your mind. */
  const applySettled = useCallback(
    (next: NoteItem) => {
      patch(next, true);
      notify(next.is_settled ? "Settled. Search still finds it." : "Back on its shelf.", {
        label: "Undo",
        run: () => patch({ ...next, is_settled: !next.is_settled }, true),
      });
    },
    [patch, notify],
  );
  const toggleSettled = useCallback((note: NoteItem) => applySettled({ ...note, is_settled: !note.is_settled }), [applySettled]);

  /** `focusTile` is off when the move came from the open note, which keeps the focus. */
  const moveNoteToLane = useCallback(
    (note: NoteItem, target: BoardLane, announce = false, focusTile = true) => {
      if (!canMoveToLane(note, target)) {
        if (note.format === "txt" && target !== "todo") {
          notify(`“${cleanText(note.title) || "Untitled"}” is a text note, so it stays in To do.`, {
            label: "Open",
            run: () => openTile(note, originFromCanvas()),
          });
        }
        return;
      }
      const previous = laneOf(note);
      void workspace.moveLane(note.id, target === "todo" ? null : target);
      // Drawn on its new lane's first page, however long that lane is, so it can take focus.
      setBoardKeepId(note.id);
      if (announce) {
        notify(target === "todo" ? "Back in To do." : `Moved to ${laneName(laneState.lanes, target)}.`, {
          label: "Undo",
          run: () => void workspace.moveLane(note.id, previous === "todo" ? null : previous),
        });
      }
      if (!focusTile) return;
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(`[data-note-id="${note.id}"]`);
        el?.focus({ preventScroll: true });
        el?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
      });
    },
    [laneState.lanes, notify, openTile, originFromCanvas, workspace],
  );

  const keyMoveLane = useCallback(
    (note: NoteItem, delta: -1 | 1) => {
      const next = adjacentLane(laneState.lanes, laneOf(note), delta);
      if (!next) return;
      moveNoteToLane(note, next, true);
    },
    [laneState.lanes, moveNoteToLane],
  );

  /** Deletes a lane the user made once they confirm: its notes, settled ones too, go back to To do. */
  const deleteLane = useCallback(
    (lane: Lane) => {
      const affected = notes.filter((n) => !n.source_path && laneOf(n) === lane.id);
      affected.forEach((n) => void workspace.moveLane(n.id, null));
      const removed = laneState.remove(lane.id);
      notify(
        affected.length === 0
          ? `Deleted ${lane.name}.`
          : `Deleted ${lane.name}. ${affected.length === 1 ? "Its note is" : `Its ${affected.length} notes are`} back in To do.`,
        {
          label: "Undo",
          run: () => {
            if (removed) laneState.restore(removed);
            affected.forEach((n) => void workspace.moveLane(n.id, lane.id));
          },
        },
      );
    },
    [laneState, notes, notify, workspace],
  );

  const settleAllFromDone = useCallback(
    (doneNotes: NoteItem[]) => {
      if (doneNotes.length === 0) return;
      doneNotes.forEach((n) => patch({ ...n, is_settled: true }, true));
      notify(
        doneNotes.length === 1
          ? "Settled 1 note from Done. Search still finds it."
          : `Settled ${doneNotes.length} notes from Done. Search still finds them.`,
        {
          label: "Undo",
          run: () => doneNotes.forEach((n) => patch({ ...n, is_settled: false }, true)),
        },
      );
    },
    [notify, patch],
  );

  const refuseTextLane = useCallback(
    (note: NoteItem) => {
      notify(`“${cleanText(note.title) || "Untitled"}” is a text note, so it stays in To do.`, {
        label: "Open",
        run: () => openTile(note, originFromCanvas()),
      });
    },
    [notify, openTile, originFromCanvas],
  );

  // Switching an MD note in any lane but To do to Text clears its lane at once and offers Undo.
  const trackedFormats = useRef(new Map<string, { format: string; rawLane?: string }>());
  useEffect(() => {
    for (const n of notes) {
      const prev = trackedFormats.current.get(n.id);
      const curFormat = n.format ?? "md";
      const curLane = curFormat === "txt" ? undefined : n.lane;
      if (prev && prev.format !== "txt" && curFormat === "txt" && prev.rawLane) {
        if (laneIdOf(prev.rawLane) !== "todo") {
          const savedLane = prev.rawLane;
          if (n.lane) {
            void workspace.moveLane(n.id, null);
          }
          notify("Moved to To do: text notes have no lane.", {
            label: "Undo",
            run: () => workspace.restoreMarkdown(n.id, savedLane),
          });
        }
      }
      trackedFormats.current.set(n.id, { format: curFormat, rawLane: curLane });
    }
  }, [notes, notify, patch, workspace]);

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
      notify(`Tasks: ${parts.join(" · ")}`, {
        label: "View",
        run: () => {
          clearPanelViews();
          setShowOverview(true);
        },
      });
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

  // Stable, so the memoized sidebar doesn't render again for every key typed in a note.
  const sidebarHandlers = useStableHandlers({
    onToday: () => void openToday(),
    onOpenSettled: () => {
      clearPanelViews();
      setIsNoteMaximized(false);
      setActiveTag(null);
      setShowSettled(true);
    },
    onOpenOverview: () => {
      clearPanelViews();
      setIsNoteMaximized(false);
      setShowOverview(true);
    },
    onOpenTrash: () => {
      clearPanelViews();
      setIsNoteMaximized(false);
      void workspace.reloadTrash();
      setShowTrash(true);
    },
    onSelect: (shelf: string | null) => {
      clearPanelViews();
      setIsNoteMaximized(false);
      setActiveTag(null);
      setActive(shelf);
    },
    onSelectTag: toggleTagFilter,
    onNewNote: () => requestNewNote(),
    onNewShelf: () => setModernDialog("new-shelf"),
    onReorderShelves: workspace.reorderShelves,
    onOpenSettings: () =>
      setIsSettings((v) => {
        const next = !v;
        if (next) {
          setShowOverview(false);
          setShowTrash(false);
        }
        return next;
      }),
    onShelfMenu: (event: ReactMouseEvent, shelf: string) => {
      const r = (event.currentTarget as HTMLElement).getBoundingClientRect();
      setCategoryMenu({ x: event.clientX || r.right, y: event.clientY || r.bottom, shelf });
    },
  });

  // Stable callbacks so React.memo(OverviewPanel) ignores unrelated App renders.
  const overviewHandlers = useStableHandlers({
    onBack: () => setShowOverview(false),
    onOpenNote: (note: NoteItem) => openTile(note, originFromCanvas()),
    onSelectShelf: (shelf: string | null) => {
      clearPanelViews();
      setIsNoteMaximized(false);
      setActiveTag(null);
      setActive(shelf);
    },
    onSelectTag: jumpToTag,
    onOpenSettled: () => {
      clearPanelViews();
      setIsNoteMaximized(false);
      setActiveTag(null);
      setShowSettled(true);
    },
    onOpenTrash: () => {
      clearPanelViews();
      setIsNoteMaximized(false);
      void workspace.reloadTrash();
      setShowTrash(true);
    },
    onToggleTask: toggleItem,
    onQuickAddTask: (text: string, targetNoteId?: string | null, dueDate?: string | null) => {
      const updated = workspace.quickAddTask(text, targetNoteId, dueDate);
      if (updated) notify(`Added task to “${cleanText(updated.title) || "Untitled"}”.`);
    },
    onSettleNote: toggleSettled,
    onDeleteNote: deleteNote,
    onToday: () => void openToday(),
    onNewNote: () => requestNewNote(),
  });

  const isVerticalMode = isVerticalScreen || window.innerWidth < 640;
  const isMaxClosing = sheetClosing && isNoteMaximized;
  const noteHiddenForSettings = Boolean(isSettings && isNoteMaximized && openFresh && openNote);
  const sheetCoversCanvas = Boolean(isNoteMaximized && !isMaxClosing && !noteHiddenForSettings);
  const isClosingOverlay = Boolean(openFresh && openNote && sheetClosing && !isNoteMaximized);
  const drawerDocked = Boolean(openFresh && openNote && !sheetClosing && !isNoteMaximized);

  useCanvasFlip({
    mainRef: canvasRef,
    open: drawerDocked,
    closing: isClosingOverlay,
    disabled: isVerticalMode || isNoteMaximized,
    layoutKey: `${isSettings ? "settings" : showOverview ? "overview" : showTrash ? "trash" : showSettled ? "settled" : canvasLayout}:${railOpen}:${drawerWidth}:${isResizingSheet}`,
  });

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
          update={update}
          {...sidebarHandlers}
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
            setIsNoteMaximized(false);
            setActiveTag(null);
            setActive(shelf);
          }}
          onSelectTag={toggleTagFilter}
          onNew={() => {
            clearPanelViews();
            setIsNoteMaximized(false);
            setActiveTag(null);
            newNote();
          }}
          onNewCategory={(name) => {
            void createCategory(name);
            clearPanelViews();
            setIsNoteMaximized(false);
            setActiveTag(null);
            setActive(name);
          }}
          open={railOpen}
          onToggle={() => setRailOpen((prev) => !prev)}
          onToday={() => void openToday()}
          onOpenOverview={() => {
            const next = !showOverview;
            clearPanelViews();
            setIsNoteMaximized(false);
            setShowOverview(next);
          }}
          isOverview={showOverview}
          onOpenTrash={() => {
            const next = !showTrash;
            clearPanelViews();
            setIsNoteMaximized(false);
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
          updateStatus={update.state.status}
        />

        {/* The canvas and the open note run to the window's edges; a hairline divides them. */}
        <div className={cx("relative min-h-0 flex-1", isVerticalMode ? "flex flex-col" : "flex")}>
              <main
                ref={canvasRef}
                style={{
                  contain: "layout paint",
                  flex: sheetCoversCanvas ? "0 0 0px" : "1 1 0%",
                  width: sheetCoversCanvas ? 0 : "100%",
                  minWidth: 0,
                  opacity: sheetCoversCanvas ? 0 : 1,
                  pointerEvents: sheetCoversCanvas ? "none" : "auto",
                  transition: "opacity 280ms cubic-bezier(0.32, 0.72, 0, 1)",
                }}
                className="relative min-w-0 min-h-0 overflow-hidden w-full h-full"
              >
                <div aria-hidden="true" className="lightscape" />
                <div className="relative z-10 h-full">
                {isSettings ? (
                  <div className="scroll relative h-full overflow-y-scroll" style={{ scrollbarGutter: "stable", contain: "layout paint", overscrollBehaviorY: "contain" }}>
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
                  <div className="scroll relative h-full overflow-y-scroll" style={{ scrollbarGutter: "stable", contain: "layout paint", overscrollBehaviorY: "contain" }}>
                    <OverviewPanel
                      notes={notes}
                      shelves={shelves}
                      activityLog={workspace.activityLog}
                      trashCount={workspace.trashItems.length}
                      onBack={overviewHandlers.onBack}
                      onOpenNote={overviewHandlers.onOpenNote}
                      onSelectShelf={overviewHandlers.onSelectShelf}
                      onSelectTag={overviewHandlers.onSelectTag}
                      onOpenSettled={isModern ? overviewHandlers.onOpenSettled : undefined}
                      onOpenTrash={overviewHandlers.onOpenTrash}
                      onToggleTask={overviewHandlers.onToggleTask}
                      onQuickAddTask={overviewHandlers.onQuickAddTask}
                      onSettleNote={overviewHandlers.onSettleNote}
                      onDeleteNote={overviewHandlers.onDeleteNote}
                      onToday={overviewHandlers.onToday}
                      onNewNote={overviewHandlers.onNewNote}
                    />
                  </div>
                ) : showTrash ? (
                  <div className="scroll relative h-full overflow-y-scroll" style={{ scrollbarGutter: "stable", contain: "layout paint", overscrollBehaviorY: "contain" }}>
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
                ) : isModern && !showSettled && canvasLayout === "board" ? (
                  <BoardView
                    notes={deskNotes}
                    shelves={shelves}
                    active={activeTag ? null : active}
                    activeTag={activeTag}
                    loading={state === "loading"}
                    openId={openFresh?.id ?? null}
                    onLayoutChange={updateCanvasLayout}
                    onSelectTag={toggleTagFilter}
                    onOpen={openTile}
                    onToggleItem={toggleItem}
                    onContextMenu={(event, note) => {
                      const r = (event.currentTarget as HTMLElement).getBoundingClientRect();
                      setContextMenu({
                        x: event.clientX || r.left + r.width / 2,
                        y: event.clientY || r.top + 32,
                        note,
                      });
                    }}
                    onToggleSettled={toggleSettled}
                    onNewNote={(lane) => requestNewNote(active ?? undefined, lane)}
                    onSettleAll={settleAllFromDone}
                    onMoveLane={moveNoteToLane}
                    onKeyMoveLane={keyMoveLane}
                    onMoveShelf={(note, shelf, copy) => {
                      if (copy) {
                        workspace.copyNote(note, shelf);
                        notify(`Copied to ${shelf}.`);
                      } else {
                        void moveCategory(note.id, shelf);
                      }
                    }}
                    onRefuseText={refuseTextLane}
                    lanes={laneState}
                    onDeleteLane={setLaneToDelete}
                    keepNoteId={boardKeepId}
                  />
                ) : (
                  <BentoCanvas
                    notes={showSettled ? settledNotes : deskNotes}
                    shelves={shelves}
                    active={showSettled || activeTag ? null : active}
                    settledView={showSettled}
                    activeTag={activeTag}
                    onSelectTag={toggleTagFilter}
                    onLayoutChange={isModern && !showSettled ? updateCanvasLayout : undefined}
                    onToggleSettled={isModern ? toggleSettled : undefined}
                    query={isModern ? "" : query}
                    loading={state === "loading"}
                    locked={false}
                    collapsed={showSettled ? NOTHING_COLLAPSED : collapsed}
                    onToggleCollapse={toggleCollapse}
                    onOpen={openTile}
                    onNewNote={(shelf) => requestNewNote(shelf)}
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
                    onContextMenu={(event, note) => {
                      const r = (event.currentTarget as HTMLElement).getBoundingClientRect();
                      setContextMenu({
                        x: event.clientX || r.left + r.width / 2,
                        y: event.clientY || r.top + 32,
                        note,
                      });
                    }}
                  />
                )}
                </div>
              </main>

              {/* Editor drawer: reserves space once in Frame 0 while canvas glides in lockstep via GPU FLIP. */}
              <aside
                data-slot="sheet-dock"
                data-mode={isNoteMaximized || isMaxClosing ? "max" : isVerticalMode ? "below" : "side"}
                hidden={noteHiddenForSettings}
                className={cx(
                  isMaxClosing
                    ? "absolute inset-0 z-30 min-h-0 min-w-0 overflow-hidden pointer-events-none"
                    : isNoteMaximized
                      ? "relative min-h-0 min-w-0 overflow-hidden shrink-0 flex-1 w-full h-full"
                      : isClosingOverlay
                        ? isVerticalMode
                          ? "absolute left-0 right-0 bottom-0 z-30 min-h-0 min-w-0 overflow-hidden pointer-events-none"
                          : "absolute top-0 bottom-0 right-0 z-30 min-h-0 min-w-0 overflow-hidden pointer-events-none"
                        : cx("relative min-h-0 min-w-0 overflow-hidden shrink-0", sheetClosing && "pointer-events-none"),
                )}
                style={{
                  display: noteHiddenForSettings ? "none" : undefined,
                  width: isMaxClosing
                    ? undefined
                    : isNoteMaximized
                      ? "100%"
                      : isClosingOverlay
                        ? isVerticalMode
                          ? undefined
                          : drawerWidth
                        : isVerticalMode
                          ? "100%"
                          : drawerDocked
                            ? drawerWidth
                            : 0,
                  height: isMaxClosing
                    ? undefined
                    : isNoteMaximized
                      ? "100%"
                      : isClosingOverlay
                        ? isVerticalMode
                          ? "54vh"
                          : undefined
                        : isVerticalMode
                          ? drawerDocked
                            ? "54vh"
                            : 0
                          : "100%",
                  transition: "none",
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
                    onResizeCommit={(w) => saveDrawerWidth(drawerLayout, w)}
                    onResizeStateChange={setIsResizingSheet}
                    isMaximized={isNoteMaximized}
                    paused={noteHiddenForSettings}
                    onToggleMaximize={() => setIsNoteMaximized((v) => !v)}
                    isBottomMode={isVerticalMode}
                    onClosing={() => setSheetClosing(true)}
                    onCommit={commitSheet}
                    onClose={closeSheet}
                    onDelete={deleteNote}
                    onSettledChange={isModern ? applySettled : undefined}
                    lanes={canvasLayout === "board" && !showSettled ? laneState.lanes : undefined}
                    onSelectLane={(nextLane) => moveNoteToLane(openFresh, nextLane, true, false)}
                  />
                )}
              </aside>
        </div>
      </div>

      {laneToDelete && (
        <ModernConfirm
          title={`Delete ${laneToDelete.name}?`}
          body={(() => {
            const count = notes.filter((n) => !n.source_path && laneOf(n) === laneToDelete.id).length;
            return count === 0
              ? "It has no notes."
              : `${count === 1 ? "Its note goes" : `Its ${count} notes go`} back to To do, settled ones included.`;
          })()}
          confirmLabel="Delete lane"
          onConfirm={() => {
            deleteLane(laneToDelete);
            setLaneToDelete(null);
          }}
          onCancel={() => setLaneToDelete(null)}
        />
      )}

      {contextMenu && isModern && (
        <ModernNoteMenu
          x={contextMenu.x}
          y={contextMenu.y}
          settled={!!contextMenu.note.is_settled}
          lane={canvasLayout === "board" && !showSettled && !contextMenu.note.source_path ? laneOf(contextMenu.note) : undefined}
          lanes={laneState.lanes}
          isTextNote={contextMenu.note.format === "txt"}
          onSelectLane={
            canvasLayout === "board" && !showSettled && !contextMenu.note.source_path
              ? (nextLane) => moveNoteToLane(contextMenu.note, nextLane, true)
              : undefined
          }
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
            {toast.action && (
              <button
                type="button"
                onClick={() => {
                  toast.action?.run();
                  dismissToast();
                }}
                className="h-7 rounded-full bg-white/[0.1] px-2.5 text-[11.5px] font-medium text-ink-1 transition-colors hover:bg-white/[0.16]"
              >
                {toast.action.label}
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
            setIsNoteMaximized(false);
            setActiveTag(null);
            setActive(shelf);
          }}
          onSelectTag={jumpToTag}
          onToday={() => void openToday()}
          onOpenTrash={() => {
            clearPanelViews();
            setIsNoteMaximized(false);
            void workspace.reloadTrash();
            setShowTrash(true);
          }}
          onNewNote={() => setModernDialog("new-note")}
          onNewShelf={() => setModernDialog("new-shelf")}
          onOverview={() => {
            clearPanelViews();
            setIsNoteMaximized(false);
            setShowOverview(true);
          }}
          onSettings={() => {
            clearPanelViews();
            setIsSettings(true);
          }}
          onDock={toggleMini}
          canvasLayout={canvasLayout}
          onToggleLayout={() => {
            clearPanelViews();
            setIsNoteMaximized(false);
            updateCanvasLayout(canvasLayout === "board" ? "shelf" : "board");
          }}
        />
      )}
      {isModern && modernDialog === "new-note" && (
        <ModernNewNoteDialog
          shelves={shelves}
          current={active}
          userTemplates={workspace.userTemplates}
          onDeleteTemplate={(id) => void workspace.deleteUserTemplate(id)}
          onClose={() => {
            pendingLaneRef.current = null;
            setModernDialog(null);
          }}
          onCreate={(shelf, created, template) => {
            const lane = pendingLaneRef.current ?? undefined;
            pendingLaneRef.current = null;
            setModernDialog(null);
            void (async () => {
              if (created) await createCategory(shelf);
              newNote(shelf, template, lane);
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

      {update.whatsNew && <ReleaseLogModal onClose={update.closeWhatsNew} />}
    </div>
  );
}
