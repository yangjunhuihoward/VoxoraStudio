# Final Phase 2 scope

The Windows release keeps the following application capabilities and separately installed components.

| Component | Delivery status |
| --- | --- |
| Whisper Small | Default STT in Quick Install. |
| Whisper Large-v3-Turbo | Optional installation in AI Manager. |
| Kokoro-82M and all 28 approved voices | Quick Install uses the verified versioned GitHub releases for model and eSpeak assets, with pinned publisher dependencies. A reviewed local kit remains supported. |
| Chatterbox TTS and Voice Conversion | Retained in AI Manager. Reviewed local kit, plus hash-pinned PyTorch and NumPy fetched directly from their publishers after consent. |
| Silero VAD | Quick Install with shared Python AI Runtime. |
| DeepFilterNet3 | Verified, separate offline kit. Quick Install can use the kit when present. |
| OpenCV Subject Tracking and PySceneDetect | Both mandatory Tools remain in AI Manager. Reviewed shared Windows kit installed by AI Manager. |
| FFmpeg and FFprobe | Separate supporting tools. The reviewed source-matched Windows kit is installed by AI Manager local import. |
| Shared Python AI Runtime | Installed on demand for the approved components that declare it. |
| OpenAI API | Optional account-bound Cloud APIs integration, governed by consent. |
| Existing B2, Voice Profiles, Preview, Export, and production workflows | Retained. |

The independent release excludes OpenVoice/MeloTTS, CosyVoice, IBM Granite Speech, Qwen3-TTS, VoxCPM2 and ZONOS3-Mini. Existing exclusions also remain in effect. Historical project data can still contain older engine identifiers. Catalog exclusion neither transfers nor removes that data.

The application source uses Apache 2.0. Third-party license records and obligations are maintained separately. The candidate stays INTERNAL-HOLD pending actual product and Windows installation acceptance.
