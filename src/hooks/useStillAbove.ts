import { useEffect } from "react";

/** Long enough for a shelf's collapse transition (460 ms) to finish after the click that started it. */
const INPUT_GRACE_MS = 1000;

/**
 * Keeps what's in view still when `el` changes height while its top sits above the view: a shelf
 * building its cards late, or one that `content-visibility: auto` lays out for the first time as the
 * user scrolls back up. Chromium (WebView2) anchors the scroll for that itself; WebKitGTK has no
 * scroll anchoring, so there the change goes into the scroll position before the frame is painted.
 * A change the user just caused inside `el` (Show more, collapse, a drop) is left alone.
 */
export function useStillAbove(el: HTMLElement | null): void {
  useEffect(() => {
    if (!el) return;
    let scroller = el.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    if (!scroller || getComputedStyle(scroller).overflowAnchor === "auto") return;
    const view = scroller;
    let height = el.getBoundingClientRect().height;
    let lastInput = -Infinity;
    const onInput = () => (lastInput = performance.now());
    el.addEventListener("pointerdown", onInput, true);
    el.addEventListener("keydown", onInput, true);
    const observer = new ResizeObserver(() => {
      const box = el.getBoundingClientRect();
      const grew = box.height - height;
      height = box.height;
      if (grew === 0 || performance.now() - lastInput < INPUT_GRACE_MS) return;
      if (box.top < view.getBoundingClientRect().top) view.scrollTop += grew;
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      el.removeEventListener("pointerdown", onInput, true);
      el.removeEventListener("keydown", onInput, true);
    };
  }, [el]);
}
