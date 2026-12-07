import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { Reorder } from "motion/react";
import { cn } from "@/lib/utils";
import { useShelfMarks } from "../../lib/shelfMarks";
import { CalendarDotsIcon, ChartBarIcon, CheckCircleIcon, DotsThreeIcon, FolderPlusIcon, GearIcon, HashIcon, TrashIcon } from "@phosphor-icons/react";
import { ShelfIcon, TextIcon } from "../ui/ShelfIcon";
import type { WorkspaceTagSummary } from "../../lib/tags";
import { cleanText } from "../../lib/text";
import { useMoreBelow } from "../../hooks/useMoreBelow";
import { Glyph } from "../ui";

export type CanvasView = { kind: "shelf"; shelf: string | null } | { kind: "settled" } | { kind: "overview" } | { kind: "trash" } | { kind: "settings" };

interface ShelfIndexProps {
  shelves: string[];
  counts: Record<string, number>;
  total: number;
  settledCount: number;
  trashCount?: number;
  tags?: WorkspaceTagSummary[];
  activeTag?: string | null;
  view: CanvasView;
  /** Collapsed, it is a rail of marks. */
  open: boolean;
  onView: (view: CanvasView) => void;
  onSelectTag?: (tag: string | null) => void;
  onToday?: () => void;
  onNewShelf: () => void;
  onShelfMenu: (event: React.MouseEvent, shelf: string) => void;
  /** The shelves (without Uncategorized, which stays last) in their new order. */
  onReorderShelves: (order: string[]) => void;
}

const isUncategorized = (shelf: string) => shelf.toLowerCase() === "uncategorized";

/**
 * The left index: every shelf with its count, then the views that are not shelves. Memoized: the
 * canvas renders on every key typed in a note, and the index rarely changes.
 */
