import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { InsertRow, type InsertItem } from "../components/InsertMenu";

/** Where a typed `/word` sits, so picking an item can remove it first. */
interface Token {
  node: Text;
  start: number;
  end: number;
}

const MAX_ROWS = 8;
const WIDTH = 240;
const ROW = 32;

/** The items whose label matches `query`: those it starts first, then those that contain it. */
export function matchInsertItems(items: InsertItem[], query: string): InsertItem[] {
  const q = query.toLowerCase();
  const starts = items.filter((it) => it.label.toLowerCase().startsWith(q));
  const contains = items.filter((it) => !starts.includes(it) && it.label.toLowerCase().includes(q));
  return [...starts, ...contains].slice(0, MAX_ROWS);
}

/**
 * `/` at the start of a line, or after a space, lists the insert menu's items at the caret and
 * narrows them as you type. Up and Down move, Enter or Tab inserts, Escape leaves the text as typed.
 * Focus stays in the note the whole time.
 */
export function SlashMenu({ editorRef, items }: { editorRef: React.RefObject<HTMLElement | null>; items: InsertItem[] }) {
  const [matches, setMatches] = useState<InsertItem[]>([]);
  const [index, setIndex] = useState(0);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const token = useRef<Token | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const open = at !== null && matches.length > 0;

  const close = useCallback(() => {
    token.current = null;
    setAt(null);
  }, []);

  const check = useCallback(() => {
    const editor = editorRef.current;
    const sel = window.getSelection();
    const node = sel?.anchorNode;
    if (!editor || !sel || !sel.isCollapsed || !node || node.nodeType !== Node.TEXT_NODE || !editor.contains(node)) return close();
    const text = node as Text;
    if (text.parentElement?.closest("pre, code, table, a, .md-due, .md-prio, .md-tag")) return close();
    const before = text.data.slice(0, sel.anchorOffset);
    const m = before.match(/(^|\s)\/([a-z]{0,20})$/i);
    if (!m) return close();
    const start = sel.anchorOffset - m[0].length + m[1].length;
    // At the very start of a text node, only a line start counts: not `a/b` split across nodes.
    if (m[1] === "") {
      const block = text.parentElement?.closest("div") ?? editor;
      const lead = document.createRange();
      lead.setStart(block, 0);
      lead.setEnd(text, start);
      if (lead.toString().replace(/​/g, "").trim() !== "") return close();
    }
    const found = matchInsertItems(itemsRef.current, m[2]);
    if (found.length === 0) return close();
    token.current = { node: text, start, end: sel.anchorOffset };
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + 1);
    const r = range.getBoundingClientRect();
    const h = found.length * ROW + 12;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - WIDTH - 8));
    const top = r.bottom + 6 + h <= window.innerHeight - 8 ? r.bottom + 6 : Math.max(8, r.top - 6 - h);
    setMatches(found);
    setIndex(0);
    setAt({ left, top });
  }, [editorRef, close]);

  const pick = useCallback(
    (item: InsertItem) => {
      const t = token.current;
      close();
      if (t && t.node.isConnected) {
        // The `/word` goes; the item then works at the caret where it was.
        t.node.deleteData(t.start, Math.min(t.end, t.node.length) - t.start);
        const sel = window.getSelection();
        const caret = document.createRange();
        caret.setStart(t.node, t.start);
        caret.collapse(true);
        sel?.removeAllRanges();
        sel?.addRange(caret);
        editorRef.current?.dispatchEvent(new Event("input", { bubbles: true }));
      }
      item.run();
    },
    [close, editorRef],
  );

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Backspace") check();
    };
    editor.addEventListener("input", check);
    editor.addEventListener("keyup", onKeyUp);
    editor.addEventListener("blur", close);
    return () => {
      editor.removeEventListener("input", check);
      editor.removeEventListener("keyup", onKeyUp);
      editor.removeEventListener("blur", close);
    };
  }, [editorRef, check, close]);

  // Only while open, and in the capture phase, so the note never sees the keys the menu uses.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const take = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      if (e.key === "ArrowDown") {
        take();
        setIndex((i) => (i + 1) % matches.length);
      } else if (e.key === "ArrowUp") {
        take();
        setIndex((i) => (i - 1 + matches.length) % matches.length);
      } else if (e.key === "Enter" || e.key === "Tab") {
        take();
        pick(matches[index]);
      } else if (e.key === "Escape") {
        take();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, matches, index, pick, close]);

  if (!open) return null;
  return createPortal(
    <div
      role="menu"
      aria-label="Insert"
      className="ui-menu ui-slash-menu"
      style={{ position: "fixed", left: at.left, top: at.top, width: WIDTH, zIndex: 9999 }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {matches.map((item, i) => (
        <InsertRow key={item.label} item={item} active={i === index} onHover={() => setIndex(i)} onPick={pick} />
      ))}
    </div>,
    document.body,
  );
}
