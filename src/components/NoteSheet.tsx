import { SHELF_NAME_MAX } from "../api/tauriBridge";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  TextBIcon as Bold,
  CheckIcon as Check,
  CaretDownIcon as ChevronDown,
  CheckCircleIcon as CircleCheck,
  ArrowElbowDownLeftIcon as CornerDownLeft,
  TextItalicIcon as Italic,
  ArrowsOutIcon as Maximize2,
  ArrowsInIcon as Minimize2,
  PlusIcon as Plus,
  FloppyDiskIcon as Save,
  SmileyIcon as Smile,
  TrashIcon as Trash,
  TextTIcon as Type,
  ArrowUUpLeftIcon as Undo2,
  XIcon as X,
  MagnifyingGlassPlusIcon as ZoomIn,
  MagnifyingGlassMinusIcon as ZoomOut,
} from "@phosphor-icons/react";
import type { NoteItem } from "../api/tauriBridge";
import { NOTE_FONTS, fontStack, tauriApi } from "../api/tauriBridge";
import { EditorOverlays, NoteBody, NoteGallery, hasGallery, useNoteEditor } from "../editor";
import { useNoteZoomListeners } from "../editor/useNoteEditor";
import { HeadingSelect } from "./HeadingSelect";
import { InsertMenu } from "./InsertMenu";
import { ModeToggle } from "./ModeToggle";
import { exportNoteAsPdf } from "../lib/pdfExport";
import {
  applyTask,
  applyHeading,
  insertTableAtCaret,
  insertCodeBlockAtCaret,
  applyOrderedList,
  applyBlockquote,
  applyDefinitionList,
  applyInlineCode,
  applyLink,
  applyFootnote,
  applyStrikethrough,
  applyHighlight,
  applySubscript,
  applySuperscript,
  placeCaretAtEditorStart,
} from "../lib/format";
import { isModern } from "../platform";
import { ModernConfirm } from "../platform/modern/ModernConfirm";
import { DueDatePicker } from "./DueDatePicker";
import { extractNoteTags } from "../lib/tags";
import { dailyNoteTitle, extractCarryOverTasks, findLatestPriorDailyNote, isDailyNote } from "../lib/templates";
import { contentToMarkdown } from "../lib/format";
import { accentFor, cleanText, cx, fullStamp, uid } from "../lib/text";

let cachedSystemFonts: string[] | null = null;

interface NoteSheetProps {
  note: NoteItem;
  allNotes?: NoteItem[];
  origin: DOMRect;
  canvas: HTMLElement | null;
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
  /** true when switching notes while the drawer is already open (skip the slide-in) */
  instant?: boolean;
  /** fired the moment the exit slide starts so the dashboard can reclaim the space */
  onClosing?: () => void;
  /** fired on the exact frame the entry slide begins, so the dashboard can start easing in lockstep */
  onOpening?: () => void;
  /** fired once the entry transition settles */
  onSettled?: () => void;
  width?: number;
  onResizeWidth?: (w: number) => void;
  onResizeStateChange?: (resizing: boolean) => void;
  isMaximized?: boolean;
  onToggleMaximize?: () => void;
  isBottomMode?: boolean;
}

type ToolbarRoom = "cramped" | "tight" | "roomy";

/** How the toolbar fits at `width`: under 520px it drops labels, under 680px it compacts. */
function toolbarRoom(width: number): ToolbarRoom {
  return width < 520 ? "cramped" : width < 680 ? "tight" : "roomy";
}

