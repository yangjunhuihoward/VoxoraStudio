"""Entry point run by an isolated Python environment, including in desktop releases."""

import json
import os
import sys
from time import monotonic
import wave
from importlib.metadata import version
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

SAMPLE_RATE = 16000


def event(path, progress):
    temporary = path.with_suffix(".next")
    try:
        temporary.write_text(str(progress), encoding="ascii")
        os.replace(temporary, path)
    except OSError:
        # Windows readers can temporarily prevent replacement. A missed progress
        # update is recoverable on the next event and must not abort inference.
        pass


def require_offline(event, _arguments):
    if event in {"socket.connect", "socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyname_ex"}:
        raise RuntimeError("This speech runtime only accepts local artifacts")


def read_pcm(directory):
    import numpy as np
    with wave.open(str(directory / "input.wav"), "rb") as pcm:
        if (pcm.getnchannels(), pcm.getsampwidth(), pcm.getframerate()) != (1, 2, SAMPLE_RATE):
            raise ValueError("Expected mono 16 kHz PCM")
        return np.frombuffer(pcm.readframes(pcm.getnframes()), dtype="<i2").astype(np.float32) / 32768


def main():
    directory = Path(sys.argv[1])
    request = json.loads((directory / "request.json").read_text(encoding="utf-8"))
    startup = monotonic()
    operation, engine = request["operation"], request["engine"]
    root = Path(request["model_path"])
    progress = directory / "progress"
    if request.get("update_probe"):
        sys.addaudithook(require_offline)
    if request.get("preinstalled"):
        # The packaged sidecar also ships Python 3.12 extension modules here.
        # Expose only this adapter file to the independently versioned worker.
        spec = spec_from_file_location("tts_runtime_adapters", Path(__file__).with_name("tts_runtime_adapters.py"))
        tts = module_from_spec(spec)
        spec.loader.exec_module(tts)

        runtime = Path(sys.executable).parent
        if engine == "chatterbox-multilingual-v3" and runtime.name.lower() == "scripts":
            runtime = runtime.parent
        sys.addaudithook(tts.block_network)
        if engine == tts.CHATTERBOX:
            tts.restrict_chatterbox_images()
        revision = tts.verify_runtime(engine, runtime)
        if operation == "probe":
            if engine == "kokoro-82m":
                tts.kokoro_session(root)
            probe = {"version": revision}
            if engine == "chatterbox-multilingual-v3":
                from chatterbox.mtl_tts import ChatterboxMultilingualTTS
                if len(ChatterboxMultilingualTTS.get_supported_languages()) != 23:
                    raise ValueError("Unexpected Chatterbox language support")
                if request.get("update_probe"):
                    tts.load_chatterbox(root, "en", "cpu")
                probe["devices"] = tts.torch_devices()
            (directory / "result.json").write_text(json.dumps(probe), encoding="utf-8")
            return
        if operation == "convert_voice" and engine == tts.CHATTERBOX:
            voice_spec = spec_from_file_location("video_voice_worker", Path(__file__).with_name("video_voice_worker.py"))
            worker = module_from_spec(voice_spec)
            voice_spec.loader.exec_module(worker)
            worker.convert_segments(directory, root, request["count"], lambda value: event(progress, value))
            (directory / "result.json").write_text(json.dumps({"count": request["count"]}), encoding="utf-8")
            return
        if operation != "synthesize":
            raise ValueError("Unsupported operation for an installed TTS model")
        if engine in tts.TTS_LANGUAGES:
            result = tts.synthesize(engine, root, runtime, directory, request, lambda value: event(progress, value))
            (directory / "result.json").write_text(json.dumps(result), encoding="utf-8")
            return
    if operation == "install":
        from huggingface_hub import snapshot_download
        snapshot_download(repo_id=request["repository"], revision=request["revision"], local_dir=root,
                          allow_patterns=["*.json", "*.txt", "*.md", "*.safetensors", "model.bin"])
    if engine == "faster-whisper":
        if request.get("managed_package"):
            sys.addaudithook(require_offline)
        from faster_whisper import WhisperModel
        device = "cuda" if request.get("device") == "gpu" else "cpu"
        model = WhisperModel(str(root), device=device, compute_type="int8", local_files_only=True)
        package = "faster-whisper"
    else:
        raise ValueError("Unknown engine")
    loaded = monotonic()
    if operation in ("install", "probe"):
        result = {"version": version(package)}
        if engine == "faster-whisper" and request.get("package_probe"):
            result["devices"] = ["cpu"]
            if request.get("package_cuda"):
                import ctranslate2
                del model
                try:
                    if ctranslate2.get_cuda_device_count():
                        WhisperModel(str(root), device="cuda", compute_type="int8", local_files_only=True)
                        result["devices"].append("gpu")
                except (RuntimeError, ValueError, OSError):
                    pass  # CPU was independently verified above.
    elif operation == "transcribe":
        audio = read_pcm(directory)
        clips = request.get("speech_clips")
        audio_scope = ({"clip_timestamps": clips, "vad_filter": False} if clips else
                       {"vad_filter": bool(request.get("vad_filter", True))})
        segments, info = model.transcribe(audio, word_timestamps=True, language=request["language"], **audio_scope)
        items = []
        for segment in segments:
            items.append({"start": segment.start, "end": segment.end, "text": segment.text.strip(),
                          "words": [{"start": word.start, "end": word.end, "word": word.word,
                                     "probability": word.probability} for word in segment.words or []]})
            event(progress, min(0.98, segment.end / max(info.duration, 0.1)))
        result = {"language": info.language, "language_probability": info.language_probability, "segments": items}
    else:
        raise ValueError("Unknown operation")
    if operation == "transcribe":
        result["worker_timings"] = {"loading_seconds": round(loaded - startup, 3),
                                    "inference_seconds": round(monotonic() - loaded, 3)}
    (directory / "result.json").write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
