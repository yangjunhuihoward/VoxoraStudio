use crate::{
    backend::Backend,
    persistence::{api, project_route},
};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::Write,
    os::windows::ffi::{OsStrExt, OsStringExt},
    os::windows::fs::MetadataExt,
    path::{Component, Path, PathBuf},
};
use tauri::{State, WebviewWindow};
use windows::{
    core::{GUID, HRESULT, PCWSTR, w},
    Win32::{
        Foundation::{ERROR_CANCELLED, HWND},
        System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
        UI::Shell::{Common::COMDLG_FILTERSPEC, FileSaveDialog, IFileSaveDialog, IShellItem, SHCreateItemFromParsingName,
            FOS_DONTADDTORECENT, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FOS_NODEREFERENCELINKS,
            FOS_NOTESTFILECREATE, FOS_PATHMUSTEXIST, SIGDN_FILESYSPATH},
    },
};
use windows_sys::Win32::{
    Storage::FileSystem::{
        MoveFileExW, FILE_ATTRIBUTE_REPARSE_POINT, MOVEFILE_REPLACE_EXISTING,
        MOVEFILE_WRITE_THROUGH,
    },
    System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED},
    UI::WindowsAndMessaging::{MessageBoxW, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNO, SW_SHOWNORMAL, SendMessageW},
    UI::Shell::{
        SHBrowseForFolderW, SHGetPathFromIDListW, ShellExecuteW, BIF_EDITBOX, BIF_NEWDIALOGSTYLE,
        BIF_RETURNONLYFSDIRS, BFFM_INITIALIZED, BFFM_SETSELECTIONW, BROWSEINFOW,
    },
};

