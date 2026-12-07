import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BookOpenIcon,
  BookmarkSimpleIcon,
  CalendarBlankIcon,
  CodeIcon,
  FilePdfIcon,
  HighlighterIcon,
  ImageIcon,
  LayoutIcon,
  LinkIcon,
  ListChecksIcon,
  ListIcon,
  ListNumbersIcon,
  QuotesIcon,
  TableIcon,
  TerminalWindowIcon,
  TextStrikethroughIcon,
  TextSubscriptIcon,
  TextSuperscriptIcon,
  type Icon,
} from "@phosphor-icons/react";
import { cx } from "../lib/text";

interface InsertMenuProps {
  editorRef?: React.RefObject<HTMLElement | null>;
  onInsertTable: () => void;
  onInsertTask: () => void;
  onInsertOrderedList: () => void;
  onInsertBlockquote: () => void;
  onInsertCode: () => void;
  onInsertDefinitionList: () => void;
  onAttachImage: () => void;
  onInsertInlineCode: () => void;
  onInsertLink: () => void;
  onInsertFootnote: () => void;
  onInsertStrikethrough: () => void;
  onInsertHighlight: () => void;
  onInsertSubscript: () => void;
  onInsertSuperscript: () => void;
  onSetDueDate?: () => void;
  onSaveAsTemplate?: () => void;
  onExportPdf?: () => void;
  hasMedia?: boolean;
  large?: boolean;
  compact?: boolean;
  onOpenChange?: (open: boolean) => void;
}

interface Item {
  label: string;
  icon: Icon;
  hint?: string;
  title?: string;
  run: () => void;
  /** Writes into the note, so the caret goes back where it was first. */
  inNote: boolean;
}

interface Section {
  title: string;
  items: Item[];
}

/** Room between the menu and the window's edge. */
const EDGE = 8;

