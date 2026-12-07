import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NoteItem } from "../../api/tauriBridge";
import { tauriApi } from "../../api/tauriBridge";
import { useAppUpdate, type Notify } from "../../hooks/useAppUpdate";
import { useCanvasFlip } from "../../hooks/useCanvasFlip";
import { useStableHandlers } from "../../hooks/useStableHandlers";
import { useWorkspace } from "../../hooks/useWorkspace";
import { dismissBootScreen } from "../../lib/bootScreen";
import { contentToMarkdown, setMarkdownBaseDir } from "../../lib/format";
import { applyShortcutSettings, canvasShortcut } from "../../lib/shortcuts";
import { computeWorkspaceTags } from "../../lib/tags";
import { toLocalDateKey } from "../../lib/taskDates";
import { dailyNoteTitle, type NoteTemplate } from "../../lib/templates";
import { computeWorkspaceOverview } from "../../lib/workspaceOverview";
import { cleanText } from "../../lib/text";
import { applyPerformanceProfile, applyThemeSettings, isLinux } from "../../platform";
import { cn } from "@/lib/utils";
import { Btn, Menu, Toast, type MenuItem } from "../ui";
import { NewNoteDialog } from "./NewNoteDialog";
import { NoteGrid } from "./NoteGrid";
import { noteMenuItems } from "./noteMenu";
import { NoteSheet } from "./NoteSheet";
import { Overview } from "./Overview";
import { ReleaseLog } from "./ReleaseLog";
import { Settings } from "./Settings";
import { EditShelfDialog, NewShelfDialog } from "./ShelfDialogs";
import { ShelfIndex, type CanvasView } from "./ShelfIndex";
import { ShelfPicker } from "./ShelfPicker";
import { Spotlight } from "./Spotlight";
import { TopBar } from "./TopBar";
import { Trash } from "./Trash";

interface Toasted {
  id: number;
  message: string;
  action?: Parameters<Notify>[1];
}

/** The settled view shows every note whatever the shelves' collapsed state. */
const NOTHING_COLLAPSED: Record<string, boolean> = {};

/** 360px on compact screens, 420px on larger ones. */
function minDrawerWidth(): number {
  return window.innerWidth <= 1280 ? 360 : 420;
}

function storedDrawerWidth(): number {
  const minW = minDrawerWidth();
  const maxW = Math.max(minW, window.innerWidth - 64 - 480);
  try {
    const parsed = parseInt(localStorage.getItem("doit.drawer_width") ?? "", 10);
    if (parsed >= 300) return Math.max(minW, Math.min(maxW, parsed));
  } catch {
    /* ignore */
  }
  return Math.max(minW, Math.min(660, Math.round(window.innerWidth * 0.42)));
}

const errorText = (err: any) => (typeof err === "string" ? err : err?.message || "");

