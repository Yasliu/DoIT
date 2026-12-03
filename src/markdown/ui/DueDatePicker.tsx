import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { offsetDateKey, parseDateKey } from "../../lib/taskDates";
import { Frame } from "./Frame";

interface DueDatePickerProps {
  anchor: DOMRect;
  value: string | null;
  onSelect: (dueDate: string | null) => void;
  onClose: () => void;
}

export function DueDatePicker({ anchor, value, onSelect, onClose }: DueDatePickerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({
    top: anchor.bottom + 6,
    left: anchor.left,
  });

  useLayoutEffect(() => {
    const w = 236;
    const h = 196;
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - w - 8));
    const spaceBelow = window.innerHeight - anchor.bottom - 10;
    const top = spaceBelow >= h ? anchor.bottom + 6 : Math.max(8, anchor.top - h - 6);
    setPos({ top, left });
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
      style={{ position: "fixed", top: pos.top, left: pos.left, width: 236 }}
      className="z-[140]"
    >
      <Frame title="due date" className="tm-layer p-3 pt-5" surface="var(--background)">
        <div className="space-y-0.5 text-[12.5px]">
          {[
            { label: "today", date: today },
            { label: "tomorrow", date: tomorrow },
            { label: "next week", date: nextMonday },
          ].map((opt) => (
            <button
              key={opt.label}
              type="button"
              onClick={() => choose(opt.date)}
              className={`flex w-full items-center justify-between px-2 py-1 text-left transition-colors ${
                value === opt.date ? "bg-invert text-background" : "hover:bg-hover"
              }`}
            >
              <span>{opt.label}</span>
              <span className={value === opt.date ? "tabular-nums" : "text-graph-muted tabular-nums"}>
                {opt.date}
              </span>
            </button>
          ))}
        </div>

        <div className="tm-rule-t mt-2 flex items-center justify-between gap-2 pt-2">
          <input
            type="date"
            aria-label="Pick custom due date"
            value={value && parseDateKey(value) ? value : today}
            onChange={(e) => {
              if (e.target.value && parseDateKey(e.target.value)) choose(e.target.value);
            }}
            className="min-w-0 flex-1 border border-[var(--graph-line)] bg-background px-1.5 py-1 text-[12px] text-foreground outline-none"
          />
          {value && (
            <button
              type="button"
              onClick={() => choose(null)}
              className="shrink-0 px-1.5 py-1 text-[11.5px] text-graph-muted hover:text-foreground"
            >
              clear
            </button>
          )}
        </div>
      </Frame>
    </div>,
    document.body,
  );
}
