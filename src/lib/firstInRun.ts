type RunStorage = Pick<Storage, "getItem" | "setItem">;

/**
 * Whether this is the first time `key` is asked for in run `run` of DoIT. It survives the page:
 * the canvas is destroyed behind the dock and rebuilt on the way back, which a flag in memory would
 * not. Without working storage the answer is false, so whatever it guards stays out.
 */
export function firstInRun(key: string, run: string, storage: RunStorage): boolean {
  try {
    if (storage.getItem(key) === run) return false;
    storage.setItem(key, run);
    return true;
  } catch {
    return false;
  }
}