/** The canvas window: the shelf index, the grid of notes, the editor drawer, and the bars around them. */
export default function Canvas() {
  const workspace = useWorkspace();
  const { notes, shelves, state, create, patch, remove, restore, moveCategory, deleteCategory, createCategory, renameCategory, reorderNote } = workspace;

  const deletedRef = useRef<NoteItem[]>([]);
  const canvasRef = useRef<HTMLElement | null>(null);
  const [view, setView] = useState<CanvasView>({ kind: "shelf", shelf: null });
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const dueReminderChecked = useRef(false);
  const [dialog, setDialog] = useState<null | "search" | "new-note" | "new-shelf">(null);
  const [shelfAction, setShelfAction] = useState<{ kind: "move" | "copy"; note: NoteItem } | null>(null);
  const [openNote, setOpenNote] = useState<NoteItem | null>(null);
  const [isNoteMaximized, setIsNoteMaximized] = useState(false);
  const [isVerticalScreen, setIsVerticalScreen] = useState(() => window.innerHeight > window.innerWidth);
  const [isResizingSheet, setIsResizingSheet] = useState(false);
  const [drawerWidth, setDrawerWidth] = useState<number>(storedDrawerWidth);
  const [noteMenu, setNoteMenu] = useState<{ x: number; y: number; note: NoteItem } | null>(null);
  const [shelfMenu, setShelfMenu] = useState<{ x: number; y: number; shelf: string } | null>(null);
  const [editShelf, setEditShelf] = useState<string | null>(null);
  const [sheetClosing, setSheetClosing] = useState(false);
  const wasSheetOpen = useRef(false);
  const [railOpen, setRailOpen] = useState(true);
  const [toast, setToast] = useState<Toasted | null>(null);
  const toastTimer = useRef(0);
  const deepLinkUsed = useRef(false);

  const active = view.kind === "shelf" ? view.shelf : null;
  const showShelf = (shelf: string | null) => setView({ kind: "shelf", shelf });

  // The page can mount before GTK has given the window its real size: re-fit the default drawer
  // width as the window sizes (a width the user dragged stays).
  useEffect(() => {
    if (!isLinux) return;
    const fit = () => setDrawerWidth(storedDrawerWidth());
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  useEffect(() => {
    void tauriApi.getSettings().then((s) => {
      setMarkdownBaseDir(s.storage_path);
      applyShortcutSettings(s);
      applyThemeSettings(s);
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
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  const update = useAppUpdate(notify);

  const open = useCallback((note: NoteItem, maximize = false) => {
    setIsNoteMaximized(maximize);
    setSheetClosing(false);
    setOpenNote(note);
  }, []);

  // Deep link: ?note=<id> opens a note straight away (handy for previews).
  useEffect(() => {
    if (deepLinkUsed.current || !notes.length || openNote) return;
    deepLinkUsed.current = true;
    const wanted = new URLSearchParams(window.location.search).get("note");
    const match = wanted ? notes.find((note) => note.id === wanted) : undefined;
    if (match) open(match);
  }, [notes, openNote, open]);

  useEffect(() => {
    wasSheetOpen.current = Boolean(openNote && !sheetClosing);
  }, [openNote, sheetClosing]);

  useEffect(() => {
    if (state !== "loading") dismissBootScreen();
  }, [state]);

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

  // The canvas can be swapped for a blank page in the dock: confirm each (re)load so it is revealed.
  useEffect(() => {
    void tauriApi.canvasReady();
  }, []);


  // Files opened from the file manager ("Open with DoIT") are edited in place, never copied.
  const openExternal = useCallback(
    async (path: string) => {
      try {
        const note = await tauriApi.openExternalFile(path);
        if (view.kind === "settings") showShelf(null);
        open(note);
      } catch (err: any) {
        notify(errorText(err) || "Could not open that file.");
      }
    },
    [notify, open, view.kind],
  );

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    void import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<string>("open-external-file", (event) => void openExternal(event.payload)).then((fn) => {
          if (cancelled) fn();
          else unlisten = fn;
        }),
      )
      .catch(() => undefined);
    // Taking the path consumes it, so open it even if this effect was already cleaned up.
    void tauriApi.takeLaunchFile().then((path) => {
      if (path) void openExternal(path);
    });
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [openExternal]);

  useEffect(() => {
    const onResize = () => setIsVerticalScreen(window.innerHeight > window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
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
      setActiveTag(null);
      open(created);
      if (shelf) showShelf(shelf);
    },
    [active, create, shelves, open, workspace],
  );

  const openToday = useCallback(async () => {
    const note = await workspace.openOrCreateDailyNote();
    setActiveTag(null);
    if (view.kind !== "shelf") showShelf(note.category);
    open(note);
  }, [open, view.kind, workspace]);

  const jumpToTag = useCallback((tag: string) => {
    setView({ kind: "shelf", shelf: null });
    setIsNoteMaximized(false);
    setActiveTag(tag);
  }, []);

  const toggleTagFilter = useCallback((tag: string | null) => {
    setView({ kind: "shelf", shelf: null });
    setIsNoteMaximized(false);
    setActiveTag((cur) => (tag && cur === tag ? null : tag));
  }, []);

  /** Without a shelf, ask which one; a given shelf creates the note straight away. */
  const requestNewNote = useCallback(
    (shelf?: string) => {
      if (view.kind !== "shelf") showShelf(active);
      if (!shelf) setDialog("new-note");
      else newNote(shelf);
    },
    [newNote, view.kind, active],
  );

  const closeSheet = useCallback(() => {
    setIsNoteMaximized(false);
    const id = openNote?.id;
    setSheetClosing(false);
    setOpenNote(null);
    if (!id) return;
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-note-id="${id}"]`)?.focus({ preventScroll: true }));
  }, [openNote]);

  const commitSheet = useCallback(
    (next: NoteItem) => {
      // Files opened in place are written only by the Save button, never by autosave.
      if (!next.source_path) patch(next);
      setOpenNote((prev) => (prev && prev.id === next.id ? next : prev));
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
        label: "undo",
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
        label: "undo",
        run: () => patch({ ...next, is_settled: !next.is_settled }, true),
      });
    },
    [patch, notify],
  );
  const toggleSettled = useCallback((note: NoteItem) => applySettled({ ...note, is_settled: !note.is_settled }), [applySettled]);

  const toggleItem = useCallback(
    (note: NoteItem, itemId: string) =>
      patch({ ...note, content: note.content.map((item) => (item.id === itemId ? { ...item, completed: !item.completed } : item)), last_edited: Date.now() }),
    [patch],
  );

  const { collapsed, toggleCollapsed } = workspace;

  const toDock = useCallback(() => void tauriApi.openTrayMode(Boolean(openNote), openNote?.id), [openNote]);

  const importNote = useCallback(async () => {
    try {
      const imported = await workspace.importNoteFile();
      notify(`Imported: ${imported.title || "Untitled"}`);
      open(imported);
    } catch (err: any) {
      const msg = errorText(err);
      if (msg && !msg.toLowerCase().includes("cancelled")) notify(msg);
    }
  }, [workspace, notify, open]);

  /** Imports one file onto `shelf` (made first when `created`), then opens it. */
  const importFileInto = useCallback(
    async (shelf: string, created: boolean) => {
      setDialog(null);
      try {
        const imported = await workspace.importNoteFile();
        if (created) await createCategory(shelf);
        if (imported.category !== shelf) await moveCategory(imported.id, shelf);
        notify(`Imported “${imported.title || "Untitled"}” into ${shelf}.`);
        showShelf(active);
        open({ ...imported, category: shelf });
      } catch (err: any) {
        const msg = errorText(err);
        if (msg && !msg.toLowerCase().includes("cancelled")) notify(msg);
      }
    },
    [workspace, createCategory, moveCategory, notify, open, active],
  );

  /** Imports a folder as a shelf, named `name` or after the folder. */
  const importFolderShelf = useCallback(
    async (name: string, mark: string | null) => {
      setDialog(null);
      try {
        // Unpicked, the mark stays a suggestion from the name and nothing is saved.
        const result = await workspace.importFolderAsShelf(name || undefined, mark);
        showShelf(result.shelf);
        const n = result.imported_count;
        notify(`Imported ${n} note${n === 1 ? "" : "s"} into ${result.shelf}.`);
      } catch (err: any) {
        const msg = errorText(err);
        if (msg && !msg.toLowerCase().includes("cancelled")) notify(msg);
      }
    },
    [workspace, notify],
  );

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
      if (!shortcut) return;
      event.preventDefault();
      if (shortcut === "new-note") {
        if (!openNote) requestNewNote();
      } else if (shortcut === "daily-note") {
        void openToday();
      } else if (shortcut === "search") {
        setDialog((d) => (d === "search" ? null : "search"));
      } else if (shortcut === "import-file") {
        void importNote();
      } else if (shortcut === "dock") {
        toDock();
      } else {
        setView((v) => (v.kind === "settings" ? { kind: "shelf", shelf: null } : { kind: "settings" }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [requestNewNote, openNote, openToday, toDock, importNote]);

  const openFresh = openNote ? (notes.find((note) => note.id === openNote.id) ?? openNote) : null;

  useEffect(() => {
    workspace.setActiveNoteId(openFresh?.id ?? null);
  }, [openFresh?.id, workspace]);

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
        label: "view",
        run: () => setView({ kind: "overview" }),
      });
    });
  }, [notes, notify, shelves, state]);
  const isVertical = isVerticalScreen || window.innerWidth < 640;
  const isMaxClosing = sheetClosing && isNoteMaximized;
  const isClosingOverlay = Boolean(openFresh && sheetClosing && !isNoteMaximized);
  const drawerDocked = Boolean(openFresh && !sheetClosing && !isNoteMaximized);

  useCanvasFlip({
    mainRef: canvasRef,
    open: drawerDocked,
    closing: isClosingOverlay,
    disabled: isVertical || isNoteMaximized,
    layoutKey: `${view.kind}:${railOpen}:${drawerWidth}:${isResizingSheet}`,
  });


  const shelfMenuItems = (shelf: string): MenuItem[] => [
    { key: "open", glyph: "→", label: "open", run: () => showShelf(shelf) },
    { key: "new", glyph: "+", label: "new note here", run: () => newNote(shelf) },
    { key: "edit", glyph: "✎", label: "edit shelf…", run: () => setEditShelf(shelf) },
    { key: "collapse", glyph: collapsed[shelf] ? "▾" : "▸", label: collapsed[shelf] ? "expand" : "collapse", run: () => toggleCollapsed(shelf) },
    {
      key: "delete",
      glyph: "⌫",
      label: "delete shelf",
      danger: true,
      section: " ",
      run: () => {
        if (active === shelf) showShelf(null);
        void deleteCategory(shelf);
      },
    },
  ];

  const openShelfMenu = (event: React.MouseEvent, shelf: string) => {
    const r = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setShelfMenu({ x: event.clientX || r.left, y: event.clientY || r.bottom, shelf });
  };

  // Stable, so the memoized index doesn't render again for every key typed in a note.
  const indexHandlers = useStableHandlers({
    onView: (next: CanvasView) => {
      setActiveTag(null);
      if (next.kind === "trash") void workspace.reloadTrash();
      setView(next);
    },
    onSelectTag: toggleTagFilter,
    onToday: () => void openToday(),
    onNewShelf: () => setDialog("new-shelf"),
    onShelfMenu: openShelfMenu,
    onReorderShelves: workspace.reorderShelves,
  });

  return (
    <div className="tm-shell flex h-full w-full flex-col overflow-hidden">
      <TopBar
        sidebarOpen={railOpen}
        onToggleSidebar={() => setRailOpen((v) => !v)}
        onOpenSearch={() => setDialog("search")}
        onDock={toDock}
        update={update}
      />

      <div className="flex min-h-0 flex-1">
        <ShelfIndex
          shelves={shelves}
          counts={counts}
          total={deskNotes.length}
          settledCount={settledNotes.length}
          trashCount={workspace.trashItems.length}
          tags={workspaceTags}
          activeTag={activeTag}
          view={view}
          open={railOpen}
          {...indexHandlers}
        />

        <div className={cn("relative min-h-0 min-w-0 flex-1", isVertical ? "flex flex-col" : "flex")}>
          <main
            ref={canvasRef}
            style={{
              contain: "layout paint",
              flex: isNoteMaximized && !isMaxClosing ? "0 0 0px" : "1 1 0%",
              opacity: isNoteMaximized && !isMaxClosing ? 0 : 1,
              pointerEvents: isNoteMaximized && !isMaxClosing ? "none" : "auto",
              transition: "opacity 280ms cubic-bezier(0.32, 0.72, 0, 1)",
            }}
            className="relative h-full min-h-0 w-full min-w-0 overflow-hidden"
          >
            {view.kind === "settings" ? (
              <Settings onStoragePathChanged={() => void workspace.reload()} />
            ) : view.kind === "overview" ? (
              <Overview
                notes={notes}
                shelves={shelves}
                activityLog={workspace.activityLog}
                trashCount={workspace.trashItems.length}
                onOpenNote={(note) => open(note)}
                onSelectShelf={(shelf) => {
                  setActiveTag(null);
                  showShelf(shelf);
                }}
                onSelectTag={jumpToTag}
                onOpenSettled={() => {
                  setActiveTag(null);
                  setView({ kind: "settled" });
                }}
                onOpenTrash={() => {
                  void workspace.reloadTrash();
                  setView({ kind: "trash" });
                }}
                onToggleTask={toggleItem}
                onQuickAddTask={(text, targetNoteId, dueDate) => {
                  const updated = workspace.quickAddTask(text, targetNoteId, dueDate);
                  if (updated) notify(`Added task to “${cleanText(updated.title) || "untitled"}”.`);
                }}
                onSettleNote={toggleSettled}
                onDeleteNote={deleteNote}
                onToday={() => void openToday()}
                onNewNote={() => requestNewNote()}
              />
            ) : view.kind === "trash" ? (
              <Trash
                items={workspace.trashItems}
                onRestore={(trashId) => {
                  void workspace.restoreFromTrash(trashId).then((restored) => {
                    notify(`Restored “${cleanText(restored.title) || "untitled"}”.`);
                  });
                }}
                onDeleteForever={(trashId) => void workspace.permanentlyDeleteTrash(trashId)}
                onEmptyTrash={() => void workspace.emptyTrash().then(() => notify("Trash emptied."))}
              />
            ) : state === "error" ? (
              <div className="flex h-full flex-col items-start justify-center px-[6ch]">
                <p className="text-[18px] font-semibold">The workspace did not open.</p>
                <p className="mt-2 max-w-[60ch] text-graph-muted">The local store could not be read. Nothing has been written over it.</p>
                <Btn onClick={() => void workspace.reload()} className="mt-5">
                  try again
                </Btn>
              </div>
            ) : (
              <NoteGrid
                notes={view.kind === "settled" ? settledNotes : deskNotes}
                shelves={shelves}
                active={activeTag ? null : active}
                settledView={view.kind === "settled"}
                activeTag={activeTag}
                onSelectTag={toggleTagFilter}
                onToggleSettled={toggleSettled}
                loading={state === "loading"}
                collapsed={view.kind === "settled" ? NOTHING_COLLAPSED : collapsed}
                onToggleCollapse={toggleCollapsed}
                onOpen={(note, _rect, maximize) => open(note, maximize)}
                onNewNote={requestNewNote}
                onToggleItem={toggleItem}
                onMoveCategory={(id, shelf) => void moveCategory(id, shelf)}
                onCopyToShelf={(note, shelf) => {
                  workspace.copyNote(note, shelf);
                  notify(`Copied to ${shelf}.`);
                }}
                onShelfMenu={openShelfMenu}
                onReorderNotes={(shelf, activeId, overId) => reorderNote(shelf, activeId, overId)}
                onContextMenu={(event, note) => setNoteMenu({ x: event.clientX, y: event.clientY, note })}
              />
            )}
          </main>

          {/* Editor drawer reserves space once in Frame 0 while canvas glides in lockstep via GPU FLIP. */}
          <aside
            className={cn(
              "min-h-0 min-w-0 shrink-0 overflow-hidden",
              isMaxClosing
                ? "pointer-events-none absolute inset-0 z-30"
                : isNoteMaximized
                  ? "relative h-full w-full flex-1"
                  : isClosingOverlay
                    ? isVertical
                      ? "pointer-events-none absolute left-0 right-0 bottom-0 z-30"
                      : "pointer-events-none absolute top-0 bottom-0 right-0 z-30"
                    : cn("relative", sheetClosing && "pointer-events-none"),
            )}
            style={{
              width: isMaxClosing
                ? undefined
                : isNoteMaximized
                  ? "100%"
                  : isClosingOverlay
                    ? isVertical
                      ? undefined
                      : drawerWidth
                    : isVertical
                      ? "100%"
                      : drawerDocked
                        ? drawerWidth
                        : 0,
              height: isMaxClosing
                ? undefined
                : isNoteMaximized
                  ? "100%"
                  : isClosingOverlay
                    ? isVertical
                      ? "54vh"
                      : undefined
                    : isVertical
                      ? drawerDocked
                        ? "54vh"
                        : 0
                      : "100%",
              transition: "none",
            }}
          >
            {openFresh && (
              <NoteSheet
                key={openFresh.id}
                note={openFresh}
                allNotes={notes}
                shelves={shelves}
                syncVersion={workspace.syncVersions[openFresh.id] ?? 0}
                externalConflict={workspace.externalConflicts[openFresh.id] ?? null}
                onResolveConflict={(action) => {
                  const next = workspace.resolveExternalConflict(openFresh.id, action);
                  if (next && (action === "reload" || action === "copy")) setOpenNote(next);
                }}
                onCarryOverTasks={(priorId, todayId, tasksList, mode) => {
                  const next = workspace.carryOverTasks(priorId, todayId, tasksList, mode);
                  if (next) {
                    setOpenNote(next);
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
                width={isNoteMaximized || isVertical ? undefined : drawerWidth}
                onResizeWidth={setDrawerWidth}
                onResizeStateChange={setIsResizingSheet}
                isMaximized={isNoteMaximized}
                onToggleMaximize={() => setIsNoteMaximized((v) => !v)}
                isBottomMode={isVertical}
                onClosing={() => setSheetClosing(true)}
                onCommit={commitSheet}
                onClose={closeSheet}
                onDelete={deleteNote}
                onSettledChange={applySettled}
              />
            )}
          </aside>
        </div>
      </div>

      {noteMenu && (
        <Menu
          at={{ x: noteMenu.x, y: noteMenu.y }}
          onClose={() => setNoteMenu(null)}
          items={noteMenuItems({
            settled: !!noteMenu.note.is_settled,
            onOpen: () => open(noteMenu.note),
            onOpenFull: () => open(noteMenu.note, true),
            onToggleSettled: noteMenu.note.source_path ? undefined : () => toggleSettled(noteMenu.note),
            onMove: () => setShelfAction({ kind: "move", note: noteMenu.note }),
            onCopy: () => setShelfAction({ kind: "copy", note: noteMenu.note }),
            onCopyText: () =>
              navigator.clipboard.writeText(contentToMarkdown(noteMenu.note.content)).then(
                () => notify("Copied the note's text."),
                () => notify("Could not copy that note."),
              ),
            onDelete: () => deleteNote(noteMenu.note),
          })}
        />
      )}

      {shelfMenu && <Menu at={{ x: shelfMenu.x, y: shelfMenu.y }} onClose={() => setShelfMenu(null)} items={shelfMenuItems(shelfMenu.shelf)} />}

      {shelfAction && (
        <ShelfPicker
          title={shelfAction.kind === "move" ? "move note" : "copy note"}
          placeholder={`${shelfAction.kind === "move" ? "move" : "copy"} “${cleanText(shelfAction.note.title) || "untitled"}” to…`}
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

      {editShelf && (
        <EditShelfDialog
          shelf={editShelf}
          onClose={() => setEditShelf(null)}
          onRename={async (shelf, next) => {
            const err = await renameCategory(shelf, next);
            if (!err && active === shelf) showShelf(next);
            return err;
          }}
          onDelete={(shelf) => {
            setEditShelf(null);
            if (active === shelf) showShelf(null);
            void deleteCategory(shelf);
          }}
        />
      )}

      {toast && <Toast key={toast.id} message={toast.message} action={toast.action} onDismiss={dismissToast} />}

      {dialog === "search" && (
        <Spotlight
          notes={notes}
          shelves={shelves}
          onClose={() => setDialog(null)}
          onOpenNote={(note) => {
            if (view.kind === "settings" || view.kind === "overview" || view.kind === "trash") showShelf(null);
            open(note);
          }}
          onOpenShelf={(shelf) => {
            setActiveTag(null);
            showShelf(shelf);
          }}
          onSelectTag={jumpToTag}
          onToday={() => void openToday()}
          onOpenTrash={() => {
            void workspace.reloadTrash();
            setView({ kind: "trash" });
          }}
          onNewNote={() => setDialog("new-note")}
          onNewShelf={() => setDialog("new-shelf")}
          onOverview={() => setView({ kind: "overview" })}
          onSettings={() => setView({ kind: "settings" })}
          onDock={toDock}
        />
      )}
      {dialog === "new-note" && (
        <NewNoteDialog
          shelves={shelves}
          current={active}
          userTemplates={workspace.userTemplates}
          onDeleteTemplate={(id) => void workspace.deleteUserTemplate(id)}
          onClose={() => setDialog(null)}
          onCreate={(shelf, created, template) => {
            setDialog(null);
            void (async () => {
              if (created) await createCategory(shelf);
              newNote(shelf, template);
            })();
          }}
          onImportFile={(shelf, created) => void importFileInto(shelf, created)}
        />
      )}
      {dialog === "new-shelf" && (
        <NewShelfDialog
          shelves={shelves}
          onClose={() => setDialog(null)}
          onCreate={(name, mark) => {
            setDialog(null);
            void createCategory(name, mark);
            showShelf(name);
          }}
          onImportFolder={(name, mark) => void importFolderShelf(name, mark)}
        />
      )}

      {update.whatsNew && <ReleaseLog onClose={update.closeWhatsNew} />}
    </div>
  );
}
