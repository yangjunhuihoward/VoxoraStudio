"""Automatic, non-destructive media preparation for transcription jobs."""

from array import array
from dataclasses import dataclass
import hashlib
import json
import logging
import math
import os
from pathlib import Path
import shutil
from statistics import median
import sys
import time
import wave
from uuid import uuid4

from database import ProjectError
from production_media import execute
from schemas import EngineManifest, License, LicenseRecord, ModelManifest, Runtime
from storage import safe_child
from supporting_tools import OCR, OCR_FILES, SCENES, TRACKING, VISION_RUNTIME, VISION_TOOLS, marker


log = logging.getLogger("voxora")
VAD = "silero-vad"
DENOISE = "deepfilternet"
ALIGN = "whisperx-alignment"
SEPARATE = "demucs-htdemucs"
RATE = 16000
PIPELINE_VERSION = 1
MAX_CACHE_BYTES = 384 * 1024**2
MAX_CACHE_ENTRY = 48 * 1024**2
SOURCE_TOOLS = (VAD, DENOISE, ALIGN)
WORKFLOWS = {
    "audio_to_text": {"transcribe": SOURCE_TOOLS},
    "video_to_text": {"transcribe": SOURCE_TOOLS},
    "video_polishing": {"transcribe": SOURCE_TOOLS, "polish": (), "render_video": (SEPARATE,)},
    "video_translation": {"transcribe": SOURCE_TOOLS, "translate": (), "render_video": (SEPARATE,)},
}


def stage_tools(media, operation):
    return {tool for workflow, stages in WORKFLOWS.items() if workflow.startswith(f"{media}_")
            for tool in stages.get(operation, ())}


@dataclass(frozen=True)
class Tool:
    name: str
    publisher: str
    capability: str
    release: str
    revision: str
    source: str
    source_license: str
    weights_license: str
    folder: str
    files: tuple = ()
    blocked: bool = False


TOOLS = {
    VAD: Tool("Silero VAD", "Silero", "speech_activity_detection", "6.3",
              "63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01", "https://github.com/snakers4/silero-vad/releases/tag/v6.3",
              "MIT", "MIT", "silero-vad-6.3", (
                  ("silero_vad.onnx", 2204103, "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31"),
              )),
    DENOISE: Tool("DeepFilterNet3", "DeepFilterNet", "noise_reduction", "0.5.6",
                  "978576aa8400552a4ce9730838c635aa30db5e61", "https://github.com/Rikorose/DeepFilterNet/releases/tag/v0.5.6",
                  "MIT OR Apache-2.0", "MIT OR Apache-2.0", "deepfilternet-0.5.6-voxora-win1", (
                      ('deep-filter.exe', 28612096, '1b3d792f280cdbad48241b285f8cd7ad2f0f2b265efad551c0ca95db284ddf72'),
                      ('NOTICE-DeepFilterNet3.zip', 561528, '4a1c17e0696a14c04e2eff7776f3ca99b19766eba019c5fa80386a75383cb7db'),
                  )),
    ALIGN: Tool("WhisperX · English alignment", "WhisperX", "audio_alignment", "3.8.6",
                "22aad52d435eb6dbaf354bdad9b0da84ce7d6156",
                "https://huggingface.co/facebook/wav2vec2-base-960h/tree/22aad52d435eb6dbaf354bdad9b0da84ce7d6156",
                "BSD-2-Clause", "Apache-2.0", "whisperx-en-22aad52d435eb6dbaf354bdad9b0da84ce7d6156", (
                    ("model.safetensors", 377607901, "8aa76ab2243c81747a1f832954586bc566090c83a0ac167df6f31f0fa917d74a"),
                    ("config.json", 1596, "d3ec255c063d9f95057b553b19c20135b259875834a4fe9deb218a6be25b4cf3"),
                    ("preprocessor_config.json", 159, "b225d617c025463b9e157e06afea8b90dc7078fc70b013c533328423e0486b4a"),
                    ("special_tokens_map.json", 85, "bb7068de1150661a10b55f9e4b12a0e77af8bf91f5e45e1b58afaf1d0e17f675"),
                    ("tokenizer_config.json", 163, "dc790594f5bc351a4311c6624f40acd95850d4aaf2a5cb3c656c9b610720b608"),
                    ("vocab.json", 291, "19727f8944fe6459fc3f240ae2c198395b740f6a029bd23e06656266b83bcf64"),
                )),
    SEPARATE: Tool("Demucs v4 · HTDemucs", "Meta", "audio_separation", "4.0.1",
                   "htdemucs-v4", "https://github.com/facebookresearch/demucs", "MIT",
                   "Scientific use only", "demucs-htdemucs", blocked=True),
}
for _key, _tool in VISION_TOOLS.items():
    _marker = marker(_key)
    TOOLS[_key] = Tool(_tool.label, _tool.publisher, _tool.capability, _tool.release, _tool.revision,
                       _tool.source, _tool.license, "Apache-2.0" if _key == OCR else "",
                       _key, (("installed.txt", len(_marker), hashlib.sha256(_marker).hexdigest()),) +
                       (tuple((name, size, digest) for name, _, _, _, size, digest in OCR_FILES)
                        if _key == OCR else ()))


