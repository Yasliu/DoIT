import {
  CaretDownIcon as ChevronDown,
  PaletteIcon as Palette,
  PlusIcon as Plus,
  TrashIcon as Trash2,
} from "@phosphor-icons/react";
import type { PointerEvent as ReactPointerEvent } from "react";
import React, { useEffect, useMemo, useState } from "react";
import type { NoteItem } from "../api/tauriBridge";
import { EAGER_SHELVES, SHELF_PAGE, pageOf, placeholderHeight } from "../lib/shelfPage";
import { useSeenOnce } from "../hooks/useSeenOnce";
import { useStillAbove } from "../hooks/useStillAbove";
import { accentFor, cleanText, cx, densityOf } from "../lib/text";
import { CATEGORY_ICONS, getCategoryIconName } from "../lib/categoryIcons";
import { pick, text } from "../platform";
import { NoteTile } from "./NoteTile";

interface CategoryShelfProps {
  shelf: string;
  notes: NoteItem[];
  shelves: string[];
  /** Explicit masonry column count in Modern mode (avoids WebKit multi-column bugs). */
  columns?: number;
  collapsed: boolean;
  dropActive: boolean;
  draggingId: string | null;
  pressedId: string | null;
  landedId: string | null;
  reorderTargetId?: string | null;
  index: number;
  eager?: boolean;
  onToggleCollapse: (shelf: string) => void;
  onNewNote: (shelf: string) => void;
  onDeleteCategory?: (shelf: string) => void;
  onCategoryContextMenu?: (event: React.MouseEvent, shelf: string) => void;
  onOpenIconPicker?: (shelf: string) => void;
  onOpen: (note: NoteItem, rect: DOMRect, maximize?: boolean) => void;
  onArm: (event: ReactPointerEvent, note: NoteItem) => void;
  onToggleItem: (note: NoteItem, itemId: string) => void;
  onContextMenu?: (event: React.MouseEvent, note: NoteItem) => void;
  onToggleSettled?: (note: NoteItem) => void;
  onSelectTag?: (tag: string) => void;
}

/** Balances notes left-to-right into `colCount` masonry buckets by estimated card height. */
function distributeColumns(notes: readonly NoteItem[], colCount: number): NoteItem[][] {
  const buckets: NoteItem[][] = Array.from({ length: colCount }, () => []);
  const heights = new Array<number>(colCount).fill(0);
  for (const note of notes) {
    let shortest = 0;
    for (let i = 1; i < colCount; i++) {
      if (heights[i] < heights[shortest]) shortest = i;
    }
    buckets[shortest].push(note);
    heights[shortest] += densityOf(note).minHeight + 12;
  }
  return buckets;
}

/** The shelves rise in only the first time the canvas shows them, not on every return to it. */
let shelvesHaveRisen = false;

