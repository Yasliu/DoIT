import type { PointerEvent as ReactPointerEvent } from "react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { NoteItem } from "../../api/tauriBridge";
import { useDragEdgeScroll } from "../../hooks/useDragEdgeScroll";
import { DRAG_LAYER, elementBeneathDragLayer, usePointerSession } from "../../hooks/usePointerSession";
import { useStableHandlers } from "../../hooks/useStableHandlers";
import {
  BOARD_LANES,
  canMoveToLane,
  groupBoardNotes,
  groupLaneByShelf,
  laneName,
  laneOf,
  settleableDoneNotes,
  type BoardLane,
} from "../../lib/boardLanes";
import { SHELF_PAGE, pageOf } from "../../lib/shelfPage";
import { computeWorkspaceTags } from "../../lib/tags";
import { cleanText } from "../../lib/text";
import { Btn } from "../ui";
import { NoteCard } from "./NoteCard";

export interface MarkdownBoardViewProps {
  notes: NoteItem[];
  shelves: string[];
  active: string | null;
  activeTag: string | null;
  loading: boolean;
  openId: string | null;
  onLayoutChange: (layout: "shelf" | "board") => void;
  onSelectTag: (tag: string | null) => void;
  onOpen: (note: NoteItem, rect: DOMRect, maximize?: boolean) => void;
  onToggleItem: (note: NoteItem, itemId: string) => void;
  onContextMenu: (event: React.MouseEvent, note: NoteItem) => void;
  onToggleSettled: (note: NoteItem) => void;
  onNewNote: (lane?: BoardLane) => void;
  onSettleAll: (notes: NoteItem[]) => void;
  onMoveLane: (note: NoteItem, lane: BoardLane) => void;
  onKeyMoveLane: (note: NoteItem, delta: -1 | 1) => void;
  onMoveShelf: (note: NoteItem, shelf: string, copy?: boolean) => void;
  onRefuseText: (note: NoteItem) => void;
}

const LANE_GLYPH: Record<BoardLane, string> = { todo: "◌", doing: "◐", done: "●" };

interface DragMeta {
  note: NoteItem;
  from: BoardLane;
  over: BoardLane | null;
  shelf: string | null;
}

/**
 * ILOVEMARKDOWN Board view: three monospace columns (`to do`, `doing`, `done`), shelf rules inside,
 * keyboard `Alt+ArrowLeft/Right`, and isolated styles from `canvas.css`.
 */