export function InsertMenu(props: InsertMenuProps) {
  const { editorRef, hasMedia = false, large = false, compact = false, onOpenChange } = props;
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const savedRangeRef = useRef<Range | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number; below: boolean } | null>(null);

  // Two columns, so the whole menu fits even the smallest window; placed where all of it shows,
  // measured before the first paint.
  useLayoutEffect(() => {
    if (!open || !buttonRef.current || !menuRef.current) return;
    const r = buttonRef.current.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = menuRef.current;
    const left = Math.max(EDGE, Math.min(r.left, window.innerWidth - w - EDGE));
    const below = r.bottom + 4 + h + EDGE <= window.innerHeight;
    const above = r.top - 4 - h >= EDGE;
    const top = below ? r.bottom + 4 : above ? r.top - 4 - h : Math.max(EDGE, window.innerHeight - h - EDGE);
    setPlace({ left, top, below: below || !above });
  }, [open]);

  // Once placed: a hidden menu (the measuring pass) can't take focus.
  const placed = place !== null;
  useEffect(() => {
    if (placed) menuRef.current?.querySelector<HTMLElement>("[data-menu-item]")?.focus({ preventScroll: true });
  }, [placed]);

  const restoreCaret = () => {
    const ed = editorRef?.current;
    if (!ed) return;
    ed.focus();
    const sel = window.getSelection();
    if (!sel || !savedRangeRef.current) return;
    try {
      sel.removeAllRanges();
      sel.addRange(savedRangeRef.current);
    } catch {
      /* the range left the document */
    }
  };

  const closeMenu = (backToNote = false) => {
    setOpen(false);
    setPlace(null);
    onOpenChange?.(false);
    if (backToNote) restoreCaret();
  };

  useEffect(() => {
    if (!open) return;
    // Capture phase, and stopped there: Escape closes the menu only, not the note sheet around it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true);
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open]);

  const handleToggle = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (open) {
      closeMenu(true);
      return;
    }
    const ed = editorRef?.current;
    const sel = window.getSelection();
    if (ed && sel && sel.rangeCount > 0 && ed.contains(sel.anchorNode)) {
      savedRangeRef.current = sel.getRangeAt(0).cloneRange();
    }
    setOpen(true);
    onOpenChange?.(true);
  };

  const pick = (item: Item) => {
    closeMenu(item.inNote);
    item.run();
  };

  const sections: Section[][] = [
    [
      {
        title: "Blocks & Structure",
        items: [
          { label: "Table", icon: TableIcon, hint: "Ctrl+T", run: props.onInsertTable, inNote: true },
          { label: "Checklist", icon: ListChecksIcon, hint: "Ctrl+L", run: props.onInsertTask, inNote: true },
          ...(props.onSetDueDate
            ? [{ label: "Set due date", icon: CalendarBlankIcon, hint: "@today", run: props.onSetDueDate, inNote: true }]
            : []),
          { label: "Numbered list", icon: ListNumbersIcon, hint: "1.", run: props.onInsertOrderedList, inNote: true },
          { label: "Blockquote", icon: QuotesIcon, hint: ">", run: props.onInsertBlockquote, inNote: true },
          { label: "Code block", icon: TerminalWindowIcon, hint: "```", run: props.onInsertCode, inNote: true },
          { label: "Definition list", icon: BookOpenIcon, hint: ": def", run: props.onInsertDefinitionList, inNote: true },
          { label: "Attach image", icon: ImageIcon, hint: "Ctrl+V", run: props.onAttachImage, inNote: true },
        ],
      },
    ],
    [
      {
        title: "Text & Marks",
        items: [
          { label: "Inline code", icon: CodeIcon, hint: "`code`", run: props.onInsertInlineCode, inNote: true },
          { label: "Link", icon: LinkIcon, hint: "Ctrl+K", run: props.onInsertLink, inNote: true },
          { label: "Strikethrough", icon: TextStrikethroughIcon, hint: "~~text~~", run: props.onInsertStrikethrough, inNote: true },
          { label: "Highlight", icon: HighlighterIcon, hint: "==word==", run: props.onInsertHighlight, inNote: true },
          { label: "Subscript", icon: TextSubscriptIcon, hint: "~2~", title: "H~2~O", run: props.onInsertSubscript, inNote: true },
          { label: "Superscript", icon: TextSuperscriptIcon, hint: "^2^", title: "x^2^", run: props.onInsertSuperscript, inNote: true },
          { label: "Footnote", icon: BookmarkSimpleIcon, hint: "[^1]", run: props.onInsertFootnote, inNote: true },
        ],
      },
      ...(props.onSaveAsTemplate || props.onExportPdf
        ? [
            {
              title: "Note Actions",
              items: [
                ...(props.onSaveAsTemplate
                  ? [{ label: "Save as template", icon: LayoutIcon, run: props.onSaveAsTemplate, inNote: false }]
                  : []),
                ...(props.onExportPdf
                  ? [{ label: "Export as PDF", icon: FilePdfIcon, hint: "A4", run: props.onExportPdf, inNote: false }]
                  : []),
              ],
            },
          ]
        : []),
    ],
  ];

  /** Arrows walk the column, Left/Right cross to the other one, Home/End jump; Tab leaves. */
  const onMenuKey = (e: React.KeyboardEvent) => {
    const all = [...(menuRef.current?.querySelectorAll<HTMLElement>("[data-menu-item]") ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const go = (el: HTMLElement | undefined) => {
      e.preventDefault();
      el?.focus();
    };
    if (e.key === "ArrowDown") go(all[(at + 1) % all.length]);
    else if (e.key === "ArrowUp") go(all[(at - 1 + all.length) % all.length]);
    else if (e.key === "Home") go(all[0]);
    else if (e.key === "End") go(all[all.length - 1]);
    else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const col = Number(all[at]?.dataset.col ?? 0);
      const target = e.key === "ArrowRight" ? Math.min(col + 1, sections.length - 1) : Math.max(col - 1, 0);
      const here = all.filter((el) => Number(el.dataset.col) === col);
      const there = all.filter((el) => Number(el.dataset.col) === target);
      go(there[Math.min(Math.max(here.indexOf(all[at]), 0), there.length - 1)]);
    } else if (e.key === "Tab") {
      e.preventDefault();
      closeMenu(true);
    }
  };

  return (
    <div className="relative pointer-events-auto shrink-0">
      <button
        ref={buttonRef}
        type="button"
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={handleToggle}
        aria-label="Insert blocks & formatting"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Insert blocks, lists & markdown formatting"
        data-active={open || hasMedia || undefined}
        className={cx(
          "icon-btn cursor-pointer shrink-0 transition-colors duration-150 ease-out",
          large ? "!size-8.5" : compact ? "!size-6" : "!size-7",
          open && "!bg-white/20 !text-white",
        )}
      >
        <ListIcon size={large ? 15 : compact ? 12 : 13} weight="bold" />
      </button>

      {open &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-[9998]"
              // The menu took focus when it opened, so closing it any way hands the caret back.
              onPointerDown={(e) => {
                e.stopPropagation();
                closeMenu(true);
              }}
              onClick={(e) => {
                e.stopPropagation();
              }}
            />

            <div
              ref={menuRef}
              role="menu"
              aria-label="Insert"
              onKeyDown={onMenuKey}
              style={{
                position: "fixed",
                left: place?.left ?? 0,
                top: place?.top ?? 0,
                maxHeight: `calc(100vh - ${EDGE * 2}px)`,
                zIndex: 9999,
                // Hidden for the one layout pass that measures it, so it never flashes in the wrong spot.
                visibility: place ? "visible" : "hidden",
                transformOrigin: place?.below === false ? "left bottom" : "left top",
                animation: place ? "bubblePop 160ms cubic-bezier(0.16, 1, 0.3, 1) both" : undefined,
              }}
              className="grid w-[480px] max-w-[calc(100vw-16px)] grid-cols-2 gap-x-1.5 overflow-y-auto rounded-[15px] border border-white/15 bg-[#121317]/95 p-1.5 shadow-[0_25px_60px_rgba(0,0,0,0.95)] backdrop-blur-2xl select-none"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              {sections.map((column, col) => (
                <div key={col} className="flex min-w-0 flex-col gap-0.5">
                  {column.map((section, i) => (
                    <div key={section.title} role="group" aria-label={section.title} className="flex flex-col gap-0.5">
                      {i > 0 && <div className="my-1 h-px bg-white/[0.08]" />}
                      <div className="px-2.5 pt-1.5 pb-0.5 font-mono text-[9px] uppercase tracking-[0.12em] text-white/40">
                        {section.title}
                      </div>
                      {section.items.map((item) => (
                        <MenuRow key={item.label} item={item} col={col} onPick={pick} />
                      ))}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </>,
          document.body,
        )}
    </div>
  );
}

function MenuRow({ item, col, onPick }: { item: Item; col: number; onPick: (item: Item) => void }) {
  const ItemIcon = item.icon;
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      data-menu-item
      data-col={col}
      title={item.title}
      onClick={() => onPick(item)}
      className="group flex h-7.5 w-full items-center justify-between gap-3 rounded-[7px] px-2 text-[12px] text-ink-2 outline-none transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:bg-white/[0.08] focus-visible:text-white cursor-pointer"
    >
      <span className="flex min-w-0 items-center gap-2">
        <ItemIcon size={14} className="shrink-0 text-white/70 transition-colors group-hover:text-white group-focus-visible:text-white" />
        <span className="truncate">{item.label}</span>
      </span>
      {item.hint && (
        <kbd className="shrink-0 font-mono text-[9px] text-ink-4 bg-white/[0.06] border border-white/10 px-1.5 py-0.5 rounded">
          {item.hint}
        </kbd>
      )}
    </button>
  );
}
