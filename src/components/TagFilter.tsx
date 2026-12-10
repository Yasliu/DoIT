import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import type { WorkspaceTagSummary } from "../lib/tags";

const SHOWN = 12;

interface TagFilterProps {
  /** Every tag in the workspace, most used first. */
  tags: WorkspaceTagSummary[];
  active: string | null;
  onSelect: (tag: string | null) => void;
}

/**
 * The canvas header's tag filter: one segmented pill, "All" and the most used tags, with the
 * selected option raised. When they don't fit, the pill scrolls inside itself: the cut edge fades,
 * and the selected tag is kept in view. The sidebar lists every tag.
 */
export function TagFilter({ tags, active, onSelect }: TagFilterProps) {
  const shown = useMemo(() => {
    const top = tags.slice(0, SHOWN);
    const picked = active && !top.some((t) => t.tag === active) ? tags.find((t) => t.tag === active) : undefined;
    return picked ? [...top, picked] : top;
  }, [tags, active]);
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const edges = useOverflowEdges(list, shown.length);
  const activeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  if (shown.length === 0) return null;
  const options: Array<{ tag: string | null; count?: number }> = [{ tag: null }, ...shown];

  return (
    <div
      ref={setList}
      role="radiogroup"
      aria-label="Filter by tag"
      className="ui-pill"
      data-fade-start={edges.start || undefined}
      data-fade-end={edges.end || undefined}
    >
      {options.map(({ tag, count }) => {
        const selected = tag === active;
        return (
          <button
            key={tag ?? ""}
            ref={selected ? activeRef : undefined}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => !selected && onSelect(tag)}
            className="ui-pill-option"
            title={tag ? `#${tag}` : undefined}
          >
            {selected && (
              <motion.span
                layoutId="tag-filter-thumb"
                className="ui-pill-thumb"
                transition={{ type: "spring", duration: 0.3, bounce: 0 }}
              />
            )}
            <span className="ui-pill-label">
              <span className="truncate">{tag ? `#${tag}` : "All"}</span>
            </span>
            {count !== undefined && <span className="ui-pill-count">{count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Which sides of a horizontal scroller have more content past the edge; `items` rechecks on change. */
function useOverflowEdges(el: HTMLElement | null, items: number) {
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    if (!el) return;
    const check = () => {
      const start = el.scrollLeft > 1;
      const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    };
    check();
    const resized = new ResizeObserver(check);
    resized.observe(el);
    el.addEventListener("scroll", check, { passive: true });
    return () => {
      resized.disconnect();
      el.removeEventListener("scroll", check);
    };
  }, [el, items]);
  return edges;
}
