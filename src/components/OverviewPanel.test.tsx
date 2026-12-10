// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { ActivityLog, NoteItem } from "../api/tauriBridge";
import { isoDay, type ActivityCell } from "../lib/workspaceOverview";
import { heatmapCellAtPoint, heatmapLogicalSize, OverviewPanel } from "./OverviewPanel";

function sampleWeeks(cols = 22): ActivityCell[][] {
  const start = Date.UTC(2026, 6, 6);
  const weeks: ActivityCell[][] = [];
  for (let c = 0; c < cols; c++) {
    const col: ActivityCell[] = [];
    for (let r = 0; r < 7; r++) {
      const idx = c * 7 + r;
      const date = new Date(start + idx * 86_400_000).toISOString().slice(0, 10);
      col.push({ date, count: (idx % 5) + 1, inRange: !(c === cols - 1 && r === 6) });
    }
    weeks.push(col);
  }
  return weeks;
}

describe("heatmapLogicalSize and heatmapCellAtPoint", () => {
  it("computes the exact logical canvas bounds", () => {
    expect(heatmapLogicalSize(22)).toEqual({ width: 371, height: 120 });
    expect(heatmapLogicalSize(0)).toEqual({ width: 44, height: 120 });
  });

  it("maps valid canvas coordinates to in-range cells and rejects margins, gaps, and out-of-range cells", () => {
    const weeks = sampleWeeks(22);
    const { width, height } = heatmapLogicalSize(22);

    // Col 0, Row 0 sits at [32..44, 18..30]
    expect(heatmapCellAtPoint(35, 22, width, height, weeks)).toEqual(weeks[0][0]);
    // Col 2, Row 3 sits at [32 + 30 .. 32 + 42, 18 + 45 .. 18 + 57] = [62..74, 63..75]
    expect(heatmapCellAtPoint(65, 66, width, height, weeks)).toEqual(weeks[2][3]);

    // Left label gutter, top month header, right padding
    expect(heatmapCellAtPoint(10, 22, width, height, weeks)).toBeNull();
    expect(heatmapCellAtPoint(35, 10, width, height, weeks)).toBeNull();
    expect(heatmapCellAtPoint(width - 4, 22, width, height, weeks)).toBeNull();

    // 3px gaps between columns and rows
    expect(heatmapCellAtPoint(45, 22, width, height, weeks)).toBeNull();
    expect(heatmapCellAtPoint(35, 31, width, height, weeks)).toBeNull();

    // Out-of-range trailing cell in final column
    const lastColX = 32 + 21 * 15 + 4;
    const lastRowY = 18 + 6 * 15 + 4;
    expect(heatmapCellAtPoint(lastColX, lastRowY, width, height, weeks)).toBeNull();

    // Proportional scaling when the canvas shrinks below logical width
    expect(heatmapCellAtPoint(65 * 0.5, 66 * 0.5, width * 0.5, height * 0.5, weeks)).toEqual(weeks[2][3]);
    expect(heatmapCellAtPoint(10, 10, 0, height, weeks)).toBeNull();
  });
});

