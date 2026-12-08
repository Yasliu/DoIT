import type { PointerEvent as ReactPointerEvent } from "react";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SHELF_NAME_MAX } from "../api/tauriBridge";
import { createPortal } from "react-dom";
import {
  CheckIcon as Check,
  FolderPlusIcon as FolderPlus,
  HashIcon as Hash,
  PlusIcon as Plus,
  XIcon as X,
} from "@phosphor-icons/react";
import type { NoteItem } from "../api/tauriBridge";
import { computeWorkspaceTags, noteHasTag } from "../lib/tags";
import { cx, longDate, noteMatches, relativeShort } from "../lib/text";
import { CategoryShelf } from "./CategoryShelf";
import { LayoutToggle, type CanvasLayout } from "./LayoutToggle";
import { isModern, text } from "../platform";

interface BentoCanvasProps {
  notes: NoteItem[];
  shelves: string[];
  active: string | null;
  query: string;
  loading: boolean;
  locked: boolean;
  collapsed: Record<string, boolean>;
  onToggleCollapse: (shelf: string) => void;
  onOpen: (note: NoteItem, rect: DOMRect, maximize?: boolean) => void;
  onNewNote: (shelf?: string) => void;
  onNewCategory?: (name: string) => void;
  onToggleItem: (note: NoteItem, itemId: string) => void;
  onMoveCategory: (id: string, category: string) => void;
  /** When given, holding Ctrl while dropping a note on another shelf copies it there instead. */
  onCopyToShelf?: (note: NoteItem, category: string) => void;
  onDeleteCategory?: (shelf: string) => void;
  onCategoryContextMenu?: (event: React.MouseEvent, shelf: string) => void;
  onOpenIconPicker?: (shelf: string) => void;
  onReorderNotes?: (shelf: string, activeId: string, overId: string) => void;
  onContextMenu?: (event: React.MouseEvent, note: NoteItem) => void;
  onToggleSettled?: (note: NoteItem) => void;
  /** Showing the settled notes: empty shelves and the create buttons step aside. */
  settledView?: boolean;
  activeTag?: string | null;
  onSelectTag?: (tag: string | null) => void;
  onLayoutChange?: (layout: CanvasLayout) => void;
}

interface DragState {
  note: NoteItem;
  x: number;
  y: number;
  dx: number;
  dy: number;
  w: number;
}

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

