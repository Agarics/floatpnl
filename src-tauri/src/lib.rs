use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, PhysicalPosition, Rect, Runtime, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

#[derive(Default)]
struct AppState {
    // 最近一次点击的托盘图标位置（物理像素：x, y, w, h）
    tray_rect: Option<[f64; 4]>,
    blur_hidden_at: Option<Instant>,
    window_item: Option<MenuItem<tauri::Wry>>,
}

#[derive(Clone, Copy)]
struct Bounds {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[cfg(target_os = "macos")]
fn hide_traffic_lights<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    use objc2::msg_send;
    use objc2::runtime::{AnyObject, Bool};
    if let Ok(ptr) = window.ns_window() {
        let ns_window = ptr as *mut AnyObject;
        if !ns_window.is_null() {
            unsafe {
                // 0 = 关闭, 1 = 最小化, 2 = 缩放
                for kind in 0..=2usize {
                    let button: *mut AnyObject = msg_send![ns_window, standardWindowButton: kind];
                    if !button.is_null() {
                        let _: () = msg_send![button, setHidden: Bool::YES];
                    }
                }
            }
        }
    }
}

fn tray_rect_physical(rect: Rect, scale: f64) -> [f64; 4] {
    let pos = rect.position.to_physical::<f64>(scale);
    let size = rect.size.to_physical::<u32>(scale);
    [pos.x, pos.y, size.width as f64, size.height as f64]
}

// 面板居中挂在托盘图标下方，并限制在屏幕工作区内
fn panel_position(rect: [f64; 4], win_w: f64, win_h: f64, gap: f64, bounds: Option<Bounds>) -> (i32, i32) {
    let mut x = rect[0] + rect[2] / 2.0 - win_w / 2.0;
    let mut y = rect[1] + rect[3] + gap;
    if let Some(b) = bounds {
        let min_x = b.x + 8.0;
        let max_x = (b.x + b.w - win_w - 8.0).max(min_x);
        x = x.clamp(min_x, max_x);
        let max_y = (b.y + b.h - win_h - 8.0).max(b.y);
        y = y.clamp(b.y, max_y);
    }
    (x.round() as i32, y.round() as i32)
}

fn position_panel<R: Runtime>(win: &WebviewWindow<R>, rect: [f64; 4]) {
    let Ok(size) = win.outer_size() else { return };
    let scale = win.scale_factor().unwrap_or(1.0);
    let bounds = win.available_monitors().ok().and_then(|ms| {
        let cx = rect[0] + rect[2] / 2.0;
        let cy = rect[1] + rect[3] / 2.0;
        let m = ms
            .iter()
            .find(|m| {
                let p = m.position();
                let s = m.size();
                cx >= p.x as f64
                    && cx < (p.x + s.width as i32) as f64
                    && cy >= p.y as f64
                    && cy < (p.y + s.height as i32) as f64
            })
            .or_else(|| ms.first())?;
        let wa = m.work_area();
        Some(Bounds {
            x: wa.position.x as f64,
            y: wa.position.y as f64,
            w: wa.size.width as f64,
            h: wa.size.height as f64,
        })
    });
    let (x, y) = panel_position(
        rect,
        size.width as f64,
        size.height as f64,
        6.0 * scale,
        bounds,
    );
    let _ = win.set_position(PhysicalPosition::new(x, y));
}

fn create_panel<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    WebviewWindowBuilder::new(app, "panel", WebviewUrl::App("index.html".into()))
        .title("浮盈")
        .inner_size(560.0, 420.0)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .visible(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .build()
        .ok()
}

fn create_chart<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    WebviewWindowBuilder::new(app, "chart", WebviewUrl::App("index.html".into()))
        .title("浮盈图表")
        .inner_size(560.0, 190.0)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .visible(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .build()
        .ok()
}

// 悬停弹出图表时不抢占焦点（不激活应用、不改变主窗口 key 状态）
#[tauri::command]
fn show_chart_window(app: AppHandle) {
    if let Some(win) = app.get_webview_window("chart") {
        #[cfg(target_os = "macos")]
        {
            use objc2::msg_send;
            use objc2::runtime::AnyObject;
            if let Ok(ptr) = win.ns_window() {
                let ns_window = ptr as *mut AnyObject;
                if !ns_window.is_null() {
                    unsafe {
                        let _: () = msg_send![ns_window, orderFrontRegardless];
                    }
                    return;
                }
            }
        }
        let _ = win.show();
    }
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct CGPoint {
    x: f64,
    y: f64,
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventCreate(source: *const std::ffi::c_void) -> *mut std::ffi::c_void;
    fn CGEventGetLocation(event: *mut std::ffi::c_void) -> CGPoint;
}

#[cfg(target_os = "macos")]
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(cf: *const std::ffi::c_void);
}

