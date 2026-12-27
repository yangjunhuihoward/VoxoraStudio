# 1.0.0 INTERNAL-HOLD

This Windows x64 candidate uses a separate release desktop identity and local data directory. It retains Kokoro, Chatterbox TTS and Voice Conversion, Whisper Small, Whisper Large-v3-Turbo, Silero VAD, DeepFilterNet3, OpenCV Subject Tracking and PySceneDetect. The shared Python AI Runtime and standalone FFmpeg and FFprobe are supporting components. The existing B2 and production workflows remain available. See [component scope and delivery status](docs/final-release-scope.md).

OpenVoice/MeloTTS, CosyVoice, IBM Granite Speech, Qwen3-TTS, VoxCPM2 and ZONOS3-Mini are excluded from the release product. Historical user files are preserved.

The application source is under Apache 2.0. Retained components have separate licenses and readiness gates. The local candidate is unsigned and remains INTERNAL-HOLD pending Windows lifecycle, security and delivery acceptance.

DeepFilterNet3 installation now tolerates short Windows file-sharing conflicts during final placement of verified files. Public kit delivery for DeepFilterNet3, Chatterbox, OpenCV, PySceneDetect and FFmpeg/FFprobe remains pending. See [remaining release gates](KNOWN_LIMITATIONS.md).

Fresh imports now pin the path-remapped DeepFilterNet3, OpenCV/PySceneDetect and FFmpeg/FFprobe releases, and the updated Chatterbox source correspondence. Existing verified installations retain their earlier attested hashes. These kits require separately approved hosting for internet-only setup.
