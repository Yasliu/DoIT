//! Windows adapter: Win32 calls, WebView2 and the registry.

use std::path::PathBuf;

static DEVICE_PROFILE: std::sync::OnceLock<super::DeviceProfile> = std::sync::OnceLock::new();

fn total_ram_mb() -> u64 {
    #[repr(C)]
    #[derive(Default)]
    struct MemoryStatusEx {
        dw_length: u32,
        dw_memory_load: u32,
        ull_total_phys: u64,
        ull_avail_phys: u64,
        ull_total_page_file: u64,
        ull_avail_page_file: u64,
        ull_total_virtual: u64,
        ull_avail_virtual: u64,
        ull_avail_extended_virtual: u64,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
    }
    let mut status = MemoryStatusEx {
        dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
        ..Default::default()
    };
    if unsafe { GlobalMemoryStatusEx(&mut status) } != 0 {
        status.ull_total_phys / (1024 * 1024)
    } else {
        0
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

pub fn device_profile() -> super::DeviceProfile {
    DEVICE_PROFILE
        .get_or_init(|| {
            let total_ram_mb = total_ram_mb();
            let cpu_threads = std::thread::available_parallelism().map(usize::from).unwrap_or(1);
            let (low_end_detected, reason) = super::classify_device(total_ram_mb, None, cpu_threads);
            let boot = read_boot_settings();
            let mode = super::normalize_performance_mode(boot.performance_mode.as_deref()).to_string();
            let low_end_active = super::resolve_low_end(Some(&mode), low_end_detected);
            super::DeviceProfile {
                total_ram_mb,
                vram_mb: None,
                cpu_threads,
                low_end_detected,
                low_end_active,
                window_opaque: false,
                mode,
                reason: reason.map(str::to_string),
            }
        })
        .clone()
}

pub fn canvas_should_be_opaque() -> bool {
    false
}

pub fn init() {}

pub const TRAY_SKIPS_TASKBAR: bool = true;

pub const DOCK_WINDOW_RESIZABLE: bool = false;

/// The native pill holds `SetCapture` from button-down to button-up, so the app moves and clamps
/// it directly; the WebView2 dock panel uses the OS move loop and settles on release.
pub fn dock_drag_by_app(window: &tauri::Window) -> bool {
    window.label() == "pill"
}

pub fn keep_wm_from_moving(_window: &tauri::Window) {}

/// Windows has no effect to dodge here, so this is a plain hide.
pub fn hide_quietly(window: &tauri::Window) {
    let _ = window.hide();
}

/// No open or close effect has been seen on the dock windows here. Should one show up,
/// `DWMWA_TRANSITIONS_FORCEDISABLED` turns DWM's off for a window.
pub fn skip_window_effects(_window: &tauri::Window) {}

/// The notification area is always there.
pub fn has_tray() -> bool {
    true
}

#[link(name = "dwmapi")]
unsafe extern "system" {
    fn DwmSetWindowAttribute(
        hwnd: *mut std::ffi::c_void,
        dw_attribute: u32,
        pv_attribute: *const std::ffi::c_void,
        cb_attribute: u32,
    ) -> i32;
}

const DWMWA_CLOAK: u32 = 13;
const DWMWA_USE_IMMERSIVE_DARK_MODE_OLD: u32 = 19;
const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;

fn set_cloaked(hwnd: *mut std::ffi::c_void, cloaked: bool) {
    let val: i32 = if cloaked { 1 } else { 0 };
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_CLOAK,
            &val as *const i32 as *const std::ffi::c_void,
            std::mem::size_of::<i32>() as u32,
        );
    }
}

fn enable_dark_non_client_frame(hwnd: *mut std::ffi::c_void) {
    let dark: i32 = 1;
    let ptr = &dark as *const i32 as *const std::ffi::c_void;
    let size = std::mem::size_of::<i32>() as u32;
    unsafe {
        if DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, ptr, size) != 0 {
            let _ = DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE_OLD, ptr, size);
        }
    }
}

