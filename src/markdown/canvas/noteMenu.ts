import { adjacentLane, type BoardLane, type Lane } from "../../lib/boardLanes";
import type { MenuItem } from "../ui";

export interface NoteMenuActions {
  settled: boolean;
  onOpen: () => void;
  onOpenFull?: () => void;
  boardLane?: {
    current: BoardLane;
    isText: boolean;
    /** Every lane: those on the Board are listed first, then those off it. */
    lanes: readonly Lane[];
    onPick: (lane: BoardLane) => void;
  };
  onToggleSettled?: () => void;
  onMove: () => void;
  onCopy?: () => void;
  onCopyText?: () => void;
  onDelete: () => void;
}

const LANE_GLYPH: Record<string, string> = { todo: "◌", doing: "◐", done: "●", later: "◔", waiting: "◒", reference: "▤" };

/** A lane's one-character mark in this design; lanes the user made get a ring. */
export function laneGlyph(lane: BoardLane): string {
  return LANE_GLYPH[lane] ?? "○";
}

/** What a right-click on a note offers, on the canvas and in the dock. */
export function noteMenuItems(a: NoteMenuActions): MenuItem[] {
  const items: MenuItem[] = [{ key: "open", glyph: "→", label: "open", hint: "⏎", run: a.onOpen }];
  if (a.onOpenFull) items.push({ key: "full", glyph: "⤢", label: "open full size", run: a.onOpenFull });

  let afterLaneSection: string | undefined;
  if (a.boardLane) {
    const { current, isText, lanes, onPick } = a.boardLane;
    const prev = adjacentLane(lanes, current, -1);
    const next = adjacentLane(lanes, current, 1);
    const ordered = [...lanes.filter((l) => l.shown), ...lanes.filter((l) => !l.shown)];
    ordered.forEach((l, i) => {
      const isCurrent = l.id === current;
      const hint = isCurrent
        ? "•"
        : !isText && l.id === prev
          ? "Alt ←"
          : !isText && l.id === next
            ? "Alt →"
            : undefined;
      items.push({
        key: `lane:${l.id}`,
        glyph: laneGlyph(l.id),
        label: l.name.toLowerCase(),
        hint,
        disabled: isText && l.id !== "todo",
        section: i === 0 ? "lane" : !l.shown && ordered[i - 1]?.shown ? "off the board" : undefined,
        run: () => onPick(l.id),
      });
    });
    afterLaneSection = " ";
  }

  if (a.onToggleSettled) {
    items.push({
      key: "settle",
      glyph: a.settled ? "↺" : "✓",
      label: a.settled ? "bring back" : "settle",
      section: afterLaneSection,
      run: a.onToggleSettled,
    });
    afterLaneSection = undefined;
  }
  items.push({ key: "move", glyph: "»", label: "move to…", section: afterLaneSection, run: a.onMove });
  if (a.onCopy) items.push({ key: "copy", glyph: "+", label: "copy to…", run: a.onCopy });
  if (a.onCopyText) items.push({ key: "text", glyph: "⧉", label: "copy text", run: a.onCopyText });
  items.push({ key: "delete", glyph: "⌫", label: "delete", danger: true, section: " ", run: a.onDelete });
  return items;
}
