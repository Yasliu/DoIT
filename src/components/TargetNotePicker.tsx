import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CheckIcon as Check,
  FileTextIcon as FileText,
} from "@phosphor-icons/react";

export interface TargetNoteOption {
  id: string;
  label: string;
  shelf?: string;
}

interface TargetNotePickerProps {
  anchor: DOMRect;
  value: string;
  options: TargetNoteOption[];
  onSelect: (id: string) => void;
  onClose: () => void;
}

/** Theme-aware target note selector popover for quick task capture. */
export function TargetNotePicker({ anchor, value, options, onSelect, onClose }: TargetNotePickerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [hi, setHi] = useState(() => {
    const idx = options.findIndex((opt) => opt.id === value);
    return idx >= 0 ? idx : 0;
  });
  const [pos, setPos] = useState<{ top: number; left: number }>({
    top: anchor.bottom + 6,
    left: anchor.left,
  });

  useLayoutEffect(() => {
    const w = 256;
    const estH = Math.min(290, (options.length * 40) + 44);
    const h = ref.current?.offsetHeight || estH;
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - w - 8));
    const spaceBelow = window.innerHeight - anchor.bottom - 10;
    const top = spaceBelow >= Math.min(h, 180) ? anchor.bottom + 6 : Math.max(8, anchor.top - h - 6);
    setPos({ top, left });
  }, [anchor, options.length]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onResizeOrScroll = (e: Event) => {
      if (e.type === "scroll" && ref.current && e.target instanceof Node && ref.current.contains(e.target)) {
        return;
      }
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setHi((cur) => (options.length > 0 ? (cur + 1) % options.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setHi((cur) => (options.length > 0 ? (cur - 1 + options.length) % options.length : 0));
      } else if (e.key === "Enter" && options[hi]) {
        e.preventDefault();
        e.stopPropagation();
        onSelect(options[hi].id);
        onClose();
      }
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onResizeOrScroll);
    window.addEventListener("scroll", onResizeOrScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onResizeOrScroll);
      window.removeEventListener("scroll", onResizeOrScroll, true);
    };
  }, [hi, onClose, onSelect, options]);

  return createPortal(
    <div
      ref={ref}
      role="listbox"
      aria-label="Target note"
      onMouseDown={(e) => e.stopPropagation()}
      style={{ position: "fixed", top: pos.top, left: pos.left, width: 256 }}
      className="ui-target-popover z-[140] rounded-xl p-1.5 shadow-xl"
    >
      <div className="mb-1 flex items-center gap-1.5 px-2 pt-1 text-[11px] font-medium text-ink-3">
        <FileText size={11.5} className="shrink-0" />
        <span>Add task to</span>
      </div>

      <div className="max-h-[240px] space-y-0.5 overflow-y-auto scrollbar-thin">
        {options.map((opt, i) => {
          const active = opt.id === value;
          return (
            <button
              key={opt.id || "__quick_tasks__"}
              type="button"
              role="option"
              aria-selected={active}
              data-active={active || undefined}
              data-highlighted={i === hi || undefined}
              onMouseEnter={() => setHi(i)}
              onClick={() => {
                onSelect(opt.id);
                onClose();
              }}
              className="ui-target-option flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] cursor-pointer"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{opt.label}</div>
                {opt.shelf && <div className="truncate text-[10.5px] text-ink-3">{opt.shelf}</div>}
              </div>
              {active && <Check size={12} className="shrink-0" />}
            </button>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
