import type { NoteItem } from "../api/tauriBridge";

export interface ActivityDay {
  date: string;
  count: number;
}

export interface ActivityCell {
  date: string;
  count: number;
  inRange: boolean;
}

export interface ShelfRankItem {
  shelf: string;
  count: number;
  share: number;
  openTasks: number;
  pctOfDesk: number;
}

export interface OverviewTask {
  note: NoteItem;
  itemId: string;
  label: string;
  completed: boolean;
}

export interface WorkspaceOverviewData {
  deskCount: number;
  settledCount: number;
  shelfCount: number;
  pinnedCount: number;
  activeShelfCount: number;
  openTaskCount: number;
  doneTaskCount: number;
  totalTaskCount: number;
  completionRatio: number;
  days: ActivityDay[];
  maxDayCount: number;
  notesInWindow: number;
  activeDaysInWindow: number;
  activeDaysThisWeek: number;
  peakDay: ActivityDay | null;
  lastTwoWeeks: number[];
  lastTwoWeekDays: ActivityDay[];
  thisWeek: number;
  lastWeek: number;
  weekDelta: number;
  rankedShelves: ShelfRankItem[];
  recentNotes: NoteItem[];
  openTasksByNoteId: Record<string, number>;
  allOpenTasks: OverviewTask[];
  allClosedTasks: OverviewTask[];
  openTasks: OverviewTask[];
  closedTasks: OverviewTask[];
}

