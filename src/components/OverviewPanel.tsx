import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftIcon as ArrowLeft,
  CalendarBlankIcon as Calendar,
  CalendarDotsIcon as CalendarDays,
  CheckIcon as Check,
  CaretDownIcon as ChevronDown,
  CaretRightIcon as ChevronRight,
  FileTextIcon as FileText,
  HashIcon as Hash,
  PushPinIcon as Pin,
  PlusIcon as Plus,
  TrashIcon as Trash2,
} from "@phosphor-icons/react";
import type { ActivityLog, NoteItem } from "../api/tauriBridge";
import { CATEGORY_ICONS, getCategoryIconName } from "../lib/categoryIcons";
import { formatDueDateLabel } from "../lib/taskDates";
import { cleanText, cx, relativeShort } from "../lib/text";
import {
  activityLevel,
  activityMonthHeaders,
  buildActivityWeeks,
  computeWorkspaceOverview,
  formatShortDate,
  formatWeekDelta,
  type ActivityCell,
  type ActivityDay,
} from "../lib/workspaceOverview";
import { useKeptIds } from "../hooks/useKeptIds";
import { DueDatePicker } from "./DueDatePicker";
import { TargetNotePicker, type TargetNoteOption } from "./TargetNotePicker";

interface OverviewPanelProps {
  notes: NoteItem[];
  shelves: string[];
  activityLog?: ActivityLog | null;
  trashCount?: number;
  onBack: () => void;
  onOpenNote: (note: NoteItem) => void;
  onSelectShelf: (shelf: string | null) => void;
  onSelectTag?: (tag: string) => void;
  onOpenSettled?: () => void;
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

/** The widest label `formatDueDateLabel` gives a date this year. */
const WIDEST_DUE_LABEL = "Mon, May 24";

const WEEKDAY_LABELS = [
  { row: 0, label: "Mon" },
  { row: 2, label: "Wed" },
  { row: 4, label: "Fri" },
];

export const HEATMAP_LAYOUT = {
  labelWidth: 32,
  headerHeight: 18,
  cellSize: 12,
  cellGap: 3,
  rightPad: 12,
  rows: 7,
} as const;

export function heatmapLogicalSize(weekCount: number): { width: number; height: number } {
  const step = HEATMAP_LAYOUT.cellSize + HEATMAP_LAYOUT.cellGap;
  const gridWidth = weekCount > 0 ? weekCount * step - HEATMAP_LAYOUT.cellGap : 0;
  return {
    width: HEATMAP_LAYOUT.labelWidth + gridWidth + HEATMAP_LAYOUT.rightPad,
    height: HEATMAP_LAYOUT.headerHeight + HEATMAP_LAYOUT.rows * step - HEATMAP_LAYOUT.cellGap,
  };
}

export function heatmapCellAtPoint(
  localX: number,
  localY: number,
  displayWidth: number,
  displayHeight: number,
  weeks: readonly (readonly ActivityCell[])[],
): ActivityCell | null {
  if (displayWidth <= 0 || displayHeight <= 0 || weeks.length === 0) return null;
  const logical = heatmapLogicalSize(weeks.length);
  const x = (localX / displayWidth) * logical.width;
  const y = (localY / displayHeight) * logical.height;
  const gx = x - HEATMAP_LAYOUT.labelWidth;
  const gy = y - HEATMAP_LAYOUT.headerHeight;
  if (gx < 0 || gy < 0) return null;
  const step = HEATMAP_LAYOUT.cellSize + HEATMAP_LAYOUT.cellGap;
  const col = Math.floor(gx / step);
  const row = Math.floor(gy / step);
  if (col < 0 || col >= weeks.length || row < 0 || row >= HEATMAP_LAYOUT.rows) return null;
  if (gx - col * step >= HEATMAP_LAYOUT.cellSize) return null;
  if (gy - row * step >= HEATMAP_LAYOUT.cellSize) return null;
  const cell = weeks[col]?.[row];
  return cell && cell.inRange ? cell : null;
}

interface HeatmapCellStyle {
  fill: string;
  border: string;
  borderWidth: number;
  radius: number;
}

const DEFAULT_LEVEL_STYLES: readonly HeatmapCellStyle[] = [
  { fill: "rgba(255, 255, 255, 0.08)", border: "rgba(255, 255, 255, 0.1)", borderWidth: 1, radius: 3 },
  { fill: "rgba(96, 165, 250, 0.28)", border: "transparent", borderWidth: 0, radius: 3 },
  { fill: "rgba(96, 165, 250, 0.52)", border: "transparent", borderWidth: 0, radius: 3 },
  { fill: "rgba(96, 165, 250, 0.76)", border: "transparent", borderWidth: 0, radius: 3 },
  { fill: "rgba(96, 165, 250, 1)", border: "transparent", borderWidth: 0, radius: 3 },
];

function readHeatmapTheme(legendEl: HTMLElement | null): {
  levels: HeatmapCellStyle[];
  labelColor: string;
  fontFamily: string;
} {
  const levels = DEFAULT_LEVEL_STYLES.map((s) => ({ ...s }));
  let labelColor = "rgba(150, 152, 160, 0.9)";
  let fontFamily = "system-ui, sans-serif";
  if (!legendEl || typeof getComputedStyle !== "function") {
    return { levels, labelColor, fontFamily };
  }
  const legendStyle = getComputedStyle(legendEl);
  if (legendStyle.color) labelColor = legendStyle.color;
  if (legendStyle.fontFamily) fontFamily = legendStyle.fontFamily;

  const swatches = legendEl.querySelectorAll<HTMLElement>(".ui-overview-cell[data-level]");
  swatches.forEach((swatch) => {
    const lvl = Number(swatch.dataset.level);
    if (!Number.isInteger(lvl) || lvl < 0 || lvl > 4) return;
    const cs = getComputedStyle(swatch);
    const radius = Number.parseFloat(cs.borderTopLeftRadius);
    const borderWidth = Number.parseFloat(cs.borderTopWidth);
    levels[lvl] = {
      fill: cs.backgroundColor || DEFAULT_LEVEL_STYLES[lvl].fill,
      border: cs.borderTopColor || DEFAULT_LEVEL_STYLES[lvl].border,
      borderWidth: Number.isFinite(borderWidth) ? borderWidth : DEFAULT_LEVEL_STYLES[lvl].borderWidth,
      radius: Number.isFinite(radius) ? radius : DEFAULT_LEVEL_STYLES[lvl].radius,
    };
  });
  return { levels, labelColor, fontFamily };
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  const maybeRoundRect = (ctx as CanvasRenderingContext2D & {
    roundRect?: (x: number, y: number, w: number, h: number, radii?: number) => void;
  }).roundRect;
  if (typeof maybeRoundRect === "function") {
    maybeRoundRect.call(ctx, x, y, w, h, r);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * The small line under a summary number. Its line is always there, empty or not, so the summary row
 * keeps its height when the last overdue task is done or the last pin is removed.
 */
function StatHint({ text }: { text: string | null }) {
  return (
    <span className="ui-overview-stat-hint" title={text ?? undefined} aria-hidden={!text || undefined}>
      {text ?? " "}
    </span>
  );
}

function ShelfGlyph({ shelf }: { shelf: string }) {
  const name = getCategoryIconName(shelf);
  const Icon = name && name !== "dot" ? CATEGORY_ICONS[name] : null;
  if (Icon) return <Icon size={14} className="shrink-0" />;
  return <span className="size-1.5 shrink-0 rounded-full bg-current opacity-80" />;
}

/** Isolated Quick Add form so typing or picking a target note never re-renders the whole Overview. */
const QuickTaskForm = React.memo(function QuickTaskForm({
  deskNotes,
  onQuickAddTask,
}: {
  deskNotes: NoteItem[];
  onQuickAddTask: (text: string, targetNoteId?: string | null, dueDate?: string | null) => void;
}) {
  const [quickTaskText, setQuickTaskText] = useState("");
  const [quickTaskTargetId, setQuickTaskTargetId] = useState<string>("");
  const [quickTaskDue, setQuickTaskDue] = useState<string | null>(null);
  const [duePickerAnchor, setDuePickerAnchor] = useState<DOMRect | null>(null);
  const [targetPickerAnchor, setTargetPickerAnchor] = useState<DOMRect | null>(null);

  const targetOptions = useMemo<TargetNoteOption[]>(
    () => [
      { id: "", label: "Quick Tasks", shelf: "Default inbox" },
      ...deskNotes.slice(0, 12).map((n) => ({
        id: n.id,
        label: cleanText(n.title) || "Untitled",
        shelf: cleanText(n.category) || "Uncategorized",
      })),
    ],
    [deskNotes],
  );
  const selectedTargetLabel = targetOptions.find((o) => o.id === quickTaskTargetId)?.label ?? "Quick Tasks";

  const submitQuickTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickTaskText.trim()) return;
    onQuickAddTask(quickTaskText, quickTaskTargetId || null, quickTaskDue);
    setQuickTaskText("");
    setQuickTaskDue(null);
  };

  return (
    <>
      <form onSubmit={submitQuickTask} className="ui-quick-task mt-3">
        <input
          type="text"
          value={quickTaskText}
          onChange={(e) => setQuickTaskText(e.target.value)}
          placeholder="Add task… (@today #tag !high)"
          aria-label="Quick add task"
          className="w-full min-w-0 bg-transparent px-1 py-1 text-[13px] text-ink-1 outline-none placeholder:text-ink-3"
        />
        <div className="ui-quick-task-row">
          {/* One line: a longer note name truncates instead of wrapping and pushing the list down. */}
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <button
              type="button"
              onClick={(e) => setDuePickerAnchor(e.currentTarget.getBoundingClientRect())}
              className="ui-quick-task-btn shrink-0"
              data-has-value={Boolean(quickTaskDue) || undefined}
              title={quickTaskDue ? `Due ${quickTaskDue}` : "Set due date"}
            >
              <Calendar size={12.5} className="shrink-0" />
              {/* As wide as the widest date label from the start, so picking a date doesn't push the note picker. */}
              <span className="ui-quick-task-label">
                <span>{quickTaskDue ? formatDueDateLabel(quickTaskDue) : "Due"}</span>
                <span aria-hidden="true" data-sizer>
                  {WIDEST_DUE_LABEL}
                </span>
              </span>
            </button>
            {deskNotes.length > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setTargetPickerAnchor((cur) => (cur ? null : rect));
                }}
                aria-haspopup="listbox"
                aria-expanded={Boolean(targetPickerAnchor)}
                title={`Add task to: ${selectedTargetLabel}`}
                className="ui-quick-task-btn min-w-0 max-w-[200px]"
              >
                <FileText size={12} className="shrink-0 opacity-75" />
                <span className="truncate">{selectedTargetLabel}</span>
                <ChevronDown size={11.5} className="shrink-0 opacity-70" />
              </button>
            )}
          </div>
          <button
            type="submit"
            disabled={!quickTaskText.trim()}
            className="btn h-7 shrink-0 px-2.5 text-[12px]"
            data-variant="primary"
            aria-label="Add task"
          >
            <Plus size={13} />
            <span>Add</span>
          </button>
        </div>
      </form>

