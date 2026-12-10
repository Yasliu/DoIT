/**
 * The frontend's one platform seam. It answers two questions, and components ask it rather than
 * sniffing anything themselves:
 *
 * - Which OS (`platform`, `isLinux`): only for real OS behaviour, such as GNOME wording, the window
 *   frame Linux draws itself and WebKitGTK workarounds.
 * - Which design (`isModern`, `pick`, `text`): always "modern", in `./modern/` and
 *   `src/components`. "classic" is the original look, still in the tree but unreachable.
 *
 * `markPlatform` writes both on <html> as `data-platform` and `data-design` before React renders.
 */

import { trackWindowFrame } from "./modern/frame";
import { trackPillLook } from "./pillLook";
import { applyModernTheme, restoreModernTheme, themeFromSettings, type ThemeSettings } from "./modern/theme";

export type Platform = "windows" | "linux" | "macos" | "other";

function detect(): Platform {
  if (typeof navigator === "undefined") return "other";
  const ua = navigator.userAgent;
  if (/Windows/i.test(ua)) return "windows";
  if (/Mac OS X|Macintosh/i.test(ua)) return "macos";
  if (/Linux|X11/i.test(ua)) return "linux";
  return "other";
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Dev builds only: `localStorage["doit.dev-platform"] = "windows"` previews another OS's UI. */
const devPlatform = import.meta.env.DEV ? (readStorage("doit.dev-platform") as Platform | null) : null;

export const platform: Platform = devPlatform ?? detect();
export const isLinux = platform === "linux";

export const PERF_CACHE_KEY = "doit.perf";
export const OPAQUE_CACHE_KEY = "doit.window_opaque";

export type PerfMode = "auto" | "low" | "high";

export const PERF_MODES: readonly PerfMode[] = ["auto", "low", "high"];

export const PERF_MODE_LABELS: Record<PerfMode, string> = {
  auto: "Auto",
  low: "On",
  high: "Off",
};

export function formatDeviceProfileHint(profile: {
  total_ram_mb: number;
  vram_mb: number | null;
  cpu_threads: number;
  low_end_detected: boolean;
}): string {
  const parts: string[] = [];
  if (profile.vram_mb !== null && profile.vram_mb > 0) parts.push(`${profile.vram_mb} MB GPU VRAM`);
  if (profile.total_ram_mb > 0) {
    parts.push(`${Math.max(1, Math.round(profile.total_ram_mb / 1024))} GB RAM`);
  }
  if (profile.cpu_threads > 0) parts.push(`${profile.cpu_threads} threads`);
  const summary = parts.length > 0 ? `Detected ${parts.join(" · ")}. ` : "";
  return profile.low_end_detected
    ? `${summary}Auto enables low-end mode.`
    : `${summary}Auto uses standard rendering.`;
}

export function normalizePerformanceMode(value?: string | null): PerfMode {
  const clean = value?.trim().toLowerCase();
  if (clean === "low" || clean === "on" || clean === "true") return "low";
  if (clean === "high" || clean === "off" || clean === "false") return "high";
  return "auto";
}

export function resolveLowEnd(mode: PerfMode, detected: boolean): boolean {
  if (mode === "low") return true;
  if (mode === "high") return false;
  return detected;
}

let detectedLowEnd = readStorage(PERF_CACHE_KEY) === "low";
let currentWindowOpaque = readStorage(OPAQUE_CACHE_KEY) === "1";

export function applyPerformanceProfile(options: {
  mode?: string | null;
  detected?: boolean;
  active?: boolean;
  windowOpaque?: boolean;
}): boolean {
  if (typeof options.detected === "boolean") detectedLowEnd = options.detected;
  if (typeof options.windowOpaque === "boolean") {
    currentWindowOpaque = options.windowOpaque;
    try {
      localStorage.setItem(OPAQUE_CACHE_KEY, options.windowOpaque ? "1" : "0");
    } catch {
      /* ignore */
    }
  }
  const mode = normalizePerformanceMode(options.mode);
  const active =
    typeof options.active === "boolean" && options.mode === undefined
      ? options.active
      : resolveLowEnd(mode, detectedLowEnd);
  try {
    localStorage.setItem(PERF_CACHE_KEY, active ? "low" : "normal");
  } catch {
    /* ignore */
  }
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.dataset.perf = active ? "low" : "normal";
    root.toggleAttribute("data-opaque-window", currentWindowOpaque);
  }
  return active;
}

export function isLowEndActive(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.perf === "low";
}

/** Every window uses the modern design; the classic components still in the tree ask this. */
export const isModern = true;

/** The classic value, or the modern one when this window uses the modern design. */
export function pick<T>(_classic: T, modern: T): T {
  return modern;
}

/** Runs before React renders, so the first paint already has the right styles and theme. */
export function markPlatform(): void {
  const root = document.documentElement;
  root.dataset.platform = platform;
  root.dataset.design = "modern";
  root.dataset.perf = readStorage(PERF_CACHE_KEY) === "low" ? "low" : "normal";
  root.toggleAttribute("data-opaque-window", readStorage(OPAQUE_CACHE_KEY) === "1");
  if ("__TAURI_INTERNALS__" in window) trackPillLook();
  restoreModernTheme();
  if (!window.location.search.includes("window=tray")) trackWindowFrame();
}

/** Applies the saved look once settings load: `palette`, `appearance`, `glass` and `boxy`. */
export function applyThemeSettings(settings: ThemeSettings & { performance_mode?: string | null }): void {
  if (settings.performance_mode !== undefined) {
    applyPerformanceProfile({ mode: settings.performance_mode });
  }
  applyModernTheme(themeFromSettings(settings));
}

/** UI copy that the modern design words differently. */
export const text = {
  newCategory: pick("New category", "New shelf"),
  categoryPlaceholder: pick("Category name...", "Shelf name"),
  emptyShelf: pick("Nothing on this shelf yet.", "No notes on this shelf."),
  emptyShelfAction: pick("Click to write the first one", "New note"),
  noNotes: pick("An empty canvas. Write the first note and it will find a shelf.", "No notes yet."),
  openNoteToWrite: pick("Open to start writing.", "Empty note"),
  loadingWorkspace: pick("Opening the workspace…", "Loading notes…"),
};
