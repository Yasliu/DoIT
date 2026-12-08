import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import {
  ChartBarIcon as BarChart3,
  CalendarDotsIcon as CalendarDays,
  FileTextIcon as FileText,
  FolderPlusIcon as FolderPlus,
  HashIcon as Hash,
  KanbanIcon as Kanban,
  SquaresFourIcon as LayoutGrid,
  SquareHalfBottomIcon as PanelBottomOpen,
  GearIcon as Settings,
  NotePencilIcon as SquarePen,
  TrashIcon as Trash2,
} from "@phosphor-icons/react";
import type { NoteItem } from "../../api/tauriBridge";
import { CATEGORY_ICONS, getCategoryIconName } from "../../lib/categoryIcons";
import { TABLE_META_RE } from "../../lib/format";
import { computeWorkspaceTags, noteHasTag } from "../../lib/tags";
import { cleanText, relativeShort } from "../../lib/text";
import { ModernPalette, type PaletteItem } from "./ModernPalette";

interface ModernSpotlightProps {
  notes: NoteItem[];
  shelves: string[];
  onClose: () => void;
  onOpenNote: (note: NoteItem) => void;
  onOpenShelf: (shelf: string | null) => void;
  onSelectTag?: (tag: string) => void;
  onToday?: () => void;
  onOpenTrash?: () => void;
  onNewNote: () => void;
  onNewShelf: () => void;
  onOverview?: () => void;
  onSettings: () => void;
  onDock: () => void;
  canvasLayout?: "shelf" | "board";
  onToggleLayout?: () => void;
}