const MAX_TEXT: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ExportAction {
    Location,
    Browse {
        chinese: bool,
    },
    Open,
    OpenManaged {
        location: String,
    },
    OpenaiDashboard {
        page: OpenaiDashboardPage,
    },
    Text {
        name: String,
        content: String,
        overwrite: bool,
        project: Option<String>,
    },
    Media {
        name: String,
        project: String,
        asset: String,
        overwrite: bool,
    },
    SaveAudio {
        name: String,
        project: String,
        asset: String,
        chinese: bool,
    },
    SaveVideo {
        name: String,
        project: String,
        asset: String,
        chinese: bool,
    },
    SaveText {
        name: String,
        content: String,
        project: Option<String>,
        chinese: bool,
    },
    SaveSubtitles { name: String, content: String, project: Option<String>, chinese: bool },
    SaveAllVideos { project: String, items: Vec<VideoExport>, chinese: bool },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VideoExport { name: String, asset: String }

#[derive(Clone, Copy)]
enum SaveFormat { Audio, Mp3, Flac, Aac, Video, Text, ScriptJson, Srt, Vtt }

#[derive(Serialize)]
pub struct ExportResult {
    directory: Option<String>,
    file: Option<String>,
    recorded: bool,
}

fn check_path(path: &Path, directory: bool) -> Result<(), String> {
    if !path.is_absolute()
        || !matches!(path.components().next(), Some(Component::Prefix(prefix))
        if matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    {
        return Err("export_location".into());
    }
    for part in path.ancestors() {
        let data = fs::symlink_metadata(part).map_err(|_| "export_location")?;
        if data.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || (part != path || directory) && !data.is_dir()
        {
            return Err("export_location".into());
        }
    }
    Ok(())
}

fn data_root() -> Result<PathBuf, String> {
    let root = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("export_location")?)
        .join("Voxora Studio Release");
    check_path(&root, true)?;
    Ok(root)
}

fn preference() -> Result<PathBuf, String> {
    directory_preference("export-directory.json")
}

pub(crate) fn directory_preference(name: &str) -> Result<PathBuf, String> {
    let directory = data_root()?.join("settings");
    check_path(&directory, true)?;
    Ok(directory.join(name))
}

fn current_directory() -> Option<PathBuf> {
    read_directory(&preference().ok()?)
}

pub(crate) fn read_directory(file: &Path) -> Option<PathBuf> {
    check_path(file, false).ok()?;
    let location = fs::read(file).ok()?;
    if location.len() > 131_072 {
        return None;
    }
    let path: PathBuf = serde_json::from_slice(&location).ok()?;
    check_path(&path, true).ok()?;
    Some(path)
}

fn browse(owner: isize, chinese: bool) -> Result<Option<PathBuf>, String> {
    let title = if chinese {
        "选择导出文件夹"
    } else {
        "Choose an export folder"
    };
    let Some(path) = choose_directory(owner, title)? else {
        return Ok(None);
    };
    remember_directory(&preference()?, &path)?;
    Ok(Some(path))
}

pub(crate) fn remember_directory(file: &Path, path: &Path) -> Result<(), String> {
    if file.exists() {
        check_path(file, false)?;
    }
    atomic_file(
        file.parent().ok_or("export_location")?,
        file,
        true,
        |writer| {
            let bytes = serde_json::to_vec(path).map_err(|_| "export_io")?;
            writer.write_all(&bytes).map_err(|_| "export_io".into())
        },
    )
}

fn choose_destination(owner: isize, name: &str, initial: Option<&Path>, chinese: bool, format: SaveFormat) -> Result<Option<PathBuf>, String> {
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }
    let name = wide(Path::new(file_name(name)?));
    if unsafe { CoInitializeEx(std::ptr::null_mut(), COINIT_APARTMENTTHREADED as u32) } < 0 {
        return Err("export_location".into());
    }
    let _apartment = Apartment;
    let (guid, title, description, filter, extension, suffix) = match format {
        SaveFormat::Srt => (0x53cab225_8e12_4fc5_88f8_2093fdc38208,
            if chinese { w!("另存字幕") } else { w!("Save Subtitles As") },
            w!("SubRip (.srt)"), w!("*.srt"), w!("srt"), "srt"),
        SaveFormat::Vtt => (0x53cab225_8e12_4fc5_88f8_2093fdc38208,
            if chinese { w!("另存字幕") } else { w!("Save Subtitles As") },
            w!("WebVTT (.vtt)"), w!("*.vtt"), w!("vtt"), "vtt"),
        SaveFormat::Audio => (0x5eb927ad_374b_443f_9cb1_b961f227c1ee,
            if chinese { w!("另存音频") } else { w!("Save Audio As") },
            if chinese { w!("WAV 音频") } else { w!("WAV audio") }, w!("*.wav"), w!("wav"), "wav"),
        SaveFormat::Mp3 => (0x5eb927ad_374b_443f_9cb1_b961f227c1ee,
            if chinese { w!("另存音频") } else { w!("Save Audio As") },
            if chinese { w!("MP3 音频") } else { w!("MP3 audio") }, w!("*.mp3"), w!("mp3"), "mp3"),
        SaveFormat::Aac => (0x5eb927ad_374b_443f_9cb1_b961f227c1ee,
            if chinese { w!("另存音频") } else { w!("Save Audio As") },
            if chinese { w!("AAC 音频") } else { w!("AAC audio") }, w!("*.aac"), w!("aac"), "aac"),
        SaveFormat::Flac => (0x5eb927ad_374b_443f_9cb1_b961f227c1ee,
            if chinese { w!("另存音频") } else { w!("Save Audio As") },
            if chinese { w!("FLAC 音频") } else { w!("FLAC audio") }, w!("*.flac"), w!("flac"), "flac"),
        SaveFormat::Video => (0xeef31ad4_3e10_43f5_99f6_d085a840aafe,
            if chinese { w!("另存视频") } else { w!("Save Video As") },
            if chinese { w!("MP4 视频") } else { w!("MP4 video") }, w!("*.mp4"), w!("mp4"), "mp4"),
        SaveFormat::ScriptJson => (0x43e0be33_6b64_459d_abff_50b543fb50b8,
            if chinese { w!("保存脚本") } else { w!("Save Script") },
            w!("JSON"), w!("*.json"), w!("json"), "json"),
        SaveFormat::Text => (0x43e0be33_6b64_459d_abff_50b543fb50b7,
            if chinese { w!("另存文本") } else { w!("Save Text As") },
            if chinese { w!("UTF-8 文本") } else { w!("UTF-8 text") }, w!("*.txt"), w!("txt"), "txt"),
    };
    let result = unsafe {
        (|| -> windows::core::Result<PathBuf> {
            let dialog: IFileSaveDialog = CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)?;
            dialog.SetClientGuid(&GUID::from_u128(guid))?;
            dialog.SetOptions(FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR |
                FOS_DONTADDTORECENT | FOS_NODEREFERENCELINKS | FOS_NOTESTFILECREATE)?;
            dialog.SetTitle(title)?;
            dialog.SetFileTypes(&[COMDLG_FILTERSPEC {
                pszName: description,
                pszSpec: filter,
            }])?;
            dialog.SetDefaultExtension(extension)?;
            dialog.SetFileName(PCWSTR(name.as_ptr()))?;
            if let Some(initial) = initial {
                let path = wide(initial);
                let folder: IShellItem = SHCreateItemFromParsingName(PCWSTR(path.as_ptr()), None)?;
                dialog.SetFolder(&folder)?;
            }
            dialog.Show(Some(HWND(owner as _)))?;
            let value = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
            let path = PathBuf::from(OsString::from_wide(value.as_wide()));
            CoTaskMemFree(value.0.cast());
            Ok(path)
        })()
    }
    ;
    let path = match result {
        Err(error) if error.code() == HRESULT::from_win32(ERROR_CANCELLED.0) => return Ok(None),
        Err(_) => return Err("export_location".into()),
        Ok(path) => path,
    };
    if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case(suffix)) {
        return Err(match format { SaveFormat::Mp3 | SaveFormat::Aac | SaveFormat::Flac => "export_name", SaveFormat::Audio => "export_wav_only", SaveFormat::Video => "export_mp4_only",
            SaveFormat::Text | SaveFormat::ScriptJson => "export_txt_only", SaveFormat::Srt | SaveFormat::Vtt => "export_subtitle_format" }.into());
    }
    Ok(Some(path))
}