      {duePickerAnchor && (
        <DueDatePicker
          anchor={duePickerAnchor}
          value={quickTaskDue}
          onSelect={setQuickTaskDue}
          onClose={() => setDuePickerAnchor(null)}
        />
      )}
      {targetPickerAnchor && (
        <TargetNotePicker
          anchor={targetPickerAnchor}
          value={quickTaskTargetId}
          options={targetOptions}
          onSelect={setQuickTaskTargetId}
          onClose={() => setTargetPickerAnchor(null)}
        />
      )}
    </>
  );
});

/** 14-day pace card updating its hover readout imperatively to avoid React re-renders per bar. */
const EditingPaceCard = React.memo(function EditingPaceCard({
  cadenceMode,
  streakDays,
  weekDelta,
  thisWeek,
  tasksCompletedThisWeek,
  usingPersistentActivity,
  series,
}: {
  cadenceMode: CadenceMode;
  streakDays: number;
  weekDelta: number;
  thisWeek: number;
  tasksCompletedThisWeek: number;
  usingPersistentActivity: boolean;
  series: ActivityDay[];
}) {
  const readoutRef = useRef<HTMLSpanElement | null>(null);
  const lastTipRef = useRef("Last 14 days");
  const lastPointerRef = useRef({ x: -1, y: -1 });
  const paceMax = Math.max(1, ...series.map((d) => d.count));
  const unit = cadenceMode === "tasks" ? "tasks" : "edits";

  useEffect(() => {
    lastTipRef.current = "Last 14 days";
    if (readoutRef.current && readoutRef.current.textContent !== "Last 14 days") {
      readoutRef.current.textContent = "Last 14 days";
    }
  }, [series, cadenceMode]);

  const showTip = (target: EventTarget | null) => {
    const tip = (target as HTMLElement | null)?.closest<HTMLElement>("[data-pace-tip]")?.getAttribute("data-pace-tip");
    if (readoutRef.current && tip && tip !== lastTipRef.current) {
      lastTipRef.current = tip;
      readoutRef.current.textContent = tip;
    }
  };
  const clearTip = () => {
    if (readoutRef.current && lastTipRef.current !== "Last 14 days") {
      lastTipRef.current = "Last 14 days";
      readoutRef.current.textContent = "Last 14 days";
    }
  };

  return (
    <section className="ui-overview-card flex flex-col justify-between" aria-label="Editing pace">
      <div>
        <div className="ui-overview-card-head">
          <h2 className="ui-overview-card-title">
            {cadenceMode === "tasks" ? "Task pace" : "Editing pace"}
          </h2>
          <div className="flex items-center gap-1.5">
            {streakDays > 0 && (
              <span className="ui-overview-pill tabular-nums" data-positive="true">
                {streakDays}d streak
              </span>
            )}
            <span className="ui-overview-pill tabular-nums" data-positive={weekDelta > 0 || undefined}>
              {cadenceMode === "tasks"
                ? `${tasksCompletedThisWeek} done this week`
                : formatWeekDelta(thisWeek, thisWeek - weekDelta)}
            </span>
          </div>
        </div>
        <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <span className="text-[26px] font-semibold leading-none tracking-[-0.025em] text-ink-1 tabular-nums">
              {cadenceMode === "tasks" ? tasksCompletedThisWeek : thisWeek}
            </span>
            <span className="text-[13px] text-ink-3">
              {cadenceMode === "tasks"
                ? "tasks completed this week"
                : usingPersistentActivity
                  ? "edit sessions this week"
                  : "notes edited this week"}
            </span>
          </div>
        </div>

        <div
          className="ui-overview-bars mt-5"
          role="group"
          aria-label="14-day pace"
          onMouseMove={(e) => {
            if (e.clientX === lastPointerRef.current.x && e.clientY === lastPointerRef.current.y) return;
            lastPointerRef.current = { x: e.clientX, y: e.clientY };
            showTip(e.target);
          }}
          onMouseLeave={() => {
            lastPointerRef.current = { x: -1, y: -1 };
            clearTip();
          }}
          onFocus={(e) => showTip(e.target)}
          onBlur={clearTip}
        >
          {series.map((day, i) => {
            const isThisWeek = i >= 7;
            const heightPct = day.count > 0 ? Math.max(14, Math.round((day.count / paceMax) * 100)) : 6;
            const tip = `${formatShortDate(day.date)} · ${day.count} ${unit}`;
            return (
              <button
                key={day.date}
                type="button"
                title={tip}
                aria-label={tip}
                data-pace-tip={tip}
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
        <span ref={readoutRef}>Last 14 days</span>
        <span>Today</span>
      </div>
    </section>
  );
});

/** 22-week activity heatmap rendered onto a single DPR-aware canvas to keep Band 4 cheap on first scroll. */
const ActivityHeatmapCard = React.memo(function ActivityHeatmapCard({
  peakDay,
  cadenceMode,
  onChangeCadenceMode,
  activeSeries,
  activeMax,
}: {
  peakDay: ActivityDay | null;
  cadenceMode: CadenceMode;
  onChangeCadenceMode: (mode: CadenceMode) => void;
  activeSeries: ActivityDay[];
  activeMax: number;
}) {
  const weeks = useMemo(() => buildActivityWeeks(activeSeries, 1), [activeSeries]);
  const months = useMemo(() => activityMonthHeaders(weeks), [weeks]);
  const logicalSize = useMemo(() => heatmapLogicalSize(weeks.length), [weeks.length]);
  const readoutRef = useRef<HTMLSpanElement | null>(null);
  const legendRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastPointerRef = useRef({ x: -1, y: -1 });
  const lastCellDateRef = useRef("");
  const lastDprRef = useRef(0);

  const unit = cadenceMode === "tasks" ? "tasks" : "edits";
  const readoutUnit = cadenceMode === "tasks" ? "tasks completed" : "edits";

  useEffect(() => {
    lastPointerRef.current = { x: -1, y: -1 };
    lastCellDateRef.current = "";
    canvasRef.current?.removeAttribute("title");
    if (readoutRef.current && readoutRef.current.textContent !== "") {
      readoutRef.current.textContent = "";
    }
  }, [activeSeries, cadenceMode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let rafId = 0;

    const draw = () => {
      if (cancelled) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const dpr = Math.max(1, window.devicePixelRatio || 1);
      lastDprRef.current = dpr;
      const targetW = Math.round(logicalSize.width * dpr);
      const targetH = Math.round(logicalSize.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, logicalSize.width, logicalSize.height);

      const { levels, labelColor, fontFamily } = readHeatmapTheme(legendRef.current);
      const step = HEATMAP_LAYOUT.cellSize + HEATMAP_LAYOUT.cellGap;

      ctx.fillStyle = labelColor;
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.font = `400 11px ${fontFamily}`;
      for (const m of months) {
        ctx.fillText(m.label, HEATMAP_LAYOUT.labelWidth + m.col * step, HEATMAP_LAYOUT.headerHeight - 5);
      }

      ctx.textBaseline = "middle";
      ctx.font = `400 10.5px ${fontFamily}`;
      for (const w of WEEKDAY_LABELS) {
        const cy = HEATMAP_LAYOUT.headerHeight + w.row * step + HEATMAP_LAYOUT.cellSize / 2;
        ctx.fillText(w.label, 0, cy);
      }

      for (let col = 0; col < weeks.length; col++) {
        const week = weeks[col];
        const x = HEATMAP_LAYOUT.labelWidth + col * step;
        for (let row = 0; row < week.length; row++) {
          const cell = week[row];
          if (!cell.inRange) continue;
          const y = HEATMAP_LAYOUT.headerHeight + row * step;
          const lvl = activityLevel(cell.count, activeMax);
          const style = levels[lvl] ?? levels[0];
          traceRoundedRect(ctx, x, y, HEATMAP_LAYOUT.cellSize, HEATMAP_LAYOUT.cellSize, style.radius);
          ctx.fillStyle = style.fill;
          ctx.fill();
          if (
            lvl === 0 &&
            style.borderWidth > 0 &&
            style.border !== "transparent" &&
            style.border !== "rgba(0, 0, 0, 0)"
          ) {
            traceRoundedRect(
              ctx,
              x + 0.5,
              y + 0.5,
              HEATMAP_LAYOUT.cellSize - 1,
              HEATMAP_LAYOUT.cellSize - 1,
              Math.max(0, style.radius - 0.5),
            );
            ctx.lineWidth = 1;
            ctx.strokeStyle = style.border;
            ctx.stroke();
          }
        }
      }
    };

    draw();

    const scheduleDraw = () => {
      if (rafId || cancelled) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        draw();
      });
    };

    const observer =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(scheduleDraw)
        : null;
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-palette", "data-appearance", "data-glass", "data-shape", "data-theme", "data-design", "style"],
    });

    const fonts = typeof document !== "undefined" ? (document as Document & { fonts?: FontFaceSet }).fonts : undefined;
    if (fonts && fonts.status !== "loaded" && fonts.ready) {
      void fonts.ready.then(() => {
        if (!cancelled) draw();
      });
    }

    const onResize = () => {
      const nextDpr = Math.max(1, window.devicePixelRatio || 1);
      if (nextDpr !== lastDprRef.current) scheduleDraw();
    };
    window.addEventListener("resize", onResize);

    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, [weeks, months, activeMax, logicalSize.width, logicalSize.height]);

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.clientX === lastPointerRef.current.x && e.clientY === lastPointerRef.current.y) return;
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
      const canvas = e.currentTarget;
      const rect = canvas.getBoundingClientRect();
      const cell = heatmapCellAtPoint(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height, weeks);
      const nextDate = cell?.date ?? "";
      if (nextDate === lastCellDateRef.current) return;
      lastCellDateRef.current = nextDate;
      if (cell) {
        const readout = `${cell.date} · ${cell.count} ${readoutUnit}`;
        const tip = `${formatShortDate(cell.date)} · ${cell.count} ${unit}`;
        if (readoutRef.current) readoutRef.current.textContent = readout;
        canvas.title = tip;
      } else {
        if (readoutRef.current && readoutRef.current.textContent !== "") {
          readoutRef.current.textContent = "";
        }
        canvas.removeAttribute("title");
      }
    },
    [weeks, readoutUnit, unit],
  );

  const handlePointerLeave = useCallback(() => {
    lastPointerRef.current = { x: -1, y: -1 };
    lastCellDateRef.current = "";
    if (readoutRef.current && readoutRef.current.textContent !== "") {
      readoutRef.current.textContent = "";
    }
    canvasRef.current?.removeAttribute("title");
  }, []);

  return (
    <section className="ui-overview-card" aria-label="Edit activity">
      <div className="ui-overview-card-head">
        <div>
          <h2 className="ui-overview-card-title">Activity history</h2>
          {peakDay && (
            <p className="mt-0.5 text-[12px] text-ink-3 tabular-nums">
              Peak {peakDay.count} on {formatShortDate(peakDay.date)}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div role="tablist" aria-label="Activity metric" className="ui-overview-tabs">
            <button
              type="button"
              role="tab"
              aria-selected={cadenceMode === "edits"}
              onClick={() => onChangeCadenceMode("edits")}
              className="ui-overview-tab"
            >
              Edits
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={cadenceMode === "tasks"}
              onClick={() => onChangeCadenceMode("tasks")}
              className="ui-overview-tab"
            >
              Tasks
            </button>
          </div>
          <div ref={legendRef} className="ui-overview-legend" aria-hidden="true">
            <span>Less</span>
            {([0, 1, 2, 3, 4] as const).map((lvl) => (
              <span key={lvl} className="ui-overview-cell" data-level={lvl} />
            ))}
            <span>More</span>
          </div>
        </div>
      </div>

      <div className="ui-overview-heatmap pb-1">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`22-week ${cadenceMode === "tasks" ? "task completion" : "edit"} activity heatmap`}
          width={logicalSize.width}
          height={logicalSize.height}
          style={{ width: `min(100%, ${logicalSize.width}px)`, aspectRatio: `${logicalSize.width} / ${logicalSize.height}` }}
          className="ui-overview-heatmap-canvas"
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
        />
      </div>

      <div className="mt-3 flex items-center justify-between border-t border-[var(--l-border,rgba(255,255,255,0.08))] pt-2.5 text-[11.5px] text-ink-3">
        <span ref={readoutRef} />
        <span>22 weeks</span>
      </div>
    </section>
  );
});

