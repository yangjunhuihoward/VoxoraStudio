# Clean Windows manual acceptance

Record tester, OS build, hardware, package digest, elapsed time, screenshots, PASS, FAIL or BLOCKED and defect IDs. Use disposable data only. Never weaken Windows policy.

1. Restore a clean Windows 10 or 11 x64 VM with no shared drives, development tools, credentials, models, FFmpeg or old profiles. Verify hashes and Authenticode status. Snapshot the machine.
2. Launch NSIS offline under a normal account. Record SmartScreen, UAC, install path, shortcuts, desktop icon policy and uninstall registration. Confirm no existing application is overwritten.
3. Check missing WebView2 and VC++ prerequisites separately. Install legitimate Microsoft prerequisites only. Launch from Start Menu. Verify the Release identity, empty user data, empty profiles, no model readiness, no database requirement, no automatic requests and no saved credentials.
4. Test missing FFmpeg and FFprobe. Provision an eligible external pair and record build configuration and codecs. Relaunch. Open media, detach audio and save. Check missing files, corrupt input, read-only destination and a small test disk.
5. Check all six menus, both languages, light and dark themes and actual Windows scaling at 100%, 125% and 150% at 1440x900 and 1024x640. Cover keyboard navigation and fullscreen.
6. Record an isolated window with a consented physical microphone and actual loopback. Pause, resume, stop, play, seek, trim, save, reopen and compare hashes. Create a disposable Voice Profile. Verify directory selection and application restart recovery.
7. Confirm unapproved downloads, activation, package import, update and restoration are rejected. In a later cleared build check each approved engine for license presentation, runtime setup, progress, cancellation, interrupted download recovery, integrity, CPU and available GPU inference, removal and reinstall.
8. Once TTS is cleared, run a 15-minute authorized lesson through transcription, script import, generation, B2, preview, save, reimport and restart. Verify result IDs, frame order, bilingual selectable tracks, converted audio timing, repeated jobs, crash recovery, disk and memory use. Hash originals again.
9. Test upgrade from a disposable older release. Uninstall in Settings. Verify shortcuts and binaries are removed and user files remain. Reinstall and repeat first launch. Restore the clean VM snapshot.
10. Withhold approval if any required item is failed or blocked. Repeat with the exact signed distribution before release.
