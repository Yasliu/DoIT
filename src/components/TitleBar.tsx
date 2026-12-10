import {
  MinusIcon as Minus,
  SidebarIcon as PanelLeft,
  MagnifyingGlassIcon as Search,
  GearIcon as Settings,
  SquareIcon as Square,
  XIcon as X,
} from "@phosphor-icons/react";
import { Seek } from "./Seek";
import { tauriApi } from "../api/tauriBridge";
import type { UpdateState } from "../hooks/useAppUpdate";
import { isModern } from "../platform";

interface TitleBarProps {
  view?: string;
  query: string;
  onQuery: (value: string) => void;
  mini: boolean;
  onToggleMini: () => void;
  onOpenSettings?: () => void;
  isSettings?: boolean;
  /** Modern design only: the sidebar toggle and the search field that opens Spotlight. */
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  onOpenSearch?: () => void;
  /** Modern design only: an update waiting in the collapsed sidebar marks its expand button. */
  updateStatus?: UpdateState["status"];
}

export function TitleBar({
  query,
  onQuery,
  mini,
  onToggleMini,
  onOpenSettings,
  isSettings,
  sidebarOpen,
  onToggleSidebar,
  onOpenSearch,
  updateStatus,
}: TitleBarProps) {
  return (
    <header
      data-slot="titlebar"
      data-tauri-drag-region
      onDoubleClick={() => void tauriApi.toggleMaximize()}
      className="relative z-40 flex h-12 shrink-0 select-none items-center px-3.5"
    >
      {isModern && (
        <>
          <button
            type="button"
            onClick={onToggleSidebar}
            className="ui-icon-button"
            aria-label={
              sidebarOpen
                ? "Collapse sidebar"
                : updateStatus && updateStatus !== "none"
                  ? `Expand sidebar, ${updateStatus === "error" ? "update failed" : updateStatus === "ready" ? "update ready" : "update available"}`
                  : "Expand sidebar"
            }
            title={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
          >
            <PanelLeft size={16} />
            {!sidebarOpen && updateStatus && updateStatus !== "none" && (
              <span className="ui-update-dot" data-status={updateStatus} aria-hidden="true" />
            )}
          </button>
          <button type="button" onClick={onOpenSearch} className="ui-search-trigger" aria-label="Search notes (Ctrl K)">
            <Search size={15} />
            <span>Search notes</span>
            <kbd>Ctrl K</kbd>
          </button>
        </>
      )}
      <div className="flex-1" data-tauri-drag-region />

      <div className="flex shrink-0 items-center gap-2">
        {/* The modern design searches from Spotlight. */}
        {!isModern && (
          <div className="hidden sm:block">
            <Seek value={query} onChange={onQuery} />
          </div>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          data-slot="titlebar-settings"
          className="ghost !h-7 !px-2"
          title="Settings (Ctrl+,)"
          aria-pressed={isSettings}
        >
          <Settings size={13} className={isSettings ? "text-white" : "text-ink-3"} />
        </button>

        <button
          type="button"
          onClick={onToggleMini}
          data-slot="titlebar-dock"
          className="ghost !h-7 !px-2.5"
          title={mini ? "Return to the canvas (Ctrl+J)" : "Shrink to Docking Mode (Ctrl+J)"}
          aria-pressed={mini}
        >
          <span className="text-[11px] font-medium tracking-[0.01em]">
            {mini ? "Canvas" : "Dock"}
          </span>
        </button>

        <span data-slot="titlebar-divider" className="mx-1.5 h-4 w-px bg-white/[0.08]" />

        <button
          type="button"
          onClick={() => void tauriApi.minimize()}
          aria-label="Minimise window"
          data-slot="window-control"
          className="grid h-7 w-9 place-items-center rounded-[6px] text-ink-4 transition-colors duration-150 hover:bg-white/[0.07] hover:text-ink-1"
        >
          <Minus size={12} />
        </button>
        <button
          type="button"
          onClick={() => void tauriApi.toggleMaximize()}
          aria-label="Maximise window"
          data-slot="window-control"
          className="grid h-7 w-9 place-items-center rounded-[6px] text-ink-4 transition-colors duration-150 hover:bg-white/[0.07] hover:text-ink-1"
        >
          <Square size={10.5} />
        </button>
        <button
          type="button"
          onClick={() => void tauriApi.close()}
          aria-label="Close window"
          data-slot="window-control"
          data-window-action="close"
          className="grid h-7 w-9 place-items-center rounded-[6px] bg-red-500/15 text-red-400 transition-colors duration-150 hover:bg-red-500 hover:text-white"
        >
          <X size={12.5} />
        </button>
      </div>
    </header>
  );
}
