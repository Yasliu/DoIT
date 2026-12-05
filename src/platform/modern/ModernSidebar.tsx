import { memo, useEffect, useRef, useState } from "react";
import { motion, Reorder } from "motion/react";
import {
  ChartBarIcon as BarChart3,
  CalendarDotsIcon as CalendarDays,
  CheckCircleIcon as CircleCheck,
  FolderPlusIcon as FolderPlus,
  HashIcon as Hash,
  DotsThreeIcon as MoreHorizontal,
  GearIcon as Settings,
  NotePencilIcon as SquarePen,
  TrashIcon as Trash2,
} from "@phosphor-icons/react";
import { Mark } from "../../components/Mark";
import type { WorkspaceTagSummary } from "../../lib/tags";
import type { AppUpdate } from "../../hooks/useAppUpdate";
import { UpdateButton } from "./UpdateButton";
import { useMoreBelow } from "../../hooks/useMoreBelow";
import { cleanText, cx } from "../../lib/text";
import { shelfIcon } from "./ModernSpotlight";

interface ModernSidebarProps {
  shelves: string[];
  counts: Record<string, number>;
  total: number;
  active: string | null;
  tags?: WorkspaceTagSummary[];
  activeTag?: string | null;
  isSettings: boolean;
  /** Collapsed, it is an icon rail; the toggle lives in the title bar. */
  open: boolean;
  settledCount: number;
  /** The Settled view is showing instead of a shelf. */
  settledOpen: boolean;
  /** The Overview dashboard is showing instead of a shelf. */
  overviewOpen: boolean;
  trashOpen?: boolean;
  trashCount?: number;
  onToday?: () => void;
  onOpenSettled: () => void;
  onOpenOverview: () => void;
  onOpenTrash?: () => void;
  onSelect: (shelf: string | null) => void;
  onSelectTag?: (tag: string | null) => void;
  onNewNote: () => void;
  onNewShelf: () => void;
  onOpenSettings: () => void;
  onShelfMenu: (event: React.MouseEvent, shelf: string) => void;
  /** The shelves (without Uncategorized, which stays last) in their new order. */
  onReorderShelves: (order: string[]) => void;
  /** Shown at the end of the brand row while the sidebar is open; the title bar marks it otherwise. */
  update: AppUpdate;
}

const isUncategorized = (shelf: string) => shelf.toLowerCase() === "uncategorized";

