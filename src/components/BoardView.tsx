import type { PointerEvent as ReactPointerEvent } from "react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  const rowRef = useRef<HTMLDivElement | null>(null);
  const timers = useRef({ land: 0, beat: 0 });
  const revealLane = useRef<BoardLane | null>(null);
  const [frameEl, setFrameEl] = useState<HTMLDivElement | null>(null);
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
          <div ref={rowRef} data-board-scroll="x" className="board-a-row scroll" data-visible={visible.length}>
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
