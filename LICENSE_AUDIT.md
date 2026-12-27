# Release licensing

Voxora Studio application source is available under the [Apache License, Version 2.0](LICENSE). The project's license does not replace third-party licenses. The candidate remains INTERNAL-HOLD while release acceptance is incomplete.

- The installer contains application files and their normal dependencies. Model weights and optional native and Python runtimes are delivered separately. Follow [third-party notices](THIRD_PARTY_NOTICES.md) and the [artifact-specific audit](backend/model-license-audit.json).
- All 28 pinned Kokoro voices and the model are covered by the reviewed Apache 2.0 terms. The independent eSpeak NG phonemizer delivery includes the matching GPL corresponding source and notices. Public HTTPS delivery must offer both runtime and source.
- Chatterbox TTS and Voice Conversion use the same retained model. Distribution remains gated until the exact package, PerTh watermarking, Pillow protections, and applicable dependency source and notice obligations are complete.
- FFmpeg and FFprobe are separate executables; preserve their licenses, notices, build files and exact corresponding source, including the selected static libraries. The locally qualified FFmpeg build stays outside the desktop package until it clears security.
- Retain the four Tools. DeepFilterNet3 uses the fixed Windows CLI and notices. Silero VAD shares the verified Python runtime. PySceneDetect and OpenCV remain gated pending the exact repaired Windows media runtime.
- OpenAI API access requires the user's eligible account, credentials, and explicit consent. External service terms apply independently.

References: [FFmpeg licensing](https://ffmpeg.org/legal.html), [Apache license](https://www.apache.org/licenses/LICENSE-2.0), [OpenAI service terms](https://openai.com/policies/services-agreement/).