fn confirm_overwrite(owner: isize, target: &Path, chinese: bool, format: SaveFormat) -> bool {
    let (title, question) = match (format, chinese) {
        (SaveFormat::Srt | SaveFormat::Vtt, true) => ("替换字幕文件", "此字幕文件已存在。是否替换？"),
        (SaveFormat::Srt | SaveFormat::Vtt, false) => ("Replace subtitle file", "This subtitle file already exists. Replace it?"),
        (SaveFormat::Audio | SaveFormat::Mp3 | SaveFormat::Aac | SaveFormat::Flac, true) => ("替换音频文件", "此音频文件已存在。是否替换？"),
        (SaveFormat::Audio | SaveFormat::Mp3 | SaveFormat::Aac | SaveFormat::Flac, false) => ("Replace audio file", "This audio file already exists. Replace it?"),
        (SaveFormat::Video, true) => ("替换视频文件", "此视频文件已存在。是否替换？"),
        (SaveFormat::Video, false) => ("Replace video file", "This video file already exists. Replace it?"),
        (SaveFormat::Text | SaveFormat::ScriptJson, true) => ("替换文本文件", "此文本文件已存在。是否替换？"),
        (SaveFormat::Text | SaveFormat::ScriptJson, false) => ("Replace text file", "This text file already exists. Replace it?"),
    };
    let caption = wide(Path::new(title));
    let path = target.display();
    let message = format!("{question}\n\n{path}");
    let message = wide(Path::new(&message));
    unsafe { MessageBoxW(owner as _, message.as_ptr(), caption.as_ptr(), MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2) == IDYES }
}

