import { useEffect, useState } from "react";

/** The nearest ancestor that scrolls: the margin has to grow its box, since it clips everything below. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/**
 * True once `el` has come within `margin` of the scroll viewport, and from then on. A canvas of
 * many shelves renders the cards of the ones far below only when the user nears them; the margin
 * keeps that ahead of the scroll, so the swap from placeholder to cards happens off screen.
 */
export function useSeenOnce(el: HTMLElement | null, margin = "1200px 0px"): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!el || seen) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
      },
      { root: scrollParent(el), rootMargin: margin },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, margin, seen]);
  return seen;
}
