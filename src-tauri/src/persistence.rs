use crate::backend::Backend;
use reqwest::{blocking::Client, Method};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{io::Read, sync::Mutex, time::Duration};
use tauri::{http, Manager, State, WebviewWindow};
use windows_sys::Win32::UI::Controls::Dialogs::*;

const LIMIT: usize = 8 * 1024 * 1024;

#[derive(Clone)]
pub struct Connection {
    pub port: u16,
    pub token: String,
}

pub type Session = Mutex<Option<Connection>>;

fn invalid() -> String {
    "invalid_request".into()
}

fn id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, ch)| {
            if [8, 13, 18, 23].contains(&index) {
                ch == b'-'
            } else {
                ch.is_ascii_hexdigit()
            }
        })
}

fn client(seconds: u64) -> Result<Client, String> {
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(seconds))
        .build()
        .map_err(|_| "backend_unavailable".into())
}

fn endpoint(connection: &Connection, route: &str) -> String {
    format!("http://127.0.0.1:{}/api/v1/{route}", connection.port)
}

pub(crate) fn api(
    connection: Connection,
    method: Method,
    route: String,
    query: Vec<(&'static str, String)>,
    payload: Value,
    timeout: u64,
) -> Result<Value, String> {
    let body = serde_json::to_vec(&payload).map_err(|_| invalid())?;
    if body.len() > LIMIT {
        return Err("payload_too_large".into());
    }
    let mut url = reqwest::Url::parse(&endpoint(&connection, &route)).map_err(|_| invalid())?;
    if !query.is_empty() {
        url.query_pairs_mut().extend_pairs(query);
    }
    let mut request = client(timeout)?
        .request(method.clone(), url)
        .bearer_auth(connection.token);
    if method != Method::GET {
        request = request
            .header("Content-Type", "application/json")
            .body(body);
    }
    let response = request.send().map_err(|_| "backend_unavailable")?;
    let status = response.status();
    let mut bytes = Vec::new();
    // JSON envelopes add metadata to the bounded draft.
    response
        .take((2 * LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "invalid_response")?;
    if bytes.len() > 2 * LIMIT {
        return Err("payload_too_large".into());
    }
    let decoded: Value = serde_json::from_slice(&bytes).map_err(|_| "invalid_response")?;
    if !status.is_success() {
        return Err(decoded["error"]["code"]
            .as_str()
            .filter(|code| {
                code.len() < 80
                    && code
                        .bytes()
                        .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
            })
            .unwrap_or("invalid_response")
            .to_owned());
    }
    decoded
        .get("data")
        .cloned()
        .ok_or_else(|| "invalid_response".into())
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Operation {
    ActivateWorkspace { slot: String },
    SessionDocument { payload: Value },
    Projects {
        query: String,
        sort: String,
        recent: bool,
        offset: u32,
        working: Option<bool>,
    },
    Create {
        payload: Value,
    },
    Open {
        project: String,
    },
    ProductionReload {
        project: String,
    },
    Save {
        project: String,
        payload: Value,
    },
    Rename {
        project: String,
        payload: Value,
    },
    Duplicate {
        project: String,
        payload: Value,
    },
    Delete {
        project: String,
        payload: Value,
    },
    Media {
        project: String,
    },
    RemoveMedia {
        project: String,
        asset: String,
    },
    Revisions {
        project: String,
        offset: u32,
    },
    Revision {
        project: String,
        revision: String,
        offset: u32,
    },
    Tasks {
        project: Option<String>,
        status: Option<String>,
        offset: u32,
    },
    TaskHistory {
        task: String,
        offset: u32,
    },
    CancelTask {
        task: String,
    },
    RetryTask {
        task: String,
    },
    ProductionStatus,
    ProductionCatalogSearch { search: String, category: String },
    ModelLicense { model: String, revision: String },
    AcceptModelLicense { model: String, revision: String, notice_version: String },
    DubOptions { project: String, profile: Option<String> },
    DubAlign { project: String, payload: Value },
    DubPeaks { project: String, asset: String, start: u32, span: u32 },
    VideoInfo { project: String, asset: String },
    VideoTracks { project: String, asset: String },
    VideoCaptions { project: String, asset: String },
    ProductionCredential {
        payload: Value,
    },
    ProductionCredentialVerify,
    ProductionCloudCatalog { provider: String },
    ProductionCloudRegister { provider: String, payload: Value },
    ProductionInstall {
        payload: Value,
    },
    ProductionModelMaintenance {
        payload: Value,
    },
    ProductionPackageState {
        payload: Value,
    },
    ProductionModelRemovalInfo {
        payload: Value,
    },
    ProductionOpenaiModel {
        payload: Value,
    },
    ProductionJob {
        project: String,
        payload: Value,
    },
    RecoverDirectorProposal {
        project: String,
        payload: Value,
    },
    Captures {
        project: String,
    },
    BeginCapture {
        project: String,
        mime: String,
    },
    CaptureChunk {
        project: String,
        capture: String,
        offset: u64,
        data: String,
    },
    FinishCapture {
        project: String,
        capture: String,
        #[serde(default)]
        canonical: bool,
        #[serde(default)]
        expect_audio: bool,
    },
    TransferCapture {
        project: String,
        source: String,
        capture: String,
        media_type: String,
    },
    DiscardCapture {
        project: String,
        capture: String,
    },
    Voices,
    VoiceProfiles,
    VerifiedVoiceProfiles,
    VoiceLocation,
    ValidateVoiceLocation { path: String },
    SavePortableVoice { payload: Value },
    VoiceAudio { project: String, asset: String },
    PrepareVoiceAudio { project: String, asset: String },
    TrimVoiceAudio { project: String, asset: String, payload: Value },
    OpenVoiceEdit { project: String, profile: String },
    UpdateVoiceReference { profile: String, payload: Value },
    SaveVoice {
        payload: Value,
    },
    ConfigureVoice {
        profile: String,
        payload: Value,
    },
    RenameVoice {
        profile: String,
        name: String,
    },
    RemoveVoice {
        profile: String,
    },
    Exports {
        project: String,
    },
}

type Route = (Method, String, Vec<(&'static str, String)>, Value);

pub(crate) fn project_route(project: &str) -> Result<String, String> {
    if !id(project) {
        return Err(invalid());
    }
    Ok(format!("projects/{project}"))
}

fn capture_route(project: &str, capture: &str) -> Result<String, String> {
    if !id(capture) {
        return Err(invalid());
    }
    Ok(format!("{}/captures/{capture}", project_route(project)?))
}

fn voice_route(profile: &str) -> Result<String, String> {
    if !id(profile) {
        return Err(invalid());
    }
    Ok(format!("voices/{profile}"))
}

fn media_route(project: &str, asset: &str) -> Result<String, String> {
    if !id(asset) {
        return Err(invalid());
    }
    Ok(format!("{}/media/{asset}", project_route(project)?))
}

fn task_route(task: &str) -> Result<String, String> {
    if !id(task) {
        return Err(invalid());
    }
    Ok(format!("tasks/{task}"))
}

fn license_route(model: &str) -> Result<String, String> {
    if !(1..=96).contains(&model.len()) || !model.as_bytes()[0].is_ascii_alphanumeric()
        || !model.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte)) {
        return Err(invalid());
    }
    Ok(format!("licenses/{model}"))
}

fn cloud_route(provider: &str, operation: &str) -> Result<String, String> {
    if !(1..=96).contains(&provider.len()) || !provider.as_bytes()[0].is_ascii_alphanumeric()
        || !provider.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte)) {
        return Err(invalid());
    }
    Ok(format!("production/cloud/{provider}/{operation}"))
}

impl Operation {
    fn route(self) -> Result<Route, String> {
        use Operation::*;
        let empty = Value::Null;
        let mut query = vec![];
        let (method, route, payload) = match self {
            ActivateWorkspace { slot } => (Method::POST, "projects/workspace".into(), json!({"slot":slot})),
            SessionDocument { payload } => (Method::POST, "projects/session-document".into(), payload),
            Projects {
                query: search,
                sort,
                recent,
                offset,
                working,
            } => {
                if search.len() > 640 || sort.len() > 16 {
                    return Err(invalid());
                }
                query = vec![
                    ("q", search),
                    ("sort", sort),
                    ("recent", recent.to_string()),
                    ("offset", offset.to_string()),
                    ("working", working.unwrap_or(false).to_string()),
                ];
                (Method::GET, "projects".into(), empty)
            }
            Create { payload } => (Method::POST, "projects".into(), payload),
            Open { project } => (
                Method::POST,
                format!("{}/open", project_route(&project)?),
                empty,
            ),
            ProductionReload { project } => (Method::GET, project_route(&project)?, empty),
            Save { project, payload } => (Method::PUT, project_route(&project)?, payload),
            Rename { project, payload } => (Method::PATCH, project_route(&project)?, payload),
            Duplicate { project, payload } => (
                Method::POST,
                format!("{}/duplicate", project_route(&project)?),
                payload,
            ),
            Delete { project, payload } => (Method::DELETE, project_route(&project)?, payload),
            Media { project } => (
                Method::GET,
                format!("{}/media", project_route(&project)?),
                empty,
            ),
            RemoveMedia { project, asset } => {
                (Method::DELETE, media_route(&project, &asset)?, empty)
            }
            Revisions { project, offset } => {
                query.push(("offset", offset.to_string()));
                (
                    Method::GET,
                    format!("{}/revisions", project_route(&project)?),
                    empty,
                )
            }
            Revision {
                project,
                revision,
                offset,
            } => {
                if !id(&revision) {
                    return Err(invalid());
                }
                query.push(("offset", offset.to_string()));
                (
                    Method::GET,
                    format!("{}/revisions/{revision}", project_route(&project)?),
                    empty,
                )
            }
            Tasks {
                project,
                status,
                offset,
            } => {
                if let Some(project) = project {
                    if !id(&project) {
                        return Err(invalid());
                    }
                    query.push(("project_id", project));
                }
                if let Some(status) = status {
                    if status.len() > 16 {
                        return Err(invalid());
                    }
                    query.push(("state", status));
                }
                query.push(("offset", offset.to_string()));
                (Method::GET, "tasks".into(), empty)
            }
            TaskHistory { task, offset } => {
                query.push(("offset", offset.to_string()));
                (Method::GET, task_route(&task)?, empty)
            }
            CancelTask { task } => (
                Method::POST,
                format!("{}/cancel", task_route(&task)?),
                empty,
            ),
            RetryTask { task } => (Method::POST, format!("{}/retry", task_route(&task)?), empty),
            ProductionStatus => (Method::GET, "production".into(), empty),
            ProductionCatalogSearch { search, category } => {
                query.push(("search", search));
                query.push(("category", category));
                (Method::GET, "production/catalog/search".into(), empty)
            }
            ModelLicense { model, revision } => {
                query.push(("revision", revision));
                (Method::GET, license_route(&model)?, empty)
            }
            AcceptModelLicense { model, revision, notice_version } => (
                Method::PUT, license_route(&model)?,
                json!({"revision": revision, "notice_version": notice_version, "accepted": true}),
            ),
            DubOptions { project, profile } => {
                if let Some(value) = profile {
                    if !id(&value) {
                        return Err("invalid_input".into());
                    }
                    query.push(("profile", value));
                }
                (Method::GET, format!("{}/dub-options", project_route(&project)?), empty)
            }
            DubAlign { project, payload } => (Method::POST, format!("{}/dub-align", project_route(&project)?), payload),
            DubPeaks { project, asset, start, span } => (Method::GET,
                format!("{}/dub-peaks?start={start}&span={span}", media_route(&project, &asset)?), empty),
            VideoInfo { project, asset } => (Method::GET,
                format!("{}/video-info", media_route(&project, &asset)?), empty),
            VideoTracks { project, asset } => (Method::GET,
                format!("{}/video-tracks", media_route(&project, &asset)?), empty),
            VideoCaptions { project, asset } => (Method::GET,
                format!("{}/video-captions", media_route(&project, &asset)?), empty),
            ProductionCredential { payload } => {
                (Method::PUT, "production/credential".into(), payload)
            }
            ProductionCredentialVerify => (Method::POST, "production/credential/verify".into(), empty),
            ProductionCloudCatalog { provider } => (Method::POST, cloud_route(&provider, "catalog")?, empty),
            ProductionCloudRegister { provider, payload } => (Method::POST, cloud_route(&provider, "registrations")?, payload),
            ProductionInstall { payload } => (Method::POST, "production/install".into(), payload),
            ProductionModelMaintenance { payload } => (Method::POST, "production/models/maintenance".into(), payload),
            ProductionPackageState { payload } => (Method::POST, "production/packages/state".into(), payload),
            ProductionModelRemovalInfo { payload } => (Method::POST, "production/packages/removal-info".into(), payload),
            ProductionOpenaiModel { payload } => {
                (Method::POST, "production/openai-model".into(), payload)
            }
            ProductionJob { project, payload } => (
                Method::POST,
                format!("{}/production", project_route(&project)?),
                payload,
            ),
            RecoverDirectorProposal { project, payload } => (
                Method::POST,
                format!("{}/director-proposals/recover", project_route(&project)?),
                payload,
            ),
            Captures { project } => (
                Method::GET,
                format!("{}/captures", project_route(&project)?),
                empty,
            ),
            BeginCapture { project, mime } => (
                Method::POST,
                format!("{}/captures", project_route(&project)?),
                json!({"mime":mime}),
            ),
            CaptureChunk {
                project,
                capture,
                offset,
                data,
            } => {
                if data.len() > 699_052 {
                    return Err(invalid());
                }
                (
                    Method::PUT,
                    capture_route(&project, &capture)?,
                    json!({"offset":offset,"data":data}),
                )
            }
            FinishCapture { project, capture, canonical, expect_audio } => (
                Method::POST,
                format!("{}/finish", capture_route(&project, &capture)?),
                json!({"canonical": canonical, "expect_audio": expect_audio}),
            ),
            TransferCapture { project, source, capture, media_type } => (
                Method::POST,
                format!("{}/recording-transfer", project_route(&project)?),
                json!({"source": source, "capture": capture, "media_type": media_type}),
            ),
            DiscardCapture { project, capture } => {
                (Method::DELETE, capture_route(&project, &capture)?, empty)
            }
            Voices => (Method::GET, "voices".into(), empty),
            VoiceProfiles => (Method::GET, "voice-profiles".into(), empty),
            VerifiedVoiceProfiles => {
                query.push(("verified", "true".into()));
                (Method::GET, "voice-profiles".into(), empty)
            }
            VoiceLocation => (Method::GET, "voice-profiles/location".into(), empty),
            ValidateVoiceLocation { path } => (Method::POST, "voice-profiles/location".into(), json!({"path":path})),
            SavePortableVoice { payload } => (Method::POST, "voice-profiles".into(), payload),
            VoiceAudio { project, asset } => {
                if !id(&asset) {
                    return Err(invalid());
                }
                (Method::GET, format!("{}/voice-audio/{asset}", project_route(&project)?), empty)
            }
            PrepareVoiceAudio { project, asset } => {
                if !id(&asset) {
                    return Err(invalid());
                }
                (Method::POST, format!("{}/voice-audio/{asset}/prepare", project_route(&project)?), empty)
            }
            TrimVoiceAudio { project, asset, payload } => {
                if !id(&asset) {
                    return Err(invalid());
                }
                (Method::POST, format!("{}/voice-audio/{asset}/trim", project_route(&project)?), payload)
            }
            OpenVoiceEdit { project, profile } => {
                if !id(&profile) {
                    return Err(invalid());
                }
                (Method::POST, format!("{}/voice-profiles/{profile}/open", project_route(&project)?), empty)
            }
            UpdateVoiceReference { profile, payload } => {
                if !id(&profile) {
                    return Err(invalid());
                }
                (Method::PUT, format!("voice-profiles/{profile}/reference"), payload)
            }
            SaveVoice { payload } => (Method::POST, "voices".into(), payload),
            ConfigureVoice { profile, payload } => (
                Method::PUT,
                format!("{}/configuration", voice_route(&profile)?),
                payload,
            ),
            RenameVoice { profile, name } => {
                (Method::PATCH, voice_route(&profile)?, json!({"name":name}))
            }
            RemoveVoice { profile } => (Method::DELETE, voice_route(&profile)?, empty),
            Exports { project } => (
                Method::GET,
                format!("{}/exports", project_route(&project)?),
                empty,
            ),
        };
        Ok((method, route, query, payload))
    }
}

#[tauri::command]
pub async fn project_operation(
    backend: State<'_, Backend>,
    operation: Operation,
) -> Result<Value, String> {
    let connection = backend.connection()?;
    let timeout = if matches!(&operation, Operation::FinishCapture { .. } |
        Operation::SavePortableVoice { .. } | Operation::VoiceAudio { .. } | Operation::PrepareVoiceAudio { .. } |
        Operation::TrimVoiceAudio { .. } | Operation::OpenVoiceEdit { .. } | Operation::UpdateVoiceReference { .. }) {
        3600
    } else if matches!(&operation, Operation::ProductionModelRemovalInfo { .. } | Operation::DubAlign { .. }) {
        120
    } else {
        20
    };
    let (method, route, query, payload) = operation.route()?;
    tauri::async_runtime::spawn_blocking(move || {
        api(connection, method, route, query, payload, timeout)
    })
    .await
    .map_err(|_| "backend_unavailable")?
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum PickAction {
    TextDocument,
    ImportScript { subtitles: bool },
    ModelPackage,
    ModelPackageUpdate { model: String, revision: String },
    VoiceAudio { project: String },
    VoiceProfile,
    VoiceDirectory { chinese: bool, path: String },
    Managed {
        project: String,
        media_type: Option<String>,
        #[serde(default)]
        select: bool,
    },
    Linked {
        #[serde(default)]
        drop: Option<u64>,
        project: String,
        media_type: Option<String>,
        #[serde(default)]
        select: bool,
    },
    Relink {
        project: String,
        asset: String,
        confirmed: bool,
    },
}

fn open_preference(kind: Option<&str>) -> Option<std::path::PathBuf> {
    let name = match kind? {
        "voice_profile" => "open-profile.json",
        "audio" => "open-audio.json",
        "video" => "open-video.json",
        "text" => "open-text.json",
        "subtitle" => "open-subtitle.json",
        "script" => "open-script.json",
        _ => return None,
    };
    crate::export::directory_preference(name).ok()
}

fn remember_open(kind: Option<&str>, path: &std::path::Path) {
    if let (Some(pref), Some(parent)) = (open_preference(kind), path.parent()) {
        let _ = crate::export::remember_directory(&pref, parent);
    }
}

fn choose_media(owner: isize, media_type: Option<&str>) -> Result<Option<String>, String> {
    let filter: Vec<u16> = match media_type {
        Some("subtitle") => "Subtitles\0*.srt;*.vtt\0\0",
        Some("script") => "Script\0*.txt;*.srt;*.vtt;*.json\0\0",
        Some("text") => "UTF-8 text (*.txt)\0*.txt\0\0",
        Some("voice_profile") => "Voice profile (profile.json)\0profile.json\0\0",
        Some("model_package") => "Model package (model.json)\0model.json\0\0",
        Some("audio") => "Audio\0*.wav;*.mp3;*.flac;*.m4a;*.aac;*.ogg;*.opus;*.wma;*.aiff;*.webm\0\0",
        Some("video") => "Video\0*.mp4;*.m4v;*.webm;*.mov;*.mkv;*.avi\0\0",
        Some("image") => "Image\0*.png;*.jpg;*.jpeg;*.webp\0\0",
        Some(_) => return Err(invalid()),
        None => "Audio / Video\0*.wav;*.mp3;*.flac;*.m4a;*.aac;*.ogg;*.opus;*.wma;*.aiff;*.mp4;*.m4v;*.webm;*.mov;*.mkv;*.avi\0\0",
    }.encode_utf16().collect();
    let initial = open_preference(media_type).and_then(|p| crate::export::read_directory(&p))
        .map(|path| path.to_string_lossy().encode_utf16().chain([0]).collect::<Vec<_>>());
    let mut buffer = vec![0u16; 32_768];
    let mut options = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: owner as _,
        lpstrInitialDir: initial.as_ref().map_or(std::ptr::null(), |v| v.as_ptr()),
        lpstrFilter: filter.as_ptr(),
        nFilterIndex: 1,
        lpstrFile: buffer.as_mut_ptr(),
        nMaxFile: buffer.len() as u32,
        Flags: OFN_FILEMUSTEXIST
            | OFN_PATHMUSTEXIST
            | OFN_NOCHANGEDIR
            | OFN_DONTADDTORECENT
            | OFN_NODEREFERENCELINKS,
        ..Default::default()
    };
    if unsafe { GetOpenFileNameW(&mut options) } == 0 {
        return if unsafe { CommDlgExtendedError() } == 0 {
            Ok(None)
        } else {
            Err("media_picker_failed".into())
        };
    }
    let end = buffer
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(buffer.len());
    String::from_utf16(&buffer[..end])
        .map(Some)
        .map_err(|_| "invalid_media_path".into())
}

#[tauri::command]
pub async fn project_pick_media(
    backend: State<'_, Backend>,
    window: WebviewWindow,
    action: PickAction,
) -> Result<Option<Value>, String> {
    let connection = backend.connection()?;
    let owner = window.hwnd().map_err(|_| "media_picker_failed")?.0 as isize;
    let mut dropped = None;
    let (route, mut payload, media_type) = match action {
        PickAction::ImportScript { subtitles } => {
            return tauri::async_runtime::spawn_blocking(move || {
                let kind = if subtitles { "subtitle" } else { "script" };
                let Some(path) = choose_media(owner, Some(kind))? else { return Ok(None); };
                let path = std::path::Path::new(&path);
                let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
                if !(matches!(ext.as_str(), "srt" | "vtt") ||
                     !subtitles && matches!(ext.as_str(), "txt" | "json")) {
                    return Err("text_import_invalid".into());
                }
                let mut bytes = Vec::new();
                std::fs::File::open(path).map_err(|_| "text_import_invalid")?
                    .take(2_097_153).read_to_end(&mut bytes).map_err(|_| "text_import_invalid")?;
                if bytes.len() > 2_097_152 { return Err("text_import_invalid".into()); }
                let text = if bytes.starts_with(&[255,254]) || bytes.starts_with(&[254,255]) {
                    if bytes.len()%2 != 0 { return Err("text_import_invalid".into()); }
                    let units = bytes[2..].chunks_exact(2).map(|pair| {
                        if bytes[0]==255 {u16::from_le_bytes([pair[0],pair[1]])}
                        else {u16::from_be_bytes([pair[0],pair[1]])}
                    }).collect::<Vec<_>>();
                    String::from_utf16(&units).map_err(|_| "text_import_invalid")?
                } else {
                    String::from_utf8(bytes).map_err(|_| "text_import_invalid")?
                };
                let name = path.file_name().and_then(|s|s.to_str()).ok_or("text_import_invalid")?;
                remember_open(Some(kind),path);
                if !subtitles && matches!(ext.as_str(), "srt" | "vtt") {
                    remember_open(Some("subtitle"),path);
                }
                Ok(Some(json!({"text":text,"name":name})))
            }).await.map_err(|_| "media_picker_failed")?;
        }
        PickAction::TextDocument => {
            return tauri::async_runtime::spawn_blocking(move || {
                let Some(path) = choose_media(owner, Some("text"))? else {
                    return Ok(None);
                };
                let path = std::path::Path::new(&path);
                if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("txt")) {
                    return Err("text_import_invalid".into());
                }
                let mut bytes = Vec::new();
                std::fs::File::open(path)
                    .map_err(|_| "text_import_invalid")?
                    .take(65_537)
                    .read_to_end(&mut bytes)
                    .map_err(|_| "text_import_invalid")?;
                if bytes.len() > 65_536 {
                    return Err("text_import_invalid".into());
                }
                let text = std::str::from_utf8(&bytes).map_err(|_| "text_import_invalid")?
                    .trim_start_matches('\u{feff}');
                if text.encode_utf16().count() > 16_384 || text.contains('\0') {
                    return Err("text_import_invalid".into());
                }
                remember_open(Some("text"), path);
                Ok(Some(json!({"text":text})))
            })
            .await
            .map_err(|_| "media_picker_failed")?;
        }
        PickAction::VoiceDirectory { chinese, path } => {
            return tauri::async_runtime::spawn_blocking(move || {
                let title = if chinese { "选择声音档案保存位置" } else { "Choose a voice profile folder" };
                crate::export::choose_voice_directory(owner, title, std::path::Path::new(&path))
                    .map(|path| path.map(|path| json!({ "directory": path })))
                    .map_err(|_| "voice_location_invalid".into())
            })
            .await
            .map_err(|_| "backend_unavailable")?;
        }
        PickAction::VoiceAudio { project } => (
            format!("{}/voice-audio", project_route(&project)?), json!({}), Some("audio".into())
        ),
        PickAction::VoiceProfile => ("voice-profiles/browse".into(), json!({}), Some("voice_profile".into())),
        PickAction::ModelPackage => ("production/packages/import".into(), json!({}), Some("model_package".into())),
        PickAction::ModelPackageUpdate { model, revision } => (
            "production/packages/import".into(), json!({"update":{"model":model, "revision":revision}}), Some("model_package".into())
        ),
        PickAction::Managed {
            project,
            media_type,
            select,
        } => (
            format!("{}/media{}", project_route(&project)?, if select { "/select" } else { "" }),
            json!({"ownership":"managed", "media_type":media_type}),
            media_type,
        ),
        PickAction::Linked { drop: Some(id), project, media_type, select: true } if media_type.as_deref()==Some("video") => {
            let (token, when, path) = VIDEO_DROP.lock().map_err(|_| invalid())?.take().ok_or_else(invalid)?;
            if token != id || when.elapsed().as_secs() > 10 { return Err(invalid()); }
            dropped = Some(path);
            (format!("{}/media/select", project_route(&project)?), json!({"ownership":"linked","media_type":"video"}), media_type)
        }
        PickAction::Linked { drop: Some(_), .. } => return Err(invalid()),
        PickAction::Linked {
            drop: None, project,
            media_type,
            select,
        } => (
            format!("{}/media{}", project_route(&project)?, if select { "/select" } else { "" }),
            json!({"ownership":"linked", "media_type":media_type}),
            media_type,
        ),
        PickAction::Relink {
            project,
            asset,
            confirmed: true,
        } => (
            format!("{}/relink", media_route(&project, &asset)?),
            json!({"confirmed":true}),
            None,
        ),
        PickAction::Relink { .. } => return Err(invalid()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = (if dropped.is_some() { dropped } else { choose_media(owner, media_type.as_deref())? }) else {
            return Ok(None);
        };
        payload["path"] = Value::String(path.clone());
        let result = api(connection, Method::POST, route, vec![], payload, 3600)?;
        remember_open(media_type.as_deref(), std::path::Path::new(&path));
        Ok(Some(result))
    })
    .await
    .map_err(|_| "backend_unavailable")?
}