pub(crate) fn choose_voice_directory(owner: isize, title: &str, current: &Path) -> Result<Option<PathBuf>, String> {
    let preference = directory_preference("voice-browse-directory.json")?;
    let previous = read_directory(&preference);
    let initial = [Some(current), previous.as_deref()]
        .into_iter()
        .flatten()
        .find(|path| check_path(path, true).is_ok() && fs::read_dir(path).is_ok());
    let Some(selected) = choose_directory_at(owner, title, initial)? else {
        return Ok(None);
    };
    remember_directory(&preference, &selected)?;
    Ok(Some(selected))
}

fn choose_directory(owner: isize, title: &str) -> Result<Option<PathBuf>, String> {
    choose_directory_at(owner, title, None)
}

fn choose_directory_at(owner: isize, title: &str, initial: Option<&Path>) -> Result<Option<PathBuf>, String> {
    unsafe extern "system" fn initialized(
        window: windows_sys::Win32::Foundation::HWND,
        message: u32,
        _selection: isize,
        initial: isize,
    ) -> i32 {
        if message == BFFM_INITIALIZED && initial != 0 {
            // SHBrowseForFolderW sends this while the UTF-16 path is still in scope.
            unsafe { SendMessageW(window, BFFM_SETSELECTIONW, 1, initial); }
        }
        0
    }

    let initial = initial.map(wide);
    let title: Vec<u16> = title.encode_utf16().chain([0]).collect();
    let mut display = [0u16; 260];
    let info = BROWSEINFOW {
        hwndOwner: owner as _,
        lpszTitle: title.as_ptr(),
        pszDisplayName: display.as_mut_ptr(),
        ulFlags: BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE | BIF_EDITBOX,
        lpfn: initial.as_ref().map(|_| initialized as _),
        lParam: initial.as_ref().map_or(0, |path| path.as_ptr() as isize),
        ..Default::default()
    };
    let mut path = [0u16; 260];
    let chosen = unsafe {
        if CoInitializeEx(std::ptr::null_mut(), COINIT_APARTMENTTHREADED as u32) < 0 {
            return Err("export_location".into());
        }
        let selected = SHBrowseForFolderW(&info);
        let valid = !selected.is_null() && SHGetPathFromIDListW(selected, path.as_mut_ptr()) != 0;
        if !selected.is_null() {
            CoTaskMemFree(selected.cast());
        }
        CoUninitialize();
        valid
    };
    if !chosen {
        return Ok(None);
    }
    let end = path
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(path.len());
    let path = PathBuf::from(OsString::from_wide(&path[..end]));
    check_path(&path, true)?;
    Ok(Some(path))
}

