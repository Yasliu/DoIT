import { describe, expect, it } from "vitest";
import type { NoteItem } from "../api/tauriBridge";
import {
  adjacentLane,
  canMoveToLane,
  groupBoardNotes,
  groupLaneByShelf,
  laneOf,
  settleableDoneNotes,
  unknownWrittenLane,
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
  it("maps missing, .txt, and unknown lane values into To do while matching case-insensitively", () => {
    expect(laneOf(makeNote({ id: "1" }))).toBe("todo");
    expect(laneOf(makeNote({ id: "2", lane: "Doing" }))).toBe("doing");
    expect(laneOf(makeNote({ id: "3", lane: "DONE" }))).toBe("done");
    expect(laneOf(makeNote({ id: "4", lane: "blocked" }))).toBe("todo");
    expect(unknownWrittenLane(makeNote({ id: "4", lane: "blocked" }))).toBe("blocked");
    expect(laneOf(makeNote({ id: "5", lane: "doing", format: "txt" }))).toBe("todo");
    expect(canMoveToLane(makeNote({ id: "5", format: "txt" }), "doing")).toBe(false);
    expect(canMoveToLane(makeNote({ id: "5", format: "txt" }), "todo")).toBe(true);
  });

  it("navigates adjacent lanes cleanly and excludes settled notes from board grouping", () => {
    expect(adjacentLane("todo", -1)).toBeNull();
    expect(adjacentLane("todo", 1)).toBe("doing");
    expect(adjacentLane("doing", 1)).toBe("done");
    expect(adjacentLane("done", 1)).toBeNull();

    const shelves = ["Work", "Home"];
    const notes = [
      makeNote({ id: "h1", category: "Home", grid_coordinates: { x: 1, y: 0, w: 320, h: 220 }, lane: "doing" }),
      makeNote({ id: "w2", category: "Work", grid_coordinates: { x: 2, y: 0, w: 320, h: 220 }, lane: "doing" }),
      makeNote({ id: "w1", category: "Work", grid_coordinates: { x: 1, y: 0, w: 320, h: 220 }, lane: "doing" }),
      makeNote({ id: "s1", category: "Work", is_settled: true, lane: "done" }),
      makeNote({ id: "d1", category: "Work", lane: "done" }),
    ];

    const grouped = groupBoardNotes(notes, shelves, null, null);
    expect(grouped.by.doing.map((n) => n.id)).toEqual(["w1", "w2", "h1"]);
    expect(grouped.by.done.map((n) => n.id)).toEqual(["d1"]);
    expect(settleableDoneNotes(grouped.by.done).map((n) => n.id)).toEqual(["d1"]);
    expect(groupLaneByShelf(grouped.by.doing).map((r) => [r.shelf, r.notes.length])).toEqual([
      ["Work", 2],
      ["Home", 1],
    ]);
  });
});