pub fn focus_window(window: &tauri::Window) {
    unsafe extern "system" {
        fn AttachThreadInput(id_attach: u32, id_attach_to: u32, f_attach: i32) -> i32;
        fn BringWindowToTop(hwnd: *mut std::ffi::c_void) -> i32;
        fn GetCurrentThreadId() -> u32;
        fn GetForegroundWindow() -> *mut std::ffi::c_void;
        fn GetWindowThreadProcessId(hwnd: *mut std::ffi::c_void, lpdw_process_id: *mut u32) -> u32;
        fn IsIconic(hwnd: *mut std::ffi::c_void) -> i32;
        fn SetFocus(hwnd: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
        fn SetForegroundWindow(hwnd: *mut std::ffi::c_void) -> i32;
        fn ShowWindow(hwnd: *mut std::ffi::c_void, n_cmd_show: i32) -> i32;
    }
    const SW_RESTORE: i32 = 9;

    if let Ok(hwnd) = window.hwnd() {
        set_cloaked(hwnd.0, false);
        unsafe {
            if IsIconic(hwnd.0) != 0 {
                ShowWindow(hwnd.0, SW_RESTORE);
            }
            let fg = GetForegroundWindow();
            let fg_thread = if fg.is_null() { 0 } else { GetWindowThreadProcessId(fg, std::ptr::null_mut()) };
            let cur_thread = GetCurrentThreadId();
            let attached = fg_thread != 0 && fg_thread != cur_thread && AttachThreadInput(fg_thread, cur_thread, 1) != 0;
            BringWindowToTop(hwnd.0);
            SetForegroundWindow(hwnd.0);
            SetFocus(hwnd.0);
            if attached {
                AttachThreadInput(fg_thread, cur_thread, 0);
            }
        }
    }
    let _ = window.set_focus();
}

pub fn config_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|app_data| PathBuf::from(app_data).join(super::DATA_FOLDER))
}

pub fn monitor_of_window(window: &tauri::Window) -> Option<tauri::Monitor> {
    #[repr(C)]
    struct RECT { left: i32, top: i32, right: i32, bottom: i32 }
    #[repr(C)]
    struct MONITORINFO { cb_size: u32, rc_monitor: RECT, rc_work: RECT, dw_flags: u32 }

    unsafe extern "system" {
        fn MonitorFromWindow(hwnd: *mut std::ffi::c_void, dw_flags: u32) -> *mut std::ffi::c_void;
        fn GetMonitorInfoW(h_monitor: *mut std::ffi::c_void, lpmi: *mut MONITORINFO) -> i32;
    }

    if let Ok(hwnd) = window.hwnd() {
        let h_mon = unsafe { MonitorFromWindow(hwnd.0, 2 /* MONITOR_DEFAULTTONEAREST */) };
        if !h_mon.is_null() {
            let mut mi = MONITORINFO {
                cb_size: std::mem::size_of::<MONITORINFO>() as u32,
                rc_monitor: RECT { left: 0, top: 0, right: 0, bottom: 0 },
                rc_work: RECT { left: 0, top: 0, right: 0, bottom: 0 },
                dw_flags: 0,
            };
            if unsafe { GetMonitorInfoW(h_mon, &mut mi) } != 0 {
                if let Ok(monitors) = window.available_monitors() {
                    for mon in monitors {
                        let mp = mon.position();
                        if mp.x == mi.rc_monitor.left && mp.y == mi.rc_monitor.top {
                            return Some(mon);
                        }
                    }
                }
            }
        }
    }
    None
}

pub fn work_area(monitor: &tauri::Monitor) -> (i32, i32, i32, i32) {
    #[repr(C)]
    struct RECT {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }
    #[repr(C)]
    struct POINT {
        x: i32,
        y: i32,
    }
    #[repr(C)]
    struct MONITORINFO {
        cb_size: u32,
        rc_monitor: RECT,
        rc_work: RECT,
        dw_flags: u32,
    }

    unsafe extern "system" {
        fn MonitorFromPoint(pt: POINT, dw_flags: u32) -> *mut std::ffi::c_void;
        fn GetMonitorInfoW(h_monitor: *mut std::ffi::c_void, lpmi: *mut MONITORINFO) -> i32;
    }

    let m_pos = monitor.position();
    let m_size = monitor.size();
    let center = POINT {
        x: m_pos.x + (m_size.width as i32) / 2,
        y: m_pos.y + (m_size.height as i32) / 2,
    };

    unsafe {
        let h_mon = MonitorFromPoint(center, 2 /* MONITOR_DEFAULTTONEAREST */);
        if !h_mon.is_null() {
            let mut mi = MONITORINFO {
                cb_size: std::mem::size_of::<MONITORINFO>() as u32,
                rc_monitor: RECT { left: 0, top: 0, right: 0, bottom: 0 },
                rc_work: RECT { left: 0, top: 0, right: 0, bottom: 0 },
                dw_flags: 0,
            };
            if GetMonitorInfoW(h_mon, &mut mi) != 0 {
                return (mi.rc_work.left, mi.rc_work.top, mi.rc_work.right, mi.rc_work.bottom);
            }
        }
    }

    (m_pos.x, m_pos.y, m_pos.x + m_size.width as i32, m_pos.y + m_size.height as i32 - 48)
}

