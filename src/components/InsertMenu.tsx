import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BookOpenIcon,
  BookmarkSimpleIcon,
  CalendarBlankIcon,
  CodeIcon,
  HighlighterIcon,
  ImageIcon,
  LinkIcon,
  ListChecksIcon,
  ListNumbersIcon,
  PlusIcon,
  QuotesIcon,
  TableIcon,
  TerminalWindowIcon,
  TextStrikethroughIcon,
  TextSubscriptIcon,
  TextSuperscriptIcon,
  type Icon,
} from "@phosphor-icons/react";
import { cx } from "../lib/text";

/** What the note's insert menu and its `/` menu can do at the caret. */
export interface InsertActions {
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
}

export interface InsertItem {
  label: string;
  icon: Icon;
  hint?: string;
  title?: string;
  run: () => void;
}

export interface InsertGroup {
  title: string;
  items: InsertItem[];
}

/** The insert menu's two columns, which the `/` menu lists as one. */
export function insertGroups(a: InsertActions): InsertGroup[] {
  return [
    {
      title: "Blocks",
      items: [
        { label: "Table", icon: TableIcon, hint: "Ctrl+T", run: a.onInsertTable },
        { label: "Checklist", icon: ListChecksIcon, hint: "Ctrl+L", run: a.onInsertTask },
        ...(a.onSetDueDate ? [{ label: "Set due date", icon: CalendarBlankIcon, hint: "@today", run: a.onSetDueDate }] : []),
        { label: "Numbered list", icon: ListNumbersIcon, hint: "1.", run: a.onInsertOrderedList },
        { label: "Blockquote", icon: QuotesIcon, hint: ">", run: a.onInsertBlockquote },
        { label: "Code block", icon: TerminalWindowIcon, hint: "```", run: a.onInsertCode },
        { label: "Definition list", icon: BookOpenIcon, hint: ": def", run: a.onInsertDefinitionList },
        { label: "Attach image", icon: ImageIcon, hint: "Ctrl+V", run: a.onAttachImage },
      ],
    },
    {
      title: "Text",
      items: [
        { label: "Inline code", icon: CodeIcon, hint: "`code`", run: a.onInsertInlineCode },
        { label: "Link", icon: LinkIcon, hint: "Ctrl+K", run: a.onInsertLink },
        { label: "Strikethrough", icon: TextStrikethroughIcon, hint: "~~text~~", run: a.onInsertStrikethrough },
        { label: "Highlight", icon: HighlighterIcon, hint: "==word==", run: a.onInsertHighlight },
        { label: "Subscript", icon: TextSubscriptIcon, hint: "~2~", title: "H~2~O", run: a.onInsertSubscript },
        { label: "Superscript", icon: TextSuperscriptIcon, hint: "^2^", title: "x^2^", run: a.onInsertSuperscript },
        { label: "Footnote", icon: BookmarkSimpleIcon, hint: "[^1]", run: a.onInsertFootnote },
      ],
    },
  ];
}

interface InsertMenuProps {
  editorRef?: React.RefObject<HTMLElement | null>;
  actions: InsertActions;
  /** Actions on the whole note, for an editor with no note menu of its own (the dock's). */
  noteGroup?: InsertGroup;
  large?: boolean;
  compact?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** Room between the menu and the window's edge. */
const EDGE = 8;

export function InsertMenu(props: InsertMenuProps) {
  const { editorRef, large = false, compact = false, onOpenChange } = props;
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

  const groups = insertGroups(props.actions);
  const noteItems = new Set(props.noteGroup?.items ?? []);

  // An insert writes into the note, so the caret goes back where it was first.
  const pick = (item: InsertItem) => {
    closeMenu(!noteItems.has(item));
    item.run();
  };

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
      const target = e.key === "ArrowRight" ? Math.min(col + 1, groups.length - 1) : Math.max(col - 1, 0);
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
        aria-label="Insert"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Insert (or type / at the start of a line)"
        data-open={open || undefined}
        className={cx(
          "icon-btn cursor-pointer shrink-0 transition-colors duration-150 ease-out",
          large ? "!size-8.5" : compact ? "!size-6.5" : "!size-7",
        )}
      >
        <PlusIcon size={large ? 15 : compact ? 12 : 13} weight="bold" />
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
              }}
              className="ui-menu ui-insert-menu"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              {groups.map((group, col) => (
                <div key={group.title} role="group" aria-label={group.title} className="flex min-w-0 flex-col">
                  <div className="board-menu-caption">{group.title}</div>
                  {group.items.map((item) => (
                    <InsertRow key={item.label} item={item} col={col} onPick={pick} />
                  ))}
                  {col === groups.length - 1 && props.noteGroup && (
                    <>
                      <div className="mx-2 my-1 h-px bg-[var(--l-border)]" />
                      <div className="board-menu-caption">{props.noteGroup.title}</div>
                      {props.noteGroup.items.map((item) => (
                        <InsertRow key={item.label} item={item} col={col} onPick={pick} />
                      ))}
                    </>
                  )}
                </div>
              ))}
            </div>
          </>,
          document.body,
        )}
    </div>
  );
}

/** One action, its icon and the Markdown or keys that do the same. */
export function InsertRow({
  item,
  col,
  active,
  onPick,
  onHover,
}: {
  item: InsertItem;
  col?: number;
  active?: boolean;
  onPick: (item: InsertItem) => void;
  onHover?: () => void;
}) {
  const ItemIcon = item.icon;
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      data-menu-item
      data-col={col}
      data-active={active || undefined}
      title={item.title}
      // Keeps the caret in the note for the `/` menu, which never takes focus.
      onMouseDown={(e) => e.preventDefault()}
      onMouseEnter={onHover}
      onClick={() => onPick(item)}
      className="ui-menu-item ui-insert-row"
    >
      <ItemIcon size={15} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.hint && <kbd className="ui-insert-hint">{item.hint}</kbd>}
    </button>
  );
}