export function NoteSheet({
  note,
  allNotes = [],
  origin: _origin,
  canvas: _canvas,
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
  onClosing,
  onOpening,
  onSettled,
  width,
  onResizeWidth,
  onResizeStateChange,
  isMaximized = false,
  onToggleMaximize,
  isBottomMode = false
}: NoteSheetProps) {
  const frame = useRef<HTMLDivElement | null>(null);
  const [phase, setPhase] = useState<"pre" | "in" | "settled" | "out">(instant ? "settled" : "pre");
  const phaseTimer = useRef(0);
  const dirtyRef = useRef(false);
  const [dirty, setDirty] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const closing = useRef(false);
  const deleted = useRef(false);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;

  const [draft, setDraft] = useState<NoteItem>(note);
  const draftRef = useRef(draft);
  const [fontOpen, setFontOpen] = useState(false);
  const [systemFonts, setSystemFonts] = useState<string[]>(() => cachedSystemFonts ?? []);
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  const [fontSearch, setFontSearch] = useState("");
  const filteredSystemFonts = useMemo(() => {
    if (!fontSearch.trim()) return systemFonts;
    const q = fontSearch.toLowerCase();
    return systemFonts.filter((f) => f.toLowerCase().includes(q));
  }, [systemFonts, fontSearch]);
  const fontMenuRef = useRef<HTMLDivElement>(null);
  const fontWrapRef = useRef<HTMLDivElement>(null);
  const [fontMenuStyle, setFontMenuStyle] = useState<React.CSSProperties>({});
  const shelfMenuRef = useRef<HTMLDivElement>(null);
  const [shelfMenuStyle, setShelfMenuStyle] = useState<React.CSSProperties>({});
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [shelfOpen, setShelfOpen] = useState(false);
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
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [newShelf, setNewShelf] = useState("");
  const titleRef = useRef<HTMLInputElement | null>(null);
  const closeRef = useRef<() => void>(() => {});
  const closeCancel = useRef<() => void>(() => {});

  // Note zoom level (scoped strictly to note view: 60% - 200%)
  const [zoom, setZoom] = useState<number>(() => {
    try {
      const saved = localStorage.getItem("doit:note-zoom");
      if (saved) {
        const val = parseInt(saved, 10);
        if (!isNaN(val) && val >= 60 && val <= 200) return val;
      }
    } catch {}
    return 100;
  });

  const adjustZoom = useCallback((delta: number) => {
    setZoom((prev) => {
      const next = Math.max(60, Math.min(200, Math.round((prev + delta) / 10) * 10));
      try {
        localStorage.setItem("doit:note-zoom", next.toString());
      } catch {}
      return next;
    });
  }, []);

  const resetZoom = useCallback(() => {
    setZoom(100);
    try {
      localStorage.setItem("doit:note-zoom", "100");
    } catch {}
  }, []);

  // Measure the toolbar's width, but keep only how roomy it is: the drawer's width animates, and
  // storing every width along the way re-rendered this whole sheet on every frame of it.
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<ToolbarRoom>(() => toolbarRoom(width && width > 0 ? width : 580));

  useLayoutEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) setRoom(toolbarRoom(entry.contentRect.width));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const isTight = !isMaximized && room !== "roomy";
  const isVeryTight = !isMaximized && room === "cramped";

  // Load system fonts lazily only when the font dropdown opens, and cache for the session.
  useEffect(() => {
    if (!fontOpen || (cachedSystemFonts && cachedSystemFonts.length > 0)) return;
    let cancelled = false;
    void tauriApi.getSystemFonts().then((fonts) => {
      if (cancelled || !fonts || fonts.length === 0) return;
      cachedSystemFonts = fonts;
      setSystemFonts(fonts);
    });
    return () => {
      cancelled = true;
    };
  }, [fontOpen]);

  // Viewport detection hooks to ensure dropdowns never get clipped by window/panel boundaries
  // The toolbar scrolls horizontally (overflow clips absolute children), so the menu is anchored to the
  // trigger with fixed coordinates relative to the docked panel and capped to the panel's bottom edge.
  useLayoutEffect(() => {
    if (!fontOpen || !fontWrapRef.current) return;
    // viewport coordinates (the menu is portaled to <body>, so no clipping / containing-block surprises)
    const r = fontWrapRef.current.getBoundingClientRect();
    const w = 260;
    const left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
    const top = r.bottom + 6;
    const maxHeight = Math.max(260, Math.min(520, window.innerHeight - top - 16));
    setFontMenuStyle({ position: "fixed", left, top, right: "auto", maxHeight, width: `${w}px` });
  }, [fontOpen]);

  useLayoutEffect(() => {
    if (shelfOpen && shelfMenuRef.current) {
      const rect = shelfMenuRef.current.getBoundingClientRect();
      const style: React.CSSProperties = {};
      if (rect.left < 8) {
        style.left = 0;
        style.right = "auto";
      } else if (rect.right > window.innerWidth - 8) {
        style.right = 0;
        style.left = "auto";
      }
      setShelfMenuStyle(style);
    }
  }, [shelfOpen]);

  // Screen-Adaptive Minimum Threshold: 360px on compact screens, 420px on standard/high-res displays
  const getAdaptiveMinW = () => (window.innerWidth <= 1280 ? 360 : 420);

  // Interactive Resizable Right Panel
  const isResizing = useRef(false);
  const startX = useRef(0);
  const startWidth = useRef(width || 520);

  const handleResizeMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    isResizing.current = true;
    onResizeStateChange?.(true);
    startX.current = e.clientX;
    startWidth.current = width || frame.current?.offsetWidth || 520;

    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";

    let rafId = 0;
    let pendingW = startWidth.current;
    const cancelRaf = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const onMouseMove = (moveEvent: MouseEvent) => {
      if (!isResizing.current) return;
      const deltaX = startX.current - moveEvent.clientX;
      const minW = getAdaptiveMinW();
      const rawW = startWidth.current + deltaX;

      // Dragged past threshold snaps straight into maximize mode
      if (rawW >= window.innerWidth * 0.70 || rawW >= window.innerWidth - 300) {
        cancelRaf();
        isResizing.current = false;
        onResizeStateChange?.(false);
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
        onToggleMaximize?.();
        return;
      }

      // Preserve canvas breathing room so dashboard cards never get crushed
      const maxW = Math.max(minW, window.innerWidth - 64 - 480);
      pendingW = Math.round(Math.min(Math.max(rawW, minW), maxW));
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          if (isResizing.current) onResizeWidth?.(pendingW);
        });
      }
    };

    const onMouseUp = (upEvent: MouseEvent) => {
      if (!isResizing.current) return;
      cancelRaf();
      isResizing.current = false;
      onResizeStateChange?.(false);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);

      const deltaX = startX.current - upEvent.clientX;
      const minW = getAdaptiveMinW();
      const maxW = Math.max(minW, window.innerWidth - 64 - 480);
      const finalW = Math.round(Math.min(Math.max(startWidth.current + deltaX, minW), maxW));
      onResizeWidth?.(finalW);
      try {
        localStorage.setItem("doit.drawer_width", String(finalW));
      } catch {
        /* storage full or blocked */
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  const accent = accentFor(draft.category, shelves);

  /** Every edit goes to the workspace at once, so the note's card follows the typing; the
   *  workspace is what waits for a pause before writing the file. */
  const commit = (next: NoteItem) => {
    draftRef.current = next;
    setDraft(next);
    if (next.source_path) {
      // External file opened in place: autosave is OFF, only the Save button writes to disk
      dirtyRef.current = true;
      setDirty(true);
      void tauriApi.setExternalDirty(true);
      setSavedFlash(false);
      return;
    }
    commitRef.current(next);
  };

  const edit = (patch: Partial<NoteItem>) => {
    commit({ ...draftRef.current, ...patch, last_edited: Date.now() });
  };

  // The card's menu can settle or move this note while it is open; this sheet's next save must
  // not put it back.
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

  // MD Mode <-> Text Mode also flips the file extension (.md <-> .txt) on the next write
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
    }
  });

  useNoteZoomListeners(!editor.previewImage, adjustZoom);

  // ---- Right-side drawer slide-in: single spring-like curve, transform only ----
  // Decided once, at mount: App flips `instant` to true on the very next render, and re-running this
  // effect then cancelled the pending start. A hidden window (a file opened while DoIT was in the
  // background) gets no animation frames, so it always lost that race and the sheet stayed parked
  // off-screen. The timer covers the missing frames.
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
    const el = frame.current;
    el?.focus({ preventScroll: true });
    if (!note.title) {
      requestAnimationFrame(() => titleRef.current?.focus({ preventScroll: true }));
    }
    // run once on mount only: a later save must never pull focus off a line
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (editor.previewImage) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        if (event.key === "=" || event.key === "+" || event.code === "NumpadAdd" || event.code === "Equal") {
          event.preventDefault();
          event.stopPropagation();
          adjustZoom(10);
          return;
        }
        if (event.key === "-" || event.key === "_" || event.code === "NumpadSubtract" || event.code === "Minus") {
          event.preventDefault();
          event.stopPropagation();
          adjustZoom(-10);
          return;
        }
        if (event.key === "0" || event.code === "Numpad0" || event.code === "Digit0") {
          event.preventDefault();
          event.stopPropagation();
          resetZoom();
          return;
        }
      }

      if (event.key === "Escape") {
        event.preventDefault();
        if (fontOpen || shelfOpen) {
          setFontOpen(false);
          setShelfOpen(false);
          return;
        }
        closeRef.current();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [editor.previewImage, fontOpen, shelfOpen, adjustZoom, resetZoom]);

  useEffect(() => {
    return () => {
      if (draftRef.current.source_path) void tauriApi.setExternalDirty(false);
      window.clearTimeout(phaseTimer.current);
      closeCancel.current();
      if (!deleted.current && !draftRef.current.source_path) {
        commitRef.current(draftRef.current);
      }
    };
  }, []);

  const close = () => {
    if (closing.current) return;
    if (draftRef.current.source_path && dirtyRef.current && !window.confirm("Discard unsaved changes to this file?")) return;
    closing.current = true;

    // Drop trailing empty lines only; blank lines between paragraphs are real content
    const cur = draftRef.current;
    let prunedContent = [...cur.content];
    while (prunedContent.length > 1 && prunedContent[prunedContent.length - 1].text.trim() === "") {
      prunedContent.pop();
    }
    if (prunedContent.length === 0) {
      prunedContent = [{ id: uid("line"), text: "", is_todo: cur.content[0]?.is_todo ?? false, completed: false }];
    }
    const cleanFinal = { ...cur, content: prunedContent };
    draftRef.current = cleanFinal;
    if (!cleanFinal.source_path) commitRef.current(cleanFinal);

    if (frame.current) frame.current.style.pointerEvents = "none";
    // Straight to "out": a transition takes its timing from the new style, so leaving "settled"
    // (no transition) needs no intermediate frame. The drawer floats free on the same render.
    setPhase("out");
    onClosing?.();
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

  const addShelf = () => {
    const name = newShelf.trim().slice(0, SHELF_NAME_MAX);
    if (!name) return;
    edit({ category: name });
    setNewShelf("");
    setShelfOpen(false);
  };

  const body = draft.content;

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
    const anchor = info.rect ?? toolbarRef.current?.getBoundingClientRect() ?? new DOMRect(120, 120, 40, 24);
    setDuePicker({ element: info.element, dueDate: info.dueDate, rect: anchor });
  };

  const tasks = {
    total: body.filter((item) => item.is_todo).length,
    done: body.filter((item) => item.is_todo && item.completed).length
  };
  const noteTags = useMemo(() => extractNoteTags(draft), [draft.title, draft.content]);

  return (
    <>
      <div
        ref={frame}
        data-slot="note-sheet"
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
          // Fixed width/height so text never rewraps while the drawer slides open/closed.
          width: width && !isMaximized && !isBottomMode ? `${width}px` : "100%",
          height: !isMaximized && isBottomMode ? "54vh" : "100%",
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
        className="relative z-30 flex flex-col h-full w-full overflow-visible rounded-[22px] glass-sheet outline-none border border-white/10 shadow-[0_30px_90px_rgba(0,0,0,0.6)]"
      >
        {/* Interactive Resizable Handle Rail */}
        {!isMaximized && !isBottomMode && (
          <div
            onMouseDown={handleResizeMouseDown}
            data-slot="sheet-resize"
            className="w-1 cursor-col-resize bg-white/10 hover:bg-white/30 transition-colors duration-150 absolute top-0 left-0 h-full z-40 select-none group/resize"
            title="Drag to resize editor panel"
          >
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-0.5 h-8 rounded-full bg-white/20 group-hover/resize:bg-white/50 transition-colors" />
          </div>
        )}
        <div className="h-[2px] shrink-0" style={{ backgroundColor: accent }} />

        {/* Row 1: Context & Window Controls */}
        <div className={cx(
          "flex w-full shrink-0 items-center justify-between gap-x-2 pt-2 pb-1 overflow-visible pointer-events-auto",
          isMaximized ? "min-h-[52px] px-6" : "min-h-[46px] px-3.5 sm:px-4",
        )}>
          <div className="flex min-w-0 max-w-[260px] shrink items-center gap-2">
            {external ? (
              <span
                title={draft.source_path}
                className={cx(
                  "flex items-center gap-1.5 truncate rounded-md font-mono tracking-[0.06em] text-ink-3",
                  isMaximized ? "h-7.5 max-w-[280px] px-2 text-[11px]" : "h-6 max-w-[220px] px-1.5 text-[9.5px]",
                )}
              >
                <span className="size-[4px] shrink-0 rounded-full bg-white/60" />
                <span className="truncate">{(draft.source_path || "").split(/[\\/]/).pop()}</span>
              </span>
            ) : (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShelfOpen((v) => !v)}
                data-slot="shelf-picker"
                className={cx(
                  "flex items-center gap-1.5 rounded-lg font-mono uppercase tracking-[0.11em] text-ink-3 transition-colors hover:bg-white/[0.08] hover:text-ink-1 shrink-0 bg-white/[0.04] cursor-pointer",
                  isMaximized ? "h-8 px-3 text-[11px]" : "h-6.5 px-2 text-[9.5px]",
                )}
              >
                <span className={cx("shrink-0 rounded-full", isMaximized ? "size-[6px]" : "size-[5px]")} style={{ backgroundColor: accent }} />
                <span className={cx("fade-end overflow-hidden whitespace-nowrap", isMaximized ? "max-w-[200px]" : "max-w-[120px]")}>{cleanText(draft.category)}</span>
                <ChevronDown size={isMaximized ? 12 : 10} />
              </button>

              {shelfOpen && (
                <>
                  <div className="fixed inset-0 z-40" onPointerDown={() => setShelfOpen(false)} />
                  <div
                    ref={shelfMenuRef}
                    style={shelfMenuStyle}
                    className="absolute left-0 top-8 z-50 w-[220px] rounded-[14px] bg-[#14151a] border border-white/20 p-2 shadow-[0_25px_60px_rgba(0,0,0,0.95)]"
                  >
                    <div className="micro px-2 pb-1.5 pt-1">Move to shelf</div>
                    {shelves.map((shelf) => (
                      <button
                        key={shelf}
                        type="button"
                        onClick={() => {
                          edit({ category: shelf });
                          setShelfOpen(false);
                        }}
                        className={cx(
                          "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[12px]",
                          shelf === draft.category
                            ? "bg-white/[0.08] text-ink-1"
                            : "text-ink-3 hover:bg-white/[0.06] hover:text-ink-1",
                        )}
                      >
                        <span className="truncate">{shelf}</span>
                        {shelf === draft.category && <Check size={11} className="ml-auto" />}
                      </button>
                    ))}
                    <div className="my-1 h-px bg-white/[0.07]" />
                    <div className="flex items-center gap-1 px-1 pb-1">
                      <input
                        value={newShelf}
                        onChange={(event) => setNewShelf(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") addShelf();
                        }}
                        placeholder="New shelf"
                        className="h-7 min-w-0 flex-1 rounded-md bg-white/[0.05] px-2 text-[11.5px] text-ink-1 outline-none placeholder:text-ink-4"
                      />
                      <button
                        type="button"
                        onClick={addShelf}
                        aria-label="Create shelf"
                        className="grid size-7 place-items-center rounded-md text-ink-3 hover:bg-white/[0.08] hover:text-ink-1"
                      >
                        <Plus size={12} />
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>

            )}
          </div>

          {/* Right: Window Controls (Trash, Maximize, Close) */}
          <div className="flex shrink-0 items-center gap-1.5 pointer-events-auto">
            {!external && onSettledChange && (
              <button
                type="button"
                onClick={toggleSettled}
                aria-label={draft.is_settled ? "Bring note back" : "Settle note"}
                data-slot="settle-tick"
                className={cx("icon-btn cursor-pointer", isMaximized ? "!size-8.5" : "!size-7")}
                title={draft.is_settled ? "Bring back to its shelf" : "Settle: put away, search still finds it"}
              >
                {draft.is_settled ? <Undo2 size={isMaximized ? 15 : 12.5} /> : <CircleCheck size={isMaximized ? 15 : 12.5} />}
              </button>
            )}
            {!external && (
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(true)}
                aria-label="Delete note"
                className={cx(
                  "icon-btn hover:!text-red-400 hover:!bg-red-500/10 cursor-pointer",
                  isMaximized ? "!size-8.5" : "!size-7",
                )}
                title="Delete note"
              >
                <Trash size={isMaximized ? 15 : 12.5} />
              </button>
            )}
            {onToggleMaximize && (
              <button
                type="button"
                onClick={onToggleMaximize}
                aria-label={isMaximized ? "Restore panel size" : "Maximize note"}
                className={cx("icon-btn cursor-pointer", isMaximized ? "!size-8.5" : "!size-7")}
                title={isMaximized ? "Restore panel size" : "Maximize note"}
              >
                {isMaximized ? <Minimize2 size={15} /> : <Maximize2 size={12.5} />}
              </button>
            )}
            <button
              type="button"
              onClick={close}
              aria-label="Close note"
              className={cx("icon-btn cursor-pointer", isMaximized ? "!size-8.5" : "!size-7")}
            >
              <X size={isMaximized ? 15.5 : 13} />
            </button>
          </div>
        </div>

        {/* Row 2: Mode Toggle & Formatting Tools */}
        <div
          ref={toolbarRef}
          data-slot="sheet-toolbar"
          className={cx(
            "flex w-full shrink-0 items-center justify-between pb-2 pt-1 overflow-x-auto scrollbar-none pointer-events-auto border-b border-white/[0.06]",
            isMaximized ? "px-6 gap-2" : (isVeryTight ? "px-2.5 gap-1" : "px-3 sm:px-4 gap-1.5"),
          )}
        >
          <div className="flex items-center gap-1 shrink-0">
            <ModeToggle rawMode={rawMode} onChange={setMode} compact={isTight} large={isMaximized} />
            {external && (
              <div className="flex min-w-0 items-center gap-1.5">
                {saveError && (
                  <span className="max-w-[140px] truncate text-[10px] text-red-400" title={saveError}>
                    {saveError}
                  </span>
                )}
                {dirty && !savedFlash && <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-ink-4">Unsaved</span>}
                <button
                  type="button"
                  onClick={() => void saveExternal()}
                  data-dirty={dirty || undefined}
                  title="Save to the original file (Ctrl+S)"
                  className={cx(
                    "flex items-center gap-1.5 rounded-[6px] border font-medium transition-colors duration-150",
                    isMaximized ? "h-7.5 px-2.5 text-[11.5px]" : "h-6.5 px-2 text-[10.5px]",
                    dirty
                      ? "border-white bg-white text-black hover:bg-white/90"
                      : "border-white/[0.14] text-ink-3 hover:border-white/30 hover:text-ink-1",
                  )}
                >
                  <Save size={isMaximized ? 13 : 11.5} />
                  {savedFlash ? "Saved" : "Save"}
                </button>
              </div>
            )}
          </div>

          {!rawMode && (
          <div
            className={cx(
              "flex shrink-0 items-center overflow-visible pointer-events-auto",
              isVeryTight ? "gap-0.5" : "gap-1",
            )}
          >
            <div ref={fontWrapRef} className="relative pointer-events-auto">
              <button
                type="button"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setFontOpen((v) => !v);
                }}
                className={cx(
                  "flex items-center gap-1 rounded-md text-ink-3 transition-colors duration-150 ease-[var(--ease-out)] hover:bg-white/[0.06] hover:text-ink-1 cursor-pointer pointer-events-auto shrink-0",
                  isMaximized ? "h-8.5 px-2.5 text-[12px]" : (isVeryTight ? "h-6.5 px-1 text-[10.5px]" : "h-7 px-1.5 text-[11px]"),
                )}
                title={`Note typeface: ${cleanText(draft.font_family) || "Instrument Sans"}`}
              >
                <Type size={isMaximized ? 14.5 : (isVeryTight ? 11.5 : 12.5)} className="shrink-0" />
                <span
                  className={cx(
                    "truncate overflow-hidden inline-block",
                    isMaximized
                      ? "max-w-[140px] opacity-100 ml-1.5"
                      : (!isTight ? "max-w-[85px] opacity-100 hidden sm:inline-block ml-1" : "hidden"),
                  )}
                >
                  {cleanText(draft.font_family) || "Instrument Sans"}
                </span>
              </button>

              {fontOpen && createPortal(
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setFontOpen(false);
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setFontOpen(false);
                    }}
                  />
                  <div
                    ref={fontMenuRef}
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    style={fontMenuStyle}
                    className="z-50 w-[240px] max-h-[380px] sm:max-h-[440px] overflow-y-auto scrollbar-thin rounded-[14px] bg-[#14151a] border border-white/20 p-2 shadow-[0_25px_60px_rgba(0,0,0,0.95)] pointer-events-auto overscroll-contain flex flex-col"
                  >
                    <div className="shrink-0">
                      <div className="text-[10px] font-mono uppercase tracking-[0.12em] text-ink-4 px-2 py-1 select-none">
                        Font Presets
                      </div>
                      {NOTE_FONTS.map((font) => (
                        <button
                          key={font.name}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            edit({ font_family: font.name });
                            if (editor.bodyRef.current) {
                              editor.bodyRef.current.style.fontFamily = font.stack;
                              editor.bodyRef.current.focus();
                            }
                            setFontOpen(false);
                          }}
                          className={cx(
                            "flex h-7.5 w-full items-center justify-between rounded-md px-2 text-left text-[12.5px] cursor-pointer pointer-events-auto",
                            font.name === draft.font_family
                              ? "bg-white/[0.08] text-white"
                              : "text-ink-2 hover:bg-white/[0.06] hover:text-white",
                          )}
                          style={{ fontFamily: font.stack }}
                        >
                          <span className="truncate">{font.label}</span>
                          {font.name === draft.font_family && <Check size={11} />}
                        </button>
                      ))}
                      <div className="my-1.5 h-px bg-white/10" />
                    </div>

                    <div className="flex flex-col flex-1">
                      <div className="sticky -top-2 bg-[#14151a]/95 backdrop-blur-md z-10 pt-1 pb-1 px-1 border-b border-white/10 select-none shadow-sm -mx-1">
                        <div className="flex items-center justify-between px-1 pb-1 select-none">
                          <span className="text-[10px] font-mono uppercase tracking-[0.12em] text-ink-4">
                            System Fonts ({filteredSystemFonts.length})
                          </span>
                        </div>
                        <div className="px-1 pb-1">
                          <input
                            type="text"
                            value={fontSearch}
                            onChange={(e) => setFontSearch(e.target.value)}
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={(e) => e.stopPropagation()}
                            placeholder="Search installed fonts..."
                            className="w-full h-7 rounded-lg bg-white/[0.05] border border-white/15 px-2 text-[11px] text-ink-1 placeholder:text-ink-4 outline-none focus:border-white/30"
                          />
                        </div>
                      </div>

                      <div className="pt-1.5 px-0.5 space-y-0.5">
                        {filteredSystemFonts.length === 0 ? (
                          <div className="px-2 py-3 text-center text-[11px] text-ink-4">
                            {systemFonts.length === 0 ? "Loading system fonts..." : "No matching fonts found"}
                          </div>
                        ) : (
                          filteredSystemFonts.map((fontName) => {
                            const isCurrent = (draft.font_family || "").toLowerCase() === fontName.toLowerCase();
                            return (
                              <button
                                key={fontName}
                                type="button"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  edit({ font_family: fontName });
                                  if (editor.bodyRef.current) {
                                    editor.bodyRef.current.style.fontFamily = fontStack(fontName);
                                    editor.bodyRef.current.focus();
                                  }
                                  setFontOpen(false);
                                }}
                                className={cx(
                                  "flex h-7 w-full items-center justify-between rounded-md px-2 text-left text-[12px] cursor-pointer pointer-events-auto",
                                  isCurrent
                                    ? "bg-white/[0.08] text-white"
                                    : "text-ink-2 hover:bg-white/[0.06] hover:text-white",
                                )}
                                style={{ fontFamily: fontStack(fontName) }}
                              >
                                <span className="truncate">{fontName}</span>
                                {isCurrent && <Check size={11} className="shrink-0 ml-1.5" />}
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  </div>
                </>,
 document.body,
 )}
            </div>

            <span className={cx("h-3.5 w-px bg-white/[0.08] shrink-0", isVeryTight ? "mx-0" : "mx-0.5")} />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.format("bold")}
              aria-label="Toggle Bold"
              title="Bold text (Ctrl+B)"
              data-active={editor.bold || undefined}
              className={cx(
                "icon-btn cursor-pointer shrink-0",
                isMaximized ? "!size-8.5" : (isVeryTight ? "!size-6.5" : "!size-7"),
                editor.bold && "!bg-white/20 !text-white",
              )}
            >
              <Bold size={isMaximized ? 14.5 : (isVeryTight ? 11.5 : 12.5)} weight="bold" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.format("italic")}
              aria-label="Toggle Italic"
              title="Italic text (Ctrl+I)"
              data-active={editor.italic || undefined}
              className={cx(
                "icon-btn cursor-pointer shrink-0",
                isMaximized ? "!size-8.5" : (isVeryTight ? "!size-6.5" : "!size-7"),
                editor.italic && "!bg-white/20 !text-white",
              )}
            >
              <Italic size={isMaximized ? 14.5 : (isVeryTight ? 11.5 : 12.5)} weight="bold" />
            </button>

            <span className={cx("h-3.5 w-px bg-white/[0.08] shrink-0", isVeryTight ? "mx-0" : "mx-0.5")} />
            <HeadingSelect
              compact={isTight}
              large={isMaximized}
              editorRef={editor.bodyRef}
              onSelect={(level) => editor.run((ed) => applyHeading(ed, level))}
            />

            <InsertMenu
              editorRef={editor.bodyRef}
              onInsertTable={() => editor.run((ed) => insertTableAtCaret(ed))}
              onInsertTask={() => editor.run((ed) => applyTask(ed))}
              onInsertOrderedList={() => editor.run((ed) => applyOrderedList(ed))}
              onInsertBlockquote={() => editor.run((ed) => applyBlockquote(ed))}
              onInsertCode={() => editor.run((ed) => insertCodeBlockAtCaret(ed))}
              onInsertDefinitionList={() => editor.run((ed) => applyDefinitionList(ed))}
              onAttachImage={() => fileInputRef.current?.click()}
              onInsertInlineCode={() => editor.run((ed) => applyInlineCode(ed))}
              onInsertLink={() => editor.run((ed) => applyLink(ed))}
              onInsertFootnote={() => editor.run((ed) => applyFootnote(ed))}
              onInsertStrikethrough={() => editor.run((ed) => applyStrikethrough(ed))}
              onInsertHighlight={() => editor.run((ed) => applyHighlight(ed))}
              onInsertSubscript={() => editor.run((ed) => applySubscript(ed))}
              onInsertSuperscript={() => editor.run((ed) => applySuperscript(ed))}
              onSetDueDate={openLineDuePicker}
              onSaveAsTemplate={
                onSaveAsTemplate
                  ? () => {
                      setTplName(cleanText(draftRef.current.title) || "Custom Template");
                      setSaveTplOpen(true);
                    }
                  : undefined
              }
              onExportPdf={() => {
                void exportNoteAsPdf(draftRef.current, editor.bodyRef.current).catch((err) => console.error("PDF export failed:", err));
              }}
              hasMedia={hasGallery(draft)}
              large={isMaximized}
              compact={isVeryTight}
              onOpenChange={(isOpen) => {
                if (isOpen) editor.closeEmojiPicker();
              }}
            />

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                editor.toggleEmojiPicker(rect);
              }}
              aria-label="Emoji Picker"
              title="Insert Emoji (:name:)"
              data-active={Boolean(editor.emojiAnchor) || undefined}
              className={cx(
                "icon-btn cursor-pointer shrink-0",
                isMaximized ? "!size-8.5" : (isVeryTight ? "!size-6.5" : "!size-7"),
                Boolean(editor.emojiAnchor) && "!bg-white/20 !text-white",
              )}
            >
              <Smile size={isMaximized ? 14.5 : (isVeryTight ? 11.5 : 12.5)} weight="bold" />
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                const selected = e.target.files ? Array.from(e.target.files) : [];
                if (selected.length > 0) editor.insertImages(selected, "Attached Image");
                requestAnimationFrame(() => {
                  if (fileInputRef.current) fileInputRef.current.value = "";
                });
              }}
            />

            <span className={cx("h-3.5 w-px bg-white/[0.08] shrink-0", isVeryTight ? "mx-0" : "mx-0.5")} />
            <div
              className={cx(
                "flex items-center rounded-lg bg-white/[0.04] border border-white/10 shrink-0 select-none",
                isMaximized ? "h-8.5 gap-1 px-1.5" : (isVeryTight ? "h-6.5 gap-0.5 px-0.5" : "h-7 gap-0.5 px-1"),
              )}
              title="Note zoom: Ctrl+ to zoom in, Ctrl- to zoom out, Ctrl 0 to reset"
              data-slot="zoom"
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => adjustZoom(-10)}
                aria-label="Zoom out"
                title="Zoom out (Ctrl -)"
                className={cx(
                  "grid place-items-center rounded text-ink-4 hover:text-white hover:bg-white/10 transition-colors cursor-pointer",
                  isMaximized ? "size-6.5" : (isVeryTight ? "size-4.5" : "size-5"),
                )}
              >
                <ZoomOut size={isMaximized ? 13 : (isVeryTight ? 9.5 : 11)} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={resetZoom}
                aria-label="Reset zoom"
                title="Reset zoom to 100% (Ctrl 0)"
                className={cx(
                  "font-mono tabular-nums text-ink-3 hover:text-white transition-colors cursor-pointer",
                  isMaximized ? "text-[11.5px] px-1" : (isVeryTight ? "text-[9px] px-0.5" : "text-[10px] px-1"),
                )}
              >
                {zoom}%
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => adjustZoom(10)}
                aria-label="Zoom in"
                title="Zoom in (Ctrl +)"
                className={cx(
                  "grid place-items-center rounded text-ink-4 hover:text-white hover:bg-white/10 transition-colors cursor-pointer",
                  isMaximized ? "size-6.5" : (isVeryTight ? "size-4.5" : "size-5"),
                )}
              >
                <ZoomIn size={isMaximized ? 13 : (isVeryTight ? 9.5 : 11)} />
              </button>
            </div>

            </div>
          )}
        </div>

        <div
          className={cx("scroll min-h-0 flex-1 overflow-y-auto overflow-x-auto", isMaximized ? "px-8 md:px-12" : "px-6")}
          style={{ contain: "layout paint", overscrollBehaviorY: "contain" }}
        >
          <div
            className={cx("mx-auto w-full pb-8 pt-2 origin-top", isMaximized ? "max-w-[960px] pt-4" : "max-w-[760px]")}
            style={zoom !== 100 ? { zoom: `${zoom}%` } : undefined}
          >
            <input
              ref={titleRef}
              value={draft.title ?? ""}
              onChange={(event) => edit({ title: event.target.value })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "ArrowDown") {
                  if (rawMode) {
                    const textarea = frame.current?.querySelector("textarea");
                    if (textarea) {
                      e.preventDefault();
                      textarea.focus();
                      textarea.setSelectionRange(0, 0);
                      return;
                    }
                  } else if (editor.bodyRef.current) {
                    e.preventDefault();
                    placeCaretAtEditorStart(editor.bodyRef.current);
                    return;
                  }
                }
              }}
              data-undo="title"
              data-slot="note-title"
              placeholder="Untitled"
              aria-label="Note title"
              className={cx(
                "w-full bg-transparent tracking-[-0.032em] text-ink-1 outline-none placeholder:text-ink-4/70",
                isMaximized ? "text-[36px] leading-[1.16] py-2 mb-2" : "text-[27px] leading-[1.18]",
              )}
              style={{
                fontFamily: fontStack(draft.font_family),
                fontWeight: 560
              }}
            />

            {saveTplOpen && onSaveAsTemplate && (
              <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-[var(--l-border,rgba(255,255,255,0.12))] bg-[var(--hover)] px-3 py-2 text-[12px]">
                <span className="font-medium text-ink-2">Save as template:</span>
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
                  placeholder="Template name"
                  className="h-7 min-w-[140px] flex-1 rounded-lg border border-[var(--l-border,rgba(255,255,255,0.15))] bg-transparent px-2 text-ink-1 outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (tplName.trim()) {
                      onSaveAsTemplate(tplName.trim(), contentToMarkdown(draftRef.current.content));
                      setSaveTplOpen(false);
                    }
                  }}
                  className="btn h-7 px-2.5 text-[11.5px]"
                  data-variant="primary"
                >
                  Save
                </button>
                <button type="button" onClick={() => setSaveTplOpen(false)} className="btn h-7 px-2 text-[11.5px]">
                  Cancel
                </button>
              </div>
            )}

            {externalConflict && onResolveConflict && (
              <div className="ui-sheet-banner mb-3" data-tone="warning">
                <span className="min-w-0 flex-1 text-[12px]">
                  Updated externally on disk. Choose which version to keep:
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button type="button" onClick={() => onResolveConflict("reload")} className="btn h-7 px-2.5 text-[11.5px]" data-variant="primary">
                    Reload
                  </button>
                  <button type="button" onClick={() => onResolveConflict("keep")} className="btn h-7 px-2.5 text-[11.5px]">
                    Keep mine
                  </button>
                  <button type="button" onClick={() => onResolveConflict("copy")} className="btn h-7 px-2.5 text-[11.5px]">
                    Save copy
                  </button>
                </div>
              </div>
            )}

            {priorDaily && carryOverList.length > 0 && onCarryOverTasks && (
              <div className="ui-sheet-banner mb-3">
                <span className="min-w-0 flex-1 text-[12px]">
                  {carryOverList.length} unfinished {carryOverList.length === 1 ? "task" : "tasks"} from {priorDaily.title}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      onCarryOverTasks(priorDaily.id, draft.id, carryOverList, "move");
                      dismissCarryOver();
                    }}
                    className="btn h-7 px-2.5 text-[11.5px]"
                    data-variant="primary"
                  >
                    Move here
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onCarryOverTasks(priorDaily.id, draft.id, carryOverList, "copy");
                      dismissCarryOver();
                    }}
                    className="btn h-7 px-2.5 text-[11.5px]"
                  >
                    Copy
                  </button>
                  <button type="button" onClick={dismissCarryOver} className="btn h-7 px-2 text-[11.5px]">
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            <NoteGallery editor={editor} variant="sheet" />

            <div data-slot="title-rule" className="rule my-5" />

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
          <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto no-scrollbar border-t border-[var(--l-border,rgba(255,255,255,0.06))] px-6 py-1.5">
            {noteTags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => onSelectTag(tag)}
                title={`Filter notes by #${tag}`}
                className="ui-card-tag shrink-0"
              >
                #{tag}
              </button>
            ))}
          </div>
        )}

        <div data-slot="sheet-footer" className="flex h-10 shrink-0 items-center justify-between gap-6 px-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <span className="truncate font-mono text-[9px] uppercase tracking-[0.1em] text-ink-4">
            Last edited {fullStamp(draft.last_edited)}
          </span>
          <div className="flex shrink-0 items-center gap-2 font-mono text-[9px] uppercase tracking-[0.1em] text-ink-4">
            {zoom !== 100 && (
              <>
                <button
                  type="button"
                  onClick={resetZoom}
                  className="hover:text-white transition-colors cursor-pointer text-ink-3"
                  title="Click to reset zoom (Ctrl 0)"
                >
                  Zoom: {zoom}%
                </button>
                <span className="h-3 w-px bg-white/10" />
              </>
            )}
            {isModern ? (
              tasks.total > 0 && <span>{tasks.done} of {tasks.total} done</span>
            ) : (
              <>
                <span>
                  {tasks.done}/{tasks.total} closed
                </span>
                <span className="mx-1 h-3 w-px bg-white/10" />
                <CornerDownLeft size={10} />
                new line | esc
              </>
            )}
          </div>
        </div>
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

      {/* Theme-matched destructive action confirmation modal */}
      {showDeleteConfirm && isModern && (
        <ModernConfirm
          title={`Delete “${cleanText(draft.title) || "Untitled"}”?`}
          body="It moves to Trash for 30 days."
          confirmLabel="Delete"
          onCancel={() => setShowDeleteConfirm(false)}
          onConfirm={() => {
            setShowDeleteConfirm(false);
            deleted.current = true;
            onDelete(draftRef.current);
            onClose();
          }}
        />
      )}
      {showDeleteConfirm && !isModern && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-150"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setShowDeleteConfirm(false)}
        >
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="w-[calc(100%-32px)] max-w-[340px] min-w-[220px] rounded-2xl border border-white/15 bg-[#14151a] p-5 shadow-[0_25px_60px_rgba(0,0,0,0.95)] text-center whitespace-normal break-words select-text animate-in zoom-in-95 duration-150"
          >
            <div className="mx-auto mb-3 grid size-10 place-items-center rounded-xl bg-red-500/10 text-red-400">
              <Trash size={18} />
            </div>
            <h3 className="text-[14px] font-semibold text-white tracking-tight whitespace-normal">
              Delete this note?
            </h3>
            <p className="mt-1.5 text-[12px] text-ink-3 leading-relaxed whitespace-normal break-words px-1">
              Are you sure you want to delete this note?
              <span className="block mt-0.5 text-ink-4">This action cannot be undone.</span>
            </p>
            <div className="mt-5 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                className="h-8 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] text-[12px] font-medium text-ink-1 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowDeleteConfirm(false);
                  deleted.current = true;
                  onDelete(draftRef.current);
                  onClose();
                }}
                className="h-8 rounded-xl bg-red-500/20 hover:bg-red-500/30 border border-red-500/30 text-[12px] font-medium text-red-200 transition-colors cursor-pointer"
              >
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
