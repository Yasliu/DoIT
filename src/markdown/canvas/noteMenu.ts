import { adjacentLane, BOARD_LANES, laneName, type BoardLane } from "../../lib/boardLanes";
import type { MenuItem } from "../ui";

export interface NoteMenuActions {
  settled: boolean;
  onOpen: () => void;
  onOpenFull?: () => void;
  boardLane?: {
    current: BoardLane;
    isText: boolean;
    unknown?: string | null;
    onPick: (lane: BoardLane) => void;
  };
  onToggleSettled?: () => void;
  onMove: () => void;
  onCopy?: () => void;
  onCopyText?: () => void;
  onDelete: () => void;
}

const LANE_GLYPH: Record<BoardLane, string> = { todo: "◌", doing: "◐", done: "●" };

/** What a right-click on a note offers, on the canvas and in the dock. */
export function noteMenuItems(a: NoteMenuActions): MenuItem[] {
  const items: MenuItem[] = [{ key: "open", glyph: "→", label: "open", hint: "⏎", run: a.onOpen }];
  if (a.onOpenFull) items.push({ key: "full", glyph: "⤢", label: "open full size", run: a.onOpenFull });

  let afterLaneSection: string | undefined;
  if (a.boardLane) {
    const { current, isText, onPick } = a.boardLane;
    const prev = adjacentLane(current, -1);
    const next = adjacentLane(current, 1);
    for (const { id } of BOARD_LANES) {
      const isCurrent = id === current;
      const hint = isCurrent
        ? "•"
        : !isText && id === prev
          ? "Alt ←"
          : !isText && id === next
            ? "Alt →"
            : undefined;
      items.push({
        key: `lane:${id}`,
        glyph: LANE_GLYPH[id],
        label: laneName(id).toLowerCase(),
        hint,
        disabled: isText,
        section: id === "todo" ? "lane" : undefined,
        run: () => onPick(id),
      });
    }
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
