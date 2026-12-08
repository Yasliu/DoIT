//! Linux/macOS adapter. Tuned for Linux desktops (GTK, WebKitGTK, XDG); macOS gets generic fallbacks.

use std::path::PathBuf;

/// GNOME's Wayland compositor ignores client-requested window positions and always-on-top, and
/// the dock-mode pill needs both, so run through XWayland when it is available. An explicit
/// `GDK_BACKEND`, or `DOIT_NATIVE_WAYLAND=1`, keeps the user's choice.
///
/// Leave WebKitGTK's DMA-BUF renderer on, even on NVIDIA where turning it off measured faster: the
/// fallback path then repaints only the damaged region of our transparent window, so everything
/// but the area under the pointer vanished.
static DEVICE_PROFILE: std::sync::OnceLock<super::DeviceProfile> = std::sync::OnceLock::new();
static SYSTEM_FONTS: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();

#[cfg(any(target_os = "linux", test))]
fn parse_memtotal_mb(meminfo: &str) -> u64 {
    for line in meminfo.lines() {
        let Some(rest) = line.strip_prefix("MemTotal:") else { continue };
        let Some(kb_str) = rest.split_whitespace().next() else { continue };
        if let Ok(kb) = kb_str.parse::<u64>() {
            return kb / 1024;
        }
    }
    0
}

#[cfg(any(target_os = "linux", test))]
fn parse_vram_mb(raw: &str) -> Option<u64> {
    let bytes: u64 = raw.trim().parse().ok()?;
    Some(bytes / (1024 * 1024))
}

fn total_ram_mb() -> u64 {
    #[cfg(target_os = "linux")]
    {
        let Ok(meminfo) = std::fs::read_to_string("/proc/meminfo") else { return 0 };
        parse_memtotal_mb(&meminfo)
    }
    #[cfg(not(target_os = "linux"))]
    {
        0
    }
}

fn detect_vram_mb() -> Option<u64> {
    #[cfg(target_os = "linux")]
    {
        let Ok(entries) = std::fs::read_dir("/sys/class/drm") else { return None };
        let mut best: Option<u64> = None;
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name_str) = name.to_str() else { continue };
            // Only top-level cardN adapters have device/mem_info_vram_total (skip cardN-DP-1 connectors).
            if !name_str.starts_with("card") || name_str.contains('-') {
                continue;
            }
            let path = entry.path().join("device/mem_info_vram_total");
            let Ok(raw) = std::fs::read_to_string(path) else { continue };
            if let Some(mb) = parse_vram_mb(&raw).filter(|&v| v > 0) {
                best = Some(best.map_or(mb, |cur| cur.max(mb)));
            }
        }
        best
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

