//! Everything that differs between operating systems lives behind this module.
//!
//! Callers use only what is re-exported here. Each OS supplies one adapter with the same
//! functions; add a new platform by adding an adapter, never by sprinkling `#[cfg]` elsewhere.
//!
//! - `init()`: runs first thing in `run()`, before Tauri or GTK start.
//! - `TRAY_SKIPS_TASKBAR`: hide the dock-mode window from the taskbar/dock. Off where there may be
//!   no tray icon, so the dock stays a way back to the app (GNOME leaves the dock windows out all
//!   the same, see `skip_window_effects`).
//! - `has_tray()`: whether a tray icon is visible right now, i.e. whether a hidden window can be
//!   brought back from it.
//! - `DOCK_WINDOW_RESIZABLE`: build the dock window resizable (needed where only resizable windows
//!   accept programmatic resizes; `set_window_bounds` then keeps the size fixed).
//! - `config_dir()`: folder for DoIT's own settings.json (`None` = fall back to the cwd).
//! - `monitor_of_window(window)`: the OS's own answer to "which monitor is this window on?"
//!   (`None` = let the caller fall back to Tauri's geometry-based guess).
//! - `work_area(monitor)`: usable screen rect `(left, top, right, bottom)` in physical px,
//!   i.e. the monitor minus taskbars/panels.
//! - `focus_window(window)`: raise and focus a window the user asked for (shortcut, dock, relaunch).
//! - `ensure_always_on_top(window)`: put the dock back above other apps; call after moves and focus
//!   changes, which can push it behind.
//! - `set_window_bounds(window, x, y, w, h)`: move + resize the dock window in one step, without
//!   flicker. The user cannot resize it afterwards.
//! - `dock_drag_by_app(window)`: whether the app moves the dock window itself during a drag
//!   (clamped to the screens every step, see `window::drag`) instead of the OS move loop.
//! - `hide_quietly(window)`: hide a dock window without the desktop's hide effect (GNOME fades and
//!   shrinks it, which left a ghost of the panel's last frame above the pill).
//! - `skip_window_effects(window)`: let a dock window come and go without the desktop's own open
//!   and close effects (GNOME zooms a window in from a sliver at its bottom edge, on top of the
//!   panel's own growth out of the pill). Call right after building the window, before it shows.
//!   The price under GNOME: docked, DoIT drops out of the dash and Alt+Tab; the pill on screen and
//!   the app launcher stay the way back.
//! - `keep_wm_from_moving(window)`: stop the window manager's own move gestures on the dock
//!   window, which could carry it off-screen. Call once it is shown.
//! - `map_invisibly(window)`: map a window that must not be seen yet, so its page can paint (a
//!   window mapped visibly before its first paint shows black). `make_visible(window)` ends that.
//! - `BROWSER_ARGS`: engine arguments every webview is built with (only WebView2 takes any).
//! - `set_webview_memory_level(window, low)`: hint the webview to trim memory while idle.
//! - `prepare_webview(window)`: one-off engine tuning for each newly built webview window.
//! - `release_webview(window)`: free the page's engine resources; call right before `destroy()`.
//! - `trim_memory()`: hand freed heap pages back to the system (after a webview closed).
//!
//! The webview items are used only by `window::webview`, which calls them in the right order.
//! - `attach_pill(window, on_input)`: turn a plain window into the native dock pill's surface and
//!   report pointer input on it. `present_pill(window, frame)`: show a rendered frame on it.
//! - `is_store_package()`: whether this install came from the Microsoft Store, which updates it
//!   itself (so the built-in updater stays out of the way).
//! - `global_shortcuts_work()`: whether a shortcut DoIT registers reaches it while another app has
//!   focus (not under Wayland, where the desktop's own shortcut settings run `--quick-note`).
//! - `desktop_shortcuts_work()`: whether the desktop can run DoIT on keys DoIT asks it to bind, where
//!   `global_shortcuts_work` is false (GNOME under Wayland). `set_desktop_shortcut(id, label, keys,
//!   flag)` binds `keys` (None removes it) to run `doit <flag>`.
//! - `install_rpm(bytes)`: install a verified rpm update (Linux; one password prompt).
//! - `documents_dir()`: the user's Documents folder (default parent of the notes folder).
//! - `system_fonts()`: installed font family names, sorted and deduplicated.
//! - `print_html_to_pdf(app, html, output_path)`: renders a standalone HTML document to an A4 PDF file.
//! - `device_profile()`: probed hardware profile and low-end optimization state.
//! - `canvas_should_be_opaque()`: whether the main canvas window disables alpha transparency to save VRAM.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DeviceProfile {
    pub total_ram_mb: u64,
    pub vram_mb: Option<u64>,
    pub cpu_threads: usize,
    pub low_end_detected: bool,
    pub low_end_active: bool,
    pub window_opaque: bool,
    pub mode: String,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct McpSetupInfo {
    pub server_name: String,
    pub executable_path: String,
    pub install_kind: String,
    pub xdg_config_home: Option<String>,
    pub available: bool,
    pub unavailable_reason: Option<String>,
}