export const BoardView = React.memo(function BoardView(props: MarkdownBoardViewProps) {
  const { by } = useMemo(
    () => groupBoardNotes(props.notes, props.shelves, props.active, props.activeTag),
    [props.notes, props.shelves, props.active, props.activeTag],
  );
  const topTags = useMemo(() => computeWorkspaceTags(props.notes, false).slice(0, 12), [props.notes]);

  const [drag, setDrag] = useState<DragMeta | null>(null);
  const [pressed, setPressed] = useState<string | null>(null);
  const [landed, setLanded] = useState<string | null>(null);
  const dragPos = useRef({ x: 0, y: 0 });
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const timers = useRef({ land: 0, beat: 0 });
  const edgeScroll = useDragEdgeScroll();
  const pointer = usePointerSession();

  const latest = useRef(props);
  latest.current = props;

  useEffect(
    () => () => {
      window.clearTimeout(timers.current.land);
      window.clearTimeout(timers.current.beat);
    },
    [],
  );

  // Keep the open sheet note's lane scrolled into horizontal view.
  useEffect(() => {
    if (!props.openId) return;
    const t = window.setTimeout(() => {
      const row = rowRef.current;
      const laneEl = row
        ?.querySelector(`[data-note-id="${props.openId}"]`)
        ?.closest("[data-lane]") as HTMLElement | null;
      if (!row || !laneEl) return;
      const r = row.getBoundingClientRect();
      const l = laneEl.getBoundingClientRect();
      if (l.left < r.left) row.scrollBy({ left: l.left - r.left, behavior: "smooth" });
      else if (l.right > r.right) row.scrollBy({ left: Math.min(l.left - r.left, l.right - r.right), behavior: "smooth" });
    }, 300);
    return () => window.clearTimeout(t);
  }, [props.openId]);

  const arm = useCallback(
    (event: ReactPointerEvent, note: NoteItem) => {
      if (event.button !== 0) return;
      const root = event.currentTarget as HTMLElement;
      const rect = root.getBoundingClientRect();
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      const downAt = performance.now();
      const from = laneOf(note);
      let moved = false;
      let done = false;
      let sidebarTarget: HTMLElement | null = null;
      let lastOver: BoardLane | null = null;
      let lastShelf: string | null = null;

      window.clearTimeout(timers.current.beat);
      setPressed(note.id);
      try {
        root.setPointerCapture(pointerId);
      } catch {
        /* best effort */
      }

      const readTarget = (x: number, y: number) => {
        const under = elementBeneathDragLayer(x, y);
        const lane = ((under?.closest("[data-lane]") as HTMLElement | null)?.dataset.lane ?? null) as BoardLane | null;
        const shelfEl = under?.closest("[data-shelf]") as HTMLElement | null;
        return { lane, shelfEl, shelf: shelfEl?.dataset.shelf ?? null };
      };

      const detach = () => {
        pointer.end(session);
        edgeScroll.stop();
        sidebarTarget?.removeAttribute("data-drop-over");
        try {
          root.releasePointerCapture(pointerId);
        } catch {
          /* already released */
        }
      };

      const onMove = (e: PointerEvent) => {
        if (e.pointerId !== pointerId || done) return;
        if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) < 6) return;

        const { lane, shelf, shelfEl } = readTarget(e.clientX, e.clientY);
        if (shelfEl !== sidebarTarget) {
          sidebarTarget?.removeAttribute("data-drop-over");
          sidebarTarget = shelfEl;
          sidebarTarget?.setAttribute("data-drop-over", "");
        }
        edgeScroll.updatePointer(e.clientX, e.clientY);

        if (!moved) {
          moved = true;
          setPressed(null);
          window.getSelection()?.removeAllRanges();
          dragPos.current = { x: e.clientX, y: e.clientY };
          lastOver = lane;
          lastShelf = shelf;
          setDrag({ note, from, over: lane, shelf });
        } else {
          dragPos.current = { x: e.clientX, y: e.clientY };
          if (ghostRef.current) {
            ghostRef.current.style.transform = `translate3d(${e.clientX + 14}px, ${e.clientY + 10}px, 0)`;
          }
          if (lane !== lastOver || shelf !== lastShelf) {
            lastOver = lane;
            lastShelf = shelf;
            setDrag((prev) => (prev ? { ...prev, over: lane, shelf } : prev));
          }
        }
      };

      const onUp = (e: PointerEvent) => {
        if (e.pointerId !== pointerId || done) return;
        done = true;
        if (!moved) {
          const wait = Math.max(0, 90 - (performance.now() - downAt));
          detach();
          timers.current.beat = window.setTimeout(() => {
            setPressed(null);
            latest.current.onOpen(note, rect);
          }, wait);
          return;
        }
        const { lane, shelf } = readTarget(e.clientX, e.clientY);
        detach();
        setDrag(null);
        const cur = latest.current;
        if (shelf && shelf.toLowerCase() !== (note.category || "Uncategorized").toLowerCase()) {
          cur.onMoveShelf(note, shelf, e.ctrlKey);
          return;
        }
        if (!lane || lane === from) return;
        if (!canMoveToLane(note, lane)) {
          cur.onRefuseText(note);
          return;
        }
        cur.onMoveLane(note, lane);
        setLanded(note.id);
        window.clearTimeout(timers.current.land);
        timers.current.land = window.setTimeout(() => setLanded(null), 700);
      };

      const onCancel = () => {
        if (done) return;
        done = true;
        detach();
        setDrag(null);
        setPressed(null);
      };

      const session = { move: onMove, up: onUp, cancel: onCancel };
      pointer.begin(session);
    },
    [edgeScroll, pointer],
  );

  const handlers = useStableHandlers({
    onOpen: props.onOpen,
    onArm: arm,
    onToggleItem: props.onToggleItem,
    onContextMenu: props.onContextMenu,
    onToggleSettled: props.onToggleSettled,
    onSelectTag: (tag: string) => props.onSelectTag(tag),
    onMoveLane: props.onKeyMoveLane,
  });

  const refused = (lane: BoardLane) =>
    Boolean(drag && drag.over === lane && drag.note.format === "txt" && lane !== "todo");
  const dropOver = (lane: BoardLane) =>
    Boolean(drag && drag.over === lane && lane !== drag.from && !refused(lane));
  const title = props.active ? cleanText(props.active) : "All notes";

  return (
    <div className="relative h-full bg-background">
      <div
        data-slot="canvas-stage"
        className="mx-auto flex h-full w-full max-w-[1280px] min-h-0 flex-col px-6 pt-12 sm:px-12"
      >
        <header className="flex flex-wrap items-center justify-between gap-6">
          <div className="flex min-w-0 flex-wrap items-baseline gap-3">
            <h1 className="truncate text-[24px] font-semibold leading-tight">
              {props.activeTag ? `#${props.activeTag}` : title}
            </h1>
            {props.activeTag && (
              <Btn onClick={() => props.onSelectTag(null)} className="h-7 px-2 text-[12px]">
                clear filter ×
              </Btn>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div role="radiogroup" aria-label="Canvas layout" className="inline-flex border border-[var(--graph-frame)] text-[12px]">
              <button
                type="button"
                role="radio"
                aria-checked={false}
                onClick={() => props.onLayoutChange("shelf")}
                className="px-2.5 py-1 text-graph-muted transition-colors hover:bg-hover hover:text-foreground"
              >
                by shelf
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={true}
                onClick={() => props.onLayoutChange("board")}
                className="bg-invert px-2.5 py-1 font-medium text-background"
              >
                board
              </button>
            </div>
            <Btn variant="primary" onClick={() => props.onNewNote()} title="New note (Ctrl+N)">
              + new note
            </Btn>
          </div>
        </header>

        {topTags.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-1.5 text-[12px]" role="group" aria-label="Filter by tag">
            <button
              type="button"
              onClick={() => props.onSelectTag(null)}
              className={`px-2 py-0.5 transition-colors ${!props.activeTag ? "bg-invert text-background font-medium" : "text-graph-muted hover:bg-hover hover:text-foreground"}`}
            >
              [all]
            </button>
            {topTags.map((item) => {
              const selected = props.activeTag === item.tag;
              return (
                <button
                  key={item.tag}
                  type="button"
                  onClick={() => props.onSelectTag(item.tag)}
                  className={`px-2 py-0.5 tabular-nums transition-colors ${selected ? "bg-invert text-background font-medium" : "text-graph-muted hover:bg-hover hover:text-foreground"}`}
                >
                  [#{item.tag} {item.count}]
                </button>
              );
            })}
          </div>
        )}

        <div ref={rowRef} data-board-scroll="x" className="tm-board-row">
          {BOARD_LANES.map((l) => (
            <MarkdownBoardLane
              key={l.id}
              lane={l.id}
              notes={by[l.id]}
              singleShelf={Boolean(props.active)}
              pressedId={pressed}
              draggingId={drag?.note.id ?? null}
              landedId={landed}
              isDropOver={dropOver(l.id)}
              isRefused={refused(l.id)}
              onNewNote={props.onNewNote}
              onSettleAll={props.onSettleAll}
              handlers={handlers}
            />
          ))}
        </div>
      </div>

      {drag &&
        createPortal(
          <>
            <div {...DRAG_LAYER} className="fixed inset-0 z-[9998] cursor-grabbing" onWheel={edgeScroll.wheel} />
            <div
              ref={ghostRef}
              className="pointer-events-none fixed left-0 top-0 z-[9999]"
              style={{
                transform: `translate3d(${dragPos.current.x + 14}px, ${dragPos.current.y + 10}px, 0)`,
                willChange: "transform",
              }}
            >
              <div className="tm-layer graph-frame max-w-[300px] px-[2ch] py-2">
                <div className="truncate font-semibold">{cleanText(drag.note.title) || "untitled"}</div>
                <div className="mt-1 text-[12px] text-graph-accent">
                  {drag.note.format === "txt" && drag.over && drag.over !== "todo"
                    ? "text notes stay in to do"
                    : `${laneName(drag.from).toLowerCase()} → ${
                        drag.shelf ? `shelf ${cleanText(drag.shelf)}` : drag.over ? laneName(drag.over).toLowerCase() : "…"
                      }`}
                </div>
              </div>
            </div>
          </>,
          document.body,
        )}
    </div>
  );
});

