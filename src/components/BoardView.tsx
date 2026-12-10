import type { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from "react";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CheckCircleIcon,
  DotsThreeIcon,
  EyeSlashIcon,
  PencilSimpleIcon,
  PlusIcon,
  SidebarSimpleIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import type { NoteItem } from "../api/tauriBridge";
import type { LaneActions } from "../hooks/useLanes";
import { useDragEdgeScroll } from "../hooks/useDragEdgeScroll";
import { DRAG_LAYER, elementBeneathDragLayer, usePointerSession } from "../hooks/usePointerSession";
import { useStableHandlers } from "../hooks/useStableHandlers";
import { useWidthAtLeast } from "../hooks/useWidthAtLeast";
import {
  canMoveToLane,
  groupBoardNotes,
  groupLaneByShelf,
  laneName,
  laneNameProblem,
  laneOf,
  settleableDoneNotes,
  shownLanes,
  type BoardLane,
  type Lane,
} from "../lib/boardLanes";
import { SHELF_PAGE, pageOf } from "../lib/shelfPage";
import { computeWorkspaceTags } from "../lib/tags";
import { accentFor, cleanText, longDate } from "../lib/text";
import { AnchoredMenu, type AnchoredMenuItem } from "./AnchoredMenu";
import { LaneIcon } from "./laneIcons";
import { LayoutToggle } from "./LayoutToggle";
import { NoteTile } from "./NoteTile";
import { OffBoardPanel } from "./OffBoardPanel";
import { TagFilter } from "./TagFilter";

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
  /** The lanes and what can be done to them (see `useLanes`). */
  lanes: LaneActions;
  /** Asks before deleting a lane the user made. */
  onDeleteLane: (lane: Lane) => void;
  /**
   * The note last moved by keys, a menu or the open note's lane button: kept on its new lane's
   * first page, so it is drawn and can take focus even where that lane runs long.
   */
  keepNoteId?: string | null;
}

interface DragMeta {
  note: NoteItem;
  from: BoardLane;
  dx: number;
  w: number;
  /** The lane under the pointer: a column on the Board, or a row in the Off the board panel. */
  over: BoardLane | null;
  /** The pointer is over the Off the board panel. */
  overOff: boolean;
  shelf: string | null;
}

/**
 * Computes the horizontal scrollLeft that keeps a lane in view without needlessly keeping
 * earlier lanes cut off on the left if the container widens (e.g., collapsing the sidebar).
 */
export function computeLaneRevealScroll({
  currentScrollLeft,
  baseScrollLeft,
  clientWidth,
  laneLeft,
  laneWidth,
}: {
  currentScrollLeft: number;
  baseScrollLeft: number;
  clientWidth: number;
  laneLeft: number;
  laneWidth: number;
}): number {
  if (clientWidth <= 0 || laneWidth <= 0) return Math.max(0, currentScrollLeft);
  const base = Math.max(0, baseScrollLeft);
  const current = Math.max(0, currentScrollLeft);
  const laneRight = laneLeft + laneWidth;
  if (laneLeft >= base && laneRight <= base + clientWidth) {
    return base;
  }
  if (laneLeft < current) {
    return Math.max(0, laneLeft);
  }
  if (laneRight > current + clientWidth) {
    return Math.max(0, Math.min(laneLeft, laneRight - clientWidth));
  }
  return Math.max(base, Math.min(laneLeft, laneRight - clientWidth));
}

/** Computes thumb visibility, width, and X offset for the custom Board horizontal scroller. */
export function computeHorizontalThumb(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
  trackWidth: number,
  minThumbWidth = 36,
): { visible: boolean; width: number; offset: number } {
  const maxScroll = scrollWidth - clientWidth;
  if (maxScroll <= 1 || trackWidth <= 0 || scrollWidth <= 0) {
    return { visible: false, width: 0, offset: 0 };
  }
  const width = Math.min(trackWidth, Math.max(minThumbWidth, (clientWidth / scrollWidth) * trackWidth));
  const maxOffset = Math.max(0, trackWidth - width);
  const progress = Math.max(0, Math.min(1, scrollLeft / maxScroll));
  return { visible: true, width, offset: progress * maxOffset };
}

