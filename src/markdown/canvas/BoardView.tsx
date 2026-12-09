import type { PointerEvent as ReactPointerEvent } from "react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { NoteItem } from "../../api/tauriBridge";
import { useDragEdgeScroll } from "../../hooks/useDragEdgeScroll";
import { DRAG_LAYER, elementBeneathDragLayer, usePointerSession } from "../../hooks/usePointerSession";
import { useStableHandlers } from "../../hooks/useStableHandlers";
import { useWidthAtLeast } from "../../hooks/useWidthAtLeast";
import type { LaneActions } from "../../hooks/useLanes";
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
} from "../../lib/boardLanes";
import { SHELF_PAGE, pageOf } from "../../lib/shelfPage";
import { computeWorkspaceTags } from "../../lib/tags";
import { cleanText } from "../../lib/text";
import { Btn, Menu, type MenuItem } from "../ui";
import { NoteCard } from "./NoteCard";
import { laneGlyph } from "./noteMenu";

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
  onMoveLane: (note: NoteItem, lane: BoardLane, announce?: boolean) => void;
  onKeyMoveLane: (note: NoteItem, delta: -1 | 1) => void;
  onMoveShelf: (note: NoteItem, shelf: string, copy?: boolean) => void;
  onRefuseText: (note: NoteItem) => void;
  /** The lanes and what can be done to them (see `useLanes`). */
  lanes: LaneActions;
  /** Asks before deleting a lane the user made. */
  onDeleteLane: (lane: Lane) => void;
}

interface DragMeta {
  note: NoteItem;
  from: BoardLane;
  /** The lane under the pointer: a column, or a row in the off the board column. */
  over: BoardLane | null;
  overOff: boolean;
  shelf: string | null;
}

/**
 * ILOVEMARKDOWN Board view: the lanes on the Board as monospace columns (`to do`, `doing`, `done`,
 * and any the user puts there), shelf rules inside, keyboard `Alt+ArrowLeft/Right`, the rest in an
 * `off the board` column, and isolated styles from `canvas.css`.
 */
