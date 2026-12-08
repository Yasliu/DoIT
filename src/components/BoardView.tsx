import type { PointerEvent as ReactPointerEvent } from "react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CheckCircleIcon,
  CircleDashedIcon,
  CircleHalfIcon,
  CircleIcon,
  PlusIcon,
} from "@phosphor-icons/react";
import type { NoteItem } from "../api/tauriBridge";
import { useDragEdgeScroll } from "../hooks/useDragEdgeScroll";
import { DRAG_LAYER, elementBeneathDragLayer, usePointerSession } from "../hooks/usePointerSession";
import { useStableHandlers } from "../hooks/useStableHandlers";
import {
  BOARD_LANES,
  canMoveToLane,
  groupBoardNotes,
  groupLaneByShelf,
  laneName,
  laneOf,
  settleableDoneNotes,
  type BoardLane,
} from "../lib/boardLanes";
import { SHELF_PAGE, pageOf } from "../lib/shelfPage";
import { computeWorkspaceTags } from "../lib/tags";
import { accentFor, cleanText, longDate } from "../lib/text";
import { LayoutToggle } from "./LayoutToggle";
import { NoteTile } from "./NoteTile";

export interface BoardViewProps {
  notes: NoteItem[];
  shelves: string[];
  active: string | null;
  activeTag: string | null;
  loading: boolean;
  /** Currently open sheet note id so horizontal scroll keeps its lane visible. */
  openId: string | null;
  onLayoutChange: (layout: "shelf" | "board") => void;
  onSelectTag: (tag: string | null) => void;
  onOpen: (note: NoteItem, rect: DOMRect, maximize?: boolean) => void;
  onToggleItem: (note: NoteItem, itemId: string) => void;
  onContextMenu: (event: React.MouseEvent, note: NoteItem) => void;
  onToggleSettled: (note: NoteItem) => void;
  onNewNote: (lane?: BoardLane) => void;
  onSettleAll: (notes: NoteItem[]) => void;
  onMoveLane: (note: NoteItem, lane: BoardLane, announce?: boolean) => void;
  onKeyMoveLane: (note: NoteItem, delta: -1 | 1) => void;
  onMoveShelf: (note: NoteItem, shelf: string, copy?: boolean) => void;
  onRefuseText: (note: NoteItem) => void;
}

const LANE_ICON = { todo: CircleDashedIcon, doing: CircleHalfIcon, done: CircleIcon } as const;

interface DragMeta {
  note: NoteItem;
  from: BoardLane;
  dx: number;
  w: number;
  over: BoardLane | null;
  shelf: string | null;
}

/**
 * Three-column Board projection (`To do`, `Doing`, `Done`) over existing desk notes in the Modern design.
 */
export const BoardView = React.memo(function BoardView(props: BoardViewProps) {
  const { visible, by } = useMemo(
    () => groupBoardNotes(props.notes, props.shelves, props.active, props.activeTag),
    [props.notes, props.shelves, props.active, props.activeTag],
  );
  const tags = useMemo(() => computeWorkspaceTags(props.notes, false).slice(0, 12), [props.notes]);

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

  // When a sheet opens and narrows the canvas, scroll horizontally so the active note's lane stays visible.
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
          const w = Math.min(Math.max(rect.width, 220), 300);
          const dx = Math.min(Math.max(24, startX - rect.left), w - 24);
          dragPos.current = { x: e.clientX, y: e.clientY };
          lastOver = lane;
          lastShelf = shelf;
          setDrag({ note, from, dx, w, over: lane, shelf });
        } else {
          dragPos.current = { x: e.clientX, y: e.clientY };
          if (ghostRef.current) {
            ghostRef.current.style.transform = `translate3d(${e.clientX - Math.min(Math.max(24, startX - rect.left), Math.min(Math.max(rect.width, 220), 300) - 24)}px, ${e.clientY - 27}px, 0)`;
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
        cur.onMoveLane(note, lane, false);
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

  return (
    <div className="relative h-full">
      <div
        data-slot="canvas-stage"
        className="mx-auto flex h-full w-full max-w-[1280px] min-h-0 flex-col px-4 pt-5 sm:px-6"
      >
        <header className="flex flex-wrap items-start justify-between gap-4 sm:gap-8">
          <div className="min-w-0">
            <div className="micro">{longDate(Date.now())}</div>
            <h1 data-slot="page-title" className="mt-2.5 text-[32px] font-medium leading-[1.04] tracking-[-0.04em] text-ink-1">
              {props.activeTag ? `#${props.activeTag}` : (props.active ?? "All notes")}
            </h1>
            <p data-slot="page-meta" className="mt-2.5 max-w-[52ch] text-[12.5px] leading-relaxed text-ink-3">
              {props.loading
                ? "Opening your notes…"
                : `${by.todo.length} to do · ${by.doing.length} doing · ${by.done.length} done`}
            </p>
          </div>
          <div className="mt-1 flex flex-wrap shrink-0 items-center gap-2">
            <LayoutToggle value="board" onChange={props.onLayoutChange} />
            <button type="button" onClick={() => props.onNewNote()} className="btn" data-variant="primary">
              <PlusIcon size={14} />
              <span>New note</span>
            </button>
          </div>
        </header>

        {tags.length > 0 && (
          <div className="mt-5 flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by tag">
            <button
              type="button"
              onClick={() => props.onSelectTag(null)}
              data-active={!props.activeTag || undefined}
              className="ui-tag-chip"
            >
              All
            </button>
            {tags.map((t) => (
              <button
                key={t.tag}
                type="button"
                onClick={() => props.onSelectTag(t.tag)}
                data-active={props.activeTag === t.tag || undefined}
                className="ui-tag-chip"
              >
                <span>#{t.tag}</span>
                <span className="text-[10.5px] tabular-nums opacity-70">{t.count}</span>
              </button>
            ))}
          </div>
        )}

        <div ref={rowRef} data-board-scroll="x" className="board-a-row scroll" data-visible={visible.length}>
          {BOARD_LANES.map((laneDef) => (
            <BoardLaneColumn
              key={laneDef.id}
              lane={laneDef.id}
              notes={by[laneDef.id]}
              shelves={props.shelves}
              singleShelf={Boolean(props.active)}
              pressedId={pressed}
              draggingId={drag?.note.id ?? null}
              landedId={landed}
              isDropOver={dropOver(laneDef.id)}
              isRefused={refused(laneDef.id)}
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
                width: drag.w,
                transform: `translate3d(${dragPos.current.x - drag.dx}px, ${dragPos.current.y - 27}px, 0)`,
                willChange: "transform",
              }}
            >
              <div className="board-ghost" data-refused={(drag.note.format === "txt" && drag.over && drag.over !== "todo") || undefined}>
                <div className="truncate text-[14px] font-medium tracking-[-0.01em] text-ink-1">
                  {cleanText(drag.note.title) || "Untitled"}
                </div>
                <div className="mt-1.5 font-mono text-[9.5px] uppercase tracking-[0.12em] text-ink-4">
                  {drag.note.format === "txt" && drag.over && drag.over !== "todo"
                    ? "Text notes stay in To do"
                    : `${laneName(drag.from)} → ${drag.shelf ? `shelf ${drag.shelf}` : drag.over ? laneName(drag.over) : "…"}`}
                </div>
              </div>
            </div>
          </>,
          document.body,
        )}
    </div>
  );
});

