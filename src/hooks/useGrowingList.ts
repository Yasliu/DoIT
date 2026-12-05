import { useEffect, useState } from "react";

/**
 * How many of `total` items a long scrolling list should render: `step` at first, then `step` more
 * each time `sentinel` (an element placed after the rendered items) comes within `margin` of the
 * view. Opening the dock on a big workspace built every row at once and stalled its animation;
 * rows only ever join below what is on screen, so nothing in view moves.
 */
export function useGrowingList(total: number, sentinel: HTMLElement | null, step = 40, margin = "400px"): number {
  const [count, setCount] = useState(step);
  useEffect(() => {
    if (!sentinel || count >= total) return;
    let root = sentinel.parentElement;
    while (root && !/(auto|scroll)/.test(getComputedStyle(root).overflowY)) root = root.parentElement;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setCount((shown) => Math.min(total, shown + step));
      },
      { root, rootMargin: `0px 0px ${margin} 0px` },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [sentinel, count, total, step, margin]);
  return Math.min(count, total);
}
