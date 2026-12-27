use crate::recording_bar;
use serde::Deserialize;
use std::{ffi::c_void, path::PathBuf, sync::Mutex, time::{Duration, Instant}};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use windows_sys::{core::w, Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM},
    Graphics::{Dwm::DwmFlush, Gdi::InvalidateRect},
    System::LibraryLoader::GetModuleHandleW,
    UI::{Controls::DRAWITEMSTRUCT, HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2},
        Input::KeyboardAndMouse::{RegisterHotKey, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, VK_F9, VK_F10, VK_F12},
        Shell::{Shell_NotifyIconW, NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NOTIFYICONDATAW},
        WindowsAndMessaging::*},
}};

const REFRESH: u32 = WM_APP + 1;
const TRAY: u32 = WM_APP + 2;
const HOTKEY: u32 = 0x0312;
const START: u16 = 1;
const PAUSE: u16 = 2;
const STOP: u16 = 3;
const TOGGLE: u16 = 4;
const OPEN: u16 = 5;
const SHOW_CAMERA: u16 = 6;

#[derive(Default)]
pub struct Controls(Mutex<Status>);

#[derive(Default)]
struct Status {
    window: usize,
    conflicts: Vec<u16>,
    phase: String,
    elapsed_ms: u64,
    changed: Option<Instant>,
    toolbar: bool,
    toolbar_allowed: bool,
    safe: bool,
    chinese: bool,
    tray_failed: bool,
    ready: bool,
    concealed: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Update {
    phase: String,
    elapsed_ms: u64,
    bar_compatible: bool,
    chinese: bool,
}

#[tauri::command]
pub async fn recording_controls(window: WebviewWindow, controls: State<'_, Controls>, update: Option<Update>,
    conceal: Option<bool>) -> Result<serde_json::Value, String> {
    if window.label() != "main" { return Err("invalid_request".into()); }
    if conceal == Some(true) {
        {
            let mut state = controls.0.lock().map_err(|_| "backend_unavailable")?;
            state.concealed = true;
        }
        let handle = window.hwnd().map_err(|_| "recording_hide_failed")?.0 as usize;
        window.minimize().map_err(|_| "recording_hide_failed")?;
        tauri::async_runtime::spawn_blocking(move || {
            let hwnd = handle as HWND;
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                if unsafe { (IsIconic(hwnd) != 0 || IsWindowVisible(hwnd) == 0) && DwmFlush() >= 0 } {
                    return Ok::<(), String>(());
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err("recording_hide_failed".into())
        }).await.map_err(|_| "recording_hide_failed")??;
    }
    let mut state = controls.0.lock().map_err(|_| "backend_unavailable")?;
    let mut restore = false;
    if let Some(update) = update {
        let now = update.phase.as_str();
        if !["idle", "preparing", "recording", "paused", "finalizing", "completed", "failed"].contains(&now) {
            return Err("invalid_request".into());
        }
        let before = state.phase.as_str();
        let starting = !matches!(before, "recording" | "paused") && now == "recording";
        restore = state.concealed && matches!(now, "completed" | "failed" | "idle");
        if restore { state.concealed = false; }
        if starting { state.toolbar = update.bar_compatible; }
        state.toolbar_allowed = update.bar_compatible && matches!(now, "recording" | "paused");
        state.changed = Some(Instant::now());
        state.phase = update.phase;
        state.elapsed_ms = update.elapsed_ms;
        state.chinese = update.chinese;
        unsafe { PostMessageW(state.window as HWND, REFRESH, 0, 0); }
    }
    let status = serde_json::json!({"conflicts":state.conflicts,"toolbar_safe":state.safe,
        "tray_failed":state.tray_failed,"ready":state.ready});
    drop(state);
    if restore { show_main(window.app_handle()); }
    Ok(status)
}

struct Toolbar {
    app: AppHandle,
    pause: HWND,
    stop: HWND,
    position: Option<PathBuf>,
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn wide(text: &str) -> Vec<u16> { text.encode_utf16().chain([0]).collect() }
fn tr(zh: bool, a: &'static str, b: &'static str) -> &'static str { if zh { b } else { a } }

fn command(toolbar: &Toolbar, window: HWND, id: u16) {
    let controls = toolbar.app.state::<Controls>();
    let Ok(mut state) = controls.0.lock() else { return; };
    let active = matches!(state.phase.as_str(), "recording" | "paused");
    let event = match id {
        START if !active && !matches!(state.phase.as_str(), "preparing" | "finalizing") => "start",
        PAUSE if active => "pause",
        STOP if active => "stop",
        SHOW_CAMERA if active => { drop(state); crate::camera_preview::show(&toolbar.app); return; },
        OPEN if !state.concealed => { drop(state); show_main(&toolbar.app); return; },
        TOGGLE => {
            if state.toolbar_allowed && state.safe {
                state.toolbar = !state.toolbar;
                unsafe { PostMessageW(window, REFRESH, 0, 0); }
            }
            return;
        }
        _ => return,
    };
    drop(state);
    if let Some(main) = toolbar.app.get_webview_window("main") {
        let _ = main.eval(format!("window.dispatchEvent(new Event('voxora-recorder-{event}'));"));
    }
}

unsafe extern "system" fn message(window: HWND, msg: u32, param: WPARAM, detail: LPARAM) -> LRESULT {
    let data = GetWindowLongPtrW(window, GWLP_USERDATA) as *const Toolbar;
    let Some(toolbar) = data.as_ref() else { return DefWindowProcW(window, msg, param, detail); };
    match msg {
        REFRESH | WM_TIMER => {
            let controls = toolbar.app.state::<Controls>();
            if let Ok((paused, chinese, visible)) = controls.0.lock().map(|state|
                (state.phase == "paused", state.chinese, state.safe && state.toolbar && state.toolbar_allowed)) {
                if msg == REFRESH {
                    SetWindowTextW(toolbar.pause, wide(if paused { tr(chinese, "Resume", "继续") } else { tr(chinese, "Pause", "暂停") }).as_ptr());
                    SetWindowTextW(toolbar.stop, wide(tr(chinese, "Stop", "停止")).as_ptr());
                }
                if (IsWindowVisible(window) != 0) != visible {
                    if visible { recording_bar::constrain(window, false); }
                    ShowWindow(window, if visible { SW_SHOWNOACTIVATE } else { SW_HIDE });
                }
                if visible { InvalidateRect(window, std::ptr::null(), 0); }
            }
            0
        }
        WM_ERASEBKGND => 1,
        WM_PAINT => {
            let controls = toolbar.app.state::<Controls>();
            let elapsed = controls.0.lock().map(|state| {
                let running_ms = if state.phase == "recording" {
                    state.changed.map(|start| start.elapsed().as_millis() as u64).unwrap_or(0)
                } else { 0 };
                state.elapsed_ms.saturating_add(running_ms) / 1000
            }).unwrap_or(0);
            recording_bar::paint(window, elapsed);
            0
        }
        WM_DRAWITEM => {
            let Some(item) = (detail as *const DRAWITEMSTRUCT).as_ref() else { return 0; };
            let controls = toolbar.app.state::<Controls>();
            let paused = controls.0.lock().map(|state| state.phase == "paused").unwrap_or(false);
            recording_bar::button(window, item, paused, item.CtlID == u32::from(STOP));
            1
        }
        WM_NCHITTEST => recording_bar::hit(window, detail),
        WM_DPICHANGED => {
            if let Some(rect) = (detail as *const windows_sys::Win32::Foundation::RECT).as_ref() {
                SetWindowPos(window, HWND_TOPMOST, rect.left, rect.top, rect.right - rect.left,
                    rect.bottom - rect.top, SWP_NOACTIVATE);
            }
            recording_bar::layout(window, toolbar.pause, toolbar.stop);
            InvalidateRect(window, std::ptr::null(), 0);
            0
        }
        WM_DISPLAYCHANGE | WM_SETTINGCHANGE => { recording_bar::constrain(window, false); 0 }
        WM_EXITSIZEMOVE => {
            recording_bar::constrain(window, false);
            recording_bar::save_position(window, toolbar.position.as_deref());
            0
        }
        WM_CLOSE => { command(toolbar, window, TOGGLE); 0 }
        HOTKEY | WM_COMMAND => { command(toolbar, window, (param & 0xffff) as u16); 0 }
        TRAY if detail as u32 == WM_LBUTTONUP => { command(toolbar, window, OPEN); 0 }
        TRAY if detail as u32 == WM_RBUTTONUP => {
            let controls = toolbar.app.state::<Controls>();
            let Ok(state) = controls.0.lock() else { return 0; };
            let active = matches!(state.phase.as_str(), "recording" | "paused");
            let menu = CreatePopupMenu();
            if menu.is_null() { return 0; }
            let status = match state.phase.as_str() {
                "paused" => tr(state.chinese, "Paused", "已暂停"),
                "recording" => tr(state.chinese, "Recording", "正在录制"),
                "finalizing" => tr(state.chinese, "Finalizing recording", "正在完成录制"),
                _ => tr(state.chinese, "Recorder ready", "录制就绪"),
            };
            let items = [
                (0, status, false),
                (PAUSE, if state.phase == "paused" { tr(state.chinese, "Resume Recording", "继续录制") }
                    else { tr(state.chinese, "Pause Recording", "暂停录制") }, active),
                (STOP, tr(state.chinese, "Stop Recording", "停止录制"), active),
                (TOGGLE, tr(state.chinese, "Show / Hide Toolbar", "显示或隐藏工具栏"), state.toolbar_allowed && state.safe),
                (SHOW_CAMERA, tr(state.chinese, "Show Camera Preview", "显示摄像头预览"), active && crate::camera_preview::can_show(&toolbar.app)),
                (OPEN, tr(state.chinese, "Open Voxora Studio", "打开 Voxora Studio"), !state.concealed)
            ];
            for (id, title, enabled) in items { AppendMenuW(menu, MF_STRING | if enabled { 0 } else { MF_GRAYED }, id as usize, wide(title).as_ptr()); }
            drop(state);
            let mut point: POINT = std::mem::zeroed();
            GetCursorPos(&mut point);
            SetForegroundWindow(window);
            let id = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON, point.x, point.y, 0, window, std::ptr::null());
            DestroyMenu(menu);
            if id != 0 { command(toolbar, window, id as u16); }
            PostMessageW(window, WM_NULL, 0, 0);
            0
        }
        _ => DefWindowProcW(window, msg, param, detail),
    }
}

pub fn install(app: AppHandle) {
    std::thread::spawn(move || unsafe {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let module = GetModuleHandleW(std::ptr::null());
        let class = w!("VoxoraRecordingControls");
        let wc = WNDCLASSW {
            lpfnWndProc: Some(message), hInstance: module, lpszClassName: class,
            ..std::mem::zeroed()
        };
        let controls = app.state::<Controls>();
        if RegisterClassW(&wc) == 0 {
            if let Ok(mut state) = controls.0.lock() { state.tray_failed = true; state.ready = true; }
            return;
        }
        let window = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW, class, w!("Voxora Studio"),
                                     WS_POPUP | WS_CLIPCHILDREN, 0, 0, 145, 30, std::ptr::null_mut(),
                                     std::ptr::null_mut(), module, std::ptr::null::<c_void>());
        if window.is_null() {
            if let Ok(mut state) = controls.0.lock() { state.tray_failed = true; state.ready = true; }
            return;
        }
        let child = |title, id| CreateWindowExW(0, w!("BUTTON"), title, WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_OWNERDRAW as u32,
            0, 0, 0, 0, window, id as usize as _, module, std::ptr::null());
        let toolbar = Box::new(Toolbar { app: app.clone(),
            pause: child(w!("Pause"), PAUSE),
            stop: child(w!("Stop"), STOP),
            position: recording_bar::position_file(),
        });
        SetWindowLongPtrW(window, GWLP_USERDATA, &*toolbar as *const Toolbar as isize);
        recording_bar::place(window, toolbar.position.as_deref());
        recording_bar::layout(window, toolbar.pause, toolbar.stop);
        let mut affinity = 0;
        let safe = SetWindowDisplayAffinity(window, WDA_EXCLUDEFROMCAPTURE) != 0 &&
                   GetWindowDisplayAffinity(window, &mut affinity) != 0 && affinity == WDA_EXCLUDEFROMCAPTURE &&
                   !toolbar.pause.is_null() && !toolbar.stop.is_null();
        let conflicts = [(START, 9, VK_F9), (PAUSE, 10, VK_F10), (TOGGLE, 12, VK_F12)]
            .into_iter().filter_map(|(id, number, key)| {
                (RegisterHotKey(window, id.into(), MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT, key.into()) == 0).then_some(number)
            }).collect();
        let mut icon = NOTIFYICONDATAW { cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32, hWnd: window, uID: 1,
            uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP, uCallbackMessage: TRAY, hIcon: LoadIconW(module, 32512 as *const u16),
            ..std::mem::zeroed() };
        if icon.hIcon.is_null() { icon.hIcon = LoadIconW(std::ptr::null_mut(), IDI_APPLICATION); }
        let tip = wide("Voxora Studio");
        icon.szTip[..tip.len()].copy_from_slice(&tip);
        let tray_failed = Shell_NotifyIconW(NIM_ADD, &icon) == 0;
        if let Ok(mut state) = controls.0.lock() {
            state.window = window as usize; state.safe = safe; state.conflicts = conflicts;
            state.tray_failed = tray_failed; state.ready = true;
        }
        SetTimer(window, 1, 250, None);
        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            if IsDialogMessageW(window, &msg) == 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        Shell_NotifyIconW(NIM_DELETE, &icon);
        DestroyWindow(window);
    });
}
