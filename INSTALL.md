# Isolated Windows evaluation

Verify the supplied SHA-256 checksums. Evaluate the unsigned candidate in a disposable Windows x64 environment with Microsoft WebView2 Evergreen and VC++ x64 prerequisites. The release uses the Voxora Studio Release application identity and local data directory.

## Quick Install

The first-launch dialog and AI Manager overflow menu use the same installation review, cancellation and recovery workflow. The plan can acquire Whisper Small, the shared Python AI Runtime, Silero VAD and Kokoro. With the corresponding reviewed local kits staged, it can also install DeepFilterNet3, OpenCV Subject Tracking and PySceneDetect. Install the paired media tools from their reviewed kit. The dialog reports verified component status, download estimates and available disk space. Verified cache entries can be reused after interruptions. Whisper Large-v3-Turbo is installed separately in AI Manager.

All four Tools remain visible in AI Manager. OpenCV Subject Tracking and PySceneDetect share the verified runtime and can be managed independently. Chatterbox is installed separately in AI Manager from a reviewed kit with hash-pinned direct publisher downloads.

The current application installer and Portable ZIP omit local AI weights and inference runtimes. FFmpeg and FFprobe use their separately installed, reviewed Windows kit. External-tool discovery remains available. See [component scope](docs/final-release-scope.md) and [remaining release gates](KNOWN_LIMITATIONS.md).

See the [NSIS manual acceptance checklist](docs/nsis-manual-acceptance.md) for clean installation, upgrade, uninstall and development isolation.

See the [verified delivery inventory](docs/verified-delivery-manifest.json) for versioned Kokoro downloads and hashes, and for the reviewed filenames and hashes of the local kits. The inventory does not contain those runtime payloads.

The path-remapped kits now use the hashes in the delivery inventory. Earlier verified installations retain their existing compatibility. Fresh imports use the new kit hashes, with the filenames shown in the inventory. Public hosting for these kits is not yet configured.

## Managed Windows media tools

For the paired FFmpeg and FFprobe qualification kit, keep the exact reviewed ZIP
next to its model.json. In AI Manager, use the existing local import action and
select model.json. The release verifies the matching binaries and corresponding
source archive together, then stores them in its own runtime directory. Restart
to recheck discovery in a fresh Core session. The application installer and
Portable ZIP exclude the kit. The original external-tool discovery remains
available when the managed pair has never been installed.
