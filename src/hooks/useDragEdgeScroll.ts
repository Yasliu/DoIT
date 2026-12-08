import { useCallback, useEffect, useRef } from "react";

const EDGE_PX = 64;

/**
 * Design-neutral drag edge-scroller: nudges any `[data-board-scroll="x" | "y"]` container whose
 * edge the pointer hovers near during a drag, and scrolls the one under a wheel. Does zero work
 * while idle.
 */
export function useDragEdgeScroll() {
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const raf = useRef(0);

  const tick = useCallback(() => {
    const p = pointer.current;
    if (!p) {
      raf.current = 0;
      return;
    }
    const speed = (depth: number) => Math.min(18, Math.ceil(depth / 3));
    for (const el of document.querySelectorAll<HTMLElement>("[data-board-scroll]")) {
      const r = el.getBoundingClientRect();
      if (p.x < r.left || p.x > r.right || p.y < r.top || p.y > r.bottom) continue;
      if (el.dataset.boardScroll === "x") {
        if (p.x < r.left + EDGE_PX) el.scrollLeft -= speed(r.left + EDGE_PX - p.x);
        else if (p.x > r.right - EDGE_PX) el.scrollLeft += speed(p.x - (r.right - EDGE_PX));
      } else {
        if (p.y < r.top + EDGE_PX) el.scrollTop -= speed(r.top + EDGE_PX - p.y);
        else if (p.y > r.bottom - EDGE_PX) el.scrollTop += speed(p.y - (r.bottom - EDGE_PX));
      }
    }
    raf.current = window.requestAnimationFrame(tick);
  }, []);

  const updatePointer = useCallback(
    (x: number, y: number) => {
      pointer.current = { x, y };
      if (!raf.current) raf.current = window.requestAnimationFrame(tick);
    },
    [tick],
  );

  const stop = useCallback(() => {
    pointer.current = null;
    if (raf.current) {
      window.cancelAnimationFrame(raf.current);
      raf.current = 0;
    }
  }, []);

  /** A wheel turned during a drag lands on the drag's cursor layer: scroll what is under it. */
  const wheel = useCallback((event: { clientX: number; clientY: number; deltaX: number; deltaY: number; shiftKey: boolean }) => {
    const sideways = event.deltaX || (event.shiftKey ? event.deltaY : 0);
    for (const el of document.querySelectorAll<HTMLElement>("[data-board-scroll]")) {
      const r = el.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) continue;
      if (el.dataset.boardScroll === "x") el.scrollLeft += sideways;
      else if (!event.shiftKey) el.scrollTop += event.deltaY;
    }
  }, []);

  useEffect(() => stop, [stop]);

  return { updatePointer, stop, wheel };
}
