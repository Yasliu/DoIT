import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CalendarBlankIcon, FlagIcon } from "@phosphor-icons/react";

const WIDTH = 52;
const HEIGHT = 22;

/**
 * Anchors the task due-date and priority buttons at the right edge of the task row (inside the
 * editable row's reserved 60 px right gutter) aligned vertically to its first line / checkbox, so
 * they never crowd or obscure text next to the typing caret in Canvas or Dock.
 */
export function computeTaskActionsPlace({
  hostLeft,
  hostTop,
  hostWidth,
  hostOffsetWidth,
  taskRight,
  lineTop,
  lineHeight,
}: {
  hostLeft: number;
  hostTop: number;
  hostWidth: number;
  hostOffsetWidth: number;
  taskRight: number;
  lineTop: number;
  lineHeight: number;
}): { left: number; top: number } {
  const scale = hostOffsetWidth > 0 ? hostWidth / hostOffsetWidth : 1;
  const left = Math.max(0, (taskRight - hostLeft) / scale - WIDTH);
  const top = (lineTop - hostTop) / scale + (lineHeight / scale - HEIGHT) / 2;
  return { left, top };
}

/**
 * Two small buttons on the active task line, for its due date and priority: on the task under the
 * pointer, else on the one the caret is in. `host` is the positioned box around the note body they
 * are drawn in, so they scroll with the text and follow its zoom.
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
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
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
    const taskRect = task.getBoundingClientRect();
    const box = host.getBoundingClientRect();
    const scale = host.offsetWidth > 0 ? box.width / host.offsetWidth : 1;
    const cbRect = task.querySelector<HTMLElement>(".md-cb")?.getBoundingClientRect();
    const hasCb = cbRect && cbRect.height > 0;
    const lineTop = hasCb ? cbRect.top : taskRect.top;
    const lineHeight = hasCb ? cbRect.height : Math.min(taskRect.height, HEIGHT * scale);
    const next = computeTaskActionsPlace({
      hostLeft: box.left,
      hostTop: box.top,
      hostWidth: box.width,
      hostOffsetWidth: host.offsetWidth,
      taskRight: taskRect.right,
      lineTop,
      lineHeight,
    });
    setPlace((prev) =>
      prev && Math.abs(prev.left - next.left) < 0.5 && Math.abs(prev.top - next.top) < 0.5 ? prev : next,
    );
  }, [task, host, layout]);

  if (!task || !place) return null;
  const open = (pick: (task: HTMLElement, anchor: DOMRect) => void) => (e: React.MouseEvent<HTMLButtonElement>) =>
    pick(task, e.currentTarget.getBoundingClientRect());
  const prio = task.getAttribute("data-prio");
  return (
    <div
      ref={pillRef}
      className="ui-task-actions"
      data-passive={hovered !== task ? "true" : undefined}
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
