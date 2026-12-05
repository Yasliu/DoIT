import { useState } from "react";

/**
 * The ids in `visible` plus every id that was visible earlier while the component stayed mounted.
 * A row of tabs filtered through it can gain a tab but never loses one, so finishing the last
 * overdue task doesn't reflow the row and pull the list under the pointer.
 */
export function useKeptIds<T extends string>(visible: readonly T[]): ReadonlySet<T> {
  const [kept, setKept] = useState<ReadonlySet<T>>(() => new Set(visible));
  if (visible.every((id) => kept.has(id))) return kept;
  // Updated during render, not in an effect, so the new tab is there in the same frame.
  const next = new Set([...kept, ...visible]);
  setKept(next);
  return next;
}
