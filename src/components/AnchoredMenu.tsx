import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useReturnFocus } from "../hooks/useReturnFocus";
import { cx } from "../lib/text";

export type AnchoredMenuItem =
  | { key: string; label: string; icon: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean }
  | "separator";

const WIDTH = 216;
const ITEM_HEIGHT = 32;

/**
 * A small menu under the button that opened it, right-aligned to it, flipped above when there's
 * no room below. Escape or a click outside closes it; the arrow keys move between items.
 */
export function AnchoredMenu({
  anchor,
  items,
  label,
  onClose,
}: {
  anchor: DOMRect;
  items: AnchoredMenuItem[];
  label: string;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  useReturnFocus();

  useEffect(() => {
    menuRef.current?.querySelector<HTMLElement>("[role=menuitem]:not([aria-disabled])")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const all = [...(menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not([aria-disabled])") ?? [])];
      const at = all.indexOf(document.activeElement as HTMLElement);
      all[(at + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const height = items.reduce((h, it) => h + (it === "separator" ? 9 : ITEM_HEIGHT), 10);
  const left = Math.max(8, Math.min(anchor.right - WIDTH, window.innerWidth - WIDTH - 8));
  const below = anchor.bottom + 6;
  const top = below + height > window.innerHeight - 8 ? Math.max(8, anchor.top - 6 - height) : below;

  return createPortal(
    <>
      <div className="fixed inset-0 z-[90]" onMouseDown={onClose} onContextMenu={(e) => (e.preventDefault(), onClose())} />
      <div
        ref={menuRef}
        role="menu"
        aria-label={label}
        className="ui-menu"
        style={{ position: "fixed", left, top, width: WIDTH, zIndex: 95, transformOrigin: "top right" }}
      >
        {items.map((it, i) =>
          it === "separator" ? (
            <div key={`sep-${i}`} className="mx-2 my-1 h-px bg-[var(--l-border)]" />
          ) : (
            <button
              key={it.key}
              type="button"
              role="menuitem"
              aria-disabled={it.disabled || undefined}
              className={cx("ui-menu-item", it.danger && "ui-menu-danger", it.disabled && "board-menu-disabled")}
              onClick={() => {
                if (it.disabled) return;
                onClose();
                it.onSelect();
              }}
            >
              {it.icon}
              {it.label}
            </button>
          ),
        )}
      </div>
    </>,
    document.body,
  );
}
