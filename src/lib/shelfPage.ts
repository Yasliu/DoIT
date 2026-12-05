/** How many cards a shelf on the canvas shows before "Show more": a page, not the whole shelf. */
export const SHELF_PAGE = 24;

/** Shelves the canvas renders at once; the ones after them wait until the user scrolls near. */
export const EAGER_SHELVES = 3;

/** Room held for `count` cards not built yet: about three cards a row, each about a card tall. */
export function placeholderHeight(count: number): number {
  return Math.ceil(count / 3) * 230;
}

/**
 * The first `shown` items, plus `keep` (a note just dropped or created on this shelf) when it sits
 * past them, so a note never disappears behind "Show more" the moment it lands.
 */
export function pageOf<T extends { id: string }>(items: readonly T[], shown: number, keep?: string | null): T[] {
  const page = items.slice(0, shown);
  if (keep && !page.some((item) => item.id === keep)) {
    const kept = items.find((item) => item.id === keep);
    if (kept) page.push(kept);
  }
  return page;
}
