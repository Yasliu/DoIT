import {
  FunnelSimpleIcon as ListFilter,
  MagnifyingGlassIcon as Search,
  PlusIcon as Plus,
  XIcon as X,
} from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import type { NoteItem } from "../../api/tauriBridge";
import { useGrowingList } from "../../hooks/useGrowingList";
import { classifyDueDate, formatDueDateLabel, nextOpenDueDate } from "../../lib/taskDates";
import { accentFor, cleanText, cx, relativeShort } from "../../lib/text";

interface ModernDockHomeProps {
  notes: NoteItem[];
  shelves: string[];
  filter: string;
  onFilter: (value: string) => void;
  shelf: string | null;
  onShelf: (shelf: string | null) => void;
  shelvesOpen: boolean;
  onToggleShelves: () => void;
  onOpen: (id: string) => void;
  onNoteMenu: (event: React.MouseEvent, note: NoteItem) => void;
  /** A task typed at the bottom, for Quick Tasks; `@today` and `!high` work as in a note. */
  onQuickAdd: (text: string) => void;
}

/**
 * The dock panel's home: search (Up and Down pick a note, Enter opens it), an optional shelf
 * filter, the notes with their task progress and next due date, and a field that adds a task.
 */
export function ModernDockHome(props: ModernDockHomeProps) {
  const { notes, shelves, filter, shelf } = props;
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null);
  const shown = useGrowingList(notes.length, sentinel);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [index, setIndex] = useState(0);
  const [keyed, setKeyed] = useState(false);
  const [task, setTask] = useState("");
  const at = Math.min(index, Math.max(0, notes.length - 1));
  // A highlighted row says which note Enter opens: once there is a search, or the arrows moved.
  const showActive = keyed || filter.trim() !== "";

  useEffect(() => setIndex(0), [filter, shelf]);
  useEffect(() => {
    if (showActive) listRef.current?.querySelector(`[data-index="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at, showActive]);

  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setKeyed(true);
      setIndex(Math.max(0, Math.min(notes.length - 1, at + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Enter" && notes[at]) {
      props.onOpen(notes[at].id);
    } else if (e.key === "Escape" && filter) {
      // The first Escape clears the search; the next one closes the panel.
      e.stopPropagation();
      props.onFilter("");
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-1">
      <label className="ui-dock-search">
        <Search size={15} className="shrink-0 text-ink-3" />
        <input
          autoFocus
          value={filter}
          onChange={(e) => props.onFilter(e.target.value)}
          onKeyDown={onSearchKey}
          placeholder={shelf ? `Search ${cleanText(shelf)}` : "Search notes"}
          aria-label="Search notes"
          aria-activedescendant={showActive && notes[at] ? `dock-note-${notes[at].id}` : undefined}
          spellCheck={false}
        />
        {filter && (
          <button type="button" className="ui-icon-button size-6!" onClick={() => props.onFilter("")} aria-label="Clear search">
            <X size={13} />
          </button>
        )}
        <button
          type="button"
          className={cx("ui-icon-button size-7!", (props.shelvesOpen || shelf) && "text-ink-1! bg-[var(--hover)]")}
          onClick={props.onToggleShelves}
          aria-expanded={props.shelvesOpen}
          aria-label="Filter by shelf"
          title="Filter by shelf"
        >
          <ListFilter size={15} />
        </button>
      </label>

      {props.shelvesOpen && (
        <div
          className="ui-dock-shelves"
          role="radiogroup"
          aria-label="Shelf"
          // One line that scrolls sideways; a mouse wheel scrolls it too.
          onWheel={(e) => {
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
          }}
        >
          {[null, ...shelves].map((name) => {
            const on = shelf === name || (name !== null && shelf?.toLowerCase() === name.toLowerCase());
            return (
              <button
                key={name ?? "__all__"}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => props.onShelf(name)}
                className={cx("ui-chip", on && "is-on")}
              >
                {name === null ? "All" : cleanText(name)}
              </button>
            );
          })}
        </div>
      )}

      <div ref={listRef} role="listbox" aria-label="Notes" className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 [scrollbar-width:none]">
        {notes.length === 0 ? (
          <p className="px-2 py-8 text-center text-[13px] text-ink-3">{filter ? "No matches" : "No notes yet"}</p>
        ) : (
          notes.slice(0, shown).map((note, i) => (
            <NoteRow
              key={note.id}
              note={note}
              shelves={shelves}
              index={i}
              active={showActive && i === at}
              onOpen={() => props.onOpen(note.id)}
              onMenu={(e) => props.onNoteMenu(e, note)}
            />
          ))
        )}
        <div ref={setSentinel} aria-hidden="true" />
      </div>

      <form
        className="ui-dock-capture"
        onSubmit={(e) => {
          e.preventDefault();
          if (!task.trim()) return;
          props.onQuickAdd(task);
          setTask("");
        }}
      >
        <Plus size={14} className="shrink-0 text-ink-3" />
        <input
          value={task}
          onChange={(e) => setTask(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && task) {
              e.stopPropagation();
              setTask("");
            }
          }}
          placeholder="Add a task (@today, !high)"
          aria-label="Add a task to Quick Tasks"
          spellCheck={false}
        />
      </form>
    </div>
  );
}

/** A note in the list: title and time, then its shelf, its task progress and its next due date. */
function NoteRow({
  note,
  shelves,
  index,
  active,
  onOpen,
  onMenu,
}: {
  note: NoteItem;
  shelves: string[];
  index: number;
  active: boolean;
  onOpen: () => void;
  onMenu: (event: React.MouseEvent) => void;
}) {
  const tasks = note.content.filter((item) => item.is_todo);
  const done = tasks.filter((item) => item.completed).length;
  const due = nextOpenDueDate(note.content);
  return (
    <button
      type="button"
      role="option"
      id={`dock-note-${note.id}`}
      aria-selected={active}
      data-index={index}
      data-active={active || undefined}
      onClick={onOpen}
      onContextMenu={onMenu}
      className="ui-dock-row"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-medium text-ink-1">{cleanText(note.title) || "Untitled"}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-ink-3">
          <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: accentFor(note.category, shelves) }} />
          <span className="truncate">
            {cleanText(note.category)}
            {note.is_settled ? " · Settled" : ""}
          </span>
          {tasks.length > 0 && (
            <span className="shrink-0 tabular-nums">
              · {done} of {tasks.length} done
            </span>
          )}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1 self-start pt-0.5">
        <span className="text-[12px] tabular-nums text-ink-3">{relativeShort(note.last_edited)}</span>
        {due && (
          <span className="ui-due-chip" data-due-state={classifyDueDate(due)}>
            {formatDueDateLabel(due)}
          </span>
        )}
      </span>
    </button>
  );
}
