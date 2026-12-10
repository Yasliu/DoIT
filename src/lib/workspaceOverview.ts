import type { ActivityLog, NoteItem } from "../api/tauriBridge";
import { computeWorkspaceTags, extractTagsFromText, type WorkspaceTagSummary } from "./tags";
import { classifyDueDate, extractTaskDueDate, stripTaskDueDate, type DueBucket } from "./taskDates";
import { extractTaskPriority, stripTaskPriority, type TaskPriority } from "./taskPriority";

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
  dueDate: string | null;
  dueBucket: DueBucket;
  priority: TaskPriority;
  tags: string[];
}

export interface WorkspaceHygiene {
  untitledEmptyNotes: NoteItem[];
  staleDraftNotes: NoteItem[];
  trashCount: number;
}

export interface OverviewOptions {
  now?: number;
  activityLog?: ActivityLog | null;
  trashCount?: number;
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
  overdueTaskCount: number;
  todayTaskCount: number;
  upcomingTaskCount: number;
  highTaskCount: number;
  completionRatio: number;
  days: ActivityDay[];
  maxDayCount: number;
  notesInWindow: number;
  activeDaysInWindow: number;
  activeDaysThisWeek: number;
  peakDay: ActivityDay | null;
  lastTwoWeeks: number[];
  lastTwoWeekDays: ActivityDay[];
  taskDays: ActivityDay[];
  maxTaskDayCount: number;
  lastTwoWeekTaskDays: ActivityDay[];
  tasksCompletedThisWeek: number;
  streakDays: number;
  usingPersistentActivity: boolean;
  thisWeek: number;
  lastWeek: number;
  weekDelta: number;
  rankedShelves: ShelfRankItem[];
  pinnedNotes: NoteItem[];
  recentNotes: NoteItem[];
  topTags: WorkspaceTagSummary[];
  openTasksByNoteId: Record<string, number>;
  allOpenTasks: OverviewTask[];
  allClosedTasks: OverviewTask[];
  openTasks: OverviewTask[];
  closedTasks: OverviewTask[];
  hygiene: WorkspaceHygiene;
}

const DAY_MS = 86_400_000;
const ACTIVITY_WEEKS = 22;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DUE_ORDER: Record<DueBucket, number> = {
  overdue: 0,
  today: 1,
  upcoming: 2,
  later: 3,
  none: 4,
};
const PRIORITY_ORDER: Record<TaskPriority, number> = {
  high: 0,
  normal: 1,
  low: 2,
};

function isTopOverviewTask(task: Pick<OverviewTask, "dueBucket" | "priority">): boolean {
  return task.dueBucket === "overdue" || task.dueBucket === "today" || task.priority === "high";
}

export interface ComparableOpenTask {
  dueBucket: DueBucket;
  priority: TaskPriority;
  dueDate: string | null;
  lastEdited: number;
}

/** Shared Overview ordering: overdue, today, and `!high` first; inside each tier sort by due group, priority, date, then note recency. */
export function compareOpenTasks(a: ComparableOpenTask, b: ComparableOpenTask): number {
  const topDiff = Number(!isTopOverviewTask(a)) - Number(!isTopOverviewTask(b));
  if (topDiff !== 0) return topDiff;
  const bucketDiff = DUE_ORDER[a.dueBucket] - DUE_ORDER[b.dueBucket];
  if (bucketDiff !== 0) return bucketDiff;
  const prioDiff = PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
  if (prioDiff !== 0) return prioDiff;
  if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) {
    return a.dueDate.localeCompare(b.dueDate);
  }
  return b.lastEdited - a.lastEdited;
}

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

function isEmptyUntitledNote(note: NoteItem): boolean {
  if ((note.title || "").trim()) return false;
  if (note.media_url || (note.media_urls && note.media_urls.length > 0)) return false;
  return (note.content || []).every((item) => !item.text.trim());
}