export const BoardView = React.memo(function BoardView(props: MarkdownBoardViewProps) {
  const allLanes = props.lanes.lanes;
  const board = useMemo(() => shownLanes(allLanes), [allLanes]);
  const { by } = useMemo(
    () => groupBoardNotes(props.notes, props.shelves, props.active, props.activeTag, allLanes),
    [props.notes, props.shelves, props.active, props.activeTag, allLanes],
  );
  const topTags = useMemo(() => computeWorkspaceTags(props.notes, false).slice(0, 12), [props.notes]);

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

  // A lane just put on the Board from the off the board column scrolls into view.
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
          dragPos.current = { x: e.clientX, y: e.clientY };
          lastOver = lane;
          lastOff = overOff;
          lastShelf = shelf;
          setDrag({ note, from, over: lane, overOff, shelf });
        } else {
          dragPos.current = { x: e.clientX, y: e.clientY };
          if (ghostRef.current) {
            ghostRef.current.style.transform = `translate3d(${e.clientX + 14}px, ${e.clientY + 10}px, 0)`;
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
        // A note dropped off the Board leaves the view, so the move is announced with undo.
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
  // Three lanes at their 260 px minimum, their gaps, and the off the board column; narrower, it hides.
  const roomy = useWidthAtLeast(frameEl, 3 * 260 + 3 * 14 + 210);
  const panelOpen = props.lanes.panelOpen && roomy;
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
            {roomy && (
            <button
              type="button"
              data-panel-toggle=""
              aria-pressed={panelOpen}
              onClick={() => props.lanes.setPanelOpen(!panelOpen)}
              className={`tm-board-toggle px-2 py-1 text-[12px] transition-colors ${panelOpen ? "bg-invert font-medium text-background" : "text-graph-muted hover:bg-hover hover:text-foreground"}`}
              title={panelOpen ? "hide off the board" : "show off the board"}
            >
              off the board
            </button>
            )}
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

        <div ref={setFrameEl} className="tm-board-frame">
          <div ref={rowRef} data-board-scroll="x" className="tm-board-row">
            {board.map((l) => (
              <MarkdownBoardLane
                key={l.id}
                lane={l}
                lanes={allLanes}
                notes={by[l.id] ?? []}
                singleShelf={Boolean(props.active)}
                pressedId={pressed}
                draggingId={drag?.note.id ?? null}
                landedId={landed}
                isDropOver={dropOver(l.id)}
                isRefused={refused(l.id)}
                handlers={handlers}
              />
            ))}
          </div>
          {panelOpen && (
            <OffBoardColumn
              lanes={allLanes}
              counts={by}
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
                transform: `translate3d(${dragPos.current.x + 14}px, ${dragPos.current.y + 10}px, 0)`,
                willChange: "transform",
              }}
            >
              <div className="tm-layer graph-frame max-w-[300px] px-[2ch] py-2">
                <div className="truncate font-semibold">{cleanText(drag.note.title) || "untitled"}</div>
                <div className="mt-1 text-[12px] text-graph-accent">
                  {textRefused(drag.over)
                    ? "text notes stay in to do"
                    : `${laneName(allLanes, drag.from).toLowerCase()} → ${
                        drag.shelf ? `shelf ${cleanText(drag.shelf)}` : drag.over ? laneName(allLanes, drag.over).toLowerCase() : "…"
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
  lane: Lane;
  /** Every lane, so a rename can be checked against the others' names. */
  lanes: readonly Lane[];
  notes: NoteItem[];
  singleShelf: boolean;
  pressedId: string | null;
  draggingId: string | null;
  landedId: string | null;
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

const MarkdownBoardLane = React.memo(function MarkdownBoardLane({
  lane,
  lanes,
  notes,
  singleShelf,
  pressedId,
  draggingId,
  landedId,
  isDropOver,
  isRefused,
  handlers,
}: MarkdownBoardLaneProps) {
  const [shown, setShown] = useState(SHELF_PAGE);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(lane.name);
  const page = useMemo(() => pageOf(notes, shown, landedId), [notes, shown, landedId]);
  const runs = useMemo(() => groupLaneByShelf(page), [page]);
  const hidden = notes.length - page.length;
  const label = lane.name.toLowerCase();
  const problem = renaming ? laneNameProblem(lanes, draft, lane.id) : null;

  const finishRename = (save: boolean) => {
    if (save && !problem && draft.trim() !== lane.name) handlers.onRenameLane(lane.id, draft);
    setRenaming(false);
  };

  const menuItems = (): MenuItem[] => {
    const settleable = settleableDoneNotes(notes);
    const items: MenuItem[] = [{ key: "new", glyph: "+", label: `note in ${label}`, run: () => handlers.onNewNote(lane.id) }];
    if (lane.id === "done") {
      items.push({ key: "settle", glyph: "✓", label: "settle all", disabled: settleable.length === 0, run: () => handlers.onSettleAll(settleable) });
    }
    if (!lane.preset) {
      items.push({
        key: "rename",
        glyph: "✎",
        label: "rename lane",
        run: () => {
          setDraft(lane.name);
          setRenaming(true);
        },
      });
    }
    if (lane.id !== "todo") items.push({ key: "hide", glyph: "⇥", label: "hide from board", run: () => handlers.onHideLane(lane.id) });
    if (!lane.preset) {
      items.push({ key: "delete", glyph: "⌫", label: "delete lane…", danger: true, section: " ", run: () => handlers.onDeleteLane(lane) });
    }
    return items;
  };

  return (
    <section
      data-lane={lane.id}
      data-drop-over={isDropOver || undefined}
      data-refused={isRefused || undefined}
      className="tm-board-lane"
    >
      <div className="flex items-center gap-[1ch] px-1 py-1 text-[13px]">
        <span className={lane.id === "doing" ? "text-graph-accent" : "text-graph-muted"} aria-hidden="true">
          {laneGlyph(lane.id)}
        </span>
        {renaming ? (
          <input
            autoFocus
            className="tm-board-rename"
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
          <h2 className="truncate font-semibold text-foreground">{label}</h2>
        )}
        <span className="tabular-nums text-graph-muted">{notes.length}</span>
        <span className="tm-rule" aria-hidden="true" />
        <button
          type="button"
          onClick={() => handlers.onNewNote(lane.id)}
          className="shrink-0 whitespace-nowrap text-[12px] text-graph-accent transition-colors hover:underline"
          aria-label={`New note in ${label}`}
        >
          + note
        </button>
        <button
          type="button"
          onClick={(e) => setMenu(e.currentTarget.getBoundingClientRect())}
          className="shrink-0 px-[0.5ch] text-[12px] text-graph-muted transition-colors hover:text-foreground"
          aria-label={`${label} options`}
          title={`${label} options`}
        >
          ···
        </button>
      </div>
      {menu && <Menu at={menu} items={menuItems()} onClose={() => setMenu(null)} />}

      <div data-board-scroll="y" className="tm-board-body">
        {notes.length === 0 ? (
          <button type="button" onClick={() => handlers.onNewNote(lane.id)} className="tm-board-empty">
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

interface OffBoardColumnProps {
  lanes: readonly Lane[];
  counts: Record<BoardLane, NoteItem[]>;
  dropOver: boolean;
  dropLane: BoardLane | null;
  onShow: (id: BoardLane) => void;
  onShowAll: () => void;
  onCreate: (name: string) => void;
}

/** The lanes kept off the Board, in text: click one to put it on the Board, drop a note to move it there. */
function OffBoardColumn({ lanes, counts, dropOver, dropLane, onShow, onShowAll, onCreate }: OffBoardColumnProps) {
  const off = lanes.filter((l) => !l.shown);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const problem = name.trim() ? laneNameProblem(lanes, name) : null;
  const finish = (save: boolean) => {
    if (save && name.trim() && !problem) onCreate(name);
    setNaming(false);
    setName("");
  };

  return (
    <aside data-off-board="" data-over={dropOver || undefined} className="tm-board-off" aria-label="Off the board">
      <div className="flex items-center gap-[1ch] px-1 py-1 text-[13px]">
        <h2 className="font-semibold text-foreground">off the board</h2>
        <span className="tm-rule" aria-hidden="true" />
        <button
          type="button"
          disabled={off.length === 0}
          onClick={onShowAll}
          className="shrink-0 whitespace-nowrap text-[12px] text-graph-muted transition-colors hover:text-graph-accent disabled:opacity-40"
        >
          show all
        </button>
      </div>
      <div className="mt-2 flex flex-col">
        {off.map((l) => (
          <button
            key={l.id}
            type="button"
            data-off-lane={l.id}
            data-over={dropLane === l.id || undefined}
            className="tm-board-off-row"
            title={`put ${l.name.toLowerCase()} on the board`}
            onClick={() => onShow(l.id)}
          >
            <span className="text-graph-muted" aria-hidden="true">
              {laneGlyph(l.id)}
            </span>
            <span className="min-w-0 flex-1 truncate text-left">{l.name.toLowerCase()}</span>
            <span className="tabular-nums text-graph-muted">{counts[l.id]?.length ?? 0}</span>
          </button>
        ))}
        {naming ? (
          <input
            autoFocus
            className="tm-board-rename mt-1"
            value={name}
            maxLength={40}
            placeholder="lane name"
            aria-label="New lane name"
            aria-invalid={Boolean(problem) || undefined}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") finish(true);
              if (e.key === "Escape") {
                e.stopPropagation();
                finish(false);
              }
            }}
            onBlur={() => finish(true)}
          />
        ) : (
          <button type="button" className="tm-board-off-row text-graph-accent" onClick={() => setNaming(true)}>
            <span aria-hidden="true">+</span>
            <span className="flex-1 text-left">new lane</span>
          </button>
        )}
        {naming && problem && <p className="mt-1 px-1 text-[11.5px] text-graph-accent">{problem.toLowerCase()}</p>}
      </div>
      <p className="mt-auto px-1 pb-3 text-[11.5px] leading-snug text-graph-muted">
        drop a note on a lane to move it there. click a lane to put it on the board.
      </p>
    </aside>
  );
}