pub fn normalize_performance_mode(mode: Option<&str>) -> &'static str {
    let Some(raw) = mode else {
        return "auto";
    };
    match raw.trim().to_ascii_lowercase().as_str() {
        "low" | "on" | "true" => "low",
        "high" | "off" | "false" => "high",
        _ => "auto",
    }
}

pub fn classify_device(total_ram_mb: u64, vram_mb: Option<u64>, cpu_threads: usize) -> (bool, Option<&'static str>) {
    if vram_mb.is_some_and(|v| v > 0 && v <= 1024) {
        return (true, Some("vram"));
    }
    if total_ram_mb > 0 && total_ram_mb <= 4096 {
        return (true, Some("ram"));
    }
    if cpu_threads > 0 && cpu_threads <= 2 {
        return (true, Some("cpu"));
    }
    (false, None)
}

pub fn resolve_low_end(mode: Option<&str>, detected: bool) -> bool {
    match normalize_performance_mode(mode) {
        "low" => true,
        "high" => false,
        _ => detected,
    }
}

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as os;

#[cfg(not(windows))]
mod unix;
#[cfg(not(windows))]
use unix as os;

/// The folder that holds DoIT's settings and default notes. Preview builds (`DOIT_PREVIEW`, set
/// only by CI) get their own, so unmerged code never touches a real install's data.
pub const DATA_FOLDER: &str = match option_env!("DOIT_PREVIEW") {
    Some(_) => "DoIT Preview",
    None => "DoIT",
};

/// Pointer input on the native pill, in logical px from the window's top-left.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PillInput {
    Enter,
    Leave,
    Press(f64, f64),
    Move(f64, f64),
    Release(f64, f64),
    /// The secondary button: open the pill's context menu.
    Menu,
}

/// One rendered pill frame: premultiplied RGBA rows, `width` x `height` physical px, for a window
/// at `scale` (physical px per logical px).
pub struct PillFrame {
    pub width: u32,
    pub height: u32,
    pub scale: f64,
    pub rgba: Vec<u8>,
}

pub type PillInputHandler = Box<dyn Fn(PillInput) + Send + Sync>;

pub use os::{
    attach_pill, present_pill, ensure_always_on_top,
    canvas_should_be_opaque, config_dir, desktop_shortcuts_work, device_profile, dock_drag_by_app, documents_dir, focus_window,
    global_shortcuts_work, has_tray, init, install_rpm, is_store_package, hide_quietly, keep_wm_from_moving, mcp_setup_info,
    monitor_of_window, prepare_webview, release_webview, make_visible, map_invisibly, print_html_to_pdf, set_desktop_shortcut,
    set_webview_memory_level, set_window_bounds, skip_window_effects, system_fonts, trim_memory, work_area,
    BROWSER_ARGS, DOCK_WINDOW_RESIZABLE, TRAY_SKIPS_TASKBAR,
};

#[cfg(test)]
mod tests {
    use super::{classify_device, normalize_performance_mode, resolve_low_end};

    #[test]
    fn classifies_low_vram_low_ram_and_dual_core_devices() {
        assert_eq!(classify_device(16384, Some(512), 12), (true, Some("vram")));
        assert_eq!(classify_device(16384, Some(1024), 8), (true, Some("vram")));
        assert_eq!(classify_device(4096, Some(4096), 8), (true, Some("ram")));
        assert_eq!(classify_device(8192, None, 2), (true, Some("cpu")));
        assert_eq!(classify_device(16384, Some(4096), 12), (false, None));
        assert_eq!(classify_device(16384, None, 8), (false, None));
        assert_eq!(classify_device(16384, Some(0), 8), (false, None));
    }

    #[test]
    fn resolves_user_override_over_detection() {
        assert_eq!(normalize_performance_mode(None), "auto");
        assert_eq!(normalize_performance_mode(Some("LOW")), "low");
        assert_eq!(normalize_performance_mode(Some("high")), "high");
        assert!(resolve_low_end(None, true));
        assert!(!resolve_low_end(None, false));
        assert!(resolve_low_end(Some("low"), false));
        assert!(!resolve_low_end(Some("high"), true));
    }
}