pub fn set_window_bounds(window: &tauri::Window, x: i32, y: i32, w: u32, h: u32) {
    if let Ok(hwnd) = window.hwnd() {
        unsafe extern "system" {
            fn SetWindowPos(
                hwnd: *mut std::ffi::c_void,
                hwnd_insert_after: *mut std::ffi::c_void,
                x: i32,
                y: i32,
                cx: i32,
                cy: i32,
                flags: u32,
            ) -> i32;
        }
        const HWND_TOPMOST: *mut std::ffi::c_void = -1isize as *mut std::ffi::c_void;
        const SWP_NOACTIVATE: u32 = 0x0010;
        unsafe {
            SetWindowPos(
                hwnd.0,
                HWND_TOPMOST,
                x,
                y,
                w as i32,
                h as i32,
                SWP_NOACTIVATE,
            );
        }
        return;
    }
    let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(w, h)));
    let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(x, y)));
}

/// Re-asserts HWND_TOPMOST and always_on_top status on the window.
/// Called after moves, drags, focus changes, or mode switches so other apps cannot push the dock behind.
pub fn ensure_always_on_top(window: &tauri::Window) {
    let _ = window.set_always_on_top(true);
    if let Ok(hwnd) = window.hwnd() {
        unsafe extern "system" {
            fn SetWindowPos(
                hwnd: *mut std::ffi::c_void,
                hwnd_insert_after: *mut std::ffi::c_void,
                x: i32,
                y: i32,
                cx: i32,
                cy: i32,
                flags: u32,
            ) -> i32;
        }
        const HWND_TOPMOST: *mut std::ffi::c_void = -1isize as *mut std::ffi::c_void;
        const SWP_NOSIZE: u32 = 0x0001;
        const SWP_NOMOVE: u32 = 0x0002;
        const SWP_NOACTIVATE: u32 = 0x0010;
        unsafe {
            SetWindowPos(
                hwnd.0,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
}

/// Asks WebView2 to trim its working set (ICoreWebView2_19::MemoryUsageTargetLevel).
pub fn set_webview_memory_level(window: &tauri::WebviewWindow, low: bool) {
    let _ = window.with_webview(move |webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows_core::Interface;
        if let Ok(core) = webview.controller().CoreWebView2() {
            if let Ok(core19) = core.cast::<ICoreWebView2_19>() {
                let level = if low {
                    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
                } else {
                    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
                };
                let _ = core19.SetMemoryUsageTargetLevel(level);
            }
        }
    });
}

/// WebView2 shares one browser/GPU process tree per (user-data-folder + arguments) pair, so every
/// webview must get exactly these. `--expose-gc` lets the app collect garbage before idling or closing
/// a page; `--in-process-gpu` folds the GPU process into the browser process.
pub const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --js-flags=--expose-gc --disable-background-networking --disk-cache-size=8388608 --in-process-gpu";

/// Applies dark DWM non-client frame attributes (prevents Windows 10's white 1px top border on
/// undecorated shadow windows) and cloaks hidden windows so `SW_MAXIMIZE` never flashes an
/// unpainted frame before `canvas_ready`.
pub fn prepare_webview(window: &tauri::WebviewWindow) {
    if let Ok(hwnd) = window.hwnd() {
        enable_dark_non_client_frame(hwnd.0);
        if window.label() == "main" && !window.is_visible().unwrap_or(true) {
            set_cloaked(hwnd.0, true);
        }
    }
}

/// Keeps the window cloaked at the DWM level while WebView2 lays out and paints its first frame.
pub fn map_invisibly(window: &tauri::Window) {
    if let Ok(hwnd) = window.hwnd() {
        set_cloaked(hwnd.0, true);
    }
}

pub fn make_visible(window: &tauri::Window) {
    if let Ok(hwnd) = window.hwnd() {
        set_cloaked(hwnd.0, false);
    }
}

/// Destroying the window already releases WebView2's renderer.
pub fn release_webview(_window: &tauri::WebviewWindow) {}

/// The Windows heap gives freed pages back on its own.
pub fn trim_memory() {}

mod pill {
    //! The native pill on Windows: a layered window whose pixels come from `UpdateLayeredWindow`
    //! (per-pixel alpha, so the transparent margin is also click-through), with mouse input read
    //! from a window subclass.

    use std::cell::Cell;
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};

    use crate::platform::{PillFrame, PillInput, PillInputHandler};

    type Hwnd = *mut c_void;
    type SubclassProc = unsafe extern "system" fn(Hwnd, u32, usize, isize, usize, usize) -> isize;

    #[repr(C)]
    struct TrackMouseEventArgs {
        cb_size: u32,
        dw_flags: u32,
        hwnd_track: Hwnd,
        dw_hover_time: u32,
    }

    #[repr(C)]
    struct BitmapInfoHeader {
        size: u32,
        width: i32,
        height: i32,
        planes: u16,
        bit_count: u16,
        compression: u32,
        size_image: u32,
        x_pels_per_meter: i32,
        y_pels_per_meter: i32,
        clr_used: u32,
        clr_important: u32,
    }

    #[repr(C)]
    struct BitmapInfo {
        header: BitmapInfoHeader,
        colors: [u32; 1],
    }

    #[repr(C)]
    struct Size {
        cx: i32,
        cy: i32,
    }

    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct BlendFunction {
        op: u8,
        flags: u8,
        source_constant_alpha: u8,
        alpha_format: u8,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetWindowLongPtrW(hwnd: Hwnd, index: i32) -> isize;
        fn SetWindowLongPtrW(hwnd: Hwnd, index: i32, value: isize) -> isize;
        fn TrackMouseEvent(args: *mut TrackMouseEventArgs) -> i32;
        fn SetCapture(hwnd: Hwnd) -> Hwnd;
        fn ReleaseCapture() -> i32;
        fn GetDpiForWindow(hwnd: Hwnd) -> u32;
        fn GetCursorPos(point: *mut Point) -> i32;
        fn ScreenToClient(hwnd: Hwnd, point: *mut Point) -> i32;
        fn GetDC(hwnd: Hwnd) -> *mut c_void;
        fn ReleaseDC(hwnd: Hwnd, dc: *mut c_void) -> i32;
        fn UpdateLayeredWindow(
            hwnd: Hwnd,
            dst_dc: *mut c_void,
            dst_point: *const Point,
            size: *const Size,
            src_dc: *mut c_void,
            src_point: *const Point,
            key: u32,
            blend: *const BlendFunction,
            flags: u32,
        ) -> i32;
    }

    #[link(name = "gdi32")]
    unsafe extern "system" {
        fn CreateCompatibleDC(dc: *mut c_void) -> *mut c_void;
        fn CreateDIBSection(dc: *mut c_void, info: *const BitmapInfo, usage: u32, bits: *mut *mut c_void, section: *mut c_void, offset: u32) -> *mut c_void;
        fn SelectObject(dc: *mut c_void, object: *mut c_void) -> *mut c_void;
        fn DeleteObject(object: *mut c_void) -> i32;
        fn DeleteDC(dc: *mut c_void) -> i32;
    }

    #[link(name = "comctl32")]
    unsafe extern "system" {
        fn SetWindowSubclass(hwnd: Hwnd, proc: SubclassProc, id: usize, data: usize) -> i32;
        fn RemoveWindowSubclass(hwnd: Hwnd, proc: SubclassProc, id: usize) -> i32;
        fn DefSubclassProc(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
    }

    const GWL_STYLE: i32 = -16;
    const GWL_EXSTYLE: i32 = -20;
    const WS_POPUP: isize = 0x8000_0000;
    const WS_CAPTION: isize = 0x00C0_0000;
    const WS_SYSMENU: isize = 0x0008_0000;
    const WS_THICKFRAME: isize = 0x0004_0000;
    const WS_MINIMIZEBOX: isize = 0x0002_0000;
    const WS_MAXIMIZEBOX: isize = 0x0001_0000;
    const WS_EX_LAYERED: isize = 0x0008_0000;

    const WM_ERASEBKGND: u32 = 0x0014;
    const WM_NCDESTROY: u32 = 0x0082;
    const WM_NCCALCSIZE: u32 = 0x0083;
    const WM_NCPAINT: u32 = 0x0085;
    const WM_NCACTIVATE: u32 = 0x0086;
    const WM_MOUSEMOVE: u32 = 0x0200;
    const WM_LBUTTONDOWN: u32 = 0x0201;
    const WM_LBUTTONUP: u32 = 0x0202;
    const WM_RBUTTONUP: u32 = 0x0205;
    const WM_CAPTURECHANGED: u32 = 0x0215;
    const WM_EXITSIZEMOVE: u32 = 0x0232;
    const WM_MOUSELEAVE: u32 = 0x02A3;
    const TME_LEAVE: u32 = 0x2;
    const ULW_ALPHA: u32 = 0x2;
    const AC_SRC_ALPHA: u8 = 0x1;
    const SUBCLASS_ID: usize = 0xD017;

    struct Hook {
        on_input: PillInputHandler,
        tracking: Cell<bool>,
        captured: Cell<bool>,
    }

    fn scale(hwnd: Hwnd) -> f64 {
        match unsafe { GetDpiForWindow(hwnd) } {
            0 => 1.0,
            dpi => dpi as f64 / 96.0,
        }
    }

    /// Client coordinates (physical px) packed in an lParam, as logical px.
    fn point(hwnd: Hwnd, lparam: isize) -> (f64, f64) {
        let x = (lparam & 0xFFFF) as u16 as i16 as f64;
        let y = ((lparam >> 16) & 0xFFFF) as u16 as i16 as f64;
        let s = scale(hwnd);
        (x / s, y / s)
    }

    unsafe extern "system" fn proc(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize, id: usize, data: usize) -> isize {
        // SAFETY: `data` is the `Hook` boxed in `attach`, freed only below on WM_NCDESTROY.
        let hook = unsafe { &*(data as *const Hook) };
        let input = &hook.on_input;
        match msg {
            WM_MOUSEMOVE => {
                if !hook.tracking.get() {
                    let mut args = TrackMouseEventArgs {
                        cb_size: std::mem::size_of::<TrackMouseEventArgs>() as u32,
                        dw_flags: TME_LEAVE,
                        hwnd_track: hwnd,
                        dw_hover_time: 0,
                    };
                    unsafe { TrackMouseEvent(&mut args) };
                    hook.tracking.set(true);
                    input(PillInput::Enter);
                }
                let (x, y) = point(hwnd, lparam);
                input(PillInput::Move(x, y));
            }
            WM_MOUSELEAVE => {
                hook.tracking.set(false);
                input(PillInput::Leave);
            }
            WM_LBUTTONDOWN => {
                hook.captured.set(true);
                unsafe { SetCapture(hwnd) };
                let (x, y) = point(hwnd, lparam);
                input(PillInput::Press(x, y));
            }
            WM_LBUTTONUP => {
                hook.captured.set(false);
                unsafe { ReleaseCapture() };
                let (x, y) = point(hwnd, lparam);
                input(PillInput::Release(x, y));
            }
            // If another window or the OS steals mouse capture mid-press on Windows 10, end the press/drag cleanly.
            WM_CAPTURECHANGED => {
                if hook.captured.replace(false) {
                    hook.tracking.set(false);
                    let mut at = Point { x: 0, y: 0 };
                    unsafe {
                        GetCursorPos(&mut at);
                        ScreenToClient(hwnd, &mut at);
                    }
                    let s = scale(hwnd);
                    input(PillInput::Release(at.x as f64 / s, at.y as f64 / s));
                }
            }
            // Windows' own move loop swallowed the button release: the drag it ran is over.
            WM_EXITSIZEMOVE => {
                hook.captured.set(false);
                let mut at = Point { x: 0, y: 0 };
                unsafe {
                    GetCursorPos(&mut at);
                    ScreenToClient(hwnd, &mut at);
                }
                let s = scale(hwnd);
                input(PillInput::Release(at.x as f64 / s, at.y as f64 / s));
            }
            WM_RBUTTONUP => input(PillInput::Menu),
            WM_ERASEBKGND => return 1,
            WM_NCCALCSIZE => return 0,
            WM_NCPAINT => return 0,
            WM_NCACTIVATE => return 1,
            WM_NCDESTROY => {
                unsafe { RemoveWindowSubclass(hwnd, proc, id) };
                let result = unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) };
                drop(unsafe { Box::from_raw(data as *mut Hook) });
                return result;
            }
            _ => {}
        }
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }

    /// Sanitizes window styles and asserts layered composition. Strips any caption/system menu
    /// flags so Windows DWM never renders native titlebar close buttons on the pill.
    unsafe fn keep_layered(hwnd: Hwnd) {
        unsafe {
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
            let unwanted = WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;
            if (style & unwanted) != 0 || (style & WS_POPUP) == 0 {
                SetWindowLongPtrW(hwnd, GWL_STYLE, (style & !unwanted) | WS_POPUP);
            }
            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            if ex_style & WS_EX_LAYERED == 0 {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex_style | WS_EX_LAYERED);
            }
        }
    }

    pub fn attach(window: &tauri::Window, on_input: PillInputHandler) {
        let Ok(hwnd) = window.hwnd() else { return };
        unsafe { keep_layered(hwnd.0 as Hwnd) };
        let hwnd = hwnd.0 as isize;
        let _ = window.run_on_main_thread(move || {
            let hwnd = hwnd as Hwnd;
            let hook = Box::into_raw(Box::new(Hook {
                on_input,
                tracking: Cell::new(false),
                captured: Cell::new(false),
            }));
            // SAFETY: plain Win32 calls on a window this thread owns; `hook` lives until WM_NCDESTROY.
            unsafe {
                keep_layered(hwnd);
                if SetWindowSubclass(hwnd, proc, SUBCLASS_ID, hook as usize) == 0 {
                    drop(Box::from_raw(hook));
                }
            }
        });
    }

    pub fn present(window: &tauri::Window, frame: PillFrame) {
        let Ok(hwnd) = window.hwnd() else { return };
        let hwnd = hwnd.0 as isize;
        let _ = window.run_on_main_thread(move || {
            let hwnd = hwnd as Hwnd;
            let (w, h) = (frame.width as i32, frame.height as i32);
            let info = BitmapInfo {
                header: BitmapInfoHeader {
                    size: std::mem::size_of::<BitmapInfoHeader>() as u32,
                    width: w,
                    height: -h, // top-down rows, like the frame
                    planes: 1,
                    bit_count: 32,
                    compression: 0,
                    size_image: 0,
                    x_pels_per_meter: 0,
                    y_pels_per_meter: 0,
                    clr_used: 0,
                    clr_important: 0,
                },
                colors: [0],
            };
            // SAFETY: GDI objects are created, used and released within this block; `bits` points at
            // w * h * 4 bytes owned by the DIB section until DeleteObject.
            unsafe {
                keep_layered(hwnd);
                let screen = GetDC(null_mut());
                let memory = CreateCompatibleDC(screen);
                let mut bits: *mut c_void = null_mut();
                let bitmap = CreateDIBSection(memory, &info, 0, &mut bits, null_mut(), 0);
                if !bitmap.is_null() && !bits.is_null() {
                    let previous = SelectObject(memory, bitmap);
                    let target = std::slice::from_raw_parts_mut(bits as *mut u8, frame.rgba.len());
                    // GDI wants premultiplied BGRA.
                    for (dst, src) in target.chunks_exact_mut(4).zip(frame.rgba.chunks_exact(4)) {
                        dst.copy_from_slice(&[src[2], src[1], src[0], src[3]]);
                    }
                    let size = Size { cx: w, cy: h };
                    let origin = Point { x: 0, y: 0 };
                    let blend = BlendFunction { op: 0, flags: 0, source_constant_alpha: 255, alpha_format: AC_SRC_ALPHA };
                    UpdateLayeredWindow(hwnd, screen, null(), &size, memory, &origin, 0, &blend, ULW_ALPHA);
                    SelectObject(memory, previous);
                    DeleteObject(bitmap);
                }
                DeleteDC(memory);
                ReleaseDC(null_mut(), screen);
            }
        });
    }
}