def digest(path, check):
    sha = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(4 * 1024**2), b""):
            check()
            sha.update(block)
    return sha.hexdigest()


def bounds(path):
    with wave.open(str(path), "rb") as source:
        if (source.getnchannels(), source.getsampwidth(), source.getframerate()) != (1, 2, RATE):
            raise ValueError("Expected 16 kHz mono PCM")
        return source.getnframes()


def stationary_noise(pcm, speech):
    """Require measured voiced audio and a sustained, broadband noise floor in gaps."""
    if not speech:
        return False
    with wave.open(str(pcm), "rb") as source:
        span = source.getnframes() / RATE
        gaps = [(first + .12, last - .12) for first, last in zip(
            [0, *(end for _, end in speech)], [*(start for start, _ in speech), span]
        ) if last - first >= .45]
        noise, voiced, correlations = [], [], []
        for spans, destination in ((gaps, noise), (speech, voiced)):
            for start, end in spans[:60]:
                if end - start < .12:
                    continue
                for fraction in (.15, .50, .85):
                    offset = int((start + (end - start - .10) * fraction) * RATE)
                    source.setpos(offset)
                    samples = array("h", source.readframes(RATE // 10))
                    if len(samples) < RATE // 10:
                        continue
                    power = sum(x * x for x in samples) / len(samples)
                    destination.append(10 * math.log10(max(power, 1) / (32768**2)))
                    if destination is noise and power > 1:
                        correlations.append(abs(sum(x * y for x, y in zip(samples, samples[1:])) / (power * len(samples))))
    if len(noise) < 3 or not voiced or not correlations:
        return False
    floor = median(noise)
    snr = median(voiced) - floor
    return floor >= -46 and 7 <= snr <= 24 and median(abs(level - floor) for level in noise) <= 3 and median(correlations) < .62


def recognition_clips(speech, seconds):
    """Pad speech boundaries without cutting or shifting the actual PCM."""
    clips = []
    for first, last in speech:
        start, end = max(0, first - .24), min(seconds, last + .24)
        if clips and start - clips[-1][1] <= .2:
            clips[-1][1] = end
        else:
            clips.append([start, end])
    speech_seconds = sum(end - start for start, end in clips)
    if speech_seconds < .35 or len(clips) > 3000:
        return None
    if speech_seconds >= seconds - .25:
        return [0.0, seconds]
    return [timestamp for pair in clips for timestamp in pair]


class MediaProcessing:
    def __init__(self, storage, registry, media, *, release_catalog=False):
        self.media = media
        self.managed_media_runtimes = storage.paths["runtimes"]
        self.store = safe_child(storage.paths["cache"], "media-assist-v1")
        self.store.mkdir(exist_ok=True)
        self.models = Path(os.environ.get("VOXORA_MODEL_DIRECTORY") or storage.paths["models"])
        self.runtimes = Path(os.environ.get("VOXORA_RUNTIME_DIRECTORY") or storage.paths["runtimes"])
        self.ready = {}
        self.release_catalog = release_catalog
        self.release_runtime_check = None
        from release_policy import cleared, retained
        self.active = {key: spec for key, spec in TOOLS.items()
                       if not release_catalog or retained(key, key, spec.revision)}
        for tool, definition in self.active.items():
            if tool in registry.engines or (tool, definition.revision) in registry.models:
                continue
            available = (not release_catalog or cleared(tool, tool, definition.revision)) and self.is_installed(tool, definition)
            self.ready[tool] = available
            self.register(registry, tool, definition, available)

    def model(self, tool, definition=None):
        definition = definition or self.active[tool]
        folder = definition.folder
        if self.release_catalog and tool in (SCENES, TRACKING):
            folder = f"{folder}-252f66b"
        return safe_child(self.runtimes if tool == DENOISE else self.models, folder)

    def runtime(self, tool):
        if tool == DENOISE:
            return safe_child(self.model(tool), "deep-filter.exe")
        if self.release_catalog and tool == VAD and os.name == "nt":
            return safe_child(safe_child(self.runtimes, "faster-whisper"), "python.exe")
        runtime = VISION_RUNTIME if tool in VISION_TOOLS else "whisperx" if tool == ALIGN else tool
        environment = safe_child(self.runtimes, runtime)
        if os.name == "nt":
            folder = "python" if self.release_catalog and tool in (SCENES, TRACKING) else "Scripts"
            if folder == "python":
                environment = safe_child(self.runtimes, "release-vision-252f66b")
            return safe_child(safe_child(environment, folder), "python.exe")
        return safe_child(safe_child(environment, "bin"), "python")

    def is_installed(self, tool, definition):
        if definition.blocked:
            return False
        try:
            python = self.runtime(tool)
            if not python.is_file():
                return False
            location = self.model(tool, definition)
            files = definition.files
            if self.release_catalog and tool == DENOISE:
                from release_deepfilter import installed_files
                files = installed_files(location, files)
            if not all((file := safe_child(location, name)).is_file() and file.stat().st_size == size
                       and digest(file, lambda: None) == pinned for name, size, pinned in files):
                return False
            if self.release_catalog and tool in (SCENES, TRACKING):
                from release_vision import require_pair, verify_vision
                require_pair(self.media, self.managed_media_runtimes, lambda: None)
                verify_vision(python, lambda: None)
            return True
        except (OSError, ValueError, ProjectError):
            return False

    @staticmethod
    def register(registry, key, tool, available):
        license_source = {
            VAD: "https://github.com/snakers4/silero-vad/blob/v6.3/LICENSE",
            DENOISE: "https://github.com/Rikorose/DeepFilterNet/commit/7b14b89",
            ALIGN: "https://github.com/m-bain/whisperX/blob/v3.8.6/LICENSE",
            SEPARATE: "https://github.com/facebookresearch/demucs/blob/main/LICENSE",
        }.get(key) or VISION_TOOLS[key].license_url
        weights_source = "https://github.com/facebookresearch/demucs/issues/327" if tool.blocked else (
            license_source if key == DENOISE else tool.source)
        licenses = [
            LicenseRecord(kind="source_code", license=License(identifier=tool.source_license, official_url=license_source,
                          commercial_use="permitted", redistribution="permitted")),
        ]
        if tool.weights_license:
            licenses.append(LicenseRecord(kind="model_weights", license=License(identifier=tool.weights_license, official_url=weights_source,
                          exact_revision=tool.revision, commercial_use="non_commercial_only" if tool.blocked else "permitted",
                          redistribution="unknown" if tool.blocked else "permitted",
                          restrictions=["The maintainer limits the released checkpoints to scientific use."] if tool.blocked else [])))
        if key in VISION_TOOLS:
            licenses.append(LicenseRecord(kind="dependency", license=License(
                name="Windows vision runtime and third-party notices",
                official_url="https://github.com/opencv/opencv-python/blob/88/LICENSE-3RD-PARTY.txt",
                commercial_use="permitted", redistribution="unknown",
                restrictions=["Optional separate installation. Retain wheel notices. Redistribution requires review."])))
        if key == OCR:
            licenses.append(LicenseRecord(kind="model_weights", license=License(identifier="Apache-2.0",
                official_url="https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/tree/e6f4fa85f00e168c862bc462aebca69eef9b3d3d",
                exact_revision="e6f4fa85f00e168c862bc462aebca69eef9b3d3d",
                commercial_use="permitted", redistribution="permitted")))
        if key in {ALIGN, VAD}:
            dependency = ("PyTorch / TorchAudio (BSD-3-Clause)", "https://github.com/pytorch/pytorch/blob/v2.8.0/LICENSE") if key == ALIGN else (
                "ONNX Runtime (MIT)", "https://github.com/microsoft/onnxruntime/blob/v1.24.4/LICENSE")
            licenses.append(LicenseRecord(kind="dependency", license=License(name=dependency[0], official_url=dependency[1],
                                          commercial_use="permitted", redistribution="permitted")))
        registry.register_engine(EngineManifest(schema_version=1, adapter_api_version=1, id=key,
            adapter_id=key, adapter_version=str(PIPELINE_VERSION), provider_id=tool.publisher.lower(),
            provider_name=tool.publisher, name=tool.name, capabilities={tool.capability}, execution="local_managed",
            source=tool.source, devices=None if tool.blocked else {"cpu"}, cpu_supported=None if tool.blocked else True,
            gpu_supported=key == ALIGN,
            runtime=Runtime(id=VISION_RUNTIME if key in VISION_TOOLS else key, version=tool.release), licenses=licenses))
        registry.register_model(ModelManifest(schema_version=1, id=key, engine_id=key, name=tool.name,
            revision=tool.revision, capabilities={tool.capability}, source="byom", source_url=tool.source,
            languages=["en"] if key == ALIGN else ["zh", "zh-Hant", "en", "ja"] if key == OCR else None, licenses=licenses,
            artifacts=[{"id": f"file-{index}", "relative_path": name, "size_bytes": size, "sha256": sha}
                       for index, (name, size, sha) in enumerate(tool.files)]), builtin=True)
        registry.engines[key] = registry.engines[key].model_copy(update={"installed": available})
        pointer = (key, tool.revision)
        registry.models[pointer] = registry.models[pointer].model_copy(
            update={"installed": available, "ready": available, "evaluation_only": tool.blocked})

    def cache_file(self, stage, identity, suffix):
        key = hashlib.sha256(json.dumps([PIPELINE_VERSION, stage, identity], sort_keys=True).encode()).hexdigest()
        return safe_child(self.store, f"{key}.{suffix}")

    def remember(self, destination, source):
        size = len(source) if isinstance(source, bytes) else source.stat().st_size
        if size > MAX_CACHE_ENTRY or size > MAX_CACHE_BYTES:
            return
        cached = [item for item in self.store.iterdir() if item != destination and item.is_file()]
        used = sum(item.stat().st_size for item in cached)
        if used + size > MAX_CACHE_BYTES:
            # Cache entries are derived and rebuildable. Reclaim the oldest ones
            # so a full cache cannot silently discard new per-sentence recovery
            # checkpoints after an expensive TTS job.
            for item in sorted(cached, key=lambda path: (path.stat().st_mtime_ns, path.name)):
                item_size = item.stat().st_size
                try:
                    item.unlink()
                except OSError:
                    continue
                used -= item_size
                if used + size <= MAX_CACHE_BYTES:
                    break
        if used + size > MAX_CACHE_BYTES:
            logging.getLogger("voxora").warning("production.media_cache_write skipped stage=quota bytes=%s", size)
            return
        staged = destination.with_suffix(f".{uuid4().hex}.next")
        try:
            if isinstance(source, bytes):
                staged.write_bytes(source)
            else:
                shutil.copyfile(source, staged)
            os.replace(staged, destination)
        finally:
            staged.unlink(missing_ok=True)

    def decoded_audio(self, source, output, check):
        key = self.cache_file("decoded-video-audio", [1, digest(source, check), RATE], "wav")
        try:
            if key.is_file() and bounds(key):
                shutil.copyfile(key, output)
                return
        except (OSError, ValueError, wave.Error):
            pass
        self.media.extract(source, output, check)
        try:
            self.remember(key, output)
        except OSError:
            log.warning("production.media_cache_write tool=decoded-video-audio")

    def json_result(self, tool, identity, action, *, refresh=False, validate=None, defer=None):
        target = self.cache_file(tool, identity, "json")
        if not refresh:
            try:
                with target.open("rb") as source:
                    data = source.read(MAX_CACHE_ENTRY + 1)
                if len(data) <= MAX_CACHE_ENTRY:
                    value = json.loads(data)
                    if validate:
                        validate(value)
                    return value, True
            except (OSError, ValueError, ProjectError):
                pass
        result = action()
        try:
            encoded = json.dumps(result, allow_nan=False).encode()
        except (TypeError, ValueError):
            log.warning("production.media_cache_write tool=%s", tool)
            return result, False

        def save():
            try:
                self.remember(target, encoded)
            except OSError:
                log.warning("production.media_cache_write tool=%s", tool)

        if defer:
            defer(save)
        else:
            save()
        return result, False

    def worker(self, tool, directory, pcm, check, *, definition=None, model=None, **extra):
        work = safe_child(directory, tool)
        work.mkdir(exist_ok=True)
        shutil.copyfile(pcm, work / "audio.wav")
        model = model or self.model(tool, definition)
        if tool == VAD:
            model = safe_child(model, "silero_vad.onnx")
        (work / "request.json").write_text(json.dumps({"tool": tool, "model": str(model), **extra}), encoding="utf-8")
        self.execute_worker(tool, "media_processing_runtime.py", [work], check)
        return json.loads((work / "result.json").read_text(encoding="utf-8"))

    def execute_worker(self, tool, script, arguments, check, measured=None):
        python = self.runtime(tool)
        if self.release_runtime_check:
            self.release_runtime_check(tool, python, check)
        env = dict(os.environ, HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                   HF_HUB_DISABLE_IMPLICIT_TOKEN="1", PYTHONUTF8="1")
        env.pop("_PYI_APPLICATION_HOME_DIR", None)
        native = sys.platform == "win32" and getattr(sys, "frozen", False)
        if native:
            from ctypes import windll
            windll.kernel32.SetDllDirectoryW(None)
        try:
            execute([python, "-I", "-B", Path(__file__).with_name(script), *arguments], check,
                    environment=env, timeout=1800, process_tree=True, measured=measured)
        finally:
            if native:
                windll.kernel32.SetDllDirectoryW(str(Path(sys._MEIPASS)))

    def vision(self, action, tool, source, directory, check, output=None):
        if not self.ready.get(tool):
            raise ProjectError("model_not_ready", 422)
        result = directory / "vision.json"
        arguments = [action, source, result]
        if tool == OCR:
            arguments.append(self.model(tool))
        if output is not None:
            arguments.append(output)
        if self.release_catalog and tool in (SCENES, TRACKING):
            from release_vision import require_pair
            paired = require_pair(self.media, self.managed_media_runtimes, check)
            arguments.extend(("--paired-media", *paired))
        metrics = {}
        started = time.monotonic()
        self.execute_worker(tool, "supporting_vision_worker.py", arguments, check, measured=metrics)
        with result.open(encoding="utf-8") as stream:
            payload = stream.read(2 * 1024**2 + 1)
        if len(payload) > 2 * 1024**2:
            raise ProjectError("output_unavailable", 422)
        return {**json.loads(payload), "metrics": {**metrics, "elapsed_seconds": round(time.monotonic() - started, 3)}}

    def verify_update(self, tool, directory, model, check):
        if tool == DENOISE:
            from release_deepfilter import installed_files, probe_deepfilter
            probe_deepfilter(directory, model, installed_files(model, TOOLS[DENOISE].files), check)
            return
        if tool in VISION_TOOLS:
            if not self.is_installed(tool, TOOLS[tool]):
                raise ProjectError("model_not_ready", 422)
            arguments = ["verify", model, tool]
            if self.release_catalog and tool in (SCENES, TRACKING):
                arguments.append("4.15.0-dev")
            self.execute_worker(tool, "supporting_vision_worker.py", arguments, check)
            return
        pcm = directory / "model-probe.wav"
        with wave.open(str(pcm), "wb") as audio:
            audio.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
            audio.writeframes(bytes(RATE * 2))
        result = self.worker(tool, directory, pcm, check, model=model, segments=[])
        if not isinstance(result.get("speech" if tool == VAD else "words"), list):
            raise ProjectError("model_not_ready", 422)

    def clean_audio(self, source, directory, key, frames, check):
        if self.release_catalog and not self.is_installed(DENOISE, self.active[DENOISE]):
            raise ProjectError("model_not_ready", 422)
        output = directory / "filtered.wav"
        cached = self.cache_file(DENOISE, [TOOLS[DENOISE].revision, key, digest(source, check)], "wav")
        if cached.is_file() and bounds(cached) == frames:
            shutil.copyfile(cached, output)
            return output, True
        work = safe_child(directory, DENOISE)
        work.mkdir(exist_ok=True)
        destination = safe_child(work, "output")
        destination.mkdir(exist_ok=True)
        input_audio = work / "original.wav"
        self.media.extract(source, input_audio, check, rate=48000)
        execute([self.runtime(DENOISE), "--compensate-delay", "--atten-lim-db", "9",
                 "--output-dir", destination, input_audio], check, process_tree=True)
        filtered = safe_child(destination, input_audio.name)
        duration, streams = self.media.probe(filtered, check)
        if "audio" not in streams or abs(duration - frames / RATE) > .035:
            raise ValueError("Denoising did not preserve source duration")
        self.media.render(["-i", filtered, "-af", f"aresample={RATE},apad=whole_len={frames},atrim=end_sample={frames}",
                           "-ac", "1", "-c:a", "pcm_s16le", output], check)
        if bounds(output) != frames:
            raise ValueError("Denoising changed the sample timeline")
        try:
            self.remember(cached, output)
        except OSError:
            log.warning("production.media_cache_write tool=%s", DENOISE)
        return output, False

    def transcribe(self, media_kind, operation, source, directory, check, identity, recognize, *,
                   use_clips, refresh=False, validate=None, defer=None, require_words=True, bypass_optional=False,
                   canonical_identity=None):
        def promote(content_key, clips, result):
            if canonical_identity is not None and canonical_identity != identity:
                self.json_result("recognition", [content_key, canonical_identity, clips], lambda: result,
                                 refresh=True, validate=validate, defer=defer)

        if not bypass_optional and VAD not in stage_tools(media_kind, operation):
            return recognize(), {}
        if bypass_optional:
            audio = directory / "input.wav"
            content_key = digest(audio if audio.is_file() else source, check)
            result, reused = self.json_result("recognition", [content_key, identity, None],
                lambda: recognize(**({"vad_filter": False} if bypass_optional else {})),
                refresh=refresh, validate=validate, defer=defer)
            promote(content_key, None, result)
            report = {"speech_detection": "skipped_by_workflow"} if bypass_optional else {}
            report["transcription"] = "cached" if reused else "applied"
            return result, report
        input_audio = directory / "input.wav"
        pcm, content_key, clips, report = self.prepare(source, input_audio, directory, check)
        if pcm != input_audio:
            shutil.copyfile(pcm, input_audio)
        clips = clips if use_clips else None
        result, reused = self.json_result("recognition", [content_key, identity, clips],
            lambda: recognize(**({"speech_clips": clips} if clips else {})), refresh=refresh, validate=validate, defer=defer)
        promote(content_key, clips, result)
        report["transcription"] = "cached" if reused else "applied"
        if require_words or not all(row["words"] or row.get("tokens") for row in result["segments"]):
            self.complete_words(pcm, content_key, result, directory, check, report)
        else:
            report["word_alignment"] = "native_timing_sufficient"
        return result, report

    def prepare(self, source, pcm, directory, check):
        key = digest(pcm, check)
        report = {"speech_detection": "unavailable", "noise_reduction": "not_assessed"}
        if not self.ready.get(VAD):
            return pcm, key, None, report
        frames = bounds(pcm)
        try:
            definition = self.active[VAD]
            vad, reused = self.json_result(VAD, [definition.revision, key],
                                           lambda: self.worker(VAD, directory, pcm, check, definition=definition))
            speech = vad["speech"]
            previous = 0
            for first, last in speech:
                if not previous <= first < last <= frames / RATE:
                    raise ValueError("Invalid speech boundaries")
                previous = last
            report.update(speech_detection="cached" if reused else "applied", speech_ranges_seconds=speech)
            if speech:
                report.update(leading_silence_seconds=speech[0][0], trailing_silence_seconds=frames / RATE - speech[-1][1],
                              pauses_seconds=[[last, following] for (_, last), (following, _) in zip(speech, speech[1:])])
        except (OSError, KeyError, ValueError, TypeError, ProjectError):
            report["speech_detection"] = "failed"
            return pcm, key, None, report
        processed = pcm
        if not self.ready.get(DENOISE):
            report["noise_reduction"] = "unavailable"
        elif not stationary_noise(pcm, speech):
            report["noise_reduction"] = "skipped"
        else:
            try:
                processed, reused = self.clean_audio(source, directory, key, frames, check)
                report["noise_reduction"] = "cached" if reused else "applied"
            except (OSError, ValueError, ProjectError, wave.Error):
                report["noise_reduction"] = "failed"
        return processed, digest(processed, check) if processed != pcm else key, recognition_clips(speech, frames / RATE), report

    def complete_words(self, pcm, key, transcript, directory, check, report):
        segments = transcript["segments"]
        if transcript["language"] not in {"en", "English"}:
            report["word_alignment"] = "unsupported_language"
            return
        missing = [(index, {field: row[field] for field in ("start", "end", "text")})
                   for index, row in enumerate(segments)
                   if not row["words"] and 0 <= row["start"] < row["end"] <= row["start"] + 30 and row["text"].strip()]
        if not missing:
            report["word_alignment"] = "not_needed"
            return
        if not self.ready.get(ALIGN):
            report["word_alignment"] = "unavailable"
            return
        inputs = [row for _, row in missing]
        try:
            definition = self.active[ALIGN]
            result, reused = self.json_result(ALIGN, [definition.revision, key, inputs],
                lambda: self.worker(ALIGN, directory, pcm, check, definition=definition, segments=inputs))
            # Keep validated acoustic anchors separately from the original segment timing and text.
            words = [word for word in result["words"] if all(field in word for field in ("start", "end", "score", "word"))
                     and word["score"] >= .35 and any(char.isalpha() for char in word["word"])]
            offset = assigned = 0
            for index, row in missing:
                accepted = []
                while offset < len(words) and words[offset]["start"] < row["end"]:
                    word = words[offset]
                    offset += 1
                    start, end = word["start"], word["end"]
                    if row["start"] <= start < end <= row["end"] and (not accepted or accepted[-1]["end"] <= start):
                        accepted.append({"start": start, "end": end, "word": word["word"], "probability": word["score"]})
                segments[index]["words"] = accepted
                assigned += len(accepted)
            report["word_alignment"] = ("cached" if reused else "applied") if assigned else "no_confident_words"
        except (OSError, KeyError, ValueError, TypeError, ProjectError):
            report["word_alignment"] = "failed"