const DAY_MS = 86_400_000;
const ACTIVITY_WEEKS = 22;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A local calendar day formatted as YYYY-MM-DD. */
export function isoDay(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Strips task checkbox prefixes and inline formatting markers into readable plain text. */
export function plainTaskLabel(text: string, fallback = "Untitled task"): string {
  return text.replace(/^\s*[-*+]\s+\[[ xX]\]\s*/, "").replace(/[*_`~=]/g, "").trim() || fallback;
}

/** Formats week-over-week note edit comparison cleanly. */
export function formatWeekDelta(thisWeek: number, lastWeek: number): string {
  if (thisWeek === 0 && lastWeek === 0) return "no edits yet";
  const delta = thisWeek - lastWeek;
  if (delta === 0) return "same as last week";
  return `${delta > 0 ? "+" : ""}${delta} vs last week`;
}

/** Formats "YYYY-MM-DD" as short local month + day, e.g. "Nov 29". */
export function formatShortDate(iso: string): string {
  const [, monthStr, dayStr] = iso.split("-");
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (!month || !day || !MONTHS[month - 1]) return iso;
  return `${MONTHS[month - 1]} ${day}`;
}

/** Computes workspace totals, 22-week edit cadence, shelf rankings, recent notes, and task progress. */
export function computeWorkspaceOverview(
  notes: NoteItem[],
  shelves: string[],
  now = Date.now(),
): WorkspaceOverviewData {
  const desk = notes.filter((n) => !n.is_settled).sort((a, b) => b.last_edited - a.last_edited);
  const deskCount = desk.length;
  const settledCount = notes.length - deskCount;
  const shelfCount = shelves.length;
  const pinnedCount = desk.filter((n) => Boolean(n.is_pinned)).length;

  const openTasksByNoteId: Record<string, number> = {};
  const allTasks: OverviewTask[] = [];
  for (const n of desk) {
    let noteOpen = 0;
    for (const c of n.content) {
      if (!c.is_todo) continue;
      if (!c.completed) noteOpen += 1;
      allTasks.push({
        note: n,
        itemId: c.id,
        label: plainTaskLabel(c.text),
        completed: c.completed,
      });
    }
    if (noteOpen > 0) openTasksByNoteId[n.id] = noteOpen;
  }

  const totalTaskCount = allTasks.length;
  const doneTaskCount = allTasks.filter((t) => t.completed).length;
  const openTaskCount = totalTaskCount - doneTaskCount;
  const completionRatio = totalTaskCount > 0 ? doneTaskCount / totalTaskCount : 0;

  // Each note counts once on the local calendar day it was last edited.
  const today = new Date(now);
  today.setHours(12, 0, 0, 0);
  const span = 7 * ACTIVITY_WEEKS;
  const perDay = new Map<string, number>();
  for (const n of notes) {
    const key = isoDay(n.last_edited);
    perDay.set(key, (perDay.get(key) ?? 0) + 1);
  }

  let maxDayCount = 0;
  let notesInWindow = 0;
  let activeDaysInWindow = 0;
  let peakDay: ActivityDay | null = null;
  const days: ActivityDay[] = Array.from({ length: span }, (_, i) => {
    const date = isoDay(today.getTime() - (span - 1 - i) * DAY_MS);
    const count = perDay.get(date) ?? 0;
    notesInWindow += count;
    if (count > 0) activeDaysInWindow += 1;
    if (count > maxDayCount) maxDayCount = count;
    const entry = { date, count };
    if (count > 0 && (!peakDay || count >= peakDay.count)) {
      peakDay = entry;
    }
    return entry;
  });

  const lastTwoWeekDays = days.slice(-14);
  const lastTwoWeeks = lastTwoWeekDays.map((d) => d.count);
  const thisWeekDays = lastTwoWeekDays.slice(-7);
  const thisWeek = thisWeekDays.reduce((a, b) => a + b.count, 0);
  const activeDaysThisWeek = thisWeekDays.filter((d) => d.count > 0).length;
  const lastWeek = lastTwoWeeks.slice(0, 7).reduce((a, b) => a + b, 0);
  const weekDelta = thisWeek - lastWeek;

  const nonEmptyShelves = shelves
    .map((shelf) => {
      const inShelf = desk.filter((n) => (n.category || "Uncategorized") === shelf);
      const count = inShelf.length;
      const openTasksInShelf = inShelf.reduce((sum, n) => sum + (openTasksByNoteId[n.id] ?? 0), 0);
      return { shelf, count, openTasks: openTasksInShelf };
    })
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count);

  const activeShelfCount = nonEmptyShelves.length;
  const topRaw = nonEmptyShelves.slice(0, 8);
  const maxShelfCount = topRaw[0]?.count ?? 0;
  const rankedShelves: ShelfRankItem[] = topRaw.map((r) => ({
    shelf: r.shelf,
    count: r.count,
    share: maxShelfCount > 0 ? r.count / maxShelfCount : 0,
    openTasks: r.openTasks,
    pctOfDesk: deskCount > 0 ? Math.round((r.count / deskCount) * 100) : 0,
  }));

  const recentNotes = [...notes].sort((a, b) => b.last_edited - a.last_edited).slice(0, 6);
  const allOpenTasks = allTasks.filter((t) => !t.completed);
  const allClosedTasks = allTasks.filter((t) => t.completed);
  const openTasks = allOpenTasks.slice(0, 7);
  const closedTasks = allClosedTasks.slice(0, 3);

  return {
    deskCount,
    settledCount,
    shelfCount,
    pinnedCount,
    activeShelfCount,
    openTaskCount,
    doneTaskCount,
    totalTaskCount,
    completionRatio,
    days,
    maxDayCount,
    notesInWindow,
    activeDaysInWindow,
    activeDaysThisWeek,
    peakDay,
    lastTwoWeeks,
    lastTwoWeekDays,
    thisWeek,
    lastWeek,
    weekDelta,
    rankedShelves,
    recentNotes,
    openTasksByNoteId,
    allOpenTasks,
    allClosedTasks,
    openTasks,
    closedTasks,
  };
}

function parseUTC(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Groups linear `days` into aligned calendar week columns (Sunday = 0, Monday = 1). */
export function buildActivityWeeks(days: ActivityDay[], weekStartsOn: 0 | 1 = 1): ActivityCell[][] {
  if (days.length === 0) return [];
  const counts = new Map<string, number>();
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const day of days) {
    const time = parseUTC(day.date);
    counts.set(day.date, day.count);
    if (time < min) min = time;
    if (time > max) max = time;
  }
  const lead = (new Date(min).getUTCDay() - weekStartsOn + 7) % 7;
  const trail = (weekStartsOn + 6 - new Date(max).getUTCDay() + 7) % 7;
  const first = min - lead * DAY_MS;
  const last = max + trail * DAY_MS;
  const weeks: ActivityCell[][] = [];
  let week: ActivityCell[] = [];
  for (let time = first; time <= last; time += DAY_MS) {
    const date = new Date(time).toISOString().slice(0, 10);
    week.push({ date, count: counts.get(date) ?? 0, inRange: counts.has(date) });
    if (week.length === 7) {
      weeks.push(week);
      week = [];
    }
  }
  return weeks;
}

/** Short month labels placed above the first column where each month begins. */
export function activityMonthHeaders(weeks: ActivityCell[][]): Array<{ label: string; col: number }> {
  const headers: Array<{ label: string; col: number }> = [];
  let prevMonth = -1;
  weeks.forEach((week, col) => {
    const firstInRange = week.find((c) => c.inRange);
    if (!firstInRange) return;
    const month = new Date(parseUTC(firstInRange.date)).getUTCMonth();
    if (month !== prevMonth) {
      // Avoid crowding adjacent labels within 2 columns at the start.
      if (headers.length === 0 || col - headers[headers.length - 1].col >= 2) {
        headers.push({ label: MONTHS[month], col });
      }
      prevMonth = month;
    }
  });
  return headers;
}

/** Maps a day's edit count into a 0..4 heatmap level. */
export function activityLevel(count: number, maxCount: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0 || maxCount <= 0) return 0;
  const ratio = count / maxCount;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}
