import type { ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { CheckIcon } from "@phosphor-icons/react";
import { useReturnFocus } from "../hooks/useReturnFocus";
import { cx } from "../lib/text";

export type AnchoredMenuItem =
  | {
      key: string;
      label: string;
      icon?: ReactNode;
      onSelect: () => void;
      danger?: boolean;
      disabled?: boolean;
      /** One of a set of choices: shown with a tick when it is the current one. */
      checked?: boolean;
    }
  | { caption: string }
  | { note: string }
  | "separator";

const WIDTH = 216;
const ITEM_HEIGHT = 32;
const CAPTION_HEIGHT = 24;
const NOTE_HEIGHT = 44;

/**
 * A small menu under the button that opened it, aligned to its right edge (or its left with
 * `align="start"`), flipped above when there's no room below. Escape or a click outside closes it;
 * the arrow keys move between items.
 */
export function AnchoredMenu({
  anchor,
  items,
  label,
  onClose,
  align = "end",
  width = WIDTH,
}: {
  anchor: DOMRect;
  items: AnchoredMenuItem[];
  label: string;
  onClose: () => void;
  align?: "start" | "end";
  width?: number;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const refocus = useReturnFocus();

  // Once, on open: a parent that renders again while the menu is open must not move focus in it.
  useEffect(() => {
    const menu = menuRef.current;
    const enabled = () => [...(menu?.querySelectorAll<HTMLElement>("[role^=menuitem]:not([aria-disabled])") ?? [])];
    (menu?.querySelector<HTMLElement>("[aria-checked=true]:not([aria-disabled])") ?? enabled()[0])?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeRef.current();
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const all = enabled();
      const at = all.indexOf(document.activeElement as HTMLElement);
      all[(at + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const height = items.reduce(
    (h, it) => h + (it === "separator" ? 9 : "caption" in it ? CAPTION_HEIGHT : "note" in it ? NOTE_HEIGHT : ITEM_HEIGHT),
    10,
  );
  const boxWidth = window.innerWidth > 16 ? Math.min(width, window.innerWidth - 16) : width;
  const edge = align === "end" ? anchor.right - boxWidth : anchor.left;
  const left = Math.max(8, Math.min(edge, window.innerWidth - boxWidth - 8));
  const below = anchor.bottom + 6;
  const top = below + height > window.innerHeight - 8 ? Math.max(8, anchor.top - 6 - height) : below;

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    if (rect.width > 0) {
      menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - rect.width - 8))}px`;
    }
    if (rect.height > 0) {
      menu.style.top = `${Math.max(8, Math.min(top, window.innerHeight - rect.height - 8))}px`;
    }
  }, [left, top, boxWidth, items.length]);

  return createPortal(
    <>
      <div className="fixed inset-0 z-[90]" onMouseDown={onClose} onContextMenu={(e) => (e.preventDefault(), onClose())} />
      <div
        ref={menuRef}
        role="menu"
        aria-label={label}
        className="ui-menu"
        style={{
          position: "fixed",
          left,
          top,
          width: boxWidth,
          minWidth: 0,
          maxWidth: "calc(100vw - 16px)",
          maxHeight: "calc(100vh - 16px)",
          overflowY: "auto",
          zIndex: 95,
          transformOrigin: align === "end" ? "top right" : "top left",
        }}
      >
        {items.map((it, i) => {
          if (it === "separator") return <div key={`sep-${i}`} className="mx-2 my-1 h-px bg-[var(--l-border)]" />;
          if ("caption" in it) return <div key={`cap-${i}`} className="board-menu-caption">{it.caption}</div>;
          if ("note" in it) return <p key={`note-${i}`} className="board-menu-hint">{it.note}</p>;
          return (
            <button
              key={it.key}
              type="button"
              role={it.checked === undefined ? "menuitem" : "menuitemradio"}
              aria-checked={it.checked}
              aria-disabled={it.disabled || undefined}
              className={cx("ui-menu-item", it.danger && "ui-menu-danger", it.disabled && "board-menu-disabled")}
              onClick={() => {
                if (it.disabled) return;
                // Back on the menu's button first, so a dialog this opens gives focus back there.
                refocus();
                onClose();
                it.onSelect();
              }}
            >
              {it.icon}
              <span className="min-w-0 flex-1 truncate">{it.label}</span>
              {it.checked && <CheckIcon size={14} className="shrink-0" />}
            </button>
          );
        })}
      </div>
    </>,
    document.body,
  );
}
