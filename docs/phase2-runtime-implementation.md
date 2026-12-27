# Current release runtime delivery

This candidate is INTERNAL-HOLD. The app bundle excludes model weights and independent inference runtimes. Whisper Small and Silero VAD share the pinned CPU Python runtime. Whisper Large-v3-Turbo is an optional AI Manager installation using the same runtime. Quick Install does not select Turbo.

Kokoro and DeepFilterNet3 accept only the fixed local kits through AI Manager. Quick Install uses a supplied kit from the independent release cache. Kokoro includes all 28 voices and installs the matching GPL corresponding-source archive alongside the native phonemizer. Its HTTPS acquisition code requires an approved immutable distribution directory. The current candidate has no configured public origin. DeepFilterNet3 retains the fixed Windows executable and its pinned notice archive. The candidate keeps all 14 retained components, including options whose product installation remains gated.

The PyAV Windows vendor build confirms the newer libvpx source, but its FFmpeg 9.0.2 tree does not contain the four tracked security fixes. OpenCV and PySceneDetect remain gated. FFmpeg and FFprobe managed acquisition remains held until corresponding source for the exact compiled binaries is complete. The remaining optional-model approvals are component-specific.

The desktop can be validated from an isolated profile. Fresh NSIS installation, upgrade and uninstallation still require an isolated Windows environment. Product licensing and public distribution remain subject to owner approval.
