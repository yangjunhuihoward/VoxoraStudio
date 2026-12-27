# Windows local inference and media tools

Internal candidate, 24 December 2026. Approval for installation on a user's own computer is separate from permission to distribute runtimes, weights, generated voices or installers. This source tree does not supply those optional artifacts.

## Whisper Small

The [Systran conversion](https://huggingface.co/Systran/faster-whisper-small/tree/536b0662742c02347bc0e980a01041f333bce120) and [OpenAI Whisper](https://github.com/openai/whisper/blob/main/LICENSE) identify MIT terms. Keep the copyright and permission notices. Only this conversion revision is selected for Windows CPU installation. See backend/worker_lock.py for exact upstream URLs, sizes and SHA-256 digests. The independent worker downloads Python 3.12.16 from Astral, then 24 wheels from PyPI. The interpreter also contains its own standard library and bootstrap packages. Retain their notices, including native library notices. The application passes decoded PCM to Faster-Whisper 1.2.1. Direct PyAV file decoding and GPU selection are outside this validation.

## External media tools

1. On Windows x64, obtain the release essentials ZIP directly from [Gyan](https://www.gyan.dev/ffmpeg/builds/) and compare its SHA-256 with the publisher's checksum for that exact archive. The validated 9.1 ZIP had SHA-256 b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd. A moving release URL may return a later version.
2. Extract the archive with its notices into a folder you control. Add its bin directory to your user PATH and restart the app. Both ffmpeg.exe and ffprobe.exe must be available. Check the locations with Get-Command and the versions with the -version option.
3. The external programs run separately. The validated archive is excluded from the installer. See the [FFmpeg legal guidance](https://ffmpeg.org/legal.html) before any redistribution.

## Voice models

- The [Kokoro model card](https://huggingface.co/hexgrad/Kokoro-82M) describes Apache-2.0 weights. The CPU evaluation used the ONNX Community conversion at 1939ad2a8e416c0acfeecc08a694d14ef25f2231 and am_michael. The [loader](https://github.com/thewh1teagle/espeakng-loader) and [eSpeak NG](https://github.com/espeak-ng/espeak-ng/blob/master/COPYING) have separate terms. The evaluated Windows loader wheel did not contain a named license file. Do not infer speaker endorsement, third-party likeness rights or redistribution clearance from the model card.
- The release adapter generated 97 English clips with the ONNX graph. The existing alignment, pacing, B2 optimization and assembly functions completed a full 27,314-frame export. The optimizer retained the source timeline. This does not establish that a non-identity B2 candidate won, that every word is correct or that the UI was exercised.
- [WavMark](https://huggingface.co/M4869/WavMark) now identifies MIT terms and its published LFS digest matches the OpenVoice adapter's watermark checkpoint. This does not establish safe loading of a pickle or validate the rest of the conversion chain.
- [PerTh](https://github.com/resemble-ai/Perth/blob/master/LICENSE) publishes an MIT license. The pinned Chatterbox project references a moving PerTh master branch. Pin and review the actual dependency and watermark assets before enabling it. Keep watermarking intact.

## Follow-up on the internal candidate

The first pass retained the source timeline because each of the three nonconservative candidates exceeded the allowed anchor drift at cue 73. Regenerating only cues 73 through 76 at 115 percent gave the unchanged optimizer a feasible B2 plan. No script text was removed. The optimizer chose a 912-point map. All 27,314 frames were present, with maximum presentation error of one 48 kHz tick. Video and audio both measured 892.195583 seconds. The median absolute anchor error was 0.729 s, the maximum was 3.8 s and 19 of 97 cues exceeded 2 s. No clip overlapped. This is functional backend evidence. A human should review timing and intelligibility before using the narration.

A second isolated Kokoro environment passed the actual production worker probe and synthesis using ONNX Runtime 1.24.4, NumPy 2.2.6 and espeakng-loader 0.2.4. The first full synthesis used ONNX Runtime 1.32.0. Both used the same verified graph. The two runs are separate from app-based installation.

Chatterbox at ab55923c27757c90cfcc407baa57dc25a7d25217 used PerTh at ff1c8ac55a976971245cdd53c18d6131ca00d993. Five model assets passed SHA-256 checks. CPU synthesis returned 2.56 s at 24 kHz. Chatterbox and the separate OpenVoice V2 converter each produced 409,200 samples at 48 kHz from synthetic fixtures with watermark paths enabled. Neither a watermark detection score nor speaker similarity was measured. OpenVoice conversion used a dedicated dependency set. Its complete MeloTTS stack has not passed installation.

The package metadata review flagged entries for Torch 2.6.0 and 2.8.0, Transformers 5.2.0 and 4.57.3, Diffusers 0.29.0 and other transitive packages. A listed advisory needs an applicability review and does not prove an affected application path. Do not enable the affected runtime families until the adapter pins and relevant advisory findings have been reconciled. No blanket approval applies to TTS, conversion, archive import or new model revisions.