pub fn attach_pill(window: &tauri::Window, on_input: crate::platform::PillInputHandler) {
    pill::attach(window, on_input);
}

pub fn present_pill(window: &tauri::Window, frame: crate::platform::PillFrame) {
    pill::present(window, frame);
}

pub fn is_store_package() -> bool {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentPackageFullName(package_full_name_length: *mut u32, package_full_name: *mut u16) -> i32;
    }
    const APPMODEL_ERROR_NO_PACKAGE: i32 = 15700;
    let mut length: u32 = 0;
    // Any other answer (ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS) means the process runs with an
    // MSIX/AppX package identity, as Microsoft Store installs do.
    let result = unsafe { GetCurrentPackageFullName(&mut length, std::ptr::null_mut()) };
    result != APPMODEL_ERROR_NO_PACKAGE
}

pub fn mcp_setup_info() -> super::McpSetupInfo {
    let preview = option_env!("DOIT_PREVIEW").is_some();
    let server_name = if preview { "doit-preview" } else { "doit" }.to_string();
    let alias = if preview { "doit-preview.exe" } else { "doit.exe" };
    if is_store_package() {
        let executable_path = std::env::var_os("LOCALAPPDATA")
            .map(|d| {
                PathBuf::from(d)
                    .join("Microsoft")
                    .join("WindowsApps")
                    .join(alias)
                    .to_string_lossy()
                    .into_owned()
            })
            .unwrap_or_else(|| alias.to_string());
        return super::McpSetupInfo {
            server_name,
            executable_path,
            install_kind: "store".to_string(),
            xdg_config_home: None,
            available: true,
            unavailable_reason: None,
        };
    }
    let executable_path = std::env::current_exe()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| alias.to_string());
    super::McpSetupInfo {
        server_name,
        executable_path,
        install_kind: "windows".to_string(),
        xdg_config_home: None,
        available: true,
        unavailable_reason: None,
    }
}

