/**
 * Dev builds in a plain browser only: stands in for the Rust backend with a fixed dataset, so the UI
 * can be checked against demo and worst-case data without a Tauri build. `?data=` picks the dataset
 * (demo, worst, empty, one, huge) and `?design=` the design (modern, markdown). Imported first in `main.tsx`,
 * because the design is read from storage the moment `platform` loads.
 */
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { DATASETS, dataset, type DatasetName } from "./fixtures";

const DESIGN_CACHE_KEY = "doit.design"; // platform/index.ts

function install() {
  const params = new URLSearchParams(window.location.search);
  const name: DatasetName = DATASETS.find((d) => d === params.get("data")) ?? "demo";
  const design = params.get("design") === "markdown" ? "markdown" : "modern";
  localStorage.setItem(DESIGN_CACHE_KEY, design);
  localStorage.removeItem("doit.settings");
  // `?glass=1` starts with the default design's Glass look on (a setting, so it goes where the bridge
  // keeps settings in a browser).
  if (params.get("glass") === "1") localStorage.setItem("doit.settings", JSON.stringify({ glass: true }));

  const data = dataset(name);
  mockWindows("main");
  // `?ipc=<ms>` answers every command that late, like a cold disk read of a big workspace.
  const ipcDelay = Number(params.get("ipc")) || 0;
  const answer = (cmd: string, args: unknown) => {
    switch (cmd) {
      case "get_notes":
        return data.notes;
      case "get_shelves":
        return data.shelves;
      case "list_trash":
        return data.trash;
      case "get_activity_log":
      case "seed_activity_log":
      case "record_activity_event":
        return data.activity;
      case "list_templates":
      case "get_system_fonts":
        return [];
      case "get_device_profile":
        return {
          total_ram_mb: 16384,
          vram_mb: params.get("perf") === "low" ? 512 : 4096,
          cpu_threads: 12,
          low_end_detected: params.get("perf") === "low",
          low_end_active: params.get("perf") === "low",
          window_opaque: false,
          mode: "auto",
          reason: params.get("perf") === "low" ? "vram" : null,
        };
      case "save_note":
        return (args as { note?: unknown } | undefined)?.note ?? null;
      case "get_settings":
      case "update_settings":
        // The bridge falls back to its defaults in browser storage.
        throw new Error("preview: no settings backend");
      default:
        return null;
    }
  };
  mockIPC(
    (cmd, args) =>
      ipcDelay > 0
        ? new Promise((resolve) => setTimeout(resolve, ipcDelay)).then(() => answer(cmd, args))
        : answer(cmd, args),
    { shouldMockEvents: true },
  );
}

if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) install();