fn file_name(name: &str) -> Result<&str, String> {
    let device = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let reserved = matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (["COM", "LPT"]
            .iter()
            .any(|prefix| device.starts_with(prefix))
            && device.get(3..).is_some_and(|suffix| {
                matches!(
                    suffix,
                    "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            }));
    if name.is_empty()
        || name.encode_utf16().count() > 200
        || name.trim() != name
        || name.ends_with('.')
        || reserved
        || name
            .chars()
            .any(|ch| ch.is_control() || "<>:\"/\\|?*".contains(ch))
    {
        return Err("export_name".into());
    }
    Ok(name)
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

fn atomic_file(
    directory: &Path,
    target: &Path,
    overwrite: bool,
    write: impl FnOnce(&mut File) -> Result<(), String>,
) -> Result<(), String> {
    check_path(directory, true)?;
    if let Ok(metadata) = fs::symlink_metadata(target) {
        if !metadata.is_file() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("export_location".into());
        }
        if !overwrite {
            return Err("export_exists".into());
        }
    }
    let mut entropy = [0u8; 12];
    getrandom::fill(&mut entropy).map_err(|_| "export_io")?;
    let suffix: String = entropy.iter().map(|byte| format!("{byte:02x}")).collect();
    let temporary = directory.join(format!(".voxora-{suffix}.part"));
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temporary)
        .map_err(|_| "export_io")?;
    let result = write(&mut file).and_then(|()| file.sync_all().map_err(|_| "export_io".into()));
    drop(file);
    let result = result.and_then(|()| {
        check_path(directory, true)?;
        let flags = MOVEFILE_WRITE_THROUGH
            | if overwrite {
                MOVEFILE_REPLACE_EXISTING
            } else {
                0
            };
        if unsafe { MoveFileExW(wide(&temporary).as_ptr(), wide(target).as_ptr(), flags) } != 0 {
            Ok(())
        } else if target.exists() && !overwrite {
            Err("export_exists".into())
        } else {
            Err("export_io".into())
        }
    });
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OpenaiDashboardPage {
    Pricing,
    Usage,
    Billing,
}

fn open_directory(path: &Path) -> Result<(), String> {
    check_path(path, true)?;
    let executable =
        PathBuf::from(std::env::var_os("WINDIR").ok_or("export_location")?).join("explorer.exe");
    std::process::Command::new(executable)
        .arg(path)
        .spawn()
        .map_err(|_| "export_location")?;
    Ok(())
}

#[tauri::command]
pub async fn export_action(
    window: WebviewWindow,
    backend: State<'_, Backend>,
    action: ExportAction,
) -> Result<ExportResult, String> {
    let owner = window.hwnd().map_err(|_| "export_location")?.0 as isize;
    let connection = backend.connection().ok();
    let video = matches!(&action, ExportAction::SaveVideo { .. });
    let subtitles = matches!(&action, ExportAction::SaveSubtitles { .. });
    tauri::async_runtime::spawn_blocking(move || {
        let mut directory = current_directory();
        let mut result = ExportResult {
            directory: None,
            file: None,
            recorded: true,
        };
        let mut write_output = |dir: &Path,
                                name: String,
                                project: Option<String>,
                                overwrite: bool,
                                write: &mut dyn FnMut(&mut File) -> Result<(), String>|
         -> Result<(), String> {
            let target = dir.join(file_name(&name)?);
            let route = project.as_ref().map(|id| project_route(id)).transpose()?;
            if target.exists() {
                let canonical = target.canonicalize().map_err(|_| "export_io")?;
                if canonical.starts_with(data_root()?.canonicalize().map_err(|_| "export_io")?) {
                    return Err("export_source".into());
                }
                if let (Some(route), Some(connection)) = (&route, &connection) {
                    let assets = api(
                        connection.clone(),
                        Method::GET,
                        format!("{route}/media"),
                        vec![],
                        json!(null),
                        10,
                    )?;
                    let rows = assets.as_array().ok_or("invalid_response")?;
                    if rows
                        .iter()
                        .filter(|row| row["ownership"] == "linked")
                        .any(|row| {
                            row["location"]
                                .as_str()
                                .and_then(|path| Path::new(path).canonicalize().ok())
                                .is_some_and(|path| {
                                    path.as_os_str().to_string_lossy().eq_ignore_ascii_case(
                                        &canonical.as_os_str().to_string_lossy(),
                                    )
                                })
                        })
                    {
                        return Err("export_source".into());
                    }
                }
            }
            atomic_file(dir, &target, overwrite, |file| write(file))?;
            let path = target.to_string_lossy().into_owned();
            result.recorded = match (route, &connection) {
                (Some(route), Some(connection)) => api(
                    connection.clone(),
                    Method::POST,
                    format!("{route}/exports"),
                    vec![],
                    json!({"path":path}),
                    10,
                )
                .is_ok(),
                (Some(_), None) => false,
                _ => true,
            };
            result.file = Some(path);
            Ok(())
        };
        match action {
            ExportAction::Location => {}
            ExportAction::Browse { chinese } => {
                if let Some(path) = browse(owner, chinese)? {
                    directory = Some(path);
                }
            }
            ExportAction::Open => open_directory(directory.as_ref().ok_or("export_location")?)?,
            ExportAction::OpenManaged { location } => {
                if ![
                    "projects",
                    "models",
                    "runtimes",
                    "processing",
                    "cache",
                    "settings",
                    "logs",
                ]
                .contains(&location.as_str())
                {
                    return Err("export_location".into());
                }
                open_directory(&data_root()?.join(if location=="projects" { "work" } else { location.as_str() }))?;
            }
            ExportAction::OpenaiDashboard { page } => {
                let url = match page {
                    OpenaiDashboardPage::Pricing => w!("https://developers.openai.com/api/docs/pricing"),
                    OpenaiDashboardPage::Usage => w!("https://platform.openai.com/analytics/usage"),
                    OpenaiDashboardPage::Billing => w!("https://platform.openai.com/account/billing"),
                };
                let opened = unsafe {
                    ShellExecuteW(owner as _, std::ptr::null(), url.as_ptr(), std::ptr::null(),
                        std::ptr::null(), SW_SHOWNORMAL)
                };
                if opened as isize <= 32 {
                    return Err("cloud_dashboard_unavailable".into());
                }
            }
            ExportAction::Text {
                name,
                content,
                overwrite,
                project,
            } => {
                if content.len() > MAX_TEXT {
                    return Err("payload_too_large".into());
                }
                write_output(directory.as_deref().ok_or("export_location")?, name, project, overwrite, &mut |file| {
                    file.write_all(content.as_bytes())
                        .map_err(|_| "export_io".into())
                })?;
            }
            ExportAction::Media {
                name,
                project,
                asset,
                overwrite,
            } => {
                let session = connection.as_ref().ok_or("backend_unavailable")?;
                write_output(directory.as_deref().ok_or("export_location")?, name, Some(project.clone()), overwrite, &mut |file| {
                    crate::persistence::copy_project_media(session, &project, &asset, file)
                })?;
            }
            ExportAction::SaveAudio { name, project, asset, chinese } | ExportAction::SaveVideo { name, project, asset, chinese } => {
                let session = connection.as_ref().ok_or("backend_unavailable")?;
                let route = project_route(&project)?;
                let rows = api(session.clone(), Method::GET, format!("{route}/media"), vec![], json!(null), 10)?;
                let (mime, preference, format) = if video { ("video/mp4", "video-save-directory.json", SaveFormat::Video) }
                    else if name.ends_with(".mp3") { ("audio/mpeg", "audio-save-directory.json", SaveFormat::Mp3) }
                    else if name.ends_with(".flac") { ("audio/flac", "audio-save-directory.json", SaveFormat::Flac) }
                    else if name.ends_with(".aac") { ("audio/aac", "audio-save-directory.json", SaveFormat::Aac) }
                    else { ("audio/wav", "audio-save-directory.json", SaveFormat::Audio) };
                if !rows.as_array().is_some_and(|rows| rows.iter().any(|row|
                    row["id"] == asset && row["mime"] == mime && row["availability"] == "ready")) {
                    return Err("media_missing".into());
                }
                let pref = directory_preference(preference)?;
                let initial = read_directory(&pref);
                if let Some(target) = choose_destination(owner, &name, initial.as_deref(), chinese, format)? {
                    let parent = target.parent().ok_or("export_location")?;
                    check_path(parent, true)?;
                    let name = target.file_name().and_then(|file| file.to_str()).ok_or("export_name")?;
                    file_name(name)?;
                    let overwrite = target.exists();
                    if overwrite && name.eq_ignore_ascii_case("reference.wav") && parent.join("profile.json").exists() {
                        return Err("export_source".into());
                    }
                    if !overwrite || confirm_overwrite(owner, &target, chinese, format) {
                        write_output(parent, name.to_owned(), Some(project.clone()), overwrite, &mut |file| {
                            crate::persistence::copy_project_media(session, &project, &asset, file)
                        })?;
                        let _ = remember_directory(&pref, parent);
                        directory = Some(parent.to_owned());
                    }
                }
            }
            ExportAction::SaveAllVideos { project, items, chinese } => {
                let session = connection.as_ref().ok_or("backend_unavailable")?;
                if items.is_empty() || items.len() > 100 { return Err("invalid_request".into()); }
                let route = project_route(&project)?;
                let rows = api(session.clone(), Method::GET, format!("{route}/media"), vec![], json!(null), 10)?;
                let rows = rows.as_array().ok_or("invalid_response")?;
                let mut names = std::collections::HashSet::new();
                for item in &items {
                    if !file_name(&item.name)?.to_ascii_lowercase().ends_with(".mp4")
                        || !names.insert(item.name.to_lowercase())
                        || !rows.iter().any(|row| row["id"] == item.asset && row["mime"] == "video/mp4"
                            && row["availability"] == "ready")
                    { return Err("invalid_request".into()); }
                }
                if let Some(parent) = choose_directory(owner, if chinese { "选择视频导出目录" } else { "Choose a folder for the videos" })? {
                    check_path(&parent, true)?;
                    // Use a new filename for collisions. The atomic no-overwrite write also checks races.
                    for item in items {
                        let stem = &item.name[..item.name.len()-4];
                        let name = std::iter::once(item.name.clone()).chain((2..=999).map(|n| format!("{stem}-{n}.mp4")))
                            .find(|name| !parent.join(name).exists()).ok_or("export_exists")?;
                        write_output(&parent, name, Some(project.clone()), false, &mut |file| {
                            crate::persistence::copy_project_media(session, &project, &item.asset, file)
                        })?;
                    }
                    let _ = remember_directory(&directory_preference("video-save-directory.json")?, &parent);
                    directory = Some(parent);
                }
            }
            ExportAction::SaveText { name, content, project, chinese } | ExportAction::SaveSubtitles { name, content, project, chinese } => {
                if content.len() > MAX_TEXT { return Err("payload_too_large".into()); }
                let (format, key) = if subtitles {
                    let format = match Path::new(&name).extension().and_then(|ext| ext.to_str()) {
                        Some("srt") => SaveFormat::Srt, Some("vtt") => SaveFormat::Vtt,
                        _ => return Err("export_subtitle_format".into()),
                    };
                    (format, "subtitle-save-directory.json")
                } else if name.ends_with(".json") && serde_json::from_str::<serde_json::Value>(&content)
                    .ok().and_then(|v| v["format"].as_str().map(String::from)).as_deref()==Some("voxora.script.v2") {
                    (SaveFormat::ScriptJson, "text-save-directory.json")
                } else { (SaveFormat::Text, "text-save-directory.json") };
                let pref = directory_preference(key)?;
                let initial = read_directory(&pref);
                if let Some(target) = choose_destination(owner, &name, initial.as_deref(), chinese, format)? {
                    let parent = target.parent().ok_or("export_location")?;
                    check_path(parent, true)?;
                    let name = target.file_name().and_then(|file| file.to_str()).ok_or("export_name")?;
                    file_name(name)?;
                    let overwrite = target.exists();
                    if overwrite && matches!(format, SaveFormat::ScriptJson) { return Err("export_exists".into()); }
                    if overwrite && name.eq_ignore_ascii_case("reference.txt") && parent.join("profile.json").exists() {
                        return Err("export_source".into());
                    }
                    if !overwrite || confirm_overwrite(owner, &target, chinese, format) {
                        write_output(parent, name.to_owned(), project, overwrite, &mut |file| {
                            file.write_all(content.as_bytes()).map_err(|_| "export_io".into())
                        })?;
                        let _ = remember_directory(&pref, parent);
                        directory = Some(parent.to_owned());
                    }
                }
            }
        }
        result.directory = directory.map(|path| path.to_string_lossy().into_owned());
        Ok(result)
    })
    .await
    .map_err(|_| "export_io")?
}
