/**
 * Dev builds in a plain browser only: stands in for the Rust backend with a fixed dataset, so the UI
 * can be checked against demo and worst-case data without a Tauri build. `?data=` picks the dataset
 * and `?design=` the design; a bar at the bottom switches both. Imported first in `main.tsx`,
 * because the design is read from storage the moment `platform` loads.
 */
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { DATASETS, dataset, type DatasetName } from "./fixtures";
import { mountToggle } from "./toggle";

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

  mountToggle([
    {
      param: "data",
      current: name,
      options: [
        ["demo", "Demo data"],
        ["worst", "Worst case"],
        ["empty", "Empty"],
        ["one", "One"],
        ["huge", "1,284 notes"],
      ],
    },
    {
      param: "design",
      current: design,
      options: [
        ["modern", "Default"],
        ["markdown", "ILOVEMARKDOWN"],
      ],
    },
  ]);
}

if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) install();
