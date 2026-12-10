import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CalendarBlankIcon as Calendar,
  XIcon as X,
} from "@phosphor-icons/react";
import { offsetDateKey, parseDateKey } from "../lib/taskDates";

interface DueDatePickerProps {
  anchor: DOMRect;
  value: string | null;
  onSelect: (dueDate: string | null) => void;
  onClose: () => void;
}

const DEFAULT_WIDTH = 232;
const DEFAULT_HEIGHT = 196;

function computeDuePlace(anchor: DOMRect, measuredWidth?: number, measuredHeight?: number) {
  const width =
    window.innerWidth > 16 ? Math.min(measuredWidth || DEFAULT_WIDTH, window.innerWidth - 16) : (measuredWidth || DEFAULT_WIDTH);
  const height = measuredHeight || DEFAULT_HEIGHT;
  const left = Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8));
  const spaceBelow = window.innerHeight - anchor.bottom - 10;
  const top = spaceBelow >= height ? anchor.bottom + 6 : Math.max(8, Math.min(anchor.top - height - 6, window.innerHeight - height - 8));
  return { top, left, width };
}

export function DueDatePicker({ anchor, value, onSelect, onClose }: DueDatePickerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>(() => computeDuePlace(anchor));

  useLayoutEffect(() => {
    const el = ref.current;
    const next = computeDuePlace(anchor, el?.offsetWidth, el?.offsetHeight);
    setPos((prev) => (prev.top === next.top && prev.left === next.left && prev.width === next.width ? prev : next));
  }, [anchor]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  const today = offsetDateKey(0);
  const tomorrow = offsetDateKey(1);
  const nextMonday = (() => {
    const d = new Date();
    const diff = (8 - d.getDay()) % 7 || 7;
    return offsetDateKey(diff, d);
  })();

  const choose = (next: string | null) => {
    onSelect(next);
    onClose();
  };

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label="Set due date"
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        position: "fixed",
        top: pos.top,
        left: pos.left,
        width: pos.width,
        maxWidth: "calc(100vw - 16px)",
        maxHeight: "calc(100vh - 16px)",
        overflowY: "auto",
      }}
      className="ui-due-popover z-[140] rounded-xl p-2 shadow-xl"
    >
      <div className="mb-1.5 flex items-center justify-between px-1.5 text-[11px] font-medium text-ink-3">
        <span className="flex items-center gap-1.5">
          <Calendar size={12} />
          Due date
        </span>
        {value && (
          <button
            type="button"
            onClick={() => choose(null)}
            className="flex items-center gap-0.5 rounded px-1 py-0.5 text-[11px] text-ink-3 hover:bg-[var(--hover)] hover:text-ink-1 cursor-pointer"
          >
            <X size={11} />
            Clear
          </button>
        )}
      </div>

      <div className="space-y-0.5">
        {[
          { label: "Today", date: today },
          { label: "Tomorrow", date: tomorrow },
          { label: "Next week", date: nextMonday },
        ].map((opt) => (
          <button
            key={opt.label}
            type="button"
            onClick={() => choose(opt.date)}
            data-active={value === opt.date || undefined}
            className="ui-due-option flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[12px] cursor-pointer"
          >
            <span>{opt.label}</span>
            <span className="text-[11px] text-ink-3 tabular-nums">{opt.date}</span>
          </button>
        ))}
      </div>

      <div className="mt-2 border-t border-[var(--l-border,rgba(255,255,255,0.09))] pt-2">
        <input
          type="date"
          aria-label="Pick custom due date"
          value={value && parseDateKey(value) ? value : today}
          onChange={(e) => {
            if (e.target.value && parseDateKey(e.target.value)) choose(e.target.value);
          }}
          className="h-8 w-full rounded-lg border border-[var(--l-border,rgba(255,255,255,0.12))] bg-[var(--hover)] px-2 text-[12px] text-ink-1 outline-none"
        />
      </div>
    </div>,
    document.body,
  );
}
