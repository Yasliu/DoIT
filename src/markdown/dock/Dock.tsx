import { ArrowSquareOutIcon, CalendarDotsIcon, MinusIcon, NotePencilIcon, TrashIcon, XIcon } from "@phosphor-icons/react";
import { TextIcon } from "../ui/ShelfIcon";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type NoteItem, tauriApi } from "../../api/tauriBridge";
import { fontStack } from "../editor/fonts";
import { noteMenuItems } from "../canvas/noteMenu";
import { ShelfPicker } from "../canvas/ShelfPicker";
import { EditorOverlays, NoteBody, NoteGallery, Toolbar, useNoteEditor, useZoom } from "../editor";
import { useWorkspace } from "../../hooks/useWorkspace";
import { placeCaretAtEditorStart, setMarkdownBaseDir } from "../../lib/format";
import { ShelfIcon } from "../ui/ShelfIcon";
import { applyShortcutSettings } from "../../lib/shortcuts";
import { cleanText, titleMatches } from "../../lib/text";
import { applyThemeSettings } from "../../platform";
import { Confirm, Frame, Glyph, Menu, Btn, type MenuItem } from "../ui";
import { DockList } from "./DockList";

type Mode = "switching" | "panel" | "pill";

/**
 * The panel's open and close animation: it grows out of the pill and shrinks back onto it, in the
 * corner it grows from. The drawn pill here is a 150x34 tag centred in its 200x52 window.
 */
function dockGrowth(quadrant: { grow_x: "right" | "left" | "center"; grow_y: "down" | "up" }): React.CSSProperties {
  const [window_w, window_h, pill_w, pill_h] = [200, 52, 150, 34];
  const across = (w: number) => {
    const edge = (window_w - w) / 2;
    const far = `calc(100% - ${edge + w}px)`;
    return quadrant.grow_x === "right" ? [`${edge}px`, far] : quadrant.grow_x === "left" ? [far, `${edge}px`] : [`calc(50% - ${w / 2}px)`, `calc(50% - ${w / 2}px)`];
  };
  const down = (h: number) => {
    const edge = (window_h - h) / 2;
    const far = `calc(100% - ${edge + h}px)`;
    return quadrant.grow_y === "up" ? [far, `${edge}px`] : [`${edge}px`, far];
  };
  const [il, ir] = across(pill_w);
  const [it, ib] = down(pill_h);
  return { "--dock-il": il, "--dock-ir": ir, "--dock-it": it, "--dock-ib": ib } as React.CSSProperties;
}

/**
 * The dock window. Collapsed it is the pill, which the backend draws natively (this page shows
 * nothing then); expanded it is this panel: a list of notes, or one note open in the editor.
 */
