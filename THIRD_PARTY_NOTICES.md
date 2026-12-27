# Third-party notices

See backend-core/notices for component versions, licenses, attribution and the CPython terms. Additional license texts are included alongside this file. Preserve all notices when redistributing. Optional models, FFmpeg and inference runtimes are external. No rights to those assets are included.

## MPL 2.0 source availability

The following unmodified crates are available in source form under MPL 2.0. Download the indicated source archives without charge. The terms are in LICENSE.selectors.
- cssparser-0.38.0 https://static.crates.io/crates/cssparser/cssparser-0.38.0.crate
- cssparser-macros-0.7.1 https://static.crates.io/crates/cssparser-macros/cssparser-macros-0.7.1.crate
- dtoa-short-0.3.5 https://static.crates.io/crates/dtoa-short/dtoa-short-0.3.5.crate
- option-ext-0.2.0 https://static.crates.io/crates/option-ext/option-ext-0.2.0.crate
- selectors-0.41.0 https://static.crates.io/crates/selectors/selectors-0.41.0.crate

## Additional attributions

Microsoft Fluent UI icons use LICENSE.icons. Embla Carousel and its Autoplay and Fade modules use LICENSE.embla. The webview2-com, macros and sys crate texts are provided separately from LICENSE.webview2-sdk. See LICENSE.alloc-stdlib-0.3.0 for the Dropbox attribution. NSIS and the installer plugin notices are included.

# Voxora Studio third-party notices

The Windows distribution contains Voxora Studio, the core sidecar, and their application dependencies. Local AI model weights, pretrained assets, their independent runtimes, and external FFmpeg executables are outside the distribution.

## Application components

- Exact dependency inventories and supplied license texts accompany the sidecar under `backend-core/notices` for Python, frontend packages and Rust crates. The build includes `icons/LICENSE-FluentUI-MIT.txt` for the Microsoft Fluent UI icon assets.
- Windows and WebView2 are platform components. Any separately distributed WebView2 installer is governed by Microsoft terms.

## Optional local models and tools

Review date 2026-12-10. These entries describe separately installed components and document obligations for their use. Acknowledgement in the application does not authorize redistribution.

### Chatterbox Multilingual V3

Commercial use permitted with conditions · `chatterbox-multilingual-v3` · `5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18`

