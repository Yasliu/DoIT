import { DotsThreeIcon } from "@phosphor-icons/react";
import { TextIcon } from "../ui/ShelfIcon";
import type { PointerEvent as ReactPointerEvent } from "react";
import React, { useEffect, useState } from "react";
import type { NoteItem } from "../../api/tauriBridge";
import { EAGER_SHELVES, SHELF_PAGE, pageOf, placeholderHeight } from "../../lib/shelfPage";
import { useSeenOnce } from "../../hooks/useSeenOnce";
import { useStillAbove } from "../../hooks/useStillAbove";
import { useShelfMarks } from "../../lib/shelfMarks";
import { ShelfIcon } from "../ui/ShelfIcon";
import { cleanText } from "../../lib/text";
import { cn } from "@/lib/utils";
import { Btn, Glyph } from "../ui";
import { NoteCard } from "./NoteCard";

interface ShelfSectionProps {
  shelf: string;
  notes: NoteItem[];
  collapsed: boolean;
  dropActive: boolean;
  draggingId: string | null;
  pressedId: string | null;
  landedId: string | null;
  reorderTargetId?: string | null;
  index: number;
  eager?: boolean;
  /** In the settled view, sections only list; they do not offer new notes. */
  readOnly?: boolean;
  onToggleCollapse: (shelf: string) => void;
  onNewNote: (shelf: string) => void;
  onShelfMenu?: (event: React.MouseEvent, shelf: string) => void;
  onOpen: (note: NoteItem, rect: DOMRect, maximize?: boolean) => void;
  onArm: (event: ReactPointerEvent, note: NoteItem) => void;
  onToggleItem: (note: NoteItem, itemId: string) => void;
  onContextMenu?: (event: React.MouseEvent, note: NoteItem) => void;
  onToggleSettled?: (note: NoteItem) => void;
  onSelectTag?: (tag: string) => void;
}

/** The shelves rise in only the first time the canvas shows them, not on every return to it. */
let shelvesHaveRisen = false;

/** One shelf on the canvas: a ruled heading, then its cards. Also a drop target for dragged notes. */
function ShelfSectionComponent(props: ShelfSectionProps) {
  const { shelf, notes, collapsed, dropActive, index, eager = false } = props;
  useShelfMarks();
  const [rises] = useState(() => !shelvesHaveRisen);
  useEffect(() => {
    shelvesHaveRisen = true;
  }, []);
  const editable = shelf.toLowerCase() !== "uncategorized";
  const [shown, setShown] = useState(SHELF_PAGE);
  const page = pageOf(notes, shown, props.landedId);
  const hidden = notes.length - page.length;
  // Shelves past the first screen build their cards only as the user scrolls near them.
  const [sectionEl, setSectionEl] = useState<HTMLElement | null>(null);
  const near = useSeenOnce(sectionEl);
  useStillAbove(sectionEl, !eager && index >= EAGER_SHELVES);
  const render = Boolean(eager) || index < EAGER_SHELVES || near;

  return (
    <section
      ref={setSectionEl}
      data-shelf={shelf}
      data-drop={dropActive || undefined}
      className="tm-shelf group/section -mx-5 px-5 pb-4 transition-colors duration-200"
      style={rises ? { animation: "tm-in 200ms cubic-bezier(0.23,1,0.32,1) backwards", animationDelay: `${Math.min(index, 8) * 40}ms` } : undefined}
    >
      <div className="flex h-10 items-center gap-[1.5ch]">
        <button
          type="button"
          onClick={() => props.onToggleCollapse(props.shelf)}
          onContextMenu={(e) => {
            if (!editable || !props.onShelfMenu) return;
            e.preventDefault();
            props.onShelfMenu(e, shelf);
          }}
          aria-expanded={!collapsed}
          className="flex min-w-0 items-center gap-[1ch] whitespace-nowrap hover:text-graph-accent"
        >
          <span className="w-[2ch] text-center text-graph-muted">{collapsed ? "▸" : "▾"}</span>
          <span className="text-graph-accent"><ShelfIcon shelf={shelf} /></span>
          <h2 className="truncate font-semibold">{cleanText(shelf)}</h2>
        </button>
        <span aria-hidden="true" className="graph-rule min-w-[4ch] flex-1" />
        {!props.readOnly && (
          <span className={cn("flex items-center gap-[1ch] transition-opacity duration-150", !dropActive && "opacity-0 group-hover/section:opacity-100 focus-within:opacity-100")}>
            <Btn onClick={() => props.onNewNote(shelf)} aria-label={`New note in ${shelf}`}>
              + note
            </Btn>
            {editable && props.onShelfMenu && (
              <Glyph label={`${cleanText(shelf)} options`} size="sm" onClick={(e) => props.onShelfMenu?.(e, shelf)}>
                <TextIcon icon={DotsThreeIcon} />
              </Glyph>
            )}
          </span>
        )}
      </div>

      <div className="grid transition-[grid-template-rows] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]" style={{ gridTemplateRows: collapsed ? "0fr" : "1fr" }}>
        <div className="@container min-h-0 overflow-hidden">
          <div className="tm-grid px-[1px] pb-2 pt-6">
            {notes.length === 0 ? (
              <button
                type="button"
                onClick={() => props.onNewNote(shelf)}
                className="graph-frame col-span-full flex h-[96px] items-center px-5 text-left text-graph-muted hover:text-foreground"
              >
                {dropActive ? "Drop to move the note here" : "+ new note"}
              </button>
            ) : !render ? (
              <div className="col-span-full" style={{ height: placeholderHeight(page.length) }} aria-hidden="true" />
            ) : (
              page.map((note) => (
                <NoteCard
                  key={note.id}
                  note={note}
                  pressed={props.pressedId === note.id}
                  dragging={props.draggingId === note.id}
                  landed={props.landedId === note.id}
                  reorderTarget={props.reorderTargetId === note.id}
                  onOpen={props.onOpen}
                  onArm={props.onArm}
                  onToggleItem={props.onToggleItem}
                  onContextMenu={props.onContextMenu}
                  onToggleSettled={props.onToggleSettled}
                  onSelectTag={props.onSelectTag}
                />
              ))
            )}
          </div>
          {hidden > 0 && (
            <Btn onClick={() => setShown((n) => n + SHELF_PAGE)} className="mt-2">
              show {Math.min(hidden, SHELF_PAGE)} more of {hidden.toLocaleString()}
            </Btn>
          )}
        </div>
      </div>
    </section>
  );
}

export const ShelfSection = React.memo(ShelfSectionComponent);