function CategoryShelfComponent({
  shelf,
  notes,
  shelves,
  columns,
  collapsed,
  dropActive,
  draggingId,
  pressedId,
  landedId,
  reorderTargetId,
  index,
  eager = false,
  onToggleCollapse,
  onNewNote,
  onDeleteCategory,
  onCategoryContextMenu,
  onOpenIconPicker,
  onOpen,
  onArm,
  onToggleItem,
  onContextMenu,
  onToggleSettled,
  onSelectTag,
}: CategoryShelfProps) {
  const [, setIconsVersion] = useState(0);
  const [rises] = useState(() => !shelvesHaveRisen);
  useEffect(() => {
    shelvesHaveRisen = true;
  }, []);
  const [shown, setShown] = useState(SHELF_PAGE);
  const page = pageOf(notes, shown, landedId);
  const hidden = notes.length - page.length;
  // Shelves past the first screen build their cards only as the user scrolls near them.
  const [sectionEl, setSectionEl] = useState<HTMLElement | null>(null);
  const near = useSeenOnce(sectionEl);
  useStillAbove(sectionEl, !eager && index >= EAGER_SHELVES);
  const render = Boolean(eager) || index < EAGER_SHELVES || near;
  const columnBuckets = useMemo(
    () => (columns ? distributeColumns(page, columns) : null),
    [page, columns],
  );

  useEffect(() => {
    const handleUpdate = () => setIconsVersion((v) => v + 1);
    window.addEventListener("category-icons-changed", handleUpdate);
    return () => window.removeEventListener("category-icons-changed", handleUpdate);
  }, []);

  const iconKey = getCategoryIconName(shelf);
  const CustomIcon = iconKey && iconKey !== "dot" ? CATEGORY_ICONS[iconKey] : null;
  const accent = accentFor(shelf, shelves);

  return (
    <section
      ref={setSectionEl}
      data-shelf={shelf}
      className={cx(
        "group/section relative -mx-3 rounded-[22px] px-3 pb-3 pt-1 transition-colors duration-300",
        dropActive && "bg-white/[0.035]",
      )}
      style={
        rises
          ? { animation: "rise 200ms cubic-bezier(0.23,1,0.32,1) backwards", animationDelay: `${Math.min(index, 8) * 40}ms` }
          : undefined
      }
    >
      <div data-slot="shelf-head" className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => onToggleCollapse(shelf)}
          onContextMenu={(e) => {
            if (!onCategoryContextMenu || shelf.toLowerCase() === "uncategorized") return;
            e.preventDefault();
            onCategoryContextMenu(e, shelf);
          }}
          className="group/head flex min-w-0 items-center gap-2.5"
          aria-expanded={!collapsed}
        >
          {CustomIcon ? (
            <span
              onClick={(e) => {
                if (onOpenIconPicker && shelf.toLowerCase() !== "uncategorized") {
                  e.stopPropagation();
                  onOpenIconPicker(shelf);
                }
              }}
              className="size-5 rounded-[6px] bg-white/[0.06] flex items-center justify-center shrink-0 hover:scale-105 transition-transform duration-150 ease-[var(--ease-out)]"
              title={shelf.toLowerCase() !== "uncategorized" ? "Click to change icon" : undefined}
            >
              <CustomIcon size={13} style={{ color: accent }} />
            </span>
          ) : (
            <span
              onClick={(e) => {
                if (onOpenIconPicker && shelf.toLowerCase() !== "uncategorized") {
                  e.stopPropagation();
                  onOpenIconPicker(shelf);
                }
              }}
              className="size-2 rounded-full shrink-0"
              style={{ backgroundColor: accent }}
              title={shelf.toLowerCase() !== "uncategorized" ? "Click to choose icon" : undefined}
            />
          )}

          <h2 className="truncate text-[14px] font-medium tracking-[-0.008em] text-ink-1 transition-colors group-hover/head:text-white">
            {cleanText(shelf)}
          </h2>
          <span data-slot="shelf-count" className="font-mono text-[9.5px] tabular-nums tracking-[0.08em] text-ink-4">
            {pick(String(notes.length).padStart(2, "0"), String(notes.length))}
          </span>
        </button>

        <span className="shelf-rule" />

        <button
          type="button"
          onClick={() => onNewNote(shelf)}
          className="ghost !h-7 !px-1.5 opacity-0 transition-opacity duration-200 group-hover/section:opacity-100 focus-visible:opacity-100"
          style={{ opacity: dropActive ? 1 : undefined }}
          aria-label={`New note in ${shelf}`}
        >
          <Plus size={13} />
          <span className="text-[11px]">Note</span>
        </button>

        {shelf.toLowerCase() !== "uncategorized" && onOpenIconPicker && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenIconPicker(shelf);
            }}
            className="ghost !size-7 !p-0 !inline-flex !items-center !justify-center opacity-0 transition-opacity duration-200 group-hover/section:opacity-100 hover:text-white focus-visible:opacity-100"
            title={`Change icon for ${shelf}`}
            aria-label={`Change icon for ${shelf}`}
          >
            <Palette size={12.5} />
          </button>
        )}

        {shelf.toLowerCase() !== "uncategorized" && onDeleteCategory && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDeleteCategory(shelf);
            }}
            className={`ghost !size-7 !p-0 !inline-flex !items-center !justify-center opacity-0 transition-opacity duration-200 group-hover/section:opacity-100 focus-visible:opacity-100 ${pick("hover:text-red-400", "hover:!text-red-400 hover:!bg-red-500/10")}`}
            title={`Delete ${shelf} category`}
            aria-label={`Delete ${shelf} category`}
          >
            <Trash2 size={12} />
          </button>
        )}

        <button
          type="button"
          onClick={() => onToggleCollapse(shelf)}
          aria-label={collapsed ? "Expand shelf" : "Collapse shelf"}
          className="grid size-6 shrink-0 place-items-center rounded-md text-ink-4 transition-colors hover:bg-white/[0.06] hover:text-ink-1"
        >
          <ChevronDown
            size={13}
            style={{
              transform: collapsed ? "rotate(-90deg)" : "rotate(0deg)",
              transition: "transform 160ms cubic-bezier(0.23,1,0.32,1)",
            }}
          />
        </button>
      </div>

      <div
        className="grid"
        style={{
          gridTemplateRows: collapsed ? "0fr" : "1fr",
          transition: "grid-template-rows 200ms cubic-bezier(0.23,1,0.32,1)",
        }}
      >
        <div className="min-h-0 overflow-hidden">
          {columns !== undefined ? (
            notes.length === 0 ? (
              <div data-slot="shelf-grid" data-masonry="true" className="pb-1 pt-2">
                <button
                  type="button"
                  onClick={() => onNewNote(shelf)}
                  data-slot="empty-shelf"
                  className={cx(
                    "w-full rounded-[18px] px-5 py-7 text-left transition-colors duration-200",
                    "shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)] hover:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.16)]",
                    dropActive && "bg-white/[0.04]",
                  )}
                >
                  <p className="text-[12.5px] text-ink-3">
                    {dropActive ? "Release to move this note here." : text.emptyShelf}
                  </p>
                  <p className="mt-1 font-mono text-[9.5px] uppercase tracking-[0.1em] text-ink-4">
                    {text.emptyShelfAction}
                  </p>
                </button>
              </div>
            ) : !render ? (
              <div data-slot="shelf-grid" data-masonry="true" className="pb-1 pt-2">
                <div style={{ height: placeholderHeight(page.length) }} aria-hidden="true" />
              </div>
            ) : columns <= 1 ? (
              <div data-slot="shelf-grid" data-masonry="true" className="flex flex-col gap-3 pb-1 pt-2">
                {page.map((note) => (
                  <NoteTile
                    key={note.id}
                    note={note}
                    shelves={shelves}
                    pressed={pressedId === note.id}
                    dragging={draggingId === note.id}
                    landed={landedId === note.id}
                    reorderTarget={reorderTargetId === note.id}
                    onOpen={onOpen}
                    onArm={onArm}
                    onToggleItem={onToggleItem}
                    onContextMenu={onContextMenu}
                    onToggleSettled={onToggleSettled}
                    onSelectTag={onSelectTag}
                  />
                ))}
              </div>
            ) : (
              <div
                data-slot="shelf-grid"
                data-masonry="true"
                className="grid items-start gap-3 pb-1 pt-2"
                style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
              >
                {(columnBuckets ?? []).map((colNotes, colIdx) => (
                  <div key={colIdx} className="flex min-w-0 flex-col gap-3">
                    {colNotes.map((note) => (
                      <NoteTile
                        key={note.id}
                        note={note}
                        shelves={shelves}
                        pressed={pressedId === note.id}
                        dragging={draggingId === note.id}
                        landed={landedId === note.id}
                        reorderTarget={reorderTargetId === note.id}
                        onOpen={onOpen}
                        onArm={onArm}
                        onToggleItem={onToggleItem}
                        onContextMenu={onContextMenu}
                        onToggleSettled={onToggleSettled}
                        onSelectTag={onSelectTag}
                      />
                    ))}
                  </div>
                ))}
              </div>
            )
          ) : (
            <div data-slot="shelf-grid" className="grid grid-cols-12 grid-flow-row-dense gap-3.5 auto-rows-[minmax(130px,auto)] pb-1 pt-3.5">
              {notes.length === 0 ? (
                <button
                  type="button"
                  onClick={() => onNewNote(shelf)}
                  data-slot="empty-shelf"
                  className={cx(
                    "col-span-12 rounded-[18px] px-5 py-7 text-left transition-colors duration-200",
                    "shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)] hover:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.16)]",
                    dropActive && "bg-white/[0.04]",
                  )}
                >
                  <p className="text-[12.5px] text-ink-3">
                    {dropActive ? "Release to move this note here." : text.emptyShelf}
                  </p>
                  <p className="mt-1 font-mono text-[9.5px] uppercase tracking-[0.1em] text-ink-4">
                    {text.emptyShelfAction}
                  </p>
                </button>
              ) : !render ? (
                <div className="col-span-12" style={{ height: placeholderHeight(page.length) }} aria-hidden="true" />
              ) : (
                page.map((note) => (
                  <NoteTile
                    key={note.id}
                    note={note}
                    shelves={shelves}
                    pressed={pressedId === note.id}
                    dragging={draggingId === note.id}
                    landed={landedId === note.id}
                    reorderTarget={reorderTargetId === note.id}
                    onOpen={onOpen}
                    onArm={onArm}
                    onToggleItem={onToggleItem}
                    onContextMenu={onContextMenu}
                    onToggleSettled={onToggleSettled}
                    onSelectTag={onSelectTag}
                  />
                ))
              )}
            </div>
          )}
          {hidden > 0 && (
            <button type="button" onClick={() => setShown((n) => n + SHELF_PAGE)} className="ghost mt-2 !h-8 text-[12px]">
              Show {Math.min(hidden, SHELF_PAGE)} more of {hidden.toLocaleString()}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

export const CategoryShelf = React.memo(CategoryShelfComponent);
