import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CalendarBlankIcon, FlagIcon } from "@phosphor-icons/react";

const WIDTH = 52;
const HEIGHT = 22;

/**
 * Two small buttons after the end of a task line, for its due date and its priority: on the task
 * under the pointer, else on the one the caret is in. `host` is the positioned box around the note
 * body they are drawn in, so they scroll with the text and follow its zoom.
 */
export function TaskLineActions({
  bodyRef,
  host,
  onDueDate,
  onPriority,
}: {
  bodyRef: React.RefObject<HTMLElement | null>;
  host: HTMLElement | null;
  onDueDate: (task: HTMLElement, anchor: DOMRect) => void;
  onPriority: (task: HTMLElement, anchor: DOMRect) => void;
}) {
  const [hovered, setHovered] = useState<HTMLElement | null>(null);
  const [caret, setCaret] = useState<HTMLElement | null>(null);
  /** `over` when a long line leaves no room after it, so the buttons sit on its text. */
  const [place, setPlace] = useState<{ left: number; top: number; over: boolean } | null>(null);
  const [layout, setLayout] = useState(0);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const task = hovered?.isConnected ? hovered : caret?.isConnected ? caret : null;

  useEffect(() => {
    const body = bodyRef.current;
    if (!host || !body) return;
    const taskAt = (node: Node | null) => {
      const el = node instanceof HTMLElement ? node : node?.parentElement;
      const found = el?.closest<HTMLElement>(".md-task");
      return found && body.contains(found) ? found : null;
    };
    // Crossing into the buttons keeps the task they belong to.
    const onOver = (e: PointerEvent) => {
      if (pillRef.current?.contains(e.target as Node)) return;
      setHovered(taskAt(e.target as Node));
    };
    const onLeave = () => setHovered(null);
    const onSelection = () => {
      const sel = window.getSelection();
      setCaret(sel && body.contains(sel.anchorNode) ? taskAt(sel.anchorNode) : null);
    };
    // A line that changes (typed, or a date or priority put on it) or rewraps moves its end.
    const relayout = () => setLayout((n) => n + 1);
    const resize = new ResizeObserver(relayout);
    resize.observe(body);
    const edits = new MutationObserver(relayout);
    edits.observe(body, { childList: true, subtree: true, characterData: true });
    host.addEventListener("pointerover", onOver);
    host.addEventListener("pointerleave", onLeave);
    document.addEventListener("selectionchange", onSelection);
    return () => {
      resize.disconnect();
      edits.disconnect();
      host.removeEventListener("pointerover", onOver);
      host.removeEventListener("pointerleave", onLeave);
      document.removeEventListener("selectionchange", onSelection);
    };
  }, [bodyRef, host]);

  useLayoutEffect(() => {
    if (!task || !host) {
      setPlace(null);
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(task);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0);
    const end = rects[rects.length - 1] ?? task.getBoundingClientRect();
    const box = host.getBoundingClientRect();
    // Client rects are in screen pixels; positions inside `host` are in its own, zoomed or not.
    const scale = host.offsetWidth > 0 ? box.width / host.offsetWidth : 1;
    const after = (end.right - box.left) / scale + 8;
    const left = Math.min(after, host.offsetWidth - WIDTH);
    const top = (end.top - box.top) / scale + (end.height / scale - HEIGHT) / 2;
    setPlace({ left: Math.max(0, left), top, over: left < after });
  }, [task, host, layout]);

  if (!task || !place) return null;
  const open = (pick: (task: HTMLElement, anchor: DOMRect) => void) => (e: React.MouseEvent<HTMLButtonElement>) =>
    pick(task, e.currentTarget.getBoundingClientRect());
  const prio = task.getAttribute("data-prio");
  return (
    <div
      ref={pillRef}
      className="ui-task-actions"
      data-over={place.over || undefined}
      style={{ left: place.left, top: place.top }}
      contentEditable={false}
    >
      <button
        type="button"
        aria-label="Due date"
        title="Due date"
        // The caret stays on its line, so the picker knows which task it is for.
        onMouseDown={(e) => e.preventDefault()}
        onClick={open(onDueDate)}
      >
        <CalendarBlankIcon size={13} />
      </button>
      <button
        type="button"
        aria-label="Priority"
        title="Priority"
        data-prio={prio ?? undefined}
        onMouseDown={(e) => e.preventDefault()}
        onClick={open(onPriority)}
      >
        <FlagIcon size={13} weight={prio === "high" ? "fill" : "regular"} />
      </button>
    </div>
  );
}
