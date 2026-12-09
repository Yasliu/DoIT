import { useLayoutEffect, useState } from "react";

/**
 * Whether `el` is at least `min` px wide, rechecked only when its size changes. Used instead of a CSS
 * container query, which WebKitGTK re-evaluates over the whole subtree after every layout (a Board
 * drop cost 5 ms more with one).
 */
export function useWidthAtLeast(el: HTMLElement | null, min: number): boolean {
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    if (!el) return;
    const check = () => setWide(el.clientWidth >= min);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, min]);
  return wide;
}
