import { describe, expect, it } from "vitest";
import type { NoteItem } from "../api/tauriBridge";
import {
  activityLevel,
  buildActivityWeeks,
  computeWorkspaceOverview,
  formatShortDate,
  formatWeekDelta,
  isoDay,
  plainTaskLabel,
} from "./workspaceOverview";

const DAY_MS = 86_400_000;

function makeNote(partial: Partial<NoteItem> & { id: string }): NoteItem {
  return {
    title: "Note",
    content: [],
    category: "General",
    last_edited: new Date(2026, 10, 29, 12, 0, 0).getTime(),
    grid_coordinates: { x: 0, y: 0, w: 1, h: 1 },
    ...partial,
  };
}

describe("computeWorkspaceOverview", () => {
  const now = new Date(2026, 10, 29, 14, 0, 0).getTime();

  it("returns zeroes cleanly for an empty workspace", () => {
    const res = computeWorkspaceOverview([], [], now);
    expect(res.deskCount).toBe(0);
    expect(res.settledCount).toBe(0);
    expect(res.shelfCount).toBe(0);
    expect(res.pinnedCount).toBe(0);
    expect(res.activeShelfCount).toBe(0);
    expect(res.openTaskCount).toBe(0);
    expect(res.doneTaskCount).toBe(0);
    expect(res.totalTaskCount).toBe(0);
    expect(res.completionRatio).toBe(0);
    expect(res.days).toHaveLength(154);
    expect(res.notesInWindow).toBe(0);
    expect(res.activeDaysInWindow).toBe(0);
    expect(res.activeDaysThisWeek).toBe(0);
    expect(res.peakDay).toBeNull();
    expect(res.lastTwoWeekDays).toHaveLength(14);
    expect(res.thisWeek).toBe(0);
    expect(res.lastWeek).toBe(0);
    expect(res.weekDelta).toBe(0);
    expect(res.rankedShelves).toEqual([]);
    expect(res.recentNotes).toEqual([]);
    expect(res.openTasksByNoteId).toEqual({});
    expect(res.allOpenTasks).toEqual([]);
    expect(res.allClosedTasks).toEqual([]);
    expect(res.openTasks).toEqual([]);
    expect(res.closedTasks).toEqual([]);
    expect(formatWeekDelta(0, 0)).toBe("no edits yet");
    expect(formatShortDate("2026-11-29")).toBe("Nov 29");
  });

  it("computes counts, week delta, shelf rankings, recent notes, and task slices", () => {
    const todayNoon = new Date(2026, 10, 29, 12, 0, 0).getTime();
    const shelves = ["Work", "Personal", "EmptyShelf", "Uncategorized"];
    const notes: NoteItem[] = [
      // Deliberately put older Beta before newer Alpha so we verify recency sorting of tasks.
      makeNote({
        id: "n2",
        title: "Beta",
        category: "Work",
        is_pinned: false,
        last_edited: todayNoon - 2 * DAY_MS,
        content: [{ id: "t3", text: "* [ ] Buy milk", is_todo: true, completed: false }],
      }),
      makeNote({
        id: "n1",
        title: "Alpha",
        category: "Work",
        is_pinned: true,
        last_edited: todayNoon,
        content: [
          { id: "t1", text: "- [ ] **Ship** `v1.2.5`", is_todo: true, completed: false },
          { id: "t2", text: "- [x] ==Done item==", is_todo: true, completed: true },
        ],
      }),
      makeNote({
        id: "n3",
        title: "Gamma",
        category: "Personal",
        last_edited: todayNoon - 8 * DAY_MS,
      }),
      makeNote({
        id: "n4",
        title: "Settled note",
        category: "Work",
        is_pinned: true,
        is_settled: true,
        last_edited: todayNoon - DAY_MS,
        content: [{ id: "t4", text: "- [ ] Hidden task", is_todo: true, completed: false }],
      }),
    ];

    const res = computeWorkspaceOverview(notes, shelves, now);
    expect(res.deskCount).toBe(3);
    expect(res.settledCount).toBe(1);
    expect(res.shelfCount).toBe(4);
    expect(res.pinnedCount).toBe(1);
    expect(res.activeShelfCount).toBe(2);
    // Settled note tasks do not count toward open/done desk tasks
    expect(res.totalTaskCount).toBe(3);
    expect(res.openTaskCount).toBe(2);
    expect(res.doneTaskCount).toBe(1);
    expect(res.completionRatio).toBeCloseTo(1 / 3);

    // Edits this week: n1 (0d), n4 (1d), n2 (2d) = 3; last week: n3 (8d) = 1 -> delta +2
    expect(res.thisWeek).toBe(3);
    expect(res.lastWeek).toBe(1);
    expect(res.weekDelta).toBe(2);
    expect(res.activeDaysThisWeek).toBe(3);
    expect(res.notesInWindow).toBe(4);
    expect(res.activeDaysInWindow).toBe(4);
    expect(res.peakDay).toEqual({ date: isoDay(todayNoon), count: 1 });
    expect(res.days.find((d) => d.date === isoDay(todayNoon))?.count).toBe(1);
    expect(res.lastTwoWeekDays).toHaveLength(14);
    expect(formatWeekDelta(res.thisWeek, res.lastWeek)).toBe("+2 vs last week");
    expect(formatWeekDelta(2, 2)).toBe("same as last week");
    expect(formatWeekDelta(1, 3)).toBe("-2 vs last week");

    // Shelf ranking excludes empty shelves & settled notes
    expect(res.rankedShelves).toEqual([
      { shelf: "Work", count: 2, share: 1, openTasks: 2, pctOfDesk: 67 },
      { shelf: "Personal", count: 1, share: 0.5, openTasks: 0, pctOfDesk: 33 },
    ]);

    expect(res.openTasksByNoteId).toEqual({ n1: 1, n2: 1 });
    expect(res.recentNotes.map((n) => n.id)).toEqual(["n1", "n4", "n2", "n3"]);
    expect(res.allOpenTasks.map((t) => t.label)).toEqual(["Ship v1.2.5", "Buy milk"]);
    expect(res.openTasks.map((t) => t.label)).toEqual(["Ship v1.2.5", "Buy milk"]);
    expect(res.closedTasks.map((t) => t.label)).toEqual(["Done item"]);
  });

  it("caps ranked shelves at 8, recent notes at 6, and builds 22 calendar weeks", () => {
    const shelves = Array.from({ length: 10 }, (_, i) => `Shelf${i + 1}`);
    const notes: NoteItem[] = shelves.map((s, i) =>
      makeNote({
        id: `n-${i}`,
        title: `Note ${i}`,
        category: s,
        last_edited: now - i * 1000,
      }),
    );

    const res = computeWorkspaceOverview(notes, shelves, now);
    expect(res.rankedShelves).toHaveLength(8);
    expect(res.recentNotes).toHaveLength(6);

    const weeks = buildActivityWeeks(res.days, 1);
    expect(weeks.length).toBeGreaterThanOrEqual(22);
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    expect(activityLevel(0, 4)).toBe(0);
    expect(activityLevel(1, 4)).toBe(1);
    expect(activityLevel(4, 4)).toBe(4);
    expect(plainTaskLabel("- [ ]   ")).toBe("Untitled task");
  });

  it("sorts tasks by due bucket, reads persistent activityLog & streaks, and computes hygiene", () => {
    const todayNoon = new Date(2026, 10, 29, 12, 0, 0).getTime();
    const notes: NoteItem[] = [
      makeNote({
        id: "n1",
        title: "Work #launch",
        is_pinned: true,
        last_edited: todayNoon,
        content: [
          { id: "a", text: "Unscheduled later @2026-12-20", is_todo: true, completed: false },
          { id: "b", text: "Due today @2026-11-29 #urgent", is_todo: true, completed: false },
          { id: "c", text: "Overdue item @2026-11-26", is_todo: true, completed: false },
          { id: "d", text: "No date", is_todo: true, completed: false },
        ],
      }),
      makeNote({
        id: "n-empty",
        title: "",
        last_edited: todayNoon - 2 * DAY_MS,
        content: [{ id: "e1", text: "   ", is_todo: false, completed: false }],
      }),
      makeNote({
        id: "n-stale",
        title: "Old draft",
        last_edited: todayNoon - 45 * DAY_MS,
        content: [{ id: "s1", text: "old idea", is_todo: false, completed: false }],
      }),
    ];

    const activityLog = {
      version: 1,
      seeded: true,
      days: {
        [isoDay(todayNoon)]: { edits: 3, created: 1, tasks_completed: 2 },
        [isoDay(todayNoon - DAY_MS)]: { edits: 2, created: 0, tasks_completed: 1 },
        [isoDay(todayNoon - 2 * DAY_MS)]: { edits: 1, created: 0, tasks_completed: 0 },
      },
    };

    const res = computeWorkspaceOverview(notes, ["General"], {
      now: todayNoon,
      activityLog,
      trashCount: 4,
    });

    expect(res.overdueTaskCount).toBe(1);
    expect(res.todayTaskCount).toBe(1);
    expect(res.allOpenTasks.map((t) => t.itemId)).toEqual(["c", "b", "a", "d"]);
    expect(res.allOpenTasks[1].tags).toEqual(["urgent"]);
    expect(res.usingPersistentActivity).toBe(true);
    expect(res.streakDays).toBe(3);
    expect(res.tasksCompletedThisWeek).toBe(3);
    expect(res.pinnedNotes.map((n) => n.id)).toEqual(["n1"]);
    expect(res.topTags.map((t) => t.tag)).toEqual(["launch", "urgent"]);
    expect(res.hygiene.untitledEmptyNotes.map((n) => n.id)).toEqual(["n-empty"]);
    expect(res.hygiene.staleDraftNotes.map((n) => n.id)).toEqual(["n-stale"]);
    expect(res.hygiene.trashCount).toBe(4);
  });

  it("orders overdue, due today, and !high tasks ahead of normal/low tasks and strips priority from labels", () => {
    const todayNoon = new Date(2026, 10, 29, 12, 0, 0).getTime();
    const notes: NoteItem[] = [
      makeNote({
        id: "n1",
        title: "Priorities",
        last_edited: todayNoon,
        content: [
          { id: "lowOverdue", text: "Fix legacy key @2026-11-26 !low", is_todo: true, completed: false },
          { id: "normLater", text: "Draft notes @2026-12-10", is_todo: true, completed: false },
          { id: "highUndated", text: "Rotate signing key !high", is_todo: true, completed: false },
          { id: "todayNorm", text: "Ship build @2026-11-29", is_todo: true, completed: false },
          { id: "doneHigh", text: "Already done !high", is_todo: true, completed: true },
        ],
      }),
    ];
    const res = computeWorkspaceOverview(notes, ["General"], todayNoon);
    expect(res.highTaskCount).toBe(1);
    expect(res.allOpenTasks.map((t) => t.itemId)).toEqual(["lowOverdue", "todayNorm", "highUndated", "normLater"]);
    expect(res.allOpenTasks.find((t) => t.itemId === "highUndated")?.label).toBe("Rotate signing key");
  });
});