fn read_boot_settings() -> crate::models::AppSettings {
    let Some(path) = config_dir().map(|d| d.join("settings.json")) else {
        return crate::models::AppSettings::default();
    };
    let Ok(raw) = std::fs::read_to_string(path) else {
        return crate::models::AppSettings::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn probe_device_profile() -> super::DeviceProfile {
    let total_ram_mb = total_ram_mb();
    let vram_mb = detect_vram_mb();
    let cpu_threads = std::thread::available_parallelism().map(usize::from).unwrap_or(1);
    let (low_end_detected, reason) = super::classify_device(total_ram_mb, vram_mb, cpu_threads);
    let boot = read_boot_settings();
    let mode = super::normalize_performance_mode(boot.performance_mode.as_deref()).to_string();
    let low_end_active = super::resolve_low_end(Some(&mode), low_end_detected);
    let is_markdown = boot.design.as_deref() == Some("markdown");
    let glass_enabled = !is_markdown && boot.glass.unwrap_or_else(|| boot.palette.as_deref() == Some("glass"));
    #[cfg(target_os = "linux")]
    let window_opaque = low_end_active && !glass_enabled;
    #[cfg(not(target_os = "linux"))]
    let window_opaque = {
        let _ = glass_enabled;
        false
    };

    super::DeviceProfile {
        total_ram_mb,
        vram_mb,
        cpu_threads,
        low_end_detected,
        low_end_active,
        window_opaque,
        mode,
        reason: reason.map(str::to_string),
    }
}

/// Hardware capabilities and resolved low-end optimization policy, captured once at startup.
pub fn device_profile() -> super::DeviceProfile {
    DEVICE_PROFILE.get_or_init(probe_device_profile).clone()
}

/// Whether the Linux canvas window should be created without an RGBA alpha visual to avoid
/// GPU/GTT thrashing on low-VRAM drivers.
pub fn canvas_should_be_opaque() -> bool {
    device_profile().window_opaque
}

pub fn init() {
    #[cfg(target_os = "linux")]
    {
        let var = |name| std::env::var_os(name).is_some();
        if var("WAYLAND_DISPLAY") && var("DISPLAY") && !var("GDK_BACKEND") && !var("DOIT_NATIVE_WAYLAND") {
            // SAFETY: called first in `run()`, before Tauri, GTK or any other thread exists.
            unsafe {
                std::env::set_var("GDK_BACKEND", "x11");
                if std::env::var("EGL_PLATFORM").as_deref() == Ok("wayland") {
                    std::env::remove_var("EGL_PLATFORM");
                }
            }
        }
        let profile = device_profile();
        // Only disable JSC DFG JIT on genuinely RAM-constrained devices (< 4 GB); on 8-16 GB
        // laptops the CPU has plenty of headroom and keeping DFG JIT avoids JS frame stalls.
        if profile.total_ram_mb > 0 && profile.total_ram_mb < 4096 && !var("JSC_useDFGJIT") {
            // SAFETY: as above, no other thread exists yet.
            unsafe { std::env::set_var("JSC_useDFGJIT", "0") };
        }
        if !var("JSC_numberOfGCMarkers") {
            // SAFETY: as above, no other thread exists yet.
            unsafe { std::env::set_var("JSC_numberOfGCMarkers", "1") };
        }
        // Avoid WEBKIT_FORCE_COMPOSITING_MODE=1: forcing compositing allocates large 8x MSAA
        // textures and hundreds of MB in GTT even for static content. On low-end devices, disable
        // compositing upfront before webview creation; flipping HardwareAccelerationPolicy::Never
        // after Tauri starts `load_uri()` drops wheel/touchpad scroll events in WebKitGTK 2.52.
        if profile.low_end_active {
            if !var("WEBKIT_DISABLE_COMPOSITING_MODE") && !var("WEBKIT_FORCE_COMPOSITING_MODE") {
                // SAFETY: as above, no other thread exists yet.
                unsafe { std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1") };
            }
            if !var("WEBKIT_SKIA_MSAA_SAMPLE_COUNT") {
                // SAFETY: as above, no other thread exists yet.
                unsafe { std::env::set_var("WEBKIT_SKIA_MSAA_SAMPLE_COUNT", "0") };
            }
        }
    }
}

/// Many Linux desktops (stock GNOME) show no tray icons, so keep dock mode visible in the dock.
pub const TRAY_SKIPS_TASKBAR: bool = false;

/// Whether a StatusNotifier host (KDE, GNOME's AppIndicator extension, most other panels) is
/// showing tray icons right now; Tauri's Linux tray icon is invisible without one.
pub fn has_tray() -> bool {
    #[cfg(target_os = "linux")]
    {
        use gio::glib::{ToVariant, VariantTy};
        let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, None::<&gio::Cancellable>) else {
            return false;
        };
        bus.call_sync(
            Some("org.kde.StatusNotifierWatcher"),
            "/StatusNotifierWatcher",
            "org.freedesktop.DBus.Properties",
            "Get",
            Some(&("org.kde.StatusNotifierWatcher", "IsStatusNotifierHostRegistered").to_variant()),
            Some(VariantTy::new("(v)").expect("valid type")),
            gio::DBusCallFlags::NONE,
            500,
            None::<&gio::Cancellable>,
        )
        .ok()
        .and_then(|reply| reply.child_value(0).as_variant())
        .and_then(|value| value.get::<bool>())
        .unwrap_or(false)
    }
    #[cfg(not(target_os = "linux"))]
    false
}

/// `$XDG_CONFIG_HOME/DoIT`, else `~/.config/DoIT`.
pub fn config_dir() -> Option<PathBuf> {
    if cfg!(not(target_os = "linux")) {
        return None;
    }
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))?;
    Some(base.join(super::DATA_FOLDER))
}

pub fn monitor_of_window(_window: &tauri::Window) -> Option<tauri::Monitor> {
    None
}

/// GDK's per-monitor workarea (mutter publishes it as `_GTK_WORKAREAS`): the monitor minus the
/// top bar and any dock that reserves space. Under native Wayland it is the whole monitor.
pub fn work_area(monitor: &tauri::Monitor) -> (i32, i32, i32, i32) {
    let area = monitor.work_area();
    let (x, y) = (area.position.x, area.position.y);
    (x, y, x + area.size.width as i32, y + area.size.height as i32)
}

