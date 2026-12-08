import { ArrowCounterClockwiseIcon, ArrowsInIcon, ArrowsOutIcon, CheckCircleIcon, TrashIcon, XIcon } from "@phosphor-icons/react";
import { TextIcon } from "../ui/ShelfIcon";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SHELF_NAME_MAX } from "../../api/tauriBridge";
import type { NoteItem } from "../../api/tauriBridge";
import { tauriApi } from "../../api/tauriBridge";
import { fontStack } from "../editor/fonts";
import { EditorOverlays, NoteBody, NoteGallery, Toolbar, useNoteEditor, useZoom } from "../editor";
import { contentToMarkdown, placeCaretAtEditorStart } from "../../lib/format";
import { ShelfIcon } from "../ui/ShelfIcon";
import { extractNoteTags } from "../../lib/tags";
import { dailyNoteTitle, extractCarryOverTasks, findLatestPriorDailyNote, isDailyNote } from "../../lib/templates";
import { cleanText, fullStamp, uid } from "../../lib/text";
import { cn } from "@/lib/utils";
import { Btn, Confirm, DueDatePicker, Field, Frame, Glyph, Menu, type MenuItem } from "../ui";

interface NoteSheetProps {
  note: NoteItem;
  allNotes?: NoteItem[];
  shelves: string[];
  syncVersion?: number;
  externalConflict?: NoteItem | null;
  onResolveConflict?: (action: "reload" | "keep" | "copy") => void;
  onCarryOverTasks?: (priorNoteId: string, todayNoteId: string, tasks: NoteItem["content"], mode: "move" | "copy") => void;
  onSelectTag?: (tag: string) => void;
  onSaveAsTemplate?: (name: string, content: string) => void;
  onCommit: (note: NoteItem) => void;
  onClose: () => void;
  onDelete: (note: NoteItem) => void;
  /** The note was settled or brought back; given the note as it now stands. */
  onSettledChange?: (note: NoteItem) => void;
  /** True when switching notes while the drawer is already open (skip the slide-in). */
  instant?: boolean;
  /** Fired the moment the entry slide starts so the canvas can reserve the space together. */
  onOpening?: () => void;
  /** Fired once the entry transition settles. */
  onSettled?: () => void;
  /** Fired the moment the exit slide starts so the canvas can reclaim the space. */
  onClosing?: () => void;
  width?: number;
  onResizeWidth?: (w: number) => void;
  onResizeStateChange?: (resizing: boolean) => void;
  isMaximized?: boolean;
  onToggleMaximize?: () => void;
  isBottomMode?: boolean;
}

const minWidth = () => (window.innerWidth <= 1280 ? 360 : 420);