/** Workspace analytics & quick-action dashboard for Default (Modern and Classic) themes. */
export const OverviewPanel = React.memo(function OverviewPanel({
  notes,
  shelves,
  activityLog = null,
  trashCount = 0,
  onBack,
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
}: OverviewPanelProps) {
  const deferredNotes = useDeferredValue(notes);
  const data = useMemo(
    () => computeWorkspaceOverview(deferredNotes, shelves, { activityLog, trashCount }),
    [deferredNotes, shelves, activityLog, trashCount],
  );

  const [cadenceMode, setCadenceMode] = useState<CadenceMode>("edits");
  const activeSeries = cadenceMode === "tasks" ? data.taskDays : data.days;
  const activeMax = cadenceMode === "tasks" ? data.maxTaskDayCount : data.maxDayCount;
  const activePaceSeries = cadenceMode === "tasks" ? data.lastTwoWeekTaskDays : data.lastTwoWeekDays;

  const [userTab, setUserTab] = useState<TaskTab | null>(null);
  const [taskTagFilter, setTaskTagFilter] = useState<string | null>(null);
  const [showAllTasks, setShowAllTasks] = useState(false);
  const [hygieneExpand, setHygieneExpand] = useState<"empty" | "stale" | null>(null);

  const tasksRef = useRef<HTMLElement | null>(null);
  const shelvesRef = useRef<HTMLElement | null>(null);

  const deskNotes = useMemo(
    () => deferredNotes.filter((n) => !n.is_settled && !n.source_path).sort((a, b) => b.last_edited - a.last_edited),
    [deferredNotes],
  );

  const pct = Math.round(data.completionRatio * 100);
  const defaultTab: TaskTab =
    data.openTaskCount === 0 && data.doneTaskCount > 0 ? "done" : "open";
  const activeTab = userTab ?? defaultTab;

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

  const dueParts = [
    data.overdueTaskCount > 0 ? `${data.overdueTaskCount} overdue` : null,
    data.todayTaskCount > 0
      ? data.overdueTaskCount > 0
        ? `${data.todayTaskCount} today`
        : `${data.todayTaskCount} due today`
      : null,
    data.highTaskCount > 0 ? `${data.highTaskCount} high` : null,
  ].filter(Boolean);
  const openTasksHint =
    dueParts.length > 0 ? dueParts.join(" · ") : data.totalTaskCount === 0 ? "Type [] in a note" : null;

  const taskTabs: Array<{ id: TaskTab; label: string; count: number; urgent?: boolean; show: boolean }> = [
    { id: "overdue", label: "Overdue", count: data.overdueTaskCount, urgent: true, show: data.overdueTaskCount > 0 },
    { id: "today", label: "Today", count: data.todayTaskCount, show: data.todayTaskCount > 0 },
    { id: "upcoming", label: "Upcoming", count: data.upcomingTaskCount, show: data.upcomingTaskCount > 0 },
    { id: "open", label: "Open", count: data.openTaskCount, show: true },
    { id: "done", label: "Done", count: data.doneTaskCount, show: true },
  ];
  const keptTabs = useKeptIds(taskTabs.filter((t) => t.show).map((t) => t.id));

  const hasHygieneItems =
    data.hygiene.trashCount > 0 ||
    data.hygiene.untitledEmptyNotes.length > 0 ||
    data.hygiene.staleDraftNotes.length > 0;

  return (
    <div data-slot="canvas-stage" className="ui-overview-shell flex h-full min-h-0 flex-col">
      <header className="ui-page-header ui-overview-header shrink-0">
        <div className="mx-auto flex h-14 w-full max-w-[960px] items-center gap-2 px-6">
          <button type="button" onClick={onBack} className="ghost -ml-2" aria-label="Back to notes">
            <ArrowLeft size={16} />
            Notes
          </button>
          <h1 className="text-[15px] font-semibold text-ink-1">Overview</h1>
          <div className="ml-auto flex items-center gap-2">
            {onToday && (
              <button
                type="button"
                onClick={onToday}
                className="btn h-8 px-2.5 text-[12.5px]"
                title="Open today's daily note (Ctrl+D)"
              >
                <CalendarDays size={13.5} />
                Today
              </button>
            )}
            <button
              type="button"
              onClick={onNewNote}
              className="btn"
              data-variant="primary"
              title="New note (Ctrl+N)"
            >
              <Plus size={14} />
              New note
            </button>
          </div>
        </div>
      </header>

      <div
        className="scroll relative min-h-0 flex-1 overflow-y-scroll"
        style={{ scrollbarGutter: "stable", contain: "layout paint", overscrollBehaviorY: "contain" }}
      >
        <div className="ui-overview mx-auto w-full max-w-[960px] px-6 pb-24">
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
            <span className="ui-overview-stat-label">{data.deskCount === 1 ? "Note" : "Notes"}</span>
            <StatHint text={data.pinnedCount > 0 ? `${data.pinnedCount} pinned` : null} />
          </button>

          <button
            type="button"
            onClick={() => tasksRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })}
            className="ui-overview-stat"
            data-interactive="true"
          >
            <span className="ui-overview-stat-value tabular-nums">{data.openTaskCount}</span>
            <span className="ui-overview-stat-label">{data.openTaskCount === 1 ? "Open task" : "Open tasks"}</span>
            <StatHint text={openTasksHint} />
          </button>

          <button
            type="button"
            onClick={() => shelvesRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })}
            className="ui-overview-stat"
            data-interactive="true"
          >
            <span className="ui-overview-stat-value tabular-nums">{data.shelfCount}</span>
            <span className="ui-overview-stat-label">{data.shelfCount === 1 ? "Shelf" : "Shelves"}</span>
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
            </button>
          ) : (
            <div className="ui-overview-stat">
              <span className="ui-overview-stat-value tabular-nums">{data.settledCount}</span>
              <span className="ui-overview-stat-label">Settled</span>
            </div>
          )}
        </section>

        {/* Band 2: Focus Row — Tasks + Pinned & Recent Notes */}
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
              <div className="flex items-center gap-1.5">
                {taskTagFilter && (
                  <button
                    type="button"
                    onClick={() => setTaskTagFilter(null)}
                    className="ui-overview-badge cursor-pointer"
                    title="Clear task tag filter"
                  >
                    #{taskTagFilter} ×
                  </button>
                )}
              </div>
            </div>

            <div className="ui-overview-meter" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div className="ui-overview-meter-fill" style={{ transform: `translateX(${pct - 100}%)` }} />
            </div>

            {onQuickAddTask && <QuickTaskForm deskNotes={deskNotes} onQuickAddTask={onQuickAddTask} />}

            {data.totalTaskCount > 0 && (
              <div role="tablist" aria-label="Task filter" className="ui-overview-tabs ui-overview-tabs-scroll mt-3">
                {taskTabs
                  .filter((t) => keptTabs.has(t.id))
                  .map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={activeTab === t.id}
                      data-urgent={(t.urgent && t.count > 0) || undefined}
                      onClick={() => {
                        setUserTab(t.id);
                        setShowAllTasks(false);
                      }}
                      className="ui-overview-tab tabular-nums"
                    >
                      {t.label} <span className="ui-overview-tab-count">{t.count}</span>
                    </button>
                  ))}
              </div>
            )}

            <div className="mt-2 flex-1">
              {data.totalTaskCount === 0 ? (
                <p className="py-6 text-[12.5px] text-ink-3">
                  Type [] at the start of a line or capture a quick task above.
                </p>
              ) : shownTasks.length === 0 ? (
                <p className="py-6 text-[12.5px] text-ink-3">
                  {activeTab === "done" ? "No completed tasks yet." : "Nothing matching this filter."}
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
                          {t.completed && <Check size={10} weight="bold" aria-hidden="true" />}
                        </span>
                        <span className={cx("ui-overview-task-label", t.completed && "is-done")} title={t.label}>
                          {t.label}
                        </span>
                      </button>
                      {/* Never wider than the task beside it: a long tag or note title truncates instead. */}
                      <div className="flex min-w-0 max-w-[55%] items-center justify-end gap-1.5">
                        {!t.completed && t.priority !== "normal" && (
                          <span className="ui-prio-chip" data-prio={t.priority}>
                            {t.priority === "high" ? "High" : "Low"}
                          </span>
                        )}
                        {!t.completed && t.dueDate && (
                          <span className="ui-due-chip" data-due-state={t.dueBucket}>
                            {formatDueDateLabel(t.dueDate)}
                          </span>
                        )}
                        {t.tags.slice(0, 1).map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => setTaskTagFilter((cur) => (cur === tag ? null : tag))}
                            className="ui-tag-chip max-w-[96px] shrink-0"
                            data-size="row"
                            title={`#${tag}`}
                          >
                            <span className="truncate">#{tag}</span>
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => onOpenNote(t.note)}
                          className="ui-overview-task-note"
                          title={cleanText(t.note.title) || "Untitled"}
                        >
                          {cleanText(t.note.title) || "Untitled"}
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
                className="ui-overview-more mt-2 self-start"
              >
                {showAllTasks ? "Show fewer" : `Show all ${taskPool.length}`}
              </button>
            )}
          </section>

          <section className="ui-overview-card flex flex-col" aria-label="Pinned and recent notes">
            {data.pinnedNotes.length > 0 && (
              <div className="mb-3 border-b border-[var(--l-border,rgba(255,255,255,0.08))] pb-2.5">
                <div className="ui-overview-card-head mb-1.5">
                  <h2 className="ui-overview-card-title flex items-center gap-1.5">
                    <Pin size={13} className="text-[var(--l-accent,#ffffff)]" />
                    Pinned
                  </h2>
                  <span className="text-[11.5px] text-ink-3 tabular-nums">{data.pinnedNotes.length}</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {data.pinnedNotes.slice(0, 6).map((note) => (
                    <button
                      key={note.id}
                      type="button"
                      onClick={() => onOpenNote(note)}
                      className="ui-pinned-chip"
                    >
                      <span className="truncate">{cleanText(note.title) || "Untitled"}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="ui-overview-card-head">
              <h2 className="ui-overview-card-title">Recent</h2>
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

        {/* Cross-shelf #tags strip */}
        {data.topTags.length > 0 && (
          <section className="ui-overview-card py-3" aria-label="Tags">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex items-center gap-1 text-[12px] font-medium text-ink-3">
                <Hash size={13} />
                Tags
              </span>
              {data.topTags.map((t) => (
                <button
                  key={t.tag}
                  type="button"
                  onClick={() => onSelectTag?.(t.tag)}
                  className="ui-tag-chip"
                >
                  <span>#{t.tag}</span>
                  <span className="opacity-65 tabular-nums">{t.count}</span>
                </button>
              ))}
            </div>
          </section>
        )}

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
                        {item.count}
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

          <EditingPaceCard
            cadenceMode={cadenceMode}
            streakDays={data.streakDays}
            weekDelta={data.weekDelta}
            thisWeek={data.thisWeek}
            tasksCompletedThisWeek={data.tasksCompletedThisWeek}
            usingPersistentActivity={data.usingPersistentActivity}
            series={activePaceSeries}
          />
        </div>

        {/* Band 4: Full-Width 22-Week Activity Heatmap */}
        <ActivityHeatmapCard
          peakDay={data.peakDay}
          cadenceMode={cadenceMode}
          onChangeCadenceMode={setCadenceMode}
          activeSeries={activeSeries}
          activeMax={activeMax}
        />

        {/* Workspace Hygiene bar */}
        {hasHygieneItems && (
          <section className="ui-overview-card py-3" aria-label="Workspace hygiene">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span className="font-medium text-ink-3">Clean up</span>
              {onOpenTrash && (
                <button type="button" onClick={onOpenTrash} className="ui-tag-chip">
                  <Trash2 size={11.5} />
                  <span>Trash ({data.hygiene.trashCount})</span>
                </button>
              )}
              {data.hygiene.untitledEmptyNotes.length > 0 && (
                <button
                  type="button"
                  onClick={() => setHygieneExpand((v) => (v === "empty" ? null : "empty"))}
                  className="ui-tag-chip"
                >
                  Untitled empty ({data.hygiene.untitledEmptyNotes.length})
                </button>
              )}
              {data.hygiene.staleDraftNotes.length > 0 && (
                <button
                  type="button"
                  onClick={() => setHygieneExpand((v) => (v === "stale" ? null : "stale"))}
                  className="ui-tag-chip"
                >
                  Untouched &gt;30d ({data.hygiene.staleDraftNotes.length})
                </button>
              )}
            </div>

            {hygieneExpand === "empty" && data.hygiene.untitledEmptyNotes.length > 0 && (
              <div className="mt-3 divide-y divide-[var(--l-border,rgba(255,255,255,0.08))] border-t border-[var(--l-border,rgba(255,255,255,0.08))] pt-2">
                {data.hygiene.untitledEmptyNotes.slice(0, 6).map((note) => (
                  <div key={note.id} className="flex items-center justify-between py-1.5 text-[12px]">
                    <span className="text-ink-2">
                      Untitled note on {cleanText(note.category)} · {relativeShort(note.last_edited)}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button type="button" onClick={() => onOpenNote(note)} className="ui-overview-more">
                        Open
                      </button>
                      {onDeleteNote && (
                        <button
                          type="button"
                          onClick={() => onDeleteNote(note)}
                          className="ui-overview-more text-red-400"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {hygieneExpand === "stale" && data.hygiene.staleDraftNotes.length > 0 && (
              <div className="mt-3 divide-y divide-[var(--l-border,rgba(255,255,255,0.08))] border-t border-[var(--l-border,rgba(255,255,255,0.08))] pt-2">
                {data.hygiene.staleDraftNotes.slice(0, 8).map((note) => (
                  <div key={note.id} className="flex items-center justify-between py-1.5 text-[12px]">
                    <span className="truncate text-ink-2">
                      {cleanText(note.title) || "Untitled"} · {cleanText(note.category)} · {relativeShort(note.last_edited)}
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                      <button type="button" onClick={() => onOpenNote(note)} className="ui-overview-more">
                        Open
                      </button>
                      {onSettleNote && !note.source_path && (
                        <button type="button" onClick={() => onSettleNote(note)} className="ui-overview-more">
                          Settle
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
          </div>
        </div>
      </div>
    </div>
  );
});