describe("OverviewPanel scroll and canvas heatmap", () => {
  const renderPanel = (notes: NoteItem[] = [], activityLog?: ActivityLog | null) => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const noop = () => {};
    act(() => {
      root.render(
        <OverviewPanel
          notes={notes}
          shelves={["Work"]}
          activityLog={activityLog ?? null}
          onBack={noop}
          onOpenNote={noop}
          onSelectShelf={noop}
          onToggleTask={noop}
          onNewNote={noop}
        />,
      );
    });
    return {
      host,
      cleanup: () => {
        act(() => root.unmount());
        host.remove();
      },
    };
  };

  it("places the header outside .scroll without position:sticky and renders a single-canvas heatmap without grid spans or nested scrollers", () => {
    const todayKey = isoDay(Date.now());
    const notes: NoteItem[] = [
      {
        id: "n1",
        title: "Overview sample",
        content: [{ id: "c1", text: "Task one", is_todo: true, completed: false }],
        category: "Work",
        last_edited: Date.now(),
        grid_coordinates: { x: 0, y: 0, w: 320, h: 220 },
      },
    ];
    const log: ActivityLog = {
      version: 1,
      seeded: true,
      days: { [todayKey]: { edits: 4, created: 1, tasks_completed: 2 } },
    };

    const { host, cleanup } = renderPanel(notes, log);

    const header = host.querySelector<HTMLElement>(".ui-overview-header");
    const scroller = host.querySelector<HTMLElement>(".scroll");
    expect(header).not.toBeNull();
    expect(scroller).not.toBeNull();
    expect(header!.classList.contains("sticky")).toBe(false);
    expect(header!.closest(".scroll")).toBeNull();
    expect(scroller!.contains(header)).toBe(false);

    const heatmapWrap = host.querySelector<HTMLElement>(".ui-overview-heatmap");
    const canvas = host.querySelector<HTMLCanvasElement>("canvas.ui-overview-heatmap-canvas");
    expect(heatmapWrap).not.toBeNull();
    expect(canvas).not.toBeNull();
    expect(heatmapWrap!.closest(".overflow-x-auto")).toBeNull();
    expect(heatmapWrap!.querySelector(".ui-overview-cell")).toBeNull();
    expect(host.querySelectorAll(".ui-overview-cell")).toHaveLength(5);

    cleanup();
  });

  it("switches activity tabs and ignores stationary-cursor move events on both pace bars and heatmap canvas", () => {
    const todayKey = isoDay(Date.now());
    const log: ActivityLog = {
      version: 1,
      seeded: true,
      days: { [todayKey]: { edits: 5, created: 0, tasks_completed: 3 } },
    };

    const { host, cleanup } = renderPanel([], log);

    const activityCard = host.querySelector<HTMLElement>('section[aria-label="Edit activity"]')!;
    const editsTab = activityCard.querySelector<HTMLButtonElement>('button[role="tab"]:nth-of-type(1)')!;
    const tasksTab = activityCard.querySelector<HTMLButtonElement>('button[role="tab"]:nth-of-type(2)')!;
    expect(editsTab.getAttribute("aria-selected")).toBe("true");
    expect(tasksTab.getAttribute("aria-selected")).toBe("false");

    act(() => tasksTab.click());
    expect(editsTab.getAttribute("aria-selected")).toBe("false");
    expect(tasksTab.getAttribute("aria-selected")).toBe("true");
    act(() => editsTab.click());

    // Pace card: stationary pointer coordinates must not update readout when another bar passes beneath cursor.
    const barsGroup = host.querySelector<HTMLElement>('[aria-label="14-day pace"]')!;
    const barButtons = barsGroup.querySelectorAll<HTMLButtonElement>("button[data-pace-tip]");
    expect(barButtons.length).toBe(14);
    const firstTip = barButtons[0].getAttribute("data-pace-tip")!;
    const lastTip = barButtons[13].getAttribute("data-pace-tip")!;
    const paceFooter = host.querySelector<HTMLElement>('section[aria-label="Editing pace"] > div:last-child > span:first-child')!;
    expect(paceFooter.textContent).toBe("Last 14 days");

    act(() => {
      barButtons[0].dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 50, clientY: 50 }));
    });
    expect(paceFooter.textContent).toBe(firstTip);

    act(() => {
      barButtons[13].dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 50, clientY: 50 }));
    });
    expect(paceFooter.textContent).toBe(firstTip);

    act(() => {
      barButtons[13].dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 90, clientY: 50 }));
    });
    expect(paceFooter.textContent).toBe(lastTip);

    act(() => {
      barsGroup.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: host }));
    });
    expect(paceFooter.textContent).toBe("Last 14 days");

    // Heatmap canvas: moving over a cell updates the readout, duplicate stationary coords skip getBoundingClientRect, leave clears it.
    const canvas = activityCard.querySelector<HTMLCanvasElement>("canvas.ui-overview-heatmap-canvas")!;
    const heatmapFooter = activityCard.querySelector<HTMLElement>(":scope > div:last-child > span:first-child")!;
    const rectSpy = vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 200, canvas.width, canvas.height));

    // Col 1, Row 0 is always inside the 22-week range regardless of weekday alignment (100 + 32 + 15 + 4 = 151, 200 + 18 + 4 = 222).
    act(() => {
      canvas.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 151, clientY: 222 }));
    });
    expect(rectSpy).toHaveBeenCalledTimes(1);
    const firstReadout = heatmapFooter.textContent;
    expect(firstReadout).toContain("edits");

    act(() => {
      canvas.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 151, clientY: 222 }));
    });
    expect(rectSpy).toHaveBeenCalledTimes(1);
    expect(heatmapFooter.textContent).toBe(firstReadout);

    act(() => {
      canvas.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: host }));
    });
    expect(heatmapFooter.textContent).toBe("");

    cleanup();
  });
});
