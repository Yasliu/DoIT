import { useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronRight, FileText, Pin, Plus } from "lucide-react";
import type { NoteItem } from "../api/tauriBridge";
import { CATEGORY_ICONS, getCategoryIconName } from "../lib/categoryIcons";
import { cleanText, cx, relativeShort } from "../lib/text";
import {
  activityLevel,
  activityMonthHeaders,
  buildActivityWeeks,
  computeWorkspaceOverview,
  formatShortDate,
  formatWeekDelta,
  type ActivityDay,
} from "../lib/workspaceOverview";

interface OverviewPanelProps {
  notes: NoteItem[];
  shelves: string[];
  onBack: () => void;
  onOpenNote: (note: NoteItem) => void;
  onSelectShelf: (shelf: string | null) => void;
  onOpenSettled?: () => void;
  onToggleTask: (note: NoteItem, itemId: string) => void;
  onNewNote: () => void;
}

const WEEKDAY_LABELS = [
  { row: 0, label: "Mon" },
  { row: 2, label: "Wed" },
  { row: 4, label: "Fri" },
];

function ShelfGlyph({ shelf }: { shelf: string }) {
  const name = getCategoryIconName(shelf);
  const Icon = name && name !== "dot" ? CATEGORY_ICONS[name] : null;
  if (Icon) return <Icon size={14} className="shrink-0" />;
  return <span className="size-1.5 shrink-0 rounded-full bg-current opacity-80" />;
}

