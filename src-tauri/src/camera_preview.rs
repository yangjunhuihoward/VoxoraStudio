use crate::native_capture::monitor_bounds;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::{CreateRoundRectRgn, DeleteObject, SetWindowRgn},
    UI::WindowsAndMessaging::*,
};

const LABEL: &str = "camera-preview";
const SCALE: f64 = 10000.0;
type Sample = [u32; 4];

#[derive(Default)]
pub struct Preview(Mutex<Option<Session>>);

struct Session {
    token: String,
    chinese: bool,
    bounds: RECT,
    aspect: f64,
    rect: RECT,
    saved_size: Option<RECT>,
    drag: Option<(POINT, RECT, i8, i8)>,
    elapsed: Duration,
    started: Option<Instant>,
    journal: Vec<Sample>,
    active: bool,
    ready: bool,
    hidden: bool,
}

fn preference() -> Option<PathBuf> {
    Some(
        PathBuf::from(std::env::var_os("LOCALAPPDATA")?)
            .join("Voxora Studio Release/settings/camera-preview.json"),
    )
}

impl Session {
    fn dimensions(&self) -> (i32, i32) {
        (
            self.bounds.right - self.bounds.left,
            self.bounds.bottom - self.bounds.top,
        )
    }

    fn size(&self, width: i32) -> (i32, i32) {
        let (screen_w, screen_h) = self.dimensions();
        let max = (screen_w * 55 / 100)
            .min((f64::from(screen_h) * self.aspect) as i32)
            .max(2);
        let min = (screen_w / 10).max(80).min(max);
        let w = width.clamp(min, max);
        (w, (f64::from(w) / self.aspect).round().max(1.0) as i32)
    }

    fn frame(&self, left: i32, top: i32, width: i32) -> RECT {
        let (w, h) = self.size(width);
        let x = left.clamp(
            self.bounds.left,
            (self.bounds.right - w).max(self.bounds.left),
        );
        let y = top.clamp(
            self.bounds.top,
            (self.bounds.bottom - h).max(self.bounds.top),
        );
        RECT {
            left: x,
            top: y,
            right: x + w,
            bottom: y + h,
        }
    }

    fn geometry(&self) -> [u32; 3] {
        let (w, h) = self.dimensions();
        let ratio = |px, extent| (f64::from(px) * SCALE / f64::from(extent)).round() as u32;
        [
            ratio(self.rect.left - self.bounds.left, w),
            ratio(self.rect.top - self.bounds.top, h),
            ratio(self.rect.right - self.rect.left, w),
        ]
    }

    fn save(&self) {
        if let Some(path) = preference() {
            if let Some(parent) = path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let _ = fs::write(
                path,
                serde_json::to_vec(&self.geometry()).unwrap_or_default(),
            );
        }
    }

    fn stamp(&self) -> Duration {
        self.elapsed
            + self
                .started
                .map(|start| start.elapsed())
                .unwrap_or_default()
    }

    fn mark(&mut self) {
        if !self.active {
            return;
        }
        let ms = (self.stamp().as_millis().min(86400000) as u32 / 33) * 33;
        let [x, y, w] = self.geometry();
        let sample = [ms, x, y, w.clamp(500, 6500)];
        if self
            .journal
            .last()
            .is_some_and(|last| last[1..] == sample[1..])
        {
            return;
        }
        if self.journal.last().is_some_and(|last| last[0] == ms) {
            if let Some(last) = self.journal.last_mut() {
                *last = sample;
            }
        } else if self.journal.len() < 36000 {
            self.journal.push(sample);
        }
    }

    fn place(&mut self, window: &WebviewWindow, rect: RECT) -> Result<(), String> {
        let handle = window.hwnd().map_err(|_| "camera_preview_unavailable")?.0 as HWND;
        if unsafe {
            SetWindowPos(
                handle,
                HWND_TOPMOST,
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
                SWP_NOACTIVATE,
            )
        } == 0
        {
            return Err("camera_preview_unavailable".into());
        }
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        let diameter = (f64::from(width) * 0.05).round().max(2.0) as i32;
        unsafe {
            let region = CreateRoundRectRgn(0, 0, width + 1, height + 1, diameter, diameter);
            if !region.is_null() && SetWindowRgn(handle, region, 1) == 0 {
                DeleteObject(region);
            }
        }
        self.rect = rect;
        self.mark();
        Ok(())
    }

