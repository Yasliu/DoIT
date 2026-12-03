import { useMemo, useRef, useState } from "react";
import type { NoteItem } from "../../api/tauriBridge";
import { shelfMark } from "../../lib/shelfMarks";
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
import { Btn, Frame } from "../ui";

interface OverviewProps {
  notes: NoteItem[];
  shelves: string[];
  onOpenNote: (note: NoteItem) => void;
  onSelectShelf: (shelf: string | null) => void;
  onOpenSettled: () => void;
  onToggleTask: (note: NoteItem, itemId: string) => void;
  onNewNote: () => void;
}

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
 * summary counters, actionable task & recent lists, shelf load, pace, and edit cadence.
 */
export function Overview({
  notes,
  shelves,
  onOpenNote,
  onSelectShelf,
  onOpenSettled,
  onToggleTask,
  onNewNote,
}: OverviewProps) {
  const data = useMemo(() => computeWorkspaceOverview(notes, shelves), [notes, shelves]);
  const weeks = useMemo(() => buildActivityWeeks(data.days, 1), [data.days]);
  const months = useMemo(() => activityMonthHeaders(weeks), [weeks]);
  const monthByCol = useMemo(() => new Map(months.map((m) => [m.col, m.label])), [months]);

  const [userTab, setUserTab] = useState<"open" | "done" | null>(null);
  const [showAllTasks, setShowAllTasks] = useState(false);
  const [hoveredPace, setHoveredPace] = useState<ActivityDay | null>(null);
  const [hoveredCell, setHoveredCell] = useState<{ date: string; count: number } | null>(null);

  const tasksRef = useRef<HTMLDivElement | null>(null);
  const shelvesRef = useRef<HTMLDivElement | null>(null);

  const pct = Math.round(data.completionRatio * 100);
  const filledProgress = Math.round(data.completionRatio * PROGRESS_TICKS);
  const activeTab = userTab ?? (data.openTaskCount === 0 && data.doneTaskCount > 0 ? "done" : "open");
  const taskPool = activeTab === "open" ? data.allOpenTasks : data.allClosedTasks;
  const shownTasks = showAllTasks ? taskPool : taskPool.slice(0, 7);
  const paceMax = Math.max(1, ...data.lastTwoWeekDays.map((d) => d.count));

  const subtitle =
    data.deskCount > 0 || data.settledCount > 0
      ? `${data.deskCount} ${data.deskCount === 1 ? "note" : "notes"} across ${data.activeShelfCount} ${data.activeShelfCount === 1 ? "shelf" : "shelves"} · ${data.openTaskCount} open ${data.openTaskCount === 1 ? "task" : "tasks"}`
      : "create your first note to populate the workspace overview";

  return (
    <div className="h-full overflow-y-auto" style={{ scrollbarGutter: "stable" }}>
      <div className="mx-auto w-full max-w-[1180px] px-12 pb-32 pt-12">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-[24px] font-semibold leading-tight">Overview</h1>
            <p className="mt-1 text-[13px] text-graph-muted">{subtitle}</p>
          </div>
          <Btn variant="primary" onClick={onNewNote} title="New note (Ctrl+N)">
            + new note
          </Btn>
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
                  {data.totalTaskCount > 0 ? `${pct}% done` : "type [] in a note"}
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

          {/* Band 2: Focus Row — Actionable Tasks + Recent Notes */}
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

                  {data.totalTaskCount > 0 && (
                    <div role="tablist" aria-label="Task filter" className="flex items-center gap-[1ch] text-[12px]">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === "open"}
                        onClick={() => {
                          setUserTab("open");
                          setShowAllTasks(false);
                        }}
                        className={cn(
                          "px-1.5 py-0.5 transition-colors",
                          activeTab === "open" ? "text-graph-accent font-medium" : "text-graph-muted hover:text-foreground",
                        )}
                      >
                        [open {data.openTaskCount}]
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === "done"}
                        onClick={() => {
                          setUserTab("done");
                          setShowAllTasks(false);
                        }}
                        className={cn(
                          "px-1.5 py-0.5 transition-colors",
                          activeTab === "done" ? "text-graph-accent font-medium" : "text-graph-muted hover:text-foreground",
                        )}
                      >
                        [done {data.doneTaskCount}]
                      </button>
                    </div>
                  )}
                </div>

                <div className="mt-4 flex-1">
                  {data.totalTaskCount === 0 ? (
                    <p className="py-6 text-[13px] text-graph-muted">
                      Type <span className="text-foreground">[]</span> at the start of any line inside a note to track tasks here.
                    </p>
                  ) : shownTasks.length === 0 ? (
                    <p className="py-6 text-[13px] text-graph-muted">
                      {activeTab === "open" ? "All open tasks are completed." : "No completed tasks yet."}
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
                          <button
                            type="button"
                            onClick={() => onOpenNote(t.note)}
                            title="Open note"
                            className="max-w-[16ch] shrink-0 truncate px-1.5 py-0.5 text-[12px] text-graph-muted transition-colors hover:bg-hover hover:text-foreground"
                          >
                            {cleanText(t.note.title) || "untitled"}
                          </button>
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

          {/* Band 3: Insights Row — Shelves + Editing Pace */}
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
                title="editing pace"
                meta={formatWeekDelta(data.thisWeek, data.lastWeek)}
                className="flex h-full flex-col justify-between p-6 pt-8"
              >
                <div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex items-baseline gap-[1ch]">
                      <span className="text-3xl font-semibold leading-none tracking-tight text-graph-accent tabular-nums">
                        {data.thisWeek}
                      </span>
                      <span className="text-[13px] text-graph-muted">notes edited this week</span>
                    </div>
                    <span className="text-[12px] text-graph-muted tabular-nums">
                      {data.activeDaysThisWeek} of 7 active days
                    </span>
                  </div>

                  {/* 14-day interactive daily bars: first 7 = last week, last 7 = this week */}
                  <div className="mt-6 flex h-24 items-end gap-1.5" role="group" aria-label="14-day editing pace">
                    {data.lastTwoWeekDays.map((day, i) => {
                      const isThisWeek = i >= 7;
                      const heightPct = day.count > 0 ? Math.max(12, Math.round((day.count / paceMax) * 100)) : 4;
                      const tip = `${formatShortDate(day.date)} · ${day.count} ${day.count === 1 ? "note" : "notes"}`;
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
                      ? `${formatShortDate(hoveredPace.date)} · ${hoveredPace.count} ${hoveredPace.count === 1 ? "note" : "notes"}`
                      : "last 14 days → today"}
                  </span>
                  <span>{formatWeekDelta(data.thisWeek, data.lastWeek)}</span>
                </div>
              </Frame>
            </div>
          </div>

          {/* Band 4: Full-Width 22-Week Edit Activity Heatmap */}
          <Frame
            title="edit activity"
            meta={data.peakDay ? `peak ${data.peakDay.count} on ${formatShortDate(data.peakDay.date)}` : undefined}
            className="p-6 pt-8"
          >
            <p className="mb-4 text-[12.5px] text-graph-muted">
              Latest edit per note · {data.notesInWindow} {data.notesInWindow === 1 ? "note" : "notes"} across{" "}
              {data.activeDaysInWindow} active {data.activeDaysInWindow === 1 ? "day" : "days"}
            </p>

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
                          const lvl = cell.inRange ? activityLevel(cell.count, data.maxDayCount) : 0;
                          const tip = cell.inRange
                            ? `${formatShortDate(cell.date)} · ${cell.count} ${cell.count === 1 ? "note" : "notes"}`
                            : undefined;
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
                  ? `${hoveredCell.date} · ${hoveredCell.count} ${hoveredCell.count === 1 ? "note" : "notes"}`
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
        </div>
      </div>
    </div>
  );
}