/** The modern sidebar, laid out like T3 Code's: create on top, the shelves, then Settings. */
/** Memoized: the app renders on every key typed in a note, and the sidebar rarely changes. */
export const ModernSidebar = memo(function ModernSidebar(props: ModernSidebarProps) {
  const { shelves, counts, total, active, tags = [], activeTag = null, isSettings, open, settledCount, settledOpen, overviewOpen, trashOpen = false, trashCount = 0 } = props;
  const [, setIconsVersion] = useState(0);

  useEffect(() => {
    const bump = () => setIconsVersion((v) => v + 1);
    window.addEventListener("category-icons-changed", bump);
    return () => window.removeEventListener("category-icons-changed", bump);
  }, []);

  // Shelves the user can drag; All notes stays first and Uncategorized last.
  const movable = shelves.filter((shelf) => !isUncategorized(shelf));
  const [order, setOrder] = useState(movable);
  const dragging = useRef(false);
  const [lifted, setLifted] = useState<string | null>(null);
  const justDragged = useRef(false);
  const [listEl, setListEl] = useState<HTMLElement | null>(null);
  const moreBelow = useMoreBelow(listEl);
  // Synced during render, not in an effect: an effect paints one frame without the shelves first,
  // and the Tags below them jump down when they land (most visibly as the workspace loads).
  const movableKey = movable.join("\u0000");
  const [syncedKey, setSyncedKey] = useState(movableKey);
  if (syncedKey !== movableKey && !dragging.current) {
    setSyncedKey(movableKey);
    setOrder(movable);
  }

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

  const row = (key: string | null, label: string, count: number, sortable: boolean) => {
    const selected = !isSettings && !settledOpen && !overviewOpen && !trashOpen && !activeTag && active === key;
    const editable = key !== null && !isUncategorized(key);
    return (
      <>
        <button
          type="button"
          className="ui-row"
          data-active={selected || undefined}
          onClick={() => {
            // A drag ends with a pointer release over the row; that is not a click.
            if (justDragged.current) {
              justDragged.current = false;
              return;
            }
            props.onSelect(key);
          }}
          onKeyDown={(e) => {
            if (!sortable || !e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
            e.preventDefault();
            move(key!, e.key === "ArrowUp" ? -1 : 1);
          }}
          onContextMenu={(e) => {
            if (!editable) return;
            e.preventDefault();
            props.onShelfMenu(e, key!);
          }}
          title={open ? undefined : label}
          aria-description={sortable ? "Drag, or press Alt+Up or Alt+Down, to reorder" : undefined}
        >
          {selected && (
            <motion.span layoutId="ui-selected-row" className="ui-row-selected" transition={{ type: "spring", duration: 0.3, bounce: 0.1 }} />
          )}
          <span className="ui-row-icon">{shelfIcon(key)}</span>
          {open && <span className="ui-row-label">{label}</span>}
          {open && <span className="ui-row-count">{count}</span>}
        </button>
        {open && editable && (
          <button
            type="button"
            className="ui-row-more ui-icon-button size-6!"
            aria-label={`${label} options`}
            onClick={(e) => props.onShelfMenu(e, key!)}
          >
            <MoreHorizontal size={14} />
          </button>
        )}
      </>
    );
  };

  return (
    <aside data-slot="sidebar" data-open={open} className="ui-sidebar">
      <div className="ui-sidebar-brand" data-tauri-drag-region>
        <Mark size={open ? 26 : 24} className="pointer-events-none shrink-0" />
        {open && <span className="pointer-events-none truncate text-[17px] font-semibold tracking-[-0.02em] text-ink-1">DoIT</span>}
        <UpdateButton update={props.update} showIcon={open} />
      </div>

      <div className="ui-sidebar-header">
        <button type="button" className="ui-create" onClick={props.onNewNote} title="New note (Ctrl N)" aria-label="New note">
          <SquarePen size={16} />
          {open && <span>New note</span>}
        </button>
        <button type="button" className="ui-create" onClick={props.onNewShelf} title="New shelf" aria-label="New shelf">
          <FolderPlus size={16} />
          {open && <span>New shelf</span>}
        </button>
      </div>

      <nav ref={setListEl} className="ui-sidebar-list" data-more={moreBelow || undefined} aria-label="Shelves">
        {props.onToday && (
          <div className="ui-row-wrap mb-0.5">
            <button
              type="button"
              className="ui-row"
              onClick={props.onToday}
              title="Today's daily note (Ctrl D)"
              aria-label="Today's daily note"
            >
              <span className="ui-row-icon">
                <CalendarDays size={16} />
              </span>
              {open && <span className="ui-row-label">Today</span>}
              {open && <span className="ui-row-count">Ctrl D</span>}
            </button>
          </div>
        )}
        <div className="ui-row-wrap">{row(null, "All notes", total, false)}</div>
        <Reorder.Group as="div" axis="y" values={order} onReorder={setOrder} className="flex flex-col gap-px">
          {order.map((shelf) => (
            <Reorder.Item
              key={shelf}
              as="div"
              value={shelf}
              className="ui-row-wrap"
              data-shelf={shelf}
              onDragStart={() => {
                dragging.current = true;
                justDragged.current = true;
                setLifted(shelf);
              }}
              onDragEnd={() => {
                dragging.current = false;
                setLifted(null);
                commit(order);
                // A release outside the row produces no click to swallow.
                window.setTimeout(() => (justDragged.current = false), 0);
              }}
              data-dragging={lifted === shelf || undefined}
              whileDrag={{ scale: 1.02 }}
              transition={{ type: "spring", duration: 0.25, bounce: 0.15 }}
              data-sortable
            >
              {row(shelf, cleanText(shelf), counts[shelf] ?? 0, true)}
            </Reorder.Item>
          ))}
        </Reorder.Group>
        {open && tags.length > 0 && props.onSelectTag && (
          <div className="mt-3 border-t border-[var(--l-sidebar-border,var(--l-border))] pt-2">
            <div className="px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--l-sidebar-muted-foreground)]">
              Tags
            </div>
            {tags.slice(0, 12).map((item) => {
              const selected = !isSettings && !settledOpen && !overviewOpen && !trashOpen && activeTag === item.tag;
              return (
                <div key={item.tag} className="ui-row-wrap">
                  <button
                    type="button"
                    className="ui-row"
                    data-active={selected || undefined}
                    onClick={() => props.onSelectTag?.(item.tag)}
                    title={`Filter notes by #${item.tag}`}
                  >
                    {selected && (
                      <motion.span layoutId="ui-selected-row" className="ui-row-selected" transition={{ type: "spring", duration: 0.3, bounce: 0.1 }} />
                    )}
                    <span className="ui-row-icon">
                      <Hash size={14} />
                    </span>
                    <span className="ui-row-label">{item.tag}</span>
                    <span className="ui-row-count">{item.count}</span>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </nav>

      <div className="ui-sidebar-footer">
        {/* Uncategorized sits apart from the sortable shelves, just above Settings. */}
        {shelves.filter(isUncategorized).map((shelf) => (
          <div key={shelf} className="ui-row-wrap" data-shelf={shelf}>
            {row(shelf, cleanText(shelf), counts[shelf] ?? 0, false)}
          </div>
        ))}
        <button
          type="button"
          className="ui-row"
          data-active={(settledOpen && !isSettings && !overviewOpen && !trashOpen) || undefined}
          onClick={props.onOpenSettled}
          title={open ? undefined : "Settled"}
          aria-label={`Settled, ${settledCount} note${settledCount === 1 ? "" : "s"}`}
        >
          <span className="ui-row-icon">
            <CircleCheck size={16} />
          </span>
          {open && <span className="ui-row-label">Settled</span>}
          {open && <span className="ui-row-count">{settledCount}</span>}
        </button>
        <button
          type="button"
          className="ui-row"
          data-active={(overviewOpen && !isSettings && !trashOpen) || undefined}
          onClick={props.onOpenOverview}
          title={open ? undefined : "Overview"}
          aria-label="Overview"
        >
          <span className="ui-row-icon">
            <BarChart3 size={16} />
          </span>
          {open && <span className="ui-row-label">Overview</span>}
        </button>
        {props.onOpenTrash && (
          <button
            type="button"
            className="ui-row"
            data-active={(trashOpen && !isSettings) || undefined}
            onClick={props.onOpenTrash}
            title={open ? undefined : "Trash"}
            aria-label={`Trash, ${trashCount} note${trashCount === 1 ? "" : "s"}`}
          >
            <span className="ui-row-icon">
              <Trash2 size={16} />
            </span>
            {open && <span className="ui-row-label">Trash</span>}
            {open && trashCount > 0 && <span className="ui-row-count">{trashCount}</span>}
          </button>
        )}
        <button
          type="button"
          className={cx("ui-row")}
          data-active={isSettings || undefined}
          onClick={props.onOpenSettings}
          title={open ? undefined : "Settings"}
        >
          <span className="ui-row-icon">
            <Settings size={16} />
          </span>
          {open && <span className="ui-row-label">Settings</span>}
        </button>
      </div>
    </aside>
  );
});
