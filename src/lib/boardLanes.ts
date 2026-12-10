import type { NoteItem, SavedLane } from "../api/tauriBridge";
import { noteHasTag } from "./tags";

/** A lane's stable id, as a note's `lane:` holds it ("todo" is never written). */
export type BoardLane = string;

/** A lane as the app shows it: the presets, the lanes the user made, and lanes found on notes. */
export interface Lane {
  id: BoardLane;
  name: string;
  /** On the Board as a column; otherwise in the Off the board panel. */
  shown: boolean;
  /** One of the six the app brings: never renamed or deleted. */
  preset: boolean;
}

/** The lanes every workspace has, in Board order. To do, Doing and Done start on the Board. */
export const PRESET_LANES: readonly { id: BoardLane; name: string; shown: boolean }[] = [
  { id: "todo", name: "To do", shown: true },
  { id: "doing", name: "Doing", shown: true },
  { id: "done", name: "Done", shown: true },
  { id: "later", name: "Later", shown: false },
  { id: "waiting", name: "Waiting", shown: false },
  { id: "reference", name: "Reference", shown: false },
];

/** The longest lane name, in characters, like a shelf's. */
export const LANE_NAME_MAX = 28;

const PRESET_IDS = new Set(PRESET_LANES.map((l) => l.id));

/** A written `lane:` value as an id: trimmed and lower case; empty means To do. */
export function laneIdOf(raw: string | null | undefined): BoardLane {
  const id = raw?.trim().toLowerCase();
  return id ? id : "todo";
}

/** The lane a note sits in. Text notes and notes never given a lane are in To do. */
export function laneOf(note: Pick<NoteItem, "format" | "lane">): BoardLane {
  if (note.format === "txt") return "todo";
  return laneIdOf(note.lane);
}

/** A name for a lane known only by its id: `on-hold` → "On hold". */
export function nameFromId(id: BoardLane): string {
  const words = id.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : id;
}

/**
 * Every lane, in Board order: the presets, then the saved custom lanes in the order they were made,
 * then any lane a note names that the list doesn't know yet (off the board, named from its id), so
 * a note synced from another machine keeps its lane. To do is always on the Board.
 */
export function resolveLanes(
  saved: readonly SavedLane[] | null | undefined,
  notes: readonly Pick<NoteItem, "format" | "lane" | "source_path">[],
): Lane[] {
  const savedById = new Map((saved ?? []).map((l) => [laneIdOf(l.id), l]));
  const lanes: Lane[] = PRESET_LANES.map((p) => ({
    id: p.id,
    name: p.name,
    shown: p.id === "todo" ? true : (savedById.get(p.id)?.shown ?? p.shown),
    preset: true,
  }));
  const known = new Set<BoardLane>(PRESET_IDS);
  for (const l of saved ?? []) {
    const id = laneIdOf(l.id);
    if (known.has(id)) continue;
    known.add(id);
    lanes.push({ id, name: l.name?.trim() || nameFromId(id), shown: Boolean(l.shown), preset: false });
  }
  const found = new Set<BoardLane>();
  for (const n of notes) {
    if (n.source_path) continue;
    const id = laneOf(n);
    if (!known.has(id)) found.add(id);
  }
  for (const id of [...found].sort()) {
    lanes.push({ id, name: nameFromId(id), shown: false, preset: false });
  }
  return lanes;
}

/** The list as settings keep it: presets by id and place, custom lanes with their names. */
export function toSavedLanes(lanes: readonly Lane[]): SavedLane[] {
  return lanes.map((l) => (l.preset ? { id: l.id, shown: l.shown } : { id: l.id, name: l.name, shown: l.shown }));
}

export function laneName(lanes: readonly Lane[], id: BoardLane): string {
  return lanes.find((l) => l.id === id)?.name ?? nameFromId(id);
}

/** The lanes on the Board, in order. */
export function shownLanes(lanes: readonly Lane[]): Lane[] {
  return lanes.filter((l) => l.shown);
}

/** Why a new or renamed lane's name can't be used, or null when it can. */
export function laneNameProblem(lanes: readonly Lane[], name: string, except?: BoardLane): string | null {
  const clean = name.trim();
  if (!clean) return "Give the lane a name.";
  if (clean.length > LANE_NAME_MAX) return `Lane names can be at most ${LANE_NAME_MAX} characters.`;
  if (lanes.some((l) => l.id !== except && l.name.toLowerCase() === clean.toLowerCase())) {
    return "There's already a lane with that name.";
  }
  return null;
}

/** A new lane's id, made once from its name and never changed by a rename: `Needs review` → `needs-review`. */
export function laneIdForName(lanes: readonly Lane[], name: string): BoardLane {
  const base =
    name
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "") || "lane";
  const taken = new Set(lanes.map((l) => l.id));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/** Whether `note` is permitted to move into `target`: text notes stay in To do. */
export function canMoveToLane(note: Pick<NoteItem, "format" | "is_settled" | "source_path">, target: BoardLane): boolean {
  if (note.is_settled || note.source_path) return false;
  if (note.format === "txt" && target !== "todo") return false;
  return true;
}

/**
 * The lane on the Board beside `current` for `Alt+ArrowLeft` (`-1`) or `Alt+ArrowRight` (`+1`), or
 * `null` at the ends or when `current` isn't on the Board.
 */
export function adjacentLane(lanes: readonly Lane[], current: BoardLane, delta: -1 | 1): BoardLane | null {
  const board = shownLanes(lanes);
  const idx = board.findIndex((l) => l.id === current);
  if (idx < 0) return null;
  return board[idx + delta]?.id ?? null;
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
  /** Every lane's notes, on the Board or off it; a lane with none has an empty list. */
  by: Record<BoardLane, NoteItem[]>;
}

/** Filters visible canvas notes by shelf/tag and partitions them into `lanes`. */
export function groupBoardNotes(
  notes: readonly NoteItem[],
  shelves: readonly string[],
  activeShelf: string | null,
  activeTag: string | null,
  lanes: readonly Lane[],
): BoardGrouping {
  const visible = notes.filter(
    (n) =>
      !n.is_settled &&
      !n.source_path &&
      (activeShelf ? (n.category || "Uncategorized").toLowerCase() === activeShelf.toLowerCase() : true) &&
      (!activeTag || noteHasTag(n, activeTag)),
  );
  const sorted = sortNotesByShelfAndOrder(visible, shelves);
  const by: Record<BoardLane, NoteItem[]> = {};
  for (const l of lanes) by[l.id] = [];
  for (const note of sorted) {
    (by[laneOf(note)] ??= []).push(note);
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