Publisher declares MIT for the weights. Preserve notices and watermarking. Review the exact external watermark dependency for distribution.
[Published package or build source](https://huggingface.co/ResembleAI/chatterbox/tree/5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18)

- Chatterbox Multilingual V3 (model weights) · MIT. Redistribution permitted. Revision `5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18`. Resemble AI Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://huggingface.co/ResembleAI/chatterbox/tree/5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18)
- Publisher-bundled voice encoder, S3Gen V3 and T3 (dependency) · MIT. Redistribution permitted. Revision `5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18`. Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://huggingface.co/ResembleAI/chatterbox/tree/5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18)
- Chatterbox TTS (runtime) · MIT. Redistribution permitted. Revision `0.1.7`. Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://github.com/resemble-ai/chatterbox/blob/ab55923c27757c90cfcc407baa57dc25a7d25217/LICENSE)
- PerTh watermarking dependency (dependency) · License unconfirmed. Redistribution unknown. Verify exact installed package and its notices separately. [License evidence](https://github.com/resemble-ai/Perth)
- PyTorch and TorchAudio (dependency) · BSD-3-Clause. Redistribution permitted. Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://github.com/pytorch/pytorch/blob/v2.8.0/LICENSE)
- Transformers (dependency) · Apache-2.0. Redistribution permitted. Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://github.com/huggingface/transformers/blob/main/LICENSE)

### DeepFilterNet3

Commercial use permitted with conditions · `deepfilternet` · `978576aa8400552a4ce9730838c635aa30db5e61` · Reviewed 2026-12-25

The fixed Windows offline kit installs the rebuilt CLI, the original embedded model and dependency notices together.
[Published package or build source](https://github.com/Rikorose/DeepFilterNet/releases/tag/v0.5.6)

- DeepFilterNet3 embedded checkpoint (model weights) · MIT OR Apache-2.0. Redistribution restricted. Revision `978576aa8400552a4ce9730838c635aa30db5e61`. Preserve MIT or Apache-2.0 notices. [License evidence](https://github.com/Rikorose/DeepFilterNet/commit/7b14b89)
- DeepFilterNet source (runtime) · MIT OR Apache-2.0. Redistribution permitted. Revision `0.5.6`. Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://github.com/Rikorose/DeepFilterNet/releases/tag/v0.5.6)
- Compiled Windows executable dependencies (dependency) · MIT OR Apache-2.0 and bundled component terms. Redistribution restricted. Revision `sha256:1b3d792f280cdbad48241b285f8cd7ad2f0f2b265efad551c0ca95db284ddf72`. Keep the pinned NOTICE-DeepFilterNet3.zip with the executable. [License evidence](https://github.com/Rikorose/DeepFilterNet/releases/tag/v0.5.6)

### FFmpeg and FFprobe (external build)

Commercial use permitted with conditions · `ffmpeg-external` · `9.1-essentials-gyan`

Read-only ffmpeg -version and -L identified the external installed build. FFmpeg and FFprobe are excluded from the installer.
[Published package or build source](https://www.gyan.dev/ffmpeg/builds/)

- Gyan Windows Essentials static FFmpeg (runtime) · GPL-3.0-or-later. Redistribution restricted. Revision `9.1`. GPL and version 3 are enabled. Shipment requires complete corresponding sources, build materials, notices and applicable third-party conditions. [License evidence](https://ffmpeg.org/legal.html)
- x264 and x265 GPL components (dependency) · GPL-2.0-or-later. Redistribution restricted. Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://ffmpeg.org/general.html)
- Native libraries and codec patent considerations (dependency) · License unconfirmed. Redistribution unknown. Verify exact compiled-library inventory and any applicable market-specific codec rights. [License evidence](https://www.gyan.dev/ffmpeg/builds/)

### Kokoro-82M v1.0 (English and Mandarin)

The separately published model and eSpeak releases use the approved split-delivery notices and corresponding source. The application installer does not bundle those assets. See the [verified delivery inventory](docs/verified-delivery-manifest.json).

Commercial use permitted with conditions · `kokoro-82m` · `f3ff3571791e39611d31c381e3a41a3af07b4987` · Reviewed 2026-12-25

Exact offline kit only. Retain Apache 2.0 notices and supply the matching GPL corresponding source with the Windows phonemizer.
[Published package or build source](https://huggingface.co/hexgrad/Kokoro-82M/tree/f3ff3571791e39611d31c381e3a41a3af07b4987)

- Hexgrad v1.0 checkpoint (model weights) · Apache-2.0. Redistribution restricted. Revision `f3ff3571791e39611d31c381e3a41a3af07b4987`. Retain Apache 2.0 terms, notices and modification history. [License evidence](https://huggingface.co/hexgrad/Kokoro-82M/blob/f3ff3571791e39611d31c381e3a41a3af07b4987/README.md)
- 20 English and 8 Mandarin voice tensors (model weights) · Apache-2.0. Redistribution restricted. Revision `f3ff3571791e39611d31c381e3a41a3af07b4987`. Retain upstream attribution and document the eight Mandarin NumPy conversions. Model asset terms do not grant third-party voice or likeness rights. [License evidence](https://huggingface.co/hexgrad/Kokoro-82M/blob/f3ff3571791e39611d31c381e3a41a3af07b4987/VOICES.md)
- ONNX Community quantized conversion (model weights) · Apache-2.0. Redistribution restricted. Revision `1939ad2a8e416c0acfeecc08a694d14ef25f2231`. Retain Apache 2.0 terms, notices and modification history. [License evidence](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/tree/1939ad2a8e416c0acfeecc08a694d14ef25f2231)
- ONNX Runtime CPU (runtime) · MIT. Redistribution restricted. Revision `1.32.0`. Retain notices and audit native third-party components. [License evidence](https://github.com/microsoft/onnxruntime/blob/v1.32.0/LICENSE)
- NumPy and native numerical libraries (dependency) · BSD-3-Clause and bundled terms. Redistribution restricted. Revision `2.2.6`. Review OpenBLAS and bundled notices separately. [License evidence](https://github.com/numpy/numpy/blob/v2.2.6/LICENSE.txt)
- Standalone eSpeak NG helper, DLL and language data (dependency) · GPL-3.0-or-later. Redistribution restricted. Revision `4870adfa25b1a32b4361592f1be8a40337c58d6c`. Distribute the exact corresponding source archive with the binary and preserve GPL and Sonic notices. [License evidence](https://github.com/espeak-ng/espeak-ng/tree/4870adfa25b1a32b4361592f1be8a40337c58d6c)

### OpenCV subject tracking

Commercial use permitted with conditions · `opencv-tracking` · `4.12.0.88` · Reviewed 2026-12-13

Review covers the standard headless wheel and its bundled frontal-face classifier. No contrib modules or CUDA distribution installed.
[Published package or build source](https://pypi.org/project/opencv-python-headless/4.12.0.88/)

- OpenCV (source code) · Apache-2.0. Redistribution permitted. Revision `4.12.0`. Preserve license, copyright and applicable notices. [License evidence](https://github.com/opencv/opencv/blob/4.12.0/LICENSE)
- OpenCV frontal-face Haar cascade (model weights) · Intel permissive license. Redistribution permitted. Revision `4.12.0`. Preserve license, copyright and applicable notices. [License evidence](https://github.com/opencv/opencv/blob/4.12.0/data/haarcascades/haarcascade_frontalface_default.xml)
- opencv-python-headless and bundled Windows native components (dependency) · MIT AND Apache-2.0 AND LGPL-2.1-or-later. Redistribution unknown. Revision `4.12.0.88`. Separate runtime. Preserve third-party notices and fulfill applicable corresponding-source and relinking obligations before any redistribution. [License evidence](https://github.com/opencv/opencv-python/blob/88/LICENSE-3RD-PARTY.txt)
- NumPy, OpenBLAS and bundled notices (dependency) · BSD-3-Clause and bundled terms. Redistribution unknown. Revision `2.2.6`. Preserve license, copyright and applicable notices. [License evidence](https://github.com/numpy/numpy/blob/v2.2.6/LICENSES_bundled.txt)

### PySceneDetect

Commercial use permitted with conditions · `pyscenedetect` · `0.7.4` · Reviewed 2026-12-13

Content-based scene segmentation runs locally on the CPU. No checkpoints are required.
[Published package or build source](https://pypi.org/project/scenedetect-headless/0.7.4/)

- PySceneDetect (source code) · BSD-3-Clause. Redistribution permitted. Revision `0.7.4`. Preserve license, copyright and applicable notices. [License evidence](https://www.scenedetect.com/license/)
- opencv-python-headless and bundled Windows native components (dependency) · MIT AND Apache-2.0 AND LGPL-2.1-or-later. Redistribution unknown. Revision `4.12.0.88`. Separate runtime. Preserve third-party notices and fulfill applicable corresponding-source and relinking obligations before any redistribution. [License evidence](https://github.com/opencv/opencv-python/blob/88/LICENSE-3RD-PARTY.txt)
- NumPy, OpenBLAS and bundled notices (dependency) · BSD-3-Clause and bundled terms. Redistribution unknown. Revision `2.2.6`. Preserve license, copyright and applicable notices. [License evidence](https://github.com/numpy/numpy/blob/v2.2.6/LICENSES_bundled.txt)

### Silero VAD

Commercial use permitted · `silero-vad` · `63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01`

Silero confirms the model grant covers the ONNX file. Runtime checks pin its hash.
[Published package or build source](https://github.com/snakers4/silero-vad/releases/tag/v6.3)

- Silero VAD 6.3 ONNX (model weights) · MIT. Redistribution permitted. Revision `63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01`. Silero Team Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://github.com/snakers4/silero-vad/discussions/817)
- Silero VAD source (runtime) · MIT. Redistribution permitted. Revision `6.3`. Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://github.com/snakers4/silero-vad/blob/v6.3/LICENSE)
- ONNX Runtime (dependency) · MIT. Redistribution permitted. Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://github.com/microsoft/onnxruntime/blob/v1.24.4/LICENSE)

### Whisper Large-v3-Turbo

Commercial use permitted · `whisper-large-v3-turbo` · `0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf`

Pinned CTranslate2 conversion. CPU INT8 is an execution mode under the original terms.
[Published package or build source](https://huggingface.co/dropbox-dash/faster-whisper-large-v3-turbo/tree/0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf)

- Whisper Large-v3-Turbo (model weights) · MIT. Redistribution permitted. Revision `0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf`. OpenAI and dropbox-dash Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://huggingface.co/dropbox-dash/faster-whisper-large-v3-turbo/tree/0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf)
- Original OpenAI Whisper weights (dependency) · MIT. Redistribution permitted. Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://huggingface.co/openai/whisper-large-v3-turbo)
- Faster-Whisper (runtime) · MIT. Redistribution permitted. Revision `1.2.1`. Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://github.com/SYSTRAN/faster-whisper/blob/v1.2.1/LICENSE)
- CTranslate2 (dependency) · MIT. Redistribution permitted. Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://github.com/OpenNMT/CTranslate2/blob/master/LICENSE)

### Whisper Small

Commercial use permitted · `whisper-small` · `536b0662742c02347bc0e980a01041f333bce120`

Pinned CTranslate2 conversion. CPU INT8 is an execution mode under the original terms.
[Published package or build source](https://huggingface.co/Systran/faster-whisper-small/tree/536b0662742c02347bc0e980a01041f333bce120)

- Whisper Small (model weights) · MIT. Redistribution permitted. Revision `536b0662742c02347bc0e980a01041f333bce120`. OpenAI and Systran Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://huggingface.co/Systran/faster-whisper-small/tree/536b0662742c02347bc0e980a01041f333bce120)
- Original OpenAI Whisper weights (dependency) · MIT. Redistribution permitted. Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://huggingface.co/openai/whisper-small)
- Faster-Whisper (runtime) · MIT. Redistribution permitted. Revision `1.2.1`. Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://github.com/SYSTRAN/faster-whisper/blob/v1.2.1/LICENSE)
- CTranslate2 (dependency) · MIT. Redistribution permitted. Retain the applicable license, copyright and notices. Identify modifications when required. [License evidence](https://github.com/OpenNMT/CTranslate2/blob/master/LICENSE)