/** Computes workspace totals, 22-week edit cadence, shelf rankings, recent notes, task progress, tags, and hygiene. */
export function computeWorkspaceOverview(
  notes: NoteItem[],
  shelves: string[],
  optionsOrNow: number | OverviewOptions = Date.now(),
): WorkspaceOverviewData {
  const options: OverviewOptions = typeof optionsOrNow === "number" ? { now: optionsOrNow } : optionsOrNow;
  const now = options.now ?? Date.now();
  const nowDate = new Date(now);
  const activityLog = options.activityLog ?? null;
  const trashCount = options.trashCount ?? 0;

  const desk = notes.filter((n) => !n.is_settled).sort((a, b) => b.last_edited - a.last_edited);
  const deskCount = desk.length;
  const settledCount = notes.length - deskCount;
  const shelfCount = shelves.length;
  const pinnedNotes = desk.filter((n) => Boolean(n.is_pinned));
  const pinnedCount = pinnedNotes.length;

  const openTasksByNoteId: Record<string, number> = {};
  const allTasks: OverviewTask[] = [];
  for (const n of desk) {
    let noteOpen = 0;
    for (const c of n.content) {
      if (!c.is_todo) continue;
      if (!c.completed) noteOpen += 1;
      const dueDate = extractTaskDueDate(c.text);
      const dueBucket = classifyDueDate(dueDate, nowDate);
      const priority = extractTaskPriority(c.text);
      const labelWithoutDue = dueDate ? stripTaskDueDate(c.text) : c.text;
      const labelSource = priority !== "normal" ? stripTaskPriority(labelWithoutDue) : labelWithoutDue;
      allTasks.push({
        note: n,
        itemId: c.id,
        label: plainTaskLabel(labelSource),
        completed: c.completed,
        dueDate,
        dueBucket,
        priority,
        tags: extractTagsFromText(c.text),
      });
    }
    if (noteOpen > 0) openTasksByNoteId[n.id] = noteOpen;
  }

  const totalTaskCount = allTasks.length;
  const doneTaskCount = allTasks.filter((t) => t.completed).length;
  const openTaskCount = totalTaskCount - doneTaskCount;
  const completionRatio = totalTaskCount > 0 ? doneTaskCount / totalTaskCount : 0;

  const today = new Date(now);
  today.setHours(12, 0, 0, 0);
  const span = 7 * ACTIVITY_WEEKS;

  const usingPersistentActivity = Boolean(
    activityLog && (activityLog.seeded || Object.keys(activityLog.days || {}).length > 0),
  );

  const perDayFallback = new Map<string, number>();
  if (!usingPersistentActivity) {
    for (const n of notes) {
      const key = isoDay(n.last_edited);
      perDayFallback.set(key, (perDayFallback.get(key) ?? 0) + 1);
    }
  }

  let maxDayCount = 0;
  let notesInWindow = 0;
  let activeDaysInWindow = 0;
  let peakDay: ActivityDay | null = null;
  let maxTaskDayCount = 0;

  const days: ActivityDay[] = [];
  const taskDays: ActivityDay[] = [];

  for (let i = 0; i < span; i++) {
    const date = isoDay(today.getTime() - (span - 1 - i) * DAY_MS);
    const logRec = activityLog?.days?.[date];
    const count = usingPersistentActivity
      ? (logRec?.edits ?? 0) + (logRec?.created ?? 0)
      : (perDayFallback.get(date) ?? 0);
    const taskCount = logRec?.tasks_completed ?? 0;

    notesInWindow += count;
    if (count > 0) activeDaysInWindow += 1;
    if (count > maxDayCount) maxDayCount = count;
    const entry = { date, count };
    if (count > 0 && (!peakDay || count >= peakDay.count)) {
      peakDay = entry;
    }
    days.push(entry);

    if (taskCount > maxTaskDayCount) maxTaskDayCount = taskCount;
    taskDays.push({ date, count: taskCount });
  }

  // Consecutive active days ending today (or yesterday so morning before editing preserves streak).
  let streakDays = 0;
  if (days.length > 0) {
    const hasActivityAt = (idx: number) => days[idx].count + taskDays[idx].count > 0;
    let cursor = hasActivityAt(days.length - 1) ? days.length - 1 : days.length - 2;
    while (cursor >= 0 && hasActivityAt(cursor)) {
      streakDays += 1;
      cursor -= 1;
    }
  }

  const lastTwoWeekDays = days.slice(-14);
  const lastTwoWeeks = lastTwoWeekDays.map((d) => d.count);
  const thisWeekDays = lastTwoWeekDays.slice(-7);
  const thisWeek = thisWeekDays.reduce((a, b) => a + b.count, 0);
  const activeDaysThisWeek = thisWeekDays.filter((d) => d.count > 0).length;
  const lastWeek = lastTwoWeeks.slice(0, 7).reduce((a, b) => a + b, 0);
  const weekDelta = thisWeek - lastWeek;

  const lastTwoWeekTaskDays = taskDays.slice(-14);
  const tasksCompletedThisWeek = lastTwoWeekTaskDays.slice(-7).reduce((a, b) => a + b.count, 0);

  const shelfStats = new Map<string, { count: number; openTasks: number }>();
  for (const n of desk) {
    const shelf = n.category || "Uncategorized";
    let entry = shelfStats.get(shelf);
    if (!entry) {
      entry = { count: 0, openTasks: 0 };
      shelfStats.set(shelf, entry);
    }
    entry.count += 1;
    entry.openTasks += openTasksByNoteId[n.id] ?? 0;
  }
  const nonEmptyShelves = shelves
    .map((shelf) => {
      const entry = shelfStats.get(shelf);
      return { shelf, count: entry?.count ?? 0, openTasks: entry?.openTasks ?? 0 };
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

  const recentNotes: NoteItem[] = [];
  for (const n of notes) {
    if (recentNotes.length < 6 || n.last_edited > recentNotes[recentNotes.length - 1].last_edited) {
      let idx = recentNotes.findIndex((existing) => n.last_edited > existing.last_edited);
      if (idx === -1) idx = recentNotes.length;
      recentNotes.splice(idx, 0, n);
      if (recentNotes.length > 6) recentNotes.pop();
    }
  }

  const allOpenTasks = allTasks
    .filter((t) => !t.completed)
    .sort((a, b) =>
      compareOpenTasks(
        { dueBucket: a.dueBucket, priority: a.priority, dueDate: a.dueDate, lastEdited: a.note.last_edited },
        { dueBucket: b.dueBucket, priority: b.priority, dueDate: b.dueDate, lastEdited: b.note.last_edited },
      ),
    );

  let overdueTaskCount = 0;
  let todayTaskCount = 0;
  let upcomingTaskCount = 0;
  let highTaskCount = 0;
  for (const t of allOpenTasks) {
    if (t.dueBucket === "overdue") overdueTaskCount += 1;
    else if (t.dueBucket === "today") todayTaskCount += 1;
    else if (t.dueBucket === "upcoming") upcomingTaskCount += 1;
    if (t.priority === "high") highTaskCount += 1;
  }

  const allClosedTasks = allTasks.filter((t) => t.completed);
  const openTasks = allOpenTasks.slice(0, 7);
  const closedTasks = allClosedTasks.slice(0, 3);
  const topTags = computeWorkspaceTags(notes, false).slice(0, 14);

  const staleThreshold = now - 30 * DAY_MS;
  const untitledEmptyNotes = desk.filter(isEmptyUntitledNote);
  const staleDraftNotes = desk.filter(
    (n) => !n.is_pinned && n.last_edited > 0 && n.last_edited < staleThreshold && !isEmptyUntitledNote(n),
  );

  return {
    deskCount,
    settledCount,
    shelfCount,
    pinnedCount,
    activeShelfCount,
    openTaskCount,
    doneTaskCount,
    totalTaskCount,
    overdueTaskCount,
    todayTaskCount,
    upcomingTaskCount,
    highTaskCount,
    completionRatio,
    days,
    maxDayCount,
    notesInWindow,
    activeDaysInWindow,
    activeDaysThisWeek,
    peakDay,
    lastTwoWeeks,
    lastTwoWeekDays,
    taskDays,
    maxTaskDayCount,
    lastTwoWeekTaskDays,
    tasksCompletedThisWeek,
    streakDays,
    usingPersistentActivity,
    thisWeek,
    lastWeek,
    weekDelta,
    rankedShelves,
    pinnedNotes,
    recentNotes,
    topTags,
    openTasksByNoteId,
    allOpenTasks,
    allClosedTasks,
    openTasks,
    closedTasks,
    hygiene: {
      untitledEmptyNotes,
      staleDraftNotes,
      trashCount,
    },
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
