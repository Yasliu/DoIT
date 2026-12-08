import { useMemo, useRef, useState } from "react";
import type { ActivityLog, NoteItem } from "../../api/tauriBridge";
import { useKeptIds } from "../../hooks/useKeptIds";
import { ShelfIcon } from "../ui/ShelfIcon";
import { formatDueDateLabel } from "../../lib/taskDates";
import { cleanText, relativeShort } from "../../lib/text";
import { computeWorkspaceOverview, formatShortDate, plainTaskLabel, type ActivityDay } from "../../lib/workspaceOverview";
import { cn } from "@/lib/utils";
import { Btn, DueDatePicker, Frame, Menu, Typed, type MenuItem } from "../ui";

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

/** Open tasks by when they are due, each with its own glyph so the bar reads without colour. */
const DUE_GROUPS = [
  { id: "overdue", glyph: "█", label: "overdue", tone: "text-[var(--graph-danger)]" },
  { id: "today", glyph: "▓", label: "today", tone: "text-graph-accent" },
  { id: "upcoming", glyph: "▒", label: "next 7 days", tone: "text-foreground" },
  { id: "open", glyph: "░", label: "later or no date", tone: "text-graph-muted" },
] as const;
/** Enough glyphs to fill the widest frame; each group clips its run to its share. */
const DUE_FILL = 160;

const WEEKDAY_INITIALS = ["s", "m", "t", "w", "t", "f", "s"];

function weekdayInitial(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return WEEKDAY_INITIALS[new Date(y, m - 1, d).getDay()];
}

interface Series {
  label: string;
  /** "edits", "tasks done": the noun after a count, for tooltips and the summary. */
  unit: string;
  days: ActivityDay[];
}

/**
 * The last 14 days as rows of bars (each against its own busiest day) under weekday letters, today last and marked, the two
 * weeks split by a rule. Each row ends with its total for the last 7 days and the change from the
 * 7 before, so the numbers that matter are written out instead of left to the bars.
 */
function FourteenDays({ series }: { series: Series[] }) {
  const days = series[0].days;
  const summary = series
    .map((s) => {
      const now = s.days.slice(-7).reduce((a, d) => a + d.count, 0);
      const before = s.days.slice(0, -7).reduce((a, d) => a + d.count, 0);
      const delta = now - before;
      return `${s.unit}: ${now} in the last 7 days, ${delta === 0 ? "the same as" : `${Math.abs(delta)} ${delta > 0 ? "more than" : "fewer than"}`} the 7 before`;
    })
    .join("; ");

  return (
    <div>
      <p className="sr-only">{summary}.</p>
      <div
        aria-hidden="true"
        className="grid items-end gap-y-1 text-[13px]"
        style={{ gridTemplateColumns: `minmax(11ch, auto) repeat(${days.length}, minmax(2ch, 1fr)) minmax(12ch, auto)` }}
      >
        <span />
        {days.map((day, i) => (
          <span
            key={day.date}
            className={cn(
              "text-center text-[11.5px] text-graph-muted",
              i === 7 && "border-l border-dashed border-[var(--graph-faint)]",
              i === days.length - 1 && "font-semibold text-graph-accent",
            )}
          >
            {i === days.length - 1 ? "▾" : weekdayInitial(day.date)}
          </span>
        ))}
        <span className="pl-[2ch] text-right text-[11.5px] text-graph-muted">7 days</span>

        {series.map((s) => {
          const max = Math.max(1, ...s.days.map((d) => d.count));
          const now = s.days.slice(-7).reduce((a, d) => a + d.count, 0);
          const delta = now - s.days.slice(0, -7).reduce((a, d) => a + d.count, 0);
          return (
            <div key={s.label} className="contents">
              <span className="truncate pr-[2ch] text-graph-muted">{s.label}</span>
              {s.days.map((day, i) => (
                <span
                  key={day.date}
                  title={`${formatShortDate(day.date)} · ${day.count} ${s.unit}`}
                  className={cn("flex h-7 items-end justify-center", i === 7 && "border-l border-dashed border-[var(--graph-faint)]")}
                >
                  <span
                    className="block w-[1.25ch]"
                    style={{
                      height: day.count > 0 ? `${Math.max(12, Math.round((day.count / max) * 100))}%` : 1,
                      backgroundColor: day.count === 0 ? "var(--graph-faint)" : i >= 7 ? "var(--graph-accent)" : "var(--graph-muted)",
                    }}
                  />
                </span>
              ))}
              <span className="whitespace-nowrap pl-[2ch] text-right tabular-nums">
                <span className="font-semibold text-foreground">{now}</span>
                <span className="ml-[1ch] text-[11.5px] text-graph-muted">
                  {delta === 0 ? "=" : `${delta > 0 ? "+" : "−"}${Math.abs(delta)}`}
                </span>
              </span>
            </div>
          );
        })}
      </div>
      <p className="tm-rule-t mt-4 pt-2.5 text-[12px] text-graph-muted">
        <span className="text-graph-accent">▾</span> today · totals: the last 7 days, then the change from the 7 before
      </p>
    </div>
  );
}

