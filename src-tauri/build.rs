fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "backend_snapshot",
            "project_operation",
            "project_pick_media",
            "project_waveform",
            "export_action",
            "project_protect_draft",
            "recording_permission",
            "recording_sources",
            "recording_native",
            "recording_controls",
            "camera_preview",
        ]),
    ))
    .expect("desktop build configuration");
}
