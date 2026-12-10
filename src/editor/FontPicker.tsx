import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CheckIcon } from "@phosphor-icons/react";
import { NOTE_FONTS, fontStack, tauriApi } from "../api/tauriBridge";
import { useReturnFocus } from "../hooks/useReturnFocus";
import { cx } from "../lib/text";

/** Installed fonts, cached per window once fetched, plus any in-flight scan promise. */
let installed: string[] | null = null;
let inFlight: Promise<string[]> | null = null;

const WIDTH = 248;
/** Matches `.ui-menu-item { height: 32px; }` in modern.css. */
const ROW_HEIGHT = 32;
const OVERSCAN = 6;
const INITIAL_WINDOW = 18;

function loadSystemFonts(): Promise<string[]> {
  if (installed && installed.length > 0) return Promise.resolve(installed);
  if (!inFlight) {
    inFlight = tauriApi
      .getSystemFonts()
      .then((list) => {
        const clean = Array.isArray(list) ? list : [];
        if (clean.length > 0) installed = clean;
        inFlight = null;
        return clean;
      })
      .catch(() => {
        inFlight = null;
        return [];
      });
  }
  return inFlight;
}

/** Warms the system font scan before the Typeface picker is opened. */
export function prefetchSystemFonts(): void {
  if (installed === null && !inFlight) {
    void loadSystemFonts();
  }
}

/** Resets module-level font cache; for unit tests only. */
export function _resetFontPickerCacheForTest(): void {
  installed = null;
  inFlight = null;
}

/** Computes the inclusive-exclusive slice `[start, end)` of visible installed-font rows. */
export function computeFontWindow(
  total: number,
  scrollTop: number,
  clientHeight: number,
  listTop: number,
): { start: number; end: number } {
  if (total === 0) return { start: 0, end: 0 };
  if (clientHeight <= 0) return { start: 0, end: Math.min(total, INITIAL_WINDOW) };
  const viewTop = Math.max(0, scrollTop - listTop);
  const viewBottom = Math.max(0, scrollTop + clientHeight - listTop);
  const start = Math.max(0, Math.floor(viewTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(total, Math.max(start + OVERSCAN, Math.ceil(viewBottom / ROW_HEIGHT) + OVERSCAN));
  return { start, end };
}

function computePlace(anchor: HTMLElement): { left: number; top: number; maxHeight: number } {
  const r = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.right - WIDTH, window.innerWidth - WIDTH - 8));
  const top = r.bottom + 6;
  const maxHeight = Math.max(220, Math.min(480, window.innerHeight - top - 12));
  return { left, top, maxHeight };
}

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
  const [loading, setLoading] = useState<boolean>(() => installed === null);
  const [search, setSearch] = useState("");
  const [place, setPlace] = useState(() => computePlace(anchor));
  const [windowRange, setWindowRange] = useState<{ start: number; end: number }>(() => ({
    start: 0,
    end: INITIAL_WINDOW,
  }));

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (installed && installed.length > 0) {
      setFonts(installed);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void loadSystemFonts().then((list) => {
      if (cancelled) return;
      if (list.length > 0) setFonts(list);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useLayoutEffect(() => {
    const update = () => {
      const next = computePlace(anchor);
      setPlace((prev) =>
        prev.left === next.left && prev.top === next.top && prev.maxHeight === next.maxHeight ? prev : next,
      );
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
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

  const syncWindow = useCallback(() => {
    const scroller = scrollRef.current;
    const list = listRef.current;
    const next = computeFontWindow(
      shown.length,
      scroller?.scrollTop ?? 0,
      scroller?.clientHeight ?? 0,
      list?.offsetTop ?? 0,
    );
    setWindowRange((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
  }, [shown.length]);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const list = listRef.current;
    if (scroller && list && scroller.scrollTop > list.offsetTop) {
      scroller.scrollTop = list.offsetTop;
    }
  }, [search]);

  useLayoutEffect(() => {
    syncWindow();
  }, [syncWindow, place.maxHeight]);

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
      className="ui-menu-item shrink-0"
      style={{ fontFamily: stack }}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {isCurrent(name) && <CheckIcon size={14} className="shrink-0" />}
    </button>
  );

  const start = Math.min(windowRange.start, shown.length);
  const end = Math.min(Math.max(windowRange.end, start), shown.length);
  const visible = shown.slice(start, end);
  const topSpacer = start * ROW_HEIGHT;
  const bottomSpacer = (shown.length - end) * ROW_HEIGHT;

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[110]"
        onMouseDown={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        ref={scrollRef}
        role="menu"
        aria-label="Typeface"
        className="ui-menu ui-font-picker"
        onScroll={syncWindow}
        style={{ position: "fixed", width: WIDTH, zIndex: 115, transformOrigin: "top right", ...place }}
      >
        <div className="board-menu-caption">Presets</div>
        {NOTE_FONTS.map((font) => row(font.name, font.label, font.name, font.stack))}
        <div className="mx-2 my-1 h-px bg-[var(--l-border)]" />
        <div className="board-menu-caption">Installed{fonts.length > 0 ? ` (${fonts.length})` : ""}</div>
        <input
          ref={searchRef}
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search fonts"
          aria-label="Search fonts"
          className="ui-input mx-1 my-1 h-8 w-[calc(100%-8px)] text-[13px]"
        />
        <div ref={listRef} className={cx("flex flex-col", shown.length === 0 && "py-3")}>
          {shown.length === 0 ? (
            <p className="px-2 text-center text-[12.5px] text-ink-4">
              {loading && fonts.length === 0 ? "Loading fonts…" : fonts.length === 0 ? "No installed fonts" : "No fonts match"}
            </p>
          ) : (
            <>
              {topSpacer > 0 && <div aria-hidden="true" className="shrink-0" style={{ height: topSpacer }} />}
              {visible.map((name) => row(`sys-${name}`, name, name, fontStack(name)))}
              {bottomSpacer > 0 && <div aria-hidden="true" className="shrink-0" style={{ height: bottomSpacer }} />}
            </>
          )}
        </div>
      </div>
    </>,
    document.body,
  );
}