/**
 * What needs doing, what was touched last, and how the last two weeks went: open tasks by due
 * date (each count a filter for the list below), the task list with quick capture, recent notes,
 * a 14-day view of edits and finished tasks, and notes worth cleaning up.
 */
export function Overview({
  notes,
  shelves,
  activityLog = null,
  trashCount = 0,
  onOpenNote,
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

  const [userTab, setUserTab] = useState<TaskTab | null>(null);
  const [taskTagFilter, setTaskTagFilter] = useState<string | null>(null);
  const [showAllTasks, setShowAllTasks] = useState(false);

  const [quickTaskText, setQuickTaskText] = useState("");
  const [quickTaskTargetId, setQuickTaskTargetId] = useState("");
  const [quickTaskDue, setQuickTaskDue] = useState<string | null>(null);
  const [duePickerAnchor, setDuePickerAnchor] = useState<DOMRect | null>(null);
  const [notePickerAnchor, setNotePickerAnchor] = useState<DOMRect | null>(null);
  const [hygieneExpand, setHygieneExpand] = useState<"empty" | "stale" | null>(null);

  const tasksRef = useRef<HTMLDivElement | null>(null);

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

  const submitQuickTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickTaskText.trim() || !onQuickAddTask) return;
    onQuickAddTask(quickTaskText, quickTaskTargetId || null, quickTaskDue);
    setQuickTaskText("");
    setQuickTaskDue(null);
  };

  const taskTabs: Array<{ id: TaskTab; label: string; count: number; urgent?: boolean; show: boolean }> = [
    { id: "overdue", label: "overdue", count: data.overdueTaskCount, urgent: true, show: data.overdueTaskCount > 0 },
    { id: "today", label: "today", count: data.todayTaskCount, show: data.todayTaskCount > 0 },
    { id: "upcoming", label: "upcoming", count: data.upcomingTaskCount, show: data.upcomingTaskCount > 0 },
    { id: "open", label: "open", count: data.openTaskCount, show: true },
    { id: "done", label: "done", count: data.doneTaskCount, show: true },
  ];
  const keptTabs = useKeptIds(taskTabs.filter((t) => t.show).map((t) => t.id));

  const laterCount = Math.max(0, data.openTaskCount - data.overdueTaskCount - data.todayTaskCount - data.upcomingTaskCount);
  const dueCounts = [data.overdueTaskCount, data.todayTaskCount, data.upcomingTaskCount, laterCount];

  const showTasks = (tab: TaskTab) => {
    setUserTab(tab);
    setShowAllTasks(false);
    tasksRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const hasHygieneItems =
    data.hygiene.trashCount > 0 ||
    data.hygiene.untitledEmptyNotes.length > 0 ||
    data.hygiene.staleDraftNotes.length > 0;

  return (
    <div className="tm-scroll h-full overflow-y-auto" style={{ scrollbarGutter: "stable", contain: "layout paint", overscrollBehaviorY: "contain" }}>
      <div data-slot="canvas-stage" className="mx-auto w-full max-w-[1180px] px-12 pb-32 pt-12">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-[24px] font-semibold leading-tight">Overview</h1>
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
          <Frame
            title="due"
            meta={`${data.openTaskCount} open ${data.openTaskCount === 1 ? "task" : "tasks"}`}
            className="p-6 pt-8"
          >
            {data.openTaskCount === 0 ? (
              <p className="text-[13px] text-graph-muted">
                {data.totalTaskCount === 0 ? (
                  <>
                    No tasks yet. Type <span className="text-foreground">[]</span> at the start of a line in a note, or add one below.
                  </>
                ) : (
                  "Every task is done."
                )}
              </p>
            ) : (
              <>
                {/* Full width, each group as wide as its share of the open tasks (never under one glyph). */}
                <div aria-hidden="true" className="flex w-full select-none text-[13px] leading-none">
                  {DUE_GROUPS.map((group, i) =>
                    dueCounts[i] > 0 ? (
                      <span
                        key={group.id}
                        className={cn("min-w-[1ch] overflow-hidden whitespace-nowrap", group.tone)}
                        style={{ flex: `${dueCounts[i]} 1 0` }}
                      >
                        {group.glyph.repeat(DUE_FILL)}
                      </span>
                    ) : null,
                  )}
                </div>
                <div className="mt-4 flex flex-wrap gap-x-[4ch] gap-y-2 text-[13px]">
                  {DUE_GROUPS.map((group, i) => (
                    <button
                      key={group.id}
                      type="button"
                      onClick={() => showTasks(group.id)}
                      disabled={dueCounts[i] === 0}
                      className="flex items-baseline gap-[1ch] px-1 py-0.5 text-left transition-colors enabled:hover:bg-hover disabled:opacity-45"
                    >
                      <span aria-hidden="true" className={group.tone}>
                        {group.glyph}
                      </span>
                      <span className="font-semibold tabular-nums text-foreground">{dueCounts[i]}</span>
                      <span className="text-graph-muted">{group.label}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </Frame>

          <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
            <div ref={tasksRef} className="min-w-0">
              <Frame
                title="tasks"
                meta={taskTagFilter ? undefined : data.totalTaskCount > 0 ? `${data.doneTaskCount} of ${data.totalTaskCount} done` : undefined}
                className="flex h-full flex-col p-6 pt-8"
              >
                {taskTagFilter && (
                  <button
                    type="button"
                    onClick={() => setTaskTagFilter(null)}
                    className="mb-2 self-start text-[12px] text-graph-accent hover:underline"
                  >
                    #{taskTagFilter} ×
                  </button>
                )}

                {onQuickAddTask && (
                  <form onSubmit={submitQuickTask} className="tm-rule-b flex flex-col gap-2 pb-2.5">
                    <input
                      type="text"
                      value={quickTaskText}
                      onChange={(e) => setQuickTaskText(e.target.value)}
                      placeholder="+ add task (@today #tag !high)..."
                      aria-label="Quick add task"
                      className="w-full min-w-0 bg-transparent text-[13px] text-foreground outline-none placeholder:text-graph-muted"
                    />
                    {/* One line: a longer note name truncates instead of wrapping and pushing the list down. */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <button
                          type="button"
                          onClick={(e) => setDuePickerAnchor(e.currentTarget.getBoundingClientRect())}
                          // As wide as "@mon, may 24" (the widest date label this year) from the start, so
                          // picking a date doesn't push the note picker.
                          className="min-w-[calc(12ch+0.75rem)] shrink-0 px-1.5 py-0.5 text-left text-[12px] text-graph-muted transition-colors hover:bg-hover hover:text-graph-accent"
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
                            className="inline-flex min-w-0 max-w-[24ch] items-center gap-[0.6ch] px-1.5 py-0.5 text-[12px] text-graph-muted transition-colors hover:bg-hover hover:text-foreground"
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
                        className="shrink-0 px-2 py-0.5 text-[12px] text-graph-accent transition-colors hover:bg-hover disabled:opacity-35"
                      >
                        [+ add]
                      </button>
                    </div>
                  </form>
                )}

                {data.totalTaskCount > 0 && (
                  <div role="tablist" aria-label="Task filter" className="mt-3 flex items-center gap-[1ch] overflow-x-auto text-[12px] [scrollbar-width:thin]">
                    {taskTabs
                      .filter((t) => keptTabs.has(t.id))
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
                            "shrink-0 whitespace-nowrap px-1.5 py-0.5 transition-colors tabular-nums",
                            activeTab === t.id
                              ? "text-graph-accent font-medium"
                              : t.urgent && t.count > 0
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
                  {data.totalTaskCount === 0 ? null : shownTasks.length === 0 ? (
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
                              className={cn("truncate text-[13.5px]", t.completed ? "text-graph-muted line-through" : "text-foreground")}
                              title={plainTaskLabel(t.label, "untitled task")}
                            >
                              {plainTaskLabel(t.label, "untitled task")}
                            </span>
                          </button>
                          {/* Never wider than the task beside it: a long tag or note title truncates instead. */}
                          <div className="flex min-w-0 max-w-[55%] items-center justify-end gap-[1ch]">
                            {!t.completed && t.priority !== "normal" && (
                              <span className="tm-prio-chip shrink-0 text-[11.5px]" data-prio={t.priority}>
                                {t.priority}
                              </span>
                            )}
                            {!t.completed && t.dueDate && (
                              <span className="tm-due-chip shrink-0 text-[11.5px]" data-due-state={t.dueBucket}>
                                {formatDueDateLabel(t.dueDate)}
                              </span>
                            )}
                            {t.tags.slice(0, 1).map((tag) => (
                              <button
                                key={tag}
                                type="button"
                                onClick={() => setTaskTagFilter((cur) => (cur === tag ? null : tag))}
                                title={`#${tag}`}
                                className="min-w-0 max-w-[14ch] truncate text-[11.5px] text-graph-muted hover:text-graph-accent"
                              >
                                #{tag}
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() => onOpenNote(t.note)}
                              title={cleanText(t.note.title) || "untitled"}
                              className="min-w-0 max-w-[14ch] truncate px-1.5 py-0.5 text-[12px] text-graph-muted transition-colors hover:bg-hover hover:text-foreground"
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
              <Frame title="recent" className="flex h-full flex-col p-6 pt-8">
                {data.pinnedNotes.length > 0 && (
                  <div className="tm-rule-b mb-3 pb-3">
                    <div className="mb-1.5 text-[11.5px] text-graph-muted">* pinned</div>
                    <div className="flex flex-wrap gap-1.5">
                      {data.pinnedNotes.slice(0, 6).map((note) => (
                        <button
                          key={note.id}
                          type="button"
                          onClick={() => onOpenNote(note)}
                          className="max-w-full truncate border border-[var(--graph-line)] px-2 py-0.5 text-[12px] text-foreground transition-colors hover:bg-hover"
                        >
                          {cleanText(note.title) || "untitled"}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {data.recentNotes.length === 0 ? (
                  <div className="flex flex-1 flex-col items-start justify-center gap-4 py-4">
                    <p className="text-[13px] text-graph-muted">
                      <Typed text="No notes yet." />
                    </p>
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
                            <span className="mt-0.5 block truncate text-[12px] text-graph-muted">
                              <ShelfIcon shelf={note.category} /> {cleanText(note.category)}
                              {note.is_settled ? " · settled" : ""}
                            </span>
                          </span>
                          <span className="flex shrink-0 items-center gap-[1.5ch] pr-1">
                            {openCount > 0 && <span className="text-[11.5px] text-graph-accent tabular-nums">{openCount} open</span>}
                            <span className="text-[12px] text-graph-muted tabular-nums">{relativeShort(note.last_edited)}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </Frame>
            </div>
          </div>

          <Frame title="last 14 days" className="p-6 pt-8">
            <FourteenDays
              series={[
                { label: "edits", unit: data.usingPersistentActivity ? "edits" : "notes edited", days: data.lastTwoWeekDays },
                { label: "tasks done", unit: "tasks done", days: data.lastTwoWeekTaskDays },
              ]}
            />
          </Frame>

          {hasHygieneItems && (
            <Frame title="clean up" className="px-6 py-4 pt-6">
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
                    aria-expanded={hygieneExpand === "empty"}
                    className="border border-[var(--graph-line)] px-2.5 py-0.5 text-graph-muted hover:text-foreground"
                  >
                    untitled empty ({data.hygiene.untitledEmptyNotes.length})
                  </button>
                )}
                {data.hygiene.staleDraftNotes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setHygieneExpand((v) => (v === "stale" ? null : "stale"))}
                    aria-expanded={hygieneExpand === "stale"}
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
                          <button type="button" onClick={() => onDeleteNote(note)} className="text-[var(--graph-danger)] hover:underline">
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
