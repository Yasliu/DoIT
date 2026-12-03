import { describe, expect, it } from "vitest";
import type { NoteItem } from "../api/tauriBridge";
import {
  DAILY_SHELF,
  dailyNoteTitle,
  expandTemplateVariables,
  extractCarryOverTasks,
  findLatestPriorDailyNote,
  templateMarkdownToContent,
} from "./templates";

function makeDaily(title: string, tasks: Array<[string, boolean]>): NoteItem {
  return {
    id: `n-${title}`,
    title,
    category: DAILY_SHELF,
    last_edited: 1_796_290_000_000,
    grid_coordinates: { x: 0, y: 0, w: 1, h: 1 },
    content: tasks.map(([text, completed], i) => ({
      id: `${title}-${i}`,
      text,
      is_todo: true,
      completed,
    })),
  };
}

describe("templates & daily notes", () => {
  it("expands template placeholders and parses tasks cleanly", () => {
    const fixed = new Date(2026, 11, 3, 9, 5, 0);
    const expanded = expandTemplateVariables("## {{title}} ({{day}} {{date}} {{time}})", {
      now: fixed,
      title: "Sprint Sync",
    });
    expect(expanded).toBe("## Sprint Sync (Thursday 2026-12-03 09:05)");

    const items = templateMarkdownToContent("## Tasks\n- [ ] One\n    - [x] Nested done\n\nNotes");
    expect(items).toHaveLength(5);
    expect(items[1]).toMatchObject({ text: "One", is_todo: true, completed: false });
    expect(items[2]).toMatchObject({ text: "Nested done", is_todo: true, completed: true, indent: "    " });
    expect(items[4]).toMatchObject({ text: "Notes", is_todo: false });
  });

  it("finds prior daily note and carries over only unique unfinished tasks", () => {
    const today = dailyNoteTitle(new Date(2026, 11, 3, 12, 0, 0));
    expect(today).toBe("2026-12-03");

    const nov30 = makeDaily("2026-11-30", [["Old unfinished", false]]);
    const dec02 = makeDaily("2026-12-02", [
      ["Done task", true],
      ["  Email Sam  ", false],
      ["Ship build", false],
      ["   ", false],
    ]);
    const dec03 = makeDaily("2026-12-03", [["email sam", false]]);

    const prior = findLatestPriorDailyNote([nov30, dec02, dec03], today);
    expect(prior?.id).toBe(dec02.id);

    const carry = extractCarryOverTasks(dec02, dec03);
    expect(carry.map((t) => t.text)).toEqual(["Ship build"]);
  });
});
