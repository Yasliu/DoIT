import { ListIcon, MinusIcon, PlusIcon, ShapesIcon, SmileyIcon } from "@phosphor-icons/react";
import { TextIcon } from "../ui/ShelfIcon";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { tauriApi, type NoteItem } from "../../api/tauriBridge";
import { exportNoteAsPdf } from "../../lib/pdfExport";
import { NOTE_FONTS, fontStack, isMonoFont } from "./fonts";
import {
  applyBlockquote,
  applyDefinitionList,
  applyFootnote,
  applyHeading,
  applyHighlight,
  applyInlineCode,
  applyLink,
  applyOrderedList,
  applyStrikethrough,
  applySubscript,
  applySuperscript,
  applyTask,
  getHeadingLevel,
  insertCodeBlockAtCaret,
  insertFigureAtCaret,
  insertTableAtCaret,
} from "../../lib/format";
import { FIGURES } from "../figures";
import { cn } from "@/lib/utils";
import { Field, Glyph, Kbd, Menu, type MenuItem } from "../ui";
import { hasGallery } from "./NoteGallery";
import type { NoteEditor } from "../../editor/useNoteEditor";
import type { Zoom } from "./useZoom";

interface ToolbarProps {
  editor: NoteEditor;
  note: NoteItem;
  /** Switches MD (rendered, .md) and Text (raw source, .txt). */
  onMode: (raw: boolean) => void;
  onFont: (font: string) => void;
  zoom: Zoom;
  /** The dock's narrower layout. */
  compact?: boolean;
  /** Maximized canvas sheet hint before ResizeObserver measures actual bar width. */
  maximized?: boolean;
  onSetDueDate?: () => void;
  onSaveAsTemplate?: () => void;
}

export interface ToolbarLayout {
  tier: "roomy" | "medium" | "compact";
  /** Shows the active typeface name beside `Aa` when there is room. */
  showFontName: boolean;
  /** Shows inline `│` dividers between groups when everything fits on one line. */
  showSeparators: boolean;
}

/** Picks toolbar density and wrapping behavior from the measured bar width so controls never clip. */
export function toolbarLayout(width: number): ToolbarLayout {
  if (width >= 700) {
    return { tier: "roomy", showFontName: true, showSeparators: true };
  }
  if (width >= 580) {
    return { tier: "medium", showFontName: true, showSeparators: true };
  }
  if (width >= 500) {
    return { tier: "medium", showFontName: false, showSeparators: true };
  }
  return { tier: "compact", showFontName: false, showSeparators: false };
}

const SIZES: Record<
  ToolbarLayout["tier"],
  {
    bar: string;
    mode: string;
    font: string;
    fontName: string;
    heading: string;
    glyph: string;
    symbolGlyph: string;
    zoom: string;
    sep: string;
  }
> = {
  roomy: {
    bar: "gap-x-[0.5ch] gap-y-2",
    mode: "h-[38px] px-[1.35ch] text-[13.5px] font-semibold uppercase tracking-[0.08em]",
    font: "h-[38px] gap-[0.6ch] px-[1.2ch] text-[14.5px]",
    fontName: "max-w-[16ch]",
    heading: "h-[38px] gap-[0.5ch] px-[1.2ch] text-[15px]",
    glyph: "w-[38px] h-[38px] text-[17px]",
    symbolGlyph: "w-[38px] h-[38px] text-[19px]",
    zoom: "h-[38px] min-w-[5.5ch] px-[0.5ch] text-[13.5px]",
    sep: "px-[0.45ch] text-[16px]",
  },
  medium: {
    bar: "gap-x-[0.35ch] gap-y-1.5",
    mode: "h-[34px] px-[1.1ch] text-[13px] font-semibold uppercase tracking-[0.08em]",
    font: "h-[34px] gap-[0.5ch] px-[1ch] text-[14px]",
    fontName: "max-w-[10ch]",
    heading: "h-[34px] gap-[0.45ch] px-[1ch] text-[14.5px]",
    glyph: "w-[34px] h-[34px] text-[16px]",
    symbolGlyph: "w-[34px] h-[34px] text-[18px]",
    zoom: "h-[34px] min-w-[5ch] px-[0.4ch] text-[13px]",
    sep: "px-[0.3ch] text-[15px]",
  },
  compact: {
    bar: "gap-x-[0.5ch] gap-y-1.5",
    mode: "h-8 px-[0.95ch] text-[12.5px] font-semibold uppercase tracking-[0.08em]",
    font: "h-8 gap-[0.4ch] px-[0.85ch] text-[13.5px]",
    fontName: "",
    heading: "h-8 gap-[0.4ch] px-[0.85ch] text-[14px]",
    glyph: "w-8 h-8 text-[15px]",
    symbolGlyph: "w-8 h-8 text-[17px]",
    zoom: "h-8 min-w-[4.8ch] px-[0.3ch] text-[12.5px]",
    sep: "px-[0.25ch] text-[14px]",
  },
};

