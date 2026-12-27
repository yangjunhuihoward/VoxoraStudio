mod backend;
mod export;
mod persistence;
mod recording_permissions;
mod camera_preview;
mod native_capture;
mod recording_controls;
mod recording_bar;
use tauri::{webview::NewWindowResponse, Manager, WebviewWindowBuilder};

pub fn run() {
    let Some(_desktop_instance) = backend::DesktopInstance::acquire()
        .expect("Voxora Studio could not acquire its desktop session lock")
    else {
        return;
    };
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            backend::backend_snapshot,
            persistence::project_operation,
            persistence::project_pick_media,
            persistence::project_waveform,
            export::export_action,
            recording_permissions::recording_permission,
            camera_preview::camera_preview,
            native_capture::recording_sources,
            native_capture::recording_native,
            recording_controls::recording_controls,
            persistence::project_protect_draft
        ])
        .register_asynchronous_uri_scheme_protocol("voxora-media", persistence::media_protocol)
        .setup(|app| {
            app.manage(backend::Backend::start(app.path().resource_dir()?));
            app.manage(recording_controls::Controls::default());
            app.manage(camera_preview::Preview::default());
            let config = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == "main")
                .ok_or("Voxora Studio's main window configuration is missing")?;

            let allowed_origin = if cfg!(dev) {
                app.config()
                    .build
                    .dev_url
                    .as_ref()
                    .ok_or("Voxora Studio's development URL is missing")?
                    .origin()
                    .ascii_serialization()
            } else {
                "https://tauri.localhost".to_owned()
            };

            app.manage(recording_permissions::RecordingOrigin(
                allowed_origin.clone(),
            ));
            let window = WebviewWindowBuilder::from_config(app, config)?
                .on_navigation(move |url| url.origin().ascii_serialization() == allowed_origin)
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            let close_window = window.clone();
            recording_controls::install(app.handle().clone());
            window.on_window_event(move |event| {
                if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) = event {
                    if let [path] = paths.as_slice() {
                        if let (Some(file), Ok(mut pending)) = (path.to_str(), persistence::VIDEO_DROP.lock()) {
                            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
                            let id = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                            *pending = Some((id, std::time::Instant::now(), file.to_owned()));
                            let _ = close_window.eval(format!("window.dispatchEvent(new CustomEvent('voxora-video-drop',{{detail:[{id},{},{}]}}))", position.x, position.y));
                        }
                    }
                }
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    if close_window.state::<backend::Backend>().draft_protected() {
                        let _ = close_window
                            .eval("window.dispatchEvent(new Event('voxora-close-request'));");
                    } else {
                        // Run application shutdown while the main WebView still exists.
                        // Closing only the HWND can leave the runtime and sidecar alive.
                        close_window.app_handle().exit(0);
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Voxora Studio desktop runtime failed")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<backend::Backend>().stop();
            }
        });
}
