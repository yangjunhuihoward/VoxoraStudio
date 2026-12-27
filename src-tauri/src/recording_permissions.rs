use serde::{Deserialize, Serialize};
use std::{sync::mpsc, time::Duration};
use tauri::{State, WebviewWindow};
use webview2_com::{
    CoTaskMemPWSTR, GetNonDefaultPermissionSettingsCompletedHandler,
    Microsoft::Web::WebView2::Win32::*, SetPermissionStateCompletedHandler,
};
use windows::{
    core::{Interface, PCWSTR, PWSTR},
    Devices::Enumeration::{DeviceAccessInformation, DeviceAccessStatus, DeviceClass},
};
use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

pub struct RecordingOrigin(pub String);

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Device {
    Microphone,
    Camera,
}

impl Device {
    fn kind(self) -> COREWEBVIEW2_PERMISSION_KIND {
        match self {
            Self::Microphone => COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
            Self::Camera => COREWEBVIEW2_PERMISSION_KIND_CAMERA,
        }
    }

    fn windows_blocked(self) -> bool {
        let class = match self {
            Self::Microphone => DeviceClass::AudioCapture,
            Self::Camera => DeviceClass::VideoCapture,
        };
        matches!(
            DeviceAccessInformation::CreateFromDeviceClass(class)
                .and_then(|info| info.CurrentStatus()),
            Ok(DeviceAccessStatus::DeniedByUser | DeviceAccessStatus::DeniedBySystem)
        )
    }

    fn settings_uri(self) -> &'static str {
        match self {
            Self::Microphone => "ms-settings:privacy-microphone",
            Self::Camera => "ms-settings:privacy-webcam",
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Inspect,
    ResetDenial,
    OpenWindowsSettings,
}

#[derive(Serialize)]
pub struct PermissionStatus {
    profile_denied: Option<bool>,
    windows_blocked: bool,
}

fn saved_denial(
    settings: ICoreWebView2PermissionSettingCollectionView,
    origin: &str,
    device: Device,
) -> windows::core::Result<bool> {
    unsafe {
        let mut count = 0;
        settings.Count(&mut count)?;
        for index in 0..count {
            let setting = settings.GetValueAtIndex(index)?;
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            let mut state = COREWEBVIEW2_PERMISSION_STATE::default();
            setting.PermissionKind(&mut kind)?;
            setting.PermissionState(&mut state)?;
            if kind != device.kind() || state != COREWEBVIEW2_PERMISSION_STATE_DENY {
                continue;
            }
            let mut raw = PWSTR::null();
            setting.PermissionOrigin(&mut raw)?;
            let value = CoTaskMemPWSTR::from(raw).to_string();
            if tauri::Url::parse(&value)
                .is_ok_and(|url| url.origin().ascii_serialization() == origin)
            {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

#[tauri::command]
pub async fn recording_permission(
    window: WebviewWindow,
    origin: State<'_, RecordingOrigin>,
    device: Device,
    action: Action,
) -> Result<PermissionStatus, &'static str> {
    const UNAVAILABLE: &str = "recording_permission_unavailable";
    if window.label() != "main"
        || !window
            .url()
            .is_ok_and(|url| url.origin().ascii_serialization() == origin.0)
    {
        return Err(UNAVAILABLE);
    }
    if matches!(action, Action::OpenWindowsSettings) {
        let uri: Vec<u16> = device.settings_uri().encode_utf16().chain([0]).collect();
        let owner = window.hwnd().map_err(|_| UNAVAILABLE)?;
        let result = unsafe {
            ShellExecuteW(
                owner.0,
                std::ptr::null(),
                uri.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        return if result as isize > 32 {
            Ok(PermissionStatus {
                profile_denied: None,
                windows_blocked: false,
            })
        } else {
            Err("windows_privacy_settings_unavailable")
        };
    }

    let origin = origin.0.clone();
    let (send, receive) = mpsc::channel();
    window
        .with_webview(move |view| {
            let windows_blocked = device.windows_blocked();
            let profile = unsafe {
                view.controller()
                    .CoreWebView2()
                    .and_then(|core| core.cast::<ICoreWebView2_13>())
                    .and_then(|core| core.Profile())
                    .and_then(|profile| profile.cast::<ICoreWebView2Profile4>())
            };
            let Ok(profile) = profile else {
                let _ = send.send(if matches!(action, Action::Inspect) {
                    Ok(PermissionStatus {
                        profile_denied: None,
                        windows_blocked,
                    })
                } else {
                    Err(UNAVAILABLE)
                });
                return;
            };
            let callback_send = send.clone();
            let reset_profile = profile.clone();
            let callback = GetNonDefaultPermissionSettingsCompletedHandler::create(Box::new(
                move |result, settings| {
                    let denied = result
                        .ok()
                        .and_then(|_| settings)
                        .and_then(|settings| saved_denial(settings, &origin, device).ok());
                    if matches!(action, Action::Inspect) || denied == Some(false) {
                        let _ = callback_send.send(Ok(PermissionStatus {
                            profile_denied: denied,
                            windows_blocked,
                        }));
                    } else if denied == Some(true) {
                        let completion_send = callback_send.clone();
                        let completion =
                            SetPermissionStateCompletedHandler::create(Box::new(move |result| {
                                let _ = completion_send.send(
                                    result
                                        .map(|_| PermissionStatus {
                                            profile_denied: Some(false),
                                            windows_blocked,
                                        })
                                        .map_err(|_| UNAVAILABLE),
                                );
                                Ok(())
                            }));
                        let wide: Vec<u16> = origin.encode_utf16().chain([0]).collect();
                        if unsafe {
                            reset_profile.SetPermissionState(
                                device.kind(),
                                PCWSTR(wide.as_ptr()),
                                COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
                                &completion,
                            )
                        }
                        .is_err()
                        {
                            let _ = callback_send.send(Err(UNAVAILABLE));
                        }
                    } else {
                        let _ = callback_send.send(Err(UNAVAILABLE));
                    }
                    Ok(())
                },
            ));
            if unsafe { profile.GetNonDefaultPermissionSettings(&callback) }.is_err() {
                let _ = send.send(Err(UNAVAILABLE));
            }
        })
        .map_err(|_| UNAVAILABLE)?;
    tauri::async_runtime::spawn_blocking(move || receive.recv_timeout(Duration::from_secs(8)))
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(|_| UNAVAILABLE)?
}