/**
 * Custom theme-matched horizontal scroller for the Board lanes. Uses element pointer capture
 * directly so WebKitGTK never suffers full-page style invalidations from window listeners.
 */
const BoardHorizontalScroller = React.memo(function BoardHorizontalScroller({
  rowRef,
  mainRef,
  laneCount,
  onUserScroll,
}: {
  rowRef: React.RefObject<HTMLDivElement | null>;
  mainRef: React.RefObject<HTMLDivElement | null>;
  laneCount: number;
  onUserScroll: () => void;
}) {
  const [overflowing, setOverflowing] = useState(false);
  const barRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startScrollLeft: number;
    maxScroll: number;
    travel: number;
  } | null>(null);

  const sync = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    const { scrollLeft, scrollWidth, clientWidth } = row;
    const maxScroll = Math.max(0, scrollWidth - clientWidth);
    const canScroll = maxScroll > 1;
    setOverflowing((prev) => (prev === canScroll ? prev : canScroll));

    const main = mainRef.current;
    if (main) {
      main.toggleAttribute("data-overflow-left", canScroll && scrollLeft > 2);
      main.toggleAttribute("data-overflow-right", canScroll && scrollLeft < maxScroll - 2);
    }

    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!track || !thumb || !canScroll) return;
    const { visible, width, offset } = computeHorizontalThumb(scrollLeft, scrollWidth, clientWidth, track.clientWidth);
    if (!visible) return;
    thumb.style.width = `${width}px`;
    thumb.style.transform = `translate3d(${offset}px, 0, 0)`;
  }, [mainRef, rowRef]);

  useLayoutEffect(() => {
    sync();
  }, [sync, overflowing, laneCount]);

  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const onScroll = () => sync();
    row.addEventListener("scroll", onScroll, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    ro?.observe(row);
    if (trackRef.current) ro?.observe(trackRef.current);
    return () => {
      row.removeEventListener("scroll", onScroll);
      ro?.disconnect();
    };
  }, [rowRef, sync, overflowing]);

  if (!overflowing) return null;

  return (
    <div
      ref={barRef}
      className="board-hscroll"
      aria-hidden="true"
      onWheel={(e) => {
        const row = rowRef.current;
        if (!row || row.scrollWidth <= row.clientWidth + 1) return;
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (delta === 0) return;
        e.preventDefault();
        onUserScroll();
        row.scrollLeft += delta;
      }}
    >
      <div
        ref={trackRef}
        className="board-hscroll-track"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const row = rowRef.current;
          const track = trackRef.current;
          const thumb = thumbRef.current;
          if (!row || !track) return;
          const maxScroll = row.scrollWidth - row.clientWidth;
          if (maxScroll <= 1) return;
          onUserScroll();

          if (thumb && e.target === thumb) {
            const trackWidth = track.clientWidth;
            const thumbWidth = thumb.offsetWidth || computeHorizontalThumb(row.scrollLeft, row.scrollWidth, row.clientWidth, trackWidth).width;
            const travel = Math.max(1, trackWidth - thumbWidth);
            dragRef.current = {
              pointerId: e.pointerId,
              startX: e.clientX,
              startScrollLeft: row.scrollLeft,
              maxScroll,
              travel,
            };
            barRef.current?.setAttribute("data-dragging", "true");
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              /* happy-dom / unsupported */
            }
            e.preventDefault();
            return;
          }

          const trackRect = track.getBoundingClientRect();
          const thumbW =
            thumb?.offsetWidth ||
            computeHorizontalThumb(row.scrollLeft, row.scrollWidth, row.clientWidth, trackRect.width).width;
          const travel = Math.max(1, trackRect.width - thumbW);
          const ratio = Math.max(0, Math.min(1, (e.clientX - trackRect.left - thumbW / 2) / travel));
          const target = ratio * maxScroll;
          if (typeof row.scrollTo === "function") row.scrollTo({ left: target, behavior: "smooth" });
          else row.scrollLeft = target;
        }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          const row = rowRef.current;
          if (!d || e.pointerId !== d.pointerId || !row) return;
          const dx = e.clientX - d.startX;
          row.scrollLeft = Math.max(0, Math.min(d.maxScroll, d.startScrollLeft + (dx / d.travel) * d.maxScroll));
        }}
        onPointerUp={(e) => {
          const d = dragRef.current;
          if (!d || e.pointerId !== d.pointerId) return;
          dragRef.current = null;
          barRef.current?.removeAttribute("data-dragging");
          try {
            e.currentTarget.releasePointerCapture(e.pointerId);
          } catch {
            /* already released */
          }
        }}
        onPointerCancel={(e) => {
          const d = dragRef.current;
          if (!d || e.pointerId !== d.pointerId) return;
          dragRef.current = null;
          barRef.current?.removeAttribute("data-dragging");
          try {
            e.currentTarget.releasePointerCapture(e.pointerId);
          } catch {
            /* already released */
          }
        }}
      >
        <div ref={thumbRef} className="board-hscroll-thumb" />
      </div>
    </div>
  );
});

