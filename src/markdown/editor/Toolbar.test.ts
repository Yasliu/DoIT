import { describe, expect, it } from "vitest";
import { toolbarLayout } from "./Toolbar";

describe("toolbarLayout", () => {
  it("uses compact wrapping mode without dividers on narrow widths (< 500px)", () => {
    for (const width of [320, 385, 499]) {
      expect(toolbarLayout(width)).toEqual({
        tier: "compact",
        showFontName: false,
        showSeparators: false,
      });
    }
  });

  it("hides only the font name in the lower-medium band (500px–579px)", () => {
    for (const width of [500, 540, 579]) {
      expect(toolbarLayout(width)).toEqual({
        tier: "medium",
        showFontName: false,
        showSeparators: true,
      });
    }
  });

  it("shows font name and dividers in the upper-medium band (580px–699px)", () => {
    for (const width of [580, 620, 699]) {
      expect(toolbarLayout(width)).toEqual({
        tier: "medium",
        showFontName: true,
        showSeparators: true,
      });
    }
  });

  it("expands to enlarged roomy sizing on wide/maximized bars (>= 700px)", () => {
    for (const width of [700, 960, 1200]) {
      expect(toolbarLayout(width)).toEqual({
        tier: "roomy",
        showFontName: true,
        showSeparators: true,
      });
    }
  });
});