/** Markdown markers stripped from a line before it is shown as a snippet. */
const plain = (line: string) => line.replace(/^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+|#{1,6}\s+|>\s+)/, "").trim();

function highlight(text: string, q: string): ReactNode {
  const at = q ? text.toLowerCase().indexOf(q) : -1;
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark className="ui-hl">{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

/** A snippet centred on the first body line that contains `q`. */
function snippet(note: NoteItem, q: string): ReactNode {
  const line = note.content
    .filter((item) => !TABLE_META_RE.test(item.text))
    .map((item) => plain(item.text))
    .find((text) => text.toLowerCase().includes(q));
  if (!line) return null;
  const at = line.toLowerCase().indexOf(q);
  const start = Math.max(0, at - 24);
  return highlight((start > 0 ? "…" : "") + line.slice(start, start + 90), q);
}

export function shelfIcon(shelf: string | null, size = 16) {
  if (shelf === null) return <LayoutGrid size={size} />;
  const name = getCategoryIconName(shelf);
  const Icon = name && name !== "dot" ? CATEGORY_ICONS[name] : null;
  if (Icon) return <Icon size={size} />;
  return (
    <span className="grid place-items-center" style={{ width: size, height: size }}>
      <span className="size-1.5 rounded-full bg-current" />
    </span>
  );
}

/** Ctrl+K: find a note, jump to a shelf or run an action, without touching the canvas. */
export function ModernSpotlight(props: ModernSpotlightProps) {
  const [query, setQuery] = useState("");
  // Typing stays instant while a large workspace is searched.
  const q = useDeferredValue(query).trim().toLowerCase();

  const items = useMemo<PaletteItem[]>(() => {
    const close = (fn: () => void) => () => {
      props.onClose();
      fn();
    };
    const noteItem = (note: NoteItem, detail?: ReactNode): PaletteItem => {
      const title = cleanText(note.title) || "Untitled";
      return {
        key: `note:${note.id}`,
        section: q ? "Notes" : "Recent",
        icon: <FileText size={16} />,
        label: highlight(title, q),
        detail,
        meta: `${cleanText(note.category)}${note.is_settled ? " · Settled" : ""} · ${relativeShort(note.last_edited)}`,
        run: close(() => props.onOpenNote(note)),
      };
    };

    const notes: PaletteItem[] = [];
    const tagQuery = q.startsWith("#") ? q.slice(1) : q;
    const allTags = computeWorkspaceTags(props.notes, true);
    const matchingTags: PaletteItem[] = props.onSelectTag
      ? (q
          ? allTags.filter((t) => !tagQuery || t.tag.includes(tagQuery)).slice(0, 6)
          : allTags.slice(0, 4)
        ).map((t) => ({
          key: `tag:${t.tag}`,
          section: "Tags",
          icon: <Hash size={15} />,
          label: highlight(`#${t.tag}`, q),
          meta: `${t.count} note${t.count === 1 ? "" : "s"}`,
          run: close(() => props.onSelectTag?.(t.tag)),
        }))
      : [];

    if (q) {
      const inTitle = props.notes.filter(
        (n) =>
          (cleanText(n.title) || "untitled").toLowerCase().includes(q) ||
          (q.startsWith("#") && tagQuery.length > 0 && noteHasTag(n, tagQuery)),
      );
      const inBody = props.notes.filter((n) => !inTitle.includes(n) && n.content.some((c) => c.text.toLowerCase().includes(q)));
      const byRecent = (a: NoteItem, b: NoteItem) => b.last_edited - a.last_edited;
      notes.push(...inTitle.sort(byRecent).slice(0, 12).map((n) => noteItem(n)));
      notes.push(...inBody.sort(byRecent).slice(0, 12).map((n) => noteItem(n, snippet(n, q))));
    } else {
      notes.push(...props.notes.filter((n) => !n.is_settled).sort((a, b) => b.last_edited - a.last_edited).slice(0, 6).map((n) => noteItem(n)));
    }

    const shelves: PaletteItem[] = [null, ...props.shelves]
      .filter((shelf) => !q || (shelf ?? "all notes").toLowerCase().includes(q))
      .map((shelf) => ({
        key: `shelf:${shelf ?? "__all__"}`,
        section: "Shelves",
        icon: shelfIcon(shelf),
        label: highlight(shelf === null ? "All notes" : cleanText(shelf), q),
        meta: `${props.notes.filter((n) => !n.is_settled && (shelf === null || n.category === shelf)).length}`,
        run: close(() => props.onOpenShelf(shelf)),
      }));

    const actions: PaletteItem[] = (
      [
        ...(props.onToday ? [{ key: "today", label: "Today's note", icon: <CalendarDays size={16} />, meta: "Ctrl D", run: props.onToday }] : []),
        { key: "new-note", label: "New note", icon: <SquarePen size={16} />, meta: "Ctrl N", run: props.onNewNote },
        { key: "new-shelf", label: "New shelf", icon: <FolderPlus size={16} />, run: props.onNewShelf },
        ...(props.onToggleLayout
          ? [
              {
                key: "layout",
                label: props.canvasLayout === "board" ? "Show by shelf" : "Show the Board",
                icon: props.canvasLayout === "board" ? <LayoutGrid size={16} /> : <Kanban size={16} />,
                run: props.onToggleLayout,
              },
            ]
          : []),
        ...(props.onOverview ? [{ key: "overview", label: "Overview", icon: <BarChart3 size={16} />, run: props.onOverview }] : []),
        ...(props.onOpenTrash ? [{ key: "trash", label: "Trash", icon: <Trash2 size={16} />, run: props.onOpenTrash }] : []),
        { key: "dock", label: "Switch to Docking Mode", icon: <PanelBottomOpen size={16} />, meta: "Ctrl J", run: props.onDock },
        { key: "settings", label: "Settings", icon: <Settings size={16} />, meta: "Ctrl ,", run: props.onSettings },
      ] as const
    )
      .filter((a) => !q || a.label.toLowerCase().includes(q))
      .map((a) => ({ key: `action:${a.key}`, section: "Actions", icon: a.icon, label: highlight(a.label, q), meta: "meta" in a ? a.meta : undefined, run: close(a.run) }));

    return [...matchingTags, ...notes, ...shelves, ...actions];
  }, [q, props]);

  return (
    <ModernPalette
      label="Search notes"
      placeholder="Search notes, #tags, shelves, or actions…"
      anchorSelector=".ui-search-trigger"
      topSelector='[data-slot="shelf-head"]'
      query={query}
      onQuery={setQuery}
      items={items}
      onClose={props.onClose}
      empty={`Nothing matches “${query.trim()}”`}
    />
  );
}
