import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyPerformanceProfile,
  normalizePerformanceMode,
  OPAQUE_CACHE_KEY,
  PERF_CACHE_KEY,
  resolveLowEnd,
} from "./index";

describe("performance profile helpers", () => {
  const storage = new Map<string, string>();
  const attrs = new Map<string, string>();
  const dataset: Record<string, string> = {};

  beforeEach(() => {
    storage.clear();
    attrs.clear();
    for (const k of Object.keys(dataset)) delete dataset[k];

    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });

    vi.stubGlobal("document", {
      documentElement: {
        dataset,
        toggleAttribute: (name: string, force?: boolean) => {
          const next = force ?? !attrs.has(name);
          if (next) attrs.set(name, "");
          else attrs.delete(name);
          return next;
        },
        hasAttribute: (name: string) => attrs.has(name),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("normalizes performance mode strings cleanly", () => {
    expect(normalizePerformanceMode(undefined)).toBe("auto");
    expect(normalizePerformanceMode(null)).toBe("auto");
    expect(normalizePerformanceMode("auto")).toBe("auto");
    expect(normalizePerformanceMode(" LOW ")).toBe("low");
    expect(normalizePerformanceMode("on")).toBe("low");
    expect(normalizePerformanceMode("High")).toBe("high");
    expect(normalizePerformanceMode("off")).toBe("high");
    expect(normalizePerformanceMode("unknown")).toBe("auto");
  });

  it("resolves user overrides over hardware detection", () => {
    expect(resolveLowEnd("auto", true)).toBe(true);
    expect(resolveLowEnd("auto", false)).toBe(false);
    expect(resolveLowEnd("low", false)).toBe(true);
    expect(resolveLowEnd("high", true)).toBe(false);
  });

  it("writes data-perf, data-opaque-window and caches values", () => {
    expect(
      applyPerformanceProfile({
        mode: "auto",
        detected: true,
        windowOpaque: true,
      }),
    ).toBe(true);
    expect(dataset.perf).toBe("low");
    expect(attrs.has("data-opaque-window")).toBe(true);
    expect(storage.get(PERF_CACHE_KEY)).toBe("low");
    expect(storage.get(OPAQUE_CACHE_KEY)).toBe("1");

    expect(
      applyPerformanceProfile({
        mode: "high",
      }),
    ).toBe(false);
    expect(dataset.perf).toBe("normal");
    expect(storage.get(PERF_CACHE_KEY)).toBe("normal");
    expect(attrs.has("data-opaque-window")).toBe(true);
  });
});