/** The open note, in a drawer beside the canvas (or full size). Edits reach the workspace at once. */
export function NoteSheet({
  note,
  allNotes = [],
  shelves,
  syncVersion = 0,
  externalConflict = null,
  onResolveConflict,
  onCarryOverTasks,
  onSelectTag,
  onSaveAsTemplate,
  onCommit,
  onClose,
  onDelete,
  onSettledChange,
  instant = false,
  onOpening,
  onSettled,
  onClosing,
  width,
  onResizeWidth,
  onResizeStateChange,
  isMaximized = false,
  onToggleMaximize,
  isBottomMode = false,
}: NoteSheetProps) {
  const frame = useRef<HTMLDivElement | null>(null);
  const [phase, setPhase] = useState<"pre" | "in" | "settled" | "out">(instant ? "settled" : "pre");
  const phaseTimer = useRef(0);
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  const dirtyRef = useRef(false);
  const [dirty, setDirty] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const closing = useRef(false);
  const deleted = useRef(false);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;

  const [draft, setDraft] = useState<NoteItem>(note);
  const noteTags = useMemo(() => extractNoteTags(draft), [draft.title, draft.content]);
  const draftRef = useRef(draft);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [shelfMenu, setShelfMenu] = useState<DOMRect | null>(null);
  const [newShelf, setNewShelf] = useState("");
  const [duePicker, setDuePicker] = useState<{ element: HTMLElement | null; dueDate: string | null; rect: DOMRect } | null>(null);
  const [saveTplOpen, setSaveTplOpen] = useState(false);
  const [tplName, setTplName] = useState("");
  const [carryDismissed, setCarryDismissed] = useState(() => {
    try {
      return sessionStorage.getItem(`doit.carryover_dismissed:${note.title}`) === "1";
    } catch {
      return false;
    }
  });
  const titleRef = useRef<HTMLInputElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<() => void>(() => {});

  /** Every edit goes to the workspace at once, so the card follows the typing; the workspace waits
   *  for a pause before writing the file. */
  const commit = (next: NoteItem) => {
    draftRef.current = next;
    setDraft(next);
    if (next.source_path) {
      // A file opened in place saves only from the Save button.
      dirtyRef.current = true;
      setDirty(true);
      void tauriApi.setExternalDirty(true);
      setSavedFlash(false);
      return;
    }
    commitRef.current(next);
  };
  const edit = (patch: Partial<NoteItem>) => commit({ ...draftRef.current, ...patch, last_edited: Date.now() });

  // The card's menu can settle or move this note while it is open; the next save must not undo it.
  useEffect(() => {
    if (!!draftRef.current.is_settled === !!note.is_settled) return;
    draftRef.current = { ...draftRef.current, is_settled: note.is_settled };
    setDraft(draftRef.current);
  }, [note.is_settled]);
  useEffect(() => {
    if (draftRef.current.category === note.category) return;
    draftRef.current = { ...draftRef.current, category: note.category };
    setDraft(draftRef.current);
  }, [note.category]);
  useEffect(() => {
    if (draftRef.current.lane === note.lane) return;
    draftRef.current = { ...draftRef.current, lane: note.lane };
    setDraft(draftRef.current);
  }, [note.lane]);
  useEffect(() => {
    if (draftRef.current.file_version === note.file_version) return;
    draftRef.current = { ...draftRef.current, file_version: note.file_version };
  }, [note.file_version]);

  const external = !!draft.source_path;
  const rawMode = draft.format === "txt";

  const saveExternal = async () => {
    const cur = draftRef.current;
    if (!cur.source_path) return;
    try {
      const saved = await tauriApi.saveExternalFile(cur);
      draftRef.current = { ...cur, source_path: saved.source_path };
      setDraft(draftRef.current);
      dirtyRef.current = false;
      setDirty(false);
      void tauriApi.setExternalDirty(false);
      setSaveError(null);
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 1800);
    } catch (err: any) {
      setSaveError(typeof err === "string" ? err : err?.message || "Could not save the file.");
    }
  };

  /** MD and Text also flip the file extension (.md and .txt) on the next write. */
  const setMode = (raw: boolean) => {
    if (raw === (draftRef.current.format === "txt")) return;
    commit({ ...draftRef.current, format: raw ? "txt" : "md", last_edited: Date.now() });
  };

  const lastSyncRef = useRef(syncVersion);
  useEffect(() => {
    if (syncVersion !== lastSyncRef.current) {
      lastSyncRef.current = syncVersion;
      draftRef.current = note;
      setDraft(note);
    }
  }, [syncVersion, note]);

  const editor = useNoteEditor({
    note: draft,
    edit,
    titleRef,
    syncVersion,
    onSave: () => {
      if (draftRef.current.source_path) void saveExternal();
    },
  });
  const zoom = useZoom("doit:note-zoom", !editor.previewImage);

  const priorDaily = useMemo(() => {
    if (!isDailyNote(draft) || draft.title.trim() !== dailyNoteTitle()) return null;
    return findLatestPriorDailyNote(allNotes, draft.title.trim());
  }, [allNotes, draft]);

  const carryOverList = useMemo(
    () => (priorDaily && !carryDismissed ? extractCarryOverTasks(priorDaily, draft) : []),
    [priorDaily, carryDismissed, draft],
  );

  const dismissCarryOver = () => {
    setCarryDismissed(true);
    try {
      sessionStorage.setItem(`doit.carryover_dismissed:${draft.title}`, "1");
    } catch {}
  };

  const openLineDuePicker = () => {
    const info = editor.inspectActiveDueDate();
    const anchor = info.rect ?? barRef.current?.getBoundingClientRect() ?? new DOMRect(120, 120, 40, 24);
    setDuePicker({ element: info.element, dueDate: info.dueDate, rect: anchor });
  };

  // Decided once, at mount: a hidden window gets no animation frames, so a timer covers them.
  const animateIn = useRef(!instant);
  useLayoutEffect(() => {
    if (!animateIn.current) return;
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      void frame.current?.offsetWidth;
      setPhase("in");
      onOpening?.();
    };
    const id = requestAnimationFrame(start);
    const timer = window.setTimeout(start, 120);
    return () => {
      cancelAnimationFrame(id);
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (phase !== "in") return;
    const t = window.setTimeout(() => {
      setPhase((cur) => (cur === "in" ? "settled" : cur));
      onSettledRef.current?.();
    }, 300);
    return () => window.clearTimeout(t);
  }, [phase]);
  useEffect(() => {
    frame.current?.focus({ preventScroll: true });
    if (!note.title) requestAnimationFrame(() => titleRef.current?.focus({ preventScroll: true }));
    // Once, on mount: a later save must never pull focus off a line.
  }, []);

  useEffect(() => {
    // Floating layers take Escape first (see ui/layers); one that reaches here closes the note.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(
    () => () => {
      if (draftRef.current.source_path) void tauriApi.setExternalDirty(false);
      window.clearTimeout(phaseTimer.current);
      if (!deleted.current && !draftRef.current.source_path) commitRef.current(draftRef.current);
    },
    [],
  );

  const close = () => {
    if (closing.current) return;
    if (draftRef.current.source_path && dirtyRef.current && !window.confirm("Discard unsaved changes to this file?")) return;
    closing.current = true;
    // Drop trailing empty lines only; blank lines between paragraphs are real content.
    const cur = draftRef.current;
    let content = [...cur.content];
    while (content.length > 1 && content[content.length - 1].text.trim() === "") content.pop();
    if (content.length === 0) content = [{ id: uid("line"), text: "", is_todo: cur.content[0]?.is_todo ?? false, completed: false }];
    const clean = { ...cur, content };
    draftRef.current = clean;
    if (!clean.source_path) commitRef.current(clean);

    if (frame.current) frame.current.style.pointerEvents = "none";
    // Straight to "out": a transition takes its timing from the new style, so leaving "settled"
    // (no transition) needs no intermediate frame.
    onClosing?.();
    setPhase("out");
    phaseTimer.current = window.setTimeout(() => onClose(), 280);
  };
  closeRef.current = close;

  /** Settling puts the note away, so the sheet closes with it; bringing one back leaves it open. */
  const toggleSettled = () => {
    const next = { ...draftRef.current, is_settled: !draftRef.current.is_settled };
    draftRef.current = next;
    setDraft(next);
    onSettledChange?.(next);
    if (next.is_settled) close();
  };

  // ---- resizing the drawer from its left edge ----
  const resizing = useRef(false);
  const onResizeDown = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    resizing.current = true;
    onResizeStateChange?.(true);
    const startX = e.clientX;
    const startWidth = width || frame.current?.offsetWidth || 520;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    let rafId = 0;
    let pendingW = startWidth;
    const cancelRaf = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };
    const finish = () => {
      cancelRaf();
      resizing.current = false;
      onResizeStateChange?.(false);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    const clamp = (w: number) => Math.round(Math.min(Math.max(w, minWidth()), Math.max(minWidth(), window.innerWidth - 64 - 480)));
    const onMove = (m: MouseEvent) => {
      if (!resizing.current) return;
      const raw = startWidth + startX - m.clientX;
      // Dragged far enough, it snaps to full size.
      if (raw >= window.innerWidth * 0.7 || raw >= window.innerWidth - 300) {
        finish();
        onToggleMaximize?.();
        return;
      }
      pendingW = clamp(raw);
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          if (resizing.current) onResizeWidth?.(pendingW);
        });
      }
    };
    const onUp = (u: MouseEvent) => {
      if (!resizing.current) return;
      finish();
      const w = clamp(startWidth + startX - u.clientX);
      onResizeWidth?.(w);
      try {
        localStorage.setItem("doit.drawer_width", String(w));
      } catch {
        /* storage full or blocked */
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const shelfItems: MenuItem[] = shelves.map((shelf) => ({
    key: shelf,
    glyph: <ShelfIcon shelf={shelf} />,
    label: cleanText(shelf),
    hint: shelf === draft.category ? "•" : undefined,
    run: () => edit({ category: shelf }),
  }));
  const addShelf = () => {
    const name = newShelf.trim().slice(0, SHELF_NAME_MAX);
    if (!name) return;
    edit({ category: name });
    setNewShelf("");
    setShelfMenu(null);
  };

  return (
    <>
      <div
        ref={frame}
        role="complementary"
        aria-label={cleanText(draft.title) || "Untitled note"}
        tabIndex={-1}
        onKeyDownCapture={editor.onKeyDown}
        onPaste={editor.onPaste}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDrop={editor.onDrop}
        onTransitionEnd={(e) => {
          if (e.target === e.currentTarget && e.propertyName === "transform" && phase === "in") {
            setPhase("settled");
            onSettledRef.current?.();
          }
        }}
        style={{
          width: !isMaximized && !isBottomMode ? (width ? `${width}px` : "100%") : "100%",
          height: !isMaximized && isBottomMode ? "54vh" : "100%",
          padding: !isMaximized && !isBottomMode ? "20px 12px 12px 4px" : "20px 12px 12px 12px",
          transform: isMaximized
            ? phase === "pre"
              ? "translate3d(0, 14px, 0) scale(0.985)"
              : phase === "out"
                ? "translate3d(0, 18px, 0) scale(0.985)"
                : "none"
            : phase === "pre" || phase === "out"
              ? isBottomMode
                ? "translate3d(0, 100%, 0)"
                : "translate3d(100%, 0, 0)"
              : "translate3d(0, 0, 0)",
          opacity: phase === "pre" || phase === "out" ? 0 : 1,
          transition: isMaximized
            ? phase === "out"
              ? "transform 280ms cubic-bezier(0.32, 0.72, 0, 1), opacity 240ms ease-out"
              : phase === "in"
                ? "transform 300ms cubic-bezier(0.32, 0.72, 0, 1), opacity 240ms ease-out"
                : "none"
            : phase === "out"
              ? "transform 260ms cubic-bezier(0.32, 0.72, 0, 1), opacity 220ms ease-out"
              : phase === "in"
                ? "transform 260ms cubic-bezier(0.32, 0.72, 0, 1), opacity 200ms ease-out"
                : "none",
          willChange: phase === "settled" ? "auto" : "transform, opacity",
        }}
        className="relative z-30 h-full w-full outline-none"
      >
        <Frame className="tm-layer flex h-full flex-col pb-2 pt-6" surface="var(--background)">
          <span className="absolute right-[1.5ch] top-0 z-20 flex -translate-y-1/2 items-center gap-[0.25ch] bg-background px-[0.6ch]">
            {!external && onSettledChange && (
              <Glyph label={draft.is_settled ? "Bring back to its shelf" : "Settle: put away, search still finds it"} size={isMaximized ? "lg" : "md"} onClick={toggleSettled}>
                {draft.is_settled ? <TextIcon icon={ArrowCounterClockwiseIcon} /> : <TextIcon icon={CheckCircleIcon} />}
              </Glyph>
            )}
            {!external && (
              <Glyph label="Delete note" variant="danger" size={isMaximized ? "lg" : "md"} onClick={() => setShowDeleteConfirm(true)}>
                <TextIcon icon={TrashIcon} />
              </Glyph>
            )}
            {onToggleMaximize && (
              <Glyph label={isMaximized ? "Restore the drawer" : "Full size"} size={isMaximized ? "lg" : "md"} onClick={onToggleMaximize}>
                {isMaximized ? <TextIcon icon={ArrowsInIcon} /> : <TextIcon icon={ArrowsOutIcon} />}
              </Glyph>
            )}
            <Glyph label="Close note (Esc)" size={isMaximized ? "lg" : "md"} onClick={close}>
              <TextIcon icon={XIcon} />
            </Glyph>
          </span>

          {!isMaximized && !isBottomMode && (
            <div
              onMouseDown={onResizeDown}
              title="Drag to resize"
              className="group/resize absolute -left-[4px] top-0 z-40 h-full w-[8px] cursor-col-resize"
            >
              <span className="absolute left-1/2 top-1/2 h-10 w-px -translate-y-1/2 bg-graph-frame transition-colors group-hover/resize:bg-graph-accent" />
            </div>
          )}

          <div className={cn("flex shrink-0 items-center gap-[1ch] pb-3", isMaximized ? "px-10" : "px-6")}>
            {external ? (
              <>
                <span title={draft.source_path} className="min-w-0 truncate text-[14px] text-graph-muted">
                  {draft.source_path}
                </span>
                {saveError && (
                  <span className="max-w-[24ch] truncate text-[12px] text-destructive" title={saveError}>
                    {saveError}
                  </span>
                )}
                <Btn variant={dirty ? "primary" : "default"} onClick={() => void saveExternal()} keys="Ctrl+S" className="ml-auto">
                  {savedFlash ? "saved" : "save"}
                </Btn>
              </>
            ) : (
              <button
                type="button"
                onClick={(e) => setShelfMenu(shelfMenu ? null : e.currentTarget.getBoundingClientRect())}
                aria-expanded={!!shelfMenu}
                className={cn(
                  "-ml-[1ch] flex items-center gap-[1ch] px-[1ch] font-medium text-graph-muted hover:bg-hover hover:text-foreground",
                  isMaximized ? "h-10 text-[16px]" : "h-9 text-[15px]",
                )}
              >
                <span className="text-graph-accent"><ShelfIcon shelf={draft.category} /></span>
                <span className="max-w-[24ch] truncate">{cleanText(draft.category)}</span>
                <span className="text-graph-frame">▾</span>
              </button>
            )}
          </div>

          <div ref={barRef} className={cn("tm-rule-b shrink-0 pb-3", isMaximized ? "px-10" : "px-6")}>
            <Toolbar
              editor={editor}
              note={draft}
              onMode={setMode}
              onFont={(font) => edit({ font_family: font })}
              zoom={zoom}
              compact={!isMaximized && (width ?? 600) < 520}
              maximized={isMaximized}
              onSetDueDate={openLineDuePicker}
              onSaveAsTemplate={
                onSaveAsTemplate
                  ? () => {
                      setTplName(cleanText(draftRef.current.title) || "Custom Template");
                      setSaveTplOpen(true);
                    }
                  : undefined
              }
            />
          </div>

          <div
            className={cn("min-h-0 flex-1 overflow-auto", isMaximized ? "px-12" : "px-8")}
            style={{ overscrollBehaviorY: "contain", contain: "layout style" }}
          >
            <div className={cn("mx-auto w-full pb-12 pt-8", isMaximized ? "max-w-[88ch]" : "max-w-[80ch]")} style={zoom.value !== 100 ? { zoom: `${zoom.value}%` } : undefined}>
                <input
                  ref={titleRef}
                  value={draft.title ?? ""}
                  onChange={(event) => edit({ title: event.target.value })}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key !== "ArrowDown") return;
                    if (rawMode) {
                      const textarea = frame.current?.querySelector("textarea");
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
                  aria-label="Note title"
                  className={cn("w-full min-w-0 font-semibold caret-[var(--graph-accent)]", isMaximized ? "text-[26px] leading-[1.3]" : "text-[22px] leading-[1.35]")}
                  style={{ fontFamily: fontStack(draft.font_family) }}
                />

              {saveTplOpen && onSaveAsTemplate && (
                <div className="mt-4 flex flex-wrap items-center gap-2 border border-[var(--graph-line)] px-3 py-2 text-[12px]">
                  <span className="text-graph-muted">save as template:</span>
                  <input
                    type="text"
                    autoFocus
                    value={tplName}
                    onChange={(e) => setTplName(e.target.value)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter" && tplName.trim()) {
                        onSaveAsTemplate(tplName.trim(), contentToMarkdown(draftRef.current.content));
                        setSaveTplOpen(false);
                      } else if (e.key === "Escape") {
                        setSaveTplOpen(false);
                      }
                    }}
                    placeholder="template name"
                    className="min-w-[14ch] flex-1 border-b border-[var(--graph-line)] bg-transparent px-1 py-0.5 text-foreground outline-none"
                  />
                  <Btn
                    variant="primary"
                    onClick={() => {
                      if (tplName.trim()) {
                        onSaveAsTemplate(tplName.trim(), contentToMarkdown(draftRef.current.content));
                        setSaveTplOpen(false);
                      }
                    }}
                  >
                    save
                  </Btn>
                  <Btn onClick={() => setSaveTplOpen(false)}>cancel</Btn>
                </div>
              )}

              {externalConflict && onResolveConflict && (
                <div className="tm-sheet-banner mt-4" data-tone="warning">
                  <span className="min-w-0 flex-1">Updated on disk externally. Choose version to keep:</span>
                  <div className="flex shrink-0 items-center gap-2">
                    <Btn variant="primary" onClick={() => onResolveConflict("reload")}>reload</Btn>
                    <Btn onClick={() => onResolveConflict("keep")}>keep mine</Btn>
                    <Btn onClick={() => onResolveConflict("copy")}>save copy</Btn>
                  </div>
                </div>
              )}

              {priorDaily && carryOverList.length > 0 && onCarryOverTasks && (
                <div className="tm-sheet-banner mt-4">
                  <span className="min-w-0 flex-1">
                    {carryOverList.length} unfinished {carryOverList.length === 1 ? "task" : "tasks"} from {priorDaily.title}
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    <Btn
                      variant="primary"
                      onClick={() => {
                        onCarryOverTasks(priorDaily.id, draft.id, carryOverList, "move");
                        dismissCarryOver();
                      }}
                    >
                      move here
                    </Btn>
                    <Btn
                      onClick={() => {
                        onCarryOverTasks(priorDaily.id, draft.id, carryOverList, "copy");
                        dismissCarryOver();
                      }}
                    >
                      copy
                    </Btn>
                    <Btn onClick={dismissCarryOver}>dismiss</Btn>
                  </div>
                </div>
              )}

              <NoteGallery editor={editor} variant="sheet" />
              <div className="graph-rule my-6" />
              <NoteBody
                editor={editor}
                variant="sheet"
                maximized={isMaximized}
                onTagClick={onSelectTag}
                onDueDateClick={(info) =>
                  setDuePicker({ element: info.element, dueDate: info.currentDue, rect: info.rect })
                }
              />
            </div>
          </div>

          {noteTags.length > 0 && onSelectTag && (
            <div className={cn("tm-rule-t flex shrink-0 items-center gap-2 overflow-x-auto py-1.5 text-[12px]", isMaximized ? "px-10" : "px-6")}>
              {noteTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => onSelectTag(tag)}
                  title={`Filter notes by #${tag}`}
                  className="tm-card-tag shrink-0"
                >
                  #{tag}
                </button>
              ))}
            </div>
          )}

          <div className={cn("tm-rule-t flex h-10 shrink-0 items-center gap-[2ch] text-[12px] text-graph-muted", isMaximized ? "px-10" : "px-6")}>
            {external && dirty && <span className="text-graph-accent">unsaved</span>}
            <span className="truncate">edited {fullStamp(draft.last_edited).toLowerCase()}</span>
          </div>
        </Frame>
      </div>

      <EditorOverlays editor={editor} />

      {duePicker && (
        <DueDatePicker
          anchor={duePicker.rect}
          value={duePicker.dueDate}
          onSelect={(next) => editor.applyDueDate(duePicker.element, next)}
          onClose={() => setDuePicker(null)}
        />
      )}

      {shelfMenu && (
        <Menu
          at={shelfMenu}
          onClose={() => setShelfMenu(null)}
          items={shelfItems}
          activeKey={draft.category}
          footer={
            <div className="tm-rule-t mt-1 px-[1.5ch] pt-2">
              <Field data-own-keys value={newShelf} onChange={(e) => setNewShelf(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addShelf()} placeholder="new shelf" prompt="+" maxLength={SHELF_NAME_MAX} />
            </div>
          }
        />
      )}

      {showDeleteConfirm && (
        <Confirm
          title="delete note"
          body={`“${cleanText(draft.title) || "Untitled"}” moves to trash for 30 days.`}
          confirmLabel="delete"
          onCancel={() => setShowDeleteConfirm(false)}
          onConfirm={() => {
            setShowDeleteConfirm(false);
            deleted.current = true;
            onDelete(draftRef.current);
            onClose();
          }}
        />
      )}
    </>
  );
}
