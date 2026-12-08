import type { PointerEvent as ReactPointerEvent } from "react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { NoteItem } from "../../api/tauriBridge";
import { Callout } from "@/registry/default/callout/callout";
import { computeWorkspaceTags, noteHasTag } from "../../lib/tags";
import { cleanText } from "../../lib/text";
import { Btn } from "../ui";
import { ShelfSection } from "./ShelfSection";

interface NoteGridProps {
  notes: NoteItem[];
  shelves: string[];
  /** The shelf shown, or every shelf. */
  active: string | null;
  loading: boolean;
  collapsed: Record<string, boolean>;
  onToggleCollapse: (shelf: string) => void;
  onOpen: (note: NoteItem, rect: DOMRect, maximize?: boolean) => void;
  onNewNote: (shelf?: string) => void;
  onToggleItem: (note: NoteItem, itemId: string) => void;
  onMoveCategory: (id: string, category: string) => void;
  /** Holding Ctrl while dropping a note on another shelf copies it there instead. */
  onCopyToShelf?: (note: NoteItem, category: string) => void;
  onShelfMenu?: (event: React.MouseEvent, shelf: string) => void;
  onReorderNotes?: (shelf: string, activeId: string, overId: string) => void;
  onContextMenu?: (event: React.MouseEvent, note: NoteItem) => void;
  onToggleSettled?: (note: NoteItem) => void;
  /** Showing the settled notes: empty shelves and the create buttons step aside. */
  settledView?: boolean;
  activeTag?: string | null;
  onSelectTag?: (tag: string | null) => void;
  onLayoutChange?: (layout: "shelf" | "board") => void;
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

/**
 * The canvas: each shelf as a ruled section of cards. A press opens a card; a drag moves it to
 * another shelf (Ctrl copies) or, dropped on a card, reorders it.
 */
export const NoteGrid = React.memo(function NoteGrid(props: NoteGridProps) {
  const { notes, shelves, active, loading, collapsed, settledView = false, activeTag = null, onSelectTag } = props;
  const [dragNote, setDragNote] = useState<NoteItem | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [pressed, setPressed] = useState<string | null>(null);
  const [landed, setLanded] = useState<string | null>(null);
  const [reorderOver, setReorderOver] = useState<string | null>(null);

  const dragGhostRef = useRef<HTMLDivElement | null>(null);
  const dragPosRef = useRef({ x: 0, y: 0 });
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
    () => notes.filter((note) => (active ? note.category === active : true) && (!activeTag || noteHasTag(note, activeTag))),
    [notes, active, activeTag],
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

  const groups = useMemo(
    () =>
      shelves
        .filter((shelf) => (active ? shelf === active : true))
        .map((shelf) => ({ shelf, notes: visible.filter((note) => (note.category || "Uncategorized") === shelf).sort(byOrder) }))
        // Settled lists only shelves that hold settled notes; elsewhere an empty shelf invites a note.
        .filter((group) => (!settledView && !activeTag) || group.notes.length > 0),
    [shelves, visible, active, activeTag, settledView],
  );


  const flash = useCallback((id: string) => {
    setLanded(id);
    window.clearTimeout(landTimer.current);
    landTimer.current = window.setTimeout(() => setLanded(null), 700);
  }, []);

  // Cards skip rendering while their props stay the same, and typing in an open note renders this
  // canvas on every key: hand them functions that never change but still run the latest ones.
  const latest = useRef({ arm: (_event: ReactPointerEvent, _note: NoteItem) => {}, onContextMenu: props.onContextMenu });
  const stableArm = useCallback((event: ReactPointerEvent, note: NoteItem) => latest.current.arm(event, note), []);
  const stableContextMenu = useCallback((event: React.MouseEvent, note: NoteItem) => latest.current.onContextMenu?.(event, note), []);
  // The same for the shelves: handed new functions on every render, every shelf and every card
  // rendered again for each key typed in an open note, each press of a card, and each note opened.
  const calls = useRef(props);
  calls.current = props;
  const shelfCalls = useMemo(
    () => ({
      toggleCollapse: (shelf: string) => calls.current.onToggleCollapse(shelf),
      newNote: (shelf: string) => calls.current.onNewNote(shelf),
      shelfMenu: (event: React.MouseEvent, shelf: string) => calls.current.onShelfMenu?.(event, shelf),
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

    const readShelf = (x: number, y: number) =>
      (document.elementFromPoint(x, y)?.closest("[data-shelf]") as HTMLElement | null)?.dataset.shelf ?? null;
    const readNoteId = (x: number, y: number) =>
      (document.elementFromPoint(x, y)?.closest("[data-note-id]") as HTMLElement | null)?.dataset.noteId ?? null;

    // Drop targets outside the canvas (the index's shelf rows) style themselves off this.
    let dropTarget: HTMLElement | null = null;
    const markDropTarget = (x: number, y: number) => {
      dropTarget?.removeAttribute("data-drop-over");
      dropTarget = (document.elementFromPoint(x, y)?.closest("[data-shelf]") as HTMLElement | null) ?? null;
      dropTarget?.setAttribute("data-drop-over", "");
    };

    const onMove = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId || done) return;
      if (!moved && Math.hypot(pointer.clientX - startX, pointer.clientY - startY) < 6) return;
      if (!moved) {
        moved = true;
        setPressed(null);
        // A drag is not a text selection; drop any the press began.
        window.getSelection()?.removeAllRanges();
        document.body.style.cursor = "grabbing";
        dragPosRef.current = { x: pointer.clientX, y: pointer.clientY };
        setDragNote(note);
      } else {
        dragPosRef.current = { x: pointer.clientX, y: pointer.clientY };
        if (dragGhostRef.current) {
          dragGhostRef.current.style.transform = `translate3d(${pointer.clientX + 14}px, ${pointer.clientY + 10}px, 0)`;
        }
      }

      const name = readShelf(pointer.clientX, pointer.clientY);
      if (name !== overRef.current) {
        overRef.current = name;
        setOver(name);
        markDropTarget(pointer.clientX, pointer.clientY);
      }
      const overNote = readNoteId(pointer.clientX, pointer.clientY);
      const next = overNote && overNote !== note.id ? overNote : null;
      if (reorderOverRef.current !== next) {
        reorderOverRef.current = next;
        setReorderOver(next);
      }
    };

    const reset = () => {
      dropTarget?.removeAttribute("data-drop-over");
      detach();
      setDragNote(null);
      setOver(null);
      setReorderOver(null);
      overRef.current = null;
      reorderOverRef.current = null;
    };

    const onUp = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId || done) return;
      done = true;
      if (!moved) {
        const wait = Math.max(0, 90 - (performance.now() - downAt));
        detach();
        // The press has already shown; opening waits out the beat.
        beatTimer.current = window.setTimeout(() => {
          setPressed(null);
          props.onOpen(note, rect);
        }, wait);
        return;
      }
      const target = readShelf(pointer.clientX, pointer.clientY);
      const targetNote = readNoteId(pointer.clientX, pointer.clientY);
      reset();
      const current = note.category || "Uncategorized";
      if (target && target.toLowerCase() !== current.toLowerCase()) {
        if (collapsed[target]) props.onToggleCollapse(target);
        if (props.onCopyToShelf && pointer.ctrlKey) {
          props.onCopyToShelf(note, target);
        } else {
          props.onMoveCategory(note.id, target);
          flash(note.id);
        }
      } else if (targetNote && targetNote !== note.id && props.onReorderNotes) {
        props.onReorderNotes(current, note.id, targetNote);
        flash(note.id);
      }
    };

    const onCancel = () => {
      if (done) return;
      done = true;
      reset();
      setPressed(null);
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };
  latest.current = { arm, onContextMenu: props.onContextMenu };

  const title = settledView ? "Settled" : active ? cleanText(active) : "All notes";

  return (
    <div
      className="tm-scroll relative h-full overflow-y-auto"
      style={{ scrollbarGutter: "stable", contain: "layout paint", overscrollBehaviorY: "contain" }}
    >
      <div data-slot="canvas-stage" className="mx-auto w-full max-w-[1180px] px-12 pb-40 pt-12">
        <header className="flex flex-wrap items-center justify-between gap-6">
          <div className="flex flex-wrap items-baseline gap-3">
            <h1 className="truncate text-[24px] font-semibold leading-tight">{activeTag ? `#${activeTag}` : title}</h1>
            {activeTag && onSelectTag && (
              <Btn onClick={() => onSelectTag(null)} className="h-7 px-2 text-[12px]">
                clear filter ×
              </Btn>
            )}
          </div>
          {!settledView && (
            <div className="flex flex-wrap items-center gap-3">
              {props.onLayoutChange && (
                <div role="radiogroup" aria-label="View" className="inline-flex border border-[var(--graph-frame)] text-[12px]">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={true}
                    onClick={() => props.onLayoutChange?.("shelf")}
                    className="bg-invert px-2.5 py-1 font-medium text-background"
                  >
                    by shelf
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={false}
                    onClick={() => props.onLayoutChange?.("board")}
                    className="px-2.5 py-1 text-graph-muted transition-colors hover:bg-hover hover:text-foreground"
                  >
                    board
                  </button>
                </div>
              )}
              <Btn variant="primary" onClick={() => props.onNewNote(active ?? undefined)} title="New note (Ctrl+N)">
                + new note
              </Btn>
            </div>
          )}
        </header>

        {!settledView && topTags.length > 0 && onSelectTag && (
          <div className="mt-4 flex flex-wrap items-center gap-1.5 text-[12px]" role="group" aria-label="Filter by tag">
            <button
              type="button"
              onClick={() => onSelectTag(null)}
              className={`px-2 py-0.5 transition-colors ${!activeTag ? "bg-invert text-background font-medium" : "text-graph-muted hover:bg-hover hover:text-foreground"}`}
            >
              [all]
            </button>
            {topTags.map((item) => {
              const selected = activeTag === item.tag;
              return (
                <button
                  key={item.tag}
                  type="button"
                  onClick={() => onSelectTag(item.tag)}
                  className={`px-2 py-0.5 tabular-nums transition-colors ${selected ? "bg-invert text-background font-medium" : "text-graph-muted hover:bg-hover hover:text-foreground"}`}
                >
                  [#{item.tag} {item.count}]
                </button>
              );
            })}
          </div>
        )}

        <div className="mt-12 space-y-12">
          {loading ? (
            <div className="tm-grid">
              {[0, 1, 2, 3, 4, 5].map((cell) => (
                <div key={cell} className="graph-frame h-[130px]" style={{ animation: "tm-blink 1.6s steps(2) infinite", animationDelay: `${cell * 120}ms` }} />
              ))}
            </div>
          ) : groups.length === 0 ? (
            <Callout title={settledView ? "nothing settled" : "no notes"} className="max-w-[640px]">
              {settledView ? "Settle a note from its menu and it waits here. Search still finds it." : "Press Ctrl+N to write the first note."}
            </Callout>
          ) : (
            groups.map((group, index) => {
              // Each shelf hears only about its own cards, so pressing one renders one shelf.
              const own = (id: string | null | undefined) => (id && group.notes.some((note) => note.id === id) ? id : null);
              return (
                <ShelfSection
                  key={group.shelf}
                  shelf={group.shelf}
                  notes={group.notes}
                  index={index}
                  eager={visible.length <= 80}
                  readOnly={settledView}
                  collapsed={!!collapsed[group.shelf]}
                  dropActive={over === group.shelf && dragNote?.category !== group.shelf}
                  draggingId={own(dragNote?.id)}
                  pressedId={own(pressed)}
                  landedId={own(landed)}
                  reorderTargetId={own(reorderOver)}
                  onToggleCollapse={shelfCalls.toggleCollapse}
                  onNewNote={shelfCalls.newNote}
                  onShelfMenu={props.onShelfMenu && shelfCalls.shelfMenu}
                  onOpen={shelfCalls.open}
                  onArm={stableArm}
                  onToggleItem={shelfCalls.toggleItem}
                  onContextMenu={props.onContextMenu && stableContextMenu}
                  onToggleSettled={props.onToggleSettled && shelfCalls.toggleSettled}
                  onSelectTag={shelfCalls.selectTag}
                />
              );
            })
          )}
        </div>
      </div>

      {dragNote &&
        createPortal(
          <div
            ref={dragGhostRef}
            className="pointer-events-none fixed left-0 top-0 z-[9999]"
            style={{
              transform: `translate3d(${dragPosRef.current.x + 14}px, ${dragPosRef.current.y + 10}px, 0)`,
              willChange: "transform",
            }}
          >
            <div className="tm-layer graph-frame max-w-[300px] px-[2ch] py-2">
              <div className="truncate font-semibold">{cleanText(dragNote.title) || "untitled"}</div>
              {over && <div className="mt-1 text-[12px] text-graph-accent">→ {cleanText(over)}</div>}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
});
