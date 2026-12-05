import { useEffect, useState } from "react";

/**
 * Whether `el` scrolls and has content below what it shows. A list cut at a row boundary looks
 * finished; the caller fades its bottom edge while this is true so the cut reads as "more".
 */
export function useMoreBelow(el: HTMLElement | null): boolean {
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (!el) return;
    const check = () => setMore(el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    check();
    const resized = new ResizeObserver(check);
    resized.observe(el);
    for (const child of el.children) resized.observe(child);
    el.addEventListener("scroll", check, { passive: true });
    return () => {
      resized.disconnect();
      el.removeEventListener("scroll", check);
    };
  }, [el]);
  return more;
}
