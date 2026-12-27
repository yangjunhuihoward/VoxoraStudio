use std::{fs, path::{Path, PathBuf}};
use windows_sys::{core::w, Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::*,
    UI::{Controls::DRAWITEMSTRUCT, HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
}};

const WIDTH: i32 = 145;
const HEIGHT: i32 = 30;
const HANDLE: i32 = 19;
const SKY: u32 = 0xF9CA90;
const BLUE: u32 = 0x603B16;
const RED: u32 = 0x3834D1;

pub fn position_file() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("Voxora Studio Release")
        .join("settings").join("recording-bar-position.json"))
}

pub unsafe fn pixels(window: HWND, value: i32) -> i32 {
    let dpi = GetDpiForWindow(window);
    value.signum() * ((value.abs() * if dpi == 0 { 96 } else { dpi as i32 } + 48) / 96)
}

pub unsafe fn place(window: HWND, file: Option<&Path>) {
    let saved = file.filter(|path| fs::metadata(path).is_ok_and(|entry| entry.len() < 128))
        .and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice::<[i32; 2]>(&bytes).ok());
    if let Some([x, y]) = saved {
        SetWindowPos(window, HWND_TOPMOST, x, y, pixels(window, WIDTH), pixels(window, HEIGHT), SWP_NOACTIVATE);
    }
    constrain(window, saved.is_none());
}

pub unsafe fn constrain(window: HWND, default_position: bool) {
    let width = pixels(window, WIDTH);
    let height = pixels(window, HEIGHT);
    let mut rect: RECT = std::mem::zeroed();
    GetWindowRect(window, &mut rect);
    let monitor = if default_position {
        MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY)
    } else {
        MonitorFromRect(&rect, MONITOR_DEFAULTTONEAREST)
    };
    let mut info: MONITORINFO = std::mem::zeroed();
    info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
    if GetMonitorInfoW(monitor, &mut info) == 0 { return; }
    let work = info.rcWork;
    let right = (work.right - width).max(work.left);
    let bottom = (work.bottom - height).max(work.top);
    let (x, y) = if default_position {
        let gap = pixels(window, 12);
        ((right - gap).max(work.left), (work.top + gap).min(bottom))
    } else {
        (rect.left.clamp(work.left, right), rect.top.clamp(work.top, bottom))
    };
    SetWindowPos(window, HWND_TOPMOST, x, y, width, height, SWP_NOACTIVATE);
}

pub unsafe fn save_position(window: HWND, file: Option<&Path>) {
    let Some(file) = file else { return; };
    let mut rect: RECT = std::mem::zeroed();
    if GetWindowRect(window, &mut rect) != 0 {
        let _ = fs::write(file, format!("[{},{}]", rect.left, rect.top));
    }
}

pub unsafe fn layout(window: HWND, pause: HWND, stop: HWND) {
    let height = pixels(window, HEIGHT);
    let region = CreateRoundRectRgn(0, 0, pixels(window, WIDTH) + 1, height + 1, height, height);
    if SetWindowRgn(window, region, 1) == 0 {
        DeleteObject(region);
    }
    for (control, left, right) in [(pause, 96, 120), (stop, 120, 141)] {
        MoveWindow(control, pixels(window, left), pixels(window, 4),
            pixels(window, right) - pixels(window, left), pixels(window, 22), 1);
    }
}

pub unsafe fn hit(window: HWND, detail: isize) -> isize {
    let mut point = POINT { x: (detail & 0xffff) as i16 as i32, y: ((detail >> 16) & 0xffff) as i16 as i32 };
    ScreenToClient(window, &mut point);
    if point.x < pixels(window, HANDLE) { HTCAPTION as isize } else { HTCLIENT as isize }
}

unsafe fn fill(dc: HDC, rect: RECT, color: u32) {
    let brush = CreateSolidBrush(color);
    FillRect(dc, &rect, brush);
    DeleteObject(brush);
}

unsafe fn dot(dc: HDC, rect: RECT, color: u32) {
    let brush = CreateSolidBrush(color);
    let previous = SelectObject(dc, brush);
    let pen = SelectObject(dc, GetStockObject(NULL_PEN));
    Ellipse(dc, rect.left, rect.top, rect.right, rect.bottom);
    SelectObject(dc, pen);
    SelectObject(dc, previous);
    DeleteObject(brush);
}

pub unsafe fn paint(window: HWND, elapsed: u64) {
    let mut paint: PAINTSTRUCT = std::mem::zeroed();
    let dc = BeginPaint(window, &mut paint);
    let p = |n| pixels(window, n);
    let rect = |left, top, right, bottom| RECT { left: p(left), top: p(top), right: p(right), bottom: p(bottom) };
    fill(dc, rect(0, 0, WIDTH, HEIGHT), SKY);
    for x in [8, 12] { for y in [10, 14, 18] { dot(dc, rect(x, y, x + 2, y + 2), BLUE); } }
    dot(dc, rect(22, 11, 30, 19), RED);
    let font = CreateFontW(-p(12), 0, 0, 0, FW_SEMIBOLD as i32, 0, 0, 0, DEFAULT_CHARSET.into(),
        OUT_DEFAULT_PRECIS.into(), CLIP_DEFAULT_PRECIS.into(), CLEARTYPE_QUALITY.into(), 0, w!("Segoe UI Variable"));
    let previous = SelectObject(dc, font);
    SetBkMode(dc, TRANSPARENT as i32);
    SetTextColor(dc, BLUE);
    let time: Vec<u16> = format!("{:02}:{:02}:{:02}", elapsed / 3600, elapsed / 60 % 60, elapsed % 60).encode_utf16().collect();
    DrawTextW(dc, time.as_ptr(), time.len() as i32, &mut rect(33, 0, 96, HEIGHT), DT_SINGLELINE | DT_VCENTER | DT_LEFT);
    SelectObject(dc, previous);
    DeleteObject(font);
    EndPaint(window, &paint);
}

pub unsafe fn button(window: HWND, item: &DRAWITEMSTRUCT, paused: bool, stop: bool) {
    let dc = item.hDC;
    let rect = item.rcItem;
    fill(dc, rect, SKY);
    let p = |n| pixels(window, n);
    let x = (rect.left + rect.right) / 2;
    let y = (rect.top + rect.bottom) / 2;
    let shape = |left, top, right, bottom| RECT { left: x + p(left), top: y + p(top), right: x + p(right), bottom: y + p(bottom) };
    if stop {
        fill(dc, shape(-5, -5, 5, 5), RED);
    } else if !paused {
        fill(dc, shape(-4, -5, -1, 5), BLUE);
        fill(dc, shape(1, -5, 4, 5), BLUE);
    } else {
        let brush = CreateSolidBrush(BLUE);
        let old = SelectObject(dc, brush);
        let pen = SelectObject(dc, GetStockObject(NULL_PEN));
        let points = [POINT { x: x - p(4), y: y - p(5) }, POINT { x: x + p(5), y },
            POINT { x: x - p(4), y: y + p(5) }];
        Polygon(dc, points.as_ptr(), points.len() as i32);
        SelectObject(dc, pen);
        SelectObject(dc, old);
        DeleteObject(brush);
    }
}