export const BentoCanvas = React.memo(function BentoCanvas({
  notes,
  shelves,
  active,
  query,
  loading,
  locked,
  collapsed,
  onToggleCollapse,
  onOpen,
  onNewNote,
  onNewCategory,
  onToggleItem,
  onMoveCategory,
  onCopyToShelf,
  onDeleteCategory,
  onCategoryContextMenu,
  onOpenIconPicker,
  onReorderNotes,
  onContextMenu,
  onToggleSettled,
  settledView = false,
  activeTag = null,
  onSelectTag,
  onLayoutChange,
}: BentoCanvasProps) {
  const [isAddingCategory, setIsAddingCategory] = useState(false);
  const [newCatName, setNewCatName] = useState("");
  const [drag, setDrag] = useState<DragState | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [pressed, setPressed] = useState<string | null>(null);
  const [landed, setLanded] = useState<string | null>(null);
  const [reorderOver, setReorderOver] = useState<string | null>(null);
  const shelfListRef = useRef<HTMLDivElement | null>(null);
  const [modernCols, setModernCols] = useState(3);

  useLayoutEffect(() => {
    if (!isModern) return;
    const el = shelfListRef.current;
    if (!el) return;
    const colsForWidth = (w: number) => (w >= 804 ? 3 : w >= 532 ? 2 : 1);
    const update = () => {
      const w = el.clientWidth;
      if (w > 0) {
        const next = colsForWidth(w);
        setModernCols((prev) => (next !== prev ? next : prev));
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const overRef = useRef<string | null>(null);
  const reorderOverRef = useRef<string | null>(null);
  const landTimer = useRef(0);
  const beatTimer = useRef(0);

  useEffect(
    () => () => {
      window.clearTimeout(landTimer.current);
      window.clearTimeout(beatTimer.current);
    },
    [],
  );

  const visible = useMemo(
    () =>
      notes.filter(
        (note) =>
          (active ? note.category === active : true) &&
          (!activeTag || noteHasTag(note, activeTag)) &&
          noteMatches(note, query),
      ),
    [notes, active, activeTag, query],
  );

  const groups = useMemo(
    () =>
      shelves
        .filter((shelf) => (active ? shelf === active : true))
        .map((shelf) => ({
          shelf,
          notes: visible.filter((note) => (note.category || "Uncategorized") === shelf).sort(byOrder),
        }))
        .filter((group) => (query.trim() || active || settledView || activeTag ? group.notes.length > 0 : true)),
    [shelves, visible, active, activeTag, query, settledView],
  );

  const workspaceTags = useMemo(() => computeWorkspaceTags(notes, false), [notes]);
  const topTags = useMemo(() => {
    const base = workspaceTags.slice(0, 12);
    if (activeTag && !base.some((t) => t.tag === activeTag)) {
      const found = workspaceTags.find((t) => t.tag === activeTag);
      if (found) base.push(found);
    }
    return base;
  }, [activeTag, workspaceTags]);
  const totalVisible = visible.length;
  const newest = notes.reduce((max, note) => Math.max(max, note.last_edited), 0);

  const flash = useCallback((id: string) => {
    setLanded(id);
    window.clearTimeout(landTimer.current);
    landTimer.current = window.setTimeout(() => setLanded(null), 700);
  }, []);

  // Cards skip rendering while their props stay the same, and typing in an open note renders this
  // canvas on every key: hand them functions that never change but still run the latest ones.
  const latest = useRef({ arm: (_event: ReactPointerEvent, _note: NoteItem) => {}, onContextMenu });
  const stableArm = useCallback((event: ReactPointerEvent, note: NoteItem) => latest.current.arm(event, note), []);
  const stableContextMenu = useCallback((event: React.MouseEvent, note: NoteItem) => latest.current.onContextMenu?.(event, note), []);
  // The same for the shelves: handed new functions on every render, every shelf and every card
  // rendered again for each key typed in an open note, each press of a card, and each note opened.
  const calls = useRef({ onToggleCollapse, onNewNote, onDeleteCategory, onCategoryContextMenu, onOpenIconPicker, onOpen, onToggleItem, onToggleSettled, onSelectTag });
  calls.current = { onToggleCollapse, onNewNote, onDeleteCategory, onCategoryContextMenu, onOpenIconPicker, onOpen, onToggleItem, onToggleSettled, onSelectTag };
  const shelfCalls = useMemo(
    () => ({
      toggleCollapse: (shelf: string) => calls.current.onToggleCollapse(shelf),
      newNote: (shelf: string) => calls.current.onNewNote(shelf),
      deleteCategory: (shelf: string) => calls.current.onDeleteCategory?.(shelf),
      categoryContextMenu: (event: React.MouseEvent, shelf: string) => calls.current.onCategoryContextMenu?.(event, shelf),
      openIconPicker: (shelf: string) => calls.current.onOpenIconPicker?.(shelf),
      open: (note: NoteItem, rect: DOMRect, maximize?: boolean) => calls.current.onOpen(note, rect, maximize),
      toggleItem: (note: NoteItem, itemId: string) => calls.current.onToggleItem(note, itemId),
      toggleSettled: (note: NoteItem) => calls.current.onToggleSettled?.(note),
      selectTag: (tag: string) => calls.current.onSelectTag?.(tag),
    }),
    [],
  );

  const arm = (event: ReactPointerEvent, note: NoteItem) => {
    if (event.button !== 0) return;
    const root = event.currentTarget as HTMLElement;
    const rect = root.getBoundingClientRect();
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const downAt = performance.now();
    let moved = false;
    let done = false;

    window.clearTimeout(beatTimer.current);
    setPressed(note.id);
    try {
      root.setPointerCapture(pointerId);
    } catch {
      /* capture is best-effort */
    }

    const detach = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      document.body.style.cursor = "";
      try {
        root.releasePointerCapture(pointerId);
      } catch {
        /* already released */
      }
    };

    const readShelf = (clientX: number, clientY: number) => {
      const under = document.elementFromPoint(clientX, clientY);
      const shelfEl = under?.closest("[data-shelf]") as HTMLElement | null;
      return shelfEl?.dataset.shelf ?? null;
    };

    // Drop targets outside the canvas (the sidebar's shelf rows) style themselves off this.
    let dropTarget: HTMLElement | null = null;
    const markDropTarget = (clientX: number, clientY: number) => {
      dropTarget?.removeAttribute("data-drop-over");
      dropTarget = (document.elementFromPoint(clientX, clientY)?.closest("[data-shelf]") as HTMLElement | null) ?? null;
      dropTarget?.setAttribute("data-drop-over", "");
    };

    const readNoteId = (clientX: number, clientY: number) => {
      const under = document.elementFromPoint(clientX, clientY);
      const noteEl = under?.closest("[data-note-id]") as HTMLElement | null;
      return noteEl?.dataset.noteId ?? null;
    };

    const onMove = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId || done) return;

      if (!moved && Math.hypot(pointer.clientX - startX, pointer.clientY - startY) < 6) return;

      if (!moved) {
        moved = true;
        setPressed(null);
        // A drag is not a text selection; drop any the press began.
        window.getSelection()?.removeAllRanges();
        const ghostWidth = Math.min(Math.max(rect.width, 220), 320);
        // Anchor the compact ghost pill directly under the pointer:
        // Clamping dx keeps the pointer naturally within the pill bounds,
        // and fixed dy=27 centers the ~54px chip vertically on the cursor,
        // preventing tall notes from projecting the ghost chip high above the cursor.
        const grabX = startX - rect.left;
        const clampedDx = Math.min(Math.max(24, grabX), ghostWidth - 24);
        const clampedDy = 27;

        setDrag({
          note,
          x: pointer.clientX,
          y: pointer.clientY,
          dx: clampedDx,
          dy: clampedDy,
          w: ghostWidth,
        });
        document.body.style.cursor = "grabbing";
      } else {
        setDrag((prev) => (prev ? { ...prev, x: pointer.clientX, y: pointer.clientY } : prev));
      }

      const name = readShelf(pointer.clientX, pointer.clientY);
      if (name !== overRef.current) {
        overRef.current = name;
        setOver(name);
        markDropTarget(pointer.clientX, pointer.clientY);
      }

      const currentOverNote = readNoteId(pointer.clientX, pointer.clientY);
      if (currentOverNote && currentOverNote !== note.id) {
        if (reorderOverRef.current !== currentOverNote) {
          reorderOverRef.current = currentOverNote;
          setReorderOver(currentOverNote);
        }
      } else if (reorderOverRef.current !== null) {
        reorderOverRef.current = null;
        setReorderOver(null);
      }
    };

    const onUp = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId || done) return;
      done = true;

      if (!moved) {
        const wait = Math.max(0, 90 - (performance.now() - downAt));
        detach();
        // intent buffer: the press has already compressed; expansion waits out the beat
        beatTimer.current = window.setTimeout(() => {
          setPressed(null);
          onOpen(note, rect);
        }, wait);
        return;
      }

      const target = readShelf(pointer.clientX, pointer.clientY);
      const targetNote = readNoteId(pointer.clientX, pointer.clientY);
      dropTarget?.removeAttribute("data-drop-over");
      detach();
      setDrag(null);
      setOver(null);
      setReorderOver(null);
      overRef.current = null;
      reorderOverRef.current = null;

      const currentCategory = note.category || "Uncategorized";

      if (target && target.toLowerCase() !== currentCategory.toLowerCase()) {
        if (collapsed[target]) onToggleCollapse(target);
        if (onCopyToShelf && pointer.ctrlKey) {
          onCopyToShelf(note, target);
        } else {
          onMoveCategory(note.id, target);
          flash(note.id);
        }
      } else if (targetNote && targetNote !== note.id) {
        if (onReorderNotes) {
          onReorderNotes(currentCategory, note.id, targetNote);
          flash(note.id);
        }
      }
    };

    const onCancel = () => {
      if (done) return;
      done = true;
      dropTarget?.removeAttribute("data-drop-over");
      detach();
      setDrag(null);
      setOver(null);
      setPressed(null);
      setReorderOver(null);
      overRef.current = null;
      reorderOverRef.current = null;
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };
  latest.current = { arm, onContextMenu };

  const title = settledView ? "Settled" : (active ?? "All notes");
  const today = longDate(Date.now());

  return (
    <div
      className={cx(
        "scroll relative h-full overflow-y-scroll",
        locked && "select-none pointer-events-none",
      )}
      style={{ scrollbarGutter: "stable", contain: "layout paint", overscrollBehaviorY: "contain" }}
    >
      <div data-slot="canvas-stage" className="mx-auto w-full max-w-[1000px] px-4 sm:px-6 pb-44 pt-5">
        <header className="flex flex-wrap items-start justify-between gap-4 sm:gap-8">
          <div className="min-w-0">
            <div className="micro">{today}</div>
            <h1 data-slot="page-title" className="mt-2.5 text-[32px] font-medium leading-[1.04] tracking-[-0.04em] text-ink-1">
              {activeTag ? `#${activeTag}` : title}
            </h1>
            <p data-slot="page-meta" className="mt-2.5 max-w-[52ch] text-[12.5px] leading-relaxed text-ink-3">
              {loading
                ? text.loadingWorkspace
                : settledView
                  ? `${notes.length} settled note${notes.length === 1 ? "" : "s"}. Search still finds them.`
                : activeTag
                  ? `${totalVisible} tagged note${totalVisible === 1 ? "" : "s"} across ${groups.length} shelf${groups.length === 1 ? "" : "s"}.`
                : notes.length === 0
                  ? text.noNotes
                  : query.trim()
                    ? `${totalVisible} note${totalVisible === 1 ? "" : "s"} matching “${query.trim()}”.`
                    : active
                      ? `${totalVisible} note${totalVisible === 1 ? "" : "s"} on this shelf · last edit ${relativeShort(newest)}.`
                      : `${shelves.length} shelves · ${notes.length} notes · last edit ${relativeShort(newest)}.`}
            </p>
          </div>

          <div className="flex items-center gap-2 mt-1 shrink-0">
            {isAddingCategory ? (
              <div className="flex items-center gap-1 rounded-xl bg-white/[0.06] border border-white/20 p-1">
                <input
                  type="text"
                  autoFocus
                  value={newCatName}
                maxLength={SHELF_NAME_MAX}
                  onChange={(e) => setNewCatName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && newCatName.trim()) {
                      onNewCategory?.(newCatName.trim());
                      setNewCatName("");
                      setIsAddingCategory(false);
                    } else if (e.key === "Escape") {
                      setIsAddingCategory(false);
                      setNewCatName("");
                    }
                  }}
                  placeholder={text.categoryPlaceholder}
                  className="h-7 w-32 rounded-lg bg-black/40 px-2 text-[12px] text-white outline-none placeholder:text-white/30"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (newCatName.trim()) {
                      onNewCategory?.(newCatName.trim());
                      setNewCatName("");
                      setIsAddingCategory(false);
                    }
                  }}
                  className="grid size-7 place-items-center rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                  title="Confirm"
                >
                  <Check size={12} weight="bold" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddingCategory(false);
                    setNewCatName("");
                  }}
                  className="grid size-7 place-items-center rounded-lg hover:bg-white/10 text-white/50 hover:text-white cursor-pointer"
                  title="Cancel"
                >
                  <X size={12} weight="bold" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setIsAddingCategory(true)}
                data-slot="button-outline"
                className="flex h-9 items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3 text-[12.5px] font-medium text-ink-2 hover:bg-white/[0.09] hover:text-white transition-colors duration-150 ease-[var(--ease-out)] cursor-pointer"
                title="Create a new shelf/category"
              >
                <FolderPlus size={13.5} />
                <span>{text.newCategory}</span>
              </button>
            )}

            {!settledView && onLayoutChange && (
              <LayoutToggle value="shelf" onChange={onLayoutChange} />
            )}

            {!settledView && (
              <button type="button" onClick={() => onNewNote()} className="btn" data-variant="primary">
                <Plus size={14} />
                <span>New note</span>
              </button>
            )}
          </div>
        </header>

        {!settledView && topTags.length > 0 && onSelectTag && (
          <div className="mt-5 flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by tag">
            <button
              type="button"
              onClick={() => onSelectTag(null)}
              data-active={!activeTag || undefined}
              className="ui-tag-chip"
            >
              All
            </button>
            {topTags.map((item) => {
              const isSelected = activeTag === item.tag;
              return (
                <button
                  key={item.tag}
                  type="button"
                  onClick={() => onSelectTag(item.tag)}
                  data-active={isSelected || undefined}
                  className="ui-tag-chip"
                >
                  <span>#{item.tag}</span>
                  <span className="text-[10.5px] opacity-70 tabular-nums">{item.count}</span>
                </button>
              );
            })}
            {activeTag && (
              <span className="ml-1 inline-flex items-center gap-2 text-[11.5px] text-ink-3">
                <span>
                  {totalVisible} {totalVisible === 1 ? "note" : "notes"}
                </span>
                <button
                  type="button"
                  onClick={() => onSelectTag(null)}
                  className="underline decoration-dotted underline-offset-2 hover:text-ink-1 cursor-pointer"
                >
                  Clear
                </button>
              </span>
            )}
          </div>
        )}

        {activeTag && onSelectTag && (settledView || topTags.length === 0) && (
          <div className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-[var(--l-border,rgba(255,255,255,0.12))] bg-[var(--hover)] px-3.5 py-2 text-[12.5px]">
            <span className="flex items-center gap-1.5 font-medium text-ink-1">
              <Hash size={13.5} className="text-[var(--l-accent,#fff)]" />
              Filtered by tag <span className="font-semibold">#{activeTag}</span>
              <span className="text-ink-3">({totalVisible})</span>
            </span>
            <button type="button" onClick={() => onSelectTag(null)} className="btn h-7 px-2.5 text-[11.5px]">
              Clear filter
            </button>
          </div>
        )}

        <div ref={shelfListRef} className="mt-8 space-y-5">
          {loading ? (
            <div className="space-y-7">
              {[0, 1].map((row) => (
                <div key={row}>
                  <div
                    className="mb-4 h-[10px] w-24 rounded-full bg-white/[0.06]"
                    style={{ animation: "breathe 1.8s ease-in-out infinite" }}
                  />
                  <div className="grid grid-cols-12 gap-3">
                    {[0, 1, 2, 3].map((cell) => (
                      <div
                        key={cell}
                        className={cx(
                          "rounded-[20px] bg-white/[0.028] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.05)]",
                          cell === 0 ? "col-span-12 lg:col-span-7" : "col-span-12 lg:col-span-5",
                          cell > 1 && "lg:col-span-4",
                        )}
                        style={{
                          height: 150,
                          animation: "breathe 2.2s ease-in-out infinite",
                          animationDelay: `${cell * 120}ms`,
                        }}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : groups.length === 0 && settledView ? (
            <div data-slot="empty-state" className="flex flex-col items-start justify-center rounded-[22px] px-8 py-20 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]">
              <p className="text-[19px] tracking-[-0.02em] text-ink-2">Nothing settled yet.</p>
              <p className="mt-2 max-w-[44ch] text-[12.5px] leading-relaxed text-ink-4">
                Tick a note you are done with, or right-click it and choose Settle. It waits here, off your shelves.
              </p>
            </div>
          ) : groups.length === 0 ? (
            <div data-slot="empty-state" className="flex flex-col items-start justify-center rounded-[22px] px-8 py-20 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]">
              <p className="text-[19px] tracking-[-0.02em] text-ink-2">
                {query.trim() ? "Nothing matches that." : "An empty canvas."}
              </p>
              <p className="mt-2 max-w-[44ch] text-[12.5px] leading-relaxed text-ink-4">
                {query.trim()
                  ? "Try a shorter phrase, or clear the search to see the whole workspace."
                  : "Write the first note and it will settle into a shelf of its own."}
              </p>
              <button type="button" onClick={() => onNewNote()} className="btn mt-5">
                <Plus size={14} />
                Start writing
              </button>
            </div>
          ) : (
            groups.map((group, index) => {
              // Each shelf hears only about its own cards, so pressing one renders one shelf.
              const own = (id: string | null | undefined) => (id && group.notes.some((note) => note.id === id) ? id : null);
              return (
                <CategoryShelf
                  key={group.shelf}
                  shelf={group.shelf}
                  notes={group.notes}
                  shelves={shelves}
                  columns={isModern ? modernCols : undefined}
                  index={index}
                  eager={visible.length <= 80}
                  collapsed={!!collapsed[group.shelf]}
                  dropActive={over === group.shelf && drag?.note.category !== group.shelf}
                  draggingId={own(drag?.note.id)}
                  pressedId={own(pressed)}
                  landedId={own(landed)}
                  reorderTargetId={own(reorderOver)}
                  onToggleCollapse={shelfCalls.toggleCollapse}
                  onNewNote={shelfCalls.newNote}
                  onDeleteCategory={onDeleteCategory && shelfCalls.deleteCategory}
                  onCategoryContextMenu={onCategoryContextMenu && shelfCalls.categoryContextMenu}
                  onOpenIconPicker={onOpenIconPicker && shelfCalls.openIconPicker}
                  onOpen={shelfCalls.open}
                  onArm={stableArm}
                  onToggleItem={shelfCalls.toggleItem}
                  onContextMenu={onContextMenu && stableContextMenu}
                  onToggleSettled={onToggleSettled && shelfCalls.toggleSettled}
                  onSelectTag={shelfCalls.selectTag}
                />
              );
            })
          )}
        </div>
      </div>

      {drag &&
        createPortal(
          <div
            className="pointer-events-none fixed z-[9999]"
            style={{ left: drag.x - drag.dx, top: drag.y - drag.dy, width: drag.w }}
          >
            <div
              className="glass rounded-[18px] px-4 py-3.5 border border-white/20 shadow-[0_25px_60px_rgba(0,0,0,0.95)]"
              style={{ transform: "rotate(1.4deg) scale(1.02)", opacity: 0.96 }}
            >
              <div className="truncate text-[14px] font-medium tracking-[-0.01em] text-ink-1">
                {drag.note.title || "Untitled"}
              </div>
              <div className="mt-1.5 font-mono text-[9px] uppercase tracking-[0.12em] text-ink-4">
                {drag.note.category} → {over ?? "…"}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
});
