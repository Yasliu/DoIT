import { useEffect } from "react";

/**
 * Hides an image inside `el` that fails to load (a note pointing at an attachment that was moved or
 * deleted), the way a card's gallery already does, instead of showing the browser's broken-image
 * icon. The preview's markup is set as HTML, so this listens in the capture phase: `error` on an
 * image doesn't bubble.
 */
export function useHideBrokenImages(el: HTMLElement | null): void {
  useEffect(() => {
    if (!el) return;
    const onError = (event: Event) => {
      if (event.target instanceof HTMLImageElement) event.target.style.display = "none";
    };
    el.addEventListener("error", onError, true);
    return () => el.removeEventListener("error", onError, true);
  }, [el]);
}
