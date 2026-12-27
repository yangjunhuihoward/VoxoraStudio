# Windows x64 NSIS manual acceptance

Status: **NOT VERIFIED**. Record the tester, Windows build, installer filenames and SHA-256, date, and Pass/Fail/Blocked for each step. Test with synthetic media, dummy profiles, and a disposable Windows x64 VM or equivalent isolated test computer. Use a VM snapshot before installation and one before upgrade. An optional release-only test Windows account helps separate user profiles but is insufficient on its own for uninstall isolation. The test must include a disposable copy of the development build and synthetic development data for the coexistence checks.

## Before starting

- Verify both installers against their adjacent SHA256SUMS.txt with PowerShell Get-FileHash -Algorithm SHA256. Record the old and candidate installed versions and build identifiers. Keep a copy of the portable package outside both installations.
- Record the development executable SHA-256, app identifier, install path, AppData and WebView2 paths, model/runtime paths, settings and session roots, Windows installed-app entries and shortcuts. Put distinguishable synthetic canary project, recording and Voice Profile files in the disposable test profile. Record their checksums. Do not copy the daily user's application data or credentials.
- Use the regular installation mode for your account. Abort and capture the displayed paths if the candidate offers the development location.

## Criteria and result

| Test | Evidence to record | Result |
| --- | --- | --- |
| Clean install | Install into an empty Release path. Capture installer output, installed-app display name, shortcuts, and release path. Confirm development hashes and paths are unchanged. | NOT VERIFIED |
| First launch | Open release from Start Menu. Verify Core and AI Manager load with a separate process and data root. Confirm release offers the approved catalog, and that six excluded models and Edge TTS are absent. | NOT VERIFIED |
| Quick Install | Start with empty release model/runtime/cache directories. Note download totals and which components are unavailable. Exercise cancel then resume. Verify integrity and actual Ready state. Quick Install must not acquire Whisper Large-v3-Turbo or Chatterbox. A component blocked by a release gate makes the corresponding acceptance step Blocked. | NOT VERIFIED |
| Model lifecycle | Install and run Whisper Small, Whisper Large-v3-Turbo, Kokoro and Chatterbox as each route becomes approved. Capture AI Manager actions and output. For Chatterbox verify TTS, selected Voice Profile, conversion preview and export. Remove and reinstall one shared-runtime model and ensure other models still work. Verify the four supporting tools and FFmpeg/FFprobe. | NOT VERIFIED |
| Restart | Restart Release, then reboot Windows. Verify Ready status, synthetic voice profiles, settings, projects and recovery. Rerun a small sample. | NOT VERIFIED |
| Side by side | Launch development and release simultaneously. Capture distinct Core processes, ports, single-instance locks, WebView2 profiles, data roots, shortcut and uninstall identities. Close each app independently. Compare development hashes, model paths, canary files and settings. | NOT VERIFIED |
| Upgrade | Install the approved previous release in a clean VM snapshot, create synthetic Release artifacts, then run the candidate installer. Verify program version, distinct binary hash, preserved projects/settings, restart and no development changes. If both installers advertise the same product version, record that only same-version reinstall was tested. Leave previous-version upgrade NOT VERIFIED until a valid version pair exists. | NOT VERIFIED |
| Uninstallation and data preservation | Remove only Voxora Studio Release through Windows Installed Apps. Verify only the release uninstall entry, installed binaries and release shortcuts are removed. Check retained projects, recordings, profiles, model data and saves against your pre-uninstall list and documented uninstall behavior. Reopen development and confirm its original hashes, files and functionality. | NOT VERIFIED |

Rollback in the isolated environment by restoring the VM snapshot. Save screenshots and checksums under a local test directory without credentials or personal data. Keep INTERNAL-HOLD for any mandatory step that remains Blocked, Fail or NOT VERIFIED.