// A webview can consume a native user drop once. It cannot supply an arbitrary filesystem path.
pub static VIDEO_DROP: std::sync::Mutex<Option<(u64, std::time::Instant, String)>> = std::sync::Mutex::new(None);

pub fn media_protocol(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let connection = ctx.app_handle().state::<Backend>().connection();
    let allowed = ctx.webview_label() == "main";
    tauri::async_runtime::spawn_blocking(move || {
        let response = if allowed {
            connection
                .ok()
                .and_then(|connection| serve_media(connection, request))
        } else {
            None
        };
        responder.respond(response.unwrap_or_else(|| {
            http::Response::builder()
                .status(404)
                .header("Cache-Control", "no-store")
                .body(Vec::new())
                .expect("valid media error response")
        }));
    });
}

#[tauri::command]
pub async fn project_waveform(
    backend: State<'_, Backend>,
    project: String,
    asset: String,
) -> Result<tauri::ipc::Response, String> {
    let connection = backend.connection()?;
    let route = format!("{}/content", media_route(&project, &asset)?);
    tauri::async_runtime::spawn_blocking(move || {
        let client = client(20)?;
        let url = endpoint(&connection, &route);
        let head = client
            .head(&url)
            .bearer_auth(&connection.token)
            .send()
            .map_err(|_| "media_io")?
            .error_for_status()
            .map_err(|_| "media_missing")?;
        let size = head
            .headers()
            .get("Content-Length")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<usize>().ok())
            .ok_or("media_io")?;
        if size > LIMIT {
            return Err("payload_too_large".into());
        }
        let response = client
            .get(url)
            .bearer_auth(connection.token)
            .send()
            .map_err(|_| "media_io")?
            .error_for_status()
            .map_err(|_| "media_missing")?;
        let mut bytes = Vec::with_capacity(size);
        response
            .take((LIMIT + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| "media_io")?;
        if bytes.len() != size {
            return Err("media_changed".into());
        }
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|_| "backend_unavailable")?
}

fn serve_media(
    connection: Connection,
    request: http::Request<Vec<u8>>,
) -> Option<http::Response<Vec<u8>>> {
    if request.method() != Method::GET && request.method() != Method::HEAD
        || request.uri().query().is_some()
    {
        return None;
    }
    if let Some(origin) = request.headers().get("origin") {
        let origin = origin.to_str().ok()?;
        if origin != "https://tauri.localhost" && !(cfg!(dev) && origin == "http://127.0.0.1:1420")
        {
            return None;
        }
    }
    let (project, asset) = request.uri().path().strip_prefix('/')?.split_once('/')?;
    let route = format!("{}/content", media_route(project, asset).ok()?);
    let mut outgoing = client(20)
        .ok()?
        .request(request.method().clone(), endpoint(&connection, &route))
        .bearer_auth(connection.token);
    if let Some(range) = request.headers().get("range") {
        outgoing = outgoing.header("range", range);
    }
    let incoming = outgoing.send().ok()?;
    let mut builder = http::Response::builder()
        .status(incoming.status())
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff");
    for header in [
        "Content-Type",
        "Content-Length",
        "Content-Range",
        "Accept-Ranges",
    ] {
        if let Some(value) = incoming.headers().get(header) {
            builder = builder.header(header, value);
        }
    }
    let mut bytes = Vec::new();
    incoming
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > LIMIT {
        return None;
    }
    builder.body(bytes).ok()
}

pub(crate) fn copy_project_media(
    connection: &Connection,
    project: &str,
    asset: &str,
    writer: &mut impl std::io::Write,
) -> Result<(), String> {
    let route = format!("{}/content", media_route(project, asset)?);
    let client = client(60)?;
    let url = endpoint(connection, &route);
    let head = client
        .head(&url)
        .bearer_auth(&connection.token)
        .send()
        .map_err(|_| "media_io")?
        .error_for_status()
        .map_err(|_| "media_missing")?;
    let size = head
        .headers()
        .get("Content-Length")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or("media_io")?;
    let mut start = 0;
    while start < size {
        let end = (start + LIMIT as u64 - 1).min(size - 1);
        let response = client
            .get(&url)
            .bearer_auth(&connection.token)
            .header("Range", format!("bytes={start}-{end}"))
            .send()
            .map_err(|_| "media_io")?;
        let expected = format!("bytes {start}-{end}/{size}");
        if response.status() != 206
            || response
                .headers()
                .get("Content-Range")
                .and_then(|value| value.to_str().ok())
                != Some(&expected)
        {
            return Err("media_changed".into());
        }
        let written =
            std::io::copy(&mut response.take(end - start + 2), writer).map_err(|_| "export_io")?;
        if written != end - start + 1 {
            return Err("media_changed".into());
        }
        start = end + 1;
    }
    Ok(())
}

#[tauri::command]
pub fn project_protect_draft(
    backend: State<'_, Backend>,
    window: WebviewWindow,
    protect: bool,
    close: Option<bool>,
) -> Result<(), String> {
    backend.set_draft_protection(protect);
    if close == Some(true) && !protect {
        window.close().map_err(|_| "backend_unavailable")?;
    }
    Ok(())
}