// 图表浮窗不抢焦点时 WKWebView 可能收不到 mouseenter，这里直接查系统鼠标坐标是否在图表窗口内
#[tauri::command]
fn pointer_in_chart(app: AppHandle) -> bool {
    #[cfg(target_os = "macos")]
    {
        if let Some(win) = app.get_webview_window("chart") {
            if win.is_visible().unwrap_or(false) {
                if let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) {
                    let scale = win.scale_factor().unwrap_or(1.0);
                    let left = pos.x as f64 / scale;
                    let top = pos.y as f64 / scale;
                    let w = size.width as f64 / scale;
                    let h = size.height as f64 / scale;
                    unsafe {
                        let ev = CGEventCreate(std::ptr::null());
                        if ev.is_null() {
                            return false;
                        }
                        let p = CGEventGetLocation(ev);
                        CFRelease(ev as *const std::ffi::c_void);
                        return p.x >= left && p.x <= left + w && p.y >= top && p.y <= top + h;
                    }
                }
            }
        }
        false
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        false
    }
}

fn set_window_menu_label<R: Runtime>(app: &AppHandle<R>, visible: bool) {
    let item = app.state::<Mutex<AppState>>().lock().unwrap().window_item.clone();
    if let Some(item) = item {
        let _ = item.set_text(if visible { "隐藏主窗口" } else { "显示主窗口" });
    }
}

fn toggle_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
            set_window_menu_label(app, false);
        } else {
            let _ = window.show();
            let _ = window.set_focus();
            set_window_menu_label(app, true);
        }
    }
}

#[tauri::command]
fn hide_main_window(app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
        set_window_menu_label(&app, false);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::default().build())
        .setup(|app| {
            let toggle = MenuItem::with_id(app, "toggle", "隐藏主窗口", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出浮盈", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&toggle, &quit])?;
            app.manage(Mutex::new(AppState {
                window_item: Some(toggle.clone()),
                ..Default::default()
            }));
            let mut tray = TrayIconBuilder::with_id("main")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .tooltip("浮盈 FloatPnl")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle" => toggle_main_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        rect,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        let scale = app
                            .get_webview_window("main")
                            .and_then(|w| w.scale_factor().ok())
                            .unwrap_or(1.0);
                        let r = tray_rect_physical(rect, scale);
                        let state = app.state::<Mutex<AppState>>();
                        let mut st = state.lock().unwrap();
                        st.tray_rect = Some(r);
                        let existing = app.get_webview_window("panel");
                        if let Some(w) = &existing {
                            if w.is_visible().unwrap_or(false) {
                                let _ = w.hide();
                                return;
                            }
                        }
                        // 点击托盘图标本身会先让面板失焦收起，这次点击不应再把它弹回来
                        if let Some(t) = st.blur_hidden_at.take() {
                            if t.elapsed() < Duration::from_millis(300) {
                                return;
                            }
                        }
                        drop(st);
                        match existing {
                            Some(w) => {
                                position_panel(&w, r);
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                            // 首次打开在后台线程创建窗口，避免阻塞托盘事件
                            None => {
                                let handle = app.clone();
                                std::thread::spawn(move || {
                                    if let Some(w) = create_panel(&handle) {
                                        position_panel(&w, r);
                                        let _ = w.show();
                                        let _ = w.set_focus();
                                    }
                                });
                            }
                        }
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            let _ = create_chart(app.handle());
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(target_os = "macos")]
                hide_traffic_lights(&window);
                let _ = window;
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // 点关闭时隐藏到托盘；从托盘菜单「退出浮盈」真正退出
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
                if window.label() == "main" {
                    set_window_menu_label(window.app_handle(), false);
                }
            }
            // 状态栏面板：失去焦点自动收起（图表浮窗打开时不收起，便于在图表上切换/拖拽）
            WindowEvent::Focused(false) if window.label() == "panel" => {
                let chart_visible = window
                    .app_handle()
                    .get_webview_window("chart")
                    .map(|w| w.is_visible().unwrap_or(false))
                    .unwrap_or(false);
                if !chart_visible && window.is_visible().unwrap_or(false) {
                    let _ = window.hide();
                    window
                        .app_handle()
                        .state::<Mutex<AppState>>()
                        .lock()
                        .unwrap()
                        .blur_hidden_at = Some(Instant::now());
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            hide_main_window,
            show_chart_window,
            pointer_in_chart
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn anchors_centered_under_tray_icon() {
        let rect = [2000.0, 0.0, 40.0, 24.0];
        let b = Bounds { x: 0.0, y: 24.0, w: 2880.0, h: 1740.0 };
        assert_eq!(panel_position(rect, 1120.0, 600.0, 12.0, Some(b)), (1460, 36));
    }

    #[test]
    fn clamps_panel_into_work_area() {
        // 托盘图标贴近屏幕右边缘时向左收，不超出右边界
        let rect = [2780.0, 0.0, 40.0, 24.0];
        let b = Bounds { x: 0.0, y: 24.0, w: 2880.0, h: 1740.0 };
        let (x, y) = panel_position(rect, 1120.0, 600.0, 12.0, Some(b));
        assert_eq!(x, 2880 - 1120 - 8);
        assert_eq!(y, 36);
        // 内容过高时贴底，不超出下边界
        let (_, y) = panel_position(rect, 1120.0, 3000.0, 12.0, Some(b));
        assert_eq!(y, 24);
    }
}
