import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Mark } from "./Mark";
import { HeadingSelect } from "./HeadingSelect";
import { InsertMenu } from "./InsertMenu";
import { ModeToggle } from "./ModeToggle";
import { exportNoteAsPdf } from "../lib/pdfExport";
import {
  ArrowLeftIcon as ArrowLeft,
  ArrowUpRightIcon as ArrowUpRight,
  CalendarDotsIcon as CalendarDays,
  FilePdfIcon,
  ArrowSquareInIcon as FolderInput,
  TextBIcon as Bold,
  CheckIcon as Check,
  CaretDownIcon as ChevronDown,
  TextItalicIcon as Italic,
  MinusIcon as Minus,
  NotePencilIcon as SquarePen,
  PlusIcon as Plus,
  MagnifyingGlassIcon as Search,
  SmileyIcon as Smile,
  TrashIcon as Trash,
  TextTIcon as Type,
  XIcon as X,
  MagnifyingGlassPlusIcon as ZoomIn,
  MagnifyingGlassMinusIcon as ZoomOut,
} from "@phosphor-icons/react";
import {
  NOTE_FONTS,
  NoteItem,
  fontStack,
  tauriApi,
} from "../api/tauriBridge";
import { useWorkspace } from "../hooks/useWorkspace";
import { EditorOverlays, NoteBody, NoteGallery, useNoteEditor } from "../editor";
import { useNoteZoomListeners } from "../editor/useNoteEditor";
import { applyShortcutSettings } from "../lib/shortcuts";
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
  setMarkdownBaseDir,
  placeCaretAtEditorStart,
} from "../lib/format";
import { applyThemeSettings, isModern, pick } from "../platform";
import { ModernConfirm } from "../platform/modern/ModernConfirm";
import { ModernDockHome } from "../platform/modern/ModernDockHome";
import { ModernNoteMenu } from "../platform/modern/ModernNoteMenu";
import { ModernShelfPicker } from "../platform/modern/ModernShelfPicker";
import { accentFor, cleanText, cx, relativeShort, titleMatches } from "../lib/text";


/**
 * The panel's open and close animation: it grows out of the pill's footprint and shrinks back onto
 * the pill's body (the drawn pill is 172x36 centred in its 200x52 window), in the corner it grows from.
 */
function dockGrowth(quadrant: { grow_x: "right" | "left" | "center"; grow_y: "down" | "up" }): React.CSSProperties {
  const footprint = { w: 200, h: 52, bodyW: 172, bodyH: 36 };
  const side = (grow: "right" | "left" | "center", w: number, edge: number) => {
    const far = `calc(100% - ${edge + w}px)`;
    return grow === "right" ? [`${edge}px`, far] : grow === "left" ? [far, `${edge}px`] : [`calc(50% - ${w / 2}px)`, `calc(50% - ${w / 2}px)`];
  };
  const across = side(quadrant.grow_x, footprint.w, 0);
  const body = side(quadrant.grow_x, footprint.bodyW, (footprint.w - footprint.bodyW) / 2);
  const up = quadrant.grow_y === "up";
  const pair = (h: number, edge: number) => (up ? [`calc(100% - ${edge + h}px)`, `${edge}px`] : [`${edge}px`, `calc(100% - ${edge + h}px)`]);
  const down = pair(footprint.h, 0);
  const bodyDown = pair(footprint.bodyH, (footprint.h - footprint.bodyH) / 2);
  return {
    "--dock-il": across[0], "--dock-ir": across[1], "--dock-it": down[0], "--dock-ib": down[1],
    "--dock-end-il": body[0], "--dock-end-ir": body[1], "--dock-end-it": bodyDown[0], "--dock-end-ib": bodyDown[1],
  } as React.CSSProperties;
}

