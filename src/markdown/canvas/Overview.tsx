import { useMemo, useRef, useState } from "react";
import type { ActivityLog, NoteItem } from "../../api/tauriBridge";
import { shelfMark } from "../../lib/shelfMarks";
import { formatDueDateLabel } from "../../lib/taskDates";
import { cleanText, relativeShort } from "../../lib/text";
import {
  activityLevel,
  activityMonthHeaders,
  buildActivityWeeks,
  computeWorkspaceOverview,
  formatShortDate,
  formatWeekDelta,
  plainTaskLabel,
  type ActivityDay,
} from "../../lib/workspaceOverview";
import { cn } from "@/lib/utils";
import { Btn, DueDatePicker, Frame, Menu, type MenuItem } from "../ui";

interface OverviewProps {
  notes: NoteItem[];
  shelves: string[];
  activityLog?: ActivityLog | null;
  trashCount?: number;
  onOpenNote: (note: NoteItem) => void;
  onSelectShelf: (shelf: string | null) => void;
  onSelectTag?: (tag: string) => void;
  onOpenSettled: () => void;
  onOpenTrash?: () => void;
  onToggleTask: (note: NoteItem, itemId: string) => void;
  onQuickAddTask?: (text: string, targetNoteId?: string | null, dueDate?: string | null) => void;
  onSettleNote?: (note: NoteItem) => void;
  onDeleteNote?: (note: NoteItem) => void;
  onToday?: () => void;
  onNewNote: () => void;
}

type TaskTab = "overdue" | "today" | "upcoming" | "open" | "done";
type CadenceMode = "edits" | "tasks";

const HEATMAP_GLYPHS = ["·", "░", "▒", "▓", "█"] as const;
const HEATMAP_TONES: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: "text-graph-frame",
  1: "text-graph-muted",
  2: "text-foreground/80",
  3: "text-graph-accent/80",
  4: "text-graph-accent font-semibold",
};
const WEEKDAY_LABELS = [
  { row: 0, label: "M" },
  { row: 2, label: "W" },
  { row: 4, label: "F" },
];
const PROGRESS_TICKS = 20;
const RANK_TICKS = 14;

/**
 * The workspace at a glance, drawn with the canvas's dashed monospace frames: interactive
 * summary counters, quick task capture, due-date grouping, pinned notes, tags, persistent cadence, and hygiene.
 */