    fn visibility(&self, window: &WebviewWindow) {
        if let Ok(handle) = window.hwnd() {
            unsafe {
                ShowWindow(
                    handle.0 as HWND,
                    if self.active && self.ready && !self.hidden {
                        SW_SHOWNOACTIVATE
                    } else {
                        SW_HIDE
                    },
                );
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Open {
        monitor: String,
        aspect: f64,
        token: String,
        chinese: bool,
    },
    Info,
    Ready,
    Begin,
    Pause,
    Status,
    Finish,
    Hide,
    DragStart {
        horizontal: i8,
        vertical: i8,
    },
    Drag,
    DragEnd,
    Resize {
        direction: i8,
    },
    Enlarge,
}

fn cursor() -> POINT {
    let mut point = POINT { x: 0, y: 0 };
    unsafe {
        GetCursorPos(&mut point);
    }
    point
}

#[tauri::command]
pub async fn camera_preview(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, Preview>,
    request: Request,
) -> Result<Value, String> {
    let main = matches!(
        request,
        Request::Open { .. } | Request::Begin | Request::Pause | Request::Status | Request::Finish
    );
    if window.label() != if main { "main" } else { LABEL } {
        return Err("invalid_request".into());
    }

    if let Request::Open {
        monitor,
        aspect,
        token,
        chinese,
    } = request
    {
        if token.len() != 36
            || !token.bytes().all(|ch| ch.is_ascii_hexdigit() || ch == b'-')
            || !(0.25..=5.0).contains(&aspect)
            || app.get_webview_window(LABEL).is_some()
        {
            return Err("invalid_request".into());
        }
        let bounds = monitor_bounds(&monitor).ok_or("camera_preview_unavailable")?;
        let mut session = Session {
            token,
            chinese,
            bounds,
            aspect,
            rect: bounds,
            saved_size: None,
            drag: None,
            elapsed: Duration::ZERO,
            started: None,
            journal: vec![],
            active: false,
            ready: false,
            hidden: false,
        };
        let (sw, sh) = session.dimensions();
        let (dw, dh) = session.size(sw / 4);
        session.rect = if let Some([x, y, w]) = preference()
            .filter(|p| fs::metadata(p).is_ok_and(|m| m.len() < 128))
            .and_then(|p| fs::read(p).ok())
            .and_then(|bytes| serde_json::from_slice::<[u32; 3]>(&bytes).ok())
        {
            session.frame(
                bounds.left + (f64::from(x.min(10000)) * f64::from(sw) / SCALE) as i32,
                bounds.top + (f64::from(y.min(10000)) * f64::from(sh) / SCALE) as i32,
                (f64::from(w.min(6500)) * f64::from(sw) / SCALE) as i32,
            )
        } else {
            session.frame(bounds.right - dw - 18, bounds.bottom - dh - 18, dw)
        };
        let rect = session.rect;
        *state.0.lock().map_err(|_| "camera_preview_unavailable")? = Some(session);
        let origin = window
            .url()
            .map_err(|_| "camera_preview_unavailable")?
            .origin();
        let popup = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html".into()))
            .title("Voxora Studio Camera")
            .visible(false)
            .decorations(false)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .use_https_scheme(true)
            .on_navigation(move |url| url.origin() == origin)
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .build();
        if let Ok(popup) = popup {
            let protected = popup.hwnd().ok().is_some_and(|hwnd| unsafe {
                let mut affinity = 0;
                let hwnd = hwnd.0 as HWND;
                SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) != 0
                    && GetWindowDisplayAffinity(hwnd, &mut affinity) != 0
                    && affinity == WDA_EXCLUDEFROMCAPTURE
            });
            let placed = protected
                && state.0.lock().is_ok_and(|mut guard| {
                    guard
                        .as_mut()
                        .is_some_and(|session| session.place(&popup, rect).is_ok())
                });
            if placed {
                let popup_state = app.clone();
                let handle = popup.clone();
                popup.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let preview = popup_state.state::<Preview>();
                        if let Ok(mut guard) = preview.0.lock() {
                            if let Some(session) = guard.as_mut() {
                                session.hidden = true;
                                session.visibility(&handle);
                            }
                        };
                    }
                });
                return Ok(json!(true));
            }
            let _ = popup.destroy();
        }
        *state.0.lock().map_err(|_| "camera_preview_unavailable")? = None;
        return Ok(json!(false));
    }
    if matches!(request, Request::Finish) {
        let session = state
            .0
            .lock()
            .map_err(|_| "camera_preview_unavailable")?
            .take();
        if let Some(popup) = app.get_webview_window(LABEL) {
            let _ = popup.destroy();
        }
        return Ok(json!(session
            .map(|item| {
                item.save();
                item.journal
            })
            .unwrap_or_default()));
    }
    let mut guard = state.0.lock().map_err(|_| "camera_preview_unavailable")?;
    let session = guard.as_mut().ok_or("camera_preview_unavailable")?;
    let popup = app
        .get_webview_window(LABEL)
        .ok_or("camera_preview_unavailable")?;
    match request {
        Request::Info => return Ok(json!({"token":session.token,"chinese":session.chinese})),
        Request::Status => return Ok(json!(session.ready)),
        Request::Ready => {
            session.ready = true;
            session.visibility(&popup);
        }
        Request::Begin => {
            session.active = true;
            session.mark();
            session.started = Some(Instant::now());
            session.visibility(&popup);
        }
        Request::Pause => {
            session.elapsed = session.stamp();
            session.started = None;
        }
        Request::Hide => {
            session.hidden = true;
            session.visibility(&popup);
        }
        Request::DragStart {
            horizontal,
            vertical,
        } => {
            if !(-1..=1).contains(&horizontal) || !(-1..=1).contains(&vertical) {
                return Err("invalid_request".into());
            }
            session.drag = Some((cursor(), session.rect, horizontal, vertical));
        }
        Request::Drag | Request::DragEnd => {
            if let Some((start, old, horizontal, vertical)) = session.drag {
                let current = cursor();
                let (dx, dy) = (current.x - start.x, current.y - start.y);
                let width = old.right - old.left;
                let rect = if horizontal == 0 && vertical == 0 {
                    session.frame(old.left + dx, old.top + dy, width)
                } else {
                    let xchange = dx * i32::from(horizontal);
                    let ychange =
                        (f64::from(dy * i32::from(vertical)) * session.aspect).round() as i32;
                    let requested = width
                        + if xchange.abs() >= ychange.abs() {
                            xchange
                        } else {
                            ychange
                        };
                    let available_w = if horizontal < 0 {
                        old.right - session.bounds.left
                    } else {
                        session.bounds.right - old.left
                    };
                    let available_h = if vertical < 0 {
                        old.bottom - session.bounds.top
                    } else {
                        session.bounds.bottom - old.top
                    };
                    let (w, h) = session.size(
                        requested
                            .min(available_w)
                            .min((f64::from(available_h) * session.aspect) as i32),
                    );
                    session.frame(
                        if horizontal < 0 {
                            old.right - w
                        } else {
                            old.left
                        },
                        if vertical < 0 {
                            old.bottom - h
                        } else {
                            old.top
                        },
                        w,
                    )
                };
                session.place(&popup, rect)?;
                if matches!(request, Request::DragEnd) {
                    session.drag = None;
                    session.save();
                }
            }
        }
        Request::Resize { direction } => {
            let old = session.rect;
            let width = old.right - old.left;
            let rect = session.frame(
                old.left,
                old.top,
                ((f64::from(width)) * if direction > 0 { 1.12 } else { 1.0 / 1.12 }).round() as i32,
            );
            session.place(&popup, rect)?;
            session.save();
        }
        Request::Enlarge => {
            let old = session.rect;
            let rect = if let Some(saved) = session.saved_size.take() {
                saved
            } else {
                session.saved_size = Some(old);
                session.frame(old.left, old.top, session.dimensions().0 / 2)
            };
            session.place(&popup, rect)?;
            session.save();
        }
        _ => (),
    }
    Ok(json!(true))
}

pub fn can_show(app: &AppHandle) -> bool {
    app.state::<Preview>().0.lock().is_ok_and(|state| {
        state
            .as_ref()
            .is_some_and(|preview| preview.active && preview.hidden)
    })
}

pub fn show(app: &AppHandle) {
    let state = app.state::<Preview>();
    if let (Ok(mut guard), Some(popup)) = (state.0.lock(), app.get_webview_window(LABEL)) {
        if let Some(session) = guard.as_mut() {
            session.hidden = false;
            session.visibility(&popup);
        }
    };
}
