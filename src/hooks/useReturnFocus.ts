import { useEffect, useState } from "react";

/**
 * For a menu or dialog: when it closes and takes the focused element with it, focus goes back to
 * whatever had it when it opened (usually the button that opened it), so Escape or a pick never
 * drops keyboard users on <body>. Focus that already moved somewhere else stays there.
 */
export function useReturnFocus(): void {
  // Read during render: an autoFocus inside would take focus before any effect could look.
  const [opener] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      const now = document.activeElement;
      if (now && now !== document.body) return;
      if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    },
    [opener],
  );
}