export function Overview({
  notes,
  shelves,
  activityLog = null,
  trashCount = 0,
  onOpenNote,
  onSelectShelf,
  onSelectTag,
  onOpenSettled,
  onOpenTrash,
  onToggleTask,
  onQuickAddTask,
  onSettleNote,
  onDeleteNote,
  onToday,
  onNewNote,
}: OverviewProps) {
  const data = useMemo(
    () => computeWorkspaceOverview(notes, shelves, { activityLog, trashCount }),
    [notes, shelves, activityLog, trashCount],
  );

  const [cadenceMode, setCadenceMode] = useState<CadenceMode>("edits");
  const activeSeries = cadenceMode === "tasks" ? data.taskDays : data.days;
  const activeMax = cadenceMode === "tasks" ? data.maxTaskDayCount : data.maxDayCount;
  const activePaceSeries = cadenceMode === "tasks" ? data.lastTwoWeekTaskDays : data.lastTwoWeekDays;

  const weeks = useMemo(() => buildActivityWeeks(activeSeries, 1), [activeSeries]);
  const months = useMemo(() => activityMonthHeaders(weeks), [weeks]);
  const monthByCol = useMemo(() => new Map(months.map((m) => [m.col, m.label])), [months]);

  const [userTab, setUserTab] = useState<TaskTab | null>(null);
  const [taskTagFilter, setTaskTagFilter] = useState<string | null>(null);
  const [showAllTasks, setShowAllTasks] = useState(false);
  const [hoveredPace, setHoveredPace] = useState<ActivityDay | null>(null);
  const [hoveredCell, setHoveredCell] = useState<{ date: string; count: number } | null>(null);

  const [quickTaskText, setQuickTaskText] = useState("");
  const [quickTaskTargetId, setQuickTaskTargetId] = useState("");
  const [quickTaskDue, setQuickTaskDue] = useState<string | null>(null);
  const [duePickerAnchor, setDuePickerAnchor] = useState<DOMRect | null>(null);
  const [notePickerAnchor, setNotePickerAnchor] = useState<DOMRect | null>(null);
  const [hygieneExpand, setHygieneExpand] = useState<"empty" | "stale" | null>(null);

  const tasksRef = useRef<HTMLDivElement | null>(null);
  const shelvesRef = useRef<HTMLDivElement | null>(null);

  const deskNotes = useMemo(
    () => notes.filter((n) => !n.is_settled && !n.source_path).sort((a, b) => b.last_edited - a.last_edited),
    [notes],
  );

  const targetNoteLabel = useMemo(() => {
    if (!quickTaskTargetId) return "Quick Tasks";
    const found = deskNotes.find((n) => n.id === quickTaskTargetId);
    return found ? cleanText(found.title) || "untitled" : "Quick Tasks";
  }, [deskNotes, quickTaskTargetId]);

  const targetNoteItems = useMemo<MenuItem[]>(
    () => [
      {
        key: "__quick__",
        glyph: quickTaskTargetId === "" ? "•" : "",
        label: "Quick Tasks",
        hint: "inbox",
        run: () => setQuickTaskTargetId(""),
      },
      ...deskNotes.slice(0, 12).map((n) => ({
        key: n.id,
        glyph: quickTaskTargetId === n.id ? "•" : "",
        label: cleanText(n.title) || "untitled",
        hint: cleanText(n.category),
        run: () => setQuickTaskTargetId(n.id),
      })),
    ],
    [deskNotes, quickTaskTargetId],
  );

  const pct = Math.round(data.completionRatio * 100);
  const filledProgress = Math.round(data.completionRatio * PROGRESS_TICKS);
  const activeTab = userTab ?? (data.openTaskCount === 0 && data.doneTaskCount > 0 ? "done" : "open");

  const taskPool = useMemo(() => {
    let base =
      activeTab === "done"
        ? data.allClosedTasks
        : activeTab === "overdue"
          ? data.allOpenTasks.filter((t) => t.dueBucket === "overdue")
          : activeTab === "today"
            ? data.allOpenTasks.filter((t) => t.dueBucket === "today")
            : activeTab === "upcoming"
              ? data.allOpenTasks.filter((t) => t.dueBucket === "upcoming")
              : data.allOpenTasks;
    if (taskTagFilter) {
      base = base.filter((t) => t.tags.includes(taskTagFilter));
    }
    return base;
  }, [activeTab, data.allClosedTasks, data.allOpenTasks, taskTagFilter]);

  const shownTasks = showAllTasks ? taskPool : taskPool.slice(0, 7);
  const paceMax = Math.max(1, ...activePaceSeries.map((d) => d.count));

  const submitQuickTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickTaskText.trim() || !onQuickAddTask) return;
    onQuickAddTask(quickTaskText, quickTaskTargetId || null, quickTaskDue);
    setQuickTaskText("");
    setQuickTaskDue(null);
  };

  const subtitle =
    data.deskCount > 0 || data.settledCount > 0
      ? `${data.deskCount} ${data.deskCount === 1 ? "note" : "notes"} across ${data.activeShelfCount} ${data.activeShelfCount === 1 ? "shelf" : "shelves"} · ${data.openTaskCount} open ${data.openTaskCount === 1 ? "task" : "tasks"}`
      : "create your first note to populate the workspace overview";

  const taskTabs: Array<{ id: TaskTab; label: string; count: number; urgent?: boolean; show: boolean }> = [
    { id: "overdue", label: "overdue", count: data.overdueTaskCount, urgent: true, show: data.overdueTaskCount > 0 },
    { id: "today", label: "today", count: data.todayTaskCount, show: data.todayTaskCount > 0 },
    { id: "upcoming", label: "upcoming", count: data.upcomingTaskCount, show: data.upcomingTaskCount > 0 },
    { id: "open", label: "open", count: data.openTaskCount, show: true },
    { id: "done", label: "done", count: data.doneTaskCount, show: true },
  ];

  const hasHygieneItems =
    data.hygiene.trashCount > 0 ||
    data.hygiene.untitledEmptyNotes.length > 0 ||
    data.hygiene.staleDraftNotes.length > 0;

  return (
    <div className="h-full overflow-y-auto" style={{ scrollbarGutter: "stable" }}>
      <div className="mx-auto w-full max-w-[1180px] px-12 pb-32 pt-12">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-[24px] font-semibold leading-tight">Overview</h1>
            <p className="mt-1 text-[13px] text-graph-muted">{subtitle}</p>
          </div>
          <div className="flex items-center gap-2">
            {onToday && (
              <Btn onClick={onToday} title="Open today's daily note (Ctrl+D)">
                today
              </Btn>
            )}
            <Btn variant="primary" onClick={onNewNote} title="New note (Ctrl+N)">
              + new note
            </Btn>
          </div>
        </header>

        <div className="mt-10 space-y-8">
          {/* Band 1: Interactive Workspace Summary */}
          <Frame title="workspace" className="p-6 pt-8">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <button
                type="button"
                onClick={() => onSelectShelf(null)}
                className="flex flex-col gap-1 px-3 py-2 text-left transition-colors hover:bg-hover"
              >
                <span className="text-3xl font-semibold leading-none tracking-tight text-graph-accent tabular-nums">
                  {data.deskCount}
                </span>
                <span className="mt-1 text-[13px] text-foreground">notes</span>
                <span className="text-[12px] text-graph-muted">
                  {data.pinnedCount > 0 ? `${data.pinnedCount} pinned` : `${data.thisWeek} this week`}
                </span>
              </button>

              <button
                type="button"
                onClick={() => tasksRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })}
                className="flex flex-col gap-1 px-3 py-2 text-left transition-colors hover:bg-hover"
              >
                <span className="text-3xl font-semibold leading-none tracking-tight text-foreground tabular-nums">
                  {data.openTaskCount}
                </span>
                <span className="mt-1 text-[13px] text-foreground">open tasks</span>
                <span className="text-[12px] text-graph-muted">
                  {data.overdueTaskCount > 0
                    ? `${data.overdueTaskCount} overdue${data.todayTaskCount > 0 ? ` · ${data.todayTaskCount} today` : ""}`
                    : data.todayTaskCount > 0
                      ? `${data.todayTaskCount} due today`
                      : data.totalTaskCount > 0
                        ? `${pct}% done`
                        : "type [] in a note"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => shelvesRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })}
                className="flex flex-col gap-1 px-3 py-2 text-left transition-colors hover:bg-hover"
              >
                <span className="text-3xl font-semibold leading-none tracking-tight text-foreground tabular-nums">
                  {data.shelfCount}
                </span>
                <span className="mt-1 text-[13px] text-foreground">shelves</span>
                <span className="text-[12px] text-graph-muted">{data.activeShelfCount} with notes</span>
              </button>

              <button
                type="button"
                onClick={onOpenSettled}
                className="flex flex-col gap-1 px-3 py-2 text-left transition-colors hover:bg-hover"
              >
                <span className="text-3xl font-semibold leading-none tracking-tight text-foreground tabular-nums">
                  {data.settledCount}
                </span>
                <span className="mt-1 text-[13px] text-foreground">settled</span>
                <span className="text-[12px] text-graph-muted">
                  {data.settledCount > 0 ? "archived · searchable" : "nothing archived"}
                </span>
              </button>
            </div>
          </Frame>

          {/* Band 2: Focus Row — Actionable Tasks + Pinned & Recent Notes */}
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
            <div ref={tasksRef} className="min-w-0">
              <Frame
                title="tasks"
                meta={data.totalTaskCount > 0 ? `${data.doneTaskCount}/${data.totalTaskCount} · ${pct}%` : undefined}
                className="flex h-full flex-col p-6 pt-8"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-[1.5ch] text-[13px]">
                    <span className="tm-bar" aria-hidden="true">
                      <span className="tm-fill">{"█".repeat(filledProgress)}</span>
                      <span className="tm-rest">{"░".repeat(PROGRESS_TICKS - filledProgress)}</span>
                    </span>
                    <span className="text-graph-muted tabular-nums">
                      {data.totalTaskCount > 0 ? `${data.doneTaskCount} of ${data.totalTaskCount} done` : "no tasks"}
                    </span>
                  </div>
                  {taskTagFilter && (
                    <button
                      type="button"
                      onClick={() => setTaskTagFilter(null)}
                      className="text-[12px] text-graph-accent hover:underline"
                    >
                      #{taskTagFilter} ×
                    </button>
                  )}
                </div>

                {onQuickAddTask && (
                  <form onSubmit={submitQuickTask} className="tm-rule-t tm-rule-b mt-3 flex flex-col gap-2 py-2.5">
                    <input
                      type="text"
                      value={quickTaskText}
                      onChange={(e) => setQuickTaskText(e.target.value)}
                      placeholder="+ add task (@today #tag)..."
                      aria-label="Quick add task"
                      className="w-full min-w-0 bg-transparent text-[13px] text-foreground outline-none placeholder:text-graph-muted"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={(e) => setDuePickerAnchor(e.currentTarget.getBoundingClientRect())}
                          className="px-1.5 py-0.5 text-[12px] text-graph-muted transition-colors hover:bg-hover hover:text-graph-accent"
                          title={quickTaskDue ? `Due ${quickTaskDue}` : "Set due date"}
                        >
                          {quickTaskDue ? `@${formatDueDateLabel(quickTaskDue).toLowerCase()}` : "@due"}
                        </button>
                        {deskNotes.length > 0 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              setNotePickerAnchor((cur) => (cur ? null : rect));
                            }}
                            aria-expanded={Boolean(notePickerAnchor)}
                            aria-haspopup="listbox"
                            title={`Add task to: ${targetNoteLabel}`}
                            className="inline-flex max-w-[24ch] items-center gap-[0.6ch] px-1.5 py-0.5 text-[12px] text-graph-muted transition-colors hover:bg-hover hover:text-foreground"
                          >
                            <span className="text-graph-accent">→</span>
                            <span className="truncate">{targetNoteLabel}</span>
                            <span className="text-graph-frame">▾</span>
                          </button>
                        )}
                      </div>
                      <button
                        type="submit"
                        disabled={!quickTaskText.trim()}
                        className="px-2 py-0.5 text-[12px] text-graph-accent transition-colors hover:bg-hover disabled:opacity-35"
                      >
                        [+ add]
                      </button>
                    </div>
                  </form>
                )}

                {data.totalTaskCount > 0 && (
                  <div role="tablist" aria-label="Task filter" className="mt-3 flex flex-wrap items-center gap-[1ch] text-[12px]">
                    {taskTabs
                      .filter((t) => t.show)
                      .map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          role="tab"
                          aria-selected={activeTab === t.id}
                          onClick={() => {
                            setUserTab(t.id);
                            setShowAllTasks(false);
                          }}
                          className={cn(
                            "px-1.5 py-0.5 transition-colors tabular-nums",
                            activeTab === t.id
                              ? "text-graph-accent font-medium"
                              : t.urgent
                                ? "text-[var(--graph-danger)] hover:text-foreground"
                                : "text-graph-muted hover:text-foreground",
                          )}
                        >
                          [{t.label} {t.count}]
                        </button>
                      ))}
                  </div>
                )}

                <div className="mt-3 flex-1">
                  {data.totalTaskCount === 0 ? (
                    <p className="py-6 text-[13px] text-graph-muted">
                      Type <span className="text-foreground">[]</span> at the start of any line inside a note or capture above.
                    </p>
                  ) : shownTasks.length === 0 ? (
                    <p className="py-6 text-[13px] text-graph-muted">
                      {activeTab === "done" ? "No completed tasks yet." : "Nothing matching this filter."}
                    </p>
                  ) : (
                    <div className="divide-y divide-[var(--graph-faint)]">
                      {shownTasks.map((t) => (
                        <div key={`${t.note.id}:${t.itemId}`} className="flex items-center justify-between gap-3 py-2">
                          <button
                            type="button"
                            onClick={() => onToggleTask(t.note, t.itemId)}
                            aria-pressed={t.completed}
                            aria-label={`${t.completed ? "Uncheck" : "Complete"} task: ${plainTaskLabel(t.label, "untitled task")}`}
                            className="group/task flex min-w-0 flex-1 items-baseline gap-[1ch] text-left"
                          >
                            <span
                              aria-hidden="true"
                              className={cn(
                                "shrink-0 select-none transition-colors",
                                t.completed ? "text-graph-accent" : "text-graph-muted group-hover/task:text-graph-accent",
                              )}
                            >
                              {t.completed ? "[x]" : "[ ]"}
                            </span>
                            <span
                              className={cn(
                                "truncate text-[13.5px]",
                                t.completed ? "text-graph-muted line-through" : "text-foreground",
                              )}
                            >
                              {plainTaskLabel(t.label, "untitled task")}
                            </span>
                          </button>
                          <div className="flex shrink-0 items-center gap-[1ch]">
                            {!t.completed && t.dueDate && (
                              <span
                                className="tm-due-chip text-[11.5px]"
                                data-due-state={t.dueBucket}
                              >
                                {formatDueDateLabel(t.dueDate)}
                              </span>
                            )}
                            {t.tags.slice(0, 1).map((tag) => (
                              <button
                                key={tag}
                                type="button"
                                onClick={() => setTaskTagFilter((cur) => (cur === tag ? null : tag))}
                                className="text-[11.5px] text-graph-muted hover:text-graph-accent"
                              >
                                #{tag}
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() => onOpenNote(t.note)}
                              title="Open note"
                              className="max-w-[14ch] shrink-0 truncate px-1.5 py-0.5 text-[12px] text-graph-muted transition-colors hover:bg-hover hover:text-foreground"
                            >
                              {cleanText(t.note.title) || "untitled"}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {taskPool.length > 7 && (
                  <button
                    type="button"
                    onClick={() => setShowAllTasks((v) => !v)}
                    className="mt-3 self-start text-[12px] text-graph-muted transition-colors hover:text-graph-accent"
                  >
                    {showAllTasks ? "[ show fewer ]" : `[ show all ${taskPool.length} ]`}
                  </button>
                )}
              </Frame>
            </div>

            <div className="min-w-0">
              <Frame
                title="recent"
                meta={data.recentNotes.length > 0 ? `latest ${data.recentNotes.length}` : undefined}
                className="flex h-full flex-col p-6 pt-8"
              >
                {data.pinnedNotes.length > 0 && (
                  <div className="tm-rule-b mb-3 pb-3">
                    <div className="mb-1.5 flex items-center justify-between text-[11.5px] text-graph-muted">
                      <span>* pinned</span>
                      <span className="tabular-nums">{data.pinnedNotes.length}</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {data.pinnedNotes.slice(0, 6).map((note) => (
                        <button
                          key={note.id}
                          type="button"
                          onClick={() => onOpenNote(note)}
                          className="border border-[var(--graph-line)] px-2 py-0.5 text-[12px] text-foreground transition-colors hover:bg-hover"
                        >
                          {cleanText(note.title) || "untitled"}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {data.recentNotes.length === 0 ? (
                  <div className="flex flex-1 flex-col items-start justify-center gap-4 py-4">
                    <p className="text-[13px] text-graph-muted">No notes yet. Start with a quick scratchpad or checklist.</p>
                    <Btn onClick={onNewNote}>+ new note</Btn>
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--graph-faint)]">
                    {data.recentNotes.map((note) => {
                      const openCount = !note.is_settled ? (data.openTasksByNoteId[note.id] ?? 0) : 0;
                      return (
                        <button
                          key={note.id}
                          type="button"
                          onClick={() => onOpenNote(note)}
                          className="flex w-full items-center justify-between gap-3 py-2 text-left transition-colors hover:bg-hover"
                        >
                          <span className="min-w-0 flex-1 px-1">
                            <span className="flex items-center gap-[0.75ch] text-[13.5px] font-medium text-foreground">
                              {note.is_pinned && (
                                <span aria-label="Pinned" title="Pinned" className="shrink-0 text-graph-accent">
                                  *
                                </span>
                              )}
                              <span className="truncate">{cleanText(note.title) || "untitled"}</span>
                            </span>
                            <span className="mt-0.5 flex items-center gap-[1ch] truncate text-[12px] text-graph-muted">
                              <span>
                                {shelfMark(note.category)} {cleanText(note.category)}
                                {note.is_settled ? " · settled" : ""}
                              </span>
                            </span>
                          </span>
                          <span className="flex shrink-0 items-center gap-[1.5ch] pr-1">
                            {openCount > 0 && (
                              <span className="text-[11.5px] text-graph-accent tabular-nums">{openCount} open</span>
                            )}
                            <span className="text-[12px] text-graph-muted tabular-nums">
                              {relativeShort(note.last_edited)}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </Frame>
            </div>
          </div>

          {data.topTags.length > 0 && (
            <Frame title="tags" meta={`${data.topTags.length}`} className="px-6 py-4 pt-6">
              <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                {data.topTags.map((t) => (
                  <button
                    key={t.tag}
                    type="button"
                    onClick={() => onSelectTag?.(t.tag)}
                    className="border border-[var(--graph-line)] px-2 py-0.5 text-foreground transition-colors hover:bg-hover"
                  >
                    #{t.tag} <span className="text-graph-muted tabular-nums">{t.count}</span>
                  </button>
                ))}
              </div>
            </Frame>
          )}

          {/* Band 3: Insights Row — Shelves + Pace */}
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
            <div ref={shelvesRef} className="min-w-0">
              <Frame title="shelves" meta={`${data.activeShelfCount} active`} className="flex h-full flex-col p-6 pt-8">
                {data.rankedShelves.length === 0 ? (
                  <p className="py-6 text-[13px] text-graph-muted">Create a note to see how shelves fill up.</p>
                ) : (
                  <div className="space-y-1">
                    {data.rankedShelves.map((item) => {
                      const filled = Math.max(1, Math.round(item.share * RANK_TICKS));
                      return (
                        <button
                          key={item.shelf}
                          type="button"
                          onClick={() => onSelectShelf(item.shelf)}
                          className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 px-1.5 py-1.5 text-left transition-colors hover:bg-hover"
                        >
                          <span className="flex min-w-0 items-center gap-[1ch]">
                            <span className="shrink-0 text-graph-accent">{shelfMark(item.shelf)}</span>
                            <span className="truncate text-[13.5px] text-foreground">{cleanText(item.shelf)}</span>
                            {item.openTasks > 0 && (
                              <span className="shrink-0 text-[11.5px] text-graph-muted tabular-nums">
                                · {item.openTasks} open
                              </span>
                            )}
                          </span>
                          <span className="tm-bar hidden text-[12px] sm:inline" aria-hidden="true">
                            <span className="tm-fill">{"█".repeat(filled)}</span>
                            <span className="tm-rest">{"░".repeat(RANK_TICKS - filled)}</span>
                          </span>
                          <span className="shrink-0 text-[12px] text-graph-muted tabular-nums">
                            {item.count} ({item.pctOfDesk}%)
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </Frame>
            </div>

            <div className="min-w-0">
              <Frame
                title={cadenceMode === "tasks" ? "task pace" : "editing pace"}
                meta={
                  data.streakDays > 0
                    ? `${data.streakDays}d streak`
                    : cadenceMode === "tasks"
                      ? `${data.tasksCompletedThisWeek} done`
                      : formatWeekDelta(data.thisWeek, data.lastWeek)
                }
                className="flex h-full flex-col justify-between p-6 pt-8"
              >
                <div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex items-baseline gap-[1ch]">
                      <span className="text-3xl font-semibold leading-none tracking-tight text-graph-accent tabular-nums">
                        {cadenceMode === "tasks" ? data.tasksCompletedThisWeek : data.thisWeek}
                      </span>
                      <span className="text-[13px] text-graph-muted">
                        {cadenceMode === "tasks"
                          ? "tasks completed this week"
                          : data.usingPersistentActivity
                            ? "edit sessions this week"
                            : "notes edited this week"}
                      </span>
                    </div>
                    <span className="text-[12px] text-graph-muted tabular-nums">
                      {data.activeDaysThisWeek} of 7 active days
                    </span>
                  </div>

                  <div className="mt-6 flex h-24 items-end gap-1.5" role="group" aria-label="14-day pace">
                    {activePaceSeries.map((day, i) => {
                      const isThisWeek = i >= 7;
                      const heightPct = day.count > 0 ? Math.max(12, Math.round((day.count / paceMax) * 100)) : 4;
                      const tip = `${formatShortDate(day.date)} · ${day.count} ${cadenceMode === "tasks" ? "tasks" : "edits"}`;
                      return (
                        <button
                          key={day.date}
                          type="button"
                          title={tip}
                          aria-label={tip}
                          onMouseEnter={() => setHoveredPace(day)}
                          onMouseLeave={() => setHoveredPace(null)}
                          onFocus={() => setHoveredPace(day)}
                          onBlur={() => setHoveredPace(null)}
                          className="group/bar flex h-full flex-1 items-end pb-1"
                        >
                          <span
                            className="block w-full transition-opacity group-hover/bar:opacity-100"
                            style={{
                              height: `${heightPct}%`,
                              backgroundColor:
                                day.count === 0
                                  ? "var(--graph-faint)"
                                  : isThisWeek
                                    ? "var(--graph-accent)"
                                    : "var(--graph-muted)",
                              opacity: day.count === 0 ? 0.45 : isThisWeek ? 0.92 : 0.55,
                            }}
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="tm-rule-t mt-3 flex items-center justify-between gap-2 pt-2.5 text-[12px] text-graph-muted">
                  <span>
                    {hoveredPace
                      ? `${formatShortDate(hoveredPace.date)} · ${hoveredPace.count} ${cadenceMode === "tasks" ? "tasks" : "edits"}`
                      : "last 14 days → today"}
                  </span>
                  <span>{formatWeekDelta(data.thisWeek, data.lastWeek)}</span>
                </div>
              </Frame>
            </div>
          </div>

          {/* Band 4: Full-Width 22-Week Activity Heatmap */}
          <Frame
            title="activity history"
            meta={data.peakDay ? `peak ${data.peakDay.count} on ${formatShortDate(data.peakDay.date)}` : undefined}
            className="p-6 pt-8"
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-[12.5px] text-graph-muted">
                {data.usingPersistentActivity ? "Daily edit history" : "Latest edit per note"} ·{" "}
                {data.notesInWindow} across {data.activeDaysInWindow} active{" "}
                {data.activeDaysInWindow === 1 ? "day" : "days"}
              </p>
              <div role="tablist" aria-label="Activity metric" className="flex items-center gap-[1ch] text-[12px]">
                <button
                  type="button"
                  role="tab"
                  aria-selected={cadenceMode === "edits"}
                  onClick={() => setCadenceMode("edits")}
                  className={cn(
                    "px-1.5 py-0.5 transition-colors",
                    cadenceMode === "edits" ? "text-graph-accent font-medium" : "text-graph-muted hover:text-foreground",
                  )}
                >
                  [edits]
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={cadenceMode === "tasks"}
                  onClick={() => setCadenceMode("tasks")}
                  className={cn(
                    "px-1.5 py-0.5 transition-colors",
                    cadenceMode === "tasks" ? "text-graph-accent font-medium" : "text-graph-muted hover:text-foreground",
                  )}
                >
                  [tasks]
                </button>
              </div>
            </div>

            <div className="overflow-x-auto pb-1">
              <div className="flex w-full flex-col gap-1 pr-[2ch]" style={{ minWidth: `max(100%, ${weeks.length + 4}ch)` }}>
                <div className="flex h-[1.25em] w-full text-[12px] text-graph-muted">
                  <span className="w-[2ch] shrink-0" />
                  {weeks.map((_, col) => (
                    <span key={col} className="relative min-w-[1ch] flex-1">
                      {monthByCol.get(col) && (
                        <span className="absolute bottom-0 left-0 whitespace-nowrap">{monthByCol.get(col)}</span>
                      )}
                    </span>
                  ))}
                </div>

                <div className="flex w-full">
                  <div className="flex w-[2ch] shrink-0 flex-col text-[12px] text-graph-muted">
                    {[0, 1, 2, 3, 4, 5, 6].map((row) => {
                      const hit = WEEKDAY_LABELS.find((w) => w.row === row);
                      return (
                        <span key={row} className="flex h-[1.2em] items-center">
                          {hit?.label ?? ""}
                        </span>
                      );
                    })}
                  </div>
                  <div className="flex flex-1">
                    {weeks.map((week, col) => (
                      <div key={col} className="flex min-w-[1ch] flex-1 flex-col">
                        {week.map((cell) => {
                          const lvl = cell.inRange ? activityLevel(cell.count, activeMax) : 0;
                          const unit = cadenceMode === "tasks" ? "tasks" : "edits";
                          const tip = cell.inRange ? `${formatShortDate(cell.date)} · ${cell.count} ${unit}` : undefined;
                          return (
                            <span
                              key={cell.date}
                              title={tip}
                              aria-label={tip}
                              onMouseEnter={
                                cell.inRange ? () => setHoveredCell({ date: cell.date, count: cell.count }) : undefined
                              }
                              onMouseLeave={cell.inRange ? () => setHoveredCell(null) : undefined}
                              className={cn(
                                "flex h-[1.2em] w-full items-center justify-center leading-none select-none transition-colors",
                                cell.inRange ? HEATMAP_TONES[lvl] : "text-transparent",
                                cell.inRange && "hover:bg-hover",
                              )}
                            >
                              {HEATMAP_GLYPHS[lvl]}
                            </span>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="tm-rule-t mt-4 flex flex-wrap items-center justify-between gap-3 pt-3 text-[12px] text-graph-muted">
              <span>
                {hoveredCell
                  ? `${hoveredCell.date} · ${hoveredCell.count} ${cadenceMode === "tasks" ? "tasks completed" : "edits"}`
                  : "hover a day for details"}
              </span>
              <span className="flex items-center gap-[1ch]">
                <span>less</span>
                <span aria-hidden="true" className="flex select-none">
                  {HEATMAP_GLYPHS.map((g, i) => (
                    <span key={g} className={cn("w-[1.25ch] text-center", HEATMAP_TONES[i as 0 | 1 | 2 | 3 | 4])}>
                      {g}
                    </span>
                  ))}
                </span>
                <span>more</span>
              </span>
            </div>
          </Frame>

          {/* Workspace Hygiene strip */}
          {hasHygieneItems && (
            <Frame title="workspace hygiene" className="px-6 py-4 pt-6">
              <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
                {onOpenTrash && (
                  <button
                    type="button"
                    onClick={onOpenTrash}
                    className="border border-[var(--graph-line)] px-2.5 py-0.5 text-foreground hover:bg-hover"
                  >
                    trash ({data.hygiene.trashCount})
                  </button>
                )}
                {data.hygiene.untitledEmptyNotes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setHygieneExpand((v) => (v === "empty" ? null : "empty"))}
                    className="border border-[var(--graph-line)] px-2.5 py-0.5 text-graph-muted hover:text-foreground"
                  >
                    untitled empty ({data.hygiene.untitledEmptyNotes.length})
                  </button>
                )}
                {data.hygiene.staleDraftNotes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setHygieneExpand((v) => (v === "stale" ? null : "stale"))}
                    className="border border-[var(--graph-line)] px-2.5 py-0.5 text-graph-muted hover:text-foreground"
                  >
                    untouched &gt;30d ({data.hygiene.staleDraftNotes.length})
                  </button>
                )}
              </div>

              {hygieneExpand === "empty" && data.hygiene.untitledEmptyNotes.length > 0 && (
                <div className="tm-rule-t mt-3 divide-y divide-[var(--graph-faint)] pt-2 text-[12.5px]">
                  {data.hygiene.untitledEmptyNotes.slice(0, 6).map((note) => (
                    <div key={note.id} className="flex items-center justify-between py-1.5">
                      <span className="text-graph-muted">
                        untitled on {cleanText(note.category)} · {relativeShort(note.last_edited)}
                      </span>
                      <div className="flex items-center gap-3">
                        <button type="button" onClick={() => onOpenNote(note)} className="hover:text-graph-accent">
                          open
                        </button>
                        {onDeleteNote && (
                          <button
                            type="button"
                            onClick={() => onDeleteNote(note)}
                            className="text-[var(--graph-danger)] hover:underline"
                          >
                            delete
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {hygieneExpand === "stale" && data.hygiene.staleDraftNotes.length > 0 && (
                <div className="tm-rule-t mt-3 divide-y divide-[var(--graph-faint)] pt-2 text-[12.5px]">
                  {data.hygiene.staleDraftNotes.slice(0, 8).map((note) => (
                    <div key={note.id} className="flex items-center justify-between py-1.5">
                      <span className="truncate text-graph-muted">
                        {cleanText(note.title) || "untitled"} · {cleanText(note.category)} · {relativeShort(note.last_edited)}
                      </span>
                      <div className="flex shrink-0 items-center gap-3">
                        <button type="button" onClick={() => onOpenNote(note)} className="hover:text-graph-accent">
                          open
                        </button>
                        {onSettleNote && !note.source_path && (
                          <button type="button" onClick={() => onSettleNote(note)} className="hover:text-graph-accent">
                            settle
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Frame>
          )}
        </div>
      </div>

      {duePickerAnchor && (
        <DueDatePicker
          anchor={duePickerAnchor}
          value={quickTaskDue}
          onSelect={setQuickTaskDue}
          onClose={() => setDuePickerAnchor(null)}
        />
      )}
      {notePickerAnchor && (
        <Menu
          at={notePickerAnchor}
          title="target note"
          width={260}
          activeKey={quickTaskTargetId || "__quick__"}
          items={targetNoteItems}
          onClose={() => setNotePickerAnchor(null)}
        />
      )}
    </div>
  );
}
