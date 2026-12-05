import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CheckIcon as Check,
  CaretDownIcon as ChevronDown,
} from "@phosphor-icons/react";
import { getHeadingLevel } from "../lib/format";
import { cx } from "../lib/text";

const OPTIONS = [
  { level: 0, label: "Normal Text", shortLabel: "Normal", sample: "text-[12px] font-normal" },
  { level: 1, label: "Heading 1", shortLabel: "H1", sample: "text-[15px] font-bold" },
  { level: 2, label: "Heading 2", shortLabel: "H2", sample: "text-[13.5px] font-semibold" },
  { level: 3, label: "Heading 3", shortLabel: "H3", sample: "text-[12.5px] font-semibold" },
] as const;

interface HeadingSelectProps {
  editorRef: React.RefObject<HTMLElement | null>;
  onSelect: (level: number) => void;
  compact?: boolean;
  large?: boolean;
  disabled?: boolean;
}

export function HeadingSelect({ editorRef, onSelect, compact = false, large = false, disabled = false }: HeadingSelectProps) {
  const [open, setOpen] = useState(false);
  const [level, setLevel] = useState(0);
  const savedRangeRef = useRef<Range | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});

  useLayoutEffect(() => {
    if (open && buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      const w = 158;
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - w - 8));
      const top = rect.bottom + 4;
      setMenuStyle({
        position: "fixed",
        left,
        top,
        width: `${w}px`,
        zIndex: 9999,
      });
    }
  }, [open]);

  useEffect(() => {
    const update = () => {
      const ed = editorRef.current;
      const sel = window.getSelection();
      if (!ed || !sel || !sel.anchorNode || !ed.contains(sel.anchorNode)) return;
      if (sel.rangeCount > 0) {
        savedRangeRef.current = sel.getRangeAt(0).cloneRange();
      }
      setLevel(getHeadingLevel(ed));
    };
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, [editorRef]);

  const handleToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!open) {
      const ed = editorRef.current;
      const sel = window.getSelection();
      if (ed && sel && sel.rangeCount > 0 && ed.contains(sel.anchorNode)) {
        savedRangeRef.current = sel.getRangeAt(0).cloneRange();
      }
    }
    setOpen((v) => !v);
  };

  const handleSelect = (selectedLevel: number) => {
    const ed = editorRef.current;
    if (ed) {
      ed.focus();
      if (savedRangeRef.current) {
        const sel = window.getSelection();
        if (sel) {
          try {
            sel.removeAllRanges();
            sel.addRange(savedRangeRef.current);
          } catch {
            /* ignore range restore errors */
          }
        }
      }
    }
    onSelect(selectedLevel);
    setLevel(selectedLevel);
    setOpen(false);
    if (ed) {
      ed.focus();
    }
  };

  const current = OPTIONS.find((o) => o.level === level) ?? OPTIONS[0];

  return (
    <div className="relative pointer-events-auto">
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={handleToggle}
        title="Text style"
        aria-haspopup="listbox"
        aria-expanded={open}
        className={cx(
          "flex items-center rounded-md text-ink-3 transition-all duration-200 ease-out hover:bg-white/[0.08] hover:text-ink-1 disabled:opacity-30 cursor-pointer pointer-events-auto",
          large ? "h-8.5 px-2.5 text-[12.5px] gap-1.5" : (compact ? "h-6 px-1.5 text-[10.5px] gap-0.5" : "h-7 px-2 text-[11.5px] gap-1"),
          open && "bg-white/[0.08] text-ink-1",
        )}
      >
        <span className="whitespace-nowrap transition-all duration-200 ease-out">
          {compact ? current.shortLabel : current.label}
        </span>
        <ChevronDown size={large ? 11 : (compact ? 9 : 10)} className={cx("transition-transform duration-200 shrink-0", open && "rotate-180")} />
      </button>

      {open && createPortal(
        <>
          <div
            className="fixed inset-0 z-[9998]"
            onPointerDown={(e) => {
              e.stopPropagation();
              setOpen(false);
            }}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
            }}
          />
          <div
            ref={menuRef}
            role="listbox"
            style={menuStyle}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="rounded-xl border border-white/20 bg-[#14151a] p-1.5 shadow-[0_25px_60px_rgba(0,0,0,0.95)] pointer-events-auto"
          >
            {OPTIONS.map((opt) => (
              <button
                key={opt.level}
                type="button"
                role="option"
                aria-selected={opt.level === level}
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  handleSelect(opt.level);
                }}
                className={cx(
                  "flex h-7 w-full items-center justify-between rounded-md px-2 text-left text-ink-2 transition-colors hover:bg-white/10 hover:text-white cursor-pointer pointer-events-auto",
                  opt.sample,
                  opt.level === level && "bg-white/[0.06] text-white",
                )}
              >
                <span className="whitespace-nowrap">{opt.label}</span>
                {opt.level === level && <Check size={10} />}
              </button>
            ))}
          </div>
        </>,
        document.body
      )}
    </div>
  );
}