interface MarkdownBoardLaneProps {
  lane: BoardLane;
  notes: NoteItem[];
  singleShelf: boolean;
  pressedId: string | null;
  draggingId: string | null;
  landedId: string | null;
  isDropOver: boolean;
  isRefused: boolean;
  onNewNote: (lane: BoardLane) => void;
  onSettleAll: (notes: NoteItem[]) => void;
  handlers: {
    onOpen: (note: NoteItem, rect: DOMRect, maximize?: boolean) => void;
    onArm: (event: ReactPointerEvent, note: NoteItem) => void;
    onToggleItem: (note: NoteItem, itemId: string) => void;
    onContextMenu: (event: React.MouseEvent, note: NoteItem) => void;
    onToggleSettled: (note: NoteItem) => void;
    onSelectTag: (tag: string) => void;
    onMoveLane: (note: NoteItem, delta: -1 | 1) => void;
  };
}

const MarkdownBoardLane = React.memo(function MarkdownBoardLane({
  lane,
  notes,
  singleShelf,
  pressedId,
  draggingId,
  landedId,
  isDropOver,
  isRefused,
  onNewNote,
  onSettleAll,
  handlers,
}: MarkdownBoardLaneProps) {
  const [shown, setShown] = useState(SHELF_PAGE);
  const page = useMemo(() => pageOf(notes, shown, landedId), [notes, shown, landedId]);
  const runs = useMemo(() => groupLaneByShelf(page), [page]);
  const hidden = notes.length - page.length;
  const label = laneName(lane).toLowerCase();

  return (
    <section
      data-lane={lane}
      data-drop-over={isDropOver || undefined}
      data-refused={isRefused || undefined}
      className="tm-board-lane"
    >
      <div className="flex items-center gap-[1ch] px-1 py-1 text-[13px]">
        <span className={lane === "doing" ? "text-graph-accent" : "text-graph-muted"} aria-hidden="true">
          {LANE_GLYPH[lane]}
        </span>
        <h2 className="font-semibold text-foreground">{label}</h2>
        <span className="tabular-nums text-graph-muted">{notes.length}</span>
        <span className="tm-rule" aria-hidden="true" />
        {lane === "done" && notes.length > 0 && (
          <button
            type="button"
            onClick={() => onSettleAll(settleableDoneNotes(notes))}
            className="shrink-0 whitespace-nowrap text-[12px] text-graph-muted transition-colors hover:text-graph-accent"
            title="Put every note in done away. Search still finds them."
          >
            settle all
          </button>
        )}
        <button
          type="button"
          onClick={() => onNewNote(lane)}
          className="shrink-0 whitespace-nowrap text-[12px] text-graph-accent transition-colors hover:underline"
          aria-label={`New note in ${label}`}
        >
          + note
        </button>
      </div>

      <div data-board-scroll="y" className="tm-board-body">
        {notes.length === 0 ? (
          <button type="button" onClick={() => onNewNote(lane)} className="tm-board-empty">
            <span className="text-[12.5px] text-foreground">
              {isDropOver ? "drop to move it here" : `nothing in ${label}`}
            </span>
            <span className="text-[11.5px] text-graph-muted">drag a note here, or + note</span>
          </button>
        ) : (
          runs.map((run, idx) => (
            <div key={`${run.shelf}-${idx}`} className="flex flex-col gap-4">
              {!singleShelf && (
                <div className="flex items-center gap-[1ch] text-[12px] text-graph-muted">
                  <span aria-hidden="true">■</span>
                  <span className="truncate font-medium text-foreground">{cleanText(run.shelf)}</span>
                  <span className="tabular-nums">{run.notes.length}</span>
                  <span className="tm-rule" aria-hidden="true" />
                </div>
              )}
              {run.notes.map((n) => (
                <NoteCard
                  key={n.id}
                  note={n}
                  pressed={pressedId === n.id}
                  dragging={draggingId === n.id}
                  landed={landedId === n.id}
                  onOpen={handlers.onOpen}
                  onArm={handlers.onArm}
                  onToggleItem={handlers.onToggleItem}
                  onContextMenu={handlers.onContextMenu}
                  onToggleSettled={handlers.onToggleSettled}
                  onSelectTag={handlers.onSelectTag}
                  onMoveLane={handlers.onMoveLane}
                />
              ))}
            </div>
          ))
        )}
        {hidden > 0 && (
          <Btn onClick={() => setShown((n) => n + SHELF_PAGE)} className="mt-2">
            show {Math.min(hidden, SHELF_PAGE)} more of {hidden.toLocaleString()}
          </Btn>
        )}
      </div>

      {isRefused && (
        <div className="tm-board-refused" aria-hidden="true">
          Text notes stay in to do. Switch it to md to move it.
        </div>
      )}
    </section>
  );
});