interface BoardLaneColumnProps {
  lane: BoardLane;
  notes: NoteItem[];
  shelves: string[];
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

const BoardLaneColumn = React.memo(function BoardLaneColumn({
  lane,
  notes,
  shelves,
  singleShelf,
  pressedId,
  draggingId,
  landedId,
  isDropOver,
  isRefused,
  onNewNote,
  onSettleAll,
  handlers,
}: BoardLaneColumnProps) {
  const [shown, setShown] = useState(SHELF_PAGE);
  const page = useMemo(() => pageOf(notes, shown, landedId), [notes, shown, landedId]);
  const runs = useMemo(() => groupLaneByShelf(page), [page]);
  const hidden = notes.length - page.length;
  const Icon = LANE_ICON[lane];

  return (
    <section
      data-lane={lane}
      data-drop-over={isDropOver || undefined}
      data-refused={isRefused || undefined}
      className="board-a-lane"
    >
      <div data-slot="lane-head" className="board-lane-head">
        <Icon size={14} weight={lane === "done" ? "fill" : "regular"} className="board-lane-icon" data-lane-icon={lane} />
        <h2 className="text-[14px] font-[560] tracking-[-0.008em] text-ink-1">{laneName(lane)}</h2>
        <span className="text-[13px] font-medium tabular-nums text-ink-4">{notes.length}</span>
        <span className="flex-1" />
        {lane === "done" && notes.length > 0 && (
          <button
            type="button"
            data-slot="lane-settle"
            className="ghost !h-6 !px-1.5 whitespace-nowrap"
            onClick={() => onSettleAll(settleableDoneNotes(notes))}
            title="Put every note in Done away. Search still finds them."
          >
            <CheckCircleIcon size={13} />
            <span>Settle all</span>
          </button>
        )}
        <button
          type="button"
          data-slot="lane-add"
          className="ghost !size-6 !p-0 !inline-flex !items-center !justify-center"
          onClick={() => onNewNote(lane)}
          aria-label={`New note in ${laneName(lane)}`}
          title={`New note in ${laneName(lane)}`}
        >
          <PlusIcon size={14} />
        </button>
      </div>

      <div data-board-scroll="y" className="board-a-body scroll">
        {notes.length === 0 ? (
          <button type="button" onClick={() => onNewNote(lane)} className="board-empty">
            <span className="text-[12.5px] text-ink-3">
              {isDropOver ? `Release to move it to ${laneName(lane)}.` : `Nothing in ${laneName(lane)}.`}
            </span>
            <span className="mt-1 font-mono text-[9.5px] uppercase tracking-[0.1em] text-ink-4">
              Drag a note here, or press +
            </span>
          </button>
        ) : (
          runs.map((run, idx) => (
            <div key={`${run.shelf}-${idx}`} className="flex flex-col gap-3.5">
              {!singleShelf && (
                <div className="board-a-shelf">
                  <span className="size-1.5 rounded-full" style={{ backgroundColor: accentFor(run.shelf, shelves) }} />
                  <span>{cleanText(run.shelf)}</span>
                  <span className="tabular-nums text-ink-4">{run.notes.length}</span>
                </div>
              )}
              {run.notes.map((n) => (
                <NoteTile
                  key={n.id}
                  note={n}
                  shelves={shelves}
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
          <button type="button" onClick={() => setShown((s) => s + SHELF_PAGE)} className="ghost mt-2 !h-8 text-[12px]">
            Show {Math.min(hidden, SHELF_PAGE)} more of {hidden.toLocaleString()}
          </button>
        )}
      </div>

      {isRefused && (
        <div className="board-refused-label" aria-hidden="true">
          <span>Text notes stay in To do.</span>
          <span>Switch it to Markdown to move it.</span>
        </div>
      )}
    </section>
  );
});