export const ShelfIndex = memo(function ShelfIndex(props: ShelfIndexProps) {
  const { shelves, counts, total, settledCount, trashCount = 0, tags = [], activeTag = null, view, open } = props;
  useShelfMarks();
  const [listEl, setListEl] = useState<HTMLElement | null>(null);
  const moreBelow = useMoreBelow(listEl);

  const movable = shelves.filter((shelf) => !isUncategorized(shelf));
  const [order, setOrder] = useState(movable);
  const dragging = useRef(false);
  const justDragged = useRef(false);
  useEffect(() => {
    if (!dragging.current) setOrder(movable);
  }, [movable.join("\u0000")]);

  const commit = (next: string[]) => {
    if (next.join("\u0000") !== movable.join("\u0000")) props.onReorderShelves(next);
  };
  const move = (shelf: string, by: number) => {
    const from = order.indexOf(shelf);
    const to = from + by;
    if (from < 0 || to < 0 || to >= order.length) return;
    const next = [...order];
    next.splice(to, 0, ...next.splice(from, 1));
    setOrder(next);
    commit(next);
  };

  const isActive = (target: CanvasView) => {
    if (activeTag && target.kind === "shelf") return false;
    if (target.kind !== view.kind) return false;
    return target.kind !== "shelf" || view.kind !== "shelf" || target.shelf === view.shelf;
  };

  const row = (target: CanvasView, mark: ReactNode, label: string, count: number | null, shelf?: string, sortable = false) => {
    const active = isActive(target);
    const editable = shelf !== undefined && !isUncategorized(shelf);
    return (
      <button
        type="button"
        data-active={active || undefined}
        onClick={() => {
          // A drag ends with a pointer release over the row; that is not a click.
          if (justDragged.current) {
            justDragged.current = false;
            return;
          }
          props.onView(target);
        }}
        onKeyDown={(e) => {
          if (!sortable || !shelf || !e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
          e.preventDefault();
          move(shelf, e.key === "ArrowUp" ? -1 : 1);
        }}
        onContextMenu={(e) => {
          if (!editable) return;
          e.preventDefault();
          props.onShelfMenu(e, shelf!);
        }}
        title={open ? undefined : label}
        aria-current={active || undefined}
        aria-description={sortable ? "Drag, or press Alt+Up or Alt+Down, to reorder" : undefined}
        className={cn(
          "group/row flex h-9 w-full items-center gap-[1ch] px-[14px] text-left whitespace-nowrap transition-colors",
          active ? "bg-invert text-background" : "hover:bg-hover",
        )}
      >
        {(mark || !open) && <span className={cn("w-[24px] shrink-0 text-center", active ? "" : "text-graph-accent")}>{mark || label.slice(0, 1)}</span>}
        <span className={cn("min-w-0 flex-1 truncate transition-opacity duration-150", open ? "opacity-100" : "pointer-events-none opacity-0")}>
          {label}
        </span>
        {count !== null && (
          <span className={cn("shrink-0 tabular-nums transition-opacity duration-150", open ? "opacity-100" : "pointer-events-none opacity-0", active ? "" : "text-graph-muted")}>
            {count}
          </span>
        )}
      </button>
    );
  };

  return (
    <aside
      aria-label="Shelves"
      className={cn("tm-rule-r flex h-full shrink-0 flex-col overflow-hidden pb-4 pt-2 transition-[width] duration-[260ms] ease-[var(--ease-drawer)] motion-reduce:transition-none", open ? "w-[240px]" : "w-[52px]")}
    >
      <button
        type="button"
        onClick={props.onNewShelf}
        title={open ? undefined : "New shelf"}
        aria-label="New shelf"
        className="tm-rule-b mb-3 flex h-10 w-full shrink-0 items-center gap-[1ch] whitespace-nowrap px-[14px] text-left text-graph-muted transition-colors hover:bg-hover hover:text-foreground"
      >
        <span className="w-[24px] shrink-0 text-center">
          <TextIcon icon={FolderPlusIcon} />
        </span>
        <span className={cn("transition-opacity duration-150", open ? "opacity-100" : "pointer-events-none opacity-0")}>new shelf</span>
      </button>
      <nav
        ref={setListEl}
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
        // Fades the last row while there is more below, so a cut at a row boundary reads as "more".
        style={moreBelow ? { maskImage: "linear-gradient(to bottom, #000 calc(100% - 32px), transparent)" } : undefined}
      >
        {props.onToday && (
          <button
            type="button"
            onClick={props.onToday}
            title="Today's daily note (Ctrl+D)"
            className="flex h-9 w-full items-center gap-[1ch] px-[14px] text-left whitespace-nowrap text-graph-muted transition-colors hover:bg-hover hover:text-foreground"
          >
            <span className="w-[24px] shrink-0 text-center text-graph-accent">
              <TextIcon icon={CalendarDotsIcon} />
            </span>
            <span className={cn("min-w-0 flex-1 truncate transition-opacity duration-150", open ? "opacity-100" : "pointer-events-none opacity-0")}>
              today
            </span>
          </button>
        )}
        {row({ kind: "shelf", shelf: null }, <ShelfIcon shelf={null} />, "all notes", total)}
        <Reorder.Group as="div" axis="y" values={order} onReorder={setOrder}>
          {order.map((shelf) => (
            <Reorder.Item
              key={shelf}
              as="div"
              value={shelf}
              data-shelf={shelf}
              className="group/shelf relative data-[drop-over]:outline data-[drop-over]:outline-1 data-[drop-over]:outline-dashed data-[drop-over]:outline-[var(--graph-accent)] data-[drop-over]:-outline-offset-1"
              onDragStart={() => {
                dragging.current = true;
                justDragged.current = true;
              }}
              onDragEnd={() => {
                dragging.current = false;
                commit(order);
                window.setTimeout(() => (justDragged.current = false), 0);
              }}
              whileDrag={{ backgroundColor: "var(--hover)" }}
              transition={{ duration: 0.18, ease: [0.215, 0.61, 0.355, 1] }}
            >
              {row({ kind: "shelf", shelf }, <ShelfIcon shelf={shelf} />, cleanText(shelf).toLowerCase(), counts[shelf] ?? 0, shelf, true)}
              {open && (
                <span className="absolute right-[0.5ch] top-1/2 hidden -translate-y-1/2 bg-background group-hover/shelf:block">
                  <Glyph label={`${cleanText(shelf)} options`} size="sm" onClick={(e) => props.onShelfMenu(e, shelf)}>
                    <TextIcon icon={DotsThreeIcon} />
                  </Glyph>
                </span>
              )}
            </Reorder.Item>
          ))}
        </Reorder.Group>
        {open && tags.length > 0 && props.onSelectTag && (
          <div className="tm-rule-t mt-2 pt-2">
            <div className="px-[14px] pb-1 text-[11px] uppercase tracking-[0.06em] text-graph-muted">tags</div>
            {tags.slice(0, 12).map((item) => {
              const selected = view.kind === "shelf" && activeTag === item.tag;
              return (
                <button
                  key={item.tag}
                  type="button"
                  data-active={selected || undefined}
                  onClick={() => props.onSelectTag?.(item.tag)}
                  title={`Filter notes by #${item.tag}`}
                  className={cn(
                    "flex h-8 w-full items-center gap-[1ch] px-[14px] text-left whitespace-nowrap text-[12.5px] transition-colors",
                    selected ? "bg-invert text-background" : "hover:bg-hover",
                  )}
                >
                  <span className={cn("w-[24px] shrink-0 text-center", selected ? "" : "text-graph-accent")}>
                    <TextIcon icon={HashIcon} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{item.tag}</span>
                  <span className={cn("shrink-0 tabular-nums", selected ? "" : "text-graph-muted")}>{item.count}</span>
                </button>
              );
            })}
          </div>
        )}
      </nav>

      <div className="tm-rule-t mt-3 pt-3">
        {shelves.filter(isUncategorized).map((shelf) => (
          <div key={shelf} data-shelf={shelf} className="data-[drop-over]:outline data-[drop-over]:outline-1 data-[drop-over]:outline-dashed data-[drop-over]:outline-[var(--graph-accent)]">
            {row({ kind: "shelf", shelf }, <ShelfIcon shelf={shelf} />, "uncategorized", counts[shelf] ?? 0, shelf)}
          </div>
        ))}
        {row({ kind: "settled" }, <TextIcon icon={CheckCircleIcon} />, "settled", settledCount)}
        {row({ kind: "overview" }, <TextIcon icon={ChartBarIcon} />, "overview", null)}
        {row({ kind: "trash" }, <TextIcon icon={TrashIcon} />, "trash", trashCount > 0 ? trashCount : null)}
        {row({ kind: "settings" }, <TextIcon icon={GearIcon} />, "settings", null)}
      </div>

    </aside>
  );
});
