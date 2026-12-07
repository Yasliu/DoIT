import { describe, expect, it } from "vitest";
import { computeOpenShiftX, computeStageFlipX } from "./useCanvasFlip";

describe("useCanvasFlip math", () => {
  it("computes clamped positive FLIP shift on note open", () => {
    // 1920px wide canvas, 1000px stage, 540px drawer -> closedLeft 460, openLeft 190, rightGap 190.
    // Raw delta is 270, clamped to rightGap (190) + grace (16) = 206.
    expect(computeOpenShiftX(1920, 1000, 540)).toBe(206);

    // Narrow 1200px canvas, 1000px stage, 480px drawer -> closedLeft 100, openLeft 0, rightGap 0.
    // Clamped to grace (16) so cards stay inside padding.
    expect(computeOpenShiftX(1200, 1000, 480)).toBe(16);

    // Very wide screen where stage shifts less than remaining margin.
    expect(computeOpenShiftX(2800, 1000, 480)).toBe(240);
  });

  it("returns zero shift when geometry leaves the stage still", () => {
    expect(computeOpenShiftX(0, 1000, 500)).toBe(0);
    expect(computeOpenShiftX(900, 1000, 400)).toBe(0);
  });

  it("computes full unclamped leftward shift when closing a note", () => {
    // Closing moves main from 1380px (openLeft=190) back to 1920px (closedLeft=460).
    // Stage sits at closedLeft=460 and glides from translateX(-270px) -> 0 cleanly.
    expect(
      computeStageFlipX({
        prevRelLeft: 190,
        currRelLeft: 460,
        availableRightGap: 460,
        isClosing: true,
      }),
    ).toBe(-270);

    // Tiny sub-pixel deltas are ignored.
    expect(
      computeStageFlipX({
        prevRelLeft: 460.2,
        currRelLeft: 460,
        availableRightGap: 0,
        isClosing: true,
      }),
    ).toBe(0);
  });
});
