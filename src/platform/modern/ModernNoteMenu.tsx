import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
  CheckCircleIcon as CircleCheck,
  ClipboardTextIcon as ClipboardCopy,
  CopyIcon as Copy,
  ArrowSquareInIcon as FolderInput,
  ArrowsOutIcon as Maximize2,
  SidebarSimpleIcon as PanelRightOpen,
  TrashIcon as Trash2,
  ArrowUUpLeftIcon as Undo2,
  CheckIcon as Check,
} from "@phosphor-icons/react";
import { type BoardLane, type Lane } from "../../lib/boardLanes";
import { cx } from "../../lib/text";
import { useReturnFocus } from "../../hooks/useReturnFocus";

interface ModernNoteMenuProps {
  x: number;
  y: number;
  onClose: () => void;
  settled: boolean;
  onOpen: () => void;
  onOpenFull?: () => void;
  onToggleSettled?: () => void;
  onMove: () => void;
  onCopy?: () => void;
  onCopyText?: () => void;
  onDelete: () => void;
  /** Present only while the Board is visible for non-settled vault notes. */
  lane?: BoardLane;
  /** Every lane: those on the Board are listed first, then those off it. */
  lanes?: readonly Lane[];
  isTextNote?: boolean;
  onSelectLane?: (lane: BoardLane) => void;
}

const WIDTH = 210;
const BOARD_WIDTH = 240;
const ITEM_HEIGHT = 32;
/** The menu's padding and border, and the line above Delete. */
const MENU_CHROME = 19;

/** Right-click on a note: open, settle, file or delete it. */
export function ModernNoteMenu({
  x,
  y,
  settled,
  onClose,
  onOpen,
  onOpenFull,
  onToggleSettled,
  onMove,
  onCopy,
  onCopyText,
  onDelete,
  lane,
  lanes = [],
  isTextNote = false,
  onSelectLane,
}: ModernNoteMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const refocus = useReturnFocus();

  useEffect(() => {
    menuRef.current?.querySelector<HTMLElement>("[role^=menuitem]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Only the menu closes, not the sheet or dock panel behind it.
        e.stopPropagation();
        onClose();
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const items = [...(menuRef.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])];
      const at = items.indexOf(document.activeElement as HTMLElement);
      items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  // Focus goes back to the note first, so a dialog a pick opens (Move to…, Delete) gives it back there.
  const run = (fn: () => void) => () => {
    refocus();
    onClose();
    fn();
  };
  const showLane = Boolean(onSelectLane && lane);
  const menuWidth = showLane ? BOARD_WIDTH : WIDTH;
  const onBoard = lanes.filter((l) => l.shown);
  const offBoard = lanes.filter((l) => !l.shown);
  const laneRows = showLane ? 2 + lanes.length + (offBoard.length > 0 ? 1 : 0) + (isTextNote ? 1 : 0) : 0;
  const left = Math.max(8, Math.min(x, window.innerWidth - menuWidth - 8));
  const items = 3 + laneRows + [onOpenFull, onToggleSettled, onCopy, onCopyText].filter(Boolean).length;
  const top = Math.max(8, Math.min(y, window.innerHeight - items * ITEM_HEIGHT - MENU_CHROME - 8));

  const laneItem = (l: Lane) => {
    const active = l.id === lane;
    return (
      <button
        key={l.id}
        type="button"
        role="menuitemradio"
        aria-checked={active}
        aria-disabled={(isTextNote && l.id !== "todo") || undefined}
        className={cx("ui-menu-item board-menu-lane", isTextNote && l.id !== "todo" && "board-menu-disabled")}
        onClick={() => {
          if (isTextNote) return;
          onClose();
          if (!active) onSelectLane?.(l.id);
        }}
      >
        <span className="flex-1 truncate">{l.name}</span>
        {active && <Check size={14} />}
      </button>
    );
  };

  return createPortal(
    <>
      <div className="fixed inset-0 z-[90]" onMouseDown={onClose} onContextMenu={(e) => (e.preventDefault(), onClose())} />
      <div ref={menuRef} role="menu" className="ui-menu" style={{ position: "fixed", left, top, width: menuWidth, zIndex: 95, transformOrigin: "top left" }}>
        {showLane && onSelectLane && lane && (
          <div role="group" aria-label="Lane" className="board-menu-group">
            <div className="board-menu-caption">Lane</div>
            {onBoard.map(laneItem)}
            {offBoard.length > 0 && <div className="board-menu-caption">Off the board</div>}
            {offBoard.map(laneItem)}
            {isTextNote && (
              <p className="board-menu-hint">Text notes stay in To do. Switch it to Markdown to move it.</p>
            )}
            <div className="mx-2 my-1 h-px bg-[var(--l-border)]" />
          </div>
        )}
        <button type="button" role="menuitem" className="ui-menu-item" onClick={run(onOpen)}>
          <PanelRightOpen size={15} />
          Open
        </button>
        {onOpenFull && (
          <button type="button" role="menuitem" className="ui-menu-item" onClick={run(onOpenFull)}>
            <Maximize2 size={15} />
            Open full size
          </button>
        )}
        {onToggleSettled && (
          <button type="button" role="menuitem" className="ui-menu-item" onClick={run(onToggleSettled)}>
            {settled ? <Undo2 size={15} /> : <CircleCheck size={15} />}
            {settled ? "Bring back" : "Settle"}
          </button>
        )}
        <button type="button" role="menuitem" className="ui-menu-item" onClick={run(onMove)}>
          <FolderInput size={15} />
          Move to…
        </button>
        {onCopy && (
          <button type="button" role="menuitem" className="ui-menu-item" onClick={run(onCopy)}>
            <Copy size={15} />
            Copy to…
          </button>
        )}
        {onCopyText && (
          <button type="button" role="menuitem" className="ui-menu-item" onClick={run(onCopyText)}>
            <ClipboardCopy size={15} />
            Copy text
          </button>
        )}
        <div className="mx-2 my-1 h-px bg-[var(--l-border)]" />
        <button type="button" role="menuitem" className="ui-menu-item ui-menu-danger" onClick={run(onDelete)}>
          <Trash2 size={15} />
          Delete
        </button>
      </div>
    </>,
    document.body,
  );
}
