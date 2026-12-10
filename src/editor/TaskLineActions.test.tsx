// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { computeTaskActionsPlace } from "./TaskLineActions";

describe("computeTaskActionsPlace", () => {
  it("anchors actions at the task's right gutter aligned to line 1 at 1x scale", () => {
    // WIDTH=52, HEIGHT=22 -> host is 400px wide, task spans right to hostRight (400), cb height=15 at top=3.5 -> center at y=11 -> top=0.
    const pos = computeTaskActionsPlace({
      hostLeft: 100,
      hostTop: 200,
      hostWidth: 400,
      hostOffsetWidth: 400,
      taskRight: 500,
      lineTop: 203.5,
      lineHeight: 15,
    });
    expect(pos.left).toBe(348);
    expect(pos.top).toBe(0);
  });

  it("stays anchored to the first line on tall wrapped tasks and adjusts accurately under zoom scale", () => {
    // Zoomed to 1.25x: hostOffsetWidth=320, rendered hostWidth=400.
    // Even if task wraps onto multiple lines (taskRight still hostLeft + 400 = 500), line 1 cb top/height stay on line 1.
    const zoomed = computeTaskActionsPlace({
      hostLeft: 100,
      hostTop: 200,
      hostWidth: 400,
      hostOffsetWidth: 320,
      taskRight: 500,
      lineTop: 205,
      lineHeight: 18.75, // 15 * 1.25
    });
    // (500 - 100) / 1.25 - 52 = 320 - 52 = 268
    // (205 - 200) / 1.25 + (15 - 22) / 2 = 4 - 3.5 = 0.5
    expect(zoomed.left).toBeCloseTo(268, 5);
    expect(zoomed.top).toBeCloseTo(0.5, 5);

    // Zoomed out to 0.8x: hostOffsetWidth=500, rendered hostWidth=400.
    const shrunk = computeTaskActionsPlace({
      hostLeft: 50,
      hostTop: 100,
      hostWidth: 400,
      hostOffsetWidth: 500,
      taskRight: 450,
      lineTop: 120,
      lineHeight: 12, // 15 * 0.8
    });
    // (450 - 50) / 0.8 - 52 = 500 - 52 = 448
    // (120 - 100) / 0.8 + (15 - 22) / 2 = 25 - 3.5 = 21.5
    expect(shrunk.left).toBeCloseTo(448, 5);
    expect(shrunk.top).toBeCloseTo(21.5, 5);
  });
});
