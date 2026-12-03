import { describe, expect, it } from "vitest";
import type { NoteItem } from "../api/tauriBridge";
import { computeWorkspaceTags, extractNoteTags, extractTagsFromText, noteHasTag } from "./tags";

function makeNote(partial: Partial<NoteItem> & { id: string }): NoteItem {
  return {
    title: "Note",
    content: [],
    category: "General",
    last_edited: 1_796_290_000_000,
    grid_coordinates: { x: 0, y: 0, w: 1, h: 1 },
    ...partial,
  };
}

describe("tags", () => {
  it("extracts #tags and ignores headings, hex colors, URLs, inline code, and mid-word #", () => {
    expect(extractTagsFromText("# Main Heading")).toEqual([]);
    expect(extractTagsFromText("## Subheading #Work #v2-beta")).toEqual(["work", "v2-beta"]);
    expect(extractTagsFromText("Colors #fff #1b4ed8 #a1b2c3ff vs #cafe #dad")).toEqual(["cafe", "dad"]);
    expect(extractTagsFromText("See https://example.com/docs#section and [ref](https://a.b/#frag)")).toEqual([]);
    expect(extractTagsFromText("Ignore `#inside-code` and foo#bar and #123")).toEqual([]);
    expect(extractTagsFromText("Ship (#urgent), #frontend; #Release!")).toEqual([
      "urgent",
      "frontend",
      "release",
    ]);
  });

  it("skips fenced code blocks when extracting note tags and computes workspace summaries", () => {
    const notes: NoteItem[] = [
      makeNote({
        id: "n1",
        title: "Roadmap #q4",
        content: [
          { id: "1", text: "- [ ] Launch #work #urgent", is_todo: true, completed: false },
          { id: "2", text: "```css", is_todo: false, completed: false },
          { id: "3", text: "color: #abc123; /* #fake-tag */", is_todo: false, completed: false },
          { id: "4", text: "```", is_todo: false, completed: false },
          { id: "5", text: "Notes for #work", is_todo: false, completed: false },
        ],
      }),
      makeNote({
        id: "n2",
        title: "Errands",
        content: [{ id: "6", text: "- [x] Done #work", is_todo: true, completed: true }],
      }),
      makeNote({
        id: "n3",
        title: "Settled #secret",
        is_settled: true,
        content: [],
      }),
    ];

    expect(extractNoteTags(notes[0])).toEqual(["q4", "work", "urgent"]);
    expect(noteHasTag(notes[0], "#WORK")).toBe(true);
    expect(noteHasTag(notes[0], "fake-tag")).toBe(false);

    const summary = computeWorkspaceTags(notes);
    expect(summary).toEqual([
      { tag: "work", count: 2, openTasks: 1 },
      { tag: "q4", count: 1, openTasks: 0 },
      { tag: "urgent", count: 1, openTasks: 1 },
    ]);
  });
});
