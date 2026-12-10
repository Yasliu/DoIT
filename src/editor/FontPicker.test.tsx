// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOTE_FONTS } from "../api/tauriBridge";
import { FontPicker, _resetFontPickerCacheForTest, computeFontWindow } from "./FontPicker";

const { getSystemFontsMock } = vi.hoisted(() => ({
  getSystemFontsMock: vi.fn<() => Promise<string[]>>(async () => []),
}));

vi.mock("../api/tauriBridge", async (original) => {
  const mod = await original<typeof import("../api/tauriBridge")>();
  return {
    ...mod,
    tauriApi: {
      ...mod.tauriApi,
      getSystemFonts: getSystemFontsMock,
    },
  };
});

const SAMPLE_FONTS = Array.from({ length: 300 }, (_, i) => `Custom Font ${String(i).padStart(3, "0")}`);

describe("computeFontWindow", () => {
  it("handles empty lists and unmeasured containers", () => {
    expect(computeFontWindow(0, 0, 400, 200)).toEqual({ start: 0, end: 0 });
    expect(computeFontWindow(300, 0, 0, 0)).toEqual({ start: 0, end: 18 });
    expect(computeFontWindow(5, 0, 0, 0)).toEqual({ start: 0, end: 5 });
  });

  it("computes windowed slices across top, middle, bottom, and short containers", () => {
    // Top of list (list starts at y=220, container height=320, scrollTop=0)
    expect(computeFontWindow(300, 0, 320, 220)).toEqual({ start: 0, end: 10 });
    // Middle: scrollTop=1600 -> viewTop=1380 (row 43), viewBottom=1700 (row 54)
    expect(computeFontWindow(300, 1600, 320, 220)).toEqual({ start: 37, end: 60 });
    // Bottom clamped to total=300
    expect(computeFontWindow(300, 10000, 320, 220)).toEqual({ start: 299, end: 300 });
    // Near bottom (scrollTop=9500)
    expect(computeFontWindow(300, 9500, 320, 220)).toEqual({ start: 284, end: 300 });
    // Short container (height=64px -> 2 rows visible + overscan)
    expect(computeFontWindow(300, 540, 64, 220)).toEqual({ start: 4, end: 18 });
  });
});

describe("FontPicker", () => {
  let host: HTMLDivElement;
  let anchor: HTMLButtonElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    _resetFontPickerCacheForTest();
    getSystemFontsMock.mockReset();
    host = document.body.appendChild(document.createElement("div"));
    anchor = document.body.appendChild(document.createElement("button"));
    anchor.getBoundingClientRect = () => new DOMRect(200, 40, 28, 28);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    anchor.remove();
  });

  it("renders visibly on mount, focuses search, virtualizes 300 fonts, filters, and picks", async () => {
    getSystemFontsMock.mockResolvedValueOnce(SAMPLE_FONTS);
    const onPick = vi.fn();
    const onClose = vi.fn();

    await act(async () => {
      root.render(<FontPicker anchor={anchor} current="Instrument Sans" onPick={onPick} onClose={onClose} />);
    });

    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="Typeface"]')!;
    expect(menu).not.toBeNull();
    expect(menu.style.visibility).not.toBe("hidden");

    const searchInput = menu.querySelector<HTMLInputElement>('input[aria-label="Search fonts"]')!;
    expect(document.activeElement).toBe(searchInput);

    const renderedButtons = menu.querySelectorAll('[role="menuitemradio"]');
    // Presets + initial window (~18), far fewer than all 300 installed fonts.
    expect(renderedButtons.length).toBeGreaterThan(NOTE_FONTS.length);
    expect(renderedButtons.length).toBeLessThan(NOTE_FONTS.length + 30);

    // Filter down to a specific font and pick it.
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(searchInput, "Font 150");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const filteredButtons = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
    const targetBtn = filteredButtons.find((b) => b.textContent?.includes("Custom Font 150"));
    expect(targetBtn).toBeDefined();

    act(() => {
      targetBtn!.click();
    });

    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0]).toBe("Custom Font 150");
    expect(onPick.mock.calls[0][1]).toContain('"Custom Font 150"');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("caches fetched system fonts even if closed before the IPC call resolves", async () => {
    let resolveFonts!: (list: string[]) => void;
    getSystemFontsMock.mockImplementationOnce(
      () =>
        new Promise<string[]>((resolve) => {
          resolveFonts = resolve;
        }),
    );

    await act(async () => {
      root.render(<FontPicker anchor={anchor} current="Instrument Sans" onPick={() => {}} onClose={() => {}} />);
    });

    // Unmount (user clicked away) before backend responds.
    act(() => {
      root.unmount();
    });

    // Backend resolves after unmount.
    await act(async () => {
      resolveFonts(["Alpha Sans", "Beta Serif"]);
      await Promise.resolve();
    });

    // Remounting should use cached fonts immediately without calling getSystemFonts again.
    root = createRoot(host);
    await act(async () => {
      root.render(<FontPicker anchor={anchor} current="Instrument Sans" onPick={() => {}} onClose={() => {}} />);
    });

    expect(getSystemFontsMock).toHaveBeenCalledTimes(1);
    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="Typeface"]')!;
    expect(menu.textContent).toContain("Alpha Sans");
    expect(menu.textContent).toContain("Beta Serif");
  });
});
