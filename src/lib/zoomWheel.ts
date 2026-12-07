import { isLinux } from "../platform";

type WheelHandler = (event: WheelEvent) => void;

/**
 * Listens for Ctrl+wheel (and Windows touchpad pinch) so a handler can cancel the browser's page zoom.
 *
 * Any passive or non-passive `wheel` listener attached unconditionally makes WebKitGTK take the
 * main-thread wheel-handling path instead of scrolling on the compositor thread. On Linux, native
 * GTK `GestureZoom` catches touchpad pinch before it reaches the webview, and Ctrl+wheel sends a
 * modifier keydown first — so we only attach the wheel listener while Ctrl or Meta is actually held.
 * Windows' WebView2 keeps it attached: its pinch arrives as Ctrl+wheel with no key held.
 */
export function listenZoomWheel(handler: WheelHandler): () => void {
  if (!isLinux) {
    window.addEventListener("wheel", handler, { passive: false });
    return () => window.removeEventListener("wheel", handler);
  }

  let attached = false;
  let keyHeld = false;
  let timer = 0;

  const attach = () => {
    if (attached) return;
    attached = true;
    window.addEventListener("wheel", handler, { passive: false, capture: true });
  };

  const detach = () => {
    window.clearTimeout(timer);
    if (!attached || keyHeld) return;
    attached = false;
    window.removeEventListener("wheel", handler, { capture: true });
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Control" && event.key !== "Meta") return;
    keyHeld = event.type === "keydown";
    if (keyHeld) attach();
    else timer = window.setTimeout(detach, 0);
  };

  const releaseAll = () => {
    keyHeld = false;
    detach();
  };

  const onVisibility = () => {
    if (document.hidden) releaseAll();
  };

  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKey, true);
  window.addEventListener("blur", releaseAll);
  document.addEventListener("visibilitychange", onVisibility);

  return () => {
    releaseAll();
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onKey, true);
    window.removeEventListener("blur", releaseAll);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