pub fn global_shortcuts_work() -> bool {
    true
}

/// Windows lets apps register their own shortcuts, so DoIT never asks the desktop to.
pub fn desktop_shortcuts_work() -> bool {
    false
}

pub fn set_desktop_shortcut(_id: &str, _label: &str, _keys: Option<&str>, _flag: &str) -> Result<(), String> {
    Err("Windows registers DoIT's shortcuts itself.".to_string())
}

/// rpm packages exist only on Linux.
pub fn install_rpm(_bytes: &[u8]) -> Result<(), String> {
    Err("rpm updates exist only on Linux.".to_string())
}

pub fn documents_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(|profile| PathBuf::from(profile).join("Documents"))
}

pub fn system_fonts() -> Vec<String> {
    static FONTS: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    FONTS
        .get_or_init(|| {
            let mut fonts = std::collections::BTreeSet::new();

            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;

            let registry_keys = [
                "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts",
                "HKCU\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts",
            ];

            for key in registry_keys {
                if let Ok(output) = std::process::Command::new("reg")
                    .args(["query", key])
                    .creation_flags(CREATE_NO_WINDOW)
                    .output()
                {
                    if output.status.success() {
                        let text = String::from_utf8_lossy(&output.stdout);
                        for line in text.lines() {
                            let trimmed = line.trim();
                            if trimmed.is_empty() || trimmed.starts_with("HKEY_") {
                                continue;
                            }
                            if let Some(pos) = trimmed.find("REG_SZ") {
                                let raw_name = trimmed[..pos].trim();
                                let mut name = raw_name;
                                for suffix in &[" (TrueType)", " (OpenType)", " (Variable)", " (All lanes)", " & "] {
                                    if let Some(idx) = name.find(suffix) {
                                        name = &name[..idx];
                                    }
                                }
                                let family = name
                                    .trim_end_matches(" Bold Italic")
                                    .trim_end_matches(" SemiBold Italic")
                                    .trim_end_matches(" ExtraBold Italic")
                                    .trim_end_matches(" Light Italic")
                                    .trim_end_matches(" Semilight Italic")
                                    .trim_end_matches(" Thin Italic")
                                    .trim_end_matches(" Bold")
                                    .trim_end_matches(" Italic")
                                    .trim_end_matches(" Light")
                                    .trim_end_matches(" Semilight")
                                    .trim_end_matches(" Black")
                                    .trim_end_matches(" Thin")
                                    .trim_end_matches(" ExtraBold")
                                    .trim_end_matches(" ExtraLight")
                                    .trim_end_matches(" SemiBold")
                                    .trim_end_matches(" Medium")
                                    .trim_end_matches(" Heavy")
                                    .trim_end_matches(" Regular")
                                    .trim();

                                if !family.is_empty() && !family.starts_with('@') {
                                    fonts.insert(family.to_string());
                                }
                            }
                        }
                    }
                }
            }

            fonts.into_iter().collect()
        })
        .clone()
}

