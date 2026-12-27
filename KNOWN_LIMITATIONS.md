# Remaining release gates

- Chatterbox synthesis, preview and conversion passed with the candidate CPU worker and its ImageMath restriction. PyTorch and NumPy are fetched directly from their publishers. The Voxora kit omits those wheels and their native libraries.
- Kokoro uses the verified versioned GitHub model and eSpeak releases. Clean-cache public HTTPS installation, restart and all 28 voices passed. Microsoft VC++ x64 may require a separately run vendor prerequisite on a fresh machine.
- OpenCV Subject Tracking and PySceneDetect remain visible. The repaired source-built OpenCV passed local MP4 and WebM qualification. The reviewed Windows kit is installed through AI Manager.
- FFmpeg and FFprobe require separate, source-matched distribution. The source-matched patched pair has passed managed local import and media processing.
- The clean NSIS install, upgrade and uninstall lifecycle and development isolation require an isolated Windows test environment. Portable desktop testing is a separate acceptance step.
- Chatterbox, DeepFilterNet3, OpenCV, PySceneDetect and the managed FFmpeg/FFprobe pair require reviewed local delivery kits. No public kit endpoint is configured for them.
- The staged DeepFilterNet3 installer retries bounded Windows sharing conflicts during the final verified-file rename. If a lock persists, close the process holding the runtime and retry. Repeated failures use the runtime-lock message.
- The installer is unsigned.
