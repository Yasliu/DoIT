import { SHELF_NAME_MAX } from "../api/tauriBridge";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ActivityLog,
  ContentItem,
  ExternalSyncPayload,
  NoteItem,
  NoteSaveConflictPayload,
  ScanSummary,
  Shelf,
  TrashItem,
  UserTemplate,
  tauriApi,
} from "../api/tauriBridge";
import { initCategoryIcons } from "../lib/categoryIcons";
import { setMarkdownBaseDir } from "../lib/format";
import { initShelfMarks } from "../lib/shelfMarks";
import { expandNaturalDueDatesInText, setTaskDueDate, toLocalDateKey } from "../lib/taskDates";
import {
  BUILTIN_TEMPLATES,
  DAILY_SHELF,
  dailyNoteTitle,
  expandTemplateVariables,
  findTodayDailyNote,
  templateMarkdownToContent,
} from "../lib/templates";
import { uid, cleanText } from "../lib/text";
import { isoDay } from "../lib/workspaceOverview";

export type LoadState = "loading" | "ready" | "error";

export interface WorkspaceOptions {
  onNotify?: (message: string) => void;
}

function isPlaceOrFlagOnlyChange(base: NoteItem, attempted: NoteItem): boolean {
  if (base.title !== attempted.title) return false;
  if ((base.format ?? "md") !== (attempted.format ?? "md")) return false;
  if (base.font_family !== attempted.font_family) return false;
  if (Boolean(base.is_bold) !== Boolean(attempted.is_bold)) return false;
  if (Boolean(base.is_italic) !== Boolean(attempted.is_italic)) return false;
  if (base.content.length !== attempted.content.length) return false;
  for (let i = 0; i < base.content.length; i++) {
    const a = base.content[i];
    const b = attempted.content[i];
    if (
      a.text !== b.text ||
      Boolean(a.is_todo) !== Boolean(b.is_todo) ||
      Boolean(a.completed) !== Boolean(b.completed) ||
      (a.indent ?? "") !== (b.indent ?? "")
    ) {
      return false;
    }
  }
  return true;
}

function reapplyPlaceAndFlags(disk: NoteItem, base: NoteItem, attempted: NoteItem): NoteItem {
  const next: NoteItem = { ...disk };
  if (
    base.grid_coordinates?.x !== attempted.grid_coordinates?.x ||
    base.grid_coordinates?.y !== attempted.grid_coordinates?.y ||
    base.grid_coordinates?.w !== attempted.grid_coordinates?.w ||
    base.grid_coordinates?.h !== attempted.grid_coordinates?.h
  ) {
    next.grid_coordinates = attempted.grid_coordinates;
  }
  if (base.category !== attempted.category) {
    next.category = attempted.category;
  }
  if (Boolean(base.is_settled) !== Boolean(attempted.is_settled)) {
    next.is_settled = attempted.is_settled;
  }
  if (Boolean(base.is_pinned) !== Boolean(attempted.is_pinned)) {
    next.is_pinned = attempted.is_pinned;
  }
  if ((base.lane ?? undefined) !== (attempted.lane ?? undefined)) {
    next.lane = attempted.lane;
  }
  return next;
}

/**
 * Owns the note graph. Every mutation is applied to the view immediately and
 * written through the bridge on a short debounce, so typing never waits on IPC.
 *
 * Deletes are the exception: the note is removed from disk at once and the undo
 * path re-creates it from the in-memory snapshot. Deferring the IPC delete would
 * resurrect the note if the app closed inside the undo window.
 */