/// Renders a self-contained HTML document to an A4 PDF at `output_path` using a hidden off-screen
/// WebView2 window and `ICoreWebView2_7::PrintToPdf`. Must be called off the main UI thread.
pub fn print_html_to_pdf(
    app: &tauri::AppHandle,
    html: String,
    output_path: &std::path::Path,
) -> Result<(), String> {
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{mpsc, Arc, Mutex};
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    static COUNTER: AtomicU64 = AtomicU64::new(1);
    let label = format!("pdf-export-{}", COUNTER.fetch_add(1, Ordering::Relaxed));
    let url = WebviewUrl::External(
        "about:blank"
            .parse()
            .map_err(|e| format!("Invalid blank URL: {e}"))?,
    );

    let win = WebviewWindowBuilder::new(app, &label, url)
        .title("DoIT PDF Export")
        .visible(false)
        .decorations(false)
        .skip_taskbar(true)
        .inner_size(794.0, 1123.0)
        .additional_browser_args(BROWSER_ARGS)
        .build()
        .map_err(|e| format!("Failed to create PDF export webview: {e}"))?;

    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    let tx_shared = Arc::new(Mutex::new(Some(tx)));
    type ResultSlot = Arc<Mutex<Option<mpsc::Sender<Result<(), String>>>>>;
    let send_once = |slot: &ResultSlot, res: Result<(), String>| {
        if let Ok(mut guard) = slot.lock() {
            if let Some(sender) = guard.take() {
                let _ = sender.send(res);
            }
        }
    };

    let out_str = output_path.to_string_lossy().to_string();
    let tx_wv = tx_shared.clone();

    let schedule_res = win.with_webview(move |webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2Environment6, ICoreWebView2_7, COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
        };
        use webview2_com::{NavigationCompletedEventHandler, PrintToPdfCompletedHandler};
        use windows_core::{Interface, HSTRING};

        let core = match webview.controller().CoreWebView2() {
            Ok(c) => c,
            Err(e) => {
                send_once(&tx_wv, Err(format!("WebView2 core unavailable: {e}")));
                return;
            }
        };
        let env = webview.environment();
        let armed = Arc::new(AtomicBool::new(false));
        let armed_cb = armed.clone();
        let tx_nav = tx_wv.clone();
        let out_nav = out_str.clone();

        let mut token: i64 = 0;
        let nav_handler = NavigationCompletedEventHandler::create(Box::new(move |wv, _| {
            if !armed_cb.swap(false, Ordering::SeqCst) {
                return Ok(());
            }
            let Some(wv) = wv else {
                send_once(&tx_nav, Err("WebView2 missing after navigation.".to_string()));
                return Ok(());
            };
            let core7: ICoreWebView2_7 = match wv.cast() {
                Ok(c) => c,
                Err(e) => {
                    send_once(&tx_nav, Err(format!("WebView2 PrintToPdf unavailable: {e}")));
                    return Ok(());
                }
            };
            let env6: ICoreWebView2Environment6 = match env.cast() {
                Ok(e6) => e6,
                Err(e) => {
                    send_once(&tx_nav, Err(format!("WebView2 PrintSettings unavailable: {e}")));
                    return Ok(());
                }
            };
            let settings = match env6.CreatePrintSettings() {
                Ok(s) => s,
                Err(e) => {
                    send_once(&tx_nav, Err(format!("Could not create print settings: {e}")));
                    return Ok(());
                }
            };
            // A4 portrait: 210mm x 297mm (8.2677in x 11.6929in), margins 18mm L/R/T, 20mm B.
            let _ = settings.SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT);
            let _ = settings.SetPageWidth(8.2677);
            let _ = settings.SetPageHeight(11.6929);
            let _ = settings.SetMarginTop(0.7087);
            let _ = settings.SetMarginBottom(0.7874);
            let _ = settings.SetMarginLeft(0.7087);
            let _ = settings.SetMarginRight(0.7087);
            let _ = settings.SetShouldPrintBackgrounds(true);
            let _ = settings.SetShouldPrintHeaderAndFooter(false);
            let _ = settings.SetShouldPrintSelectionOnly(false);

            let tx_pdf = tx_nav.clone();
            let pdf_handler = PrintToPdfCompletedHandler::create(Box::new(move |hr, ok| {
                let res = match hr {
                    Ok(()) if ok => Ok(()),
                    Ok(()) => Err("WebView2 reported PDF export did not succeed.".to_string()),
                    Err(e) => Err(format!("PDF export failed: {e}")),
                };
                send_once(&tx_pdf, res);
                Ok(())
            }));

            let path_h = HSTRING::from(&out_nav);
            if let Err(e) = core7.PrintToPdf(&path_h, &settings, &pdf_handler) {
                send_once(&tx_nav, Err(format!("PrintToPdf call failed: {e}")));
            }
            Ok(())
        }));

        if let Err(e) = core.add_NavigationCompleted(&nav_handler, &mut token) {
            send_once(&tx_wv, Err(format!("Could not register navigation handler: {e}")));
            return;
        }

        armed.store(true, Ordering::SeqCst);
        let html_h = HSTRING::from(&html);
        if let Err(e) = core.NavigateToString(&html_h) {
            armed.store(false, Ordering::SeqCst);
            send_once(&tx_wv, Err(format!("Failed to load HTML for PDF export: {e}")));
        }
    });

    if let Err(e) = schedule_res {
        let _ = win.destroy();
        return Err(format!("Failed to access WebView2 for PDF export: {e}"));
    }

    let result = rx
        .recv_timeout(std::time::Duration::from_secs(30))
        .map_err(|_| "Timed out while generating PDF.".to_string())
        .and_then(|r| r);

    let _ = win.destroy();
    result
}