export function TrayCompanion() {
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
  const [phase, setPhase] = useState<"pre" | "in" | "open" | "out">("pre");
  const shownRef = useRef(false);
  const closingRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const openRafRef = useRef<number | null>(null);
  const collapsingRef = useRef(false);
  const modeRef = useRef<"switching" | "panel" | "pill">("switching");
  const [mode, setMode] = useState<"switching" | "panel" | "pill">("switching");
  const changeMode = useCallback((next: "switching" | "panel" | "pill") => {
    modeRef.current = next;
    setMode(next);
  }, []);
  const [drawerOpen, setDrawerOpen] = useState(pick(true, false));
  const [filter, setFilter] = useState("");
  const [selectedShelf, setSelectedShelf] = useState<string | null>(null);
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
  const activeNoteIdRef = useRef<string | null>(null);
  activeNoteIdRef.current = activeNoteId;
  useEffect(() => {
    setWorkspaceActiveNoteId(activeNoteId);
    return () => setWorkspaceActiveNoteId(null);
  }, [activeNoteId, setWorkspaceActiveNoteId]);
  const [historyStack, setHistoryStack] = useState<string[]>([]);
  const visibilityLockRef = useRef<number>(0);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const persistDockNote = (id: string | null) => {
    try {
      if (id) localStorage.setItem("doit.dock_active_note", id);
      else localStorage.removeItem("doit.dock_active_note");
    } catch {}
  };

  // Navigation helpers with proper history stack
  const openNoteById = (id: string) => {
    persistDockNote(id);
    setActiveNoteId((current) => {
      if (current && current !== id) {
        setHistoryStack((prev) => [...prev, current]);
      }
      return id;
    });
  };

  const handleBack = () => {
    if (historyStack.length === 0) {
      persistDockNote(null);
      setActiveNoteId(null);
      return;
    }
    const nextStack = [...historyStack];
    const previousId = nextStack.pop() ?? null;
    setHistoryStack(nextStack);
    persistDockNote(previousId);
    setActiveNoteId(previousId);
  };

  // If active note no longer exists, step back or clear it
  useEffect(() => {
    if (activeNoteId && notes.length > 0) {
      if (!notes.some((n) => n.id === activeNoteId)) {
        handleBack();
      }
    }
  }, [notes, activeNoteId]);

  // Transition debouncing lock
  const isTransitioning = useRef(false);

  // Formatting popovers
  const [fontOpen, setFontOpen] = useState(false);
  const fontTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [fontMenuStyle, setFontMenuStyle] = useState<React.CSSProperties>({});
  const titleRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (fontOpen && fontTriggerRef.current) {
      const rect = fontTriggerRef.current.getBoundingClientRect();
      // portaled to <body>: viewport coordinates, clamped inside the window on every side
      const w = 240;
      const left = Math.max(8, Math.min(rect.right - w, window.innerWidth - w - 8));
      const top = rect.bottom + 6;
      const maxHeight = Math.max(220, Math.min(460, window.innerHeight - top - 12));
      setFontMenuStyle({ position: "fixed", left, top, maxHeight, width: `${w}px` });
    }
  }, [fontOpen]);

  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  const [fontSearch, setFontSearch] = useState("");
  const filteredSystemFonts = useMemo(() => {
    if (!fontSearch.trim()) return systemFonts;
    const q = fontSearch.toLowerCase();
    return systemFonts.filter((f) => f.toLowerCase().includes(q));
  }, [systemFonts, fontSearch]);

  useEffect(() => {
    void tauriApi.getSystemFonts().then((fonts) => {
      if (fonts && fonts.length > 0) {
        setSystemFonts(fonts);
      }
    });
  }, []);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [shelfOpen, setShelfOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const grabScrollRef = useRef<HTMLDivElement | null>(null);
  const dragScrollState = useRef({ isDown: false, startX: 0, scrollLeft: 0, moved: false });

  const activeNote = useMemo(
    () => notes.find((n) => n.id === activeNoteId) ?? null,
    [notes, activeNoteId],
  );

  const editor = useNoteEditor({
    note: activeNote,
    edit: (changes) => editActive(changes),
    titleRef,
    syncVersion: activeNote ? (syncVersions[activeNote.id] ?? 0) : 0,
  });
  const rawMode = editor.rawMode;

  // Dock mode note zoom level (60% - 200%)
  const [dockZoom, setDockZoom] = useState<number>(() => {
    try {
      const saved = localStorage.getItem("doit:dock-zoom");
      if (saved) {
        const val = parseInt(saved, 10);
        if (!isNaN(val) && val >= 60 && val <= 200) return val;
      }
    } catch {}
    return 100;
  });

  const adjustDockZoom = useCallback((delta: number) => {
    setDockZoom((prev) => {
      const next = Math.max(60, Math.min(200, Math.round((prev + delta) / 10) * 10));
      try {
        localStorage.setItem("doit:dock-zoom", next.toString());
      } catch {}
      return next;
    });
  }, []);

  const resetDockZoom = useCallback(() => {
    setDockZoom(100);
    try {
      localStorage.setItem("doit:dock-zoom", "100");
    } catch {}
  }, []);

  useNoteZoomListeners(Boolean(activeNoteId) && !editor.previewImage, adjustDockZoom);

  // ONE tray frame for both shapes. Fade the panel out, resize the native frame while nothing is drawn
  // (blank transparent content), then fade the floating bar in - and the reverse on expand.

  const collapseToPill = useCallback(async () => {
    if (collapsingRef.current) return;
    collapsingRef.current = true;
    // The panel keeps its last frame (the pill's size) on screen until the backend has put the
    // pill there, so nothing is ever blank in between.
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

  const [quadrant, setQuadrant] = useState<{ grow_x: "right" | "left" | "center"; grow_y: "down" | "up" }>({
    grow_x: "left",
    grow_y: "up"
  });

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
    // Fallback in case animationend never fires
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

  // The page just mounted inside a hidden, pre-positioned frame: reveal it and fade the panel in.
  // Runs once the page listens for `set-expanded`: from the moment it reports in, a click on the pill
  // sends one.
  const startedRef = useRef<Promise<void> | null>(null);
  const start = useCallback(() => {
    startedRef.current ??= tauriApi.trayReady().then(({ shape: start, note, growth }) => {
      if (note) setActiveNoteId(note);
      if (growth) setQuadrant(growth);
      if (start === "pill") {
        changeMode("pill");
      } else {
        openTray();
        changeMode("panel");
      }
    });
  }, [changeMode, openTray]);

  // The pill was clicked, or the tray menu asked for the panel, while the frame already exists
  useEffect(() => {
    let unlistenFn: (() => void) | null = null;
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
        if (disposed) {
          unlisten();
        } else {
          unlistenFn = unlisten;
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
      if (unlistenFn) unlistenFn();
      if (unlistenNote) unlistenNote();
    };
  }, [closeTray, expandFromPill, openTray, start]);
  // Load theme mode for tray window
  useEffect(() => {
    void tauriApi.getSettings().then((s) => {
      applyThemeSettings(s);
      if (s.theme_mode) {
        document.documentElement.dataset.theme = s.theme_mode;
      }
      setMarkdownBaseDir(s.storage_path);
      applyShortcutSettings(s);
    });
  }, []);


  // Global key navigation (Escape to toggle-minimize/step-back, Cmd/Ctrl+J to toggle)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const meta = e.ctrlKey || e.metaKey;
      if (meta && activeNoteId && !e.altKey) {
        if (e.key === "=" || e.key === "+" || e.code === "NumpadAdd" || e.code === "Equal") {
          e.preventDefault();
          e.stopPropagation();
          adjustDockZoom(10);
          return;
        }
        if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract" || e.code === "Minus") {
          e.preventDefault();
          e.stopPropagation();
          adjustDockZoom(-10);
          return;
        }
        if (e.key === "0" || e.code === "Numpad0" || e.code === "Digit0") {
          e.preventDefault();
          e.stopPropagation();
          resetDockZoom();
          return;
        }
      }

      if (e.key === "Escape") {
        e.preventDefault();
        if (editor.previewImage) {
          editor.setPreviewImage(null);
        } else if (activeNoteId) {
          handleBack();
        } else {
          toggleMinimize();
        }
      }
      if (meta && e.key.toLowerCase() === "j" && !isTransitioning.current) {
        e.preventDefault();
        toggleMinimize();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeNoteId, editor.previewImage, toggleMinimize, adjustDockZoom, resetDockZoom]);



  const filteredNotes = useMemo(() => {
    // Settled notes stay out of the list; searching still finds them.
    let list = notes.filter((n) => !n.is_settled || filter.trim()).sort((a, b) => b.last_edited - a.last_edited);
    if (selectedShelf) {
      list = list.filter((n) => n.category.toLowerCase() === selectedShelf.toLowerCase());
    }
    if (filter.trim()) {
      list = list.filter((n) => titleMatches(n, filter));
    }
    return list;
  }, [notes, selectedShelf, filter]);

  const handleCreate = () => {
    const newNote = create(selectedShelf ?? "Uncategorized", false);
    openNoteById(newNote.id);
  };

  const editActive = (patchData: Partial<NoteItem>) => {
    if (!activeNote) return;
    const next: NoteItem = { ...activeNote, ...patchData, last_edited: Date.now() };
    patch(next);
  };

  // Grabbable horizontal category scroll (No scrollbar!)
  const onPointerDownGrab = (e: React.PointerEvent) => {
    if (!grabScrollRef.current || e.button !== 0) return;
    dragScrollState.current = {
      isDown: true,
      startX: e.pageX - grabScrollRef.current.offsetLeft,
      scrollLeft: grabScrollRef.current.scrollLeft,
      moved: false
    };
    grabScrollRef.current.style.cursor = "grabbing";
  };

  const onPointerMoveGrab = (e: React.PointerEvent) => {
    if (!dragScrollState.current.isDown || !grabScrollRef.current) return;
    e.preventDefault();
    const x = e.pageX - grabScrollRef.current.offsetLeft;
    const walk = (x - dragScrollState.current.startX) * 1.6;
    if (Math.abs(walk) > 3) dragScrollState.current.moved = true;
    grabScrollRef.current.scrollLeft = dragScrollState.current.scrollLeft - walk;
  };

  const onPointerUpGrab = () => {
    if (!grabScrollRef.current) return;
    dragScrollState.current.isDown = false;
    grabScrollRef.current.style.cursor = "grab";
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    void tauriApi.showTrayContextMenu();
  };

  // Top bar dragging and minimize handling for desk tray: decoupled 4px threshold
  const handleTopBarPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (Date.now() < visibilityLockRef.current) return;
    void tauriApi.ensureDockTopmost();
    const startX = e.screenX;
    const startY = e.screenY;
    const grabX = e.clientX;
    const grabY = e.clientY;
    let isDragging = false;

    const onPointerMove = (moveEv: PointerEvent) => {
      if (isDragging) return;
      const dx = moveEv.screenX - startX;
      const dy = moveEv.screenY - startY;
      if (Math.hypot(dx, dy) > 4) {
        isDragging = true;
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        void tauriApi.dragDockWindow(grabX, grabY).then(() => {
          void tauriApi.saveTrayPosition();
          void tauriApi.ensureDockTopmost();
        });
      }
    };

    const onPointerUp = (upEv: PointerEvent) => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      if (!isDragging) {
        const dist = Math.hypot(upEv.screenX - startX, upEv.screenY - startY);
        if (dist <= 4) {
          toggleMinimize();
        }
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  };

  // The pill is drawn natively by the backend; while switching or collapsed this window shows nothing.
  if (mode !== "panel") {
    return <div className="h-screen w-screen bg-transparent" style={{ background: "transparent" }} />;
  }

  // ---- RENDER DESK TRAY WORKSPACE ----
  return (
    <div
      className="flex h-screen w-screen items-end justify-end p-0 m-0 overflow-hidden bg-transparent select-none"
      style={{ background: "transparent", backgroundColor: "transparent" }}
    >
      {/* Two clipping boxes reveal the panel as it opens and closes (see globals.css). */}
      <div data-slot="dock-reveal" data-state={phase} className="h-full w-full" style={dockGrowth(quadrant)}>
      <div data-slot="dock-reveal" data-state={phase} className="h-full w-full">
      <div
        ref={panelRef}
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
        onContextMenu={handleContextMenu}
        className="box-border flex h-full w-full flex-col overflow-hidden whitespace-nowrap text-ink-1 rounded-2xl border border-white/10 select-none p-2.5 shadow-none scale-100"
        style={{
          pointerEvents: phase === "in" || phase === "open" ? "auto" : "none",
          backgroundColor: "var(--theme-tray-bg)",
          backdropFilter: "var(--theme-tray-blur)",
          WebkitBackdropFilter: "var(--theme-tray-blur)",
          boxShadow: "inset 0 0 0 1px var(--theme-tray-border)"
        }}
      >
        {/* 1. Fluid permanent top bar: Hold and drag to move, click to toggle minimize */}
        <div
          onPointerDown={handleTopBarPointerDown}
          title="Tap to toggle minimize | Hold and drag to move"
          className="flex h-6 w-full shrink-0 items-center justify-between px-1 select-none cursor-pointer group/topbar scale-100 overflow-hidden"
        >
          <div className="flex items-center gap-2 pointer-events-none min-w-0 overflow-hidden h-full whitespace-nowrap">
            {activeNote ? (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  handleBack();
                }}
                className="flex items-center gap-1 h-5 rounded px-1 -ml-1 text-[10px] font-mono text-white/60 hover:bg-white/10 hover:text-white transition-colors cursor-pointer pointer-events-auto shrink-0 whitespace-nowrap"
                title="Back to notes list"
              >
                <ArrowLeft size={11} className="shrink-0" />
                <span className="whitespace-nowrap overflow-hidden text-ellipsis truncate">Back</span>
              </button>
            ) : (
              <div className="flex items-center justify-center shrink-0 size-3.5">
                <Mark size={13} className="shrink-0 block" />
              </div>
            )}
            <span
              className={cx(
                "font-semibold text-white/70 group-hover/topbar:text-white/95 transition-colors whitespace-nowrap overflow-hidden text-ellipsis truncate select-none leading-none flex items-center",
                activeNote ? "font-mono text-[9.5px] uppercase tracking-[0.14em]" : "text-[13px] tracking-[0.02em]",
              )}
            >
              {activeNote ? pick("EDIT NOTE", "") : "DoIT"}
            </span>
          </div>

          <div
            className="flex items-center gap-1 shrink-0 z-20 h-full"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            {isModern && !activeNote && (
              <>
                <button
                  type="button"
                  onClick={() => void openOrCreateDailyNote().then((n) => openNoteById(n.id))}
                  className="ui-icon-button size-7!"
                  title="Today's daily note"
                  aria-label="Today's daily note"
                >
                  <CalendarDays size={14.5} />
                </button>
                <button type="button" onClick={handleCreate} className="ui-icon-button size-7!" title="New note" aria-label="New note">
                  <SquarePen size={15} />
                </button>
              </>
            )}
            {isModern && (
              <button type="button" onClick={() => toggleMinimize()} className="ui-icon-button size-7!" title="Minimize to the pill" aria-label="Minimize">
                <Minus size={15} />
              </button>
            )}
            {(
              <button
                type="button"
                data-slot="dock-canvas"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  openCanvas();
                }}
                className="grid size-5 place-items-center rounded text-white/50 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
                title="Open Canvas"
                aria-label="Open Canvas"
              >
                <ArrowUpRight size={12} />
              </button>
            )}
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              data-slot="dock-close"
              onClick={(e) => {
                e.stopPropagation();
                closeTray();
              }}
              className="grid size-5 place-items-center rounded text-white/50 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
              title="Hide to System Tray (✕)"
              aria-label="Hide to System Tray"
            >
              <X size={12} />
            </button>
          </div>
        </div>

        {/* Lower note collection container: smooth fade with 100% scale */}
        <div className="pt-2 flex flex-1 flex-col overflow-hidden min-h-0 scale-100">
                {activeNote ? (
          /* ---- IN-TRAY PROPER NOTE EDITOR ---- */
          <div
            key={`editor-${activeNote.id}`}
            className="flex flex-1 flex-col overflow-hidden min-h-0 px-1 scale-100 animate-in fade-in duration-150"
          >
            {/* Note Toolbar: Type, Bold, Italic, Tasks/Text Mode, Image, Delete */}
            <div data-slot="dock-toolbar" className="flex flex-wrap items-center justify-between gap-x-1 gap-y-1 pb-2 border-b border-white/[0.07] overflow-visible pointer-events-auto shrink-0">
            {/* Shelf/Category selector */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setShelfOpen((v) => !v)}
                data-slot="shelf-picker"
                className="flex h-6 items-center gap-1.5 rounded-md px-1.5 font-mono text-[9.5px] uppercase tracking-[0.11em] text-ink-3 hover:bg-white/[0.08] hover:text-ink-1 transition-colors pointer-events-auto"
              >
                <span
                  className="size-[4px] rounded-full"
                  style={{ backgroundColor: accentFor(activeNote.category, shelves) }}
                />
                <span className="max-w-[70px] truncate">{activeNote.category}</span>
                <ChevronDown size={9} />
              </button>
              {shelfOpen && (
                <>
                  <div className="fixed inset-0 z-40" onPointerDown={() => setShelfOpen(false)} />
                  <div
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    className="absolute left-0 top-7 z-50 w-[170px] max-h-[260px] overflow-y-auto scrollbar-thin rounded-xl bg-[#14151a] border border-white/20 p-1.5 shadow-[0_25px_60px_rgba(0,0,0,0.95)] pointer-events-auto"
                  >
                    {shelves.map((shelf) => (
                      <button
                        key={shelf}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          editActive({ category: shelf });
                          setShelfOpen(false);
                        }}
                        className="flex h-6 w-full items-center justify-between rounded px-2 text-[11px] text-ink-2 hover:bg-white/10 hover:text-white cursor-pointer pointer-events-auto"
                      >
                        <span className="truncate">{shelf}</span>
                        {shelf === activeNote.category && <Check size={10} />}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className="flex items-center gap-0.5">
              {!rawMode && (
              <>
              {/* Typeface selector */}
              <div className="relative">
                <button
                  type="button"
                  ref={fontTriggerRef}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setFontOpen((v) => !v);
                  }}
                  className="icon-btn !size-6 cursor-pointer pointer-events-auto"
                  title="Typeface"
                >
                  <Type size={11.5} />
                </button>
                {fontOpen && createPortal(
                  <>
                    <div
                      className="fixed inset-0 z-40"
                      onPointerDown={() => setFontOpen(false)}
                      onClick={() => setFontOpen(false)}
                    />
                    <div
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      style={fontMenuStyle}
                      className="z-[120] w-[210px] max-h-[380px] overflow-y-auto scrollbar-thin rounded-xl bg-[#14151a] border border-white/20 p-2 shadow-[0_25px_60px_rgba(0,0,0,0.95)] pointer-events-auto overscroll-contain flex flex-col"
                    >
                      <div className="shrink-0">
                        <div className="text-[9.5px] font-mono uppercase tracking-[0.12em] text-ink-4 px-1.5 py-0.5 select-none">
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
                              editActive({ font_family: font.name });
                              if (editor.bodyRef.current) {
                                editor.bodyRef.current.style.fontFamily = font.stack;
                                editor.bodyRef.current.focus();
                              }
                              setFontOpen(false);
                            }}
                            className="flex h-6 w-full items-center justify-between rounded px-2 text-[11px] text-ink-2 hover:bg-white/10 hover:text-white cursor-pointer pointer-events-auto"
                            style={{ fontFamily: font.stack }}
                          >
                            <span className="truncate">{font.label}</span>
                            {font.name === activeNote.font_family && <Check size={10} />}
                          </button>
                        ))}
                        <div className="my-1.5 h-px bg-white/10" />
                      </div>

                      <div className="flex flex-col flex-1">
                        <div className="px-1 pt-1 pb-0.5 select-none">
                          <span className="text-[9.5px] font-mono uppercase tracking-[0.12em] text-ink-4">
                            System Fonts ({filteredSystemFonts.length})
                          </span>
                        </div>
                        <div className="sticky -top-2 bg-[#14151a]/95 backdrop-blur-md z-10 pb-1 px-1 border-b border-white/10 select-none shadow-sm -mx-1">
                          <div className="px-0.5 pt-0.5 pb-0.5">
                            <input
                              type="text"
                              value={fontSearch}
                              onChange={(e) => setFontSearch(e.target.value)}
                              onMouseDown={(e) => e.stopPropagation()}
                              onClick={(e) => e.stopPropagation()}
                              placeholder="Search installed fonts..."
                              className="w-full h-6 rounded bg-white/[0.05] border border-white/15 px-1.5 text-[10.5px] text-ink-1 placeholder:text-ink-4 outline-none focus:border-white/30 pointer-events-auto"
                            />
                          </div>
                        </div>

                        <div className="pt-1.5 px-0.5 space-y-0.5">
                          {filteredSystemFonts.length === 0 ? (
                            <div className="px-2 py-2 text-center text-[10px] text-ink-4">
                              {systemFonts.length === 0 ? "Loading fonts..." : "No matching fonts"}
                            </div>
                          ) : (
                            filteredSystemFonts.map((fontName) => {
                              const isCurrent = (activeNote.font_family || "").toLowerCase() === fontName.toLowerCase();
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
                                    editActive({ font_family: fontName });
                                    if (editor.bodyRef.current) {
                                      editor.bodyRef.current.style.fontFamily = fontStack(fontName);
                                      editor.bodyRef.current.focus();
                                    }
                                    setFontOpen(false);
                                  }}
                                  className={cx(
                                    "flex h-6 w-full items-center justify-between rounded px-2 text-[11px] cursor-pointer pointer-events-auto",
                                    isCurrent ? "bg-white/[0.08] text-white" : "text-ink-2 hover:bg-white/[0.06] hover:text-white",
                                  )}
                                  style={{ fontFamily: fontStack(fontName) }}
                                >
                                  <span className="truncate">{fontName}</span>
                                  {isCurrent && <Check size={10} className="shrink-0 ml-1.5" />}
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
              </>
              )}

              {!rawMode && (
              <>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.format("bold")}
                className={cx("icon-btn !size-6 cursor-pointer", editor.bold && "!bg-white/20 !text-white")}
                title="Toggle Bold (Ctrl+B)"
              >
                <Bold size={11.5} weight="bold" />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.format("italic")}
                className={cx("icon-btn !size-6 cursor-pointer", editor.italic && "!bg-white/20 !text-white")}
                title="Toggle Italic (Ctrl+I)"
              >
                <Italic size={11.5} weight="bold" />
              </button>

              <span className="mx-0.5 h-3 w-px bg-white/10" />
              <HeadingSelect
                editorRef={editor.bodyRef}
                compact
                onSelect={(level) => editor.run((ed) => applyHeading(ed, level))}
              />

              <InsertMenu
                editorRef={editor.bodyRef}
                actions={{
                  onInsertTable: () => editor.run((ed) => insertTableAtCaret(ed)),
                  onInsertTask: () => editor.run((ed) => applyTask(ed)),
                  onInsertOrderedList: () => editor.run((ed) => applyOrderedList(ed)),
                  onInsertBlockquote: () => editor.run((ed) => applyBlockquote(ed)),
                  onInsertCode: () => editor.run((ed) => insertCodeBlockAtCaret(ed)),
                  onInsertDefinitionList: () => editor.run((ed) => applyDefinitionList(ed)),
                  onAttachImage: () => fileInputRef.current?.click(),
                  onInsertInlineCode: () => editor.run((ed) => applyInlineCode(ed)),
                  onInsertLink: () => editor.run((ed) => applyLink(ed)),
                  onInsertFootnote: () => editor.run((ed) => applyFootnote(ed)),
                  onInsertStrikethrough: () => editor.run((ed) => applyStrikethrough(ed)),
                  onInsertHighlight: () => editor.run((ed) => applyHighlight(ed)),
                  onInsertSubscript: () => editor.run((ed) => applySubscript(ed)),
                  onInsertSuperscript: () => editor.run((ed) => applySuperscript(ed)),
                }}
                noteGroup={{
                  title: "Note",
                  items: [
                    {
                      label: "Export as PDF",
                      icon: FilePdfIcon,
                      hint: "A4",
                      run: () => {
                        if (activeNote) {
                          void exportNoteAsPdf(activeNote, editor.bodyRef.current).catch((err) => console.error("PDF export failed:", err));
                        }
                      },
                    },
                  ],
                }}
                compact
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
                className={cx("icon-btn !size-6 cursor-pointer shrink-0", Boolean(editor.emojiAnchor) && "!bg-white/20 !text-white")}
                title="Insert Emoji (:name:)"
              >
                <Smile size={12} weight="bold" />
              </button>

              <span className="mx-0.5 h-3 w-px bg-white/10 shrink-0" />

              {/* Compact Dock Zoom Stepper */}
              <div
                className="flex items-center rounded-md bg-white/[0.04] border border-white/10 shrink-0 h-6 gap-0.5 px-0.5 select-none"
                title="Dock note zoom: Ctrl+ to zoom in, Ctrl- to zoom out, Ctrl 0 to reset"
                data-slot="zoom"
              >
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => adjustDockZoom(-10)}
                  aria-label="Zoom out"
                  title="Zoom out (Ctrl -)"
                  className="size-4.5 grid place-items-center rounded text-ink-4 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <ZoomOut size={9.5} />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={resetDockZoom}
                  aria-label="Reset zoom"
                  title="Reset zoom to 100% (Ctrl 0)"
                  className="font-mono tabular-nums text-[9px] text-ink-3 hover:text-white px-0.5 transition-colors cursor-pointer"
                >
                  {dockZoom}%
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => adjustDockZoom(10)}
                  aria-label="Zoom in"
                  title="Zoom in (Ctrl +)"
                  className="size-4.5 grid place-items-center rounded text-ink-4 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <ZoomIn size={9.5} />
                </button>
              </div>

              <span className="mx-0.5 h-3 w-px bg-white/10" />
              </>
              )}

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

              <span className="mx-0.5 h-3 w-px bg-white/10" />

              <button
                type="button"
                onClick={() => setShowDeleteConfirm(true)}
                className="icon-btn !size-6 hover:!text-red-400 hover:!bg-red-500/10 cursor-pointer"
                title="Delete note"
              >
                <Trash size={11.5} />
              </button>
            </div>
          </div>

          {/* Scrollable Note Document: ModeToggle, Title, Images, Body */}
          <div
            className="flex-1 min-h-0 overflow-y-auto overflow-x-auto overscroll-contain scrollbar-thin scrollbar-thumb-white/10 scrollbar-track-transparent pr-1.5 pt-2 pb-6 space-y-2 select-text"
          >
            <div
              style={dockZoom !== 100 ? { zoom: `${dockZoom}%` } : undefined}
              className="w-full space-y-2 origin-top"
            >
              <div className="flex shrink-0">
                <ModeToggle
                  compact
                  rawMode={rawMode}
                  onChange={(raw) => editActive({ format: raw ? "txt" : "md" })}
                />
              </div>
              {externalConflicts[activeNote.id] && (
                <div
                  className="mb-1 flex flex-col gap-1.5 rounded-lg border border-amber-400/35 bg-amber-500/12 px-2.5 py-2 text-[11px] text-amber-100 whitespace-normal"
                  data-tone="warning"
                >
                  <span className="leading-snug">Updated on disk externally. Choose version:</span>
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => resolveExternalConflict(activeNote.id, "reload")}
                      className="rounded bg-white/90 px-2 py-0.5 text-[10.5px] font-medium text-black hover:bg-white cursor-pointer"
                    >
                      Reload
                    </button>
                    <button
                      type="button"
                      onClick={() => resolveExternalConflict(activeNote.id, "keep")}
                      className="rounded border border-white/20 px-2 py-0.5 text-[10.5px] text-white/90 hover:bg-white/10 cursor-pointer"
                    >
                      Keep mine
                    </button>
                    <button
                      type="button"
                      onClick={() => resolveExternalConflict(activeNote.id, "copy")}
                      className="rounded border border-white/20 px-2 py-0.5 text-[10.5px] text-white/90 hover:bg-white/10 cursor-pointer"
                    >
                      Save copy
                    </button>
                  </div>
                </div>
              )}
              {/* Title Input */}
            <input
              ref={titleRef}
              type="text"
              value={activeNote.title ?? ""}
              onChange={(e) => editActive({ title: e.target.value })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "ArrowDown") {
                  if (rawMode) {
                    const textarea = document.querySelector(".tray-note-scroll textarea") as HTMLTextAreaElement | null;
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
              placeholder="Untitled"
              data-slot="dock-note-title"
              className="w-full bg-transparent text-[16px] font-semibold text-ink-1 outline-none placeholder:text-ink-4/60 shrink-0"
              style={{
                fontFamily: fontStack(activeNote.font_family),
                fontWeight: 560
              }}
            />

            <NoteGallery editor={editor} variant="dock" />

            <NoteBody editor={editor} variant="dock" />
            </div>
          </div>
        </div>
      ) : isModern ? (
        <ModernDockHome
          notes={filteredNotes}
          shelves={shelves}
          filter={filter}
          onFilter={setFilter}
          shelf={selectedShelf}
          onShelf={setSelectedShelf}
          shelvesOpen={drawerOpen}
          onToggleShelves={() => setDrawerOpen((v) => !v)}
          onOpen={openNoteById}
          onNoteMenu={(event, note) => {
            event.preventDefault();
            event.stopPropagation();
            setNoteMenu({ x: event.clientX, y: event.clientY, note });
          }}
        />
      ) : (
        /* ---- DESK TRAY MAIN MENU (SCREENSHOT 3: CLEAN, UNCLUTTERED, OPEN PROFILE) ---- */
        <div
          key="main-menu"
          className="flex flex-1 flex-col overflow-hidden px-1 space-y-2 scale-100 animate-in fade-in duration-150"
        >
          {/* + New note and Today buttons */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCreate}
              className="flex h-11 flex-1 items-center gap-2.5 rounded-[14px] bg-white/[0.07] px-3.5 text-[13px] font-medium text-white/90 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)] transition-[background-color,color,box-shadow,transform] duration-150 ease-[var(--ease-out)] hover:bg-white/[0.12] active:scale-[0.99] scale-100 cursor-pointer whitespace-nowrap overflow-hidden text-ellipsis truncate"
            >
              <span className="inline-flex shrink-0">
                <Plus size={15} className="text-white/80 shrink-0" />
              </span>
              <span className="whitespace-nowrap overflow-hidden text-ellipsis truncate">New note</span>
            </button>
            <button
              type="button"
              onClick={() => void openOrCreateDailyNote().then((n) => openNoteById(n.id))}
              title="Open today's daily note"
              className="flex h-11 shrink-0 items-center gap-1.5 rounded-[14px] bg-white/[0.06] px-3 text-[12px] font-medium text-white/80 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)] transition-[background-color,color,box-shadow] duration-150 ease-[var(--ease-out)] hover:bg-white/[0.12] cursor-pointer"
            >
              <CalendarDays size={14} />
              <span>Today</span>
            </button>
          </div>

          {/* Pull up an old note input matching Screenshot 3 */}
          <div
            className="relative flex items-center h-11 w-full rounded-[14px] bg-white/[0.035] px-3.5 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)] transition-[background-color,box-shadow] duration-150 ease-[var(--ease-out)] focus-within:bg-white/[0.06] focus-within:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.14)] scale-100 whitespace-nowrap overflow-hidden"
          >
            <Search size={14} className="text-white/35 mr-2.5 pointer-events-none shrink-0" />
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Pull up an old note"
              className="flex-1 bg-transparent text-[13px] text-white/90 placeholder:text-white/30 outline-none min-w-0 whitespace-nowrap overflow-hidden text-ellipsis truncate"
            />
            {filter ? (
              <button
                type="button"
                onClick={() => setFilter("")}
                className="text-white/40 hover:text-white p-1 shrink-0"
              >
                <X size={12} />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setDrawerOpen((prev) => !prev)}
                className={cx(
                  "ml-auto flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-wider transition-colors border scale-100 cursor-pointer shrink-0 whitespace-nowrap",
                  drawerOpen || selectedShelf
                    ? "bg-white/15 text-white border-white/25"
                    : "bg-white/[0.04] text-white/40 border-white/[0.06] hover:text-white/70 hover:bg-white/[0.08]",
                )}
                title="Toggle Category Filter Drawer"
              >
                <span className="whitespace-nowrap overflow-hidden text-ellipsis truncate">{selectedShelf ? selectedShelf : "FIND"}</span>
                <span
                  className="inline-flex transition-transform duration-200 shrink-0"
                  style={{ transform: drawerOpen ? "rotate(180deg)" : "rotate(0deg)" }}
                >
                  <ChevronDown size={10} />
                </span>
              </button>
            )}
          </div>

          {/* Category Filter Drawer Container */}
            {drawerOpen && (
              <div
                key="category-drawer-content"
                className="overflow-hidden py-1 scale-100"
              >
                <div
                  ref={grabScrollRef}
                  onPointerDown={onPointerDownGrab}
                  onPointerMove={onPointerMoveGrab}
                  onPointerUp={onPointerUpGrab}
                  onPointerLeave={onPointerUpGrab}
                  className="flex items-center gap-1.5 overflow-x-auto scrollbar-none no-scrollbar cursor-grab active:cursor-grabbing select-none"
                  style={{ scrollbarWidth: "none", msOverflowStyle: "none" }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (!dragScrollState.current.moved) setSelectedShelf(null);
                    }}
                    className={cx(
                      "shrink-0 px-2.5 py-1 rounded-full text-[10.5px] font-mono uppercase tracking-wider transition-[background-color,color,border-color,box-shadow] duration-150 ease-[var(--ease-out)] cursor-pointer whitespace-nowrap overflow-hidden text-ellipsis truncate",
                      selectedShelf === null
                        ? "bg-white/20 text-white font-medium border border-white/25 shadow-sm"
                        : "bg-white/[0.04] text-white/50 hover:bg-white/[0.08] hover:text-white/80 border border-white/[0.06]",
                    )}
                  >
                    All
                  </button>
                  {shelves.map((shelf) => {
                    const accent = accentFor(shelf, shelves);
                    const active = selectedShelf?.toLowerCase() === shelf.toLowerCase();
                    return (
                      <button
                        key={shelf}
                        type="button"
                        onClick={() => {
                          if (!dragScrollState.current.moved) {
                            setSelectedShelf(active ? null : shelf);
                          }
                        }}
                        className={cx(
                          "shrink-0 flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10.5px] font-mono uppercase tracking-wider transition-[background-color,color,border-color,box-shadow] duration-150 ease-[var(--ease-out)] cursor-pointer whitespace-nowrap overflow-hidden text-ellipsis truncate",
                          active
                            ? "bg-white/20 text-white font-medium border border-white/25 shadow-sm"
                            : "bg-white/[0.04] text-white/50 hover:bg-white/[0.08] hover:text-white/80 border border-white/[0.06]",
                        )}
                      >
                        <span className="size-1.5 rounded-full shrink-0" style={{ backgroundColor: accent }} />
                        <span className="whitespace-nowrap overflow-hidden text-ellipsis truncate">{shelf}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

          {/* RECENT Label matching Screenshot 3 */}
          <div className="pt-1.5 px-1 scale-100 whitespace-nowrap overflow-hidden">
            <span className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-white/30 whitespace-nowrap overflow-hidden text-ellipsis truncate">
              RECENT
            </span>
          </div>

          {/* Recent Notes List matching Screenshot 3 */}
          <div className="flex-1 overflow-y-auto space-y-0.5 scroll pr-0.5 scale-100">
            {filteredNotes.length === 0 ? (
              <p className="py-6 text-center text-[11.5px] text-white/35 whitespace-nowrap overflow-hidden text-ellipsis truncate">
                No matching notes found.
              </p>
            ) : (
              filteredNotes.slice(0, 5).map((note) => {
                return (
                  <button
                    key={note.id}
                    type="button"
                    onClick={() => openNoteById(note.id)}
                    className="flex w-full items-center gap-3 rounded-[12px] px-2 py-2 text-left transition-colors hover:bg-white/[0.05] group scale-100 cursor-pointer whitespace-nowrap overflow-hidden"
                  >
                    <span
                      className="h-7 w-[2px] shrink-0 rounded-full bg-white/70 group-hover:bg-white transition-colors"
                    />
                    <div className="min-w-0 flex-1 whitespace-nowrap overflow-hidden text-ellipsis truncate">
                      <span className="block text-[13px] font-medium text-white/90 whitespace-nowrap overflow-hidden text-ellipsis truncate">
                        {cleanText(note.title) || "Untitled"}
                      </span>
                      <span className="block font-mono text-[8.5px] uppercase tracking-[0.12em] text-white/35 whitespace-nowrap overflow-hidden text-ellipsis truncate">
                        {cleanText(note.category)}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-white/35 whitespace-nowrap">
                      {relativeShort(note.last_edited)}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {/* Bottom Action Footer: Minimize to Pill and Open Canvas */}
          <div className="pt-1.5 border-t border-white/[0.08] flex items-center justify-between px-2 scale-100 whitespace-nowrap overflow-hidden">
            <button
              type="button"
              onClick={() => {
                toggleMinimize();
              }}
              className="flex items-center gap-1.5 text-[11.5px] font-mono text-white/50 hover:text-white transition-colors cursor-pointer shrink-0 whitespace-nowrap"
              title="Minimize tray"
            >
              <Minus size={12} weight="bold" className="shrink-0" />
              <span className="whitespace-nowrap overflow-hidden text-ellipsis truncate">Minimize</span>
            </button>

            <button
              type="button"
              onClick={() => openCanvas()}
              className="flex items-center gap-1 text-[11.5px] font-mono text-white/50 hover:text-white transition-colors cursor-pointer shrink-0 whitespace-nowrap"
              title="Maximize back to full canvas"
            >
              <span className="whitespace-nowrap overflow-hidden text-ellipsis truncate">Canvas</span>
              <ArrowUpRight size={12} className="shrink-0" />
            </button>
          </div>
        </div>
      )}
      </div>

      <EditorOverlays editor={editor} />

      {dockToast && (
        <div className="pointer-events-none fixed inset-x-3 bottom-3 z-[120] flex justify-center">
          <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-white/15 bg-[#14151a]/95 px-3 py-1.5 text-[11px] text-ink-2 shadow-lg whitespace-normal">
            <span>{dockToast}</span>
            <button
              type="button"
              onClick={() => setDockToast(null)}
              aria-label="Dismiss"
              className="text-ink-4 hover:text-white cursor-pointer"
            >
              <X size={11} />
            </button>
          </div>
        </div>
      )}

      {/* Theme-matched delete confirmation popover modal */}
      {noteMenu && (
        <ModernNoteMenu
          x={noteMenu.x}
          y={noteMenu.y}
          settled={!!noteMenu.note.is_settled}
          onClose={() => setNoteMenu(null)}
          onOpen={() => openNoteById(noteMenu.note.id)}
          onToggleSettled={() => patch({ ...noteMenu.note, is_settled: !noteMenu.note.is_settled }, true)}
          onMove={() => setMovingNote(noteMenu.note)}
          onDelete={() => setDeletingNote(noteMenu.note)}
        />
      )}
      {movingNote && (
        <ModernShelfPicker
          label="Move note"
          placeholder={`Move “${cleanText(movingNote.title) || "Untitled"}” to…`}
          icon={<FolderInput size={17} />}
          enterLabel="move"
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
        <ModernConfirm
          title={`Delete “${cleanText(deletingNote.title) || "Untitled"}”?`}
          body="It moves to Trash for 30 days."
          confirmLabel="Delete"
          onCancel={() => setDeletingNote(null)}
          onConfirm={() => {
            remove(deletingNote.id);
            setDeletingNote(null);
          }}
        />
      )}
      {showDeleteConfirm && activeNote && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-150 select-none pointer-events-auto"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setShowDeleteConfirm(false)}
        >
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="w-[90%] max-w-[320px] rounded-2xl border border-white/15 bg-[#14151a] p-4 sm:p-5 shadow-[0_25px_60px_rgba(0,0,0,0.95)] text-center whitespace-normal select-text animate-in zoom-in-95 duration-150"
          >
            <div className="mx-auto mb-2.5 grid size-9 place-items-center rounded-xl bg-red-500/10 text-red-400">
              <Trash size={16} />
            </div>
            <h3 className="text-[13.5px] font-semibold text-white tracking-tight whitespace-normal">
              Delete this note?
            </h3>
            <p className="mt-2 text-[12px] text-ink-3 leading-relaxed whitespace-normal break-words text-center px-1">
              It moves to Trash for 30 days.
            </p>
            <div className="mt-4 grid grid-cols-2 gap-2">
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
                  remove(activeNote.id);
                  handleBack();
                }}
                className="h-8 rounded-xl bg-red-500/20 hover:bg-red-500/30 border border-red-500/30 text-[12px] font-medium text-red-200 transition-colors cursor-pointer"
              >
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
      </div>
      </div>
    </div>
  );
}
