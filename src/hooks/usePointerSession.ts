import { useEffect, useMemo, useRef } from "react";

/** What a running press or drag does with the pointer's events. */
export interface PointerSession {
  move(event: PointerEvent): void;
  up(event: PointerEvent): void;
  cancel(): void;
}

/**
 * Window pointer listeners registered once, for as long as the component is mounted, that hand
 * each event to the session running. A drag must not add and remove listeners of its own:
 * WebKitGTK restyles the whole page whenever a window pointer listener comes or goes.
 */
export function usePointerSession() {
  const current = useRef<PointerSession | null>(null);

  useEffect(() => {
    const move = (event: PointerEvent) => current.current?.move(event);
    const up = (event: PointerEvent) => current.current?.up(event);
    const cancel = () => current.current?.cancel();
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    return () => {
      current.current?.cancel();
      current.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
  }, []);

  return useMemo(
    () => ({
      /** Starts a session, cancelling any still running (a second finger, say). */
      begin(session: PointerSession) {
        const previous = current.current;
        current.current = session;
        previous?.cancel();
      },
      end(session: PointerSession) {
        if (current.current === session) current.current = null;
      },
    }),
    [],
  );
}

/**
 * Marks the transparent layer a drag lays over the window to show the grabbing cursor. Both
 * WebKitGTK and Chromium pick the cursor by what is under the pointer, not by the element holding
 * pointer capture, and an inherited `cursor` on <body> would restyle the whole page.
 */
export const DRAG_LAYER = { "data-drag-layer": "" } as const;

/** The element under a point, looking beneath the drag's cursor layer. */
export function elementBeneathDragLayer(x: number, y: number): Element | null {
  return document.elementsFromPoint(x, y).find((element) => !element.hasAttribute("data-drag-layer")) ?? null;
}
