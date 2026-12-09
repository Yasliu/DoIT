import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NoteItem, SavedLane } from "../api/tauriBridge";
import { tauriApi } from "../api/tauriBridge";
import {
  laneIdForName,
  resolveLanes,
  toSavedLanes,
  type BoardLane,
  type Lane,
} from "../lib/boardLanes";

export interface LaneActions {
  /** Every lane in Board order, on the Board or off it. */
  lanes: Lane[];
  /** The Off the board panel is wanted (it still hides itself when the window is narrow). */
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  show: (id: BoardLane) => void;
  /** Takes a lane off the Board. To do always stays. */
  hide: (id: BoardLane) => void;
  showAll: () => void;
  /** Makes a lane, off the Board, and returns it. The caller checks the name first. */
  create: (name: string) => Lane;
  rename: (id: BoardLane, name: string) => void;
  /** Forgets a custom lane; returns what `restore` needs to put it back. */
  remove: (id: BoardLane) => { lane: Lane; index: number } | null;
  restore: (removed: { lane: Lane; index: number }) => void;
}

/**
 * The Board's lanes, shared by both designs: the list kept in settings, plus any lane a note names
 * that the list doesn't know yet. A change saves the whole list, lanes found on notes included.
 */
export function useLanes(notes: readonly NoteItem[]): LaneActions {
  const [saved, setSaved] = useState<SavedLane[] | null>(null);
  const [panelOpen, setPanelState] = useState(true);

  useEffect(() => {
    void tauriApi.getSettings().then((s) => {
      setSaved(s.lanes ?? null);
      setPanelState(s.lanes_panel !== false);
    });
  }, []);

  // Notes change on every keystroke; the lanes only when a note names a lane nobody knew.
  const foundKey = useMemo(() => {
    const ids = new Set<string>();
    for (const n of notes) if (n.lane && n.format !== "txt" && !n.source_path) ids.add(n.lane.trim().toLowerCase());
    return [...ids].sort().join("\u0000");
  }, [notes]);
  const lanes = useMemo(
    () => resolveLanes(saved, foundKey ? foundKey.split("\u0000").map((lane) => ({ lane, format: "md" })) : []),
    [saved, foundKey],
  );
  const latest = useRef(lanes);
  latest.current = lanes;

  const commit = useCallback((next: Lane[]) => {
    const list = toSavedLanes(next);
    latest.current = next;
    setSaved(list);
    void tauriApi.patchSettings({ lanes: list });
  }, []);

  const setShown = useCallback(
    (pick: (lane: Lane) => boolean, shown: boolean) =>
      commit(latest.current.map((l) => (pick(l) && (shown || l.id !== "todo") ? { ...l, shown } : l))),
    [commit],
  );

  const setPanelOpen = useCallback((open: boolean) => {
    setPanelState(open);
    // Shown is the default, stored as no key.
    void tauriApi.patchSettings({ lanes_panel: open ? null : false });
  }, []);

  const actions = {
    show: useCallback((id: BoardLane) => setShown((l) => l.id === id, true), [setShown]),
    hide: useCallback((id: BoardLane) => setShown((l) => l.id === id, false), [setShown]),
    showAll: useCallback(() => setShown(() => true, true), [setShown]),
    create: useCallback(
      (name: string) => {
        const lane: Lane = { id: laneIdForName(latest.current, name), name: name.trim(), shown: false, preset: false };
        commit([...latest.current, lane]);
        return lane;
      },
      [commit],
    ),
    rename: useCallback(
      (id: BoardLane, name: string) =>
        commit(latest.current.map((l) => (l.id === id && !l.preset ? { ...l, name: name.trim() } : l))),
      [commit],
    ),
    remove: useCallback(
      (id: BoardLane) => {
        const index = latest.current.findIndex((l) => l.id === id && !l.preset);
        if (index < 0) return null;
        const lane = latest.current[index];
        commit(latest.current.filter((_, i) => i !== index));
        return { lane, index };
      },
      [commit],
    ),
    restore: useCallback(
      ({ lane, index }: { lane: Lane; index: number }) => {
        const next = latest.current.filter((l) => l.id !== lane.id);
        next.splice(Math.min(index, next.length), 0, lane);
        commit(next);
      },
      [commit],
    ),
  };
  const { show, hide, showAll, create, rename, remove, restore } = actions;
  return useMemo(
    () => ({ lanes, panelOpen, setPanelOpen, show, hide, showAll, create, rename, remove, restore }),
    [lanes, panelOpen, setPanelOpen, show, hide, showAll, create, rename, remove, restore],
  );
}
