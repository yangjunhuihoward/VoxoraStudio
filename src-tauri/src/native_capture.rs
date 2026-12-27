use crate::{backend::Backend, persistence::{api, project_route}};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{State, WebviewWindow};
use windows_sys::{core::BOOL, Win32::{
    Foundation::{CloseHandle, HWND, LPARAM, RECT},
    Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS},
    Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO},
    System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION},
    UI::WindowsAndMessaging::{EnumWindows, GetClassNameW, GetShellWindow, GetWindowDisplayAffinity,
        GetWindowLongPtrW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
        GWL_EXSTYLE, WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW},
}};

#[derive(Serialize)]
pub struct Source {
    id: String,
    title: String,
    kind: &'static str,
    application: Option<String>,
    primary: bool,
    #[serde(skip)]
    handle: usize,
}

unsafe fn application_name(process: u32) -> Option<String> {
    let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process);
    if handle.is_null() { return None; }
    let mut path = [0u16; 1024];
    let mut len = path.len() as u32;
    let ok = QueryFullProcessImageNameW(handle, 0, path.as_mut_ptr(), &mut len);
    CloseHandle(handle);
    if ok == 0 { return None; }
    let path = String::from_utf16_lossy(&path[..len as usize]);
    std::path::Path::new(&path).file_stem()?.to_str().map(str::to_owned)
}

fn shell_surface(class: &str, program: Option<&str>) -> bool {
    matches!(class, "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
        | "MultitaskingViewFrame" | "XamlExplorerHostIslandWindow" | "ForegroundStaging")
        || matches!(program.map(str::to_ascii_lowercase).as_deref(), Some(
            "textinputhost" | "shellexperiencehost" | "startmenuexperiencehost" |
            "searchhost" | "clicktodo" | "lockapp" | "widgets" | "widgetservice"
        ))
}

unsafe extern "system" fn window_target(window: HWND, data: LPARAM) -> BOOL {
    let sources = &mut *(data as *mut Vec<Source>);
    if IsWindowVisible(window) == 0 || IsIconic(window) != 0 || window == GetShellWindow() {
        return 1;
    }
    let styles = GetWindowLongPtrW(window, GWL_EXSTYLE) as u32;
    if styles & WS_EX_APPWINDOW == 0 && styles & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) != 0 { return 1; }
    let mut cloaked = 0u32;
    DwmGetWindowAttribute(window, DWMWA_CLOAKED as u32, (&mut cloaked as *mut u32).cast(), 4);
    let mut affinity = 0u32;
    if cloaked != 0 || (GetWindowDisplayAffinity(window, &mut affinity) != 0 && affinity != 0) { return 1; }
    let mut rect: RECT = std::mem::zeroed();
    if DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS as u32, (&mut rect as *mut RECT).cast(), std::mem::size_of::<RECT>() as u32) < 0
        && GetWindowRect(window, &mut rect) == 0 { return 1; }
    if rect.right <= rect.left || rect.bottom <= rect.top { return 1; }
    let mut process = 0;
    GetWindowThreadProcessId(window, &mut process);
    if process == std::process::id() {
        return 1;
    }
    let mut title = [0u16; 256];
    let count = GetWindowTextW(window, title.as_mut_ptr(), title.len() as i32);
    let title = String::from_utf16_lossy(&title[..count.max(0) as usize]).trim().to_owned();
    if !title.is_empty() {
        let mut class = [0u16; 256];
        let count = GetClassNameW(window, class.as_mut_ptr(), class.len() as i32);
        let class = String::from_utf16_lossy(&class[..count.max(0) as usize]);
        let application = application_name(process);
        if shell_surface(&class, application.as_deref()) { return 1; }
        let handle = window as usize;
        if sources.iter().any(|source| source.handle == handle) { return 1; }
        sources.push(Source { id: format!("w{handle:x}-{process}"), kind: "window", handle,
            title, application, primary: false });
    }
    1
}

