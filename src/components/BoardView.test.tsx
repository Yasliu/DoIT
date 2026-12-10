// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { NoteItem } from "../api/tauriBridge";
import type { LaneActions } from "../hooks/useLanes";
import { resolveLanes } from "../lib/boardLanes";
import { BoardView, computeHorizontalThumb, computeLaneRevealScroll } from "./BoardView";

const note = (id: string, lane?: string): NoteItem => ({
  id,
  title: `Note ${id}`,
  content: [],
  category: "Work",
  last_edited: 1000,
  grid_coordinates: { x: 0, y: 0, w: 320, h: 220 },
  ...(lane ? { lane } : {}),
});

/** The default lanes: To do, Doing and Done on the Board, Later, Waiting and Reference off it. */
const lanes = (): LaneActions => {
  const noop = () => {};
  return {
    lanes: resolveLanes(null, []),
    panelOpen: true,
    setPanelOpen: noop,
    show: noop,
    hide: noop,
    showAll: noop,
    create: (name) => ({ id: name, name, shown: false, preset: false }),
    rename: noop,
    remove: () => null,
    restore: noop,
  };
};

const pointer = (type: string, x: number) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    clientX: x,
    clientY: 10,
  });

describe("the Board's drag", () => {
  const View = BoardView;
  // WebKitGTK restyles the whole page when a window pointer listener comes or goes, or when an
  // inherited style changes on <body>: a drop at 312 cards took 167 ms instead of 37 ms.
  it("moves the note to the lane it is dropped on, adding no window listener and no <body> cursor", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const noop = () => {};
    const onMoveLane = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    act(() =>
      root.render(
        <View
          notes={[note("a"), note("b", "doing")]}
          shelves={["Work"]}
          active={null}
          activeTag={null}
          loading={false}
          openId={null}
          onLayoutChange={noop}
          onSelectTag={noop}
          onOpen={noop}
          onToggleItem={noop}
          onContextMenu={noop}
          onToggleSettled={noop}
          onNewNote={noop}
          onSettleAll={noop}
          onMoveLane={onMoveLane}
          onKeyMoveLane={noop}
          onMoveShelf={noop}
          onRefuseText={noop}
          lanes={lanes()}
          onDeleteLane={noop}
        />,
      ),
    );
    const card = host.querySelector('[data-lane="todo"] [data-note-id="a"]')!;
    const doing = host.querySelector<HTMLElement>('[data-lane="doing"]')!;
    // happy-dom does no hit testing: the pointer is always over Doing.
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [doing] });
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    const pointerCalls = (spy: typeof added) => spy.mock.calls.filter(([type]) => type.startsWith("pointer"));

    act(() => void card.dispatchEvent(pointer("pointerdown", 10)));
    act(() => void window.dispatchEvent(pointer("pointermove", 40)));
    act(() => void window.dispatchEvent(pointer("pointermove", 60)));
    expect(doing.hasAttribute("data-drop-over")).toBe(true);
    expect(document.body.style.cursor).toBe("");
    expect(document.documentElement.style.cursor).toBe("");
    expect(document.querySelector("[data-drag-layer]")).not.toBeNull();
    act(() => void window.dispatchEvent(pointer("pointerup", 60)));

    expect(onMoveLane.mock.calls[0].slice(0, 2)).toEqual([expect.objectContaining({ id: "a" }), "doing"]);
    expect(pointerCalls(added)).toEqual([]);
    expect(pointerCalls(removed)).toEqual([]);
    // The cursor layer covers the window; left behind, it would swallow every click.
    expect(document.querySelector("[data-drag-layer]")).toBeNull();

    added.mockRestore();
    removed.mockRestore();
    delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
    act(() => root.unmount());
    host.remove();
  });

  it("moves a note dropped on a lane off the board into it, and announces the move", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const noop = () => {};
    const onMoveLane = vi.fn();
    // happy-dom lays nothing out: give the Board room for the panel beside its lanes.
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1440);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    act(() =>
      root.render(
        <View
          notes={[note("a")]}
          shelves={["Work"]}
          active={null}
          activeTag={null}
          loading={false}
          openId={null}
          onLayoutChange={noop}
          onSelectTag={noop}
          onOpen={noop}
          onToggleItem={noop}
          onContextMenu={noop}
          onToggleSettled={noop}
          onNewNote={noop}
          onSettleAll={noop}
          onMoveLane={onMoveLane}
          onKeyMoveLane={noop}
          onMoveShelf={noop}
          onRefuseText={noop}
          lanes={lanes()}
          onDeleteLane={noop}
        />,
      ),
    );
    const card = host.querySelector('[data-lane="todo"] [data-note-id="a"]')!;
    const waiting = host.querySelector<HTMLElement>('[data-off-lane="waiting"]')!;
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [waiting] });

    act(() => void card.dispatchEvent(pointer("pointerdown", 10)));
    act(() => void window.dispatchEvent(pointer("pointermove", 40)));
    act(() => void window.dispatchEvent(pointer("pointermove", 60)));
    expect(waiting.hasAttribute("data-over")).toBe(true);
    act(() => void window.dispatchEvent(pointer("pointerup", 60)));

    expect(onMoveLane).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), "waiting", true);
    width.mockRestore();
    delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
    act(() => root.unmount());
    host.remove();
  });
});