export function useWorkspace(options?: WorkspaceOptions) {
  const onNotifyRef = useRef(options?.onNotify);
  onNotifyRef.current = options?.onNotify;
  const [notes, setNotes] = useState<NoteItem[]>([]);
  /** Every shelf in display order, as the backend keeps it (with icon and collapsed state). */
  const [shelfList, setShelfList] = useState<Shelf[]>([]);
  const reloadShelves = useCallback(() => void tauriApi.getShelves().then(setShelfList), []);

  // The icon helpers read a cache; keep it in step with the shelves.
  useEffect(() => {
    const icons: Record<string, string> = {};
    shelfList.forEach((shelf) => {
      if (shelf.icon) icons[shelf.name.toLowerCase()] = shelf.icon;
    });
    if (shelfList.length) {
      initCategoryIcons(icons);
      initShelfMarks(icons);
    }
  }, [shelfList]);

  /** Puts `order` first (others keep their place after it); the backend keeps "Uncategorized" last. */
  const reorderShelves = useCallback((order: string[]) => {
    setShelfList((prev) => {
      const rank = new Map(order.map((name, i) => [name.toLowerCase(), i]));
      const place = (shelf: Shelf, i: number) =>
        shelf.name.toLowerCase() === "uncategorized" ? Number.MAX_SAFE_INTEGER : (rank.get(shelf.name.toLowerCase()) ?? order.length + i);
      return prev.map((shelf, i) => ({ shelf, at: place(shelf, i) })).sort((a, b) => a.at - b.at).map(({ shelf }) => shelf);
    });
    void tauriApi.reorderShelves(order);
  }, []);

  const collapsed = useMemo(() => Object.fromEntries(shelfList.map((s) => [s.name, s.collapsed])), [shelfList]);
  const toggleCollapsed = useCallback((name: string) => {
    setShelfList((prev) => {
      const shelf = prev.find((s) => s.name.toLowerCase() === name.toLowerCase());
      if (shelf) void tauriApi.setShelfCollapsed(shelf.name, !shelf.collapsed);
      return prev.map((s) => (s === shelf ? { ...s, collapsed: !s.collapsed } : s));
    });
  }, []);

  const [state, setState] = useState<LoadState>("loading");
  const [activityLog, setActivityLog] = useState<ActivityLog | null>(null);
  const [trashItems, setTrashItems] = useState<TrashItem[]>([]);
  const [userTemplates, setUserTemplates] = useState<UserTemplate[]>([]);
  const [externalConflicts, setExternalConflicts] = useState<Record<string, NoteItem>>({});
  const externalConflictsRef = useRef(externalConflicts);
  externalConflictsRef.current = externalConflicts;
  const [syncVersions, setSyncVersions] = useState<Record<string, number>>({});

  const notesRef = useRef<NoteItem[]>([]);
  notesRef.current = notes;
  const activeNoteIdRef = useRef<string | null>(null);
  const setActiveNoteId = useCallback((id: string | null) => {
    activeNoteIdRef.current = id;
  }, []);
  const recentTrashByNoteId = useRef(new Map<string, string>());
  const lastEditPing = useRef(new Map<string, number>());

  const bumpSyncVersion = useCallback((id: string) => {
    setSyncVersions((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
  }, []);

  const pingActivity = useCallback((kind: "edit" | "create" | "task_completed", noteId?: string, delta = 1) => {
    if (!tauriApi.recordActivityEvent) return;
    const day = toLocalDateKey();
    if (kind === "edit" && noteId) {
      const key = `${day}:${noteId}`;
      const now = Date.now();
      const prev = lastEditPing.current.get(key) ?? 0;
      if (now - prev < 240_000) return;
      lastEditPing.current.set(key, now);
    }
    void Promise.resolve(tauriApi.recordActivityEvent(day, kind, noteId, delta))
      .then((next) => {
        if (next) setActivityLog(next);
      })
      .catch(() => undefined);
  }, []);

  const recordTaskCompleted = useCallback(
    (noteId: string, completed: boolean) => {
      pingActivity("task_completed", noteId, completed ? 1 : -1);
    },
    [pingActivity],
  );

  const saveTimers = useRef(new Map<string, number>());
  const pending = useRef(new Map<string, NoteItem>());
  const pendingBase = useRef(new Map<string, NoteItem>());
  const lastWriteBase = useRef(new Map<string, { base: NoteItem; at: number }>());

  const cancelPendingSave = useCallback((id: string) => {
    const timer = saveTimers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      saveTimers.current.delete(id);
    }
    pending.current.delete(id);
    pendingBase.current.delete(id);
  }, []);
  /**
   * Notes deleted here or in the other window. An editor that still has one open saves its draft
   * as it closes, and that save must not bring the note back. A note the backend hands over again
   * (undo, an import, a reload) is no longer deleted.
   */
  const removed = useRef(new Set<string>());
  /** Replaces the view with the backend's notes. */
  const showAll = useCallback((all: NoteItem[]) => {
    removed.current.clear();
    setNotes(all);
  }, []);

  const load = useCallback(async () => {
    setState("loading");
    try {
      const [loadedNotes, loadedShelves, settings, loadedActivity, loadedTrash, loadedTemplates] = await Promise.all([
        tauriApi.getNotes(),
        tauriApi.getShelves(),
        tauriApi.getSettings?.().catch(() => null),
        tauriApi.getActivityLog?.().catch(() => null),
        tauriApi.listTrash?.().catch(() => []),
        tauriApi.listTemplates?.().catch(() => []),
      ]);
      if (settings?.storage_path) setMarkdownBaseDir(settings.storage_path);
      showAll(loadedNotes);
      setShelfList(loadedShelves);
      setExternalConflicts({});
      if (Array.isArray(loadedTrash)) setTrashItems(loadedTrash);
      if (Array.isArray(loadedTemplates)) setUserTemplates(loadedTemplates);
      if (loadedActivity) {
        if (!loadedActivity.seeded && loadedNotes.length > 0 && tauriApi.seedActivityLog) {
          const seedDays: Record<string, number> = {};
          for (const n of loadedNotes) {
            const key = isoDay(n.last_edited);
            seedDays[key] = (seedDays[key] ?? 0) + 1;
          }
          const seeded = await Promise.resolve(tauriApi.seedActivityLog(seedDays)).catch(() => loadedActivity);
          setActivityLog(seeded ?? loadedActivity);
        } else {
          setActivityLog(loadedActivity);
        }
      }
      migrateCollapsedShelves(loadedShelves);
      setState("ready");
    } catch (err) {
      console.error("workspace load failed", err);
      setState("error");
    }
  }, [showAll]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Drops a deleted note from the view, along with any save of it still waiting. */
  const forget = useCallback((id: string) => {
    removed.current.add(id);
    cancelPendingSave(id);
    lastWriteBase.current.delete(id);
    setNotes((prev) => prev.filter((note) => note.id !== id));
  }, [cancelPendingSave]);

  const persist = useCallback((note: NoteItem, immediate = false) => {
    if (removed.current.has(note.id)) return;
    const timers = saveTimers.current;
    const existing = timers.get(note.id);
    if (existing) window.clearTimeout(existing);

    if (!pendingBase.current.has(note.id)) {
      const before = notesRef.current.find((n) => n.id === note.id);
      if (before) pendingBase.current.set(note.id, before);
    }
    pending.current.set(note.id, note);

    const write = () => {
      timers.delete(note.id);
      // The waiting copy, not `note`: a version or lane that moved during the wait goes out with it.
      const latest = pending.current.get(note.id) ?? note;
      pending.current.delete(note.id);
      const base = pendingBase.current.get(note.id);
      pendingBase.current.delete(note.id);
      if (base) {
        const now = Date.now();
        lastWriteBase.current.set(note.id, { base, at: now });
        if (lastWriteBase.current.size > 32) {
          lastWriteBase.current.forEach((v, k) => {
            if (now - v.at > 15_000) lastWriteBase.current.delete(k);
          });
        }
      }
      void tauriApi.saveNote(latest);
      pingActivity("edit", note.id, 1);
    };

    if (immediate) {
      write();
      return;
    }

    const timer = window.setTimeout(write, 320);
    timers.set(note.id, timer);
  }, [pingActivity]);

  // Real-time synchronization across main window, dock window, and disk folder watcher
  useEffect(() => {
    let unlistenSaved: (() => void) | null = null;
    let unlistenDeleted: (() => void) | null = null;
    let unlistenCats: (() => void) | null = null;
    let unlistenSync: (() => void) | null = null;
    let unlistenConflict: (() => void) | null = null;
    const win = getCurrentWindow();

    win
      .listen<NoteItem>("note-saved", (event) => {
        const incoming = event.payload;
        // Saved again somewhere (an undone delete, perhaps in the other window): it is back.
        removed.current.delete(incoming.id);
        if (pending.current.has(incoming.id)) return;
        setNotes((prev) => {
          const idx = prev.findIndex((n) => n.id === incoming.id);
          if (idx >= 0) {
            const copy = [...prev];
            const local = prev[idx];
            // Backend trims titles on write; never let that echo eat spaces the user is still typing.
            copy[idx] =
              local.title !== incoming.title && local.title.trim() === incoming.title
                ? { ...incoming, title: local.title }
                : incoming;
            return copy;
          }
          return [incoming, ...prev];
        });
      })
      .then((unlisten) => {
        unlistenSaved = unlisten;
      });

    win
      .listen<void>("shelves-changed", reloadShelves)
      .then((unlisten) => {
        unlistenCats = unlisten;
      });

    win
      .listen<string>("note-deleted", (event) => {
        forget(event.payload);
      })
      .then((unlisten) => {
        unlistenDeleted = unlisten;
      });

    win
      .listen<ExternalSyncPayload>("workspace-external-sync", (event) => {
        const { added = [], updated = [], removed_ids = [], versions = [] } = event.payload || {};
        if (added.length > 0) reloadShelves();

        // Same note, new bytes on disk: the next save goes against the new version, or it is refused.
        if (versions.length > 0) {
          const byId = new Map(versions.map((v) => [v.id, v.file_version ?? undefined]));
          for (const [id, waiting] of pending.current) {
            if (byId.has(id)) pending.current.set(id, { ...waiting, file_version: byId.get(id) });
          }
          setNotes((prev) => prev.map((n) => (byId.has(n.id) ? { ...n, file_version: byId.get(n.id) } : n)));
        }

        if (removed_ids.length > 0) {
          const openId = activeNoteIdRef.current;
          const safeRemove = new Set(removed_ids.filter((id) => id !== openId));
          if (safeRemove.size > 0) {
            setNotes((prev) => prev.filter((n) => !safeRemove.has(n.id)));
          }
        }

        if (added.length > 0 || updated.length > 0) {
          const openId = activeNoteIdRef.current;
          const conflicts: Record<string, NoteItem> = {};
          const directUpdates = new Map<string, NoteItem>();
          const quietReloadIds: string[] = [];
          const rewrites: NoteItem[] = [];
          const notifyMsgs: string[] = [];

          for (const inc of updated) {
            const isOpen = openId === inc.id;
            const hasPending = pending.current.has(inc.id);
            const alreadyConflicted = Boolean(externalConflictsRef.current[inc.id]);
            if (isOpen && (hasPending || alreadyConflicted)) {
              cancelPendingSave(inc.id);
              conflicts[inc.id] = inc;
            } else if (hasPending) {
              const base = pendingBase.current.get(inc.id);
              const attempted = pending.current.get(inc.id);
              cancelPendingSave(inc.id);
              if (base && attempted && isPlaceOrFlagOnlyChange(base, attempted)) {
                const merged = reapplyPlaceAndFlags(inc, base, attempted);
                directUpdates.set(inc.id, merged);
                rewrites.push(merged);
              } else {
                directUpdates.set(inc.id, inc);
                notifyMsgs.push(`“${cleanText(inc.title) || "Untitled"}” just changed outside DoIT; your last change to it wasn't saved.`);
              }
            } else {
              // Clean note (closed or open with nothing unsaved): apply silently and refresh open DOM in place.
              directUpdates.set(inc.id, inc);
              if (isOpen) quietReloadIds.push(inc.id);
            }
          }

          if (Object.keys(conflicts).length > 0) {
            setExternalConflicts((prev) => ({ ...prev, ...conflicts }));
          }

          if (added.length > 0 || directUpdates.size > 0) {
            setNotes((prev) => {
              const seen = new Set(prev.map((n) => n.id));
              const next = prev.map((n) => directUpdates.get(n.id) ?? n);
              const fresh = added.filter((n) => !seen.has(n.id) && !removed.current.has(n.id));
              return fresh.length > 0 ? [...fresh, ...next] : next;
            });
            quietReloadIds.forEach(bumpSyncVersion);
          }

          rewrites.forEach((merged) => persist(merged, true));
          notifyMsgs.forEach((msg) => onNotifyRef.current?.(msg));
        }
      })
      .then((unlisten) => {
        unlistenSync = unlisten;
      });

    win
      .listen<NoteSaveConflictPayload>("note-save-conflict", (event) => {
        const { note_id, disk_note, attempted_note } = event.payload;
        const pendingAttempt = pending.current.get(note_id);
        const pendingB = pendingBase.current.get(note_id);
        const lastWrite = lastWriteBase.current.get(note_id);
        cancelPendingSave(note_id);

        if (activeNoteIdRef.current === note_id) {
          setExternalConflicts((prev) => ({ ...prev, [note_id]: disk_note }));
          return;
        }

        const base = pendingB ?? lastWrite?.base;
        const attempted = pendingAttempt ?? attempted_note;
        if (base && isPlaceOrFlagOnlyChange(base, attempted)) {
          const merged = reapplyPlaceAndFlags(disk_note, base, attempted);
          setNotes((prev) => prev.map((n) => (n.id === note_id ? merged : n)));
          bumpSyncVersion(note_id);
          persist(merged, true);
        } else {
          setNotes((prev) => prev.map((n) => (n.id === note_id ? disk_note : n)));
          bumpSyncVersion(note_id);
          onNotifyRef.current?.(`“${cleanText(disk_note.title) || "Untitled"}” just changed outside DoIT; your last change to it wasn't saved.`);
        }
      })
      .then((unlisten) => {
        unlistenConflict = unlisten;
      });

    return () => {
      if (unlistenSaved) unlistenSaved();
      if (unlistenDeleted) unlistenDeleted();
      if (unlistenCats) unlistenCats();
      if (unlistenSync) unlistenSync();
      if (unlistenConflict) unlistenConflict();
    };
  }, [bumpSyncVersion, cancelPendingSave, forget, persist, reloadShelves]);

  useEffect(() => {
    const timers = saveTimers.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, []);

  const patch = useCallback(
    (next: NoteItem, immediate = false) => {
      const prevNote = notesRef.current.find((n) => n.id === next.id);
      if (prevNote) {
        const prevDone = prevNote.content.filter((c) => c.is_todo && c.completed).length;
        const nextDone = next.content.filter((c) => c.is_todo && c.completed).length;
        if (nextDone !== prevDone) {
          pingActivity("task_completed", next.id, nextDone - prevDone);
        }
      }
      setNotes((prev) => prev.map((note) => (note.id === next.id ? next : note)));
      persist(next, immediate);
    },
    [persist, pingActivity],
  );

  const create = useCallback(
    (category?: string, isTodo = false, lane?: string) => {
      const createdAt = Date.now();
      const note: NoteItem = {
        id: uid("note"),
        title: "",
        content: [{ id: uid("line"), text: "", is_todo: isTodo, completed: false }],
        category: category && category.trim().length > 0 ? category.trim() : "Uncategorized",
        last_edited: createdAt,
        grid_coordinates: { x: 0, y: 0, w: 0, h: 0 },
        font_family: "Instrument Sans",
        is_bold: false,
        is_italic: false,
        ...(lane && lane !== "todo" ? { lane } : {}),
      };

      setNotes((prev) => [note, ...prev]);
      persist(note, true);
      pingActivity("create", note.id, 1);
      return note;
    },
    [persist, pingActivity],
  );

  const remove = useCallback((id: string) => {
    forget(id);
    void Promise.resolve(tauriApi.deleteNote(id))
      .then((item) => {
        if (item) {
          recentTrashByNoteId.current.set(id, item.trash_id);
          setTrashItems((prev) => [item, ...prev.filter((t) => t.trash_id !== item.trash_id)]);
        }
      })
      .catch(() => undefined);
  }, [forget]);

  const restore = useCallback(
    (note: NoteItem) => {
      removed.current.delete(note.id);
      const trashId = recentTrashByNoteId.current.get(note.id);
      if (trashId && tauriApi.restoreTrashItem) {
        recentTrashByNoteId.current.delete(note.id);
        setNotes((prev) => (prev.some((n) => n.id === note.id) ? prev : [note, ...prev]));
        setTrashItems((prev) => prev.filter((t) => t.trash_id !== trashId));
        void tauriApi.restoreTrashItem(trashId).then((restored) => {
          setNotes((prev) => prev.map((n) => (n.id === note.id || n.id === restored.id ? restored : n)));
          reloadShelves();
        }).catch(() => {
          persist(note, true);
        });
        return;
      }
      setNotes((prev) => (prev.some((n) => n.id === note.id) ? prev : [note, ...prev]));
      persist(note, true);
    },
    [persist, reloadShelves],
  );

  const moveCategory = useCallback(
    async (id: string, category: string) => {
      const before = notesRef.current.find((n) => n.id === id);
      if (before) lastWriteBase.current.set(id, { base: before, at: Date.now() });
      setNotes((prev) =>
        prev.map((note) =>
          note.id === id ? { ...note, category, last_edited: Date.now() } : note,
        ),
      );

      try {
        const saved = await tauriApi.updateNoteCategory(id, category);
        if (saved) {
          setNotes((prev) => prev.map((note) => (note.id === id ? saved : note)));
        }
      } catch (err) {
        console.error("category move failed, resyncing", err);
        void load();
      }
    },
    [load],
  );

  const moveLane = useCallback(
    async (id: string, lane: string | null) => {
      const before = notesRef.current.find((n) => n.id === id);
      if (before) lastWriteBase.current.set(id, { base: before, at: Date.now() });
      const stored = !lane || lane === "todo" ? undefined : lane;
      // A save still waiting for this note carries the new lane, so it can't write the old one back.
      const followPending = (patch: Partial<NoteItem>) => {
        const waiting = pending.current.get(id);
        if (waiting) pending.current.set(id, { ...waiting, ...patch });
      };
      followPending({ lane: stored });
      setNotes((prev) =>
        prev.map((note) => (note.id === id ? { ...note, lane: stored } : note)),
      );
      try {
        const saved = await tauriApi.updateNoteLane(id, lane);
        // Only what the lane write changed: the backend's copy can predate a save still waiting
        // here (a switch to Text, typing), and taking all of it would undo that in memory.
        if (saved) {
          followPending({ lane: saved.lane, file_version: saved.file_version });
          setNotes((prev) =>
            prev.map((note) => (note.id === id ? { ...note, lane: saved.lane, file_version: saved.file_version } : note)),
          );
        }
      } catch (err) {
        console.error("lane move failed, resyncing", err);
        void load();
      }
    },
    [load],
  );

  /**
   * Undoes a switch to Text that took a note out of its lane: Markdown and the lane come back on
   * the note as it is now, so anything typed since the switch stays.
   */
  const restoreMarkdown = useCallback(
    (id: string, lane: string | undefined): NoteItem | null => {
      const current = notesRef.current.find((n) => n.id === id);
      if (!current) return null;
      const restored: NoteItem = { ...current, format: "md", lane, last_edited: Date.now() };
      patch(restored, true);
      bumpSyncVersion(id);
      return restored;
    },
    [bumpSyncVersion, patch],
  );

  const deleteCategory = useCallback(async (category: string) => {
    if (category.toLowerCase() === "uncategorized") return;
    const lower = category.toLowerCase();
    setNotes((prev) =>
      prev.map((n) => (n.category.toLowerCase() === lower ? { ...n, category: "Uncategorized", last_edited: Date.now() } : n)),
    );
    setShelfList((prev) => prev.filter((s) => s.name.toLowerCase() !== lower));
    const moved = await tauriApi.deleteShelf(category);
    setNotes((prev) => prev.map((n) => moved.find((m) => m.id === n.id) ?? n));
    reloadShelves();
  }, [reloadShelves]);

  const renameCategory = useCallback(async (category: string, rawName: string): Promise<string | null> => {
    const newName = rawName.trim().slice(0, SHELF_NAME_MAX);
    // flush unsaved edits first so a late save cannot resurrect the old shelf name
    pending.current.forEach((n) => persist(n, true));
    try {
      const moved = await tauriApi.renameShelf(category, newName);
      setNotes((prev) => prev.map((n) => moved.find((m) => m.id === n.id) ?? n));
      reloadShelves();
      return null;
    } catch (err) {
      return typeof err === "string" ? err : "Could not rename the shelf.";
    }
  }, [persist, reloadShelves]);

  /** Adds a shelf, with `icon` saved before the list reloads so the reload carries it. */
  const createCategory = useCallback(async (category: string, icon?: string | null) => {
    const trimmed = category.trim().slice(0, SHELF_NAME_MAX);
    if (!trimmed) return;
    setShelfList((prev) => {
      if (prev.some((s) => s.name.toLowerCase() === trimmed.toLowerCase())) return prev;
      const at = prev.findIndex((s) => s.name.toLowerCase() === "uncategorized");
      const next = [...prev];
      next.splice(at < 0 ? next.length : at, 0, { name: trimmed, collapsed: false });
      return next;
    });
    await tauriApi.createShelf(trimmed);
    if (icon) await tauriApi.setShelfIcon(trimmed, icon);
    reloadShelves();
  }, [reloadShelves]);

  /** A copy of `note` on `shelf`, saved as a note of its own (always starts in To do). */
  const copyNote = useCallback(
    (note: NoteItem, shelf: string): NoteItem => {
      const copy: NoteItem = {
        ...note,
        id: uid("note"),
        category: shelf,
        last_edited: Date.now(),
        grid_coordinates: { x: 0, y: 0, w: 0, h: 0 },
        lane: undefined,
        source_path: undefined,
        external_header: undefined,
      };
      setNotes((prev) => [copy, ...prev]);
      persist(copy, true);
      return copy;
    },
    [persist],
  );

  const reorderNote = useCallback(
    (shelf: string, activeId: string, overId: string) => {
      if (activeId === overId) return;

      const byOrder = (a: NoteItem, b: NoteItem) => {
        const ax = a.grid_coordinates?.x;
        const bx = b.grid_coordinates?.x;
        if (typeof ax === "number" && typeof bx === "number") {
          if (ax !== bx) return ax - bx;
        } else if (typeof ax === "number") {
          return -1;
        } else if (typeof bx === "number") {
          return 1;
        }
        return b.last_edited - a.last_edited;
      };

      setNotes((prev) => {
        const shelfNotes = prev
          .filter(
            (n) => (n.category || "Uncategorized").toLowerCase() === shelf.toLowerCase(),
          )
          .sort(byOrder);
        const activeIdx = shelfNotes.findIndex((n) => n.id === activeId);
        const overIdx = shelfNotes.findIndex((n) => n.id === overId);
        if (activeIdx === -1 || overIdx === -1) return prev;

        const updatedShelf = [...shelfNotes];
        const [moved] = updatedShelf.splice(activeIdx, 1);
        updatedShelf.splice(overIdx, 0, moved);

        const orderMap = new Map<string, number>();
        updatedShelf.forEach((n, idx) => {
          orderMap.set(n.id, idx + 1);
        });

        const next = prev.map((n) => {
          if (orderMap.has(n.id)) {
            const nextNote = {
              ...n,
              grid_coordinates: { ...n.grid_coordinates, x: orderMap.get(n.id)! },
            };
            persist(nextNote);
            return nextNote;
          }
          return n;
        });

        return next;
      });
    },
    [persist],
  );

  /** Shelf names in display order, plus any a note is on that the backend has not reported yet. */
  const shelfNames = useMemo(() => {
    const names = shelfList.map((s) => s.name);
    const known = new Set(names.map((n) => n.toLowerCase()));
    const extra = notes
      .map((note) => (note.category || "Uncategorized").trim())
      .filter((name) => name && !known.has(name.toLowerCase()) && known.add(name.toLowerCase()));
    const at = names.findIndex((n) => n.toLowerCase() === "uncategorized");
    if (at < 0) return [...names, ...extra, "Uncategorized"];
    return [...names.slice(0, at), ...extra, ...names.slice(at)];
  }, [shelfList, notes]);
  // Typing in a note changes `notes` on every key; the same names must stay the same array, or
  // every card (they all take it) would render again with each one.
  const lastShelves = useRef(shelfNames);
  if (lastShelves.current.length !== shelfNames.length || lastShelves.current.some((name, i) => name !== shelfNames[i])) {
    lastShelves.current = shelfNames;
  }
  const shelves = lastShelves.current;

  useEffect(() => {
    const flush = () => {
      saveTimers.current.forEach((timer) => window.clearTimeout(timer));
      saveTimers.current.clear();
      const saves = [...pending.current.values()].map((note) => tauriApi.saveNote(note));
      pending.current.clear();
      return Promise.allSettled(saves);
    };
    const flushAndAnswer = () => void flush().then(() => tauriApi.flushDone());
    window.addEventListener("beforeunload", flush);
    let unlisten: (() => void) | null = null;
    let disposed = false;
    getCurrentWindow()
      .listen("flush-pending", flushAndAnswer)
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
      window.removeEventListener("beforeunload", flush);
    };
  }, []);

  const importNoteFile = useCallback(async (filePath?: string): Promise<NoteItem> => {
    const imported = await tauriApi.importSingleMarkdownFile(filePath);
    removed.current.delete(imported.id);
    setNotes((prev) => {
      const idx = prev.findIndex((n) => n.id === imported.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = imported;
        return copy;
      }
      return [imported, ...prev];
    });
    reloadShelves();
    return imported;
  }, []);

  const scanFolder = useCallback(async (folderPath?: string): Promise<ScanSummary> => {
    const summary = await tauriApi.scanMarkdownFolder(folderPath);
    if (summary.imported_notes.length > 0) {
      showAll(summary.imported_notes);
      reloadShelves();
    }
    return summary;
  }, []);

  const pickAndScan = useCallback(async (): Promise<ScanSummary> => {
    const summary = await tauriApi.pickAndScanFolder();
    if (summary.imported_notes.length > 0) {
      showAll(summary.imported_notes);
      reloadShelves();
    }
    return summary;
  }, []);

  const importFolderAsShelf = useCallback(async (shelf?: string, icon?: string | null) => {
    const result = await tauriApi.importFolderAsShelf(shelf);
    showAll(result.notes);
    if (icon) await tauriApi.setShelfIcon(result.shelf, icon);
    reloadShelves();
    return result;
  }, [reloadShelves, showAll]);

  const createFromTemplate = useCallback(
    (category: string, templateMarkdown: string, rawTitle?: string): NoteItem => {
      const now = new Date();
      const title = rawTitle ?? "";
      const expanded = expandTemplateVariables(templateMarkdown, { now, title });
      const content = templateMarkdownToContent(expanded);
      const createdAt = now.getTime();
      const shelf = category && category.trim().length > 0 ? category.trim() : "Uncategorized";
      const note: NoteItem = {
        id: uid("note"),
        title,
        content,
        category: shelf,
        last_edited: createdAt,
        grid_coordinates: { x: 0, y: 0, w: 0, h: 0 },
        font_family: "Instrument Sans",
        is_bold: false,
        is_italic: false,
      };
      setNotes((prev) => [note, ...prev]);
      persist(note, true);
      pingActivity("create", note.id, 1);
      return note;
    },
    [persist, pingActivity],
  );

  const openOrCreateDailyNote = useCallback(async (): Promise<NoteItem> => {
    const now = new Date();
    const existing = findTodayDailyNote(notesRef.current, now);
    if (existing) return existing;

    if (!shelves.some((s) => s.toLowerCase() === DAILY_SHELF.toLowerCase())) {
      await createCategory(DAILY_SHELF);
    }
    const dailyPlan = BUILTIN_TEMPLATES.find((t) => t.id === "daily-plan")?.content ?? "- [ ] ";
    return createFromTemplate(DAILY_SHELF, dailyPlan, dailyNoteTitle(now));
  }, [createCategory, createFromTemplate, shelves]);

  const quickAddTask = useCallback(
    (rawText: string, targetNoteId?: string | null, dueDate?: string | null): NoteItem | null => {
      const expanded = expandNaturalDueDatesInText(rawText.trim());
      const finalText = dueDate ? setTaskDueDate(expanded, dueDate) : expanded;
      if (!finalText.trim()) return null;

      const deskNotes = notesRef.current.filter((n) => !n.is_settled && !n.source_path);
      let target =
        (targetNoteId ? deskNotes.find((n) => n.id === targetNoteId) : undefined) ??
        deskNotes.find((n) => n.title.trim().toLowerCase() === "quick tasks");

      const newLine: ContentItem = {
        id: uid("line"),
        text: finalText,
        is_todo: true,
        completed: false,
      };

      if (!target) {
        const defaultShelf = shelves.find((s) => s.toLowerCase() !== "uncategorized") ?? shelves[0] ?? "Uncategorized";
        const createdAt = Date.now();
        const created: NoteItem = {
          id: uid("note"),
          title: "Quick Tasks",
          content: [newLine],
          category: defaultShelf,
          last_edited: createdAt,
          grid_coordinates: { x: 0, y: 0, w: 0, h: 0 },
          font_family: "Instrument Sans",
          is_bold: false,
          is_italic: false,
        };
        setNotes((prev) => [created, ...prev]);
        persist(created, true);
        pingActivity("create", created.id, 1);
        return created;
      }

      const existingLines = target.content || [];
      const hasOnlyEmptyPlaceholder =
        existingLines.length === 1 && !existingLines[0].text.trim() && !existingLines[0].is_todo;
      const nextContent = hasOnlyEmptyPlaceholder ? [newLine] : [...existingLines, newLine];
      const updated: NoteItem = { ...target, content: nextContent, last_edited: Date.now() };
      patch(updated, true);
      bumpSyncVersion(updated.id);
      return updated;
    },
    [bumpSyncVersion, patch, persist, pingActivity, shelves],
  );

  const carryOverTasks = useCallback(
    (priorNoteId: string, todayNoteId: string, tasks: ContentItem[], mode: "move" | "copy"): NoteItem | null => {
      const todayNote = notesRef.current.find((n) => n.id === todayNoteId);
      const priorNote = notesRef.current.find((n) => n.id === priorNoteId);
      if (!todayNote || !priorNote || tasks.length === 0) return null;

      const appended: ContentItem[] = tasks.map((t) => ({
        ...t,
        id: uid("line"),
        completed: false,
      }));
      const baseContent = [...todayNote.content];
      while (baseContent.length > 0 && baseContent[baseContent.length - 1].is_todo && !baseContent[baseContent.length - 1].text.trim()) {
        baseContent.pop();
      }
      const nextToday: NoteItem = {
        ...todayNote,
        content: [...baseContent, ...appended],
        last_edited: Date.now(),
      };
      patch(nextToday, true);
      bumpSyncVersion(nextToday.id);

      if (mode === "move") {
        const moveIds = new Set(tasks.map((t) => t.id));
        const remaining = priorNote.content.filter((item) => !moveIds.has(item.id));
        const nextPriorContent =
          remaining.length > 0 ? remaining : [{ id: uid("line"), text: "", is_todo: false, completed: false }];
        const nextPrior: NoteItem = {
          ...priorNote,
          content: nextPriorContent,
          last_edited: Date.now(),
        };
        patch(nextPrior, true);
        bumpSyncVersion(nextPrior.id);
      }

      return nextToday;
    },
    [bumpSyncVersion, patch],
  );

  const resolveExternalConflict = useCallback(
    (noteId: string, action: "reload" | "keep" | "copy"): NoteItem | null => {
      const diskNote = externalConflicts[noteId];
      const localNote = notesRef.current.find((n) => n.id === noteId);
      setExternalConflicts((prev) => {
        const copy = { ...prev };
        delete copy[noteId];
        return copy;
      });
      if (!diskNote) return localNote ?? null;

      if (action === "keep") {
        if (localNote) persist({ ...localNote, file_version: undefined }, true);
        return localNote ?? null;
      }

      if (action === "copy" && localNote) {
        const conflictCopy: NoteItem = {
          ...localNote,
          id: uid("note"),
          title: `${localNote.title || "Untitled"} (Local copy)`,
          last_edited: Date.now(),
          grid_coordinates: { x: 0, y: 0, w: 0, h: 0 },
          source_path: undefined,
          external_header: undefined,
          file_version: undefined,
        };
        setNotes((prev) => [conflictCopy, ...prev.map((n) => (n.id === noteId ? diskNote : n))]);
        persist(conflictCopy, true);
        bumpSyncVersion(diskNote.id);
        return diskNote;
      }

      setNotes((prev) => prev.map((n) => (n.id === noteId ? diskNote : n)));
      bumpSyncVersion(diskNote.id);
      return diskNote;
    },
    [bumpSyncVersion, externalConflicts, persist],
  );

  const reloadTrash = useCallback(async () => {
    if (!tauriApi.listTrash) return;
    const list = await tauriApi.listTrash();
    setTrashItems(list);
  }, []);

  const restoreFromTrash = useCallback(
    async (trashId: string): Promise<NoteItem> => {
      const restored = await tauriApi.restoreTrashItem(trashId);
      removed.current.delete(restored.id);
      setTrashItems((prev) => prev.filter((t) => t.trash_id !== trashId));
      setNotes((prev) => [restored, ...prev.filter((n) => n.id !== restored.id)]);
      reloadShelves();
      return restored;
    },
    [reloadShelves],
  );

  const permanentlyDeleteTrash = useCallback(async (trashId: string) => {
    await tauriApi.permanentlyDeleteTrashItem(trashId);
    setTrashItems((prev) => prev.filter((t) => t.trash_id !== trashId));
  }, []);

  const emptyTrash = useCallback(async () => {
    await tauriApi.emptyTrash();
    setTrashItems([]);
  }, []);

  const saveUserTemplate = useCallback(async (name: string, content: string) => {
    const saved = await tauriApi.saveTemplate(name, content);
    setUserTemplates((prev) => {
      const filtered = prev.filter((t) => t.id !== saved.id);
      return [saved, ...filtered].sort((a, b) => a.name.localeCompare(b.name));
    });
    return saved;
  }, []);

  const deleteUserTemplate = useCallback(async (id: string) => {
    await tauriApi.deleteTemplate(id);
    setUserTemplates((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return {
    notes,
    shelves,
    collapsed,
    toggleCollapsed,
    state,
    activityLog,
    trashItems,
    userTemplates,
    externalConflicts,
    syncVersions,
    setActiveNoteId,
    bumpSyncVersion,
    recordTaskCompleted,
    reload: load,
    create,
    createFromTemplate,
    openOrCreateDailyNote,
    quickAddTask,
    carryOverTasks,
    resolveExternalConflict,
    reloadTrash,
    restoreFromTrash,
    permanentlyDeleteTrash,
    emptyTrash,
    saveUserTemplate,
    deleteUserTemplate,
    patch,
    remove,
    restore,
    moveCategory,
    moveLane,
    restoreMarkdown,
    deleteCategory,
    createCategory,
    renameCategory,
    reorderNote,
    importNoteFile,
    scanFolder,
    pickAndScan,
    importFolderAsShelf,
    reorderShelves,
    copyNote,
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;

/** Collapsed shelves used to live in this window's storage; hand them to the backend once. */
function migrateCollapsedShelves(shelves: Shelf[]): void {
  const KEY = "doit.collapsed";
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as Record<string, boolean>;
    shelves.forEach((shelf) => {
      if (saved[shelf.name] && !shelf.collapsed) void tauriApi.setShelfCollapsed(shelf.name, true);
    });
    localStorage.removeItem(KEY);
  } catch {
    /* nothing to migrate */
  }
}
