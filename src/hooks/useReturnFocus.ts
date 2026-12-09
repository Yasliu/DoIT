import { useEffect, useState } from "react";

/**
 * For a menu or dialog: when it closes and takes the focused element with it, focus goes back to
 * whatever had it when it opened (usually the button that opened it), so Escape or a pick never
 * drops keyboard users on <body>. Focus that already moved somewhere else stays there.
 *
 * Returns `refocus`, for a menu to call before running a pick that opens a dialog: the dialog then
 * takes the menu's button as its opener, not a menu item that is about to disappear.
 */
export function useReturnFocus(): () => void {
  // Read during render: an autoFocus inside would take focus before any effect could look.
  const [opener] = useState(() => document.activeElement);
  const refocus = () => {
    if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) {
      opener.focus({ preventScroll: true });
    }
  };
  useEffect(
    () => () => {
      const now = document.activeElement;
      if (now && now !== document.body) return;
      refocus();
    },
    [opener],
  );
  return refocus;
}
