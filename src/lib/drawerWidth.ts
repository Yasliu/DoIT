/**
 * How wide the note sheet opens beside the canvas. Each layout keeps the width the user last
 * dragged it to; until then the Board opens it wider than By shelf does, since a Board note
 * carries its lane and task controls and the lanes behind it scroll sideways anyway.
 */

export type DrawerLayout = "shelf" | "board";

/** By shelf keeps the key it always had, so a width chosen before the Board existed still holds. */
const KEYS: Record<DrawerLayout, string> = { shelf: "doit.drawer_width", board: "doit.drawer_width.board" };

type Store = Pick<Storage, "getItem" | "setItem">;

/** 360 px on compact screens, 420 px on larger ones. */
export function minDrawerWidth(windowWidth: number): number {
  return windowWidth <= 1280 ? 360 : 420;
}

/** The widest the sheet may be and still leave the canvas room beside it. */
function maxDrawerWidth(windowWidth: number): number {
  return Math.max(minDrawerWidth(windowWidth), windowWidth - 64 - 480);
}

function defaultWidth(layout: DrawerLayout, windowWidth: number): number {
  const [share, cap] = layout === "board" ? [0.48, 760] : [0.42, 640];
  return Math.round(Math.min(cap, windowWidth * share));
}

/** The width `layout` opens the sheet at in a window `windowWidth` wide. */
export function readDrawerWidth(layout: DrawerLayout, windowWidth: number, store: Store = localStorage): number {
  let saved = NaN;
  try {
    saved = parseInt(store.getItem(KEYS[layout]) ?? "", 10);
  } catch {
    /* storage blocked: the default stands */
  }
  const wanted = Number.isFinite(saved) && saved >= 300 ? saved : defaultWidth(layout, windowWidth);
  return Math.max(minDrawerWidth(windowWidth), Math.min(maxDrawerWidth(windowWidth), wanted));
}

/** Remembers a width the user dragged the sheet to, for `layout` only. */
export function saveDrawerWidth(layout: DrawerLayout, width: number, store: Store = localStorage): void {
  try {
    store.setItem(KEYS[layout], String(Math.round(width)));
  } catch {
    /* storage full or blocked */
  }
}
