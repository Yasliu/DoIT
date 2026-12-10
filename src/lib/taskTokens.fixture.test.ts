import { describe, expect, it } from "vitest";
import type { NoteItem } from "../api/tauriBridge";
import fixture from "./taskTokens.fixture.json";
import { extractNoteTags, extractTagsFromText } from "./tags";
import { classifyDueDate, expandNaturalDueDatesInText, extractTaskDueDate, parseDateKey } from "./taskDates";
import { extractTaskPriority, type TaskPriority } from "./taskPriority";
import { compareOpenTasks } from "./workspaceOverview";

describe("shared taskTokens fixture", () => {
  const today = parseDateKey(fixture.today)!;

  it("matches due date extraction cases", () => {
    for (const c of fixture.dueDates) {
      expect(extractTaskDueDate(c.text)).toBe(c.expected);
    }
  });

  it("matches line and note tag extraction cases", () => {
    for (const c of fixture.lineTags) {
      expect(extractTagsFromText(c.text)).toEqual(c.expected);
    }
    for (const c of fixture.noteTags) {
      const note: NoteItem = {
        id: "n",
        title: c.title,
        category: "Work",
        last_edited: 1,
        grid_coordinates: { x: 0, y: 0, w: 320, h: 220 },
        content: c.lines.map((line, i) => ({
          id: `l${i}`,
          text: line.text,
          is_todo: line.is_todo,
          completed: false,
        })),
      };
      expect(extractNoteTags(note)).toEqual(c.expected);
    }
  });

  it("matches task priority extraction cases", () => {
    for (const c of fixture.priorities) {
      expect(extractTaskPriority(c.text)).toBe(c.expected);
    }
  });

  it("matches date word expansion cases without expanding @tom", () => {
    for (const c of fixture.dateWords) {
      expect(expandNaturalDueDatesInText(c.text, today)).toBe(c.expected);
    }
  });

  it("matches due group classification cases", () => {
    for (const c of fixture.dueGroups) {
      expect(classifyDueDate(c.due, today)).toBe(c.expected);
    }
  });

  it("matches shared Overview open task sort order", () => {
    const sorted = [...fixture.overviewOrder]
      .sort((a, b) =>
        compareOpenTasks(
          {
            dueBucket: classifyDueDate(a.due, today),
            priority: a.priority as TaskPriority,
            dueDate: a.due,
            lastEdited: a.last_edited,
          },
          {
            dueBucket: classifyDueDate(b.due, today),
            priority: b.priority as TaskPriority,
            dueDate: b.due,
            lastEdited: b.last_edited,
          },
        ),
      )
      .map((item) => item.id);
    expect(sorted).toEqual(fixture.expectedOrderIds);
  });
});