/// Mutter's focus-stealing prevention ignores a focus request without a fresh X user timestamp: the
/// window stayed behind with a "DoIT is ready" notification whenever a shortcut, the dock or a second
/// launch raised it. Stamp the window with the current server time so it counts as user-initiated.
pub fn focus_window(window: &tauri::Window) {
    #[cfg(target_os = "linux")]
    {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || {
            use gtk::glib::Cast;
            use gtk::prelude::{GtkWindowExt, WidgetExt};
            let Ok(gtk_window) = target.gtk_window() else { return };
            let x11 = gtk_window.window().and_then(|w| w.downcast::<gdkx11::X11Window>().ok());
            match x11 {
                Some(x11) => {
                    let now = gdkx11::functions::x11_get_server_time(&x11);
                    x11.set_user_time(now);
                    gtk_window.present_with_time(now);
                }
                None => gtk_window.present(),
            }
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = window.set_focus();
}

/// Maps the window fully transparent, so its page can paint without the window being seen: a
/// window shown before WebKit's first frame is black.
pub fn map_invisibly(window: &tauri::Window) {
    #[cfg(target_os = "linux")]
    {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || {
            use gtk::prelude::WidgetExt;
            let Ok(gtk_window) = target.gtk_window() else { return };
            gtk_window.set_opacity(0.0);
            // `show` alone would leave the webview inside unmapped, and it would never paint.
            gtk_window.show_all();
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = window;
}

pub fn make_visible(window: &tauri::Window) {
    #[cfg(target_os = "linux")]
    {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || {
            use gtk::prelude::WidgetExt;
            if let Ok(gtk_window) = target.gtk_window() {
                gtk_window.set_opacity(1.0);
            }
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = window;
}

/// Re-asserts keep_above / always_on_top on Linux (Mutter/X11/Wayland).
pub fn ensure_always_on_top(window: &tauri::Window) {
    let _ = window.set_always_on_top(true);
    #[cfg(target_os = "linux")]
    {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || {
            use gtk::prelude::GtkWindowExt;
            if let Ok(gtk_window) = target.gtk_window() {
                gtk_window.set_keep_above(true);
                // Undoes `hide_quietly`, whichever way the window came back.
                set_opacity(&gtk_window, 1.0);
            }
        });
    }
}

/// The window's opacity as the desktop composites it (`_NET_WM_WINDOW_OPACITY`), set on the
/// window itself: a toplevel widget's own opacity is painted by GTK and never reaches the desktop.
#[cfg(target_os = "linux")]
#[allow(deprecated)]
fn set_opacity(window: &gtk::ApplicationWindow, opacity: f64) {
    use gtk::prelude::WidgetExt;
    if let Some(gdk_window) = window.window() {
        gdk_window.set_opacity(opacity);
    }
}

/// Hides a dock window without the desktop's own hide effect. GNOME shrinks and fades a window as it
/// goes, which left the panel's last frame (the pill-sized bar it had closed down to) drifting up
/// above the pill. The window is made fully transparent first, so the effect has nothing to draw;
/// its opacity comes back once the effect is over, and whenever it is shown again
/// (`ensure_always_on_top`).
pub fn hide_quietly(window: &tauri::Window) {
    #[cfg(target_os = "linux")]
    {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || {
            let Ok(gtk_window) = target.gtk_window() else { return };
            set_opacity(&gtk_window, 0.0);
            let _ = target.hide();
            gtk::glib::timeout_add_local_once(std::time::Duration::from_millis(600), move || set_opacity(&gtk_window, 1.0));
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = window.hide();
}

/// Marks a dock window as a utility window. GNOME Shell plays its open effect (a zoom from a sliver
/// at the window's bottom edge) and close effect only for normal windows and dialogs, and the dock
/// is re-shown on every open, so the zoom ran over the panel's own growth out of the pill. The hint
/// has to reach the window before it is mapped. Mutter also keeps utility windows out of the dash,
/// Alt+Tab and the overview, whatever `TRAY_SKIPS_TASKBAR` asks.
pub fn skip_window_effects(window: &tauri::Window) {
    #[cfg(target_os = "linux")]
    {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || {
            use gtk::gdk::WindowTypeHint;
            use gtk::prelude::GtkWindowExt;
            if let Ok(gtk_window) = target.gtk_window() {
                gtk_window.set_type_hint(WindowTypeHint::Utility);
            }
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = window;
}

/// Mutter lets a window being moved slide off the screen, so under X11 the app moves the dock
/// window itself during a drag (see `window::drag`). A native Wayland compositor ignores client
/// positions (and GDK cannot report the cursor there), so it keeps running the drag.
pub fn dock_drag_by_app(_window: &tauri::Window) -> bool {
    cfg!(target_os = "linux")
        && (std::env::var("GDK_BACKEND").is_ok_and(|b| b == "x11") || std::env::var_os("WAYLAND_DISPLAY").is_none())
}

/// Takes "move" out of the window's Motif functions, so mutter refuses its own move gestures
/// (Super+drag, Alt+F7, the window menu) that could carry the dock window off the screen.
/// Moves the app requests itself still go through.
pub fn keep_wm_from_moving(window: &tauri::Window) {
    #[cfg(target_os = "linux")]
    {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || {
            use gtk::gdk::WMFunction;
            use gtk::prelude::WidgetExt;
            let Ok(gtk_window) = target.gtk_window() else { return };
            if let Some(gdk_window) = gtk_window.window() {
                // With ALL set, the other bits list the functions to take away.
                gdk_window.set_functions(WMFunction::ALL | WMFunction::MOVE);
            }
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = window;
}

/// GTK only honours programmatic resizes of resizable windows, so the dock frame is built resizable
/// here and `set_window_bounds` pins its size through geometry hints instead.
pub const DOCK_WINDOW_RESIZABLE: bool = cfg!(target_os = "linux");

/// Pins min = max size hints to the target, so the window manager keeps the frame at exactly this
/// size and the edges cannot be dragged. Tao would queue the move and the resize separately (the
/// window manager could then see the move at the old size and push the window back on screen), so
/// both happen in one main-thread pass. A realized window also gets them through GDK directly, because
/// GTK sends hints only in a later idle pass and skips a move to the position it last requested.
pub fn set_window_bounds(window: &tauri::Window, x: i32, y: i32, w: u32, h: u32) {
    #[cfg(target_os = "linux")]
    {
        let target = window.clone();
        let scale = window.scale_factor().unwrap_or(1.0);
        let logical = move |v: i32| (v as f64 / scale).round() as i32;
        let (x, y, w, h) = (logical(x), logical(y), logical(w as i32), logical(h as i32));
        let _ = window.run_on_main_thread(move || {
            use gtk::gdk::{Geometry, Gravity, WindowHints};
            use gtk::prelude::{GtkWindowExt, WidgetExt};
            let Ok(gtk_window) = target.gtk_window() else { return };
            let fixed = Geometry::new(w, h, w, h, 0, 0, 0, 0, 0.0, 0.0, Gravity::NorthWest);
            gtk_window.set_geometry_hints(None::<&gtk::Widget>, Some(&fixed), WindowHints::MIN_SIZE | WindowHints::MAX_SIZE);
            gtk_window.resize(w, h);
            gtk_window.move_(x, y);
            // GTK flushes its hints in a later idle pass, so send them first, then the move and size
            // as one request. This also covers a hidden window that was shown before: GTK keeps its
            // old position for the next show and drops the move above.
            if let Some(gdk_window) = gtk_window.window() {
                gdk_window.set_geometry_hints(&fixed, WindowHints::MIN_SIZE | WindowHints::MAX_SIZE);
                gdk_window.move_resize(x, y, w, h);
            }
        });
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(w, h)));
        let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(x, y)));
    }
}

/// WebKitGTK has no runtime working-set hint like WebView2's. Dock mode frees the canvas by
/// destroying its webview instead (see `release_webview`).
pub fn set_webview_memory_level(_window: &tauri::WebviewWindow, _low: bool) {}

/// The WebKitGTK counterpart of the WebView2 cache flags: the default web-browser cache model keeps
/// large memory caches, a back/forward cache and spare web processes for fast navigation, none of
/// which a local one-page-per-window app uses. The context is shared, so repeating this is harmless.
///
/// Also disables WebKitGTK's built-in pinch-to-zoom gesture (which zooms the whole app chrome on
/// two-finger touchpad pinch) and forwards pinch scale steps into the page as `doit:pinch-zoom`.
pub fn prepare_webview(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "linux")]
    {
        let target = window.clone();
        let is_canvas = window.label() == "main";
        let _ = window.with_webview(move |webview| {
            use std::cell::Cell;
            use std::rc::Rc;
            use gtk::glib::Propagation;
            use gtk::prelude::*;
            use webkit2gtk::{CacheModel, SettingsExt, WebContextExt, WebViewExt};

            let profile = device_profile();
            let view = webview.inner();
            if let Some(context) = view.context() {
                context.set_cache_model(CacheModel::DocumentViewer);
            }
            if is_canvas && profile.window_opaque {
                let boot = read_boot_settings();
                let is_light = match boot.appearance.as_deref() {
                    Some("light") => true,
                    Some("dark") => false,
                    _ => gtk::Settings::default()
                        .is_some_and(|s| !s.is_gtk_application_prefer_dark_theme() && !s.gtk_theme_name().is_some_and(|n| n.as_str().to_ascii_lowercase().contains("dark"))),
                };
                let rgba = if is_light {
                    gtk::gdk::RGBA::new(0.98, 0.98, 0.98, 1.0)
                } else {
                    gtk::gdk::RGBA::new(0.086, 0.086, 0.102, 1.0)
                };
                view.set_background_color(&rgba);
            }
            if let Some(settings) = WebViewExt::settings(&view) {
                settings.set_enable_smooth_scrolling(true);
            }
            if unsafe { view.data::<std::ffi::c_void>("doit-zoom-gesture") }.is_some() {
                return;
            }
            if let Some(ctrl) = unsafe { view.data::<std::ffi::c_void>("wk-view-zoom-gesture") } {
                unsafe extern "C" {
                    fn gtk_event_controller_set_propagation_phase(
                        controller: *mut std::ffi::c_void,
                        phase: std::ffi::c_int,
                    );
                }
                // 0 = GTK_PHASE_NONE: prevent WebKitGTK's native zoom gesture from scaling the app UI.
                unsafe { gtk_event_controller_set_propagation_phase(ctrl.as_ptr(), 0) };
            }

            view.add_events(gtk::gdk::EventMask::TOUCHPAD_GESTURE_MASK);
            let zoom = gtk::GestureZoom::new(&view);
            zoom.set_propagation_phase(gtk::PropagationPhase::Capture);

            let last_scale = Rc::new(Cell::new(1.0_f64));
            let reset_scale = last_scale.clone();
            zoom.connect_begin(move |gesture, _| {
                reset_scale.set(1.0);
                let _ = gesture.set_state(gtk::EventSequenceState::Claimed);
            });

            let step_scale = last_scale;
            zoom.connect_scale_changed(move |_, scale| {
                if scale <= 0.0 {
                    return;
                }
                let ratio = scale / step_scale.get();
                let delta = if ratio >= 1.08 {
                    10
                } else if ratio <= 1.0 / 1.08 {
                    -10
                } else {
                    return;
                };
                step_scale.set(scale);
                let _ = target.eval(format!(
                    "window.dispatchEvent(new CustomEvent('doit:pinch-zoom',{{detail:{delta}}}))"
                ));
            });

            unsafe { view.set_data("doit-zoom-gesture", zoom) };
            let _ = view.connect_event(|_, event| {
                if event.event_type() == gtk::gdk::EventType::TouchpadPinch {
                    Propagation::Stop
                } else {
                    Propagation::Proceed
                }
            });
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = window;
}

/// Destroying the GTK window does not end the page's WebKitWebProcess (something still holds the
/// WebKitWebView), so every canvas <-> dock switch leaked one ~280 MB process. End it explicitly.
pub fn release_webview(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "linux")]
    let _ = window.with_webview(|webview| {
        use webkit2gtk::WebViewExt;
        webview.inner().terminate_web_process();
    });
    #[cfg(not(target_os = "linux"))]
    let _ = window;
}

/// Only WebView2 takes browser arguments.
pub const BROWSER_ARGS: &str = "";

/// glibc keeps freed heap pages for reuse; after a webview closes (a few MB of UI-side state) hand
/// them back to the system instead.
pub fn trim_memory() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: malloc_trim only releases free pages at the top of glibc's heaps.
    unsafe {
        libc::malloc_trim(0);
    }
}

#[cfg(target_os = "linux")]
thread_local! {
    /// The pill's drawing area and its latest frame, per window label. GTK objects live on the main
    /// thread only, so they are kept here rather than passed around.
    static PILLS: std::cell::RefCell<std::collections::HashMap<String, PillSurface>> = Default::default();
}

#[cfg(target_os = "linux")]
struct PillSurface {
    area: gtk::DrawingArea,
    frame: std::rc::Rc<std::cell::RefCell<Option<gtk::cairo::ImageSurface>>>,
}

/// Fills the plain window with a GTK drawing area that paints the latest frame and reports pointer
/// input on it. GTK keeps the pointer grabbed while a button is held, so moves and the release still
/// arrive when a drag leaves the window.
pub fn attach_pill(window: &tauri::Window, on_input: crate::platform::PillInputHandler) {
    #[cfg(target_os = "linux")]
    {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || {
            use crate::platform::PillInput;
            use gtk::gdk::EventMask;
            use gtk::glib::Propagation;
            use gtk::prelude::{BoxExt, WidgetExt, WidgetExtManual};
            let Ok(vbox) = target.default_vbox() else { return };
            let area = gtk::DrawingArea::new();
            area.add_events(
                EventMask::BUTTON_PRESS_MASK
                    | EventMask::BUTTON_RELEASE_MASK
                    | EventMask::POINTER_MOTION_MASK
                    | EventMask::ENTER_NOTIFY_MASK
                    | EventMask::LEAVE_NOTIFY_MASK,
            );
            let frame: std::rc::Rc<std::cell::RefCell<Option<gtk::cairo::ImageSurface>>> = Default::default();
            let shown = frame.clone();
            area.connect_draw(move |_, cr| {
                cr.set_operator(gtk::cairo::Operator::Source);
                match shown.borrow().as_ref() {
                    Some(surface) => {
                        let _ = cr.set_source_surface(surface, 0.0, 0.0);
                    }
                    None => cr.set_source_rgba(0.0, 0.0, 0.0, 0.0),
                }
                let _ = cr.paint();
                Propagation::Stop
            });
            let on_input = std::rc::Rc::new(on_input);
            let input = on_input.clone();
            area.connect_button_press_event(move |_, e| {
                let (x, y) = e.position();
                match e.button() {
                    1 => input(PillInput::Press(x, y)),
                    3 => input(PillInput::Menu),
                    _ => {}
                }
                Propagation::Stop
            });
            let input = on_input.clone();
            area.connect_button_release_event(move |_, e| {
                if e.button() == 1 {
                    let (x, y) = e.position();
                    input(PillInput::Release(x, y));
                }
                Propagation::Stop
            });
            let input = on_input.clone();
            area.connect_motion_notify_event(move |_, e| {
                let (x, y) = e.position();
                input(PillInput::Move(x, y));
                Propagation::Stop
            });
            let input = on_input.clone();
            area.connect_enter_notify_event(move |_, _| {
                input(PillInput::Enter);
                Propagation::Proceed
            });
            let input = on_input;
            area.connect_leave_notify_event(move |_, _| {
                input(PillInput::Leave);
                Propagation::Proceed
            });
            vbox.pack_start(&area, true, true, 0);
            area.show();
            let label = target.label().to_string();
            let gone = label.clone();
            area.connect_destroy(move |_| {
                let _ = PILLS.try_with(|pills| pills.borrow_mut().remove(&gone));
            });
            PILLS.with(|pills| pills.borrow_mut().insert(label, PillSurface { area, frame }));
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (window, on_input);
}

pub fn present_pill(window: &tauri::Window, frame: crate::platform::PillFrame) {
    #[cfg(target_os = "linux")]
    {
        let label = window.label().to_string();
        let _ = window.run_on_main_thread(move || {
            use gtk::prelude::WidgetExt;
            // cairo's ARGB32 is premultiplied BGRA in memory on little-endian machines.
            let mut bgra = frame.rgba;
            for px in bgra.chunks_exact_mut(4) {
                px.swap(0, 2);
            }
            let stride = frame.width as i32 * 4;
            let Ok(surface) =
                gtk::cairo::ImageSurface::create_for_data(bgra, gtk::cairo::Format::ARgb32, frame.width as i32, frame.height as i32, stride)
            else {
                return;
            };
            surface.set_device_scale(frame.scale, frame.scale);
            PILLS.with(|pills| {
                if let Some(pill) = pills.borrow().get(&label) {
                    *pill.frame.borrow_mut() = Some(surface);
                    pill.area.queue_draw();
                }
            });
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (window, frame);
}

/// Microsoft Store packages exist only on Windows.
pub fn is_store_package() -> bool {
    false
}

pub fn mcp_setup_info() -> super::McpSetupInfo {
    let preview = option_env!("DOIT_PREVIEW").is_some();
    let server_name = if preview { "doit-preview" } else { "doit" }.to_string();
    let (executable_path, install_kind) = match std::env::var_os("APPIMAGE").filter(|v| !v.is_empty()) {
        Some(appimage) => (
            PathBuf::from(appimage).to_string_lossy().into_owned(),
            "appimage".to_string(),
        ),
        None => (
            std::env::current_exe()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|_| "/usr/bin/doit".to_string()),
            "linux".to_string(),
        ),
    };
    let default_xdg = std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config"));
    let xdg_config_home = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && default_xdg.as_ref().is_none_or(|d| d != p))
        .map(|p| p.to_string_lossy().into_owned());
    super::McpSetupInfo {
        server_name,
        executable_path,
        install_kind,
        xdg_config_home,
        available: true,
        unavailable_reason: None,
    }
}

/// A Wayland session hands keys only to the focused window, XWayland's included, so a shortcut
/// pressed in another app never reaches DoIT. There the desktop's own shortcut settings run
/// `doit --quick-note` instead.
pub fn global_shortcuts_work() -> bool {
    std::env::var_os("WAYLAND_DISPLAY").is_none()
}

/// GNOME keeps user-made shortcuts in this setting: a list of paths, each holding a name, a command
/// and keys. That works on Wayland and X11 alike, and under Wayland it is the only way a key
/// pressed in another app can reach DoIT.
const GNOME_KEYS_SCHEMA: &str = "org.gnome.settings-daemon.plugins.media-keys";
const GNOME_KEYS_LIST: &str = "custom-keybindings";
const GNOME_KEYS_FOLDER: &str = "/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings";

fn gsettings(args: &[&str]) -> Result<String, String> {
    let output = std::process::Command::new("gsettings").args(args).output().map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
    }
}

/// Whether the desktop can run DoIT on a key of the user's choosing (GNOME), for the sessions where
/// `global_shortcuts_work` is false.
pub fn desktop_shortcuts_work() -> bool {
    cfg!(target_os = "linux")
        && std::env::var("XDG_CURRENT_DESKTOP").is_ok_and(|desktop| desktop.to_ascii_uppercase().contains("GNOME"))
        && gsettings(&["get", GNOME_KEYS_SCHEMA, GNOME_KEYS_LIST]).is_ok()
}

/// GNOME's spelling of `keys` as Settings records them ("Ctrl+Alt+D" is "<Control><Alt>d").
fn gnome_binding(keys: &str) -> Result<String, String> {
    let parts: Vec<&str> = keys.split('+').collect();
    let (key, modifiers) = parts.split_last().ok_or_else(|| format!("{keys} is not a shortcut"))?;
    let mut binding = String::new();
    for modifier in modifiers {
        binding.push_str(match modifier.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => "<Control>",
            "alt" => "<Alt>",
            "shift" => "<Shift>",
            "super" | "meta" | "cmd" => "<Super>",
            _ => return Err(format!("{keys} has a key the desktop can't use")),
        });
    }
    let named = match *key {
        " " | "Space" => "space",
        "," => "comma",
        "." => "period",
        "/" => "slash",
        "ArrowUp" => "Up",
        "ArrowDown" => "Down",
        "ArrowLeft" => "Left",
        "ArrowRight" => "Right",
        "Enter" => "Return",
        other if other.chars().count() == 1 && other.chars().all(|c| c.is_ascii_alphanumeric()) => {
            binding.push_str(&other.to_ascii_lowercase());
            return Ok(binding);
        }
        other if other.starts_with('F') && other[1..].parse::<u8>().is_ok_and(|n| (1..=12).contains(&n)) => other,
        _ => return Err(format!("{keys} has a key the desktop can't use")),
    };
    binding.push_str(named);
    Ok(binding)
}

/// The paths in a `gsettings get custom-keybindings` answer (`['/a/', '/b/']` or `@as []`).
fn keybinding_paths(list: &str) -> Vec<String> {
    list.split('\'').skip(1).step_by(2).map(String::from).collect()
}

fn keybinding_list(paths: &[String]) -> String {
    format!("[{}]", paths.iter().map(|path| format!("'{path}'")).collect::<Vec<_>>().join(", "))
}

/// The command a desktop shortcut runs: this program, with `flag`. An AppImage runs from a
/// temporary mount, so its own file is what has to be started.
fn shortcut_command(flag: &str) -> Result<String, String> {
    let program = std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .or_else(|| std::env::current_exe().ok())
        .ok_or_else(|| "DoIT can't find its own program file.".to_string())?;
    let program = program.to_string_lossy();
    Ok(if program.contains(' ') { format!("'{program}' {flag}") } else { format!("{program} {flag}") })
}

/// Makes the desktop run `doit <flag>` when `keys` are pressed, anywhere: `Some` sets or replaces the
/// shortcut `id`, `None` removes it.
pub fn set_desktop_shortcut(id: &str, label: &str, keys: Option<&str>, flag: &str) -> Result<(), String> {
    let path = format!("{GNOME_KEYS_FOLDER}/{id}/");
    let slot = format!("{GNOME_KEYS_SCHEMA}.custom-keybinding:{path}");
    let mut paths = keybinding_paths(&gsettings(&["get", GNOME_KEYS_SCHEMA, GNOME_KEYS_LIST])?);
    let listed = paths.contains(&path);
    match keys {
        Some(keys) => {
            let binding = gnome_binding(keys)?;
            let command = shortcut_command(flag)?;
            gsettings(&["set", &slot, "name", label])?;
            gsettings(&["set", &slot, "command", &command])?;
            gsettings(&["set", &slot, "binding", &binding])?;
            if !listed {
                paths.push(path);
                gsettings(&["set", GNOME_KEYS_SCHEMA, GNOME_KEYS_LIST, &keybinding_list(&paths)])?;
            }
        }
        None if listed => {
            paths.retain(|listed| *listed != path);
            gsettings(&["set", GNOME_KEYS_SCHEMA, GNOME_KEYS_LIST, &keybinding_list(&paths)])?;
            for key in ["name", "command", "binding"] {
                let _ = gsettings(&["reset", &slot, key]);
            }
        }
        None => {}
    }
    Ok(())
}

/// Installs an rpm update the updater has already verified, after one password prompt. RPM 6
/// (Fedora 43 and later) refuses packages without a GPG signature, which ours lack, so that check
/// is skipped: the updater's own signature check is what proves the package genuine. The package
/// sits in a folder only this user can open, so it cannot be swapped between check and install.
pub fn install_rpm(bytes: &[u8]) -> Result<(), String> {
    // The rpm lead's magic number. Anything else (the AppImage, when the release lists no rpm) would
    // only fail after the password prompt.
    if !bytes.starts_with(&[0xED, 0xAB, 0xEE, 0xDB]) {
        return Err("This update has no rpm package for your system yet. Install it from the release page.".to_string());
    }
    let dir = tempfile::Builder::new().prefix("doit-update").tempdir().map_err(|e| format!("Cannot store the update: {e}"))?;
    let package = dir.path().join("update.rpm");
    std::fs::write(&package, bytes).map_err(|e| format!("Cannot store the update: {e}"))?;
    let status = std::process::Command::new("pkexec").args(["rpm", "-U", "--nosignature"]).arg(&package).status();
    match status {
        Ok(status) if status.success() => Ok(()),
        // pkexec: 126 = the password prompt was dismissed; 127 = not authorised, or no prompt could
        // be shown (no polkit agent), where trying again cannot help.
        Ok(status) if status.code() == Some(126) => Err("The update needs your password to install. Try again when you're ready.".to_string()),
        Ok(status) if status.code() == Some(127) => Err(
            "DoIT couldn't ask for permission to install (your account can't install software, or no password prompt is available). Install the rpm from the release page.".to_string(),
        ),
        Ok(_) => Err("The update could not be installed. Try again later, or install the rpm from the release page.".to_string()),
        Err(_) => Err("Installing needs pkexec (polkit), which isn't available here. Install the rpm from the release page.".to_string()),
    }
}

/// Font families from fontconfig, cached after the first scan.
pub fn system_fonts() -> Vec<String> {
    SYSTEM_FONTS
        .get_or_init(|| {
            let Ok(output) = std::process::Command::new("fc-list").args(["--format", "%{family[0]}\\n", ":"]).output() else {
                return Vec::new();
            };
            let families: std::collections::BTreeSet<String> = String::from_utf8_lossy(&output.stdout)
                .lines()
                .map(str::trim)
                .filter(|f| !f.is_empty() && !f.starts_with('.'))
                .map(String::from)
                .collect();
            families.into_iter().collect()
        })
        .clone()
}

/// The XDG Documents folder (localised, e.g. `~/Dokumente`), else `~/Documents`.
pub fn documents_dir() -> Option<PathBuf> {
    let home = PathBuf::from(std::env::var_os("HOME")?);
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home.join(".config"));
    std::fs::read_to_string(config.join("user-dirs.dirs"))
        .ok()
        .and_then(|dirs| xdg_user_dir(&dirs, "XDG_DOCUMENTS_DIR", &home))
        .or_else(|| Some(home.join("Documents")))
}

/// Reads one entry of a `user-dirs.dirs` file. Per the spec a value of plain `$HOME` means the
/// folder is disabled, which we treat as unset.
fn xdg_user_dir(dirs: &str, key: &str, home: &std::path::Path) -> Option<PathBuf> {
    let value = dirs.lines().find_map(|line| line.trim().strip_prefix(key)?.strip_prefix('='))?;
    let value = value.trim().trim_matches('"');
    let path = match value.strip_prefix("$HOME") {
        Some("") | Some("/") => return None,
        Some(rest) => home.join(rest.trim_start_matches('/')),
        None if value.starts_with('/') => PathBuf::from(value),
        None => return None,
    };
    Some(path)
}

/// Renders a self-contained HTML document to an A4 PDF at `output_path` using an off-screen
/// WebKitGTK WebView and `WebKitPrintOperation`. Must be called off the main thread.
pub fn print_html_to_pdf(
    app: &tauri::AppHandle,
    html: String,
    output_path: &std::path::Path,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        use gio::prelude::FileExt;
        use std::cell::RefCell;
        use std::rc::Rc;
        use std::sync::mpsc;

        let (tx, rx) = mpsc::channel::<Result<(), String>>();
        let file_uri = gio::File::for_path(output_path).uri().to_string();

        app.run_on_main_thread(move || {
            use gtk::prelude::*;
            use webkit2gtk::{
                LoadEvent, PrintOperation, PrintOperationExt, SettingsExt, WebView, WebViewExt,
            };

            let tx = Rc::new(RefCell::new(Some(tx)));
            let send_once = {
                let tx = tx.clone();
                move |res: Result<(), String>| {
                    if let Some(sender) = tx.borrow_mut().take() {
                        let _ = sender.send(res);
                    }
                }
            };

            let offscreen = gtk::OffscreenWindow::new();
            offscreen.set_default_size(794, 1123);

            let view = WebView::new();
            view.set_size_request(794, 1123);
            view.set_background_color(&gtk::gdk::RGBA::WHITE);
            if let Some(settings) = WebViewExt::settings(&view) {
                settings.set_enable_javascript(true);
            }
            offscreen.add(&view);
            offscreen.show_all();

            // Hold strong references to the off-screen window and PrintOperation until finished.
            type KeepAlive = Rc<RefCell<Option<(gtk::OffscreenWindow, Option<PrintOperation>)>>>;
            let keep_alive: KeepAlive = Rc::new(RefCell::new(Some((offscreen, None))));

            let keep_for_load = keep_alive.clone();
            let send_for_load = send_once.clone();
            let uri = file_uri;
            let printed = Rc::new(std::cell::Cell::new(false));

            view.connect_load_changed(move |webview, event| {
                if event != LoadEvent::Finished || printed.replace(true) {
                    return;
                }
                // Let WebKitGTK finish decoding inlined base64 images and laying out the
                // off-screen page before triggering PrintOperation::print().
                let webview = webview.clone();
                let keep_for_timer = keep_for_load.clone();
                let send_for_timer = send_for_load.clone();
                let uri = uri.clone();
                gtk::glib::timeout_add_local_once(
                    std::time::Duration::from_millis(120),
                    move || {
                        let op = PrintOperation::new(&webview);
                        let print_settings = gtk::PrintSettings::new();
                        print_settings.set_printer("Print to File");
                        print_settings.set("output-file-format", Some("pdf"));
                        print_settings.set("output-uri", Some(&uri));
                        op.set_print_settings(&print_settings);

                        let page_setup = gtk::PageSetup::new();
                        page_setup.set_paper_size(&gtk::PaperSize::new(Some(gtk::PAPER_NAME_A4)));
                        page_setup.set_orientation(gtk::PageOrientation::Portrait);
                        page_setup.set_top_margin(18.0, gtk::Unit::Mm);
                        page_setup.set_bottom_margin(20.0, gtk::Unit::Mm);
                        page_setup.set_left_margin(18.0, gtk::Unit::Mm);
                        page_setup.set_right_margin(18.0, gtk::Unit::Mm);
                        op.set_page_setup(&page_setup);

                        let keep_done = keep_for_timer.clone();
                        let send_done = send_for_timer.clone();
                        op.connect_finished(move |_| {
                            if let Some((win, _)) = keep_done.borrow_mut().take() {
                                win.close();
                            }
                            send_done(Ok(()));
                        });

                        let keep_err = keep_for_timer.clone();
                        let send_err = send_for_timer.clone();
                        op.connect_failed(move |_, err| {
                            if let Some((win, _)) = keep_err.borrow_mut().take() {
                                win.close();
                            }
                            send_err(Err(format!("PDF print failed: {err}")));
                        });

                        if let Some(slot) = keep_for_timer.borrow_mut().as_mut() {
                            slot.1 = Some(op.clone());
                        }
                        op.print();
                    },
                );
            });

            view.load_html(&html, None);
        })
        .map_err(|e| format!("Failed to schedule PDF export: {e}"))?;

        rx.recv_timeout(std::time::Duration::from_secs(30))
            .map_err(|_| "Timed out while generating PDF.".to_string())?
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, html, output_path);
        Err("PDF export is not supported on this platform yet.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::{gnome_binding, keybinding_list, keybinding_paths, parse_memtotal_mb, parse_vram_mb, xdg_user_dir};
    use std::path::{Path, PathBuf};

    #[test]
    fn parses_proc_meminfo_and_drm_vram_bytes() {
        let meminfo = "MemTotal:       16384000 kB\nMemFree:         2000000 kB\n";
        assert_eq!(parse_memtotal_mb(meminfo), 16000);
        assert_eq!(parse_memtotal_mb("MemFree: 123 kB\n"), 0);
        assert_eq!(parse_vram_mb("536870912\n"), Some(512));
        assert_eq!(parse_vram_mb("not-a-number"), None);
    }

    #[test]
    fn reads_the_localised_documents_folder_and_ignores_a_disabled_one() {
        let home = Path::new("/home/ana");
        let dirs = "# written by xdg-user-dirs-update\nXDG_DESKTOP_DIR=\"$HOME/Schreibtisch\"\nXDG_DOCUMENTS_DIR=\"$HOME/Dokumente\"\n";
        assert_eq!(xdg_user_dir(dirs, "XDG_DOCUMENTS_DIR", home), Some(PathBuf::from("/home/ana/Dokumente")));
        assert_eq!(xdg_user_dir("XDG_DOCUMENTS_DIR=\"$HOME/\"", "XDG_DOCUMENTS_DIR", home), None);
        assert_eq!(xdg_user_dir("XDG_DOCUMENTS_DIR=\"/data/docs\"", "XDG_DOCUMENTS_DIR", home), Some(PathBuf::from("/data/docs")));
    }

    #[test]
    fn writes_keys_the_way_gnome_spells_them() {
        assert_eq!(gnome_binding("Ctrl+Alt+D").as_deref(), Ok("<Control><Alt>d"));
        assert_eq!(gnome_binding("Ctrl+Shift+ ").as_deref(), Ok("<Control><Shift>space"));
        assert_eq!(gnome_binding("Ctrl+Alt+ArrowUp").as_deref(), Ok("<Control><Alt>Up"));
        assert_eq!(gnome_binding("Ctrl+Alt+F5").as_deref(), Ok("<Control><Alt>F5"));
        assert!(gnome_binding("Ctrl+Alt+Home").is_err());
        assert!(gnome_binding("Hyper+D").is_err());
    }

    #[test]
    fn reads_and_writes_the_list_of_custom_shortcuts() {
        assert!(keybinding_paths("@as []").is_empty());
        let paths = keybinding_paths("['/a/custom0/', '/b/doit-dock/']");
        assert_eq!(paths, ["/a/custom0/", "/b/doit-dock/"]);
        assert_eq!(keybinding_list(&paths), "['/a/custom0/', '/b/doit-dock/']");
        assert_eq!(keybinding_list(&[]), "[]");
    }
}