export function Dock() {
  const [dockToast, setDockToast] = useState<string | null>(null);
  const dockToastTimer = useRef(0);
  const showDockToast = useCallback((msg: string) => {
    window.clearTimeout(dockToastTimer.current);
    setDockToast(msg);
    dockToastTimer.current = window.setTimeout(() => setDockToast(null), 5000);
  }, []);
  useEffect(() => () => window.clearTimeout(dockToastTimer.current), []);

  const {
    notes,
    shelves,
    patch,
    create,
    openOrCreateDailyNote,
    remove,
    moveCategory,
    createCategory,
    setActiveNoteId: setWorkspaceActiveNoteId,
    syncVersions,
    externalConflicts,
    resolveExternalConflict,
  } = useWorkspace({ onNotify: showDockToast });
  const [noteMenu, setNoteMenu] = useState<{ x: number; y: number; note: NoteItem } | null>(null);
  const [movingNote, setMovingNote] = useState<NoteItem | null>(null);
  const [deletingNote, setDeletingNote] = useState<NoteItem | null>(null);
  const [shelfMenu, setShelfMenu] = useState<DOMRect | null>(null);
  const [phase, setPhase] = useState<"pre" | "in" | "open" | "out">("pre");
  const shownRef = useRef(false);
  const closingRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const openRafRef = useRef<number | null>(null);
  const collapsingRef = useRef(false);
  const modeRef = useRef<Mode>("switching");
  const [mode, setMode] = useState<Mode>("switching");
  const changeMode = useCallback((next: Mode) => {
    modeRef.current = next;
    setMode(next);
  }, []);
  const [shelvesOpen, setShelvesOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [selectedShelf, setSelectedShelf] = useState<string | null>(null);
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
  const activeNoteIdRef = useRef<string | null>(null);
  activeNoteIdRef.current = activeNoteId;
  useEffect(() => {
    setWorkspaceActiveNoteId(activeNoteId);
    return () => setWorkspaceActiveNoteId(null);
  }, [activeNoteId, setWorkspaceActiveNoteId]);
  const [history, setHistory] = useState<string[]>([]);
  const visibilityLockRef = useRef(0);
  const titleRef = useRef<HTMLInputElement | null>(null);

  const persistDockNote = (id: string | null) => {
    try {
      if (id) localStorage.setItem("doit.dock_active_note", id);
      else localStorage.removeItem("doit.dock_active_note");
    } catch {}
  };

  const openNoteById = (id: string) => {
    persistDockNote(id);
    setActiveNoteId((current) => {
      if (current && current !== id) setHistory((prev) => [...prev, current]);
      return id;
    });
  };
  const back = () => {
    if (history.length === 0) {
      persistDockNote(null);
      return setActiveNoteId(null);
    }
    const next = [...history];
    const previous = next.pop() ?? null;
    setHistory(next);
    persistDockNote(previous);
    setActiveNoteId(previous);
  };

  // A note deleted (here or in the canvas) while open steps back.
  useEffect(() => {
    if (activeNoteId && notes.length > 0 && !notes.some((n) => n.id === activeNoteId)) back();
  }, [notes, activeNoteId]);

  const activeNote = useMemo(() => notes.find((n) => n.id === activeNoteId) ?? null, [notes, activeNoteId]);
  const editActive = (changes: Partial<NoteItem>) => {
    if (!activeNote) return;
    patch({ ...activeNote, ...changes, last_edited: Date.now() });
  };
  const editor = useNoteEditor({
    note: activeNote,
    edit: (changes) => editActive(changes),
    titleRef,
    syncVersion: activeNote ? (syncVersions[activeNote.id] ?? 0) : 0,
  });
  const rawMode = editor.rawMode;
  const zoom = useZoom("doit:dock-zoom", Boolean(activeNoteId) && !editor.previewImage);

  // One frame for both shapes: keep the final closed frame painted while the backend shows the
  // native pill, avoiding a blank flash between states.
  const collapseToPill = useCallback(async () => {
    if (collapsingRef.current) return;
    collapsingRef.current = true;
    await tauriApi.setTrayMode("pill", activeNoteIdRef.current);
    changeMode("pill");
    collapsingRef.current = false;
  }, [changeMode]);

  const cancelOpenRaf = useCallback(() => {
    if (openRafRef.current !== null) {
      window.cancelAnimationFrame(openRafRef.current);
      openRafRef.current = null;
    }
  }, []);

  useEffect(() => cancelOpenRaf, [cancelOpenRaf]);

  const hideNow = useCallback(() => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
    if (!shownRef.current && closingRef.current) {
      closingRef.current = false;
      void collapseToPill();
    }
  }, [collapseToPill]);

  const openTray = useCallback(() => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
    cancelOpenRaf();
    closingRef.current = false;
    shownRef.current = true;
    if (modeRef.current === "panel") {
      setPhase("in");
      return;
    }
    setPhase("pre");
    openRafRef.current = window.requestAnimationFrame(() => {
      openRafRef.current = window.requestAnimationFrame(() => {
        openRafRef.current = null;
        if (shownRef.current && !closingRef.current) setPhase("in");
      });
    });
  }, [cancelOpenRaf]);

  const [quadrant, setQuadrant] = useState<{ grow_x: "right" | "left" | "center"; grow_y: "down" | "up" }>({ grow_x: "left", grow_y: "up" });

  const expandFromPill = useCallback(async () => {
    cancelOpenRaf();
    closingRef.current = false;
    shownRef.current = false;
    const q = await tauriApi.setTrayMode("panel");
    if (q) setQuadrant(q);
    openTray();
    changeMode("panel");
  }, [cancelOpenRaf, changeMode, openTray]);

  const closeTray = useCallback(() => {
    if (!shownRef.current || closingRef.current) return;
    cancelOpenRaf();
    closingRef.current = true;
    shownRef.current = false;
    setPhase("out");
    // In case the animation's completion never fires.
    hideTimerRef.current = window.setTimeout(hideNow, 280);
  }, [cancelOpenRaf, hideNow]);

  /** Maximize: the panel shrinks away, then the canvas takes over. */
  const openCanvas = useCallback(() => {
    if (collapsingRef.current || closingRef.current) return;
    cancelOpenRaf();
    collapsingRef.current = true;
    shownRef.current = false;
    setPhase("out");
    window.setTimeout(() => void tauriApi.openCanvasMode(), 200);
    // Should the canvas not come (this page would be gone by then), the panel returns.
    window.setTimeout(() => {
      collapsingRef.current = false;
      openTray();
    }, 5000);
  }, [cancelOpenRaf, openTray]);

  const toggleMinimize = useCallback(() => {
    if (Date.now() < visibilityLockRef.current) return;
    visibilityLockRef.current = Date.now() + 350;
    closeTray();
  }, [closeTray]);

  // The page mounted inside a hidden, pre-positioned frame: once it listens for `set-expanded`,
  // report in and show whichever shape the backend asks for.
  const startedRef = useRef<Promise<void> | null>(null);
  const start = useCallback(() => {
    startedRef.current ??= tauriApi.trayReady().then(({ shape, note, growth }) => {
      if (note) setActiveNoteId(note);
      if (growth) setQuadrant(growth);
      if (shape === "pill") changeMode("pill");
      else {
        openTray();
        changeMode("panel");
      }
    });
  }, [changeMode, openTray]);

  useEffect(() => {
    let unlistenExpand: (() => void) | null = null;
    let unlistenNote: (() => void) | null = null;
    let disposed = false;
    getCurrentWindow()
      .listen<boolean>("set-expanded", (event) => {
        // A click that lands while the page reports in waits until it knows its shape.
        void startedRef.current?.then(() => {
          // false: the quick-note shortcut, pressed while the panel is in front, puts it away.
          if (!event.payload) closeTray();
          else if (modeRef.current === "pill") void expandFromPill();
          else openTray();
        });
      })
      .then((unlisten) => {
        if (disposed) unlisten();
        else {
          unlistenExpand = unlisten;
          start();
        }
      });
    getCurrentWindow()
      .listen<string>("open-note", (event) => {
        if (event.payload) {
          persistDockNote(event.payload);
          setActiveNoteId(event.payload);
        }
      })
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlistenNote = unlisten;
      });
    return () => {
      disposed = true;
      unlistenExpand?.();
      unlistenNote?.();
    };
  }, [closeTray, expandFromPill, openTray, start]);

  useEffect(() => {
    void tauriApi.getSettings().then((s) => {
      applyThemeSettings(s);
      setMarkdownBaseDir(s.storage_path);
      applyShortcutSettings(s);
    });
  }, []);

  // Escape steps back (or puts the dock away); Ctrl+J toggles. Floating layers take Escape first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (editor.previewImage) editor.setPreviewImage(null);
        else if (activeNoteId) back();
        else toggleMinimize();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        toggleMinimize();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeNoteId, editor.previewImage, toggleMinimize]);

  const filteredNotes = useMemo(() => {
    // Settled notes stay out of the list; searching still finds them.
    let list = notes.filter((n) => !n.is_settled || filter.trim()).sort((a, b) => b.last_edited - a.last_edited);
    if (selectedShelf) list = list.filter((n) => n.category.toLowerCase() === selectedShelf.toLowerCase());
    if (filter.trim()) list = list.filter((n) => titleMatches(n, filter));
    return list;
  }, [notes, selectedShelf, filter]);

  const createNote = () => openNoteById(create(selectedShelf ?? "Uncategorized", false).id);
  const openTodayNote = () => void openOrCreateDailyNote().then((note) => openNoteById(note.id));

  // The top strip: hold and drag to move the dock, click to put it away.
  const onStripDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || Date.now() < visibilityLockRef.current) return;
    void tauriApi.ensureDockTopmost();
    const startX = e.screenX;
    const startY = e.screenY;
    const grabX = e.clientX;
    const grabY = e.clientY;
    let dragging = false;
    const onMove = (m: PointerEvent) => {
      if (dragging || Math.hypot(m.screenX - startX, m.screenY - startY) <= 4) return;
      dragging = true;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      void tauriApi.dragDockWindow(grabX, grabY).then(() => {
        void tauriApi.saveTrayPosition();
        void tauriApi.ensureDockTopmost();
      });
    };
    const onUp = (u: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (!dragging && Math.hypot(u.screenX - startX, u.screenY - startY) <= 4) toggleMinimize();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // While switching or collapsed, the backend draws the pill and this window shows nothing.
  if (mode !== "panel") return <div className="h-screen w-screen bg-transparent" />;

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const shelfItems: MenuItem[] = activeNote
    ? shelves.map((shelf) => ({ key: shelf, glyph: <ShelfIcon shelf={shelf} />, label: cleanText(shelf), hint: shelf === activeNote.category ? "•" : undefined, run: () => editActive({ category: shelf }) }))
    : [];

  return (
    <div className="flex h-screen w-screen overflow-hidden">
      {/* Two clipping boxes reveal the panel as it opens and closes (see ui.css). */}
      <div data-slot="dock-reveal" data-state={phase} className="h-full w-full" style={dockGrowth(quadrant)}>
      <div data-slot="dock-reveal" data-state={phase} className="h-full w-full">
      <div
        data-slot="dock-panel"
        data-state={phase}
        onAnimationEnd={(e) => {
          if (e.target !== e.currentTarget) return;
          if (phase === "in" && shownRef.current && !closingRef.current) {
            setPhase("open");
          } else if (phase === "out" && !shownRef.current && closingRef.current) {
            hideNow();
          }
        }}
        onPaste={editor.onPaste}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDrop={editor.onDrop}
        onKeyDownCapture={editor.onKeyDown}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void tauriApi.showTrayContextMenu();
        }}
        className="flex h-full w-full bg-background p-[9px]"
        style={{ pointerEvents: phase === "in" || phase === "open" ? "auto" : "none" }}
      >
        <Frame className="tm-layer flex h-full w-full flex-col pb-2 pt-3" surface="var(--background)">
          <div onPointerDown={onStripDown} title="Click to put away, or drag to move" className="flex h-10 shrink-0 cursor-grab items-center gap-[1ch] px-[1.5ch]">
            {activeNote ? (
              <button type="button" onPointerDown={stop} onClick={back} className="-ml-[1ch] flex h-8 items-center gap-[0.5ch] px-[1ch] text-graph-muted hover:bg-hover hover:text-foreground">
                ← back
              </button>
            ) : (
              <span className="pointer-events-none truncate font-semibold tracking-[0.14em]">DOIT</span>
            )}
            <span className="flex-1" />
            <span className="flex items-center" onPointerDown={stop}>
              {!activeNote && (
                <>
                  <Glyph label="Today's daily note" onClick={openTodayNote}>
                    <TextIcon icon={CalendarDotsIcon} />
                  </Glyph>
                  <Glyph label="New note" onClick={createNote}>
                    <TextIcon icon={NotePencilIcon} />
                  </Glyph>
                </>
              )}
              <Glyph label="Open the canvas" onClick={() => openCanvas()}>
                <TextIcon icon={ArrowSquareOutIcon} />
              </Glyph>
              <Glyph label="Shrink to the pill" onClick={toggleMinimize}>
                <TextIcon icon={MinusIcon} />
              </Glyph>
              <Glyph label="Hide to the system tray" variant="danger" onClick={closeTray}>
                <TextIcon icon={XIcon} />
              </Glyph>
            </span>
          </div>

          {activeNote ? (
            <div key={activeNote.id} className="flex min-h-0 flex-1 flex-col" style={{ animation: "tm-fade 140ms var(--ease) both" }}>
              <div className="flex shrink-0 items-center gap-[1ch] px-[2ch] pb-2">
                <button
                  type="button"
                  onClick={(e) => setShelfMenu(shelfMenu ? null : e.currentTarget.getBoundingClientRect())}
                  className="-ml-[1ch] flex h-9 min-w-0 items-center gap-[1ch] px-[1ch] text-[14.5px] font-medium text-graph-muted hover:bg-hover hover:text-foreground"
                >
                  <span className="text-graph-accent"><ShelfIcon shelf={activeNote.category} /></span>
                  <span className="max-w-[16ch] truncate">{cleanText(activeNote.category)}</span>
                  <span className="text-graph-frame">▾</span>
                </button>
                <span className="flex-1" />
                <Glyph label="Delete note" variant="danger" onClick={() => setDeletingNote(activeNote)}>
                  <TextIcon icon={TrashIcon} />
                </Glyph>
              </div>
              <div className="tm-rule-b shrink-0 px-[2ch] pb-2">
                <Toolbar editor={editor} note={activeNote} onMode={(raw) => editActive({ format: raw ? "txt" : "md" })} onFont={(font) => editActive({ font_family: font })} zoom={zoom} compact />
              </div>
              <div className="tray-note-scroll min-h-0 flex-1 overflow-auto px-[2.5ch] pb-6 pt-5">
                <div style={zoom.value !== 100 ? { zoom: `${zoom.value}%` } : undefined} className="w-full space-y-3">
                  {externalConflicts[activeNote.id] && (
                    <div className="tm-sheet-banner flex-col items-start gap-2" data-tone="warning">
                      <span>Updated on disk externally. Choose version:</span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Btn variant="primary" onClick={() => resolveExternalConflict(activeNote.id, "reload")}>reload</Btn>
                        <Btn onClick={() => resolveExternalConflict(activeNote.id, "keep")}>keep mine</Btn>
                        <Btn onClick={() => resolveExternalConflict(activeNote.id, "copy")}>save copy</Btn>
                      </div>
                    </div>
                  )}
                  <input
                    ref={titleRef}
                    type="text"
                    value={activeNote.title ?? ""}
                    onChange={(e) => editActive({ title: e.target.value })}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key !== "ArrowDown") return;
                      if (rawMode) {
                        const textarea = document.querySelector(".tray-note-scroll textarea") as HTMLTextAreaElement | null;
                        if (textarea) {
                          e.preventDefault();
                          textarea.focus();
                          textarea.setSelectionRange(0, 0);
                        }
                      } else if (editor.bodyRef.current) {
                        e.preventDefault();
                        placeCaretAtEditorStart(editor.bodyRef.current);
                      }
                    }}
                    data-undo="title"
                    placeholder="untitled"
                    className="w-full text-[16px] font-semibold caret-[var(--graph-accent)]"
                    style={{ fontFamily: fontStack(activeNote.font_family) }}
                  />
                  <NoteGallery editor={editor} variant="dock" />
                  <NoteBody editor={editor} variant="dock" />
                </div>
              </div>
            </div>
          ) : (
            <DockList
              notes={filteredNotes}
              shelves={shelves}
              filter={filter}
              onFilter={setFilter}
              shelf={selectedShelf}
              onShelf={setSelectedShelf}
              shelvesOpen={shelvesOpen}
              onToggleShelves={() => setShelvesOpen((v) => !v)}
              onOpen={openNoteById}
              onNoteMenu={(event, note) => {
                event.preventDefault();
                event.stopPropagation();
                setNoteMenu({ x: event.clientX, y: event.clientY, note });
              }}
            />
          )}
        </Frame>

        <EditorOverlays editor={editor} />

        {dockToast && (
          <div className="pointer-events-none fixed inset-x-3 bottom-3 z-[120] flex justify-center">
            <div className="tm-layer graph-frame pointer-events-auto flex items-center gap-[1.5ch] px-[2ch] py-1.5 text-[11.5px] text-foreground">
              <span>{dockToast}</span>
              <button type="button" onClick={() => setDockToast(null)} className="text-graph-muted hover:text-foreground">×</button>
            </div>
          </div>
        )}

        {shelfMenu && <Menu at={shelfMenu} onClose={() => setShelfMenu(null)} items={shelfItems} activeKey={activeNote?.category} width={200} />}
        {noteMenu && (
          <Menu
            at={{ x: noteMenu.x, y: noteMenu.y }}
            onClose={() => setNoteMenu(null)}
            width={200}
            items={noteMenuItems({
              settled: !!noteMenu.note.is_settled,
              onOpen: () => openNoteById(noteMenu.note.id),
              onToggleSettled: () => patch({ ...noteMenu.note, is_settled: !noteMenu.note.is_settled }, true),
              onMove: () => setMovingNote(noteMenu.note),
              onDelete: () => setDeletingNote(noteMenu.note),
            })}
          />
        )}
        {movingNote && (
          <ShelfPicker
            title="move note"
            placeholder={`move “${cleanText(movingNote.title) || "untitled"}” to…`}
            shelves={shelves}
            exclude={movingNote.category || "Uncategorized"}
            onClose={() => setMovingNote(null)}
            onPick={({ shelf, created }) => {
              const { id } = movingNote;
              setMovingNote(null);
              void (async () => {
                if (created) await createCategory(shelf);
                await moveCategory(id, shelf);
              })();
            }}
          />
        )}
        {deletingNote && (
          <Confirm
            title="delete note"
            body={`“${cleanText(deletingNote.title) || "Untitled"}” moves to trash for 30 days.`}
            confirmLabel="delete"
            onCancel={() => setDeletingNote(null)}
            onConfirm={() => {
              const wasOpen = deletingNote.id === activeNoteId;
              remove(deletingNote.id);
              setDeletingNote(null);
              if (wasOpen) back();
            }}
          />
        )}
      </div>
      </div>
      </div>
    </div>
  );
}
