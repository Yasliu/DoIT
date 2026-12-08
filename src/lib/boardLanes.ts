import type { NoteItem } from "../api/tauriBridge";
import { noteHasTag } from "./tags";

export type BoardLane = "todo" | "doing" | "done";

export const BOARD_LANES: readonly { id: BoardLane; name: string }[] = [
  { id: "todo", name: "To do" },
  { id: "doing", name: "Doing" },
  { id: "done", name: "Done" },
];

export function laneName(lane: BoardLane): string {
  return BOARD_LANES.find((l) => l.id === lane)!.name;
}

/** Normalized Board lane for display: text notes and unknown/missing values map to `todo`. */
export function laneOf(note: Pick<NoteItem, "format" | "lane">): BoardLane {
  if (note.format === "txt") return "todo";
  const raw = note.lane?.trim().toLowerCase();
  return raw === "doing" || raw === "done" ? raw : "todo";
}

/** Returns an unrecognized written `lane:` value (e.g. `"blocked"`) if present on a Markdown note. */
export function unknownWrittenLane(note: Pick<NoteItem, "format" | "lane">): string | null {
  if (note.format === "txt") return null;
  const raw = note.lane?.trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  return lower === "todo" || lower === "doing" || lower === "done" ? null : raw;
}

/** Whether `note` is permitted to move into `target` on the Board. */
export function canMoveToLane(note: Pick<NoteItem, "format" | "is_settled" | "source_path">, target: BoardLane): boolean {
  if (note.is_settled || note.source_path) return false;
  if (note.format === "txt" && target !== "todo") return false;
  return true;
}

/** Neighboring lane for `Alt+ArrowLeft` (`-1`) or `Alt+ArrowRight` (`+1`), or `null` at the ends. */
export function adjacentLane(current: BoardLane, delta: -1 | 1): BoardLane | null {
  const idx = BOARD_LANES.findIndex((l) => l.id === current);
  const next = BOARD_LANES[idx + delta];
  return next ? next.id : null;
}

function byOrder(a: NoteItem, b: NoteItem): number {
  const ax = a.grid_coordinates?.x;
  const bx = b.grid_coordinates?.x;
  if (typeof ax === "number" && typeof bx === "number") {
    if (ax !== bx) return ax - bx;
  } else if (typeof ax === "number") {
    return -1;
  } else if (typeof bx === "number") {
    return 1;
  }
  return b.last_edited - a.last_edited;
}

/** Sorts notes by sidebar shelf order, then by their order within that shelf. */
export function sortNotesByShelfAndOrder(notes: readonly NoteItem[], shelves: readonly string[]): NoteItem[] {
  const shelfIndex = new Map<string, number>();
  shelves.forEach((s, i) => shelfIndex.set(s.toLowerCase(), i));
  const shelfAt = (n: NoteItem) => shelfIndex.get((n.category || "Uncategorized").toLowerCase()) ?? shelves.length;
  return [...notes].sort((a, b) => shelfAt(a) - shelfAt(b) || byOrder(a, b));
}

export interface BoardGrouping {
  visible: NoteItem[];
  by: Record<BoardLane, NoteItem[]>;
}

/** Filters visible canvas notes by shelf/tag and partitions them into To do / Doing / Done. */
export function groupBoardNotes(
  notes: readonly NoteItem[],
  shelves: readonly string[],
  activeShelf: string | null,
  activeTag: string | null,
): BoardGrouping {
  const visible = notes.filter(
    (n) =>
      !n.is_settled &&
      !n.source_path &&
      (activeShelf ? (n.category || "Uncategorized").toLowerCase() === activeShelf.toLowerCase() : true) &&
      (!activeTag || noteHasTag(n, activeTag)),
  );
  const sorted = sortNotesByShelfAndOrder(visible, shelves);
  const by: Record<BoardLane, NoteItem[]> = { todo: [], doing: [], done: [] };
  for (const note of sorted) {
    by[laneOf(note)].push(note);
  }
  return { visible, by };
}

/** Splits an ordered lane slice into consecutive per-shelf runs for shelf sub-headers. */
export function groupLaneByShelf(notes: readonly NoteItem[]): Array<{ shelf: string; notes: NoteItem[] }> {
  const runs: Array<{ shelf: string; notes: NoteItem[] }> = [];
  for (const n of notes) {
    const shelf = n.category || "Uncategorized";
    const last = runs[runs.length - 1];
    if (last && last.shelf.toLowerCase() === shelf.toLowerCase()) {
      last.notes.push(n);
    } else {
      runs.push({ shelf, notes: [n] });
    }
  }
  return runs;
}

/** Returns only notes currently visible in `done` that can be settled by "Settle all". */
export function settleableDoneNotes(doneNotes: readonly NoteItem[]): NoteItem[] {
  return doneNotes.filter((n) => !n.is_settled && !n.source_path);
}
