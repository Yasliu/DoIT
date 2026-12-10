import { describe, expect, it } from "vitest";
import type { NoteItem } from "../api/tauriBridge";
import {
  adjacentLane,
  canMoveToLane,
  groupBoardNotes,
  groupLaneByShelf,
  laneIdForName,
  laneNameProblem,
  laneOf,
  resolveLanes,
  settleableDoneNotes,
  toSavedLanes,
} from "./boardLanes";

function makeNote(partial: Partial<NoteItem> & { id: string }): NoteItem {
  return {
    title: "Note",
    content: [],
    category: "Work",
    last_edited: 1000,
    grid_coordinates: { x: 0, y: 0, w: 320, h: 220 },
    ...partial,
  };
}

describe("boardLanes", () => {
  it("places a note by its lane id, ignoring case, and keeps text notes in To do", () => {
    expect(laneOf(makeNote({ id: "1" }))).toBe("todo");
    expect(laneOf(makeNote({ id: "2", lane: "Doing" }))).toBe("doing");
    expect(laneOf(makeNote({ id: "3", lane: " blocked " }))).toBe("blocked");
    expect(laneOf(makeNote({ id: "5", lane: "doing", format: "txt" }))).toBe("todo");
    expect(canMoveToLane(makeNote({ id: "5", format: "txt" }), "waiting")).toBe(false);
    expect(canMoveToLane(makeNote({ id: "5", format: "txt" }), "todo")).toBe(true);
  });

  it("lists the presets, then saved lanes, then lanes only notes name, off the board", () => {
    const lanes = resolveLanes(
      [
        { id: "todo", shown: false },
        { id: "waiting", shown: true },
        { id: "needs-review", name: "Needs review", shown: false },
      ],
      [makeNote({ id: "a", lane: "on-hold" }), makeNote({ id: "b", lane: "Needs-Review" })],
    );
    expect(lanes.map((l) => [l.id, l.name, l.shown])).toEqual([
      ["todo", "To do", true],
      ["doing", "Doing", true],
      ["done", "Done", true],
      ["later", "Later", false],
      ["waiting", "Waiting", true],
      ["reference", "Reference", false],
      ["needs-review", "Needs review", false],
      ["on-hold", "On hold", false],
    ]);
    // Saving keeps a found lane, so it's remembered once the user changes any lane.
    expect(toSavedLanes(lanes).at(-1)).toEqual({ id: "on-hold", name: "On hold", shown: false });
  });

  it("makes a new lane's id from its name once, and refuses names already taken", () => {
    const lanes = resolveLanes([{ id: "needs-review", name: "Needs review" }], []);
    expect(laneIdForName(lanes, "Needs Review!")).toBe("needs-review-2");
    expect(laneIdForName(lanes, "  Ideas  ")).toBe("ideas");
    expect(laneNameProblem(lanes, "waiting")).toBe("There's already a lane with that name.");
    expect(laneNameProblem(lanes, "Needs review", "needs-review")).toBeNull();
  });

  it("steps through the lanes on the Board and groups every lane's notes", () => {
    const lanes = resolveLanes([{ id: "waiting", shown: true }], []);
    expect(adjacentLane(lanes, "todo", -1)).toBeNull();
    expect(adjacentLane(lanes, "done", 1)).toBe("waiting");
    expect(adjacentLane(lanes, "later", 1)).toBeNull();

    const shelves = ["Work", "Home"];
    const notes = [
      makeNote({ id: "h1", category: "Home", grid_coordinates: { x: 1, y: 0, w: 320, h: 220 }, lane: "doing" }),
      makeNote({ id: "w2", category: "Work", grid_coordinates: { x: 2, y: 0, w: 320, h: 220 }, lane: "doing" }),
      makeNote({ id: "w1", category: "Work", grid_coordinates: { x: 1, y: 0, w: 320, h: 220 }, lane: "doing" }),
      makeNote({ id: "s1", category: "Work", is_settled: true, lane: "done" }),
      makeNote({ id: "d1", category: "Work", lane: "done" }),
      makeNote({ id: "l1", category: "Work", lane: "later" }),
    ];

    const grouped = groupBoardNotes(notes, shelves, null, null, lanes);
    expect(grouped.by.doing.map((n) => n.id)).toEqual(["w1", "w2", "h1"]);
    expect(grouped.by.done.map((n) => n.id)).toEqual(["d1"]);
    expect(grouped.by.later.map((n) => n.id)).toEqual(["l1"]);
    expect(grouped.by.reference).toEqual([]);
    expect(settleableDoneNotes(grouped.by.done).map((n) => n.id)).toEqual(["d1"]);
    expect(groupLaneByShelf(grouped.by.doing).map((r) => [r.shelf, r.notes.length])).toEqual([
      ["Work", 2],
      ["Home", 1],
    ]);
  });
});