describe("a long lane", () => {
  it("still draws a note just moved into it by keys or a menu, so it can take focus", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const noop = () => {};
    const many = Array.from({ length: 40 }, (_, i) => note(`n${i}`));
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const render = (keepNoteId: string | null) =>
      act(() =>
        root.render(
          <BoardView
            notes={many}
            shelves={["Work"]}
            active={null}
            activeTag={null}
            loading={false}
            openId={null}
            onLayoutChange={noop}
            onSelectTag={noop}
            onOpen={noop}
            onToggleItem={noop}
            onContextMenu={noop}
            onToggleSettled={noop}
            onNewNote={noop}
            onSettleAll={noop}
            onMoveLane={noop}
            onKeyMoveLane={noop}
            onMoveShelf={noop}
            onRefuseText={noop}
            lanes={lanes()}
            onDeleteLane={noop}
            keepNoteId={keepNoteId}
          />,
        ),
      );
    render(null);
    const drawn = new Set([...host.querySelectorAll('[data-lane="todo"] [data-note-id]')].map((el) => el.getAttribute("data-note-id")));
    const pastFirstPage = many.find((n) => !drawn.has(n.id))!;
    expect(pastFirstPage).toBeDefined();

    render(pastFirstPage.id);
    expect(host.querySelector(`[data-lane="todo"] [data-note-id="${pastFirstPage.id}"]`)).not.toBeNull();
    act(() => root.unmount());
    host.remove();
  });
});

describe("board lane auto-scroll and horizontal scroller math", () => {
  it("reveals clipped lanes on open and pulls leftmost lanes back into view when space widens", () => {
    // Opening a note in Doing (320..640) while sidebar narrows viewport to 500px scrolls right to 140px.
    const scrolledRight = computeLaneRevealScroll({
      currentScrollLeft: 0,
      baseScrollLeft: 0,
      clientWidth: 500,
      laneLeft: 320,
      laneWidth: 320,
    });
    expect(scrolledRight).toBe(140);

    // Collapsing the sidebar widens viewport to 708px: Doing now fits from baseScrollLeft=0, so pull back to 0.
    const restoredAfterClose = computeLaneRevealScroll({
      currentScrollLeft: scrolledRight,
      baseScrollLeft: 0,
      clientWidth: 708,
      laneLeft: 320,
      laneWidth: 320,
    });
    expect(restoredAfterClose).toBe(0);

    // Partial widen for Done (640..960): first scrolls to 460 at 500px, then pulls back from 460 -> 252 at 708px.
    const doneAt500 = computeLaneRevealScroll({
      currentScrollLeft: 0,
      baseScrollLeft: 0,
      clientWidth: 500,
      laneLeft: 640,
      laneWidth: 320,
    });
    expect(doneAt500).toBe(460);

    const doneAt708 = computeLaneRevealScroll({
      currentScrollLeft: doneAt500,
      baseScrollLeft: 0,
      clientWidth: 708,
      laneLeft: 640,
      laneWidth: 320,
    });
    expect(doneAt708).toBe(252);
  });

  it("sizes and positions the custom horizontal scroller thumb proportionally with a minimum width", () => {
    expect(computeHorizontalThumb(0, 960, 960, 960)).toEqual({ visible: false, width: 0, offset: 0 });
    expect(computeHorizontalThumb(0, 1280, 1280, 1000)).toEqual({ visible: false, width: 0, offset: 0 });
    expect(computeHorizontalThumb(0, 1280, 640, 0)).toEqual({ visible: false, width: 0, offset: 0 });

    // Half visible -> thumb width is half of track (500px).
    expect(computeHorizontalThumb(0, 1280, 640, 1000)).toEqual({ visible: true, width: 500, offset: 0 });
    expect(computeHorizontalThumb(320, 1280, 640, 1000)).toEqual({ visible: true, width: 500, offset: 250 });
    expect(computeHorizontalThumb(640, 1280, 640, 1000)).toEqual({ visible: true, width: 500, offset: 500 });

    // Enforces 36px minimum thumb width on very wide boards & clamps offset.
    const narrowThumb = computeHorizontalThumb(99999, 10000, 100, 200);
    expect(narrowThumb.visible).toBe(true);
    expect(narrowThumb.width).toBe(36);
    expect(narrowThumb.offset).toBe(164);
  });
});