/** Workspace analytics dashboard for the Default (Modern and Classic) themes. */
export function OverviewPanel({
  notes,
  shelves,
  onBack,
  onOpenNote,
  onSelectShelf,
  onOpenSettled,
  onToggleTask,
  onNewNote,
}: OverviewPanelProps) {
  const data = useMemo(() => computeWorkspaceOverview(notes, shelves), [notes, shelves]);
  const weeks = useMemo(() => buildActivityWeeks(data.days, 1), [data.days]);
  const months = useMemo(() => activityMonthHeaders(weeks), [weeks]);
  const monthByCol = useMemo(() => new Map(months.map((m) => [m.col, m.label])), [months]);

  const [userTab, setUserTab] = useState<"open" | "done" | null>(null);
  const [showAllTasks, setShowAllTasks] = useState(false);
  const [hoveredPace, setHoveredPace] = useState<ActivityDay | null>(null);
  const [hoveredCell, setHoveredCell] = useState<{ date: string; count: number } | null>(null);

  const tasksRef = useRef<HTMLElement | null>(null);
  const shelvesRef = useRef<HTMLElement | null>(null);

  const pct = Math.round(data.completionRatio * 100);
  const activeTab = userTab ?? (data.openTaskCount === 0 && data.doneTaskCount > 0 ? "done" : "open");
  const taskPool = activeTab === "open" ? data.allOpenTasks : data.allClosedTasks;
  const shownTasks = showAllTasks ? taskPool : taskPool.slice(0, 7);
  const paceMax = Math.max(1, ...data.lastTwoWeekDays.map((d) => d.count));

  const headerMeta =
    data.deskCount > 0 || data.settledCount > 0
      ? `${data.deskCount} ${data.deskCount === 1 ? "note" : "notes"} · ${data.openTaskCount} open ${data.openTaskCount === 1 ? "task" : "tasks"}`
      : null;

  return (
    <div className="ui-overview mx-auto w-full max-w-[960px] px-6 pb-24">
      <header className="ui-page-header ui-overview-header sticky top-0 z-20 -mx-6 flex h-14 items-center gap-2 px-6">
        <button type="button" onClick={onBack} className="ghost -ml-2" aria-label="Back to notes">
          <ArrowLeft size={16} />
          Notes
        </button>
        <h1 className="text-[15px] font-semibold text-ink-1">Overview</h1>
        {headerMeta && <span className="hidden text-[12px] text-ink-3 sm:inline">· {headerMeta}</span>}
        <button
          type="button"
          onClick={onNewNote}
          className="btn ml-auto"
          data-variant="primary"
          title="New note (Ctrl+N)"
        >
          <Plus size={14} strokeWidth={2} />
          New note
        </button>
      </header>

      <div className="space-y-4 pt-2">
        {/* Band 1: 4 Interactive KPI cards */}
        <section aria-label="Workspace summary" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <button
            type="button"
            onClick={() => onSelectShelf(null)}
            className="ui-overview-stat"
            data-accent="true"
            data-interactive="true"
          >
            <span className="ui-overview-stat-value tabular-nums">{data.deskCount}</span>
            <span className="ui-overview-stat-label">Notes</span>
            <span className="ui-overview-stat-hint">
              {data.pinnedCount > 0 ? `${data.pinnedCount} pinned` : `${data.thisWeek} edited this week`}
            </span>
          </button>

          <button
            type="button"
            onClick={() => tasksRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })}
            className="ui-overview-stat"
            data-interactive="true"
          >
            <span className="ui-overview-stat-value tabular-nums">{data.openTaskCount}</span>
            <span className="ui-overview-stat-label">Open tasks</span>
            <span className="ui-overview-stat-hint">
              {data.totalTaskCount > 0 ? `${pct}% completed` : "Type [] in a note"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => shelvesRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })}
            className="ui-overview-stat"
            data-interactive="true"
          >
            <span className="ui-overview-stat-value tabular-nums">{data.shelfCount}</span>
            <span className="ui-overview-stat-label">Shelves</span>
            <span className="ui-overview-stat-hint">{data.activeShelfCount} with notes</span>
          </button>

          {onOpenSettled ? (
            <button
              type="button"
              onClick={onOpenSettled}
              className="ui-overview-stat"
              data-interactive="true"
            >
              <span className="ui-overview-stat-value tabular-nums">{data.settledCount}</span>
              <span className="ui-overview-stat-label">Settled</span>
              <span className="ui-overview-stat-hint">
                {data.settledCount > 0 ? "Archived · searchable" : "Nothing archived"}
              </span>
            </button>
          ) : (
            <div className="ui-overview-stat">
              <span className="ui-overview-stat-value tabular-nums">{data.settledCount}</span>
              <span className="ui-overview-stat-label">Settled</span>
              <span className="ui-overview-stat-hint">
                {data.settledCount > 0 ? "Archived · searchable" : "Nothing archived"}
              </span>
            </div>
          )}
        </section>

        {/* Band 2: Focus Row — Tasks + Recent Notes */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <section ref={tasksRef} className="ui-overview-card flex flex-col" aria-label="Tasks summary">
            <div className="ui-overview-card-head">
              <div>
                <h2 className="ui-overview-card-title">Tasks</h2>
                <p className="mt-0.5 text-[12px] text-ink-3 tabular-nums">
                  {data.totalTaskCount > 0
                    ? `${data.doneTaskCount} of ${data.totalTaskCount} completed`
                    : "No tasks yet"}
                </p>
              </div>
              {data.totalTaskCount > 0 && <span className="ui-overview-pill tabular-nums">{pct}%</span>}
            </div>

            <div className="ui-overview-meter" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div className="ui-overview-meter-fill" style={{ width: `${pct}%` }} />
            </div>

            {data.totalTaskCount > 0 && (
              <div role="tablist" aria-label="Task filter" className="ui-overview-tabs mt-3">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "open"}
                  onClick={() => {
                    setUserTab("open");
                    setShowAllTasks(false);
                  }}
                  className="ui-overview-tab tabular-nums"
                >
                  Open ({data.openTaskCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "done"}
                  onClick={() => {
                    setUserTab("done");
                    setShowAllTasks(false);
                  }}
                  className="ui-overview-tab tabular-nums"
                >
                  Done ({data.doneTaskCount})
                </button>
              </div>
            )}

            <div className="mt-2 flex-1">
              {data.totalTaskCount === 0 ? (
                <p className="py-6 text-[12.5px] text-ink-3">
                  Type [] at the start of a line inside any note to track tasks here.
                </p>
              ) : shownTasks.length === 0 ? (
                <p className="py-6 text-[12.5px] text-ink-3">
                  {activeTab === "open" ? "All open tasks are completed." : "No completed tasks yet."}
                </p>
              ) : (
                <div className="divide-y divide-[var(--l-border,rgba(255,255,255,0.08))]">
                  {shownTasks.map((t) => (
                    <div key={`${t.note.id}:${t.itemId}`} className="ui-overview-task-row">
                      <button
                        type="button"
                        onClick={() => onToggleTask(t.note, t.itemId)}
                        aria-pressed={t.completed}
                        aria-label={`${t.completed ? "Uncheck" : "Complete"} task: ${t.label}`}
                        className="ui-overview-task-toggle"
                      >
                        <span className="check" data-done={t.completed ? "true" : "false"}>
                          {t.completed && <Check size={10} strokeWidth={2.8} aria-hidden="true" />}
                        </span>
                        <span className={cx("ui-overview-task-label", t.completed && "is-done")}>{t.label}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenNote(t.note)}
                        className="ui-overview-task-note"
                        title="Open note"
                      >
                        {cleanText(t.note.title) || "Untitled"}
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
                className="ui-overview-more mt-2 self-start"
              >
                {showAllTasks ? "Show fewer" : `Show all ${taskPool.length}`}
              </button>
            )}
          </section>

          <section className="ui-overview-card flex flex-col" aria-label="Recent notes">
            <div className="ui-overview-card-head">
              <h2 className="ui-overview-card-title">Recent</h2>
              {data.recentNotes.length > 0 && (
                <span className="text-[12px] text-ink-3 tabular-nums">Latest {data.recentNotes.length}</span>
              )}
            </div>
            {data.recentNotes.length === 0 ? (
              <div className="flex flex-1 flex-col items-start justify-center gap-3 py-6">
                <p className="text-[12.5px] text-ink-3">No notes yet. Start with a quick note or checklist.</p>
                <button type="button" onClick={onNewNote} className="btn">
                  <Plus size={14} />
                  New note
                </button>
              </div>
            ) : (
              <div className="mt-0.5 space-y-0.5">
                {data.recentNotes.map((note) => {
                  const openCount = !note.is_settled ? (data.openTasksByNoteId[note.id] ?? 0) : 0;
                  return (
                    <button
                      key={note.id}
                      type="button"
                      onClick={() => onOpenNote(note)}
                      className="ui-overview-list-row"
                    >
                      <FileText size={14} className="shrink-0 text-ink-3" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 text-[13px] font-medium text-ink-1">
                          {note.is_pinned && (
                            <Pin size={11.5} className="shrink-0 text-[var(--l-accent,#ffffff)]" aria-label="Pinned" />
                          )}
                          <span className="truncate">{cleanText(note.title) || "Untitled"}</span>
                        </span>
                        <span className="block truncate text-[11.5px] text-ink-3">
                          {cleanText(note.category)}
                          {note.is_settled ? " · Settled" : ""}
                        </span>
                      </span>
                      {openCount > 0 && <span className="ui-overview-badge tabular-nums">{openCount} open</span>}
                      <span className="shrink-0 text-[12px] text-ink-3 tabular-nums">
                        {relativeShort(note.last_edited)}
                      </span>
                      <ChevronRight size={13} className="shrink-0 text-ink-3 opacity-60" />
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Band 3: Insights Row — Shelves + Editing Pace */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <section ref={shelvesRef} className="ui-overview-card flex flex-col" aria-label="Shelves ranking">
            <div className="ui-overview-card-head">
              <h2 className="ui-overview-card-title">Shelves</h2>
              <span className="text-[12px] text-ink-3 tabular-nums">{data.activeShelfCount} active</span>
            </div>
            {data.rankedShelves.length === 0 ? (
              <p className="py-6 text-[12.5px] text-ink-3">Create a note to see shelf distribution.</p>
            ) : (
              <div className="mt-1 space-y-1.5">
                {data.rankedShelves.map((item) => (
                  <button
                    key={item.shelf}
                    type="button"
                    onClick={() => onSelectShelf(item.shelf)}
                    className="ui-overview-rank-row"
                  >
                    <div className="flex items-center justify-between gap-2 text-[13px]">
                      <span className="flex min-w-0 items-center gap-2 font-medium text-ink-1">
                        <span className="text-ink-3">
                          <ShelfGlyph shelf={item.shelf} />
                        </span>
                        <span className="truncate">{cleanText(item.shelf)}</span>
                        {item.openTasks > 0 && (
                          <span className="ui-overview-badge tabular-nums">{item.openTasks} open</span>
                        )}
                      </span>
                      <span className="shrink-0 text-[12px] text-ink-3 tabular-nums">
                        {item.count} ({item.pctOfDesk}%)
                      </span>
                    </div>
                    <div className="ui-overview-rank-track">
                      <div
                        className="ui-overview-rank-fill"
                        style={{ width: `${Math.max(4, Math.round(item.share * 100))}%` }}
                      />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="ui-overview-card flex flex-col justify-between" aria-label="Editing pace">
            <div>
              <div className="ui-overview-card-head">
                <h2 className="ui-overview-card-title">Editing pace</h2>
                <span className="ui-overview-pill tabular-nums" data-positive={data.weekDelta > 0 || undefined}>
                  {formatWeekDelta(data.thisWeek, data.lastWeek)}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  <span className="text-[28px] font-semibold leading-none tracking-[-0.025em] text-ink-1 tabular-nums">
                    {data.thisWeek}
                  </span>
                  <span className="text-[13px] text-ink-3">notes edited this week</span>
                </div>
                <span className="text-[12px] text-ink-3 tabular-nums">{data.activeDaysThisWeek} of 7 active days</span>
              </div>

              <div className="ui-overview-bars mt-5" role="group" aria-label="14-day editing pace">
                {data.lastTwoWeekDays.map((day, i) => {
                  const isThisWeek = i >= 7;
                  const heightPct = day.count > 0 ? Math.max(14, Math.round((day.count / paceMax) * 100)) : 6;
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
                      className="ui-overview-bar-col"
                    >
                      <span
                        className="ui-overview-bar"
                        data-current={isThisWeek || undefined}
                        data-zero={day.count === 0 || undefined}
                        style={{ height: `${heightPct}%` }}
                      />
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--l-border,rgba(255,255,255,0.08))] pt-2.5 text-[11.5px] text-ink-3">
              <span>
                {hoveredPace
                  ? `${formatShortDate(hoveredPace.date)} · ${hoveredPace.count} ${hoveredPace.count === 1 ? "note" : "notes"}`
                  : "Last 14 days"}
              </span>
              <span>Today</span>
            </div>
          </section>
        </div>

        {/* Band 4: Full-Width 22-Week Edit Activity Heatmap */}
        <section className="ui-overview-card" aria-label="Edit activity">
          <div className="ui-overview-card-head">
            <div>
              <h2 className="ui-overview-card-title">Edit activity</h2>
              <p className="mt-0.5 text-[12px] text-ink-3">
                Latest edit per note · {data.notesInWindow} {data.notesInWindow === 1 ? "note" : "notes"} across{" "}
                {data.activeDaysInWindow} active {data.activeDaysInWindow === 1 ? "day" : "days"}
                {data.peakDay ? ` · Peak ${data.peakDay.count} on ${formatShortDate(data.peakDay.date)}` : ""}
              </p>
            </div>
            <div className="ui-overview-legend" aria-hidden="true">
              <span>Less</span>
              {([0, 1, 2, 3, 4] as const).map((lvl) => (
                <span key={lvl} className="ui-overview-cell" data-level={lvl} />
              ))}
              <span>More</span>
            </div>
          </div>

          <div className="overflow-x-auto pb-1">
            <div className="inline-flex min-w-full flex-col gap-1.5">
              <div className="flex items-end gap-[3px] pl-8 text-[11px] text-ink-3">
                {weeks.map((_, col) => (
                  <span key={col} className="w-[12px] shrink-0 overflow-visible whitespace-nowrap">
                    {monthByCol.get(col) ?? ""}
                  </span>
                ))}
              </div>
              <div className="flex gap-[3px]">
                <div className="flex w-7 shrink-0 flex-col justify-between py-[1px] pr-1 text-[10.5px] leading-none text-ink-3">
                  {[0, 1, 2, 3, 4, 5, 6].map((row) => {
                    const hit = WEEKDAY_LABELS.find((w) => w.row === row);
                    return (
                      <span key={row} className="flex h-[12px] items-center">
                        {hit?.label ?? ""}
                      </span>
                    );
                  })}
                </div>
                {weeks.map((week, col) => (
                  <div key={col} className="flex flex-col gap-[3px]">
                    {week.map((cell) => {
                      const lvl = cell.inRange ? activityLevel(cell.count, data.maxDayCount) : 0;
                      const tip = cell.inRange
                        ? `${formatShortDate(cell.date)} · ${cell.count} ${cell.count === 1 ? "note" : "notes"}`
                        : undefined;
                      return (
                        <span
                          key={cell.date}
                          className="ui-overview-cell"
                          data-level={lvl}
                          data-empty={!cell.inRange || undefined}
                          title={tip}
                          aria-label={tip}
                          onMouseEnter={
                            cell.inRange ? () => setHoveredCell({ date: cell.date, count: cell.count }) : undefined
                          }
                          onMouseLeave={cell.inRange ? () => setHoveredCell(null) : undefined}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="mt-3 flex items-center justify-between border-t border-[var(--l-border,rgba(255,255,255,0.08))] pt-2.5 text-[11.5px] text-ink-3">
            <span>
              {hoveredCell
                ? `${hoveredCell.date} · ${hoveredCell.count} ${hoveredCell.count === 1 ? "note" : "notes"}`
                : "Hover a day for details"}
            </span>
            <span>22 weeks</span>
          </div>
        </section>
      </div>
    </div>
  );
}