type Open = null | "font" | "heading" | "insert" | "figure";

const HEADINGS = [
  { level: 0, label: "text", short: "¶" },
  { level: 1, label: "# heading 1", short: "h1" },
  { level: 2, label: "## heading 2", short: "h2" },
  { level: 3, label: "### heading 3", short: "h3" },
];

/** Tracks the heading level of the line holding the caret. */
function useHeadingLevel(body: React.RefObject<HTMLElement | null>) {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    const update = () => {
      const ed = body.current;
      const sel = window.getSelection();
      if (!ed || !sel?.anchorNode || !ed.contains(sel.anchorNode)) return;
      setLevel(getHeadingLevel(ed));
    };
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, [body]);
  return [level, setLevel] as const;
}

/**
 * The formatting line above a note, shared by the canvas sheet and the dock panel:
 * `md|txt  font  B I  ¶  +  ☺  − 100% +`. Every control keeps the editor's caret.
 */
export function Toolbar({ editor, note, onMode, onFont, zoom, compact = false, maximized = false, onSetDueDate, onSaveAsTemplate }: ToolbarProps) {
  const rawMode = editor.rawMode;
  const [open, setOpen] = useState<Open>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [level, setLevel] = useHeadingLevel(editor.bodyRef);
  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  const [fontQuery, setFontQuery] = useState("");
  const barRef = useRef<HTMLDivElement | null>(null);
  const [layout, setLayout] = useState<ToolbarLayout>(() => toolbarLayout(maximized ? 760 : compact ? 380 : 600));
  const savedRange = useRef<Range | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);

  useLayoutEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const applyWidth = (w: number) => {
      if (w <= 0) return;
      const next = toolbarLayout(w);
      setLayout((prev) =>
        prev.tier === next.tier &&
        prev.showFontName === next.showFontName &&
        prev.showSeparators === next.showSeparators
          ? prev
          : next,
      );
    };
    if (el.offsetWidth > 0) applyWidth(el.offsetWidth);
    else setLayout(toolbarLayout(maximized ? 760 : compact ? 380 : 600));
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        applyWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [compact, maximized]);

  useEffect(() => {
    if (open !== "font" || systemFonts.length) return;
    void tauriApi.getSystemFonts().then((fonts) => setSystemFonts((fonts ?? []).filter(isMonoFont)));
  }, [open, systemFonts.length]);

  const toggle = (which: Exclude<Open, null>) => (e: React.MouseEvent<HTMLButtonElement>) => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editor.bodyRef.current?.contains(sel.anchorNode)) savedRange.current = sel.getRangeAt(0).cloneRange();
    setAnchor(e.currentTarget.getBoundingClientRect());
    setOpen((cur) => (cur === which ? null : which));
    if (which !== "font") editor.closeEmojiPicker();
  };

  const restoreCaret = () => {
    const ed = editor.bodyRef.current;
    if (!ed) return;
    ed.focus();
    const sel = window.getSelection();
    if (sel && savedRange.current) {
      try {
        sel.removeAllRanges();
        sel.addRange(savedRange.current);
      } catch {
        /* the line it pointed into is gone */
      }
    }
  };
  const act = (command: (ed: HTMLElement) => void) => () => {
    restoreCaret();
    editor.run(command);
  };

  const fontItems = useMemo<MenuItem[]>(() => {
    const q = fontQuery.trim().toLowerCase();
    const current = (note.font_family || "Geist Mono").toLowerCase();
    const presets = NOTE_FONTS.map((font) => font.name);
    const names = [...presets, ...systemFonts.filter((name) => !presets.some((p) => p.toLowerCase() === name.toLowerCase()))];
    return names
      .filter((name) => !q || name.toLowerCase().includes(q))
      .map((name, i) => ({
        key: name,
        section: i === presets.length && !q ? " " : undefined,
        label: <span style={{ fontFamily: fontStack(name) }}>{name}</span>,
        glyph: name.toLowerCase() === current ? "•" : "",
        run: () => {
          onFont(name);
          if (editor.bodyRef.current) editor.bodyRef.current.style.fontFamily = fontStack(name);
          restoreCaret();
        },
      }));
  }, [fontQuery, systemFonts, note.font_family]);

  const insertItems: MenuItem[] = [
    { key: "table", glyph: "▦", label: "table", hint: <Kbd keys="Ctrl+T" />, run: act(insertTableAtCaret) },
    { key: "task", glyph: "☐", label: "checklist", hint: <Kbd keys="Ctrl+L" />, run: act(applyTask) },
    ...(onSetDueDate
      ? [
          {
            key: "due",
            glyph: "@",
            label: "set due date",
            hint: "@today",
            run: () => {
              restoreCaret();
              onSetDueDate();
            },
          },
        ]
      : []),
    { key: "ol", glyph: "1.", label: "numbered list", hint: "1.", run: act(applyOrderedList) },
    { key: "quote", glyph: ">", label: "quote", hint: ">", run: act(applyBlockquote) },
    { key: "code", glyph: "`", label: "code block", hint: "```", run: act((ed) => insertCodeBlockAtCaret(ed)) },
    { key: "dl", glyph: ":", label: "definition", hint: ": def", run: act(applyDefinitionList) },
    {
      key: "image",
      glyph: "▣",
      label: "attach image",
      hint: hasGallery(note) ? "has images" : <Kbd keys="Ctrl+V" />,
      run: () => {
        restoreCaret();
        fileInput.current?.click();
      },
    },
    { key: "icode", section: " ", glyph: "`", label: "inline code", hint: "`x`", run: act(applyInlineCode) },
    { key: "link", glyph: "↗", label: "link", hint: "[t](u)", run: act(applyLink) },
    { key: "del", glyph: "~", label: "strikethrough", hint: "~~x~~", run: act(applyStrikethrough) },
    { key: "mark", glyph: "=", label: "highlight", hint: "==x==", run: act(applyHighlight) },
    { key: "sub", glyph: "₂", label: "subscript", hint: "~2~", run: act(applySubscript) },
    { key: "sup", glyph: "²", label: "superscript", hint: "^2^", run: act(applySuperscript) },
    { key: "fn", glyph: "†", label: "footnote", hint: "[^1]", run: act(applyFootnote) },
    ...(onSaveAsTemplate
      ? [
          {
            key: "save-template",
            section: " ",
            glyph: "▤",
            label: "save as template",
            run: () => onSaveAsTemplate(),
          },
        ]
      : []),
    {
      key: "export-pdf",
      section: onSaveAsTemplate ? undefined : " ",
      glyph: "⇩",
      label: "export as pdf",
      hint: "A4",
      run: () => {
        void exportNoteAsPdf(note, editor.bodyRef.current).catch((err) => console.error("PDF export failed:", err));
      },
    },
  ];

  const figureItems: MenuItem[] = FIGURES.map((figure) => ({
    key: figure.tag,
    glyph: figure.glyph,
    label: figure.label,
    run: act((ed) => insertFigureAtCaret(ed, figure.template)),
  }));

  const headingItems: MenuItem[] = HEADINGS.map((h) => ({
    key: String(h.level),
    glyph: h.level === level ? "•" : "",
    label: <span className={h.level ? "font-bold" : undefined}>{h.label}</span>,
    run: () => {
      restoreCaret();
      editor.run((ed) => applyHeading(ed, h.level));
      setLevel(h.level);
    },
  }));

  const keep = (e: React.MouseEvent) => e.preventDefault();
  const sz = SIZES[layout.tier];
  const sep =
    layout.showSeparators || rawMode ? (
      <span aria-hidden="true" className={cn("shrink-0 text-graph-faint", sz.sep)}>
        │
      </span>
    ) : null;

  return (
    <div ref={barRef} className={cn("flex min-w-0 flex-wrap items-center", sz.bar)}>
      <div role="group" aria-label="Editor mode" className="flex shrink-0 items-center">
        {(["md", "txt"] as const).map((mode) => {
          const on = (mode === "txt") === rawMode;
          return (
            <button
              key={mode}
              type="button"
              aria-pressed={on}
              onMouseDown={keep}
              onClick={() => onMode(mode === "txt")}
              title={mode === "md" ? "MD: rendered Markdown, saved as .md" : "TXT: the raw source, saved as .txt"}
              className={cn("transition-colors", sz.mode, on ? "bg-invert text-background" : "text-graph-muted hover:text-foreground")}
            >
              {mode}
            </button>
          );
        })}
      </div>

      {!rawMode && (
        <>
          <div className="flex shrink-0 items-center">
            {sep}
            <button
              type="button"
              onMouseDown={keep}
              onClick={toggle("font")}
              aria-expanded={open === "font"}
              title={`Note typeface: ${note.font_family || "Geist Mono"}`}
              className={cn("flex shrink-0 items-center text-graph-muted hover:bg-hover hover:text-foreground", sz.font)}
            >
              Aa
              {layout.showFontName && (
                <span className={cn("truncate", sz.fontName)}>{(note.font_family || "geist mono").toLowerCase()}</span>
              )}
              <span className="text-graph-frame">▾</span>
            </button>
          </div>
          <div className="flex shrink-0 items-center">
            {sep}
            <Glyph label="Bold (Ctrl+B)" on={editor.bold} onMouseDown={keep} onClick={() => editor.format("bold")} className={cn("font-bold", sz.glyph)}>
              B
            </Glyph>
            <Glyph label="Italic (Ctrl+I)" on={editor.italic} onMouseDown={keep} onClick={() => editor.format("italic")} className={cn("italic", sz.glyph)}>
              I
            </Glyph>
            <button
              type="button"
              onMouseDown={keep}
              onClick={toggle("heading")}
              aria-expanded={open === "heading"}
              title="Text style"
              className={cn("flex shrink-0 items-center text-graph-muted hover:bg-hover hover:text-foreground", sz.heading)}
            >
              {HEADINGS[level]?.short ?? "¶"}
              <span className="text-graph-frame">▾</span>
            </button>
            <Glyph label="Insert blocks and marks" on={open === "insert"} onMouseDown={keep} onClick={toggle("insert")} className={sz.glyph}>
              <TextIcon icon={ListIcon} />
            </Glyph>
            <Glyph label="Insert a figure" on={open === "figure"} onMouseDown={keep} onClick={toggle("figure")} className={sz.symbolGlyph}>
              <TextIcon icon={ShapesIcon} />
            </Glyph>
            <Glyph
              label="Emoji (:name:)"
              on={Boolean(editor.emojiAnchor)}
              onMouseDown={keep}
              onClick={(e) => {
                setOpen(null);
                editor.toggleEmojiPicker(e.currentTarget.getBoundingClientRect());
              }}
              className={sz.symbolGlyph}
            >
              <TextIcon icon={SmileyIcon} />
            </Glyph>
          </div>
        </>
      )}

      <div className="flex shrink-0 items-center" title="Zoom: Ctrl + and Ctrl −, Ctrl 0 resets">
        {sep}
        <Glyph label="Zoom out (Ctrl −)" onMouseDown={keep} onClick={() => zoom.adjust(-10)} className={sz.glyph}>
          <TextIcon icon={MinusIcon} />
        </Glyph>
        <button
          type="button"
          onMouseDown={keep}
          onClick={zoom.reset}
          title="Reset zoom (Ctrl 0)"
          className={cn("text-center tabular-nums text-graph-muted hover:text-foreground", sz.zoom)}
        >
          {zoom.value}%
        </button>
        <Glyph label="Zoom in (Ctrl +)" onMouseDown={keep} onClick={() => zoom.adjust(10)} className={sz.glyph}>
          <TextIcon icon={PlusIcon} />
        </Glyph>
      </div>

      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          const selected = e.target.files ? Array.from(e.target.files) : [];
          if (selected.length > 0) editor.insertImages(selected, "Attached Image");
          requestAnimationFrame(() => {
            if (fileInput.current) fileInput.current.value = "";
          });
        }}
      />

      {open && anchor && (
        <Menu
          at={anchor}
          width={open === "font" ? 280 : 260}
          onClose={() => {
            setOpen(null);
            setFontQuery("");
          }}
          items={open === "font" ? fontItems : open === "heading" ? headingItems : open === "figure" ? figureItems : insertItems}
          activeKey={open === "heading" ? String(level) : undefined}
          header={
            open === "font" ? (
              <div className="px-[1.5ch] pb-2">
                <Field autoFocus value={fontQuery} onChange={(e) => setFontQuery(e.target.value)} placeholder="search mono fonts" prompt="/" />
              </div>
            ) : undefined
          }
        />
      )}
    </div>
  );
}
