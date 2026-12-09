import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { CheckIcon } from "@phosphor-icons/react";
import { NOTE_FONTS, fontStack, tauriApi } from "../api/tauriBridge";
import { useReturnFocus } from "../hooks/useReturnFocus";
import { cx } from "../lib/text";

/** Installed fonts, asked for once per window the first time a picker opens. */
let installed: string[] | null = null;

const WIDTH = 248;

/**
 * The note's typeface: the presets, then every installed font with a search. Opens under `anchor`,
 * right-aligned to it; a pick or a click outside closes it.
 */
export function FontPicker({
  anchor,
  current,
  onPick,
  onClose,
}: {
  anchor: HTMLElement;
  current: string | undefined;
  /** The font's name, as the note stores it, and the CSS stack to draw it with. */
  onPick: (name: string, stack: string) => void;
  onClose: () => void;
}) {
  useReturnFocus();
  const [fonts, setFonts] = useState<string[]>(() => installed ?? []);
  const [search, setSearch] = useState("");
  const [place, setPlace] = useState<React.CSSProperties>({ visibility: "hidden" });

  useEffect(() => {
    if (installed && installed.length > 0) return;
    let cancelled = false;
    void tauriApi.getSystemFonts().then((list) => {
      if (cancelled || !list || list.length === 0) return;
      installed = list;
      setFonts(list);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.right - WIDTH, window.innerWidth - WIDTH - 8));
    const top = r.bottom + 6;
    setPlace({ left, top, maxHeight: Math.max(220, Math.min(480, window.innerHeight - top - 12)) });
  }, [anchor]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? fonts.filter((f) => f.toLowerCase().includes(q)) : fonts;
  }, [fonts, search]);
  const isCurrent = (name: string) => (current || "").toLowerCase() === name.toLowerCase();

  const row = (key: string, label: string, name: string, stack: string) => (
    <button
      key={key}
      type="button"
      role="menuitemradio"
      aria-checked={isCurrent(name)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        onPick(name, stack);
        onClose();
      }}
      className="ui-menu-item"
      style={{ fontFamily: stack }}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {isCurrent(name) && <CheckIcon size={14} className="shrink-0" />}
    </button>
  );

  return createPortal(
    <>
      <div className="fixed inset-0 z-[110]" onMouseDown={onClose} />
      <div
        role="menu"
        aria-label="Typeface"
        className="ui-menu ui-font-picker"
        style={{ position: "fixed", width: WIDTH, zIndex: 115, transformOrigin: "top right", ...place }}
      >
        <div className="board-menu-caption">Presets</div>
        {NOTE_FONTS.map((font) => row(font.name, font.label, font.name, font.stack))}
        <div className="mx-2 my-1 h-px bg-[var(--l-border)]" />
        <div className="board-menu-caption">Installed{fonts.length > 0 ? ` (${fonts.length})` : ""}</div>
        <input
          type="text"
          value={search}
          autoFocus
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search fonts"
          aria-label="Search fonts"
          className="ui-input mx-1 my-1 h-8 w-[calc(100%-8px)] text-[13px]"
        />
        <div className={cx("flex flex-col", shown.length === 0 && "py-3")}>
          {shown.length === 0 ? (
            <p className="px-2 text-center text-[12.5px] text-ink-4">{fonts.length === 0 ? "Loading fonts…" : "No fonts match"}</p>
          ) : (
            shown.map((name) => row(`sys-${name}`, name, name, fontStack(name)))
          )}
        </div>
      </div>
    </>,
    document.body,
  );
}