/** The Board in the default design: the lanes on the Board as columns, the rest in a panel beside them. */
export const BoardView = React.memo(function BoardView(props: BoardViewProps) {
  const allLanes = props.lanes.lanes;
  const board = useMemo(() => shownLanes(allLanes), [allLanes]);
  const { visible, by } = useMemo(
    () => groupBoardNotes(props.notes, props.shelves, props.active, props.activeTag, allLanes),
    [props.notes, props.shelves, props.active, props.activeTag, allLanes],
  );
  const counts = useMemo(() => Object.fromEntries(allLanes.map((l) => [l.id, by[l.id]?.length ?? 0])), [allLanes, by]);
  const tags = useMemo(() => computeWorkspaceTags(props.notes, false), [props.notes]);

  const [drag, setDrag] = useState<DragMeta | null>(null);
  const [pressed, setPressed] = useState<string | null>(null);
  const [landed, setLanded] = useState<string | null>(null);
  const dragPos = useRef({ x: 0, y: 0 });
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const mainRef = useRef<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const timers = useRef({ land: 0, beat: 0 });
  const revealLane = useRef<BoardLane | null>(null);
  const baseScrollLeftRef = useRef(0);
  const autoScrolledRef = useRef(false);
  const programmaticUntilRef = useRef(0);
  const prevOpenIdRef = useRef<string | null>(null);
  const [frameEl, setFrameEl] = useState<HTMLDivElement | null>(null);
  const edgeScroll = useDragEdgeScroll();
  const pointer = usePointerSession();

  const latest = useRef(props);
  latest.current = props;

  const markManualScroll = useCallback(() => {
    autoScrolledRef.current = false;
  }, []);

  const applyAutoScroll = useCallback((row: HTMLDivElement, targetLeft: number, behavior: ScrollBehavior) => {
    const next = Math.max(0, targetLeft);
    programmaticUntilRef.current = performance.now() + (behavior === "smooth" ? 450 : 80);
    if (typeof row.scrollTo === "function") {
      row.scrollTo({ left: next, behavior });
    } else {
      row.scrollLeft = next;
    }
  }, []);

  useEffect(
    () => () => {
      window.clearTimeout(timers.current.land);
      window.clearTimeout(timers.current.beat);
    },
    [],
  );

  // Track manual horizontal scrolls separately from open-note reveal scrolls.
  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const onScroll = () => {
      if (performance.now() > programmaticUntilRef.current) {
        autoScrolledRef.current = false;
      }
    };
    row.addEventListener("scroll", onScroll, { passive: true });
    return () => row.removeEventListener("scroll", onScroll);
  }, []);

  // Reclaim unnecessary horizontal offset when the Board widens (e.g., collapsing the left sidebar)
  // after opening a note forced a rightward scroll.
  useEffect(() => {
    const row = rowRef.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const openId = latest.current.openId;
      if (!autoScrolledRef.current || !openId) return;
      const laneEl = row
        .querySelector(`[data-note-id="${CSS.escape(openId)}"]`)
        ?.closest("[data-lane]") as HTMLElement | null;
      if (!laneEl) return;
      const r = row.getBoundingClientRect();
      const l = laneEl.getBoundingClientRect();
      const next = computeLaneRevealScroll({
        currentScrollLeft: row.scrollLeft,
        baseScrollLeft: baseScrollLeftRef.current,
        clientWidth: row.clientWidth,
        laneLeft: l.left - r.left + row.scrollLeft,
        laneWidth: l.width,
      });
      if (next < row.scrollLeft - 1) {
        applyAutoScroll(row, next, "auto");
      }
    });
    ro.observe(row);
    return () => ro.disconnect();
  }, [applyAutoScroll]);

  // When a sheet opens and narrows the canvas, scroll horizontally so the active note's lane stays
  // visible — and pull back cleanly if space frees up or when the sheet closes.
  useEffect(() => {
    const prevOpenId = prevOpenIdRef.current;
    prevOpenIdRef.current = props.openId;
    const row = rowRef.current;

    if (prevOpenId === null && props.openId !== null && row) {
      baseScrollLeftRef.current = row.scrollLeft;
    }

    if (!props.openId) {
      if (autoScrolledRef.current && row) {
        applyAutoScroll(row, baseScrollLeftRef.current, "smooth");
        autoScrolledRef.current = false;
      }
      return;
    }

    const activeId = props.openId;
    const t = window.setTimeout(() => {
      const targetRow = rowRef.current;
      const laneEl = targetRow
        ?.querySelector(`[data-note-id="${CSS.escape(activeId)}"]`)
        ?.closest("[data-lane]") as HTMLElement | null;
      if (!targetRow || !laneEl) return;
      const r = targetRow.getBoundingClientRect();
      const l = laneEl.getBoundingClientRect();
      const next = computeLaneRevealScroll({
        currentScrollLeft: targetRow.scrollLeft,
        baseScrollLeft: baseScrollLeftRef.current,
        clientWidth: targetRow.clientWidth,
        laneLeft: l.left - r.left + targetRow.scrollLeft,
        laneWidth: l.width,
      });
      if (Math.abs(next - targetRow.scrollLeft) > 1) {
        autoScrolledRef.current = true;
        applyAutoScroll(targetRow, next, "smooth");
      }
    }, 300);
    return () => window.clearTimeout(t);
  }, [props.openId, applyAutoScroll]);

  // A lane just put on the Board from the panel scrolls into view.
  useEffect(() => {
    const id = revealLane.current;
    if (!id) return;
    revealLane.current = null;
    rowRef.current
      ?.querySelector<HTMLElement>(`[data-lane="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  }, [board]);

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
      let lastOff = false;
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
        const offRow = under?.closest("[data-off-lane]") as HTMLElement | null;
        const overOff = Boolean(under?.closest("[data-off-board]"));
        const column = under?.closest("[data-lane]") as HTMLElement | null;
        const lane = (offRow?.dataset.offLane ?? column?.dataset.lane ?? null) as BoardLane | null;
        const shelfEl = under?.closest("[data-shelf]") as HTMLElement | null;
        return { lane, overOff, shelfEl, shelf: shelfEl?.dataset.shelf ?? null };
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

        const { lane, overOff, shelf, shelfEl } = readTarget(e.clientX, e.clientY);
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
          lastOff = overOff;
          lastShelf = shelf;
          setDrag({ note, from, dx, w, over: lane, overOff, shelf });
        } else {
          dragPos.current = { x: e.clientX, y: e.clientY };
          if (ghostRef.current) {
            ghostRef.current.style.transform = `translate3d(${e.clientX - Math.min(Math.max(24, startX - rect.left), Math.min(Math.max(rect.width, 220), 300) - 24)}px, ${e.clientY - 27}px, 0)`;
          }
          if (lane !== lastOver || overOff !== lastOff || shelf !== lastShelf) {
            lastOver = lane;
            lastOff = overOff;
            lastShelf = shelf;
            setDrag((prev) => (prev ? { ...prev, over: lane, overOff, shelf } : prev));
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
        // A note dropped off the Board leaves the view, so the move is announced with Undo.
        const onBoard = cur.lanes.lanes.some((l) => l.id === lane && l.shown);
        cur.onMoveLane(note, lane, !onBoard);
        if (!onBoard) return;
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
    onNewNote: (lane: BoardLane) => props.onNewNote(lane),
    onSettleAll: props.onSettleAll,
    onHideLane: props.lanes.hide,
    onRenameLane: props.lanes.rename,
    onDeleteLane: props.onDeleteLane,
  });

  const textRefused = (lane: BoardLane | null) => Boolean(drag && lane && drag.note.format === "txt" && lane !== "todo");
  const refused = (lane: BoardLane) => Boolean(drag && drag.over === lane && textRefused(lane));
  const dropOver = (lane: BoardLane) => Boolean(drag && drag.over === lane && lane !== drag.from && !refused(lane));
  // Three lanes at their 320 px minimum beside the 184 px panel; narrower, the panel and its toggle hide.
  const roomy = useWidthAtLeast(frameEl, 3 * 320 + 184);
  const panelOpen = props.lanes.panelOpen && roomy;

  return (
    <div className="relative h-full">
      <div data-slot="canvas-stage" data-board="" className="flex h-full w-full min-h-0 flex-col pt-5">
        <header className="min-w-0">
          <div className="micro">{longDate(Date.now())}</div>
          <h1 data-slot="page-title" className="mt-2.5 text-[32px] font-medium leading-[1.04] tracking-[-0.04em] text-ink-1">
            {props.activeTag ? `#${props.activeTag}` : (props.active ?? "All notes")}
          </h1>
          <p data-slot="page-meta" className="mt-2.5 max-w-[52ch] text-[12.5px] leading-relaxed text-ink-3">
            {props.loading
              ? "Opening your notes…"
              : board.map((l) => `${by[l.id]?.length ?? 0} ${l.name.toLowerCase()}`).join(" · ")}
          </p>
        </header>

        {/* The toolbar: the tag filter on the left, the layout and New note on the right. */}
        <div data-slot="canvas-toolbar" className="mt-5 flex flex-wrap items-center gap-2">
          <div className="flex min-w-0 flex-1">
            {tags.length > 0 && <TagFilter tags={tags} active={props.activeTag} onSelect={props.onSelectTag} />}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <LayoutToggle value="board" onChange={props.onLayoutChange} />
            <button type="button" onClick={() => props.onNewNote()} className="btn" data-slot="header-action" data-variant="primary">
              <PlusIcon size={14} />
              <span>New note</span>
            </button>
            {roomy && (
            <button
              type="button"
              onClick={() => props.lanes.setPanelOpen(!panelOpen)}
              className="btn"
              data-slot="header-action"
              data-panel-toggle=""
              aria-pressed={panelOpen}
              aria-label={panelOpen ? "Hide Off the board" : "Show Off the board"}
              title={panelOpen ? "Hide Off the board" : "Show Off the board"}
            >
              <SidebarSimpleIcon size={14} mirrored />
            </button>
            )}
          </div>
        </div>

        <div ref={setFrameEl} className="board-a-frame">
          <div ref={mainRef} className="board-a-main">
            <div
              ref={rowRef}
              data-board-scroll="x"
              className="board-a-row scroll"
              data-visible={visible.length}
              onWheel={(e: ReactWheelEvent<HTMLDivElement>) => {
                const row = e.currentTarget;
                if (e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX) && row.scrollWidth > row.clientWidth + 1) {
                  e.preventDefault();
                  markManualScroll();
                  row.scrollLeft += e.deltaY;
                }
              }}
            >
              {board.map((lane) => (
                <BoardLaneColumn
                  key={lane.id}
                  lane={lane}
                  lanes={allLanes}
                  notes={by[lane.id] ?? []}
                  shelves={props.shelves}
                  singleShelf={Boolean(props.active)}
                  pressedId={pressed}
                  draggingId={drag?.note.id ?? null}
                  landedId={landed}
                  keepId={landed ?? props.keepNoteId ?? null}
                  isDropOver={dropOver(lane.id)}
                  isRefused={refused(lane.id)}
                  handlers={handlers}
                />
              ))}
            </div>
            <BoardHorizontalScroller
              rowRef={rowRef}
              mainRef={mainRef}
              laneCount={board.length}
              onUserScroll={markManualScroll}
            />
          </div>
          {panelOpen && (
            <OffBoardPanel
              lanes={allLanes}
              counts={counts}
              dropOver={Boolean(drag?.overOff)}
              dropLane={drag?.overOff && !textRefused(drag.over) && drag.over !== drag.from ? drag.over : null}
              onShow={(id) => {
                revealLane.current = id;
                props.lanes.show(id);
              }}
              onShowAll={props.lanes.showAll}
              onCreate={(name) => props.lanes.create(name)}
            />
          )}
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
              <div className="drag-ghost" data-refused={textRefused(drag.over) || undefined}>
                <div className="truncate text-[14px] font-[560] leading-5 tracking-[-0.014em] text-ink-1">
                  {cleanText(drag.note.title) || "Untitled"}
                </div>
                <div data-slot="ghost-route" className="truncate">
                  {textRefused(drag.over)
                    ? "Text notes stay in To do"
                    : `${laneName(allLanes, drag.from)} → ${drag.shelf ? `shelf ${drag.shelf}` : drag.over ? laneName(allLanes, drag.over) : "…"}`}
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
  lane: Lane;
  /** Every lane, so a rename can be checked against the others' names. */
  lanes: readonly Lane[];
  notes: NoteItem[];
  shelves: string[];
  singleShelf: boolean;
  pressedId: string | null;
  draggingId: string | null;
  landedId: string | null;
  /** A note that stays on the first page, wherever it sorts: one just dropped or moved here. */
  keepId: string | null;
  isDropOver: boolean;
  isRefused: boolean;
  handlers: {
    onOpen: (note: NoteItem, rect: DOMRect, maximize?: boolean) => void;
    onArm: (event: ReactPointerEvent, note: NoteItem) => void;
    onToggleItem: (note: NoteItem, itemId: string) => void;
    onContextMenu: (event: React.MouseEvent, note: NoteItem) => void;
    onToggleSettled: (note: NoteItem) => void;
    onSelectTag: (tag: string) => void;
    onMoveLane: (note: NoteItem, delta: -1 | 1) => void;
    onNewNote: (lane: BoardLane) => void;
    onSettleAll: (notes: NoteItem[]) => void;
    onHideLane: (lane: BoardLane) => void;
    onRenameLane: (lane: BoardLane, name: string) => void;
    onDeleteLane: (lane: Lane) => void;
  };
}

const BoardLaneColumn = React.memo(function BoardLaneColumn({
  lane,
  lanes,
  notes,
  shelves,
  singleShelf,
  pressedId,
  draggingId,
  landedId,
  keepId,
  isDropOver,
  isRefused,
  handlers,
}: BoardLaneColumnProps) {
  const [shown, setShown] = useState(SHELF_PAGE);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(lane.name);
  const page = useMemo(() => pageOf(notes, shown, keepId), [notes, shown, keepId]);
  const runs = useMemo(() => groupLaneByShelf(page), [page]);
  const hidden = notes.length - page.length;
  const problem = renaming ? laneNameProblem(lanes, draft, lane.id) : null;

  const finishRename = (save: boolean) => {
    if (save && !problem && draft.trim() !== lane.name) handlers.onRenameLane(lane.id, draft);
    setRenaming(false);
  };

  const menuItems = (): AnchoredMenuItem[] => {
    const settleable = settleableDoneNotes(notes);
    const items: AnchoredMenuItem[] = [
      { key: "new", label: `New note in ${lane.name}`, icon: <PlusIcon size={15} />, onSelect: () => handlers.onNewNote(lane.id) },
    ];
    if (lane.id === "done") {
      items.push({
        key: "settle",
        label: "Settle all",
        icon: <CheckCircleIcon size={15} />,
        disabled: settleable.length === 0,
        onSelect: () => handlers.onSettleAll(settleable),
      });
    }
    if (!lane.preset) {
      items.push({
        key: "rename",
        label: "Rename lane",
        icon: <PencilSimpleIcon size={15} />,
        onSelect: () => {
          setDraft(lane.name);
          setRenaming(true);
        },
      });
    }
    if (lane.id !== "todo") {
      items.push({ key: "hide", label: "Hide from board", icon: <EyeSlashIcon size={15} />, onSelect: () => handlers.onHideLane(lane.id) });
    }
    if (!lane.preset) {
      items.push("separator", {
        key: "delete",
        label: "Delete lane…",
        icon: <TrashIcon size={15} />,
        danger: true,
        onSelect: () => handlers.onDeleteLane(lane),
      });
    }
    return items;
  };

  return (
    <section
      data-lane={lane.id}
      data-drop-over={isDropOver || undefined}
      data-refused={isRefused || undefined}
      className="board-a-lane"
    >
      <div data-slot="lane-head" className="board-lane-head">
        <LaneIcon lane={lane.id} className="board-lane-icon" />
        {renaming ? (
          <input
            autoFocus
            className="board-lane-rename"
            value={draft}
            maxLength={40}
            aria-label="Lane name"
            aria-invalid={Boolean(problem) || undefined}
            title={problem ?? undefined}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") finishRename(true);
              if (e.key === "Escape") {
                e.stopPropagation();
                finishRename(false);
              }
            }}
            onBlur={() => finishRename(true)}
          />
        ) : (
          <h2 className="truncate text-[14px] font-[560] tracking-[-0.008em] text-ink-1">{lane.name}</h2>
        )}
        <span className="text-[13px] font-medium tabular-nums text-ink-4">{notes.length}</span>
        <span className="flex-1" />
        <button
          type="button"
          data-slot="lane-add"
          className="ghost !size-6 !p-0 !inline-flex !items-center !justify-center"
          onClick={() => handlers.onNewNote(lane.id)}
          aria-label={`New note in ${lane.name}`}
          title={`New note in ${lane.name}`}
        >
          <PlusIcon size={14} />
        </button>
        <button
          type="button"
          data-slot="lane-add"
          data-open={menu ? "" : undefined}
          className="ghost !size-6 !p-0 !inline-flex !items-center !justify-center"
          onClick={(e) => setMenu(e.currentTarget.getBoundingClientRect())}
          aria-label={`${lane.name} options`}
          title={`${lane.name} options`}
        >
          <DotsThreeIcon size={14} />
        </button>
      </div>
      {menu && <AnchoredMenu anchor={menu} items={menuItems()} label={`${lane.name} options`} onClose={() => setMenu(null)} />}

      <div data-board-scroll="y" className="board-a-body scroll">
        {notes.length === 0 ? (
          <button type="button" onClick={() => handlers.onNewNote(lane.id)} className="board-empty">
            <span className="text-[13px] text-ink-3">
              {isDropOver ? `Release to move it to ${lane.name}.` : `Nothing in ${lane.name}.`}
            </span>
            <span className="mt-1 text-[12px] text-ink-4">Drag a note here, or press +</span>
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