unsafe extern "system" fn monitor_target(monitor: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> BOOL {
    let sources = &mut *(data as *mut Vec<Source>);
    let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..std::mem::zeroed() };
    if GetMonitorInfoW(monitor, &mut info) != 0 {
        let handle = monitor as usize;
        let rect = info.rcMonitor;
        sources.push(Source { id: format!("m{handle:x}"), kind: "monitor", handle, application: None, primary: info.dwFlags & 1 != 0,
            title: format!("{} · {} × {}", sources.len() + 1, rect.right - rect.left, rect.bottom - rect.top) });
    }
    1
}

fn enumerate(kind: Option<&str>) -> Vec<Source> {
    let mut sources = Vec::new();
    let data = &mut sources as *mut Vec<Source> as LPARAM;
    unsafe {
        if kind != Some("window") { EnumDisplayMonitors(std::ptr::null_mut(), std::ptr::null(), Some(monitor_target), data); }
        if kind != Some("monitor") { EnumWindows(Some(window_target), data); }
    }
    sources
}

pub(crate) fn monitor_bounds(id: &str) -> Option<RECT> {
    let matching = enumerate(Some("monitor")).into_iter().find(|item| item.id == id)?;
    unsafe {
        let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..std::mem::zeroed() };
        (GetMonitorInfoW(matching.handle as HMONITOR, &mut info) != 0).then_some(info.rcMonitor)
    }
}

#[tauri::command]
pub async fn recording_sources(window: WebviewWindow, backend: State<'_, Backend>, kind: Option<String>) -> Result<Option<Vec<Source>>, String> {
    if window.label() != "main" { return Err("invalid_request".into()); }
    if kind.as_deref().is_some_and(|kind| !matches!(kind, "monitor" | "window")) { return Err("invalid_request".into()); }
    let connection = backend.connection()?;
    tauri::async_runtime::spawn_blocking(move || {
        let available = api(connection, Method::GET, "recording/native-screen".into(), vec![], json!(null), 10)?;
        Ok(available.as_bool().unwrap_or(false).then(|| enumerate(kind.as_deref())))
    }).await.map_err(|_| "backend_unavailable")?
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action { Prepare, Start, Pause, Stop, Sync, Status, Layout }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    project: String,
    capture: String,
    action: Action,
    source: Option<String>,
    audio: bool,
    system: bool,
    position: String,
    size: String,
    layout: Option<Vec<[u32; 4]>>,
}

#[tauri::command]
pub async fn recording_native(window: WebviewWindow, backend: State<'_, Backend>, request: Request) -> Result<bool, String> {
    if window.label() != "main" { return Err("invalid_request".into()); }
    let project = project_route(&request.project)?;
    project_route(&request.capture)?;
    let connection = backend.connection()?;
    tauri::async_runtime::spawn_blocking(move || {
        let action = match request.action { Action::Prepare => "prepare", Action::Start => "start", Action::Pause => "pause",
            Action::Stop => "stop", Action::Sync => "sync", Action::Status => "status", Action::Layout => "layout" };
        let target = if let Some(id) = request.source.as_deref().filter(|_| matches!(action, "prepare" | "start")) {
            let kind = if id.starts_with('m') { "monitor" } else { "window" };
            Some(enumerate(Some(kind)).into_iter().find(|item| item.id == id).ok_or("capture_ended")?)
        } else { None };
        let answer = api(connection, Method::POST, format!("{project}/captures/{}/native-screen", request.capture), vec![],
                         json!({"action":action,"source":target.as_ref().map(|item|item.handle),
                         "kind":target.as_ref().map(|item|item.kind),"audio":request.audio,"system":request.system,
                         "position":request.position,"size":request.size,"layout":request.layout.unwrap_or_default()}), 25)?;
        answer.as_bool().ok_or_else(|| "invalid_response".into())
    }).await.map_err(|_| "backend_unavailable")?
}
