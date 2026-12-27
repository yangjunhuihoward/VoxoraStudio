"""Offline voice cloning adapters loaded only in the selected engine's worker."""

from importlib.abc import MetaPathFinder
from importlib.metadata import distribution, version
import importlib.util
from pathlib import Path
import hashlib
import json
import os
import re
import subprocess
import sys
from time import monotonic
import wave

CHATTERBOX = "chatterbox-multilingual-v3"
CHATTERBOX_COMMIT = "ab55923c27757c90cfcc407baa57dc25a7d25217"

LEGACY_LANGUAGE_NAMES = dict(zip(
    "en zh ja ko de fr ru pt es it".split(),
    "English Chinese Japanese Korean German French Russian Portuguese Spanish Italian".split(),
))
GPT_SOVITS_LANGUAGES = {"en": "en", "zh": "all_zh", "yue": "all_yue"}
KOKORO = "kokoro-82m"
MANDARIN_TENSORS = {
    "zf_xiaobei": "724396a699dcfcdddfe6e0401fd999aa5eb7e309920aa06d64c8777573493667",
    "zf_xiaoni": "b4c5631d527488e123f081a801b0df272dfd25b68f8cb3b90a773c1a03f38963",
    "zf_xiaoxiao": "43f2909f4b653ddad32238a11ad3abe8c895521cbdfd0e78b11987c5eed19cd4",
    "zf_xiaoyi": "ee0f61472ce41e69db3116467727eb3cba9982d92dbb03e0dfeea270c192c283",
    "zm_yunjian": "69c1b319a07552044b92685a964fce9c0776bab8a39d0e8e477a557841418474",
    "zm_yunxi": "c533d5af3009b830114aeca0542dbcce08a2592f4cdbc386040ed22f71ef6c2b",
    "zm_yunxia": "aadbf3aec940f1921f4fa192ff942627069b9dc74954c67a9ceeb8a5583b112d",
    "zm_yunyang": "8ec700efba83b23376b468def4f74deffe58dafc0b0a6c9d4d8a341d6374a77a"
}
KOKORO_VOICES = tuple(MANDARIN_TENSORS) + tuple("""
af_alloy af_aoede af_bella af_heart af_jessica af_kore af_nicole af_nova af_river af_sarah af_sky
am_adam am_echo am_eric am_fenrir am_liam am_michael am_onyx am_puck am_santa
""".split())


def kokoro_voice(parameters, language=None):
    voice = parameters.get("standard_voice", "am_michael")
    if voice not in KOKORO_VOICES:
        raise ValueError("Unknown Kokoro voice")
    if language and language_code(language) == "zh":
        voice = parameters.get("mandarin_voice", voice if voice in MANDARIN_TENSORS else "zm_yunxi")
        if not isinstance(voice, str) or voice not in MANDARIN_TENSORS:
            raise ValueError("Unknown Mandarin voice")
    return voice


def kokoro_phonemizer(runtime, *, verify=False):
    base = runtime / "espeak"
    executable = base / "espeak-ipa.exe"
    data = base / "espeak-ng-data"
    if verify:
        manifest = base / "phonemizer-manifest.json"
        payload = manifest.read_bytes()
        if hashlib.sha256(payload).hexdigest() not in (
                "ffc13a281c4bc42f4871b252f701490c95c86cf03e8034e44cbd735dfb4d417d",
                "d780d9e1d74fb561c607c8faf5c82074936ca9cbe1724117e024428cbad45872"):
            raise ValueError("Unexpected eSpeak NG manifest")
        for name, expected in json.loads(payload).items():
            path = base.joinpath(*name.split("/"))
            if path.resolve() != path or not path.is_file():
                raise ValueError("Invalid eSpeak NG asset path")
            with path.open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
                    raise ValueError("Unexpected eSpeak NG asset")
    return executable, data


def kokoro_session(root):
    import onnxruntime as ort

    phonemizer = kokoro_phonemizer(Path(sys.executable).parent)
    options = ort.SessionOptions()
    options.intra_op_num_threads = min(4, os.cpu_count() or 1)
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(str(root / "onnx/model_quantized.onnx"), options,
                                   providers=["CPUExecutionProvider"])
    return session, phonemizer


def mandarin_reading(text):
    """Normalize spoken identifiers without modifying source or subtitle text."""
    digits = str.maketrans("0123456789", "零一二三四五六七八九")
    def address(match):
        labels = match.group().split(".")
        return " 点 ".join(re.sub(r"[0-9]+", lambda n: n[0].translate(digits),
                                   label.replace("-", " 杠 ")) for label in labels)

    text = re.sub(r"((?:[0-9]{1,3}\.){3}[0-9]{1,3}|[a-zA-Z0-9-]+\.[a-zA-Z]{2,}):(?=[0-9])", r"\1 端口 ", text)
    text = re.sub(r"(?<![a-zA-Z0-9_-])(?:[a-zA-Z0-9-]+\.)+(?:[a-zA-Z]{2,}|[0-9]+)(?![a-zA-Z0-9_-])",
                  address, text)
    text = re.sub(r"(?i)(?<![a-z])(dns|tcp|udp|ip|http[s]?|ssh|ftp|mac)(?![a-z])",
                  lambda m: " " + ("Mac" if m[0].upper() == "MAC" else " ".join(m[0].upper())) + " ", text)
    return text


def mandarin_phones(text, lib, vocab):
    from misaki.zh import ZHG2P
    import cn2an
    g2p = ZHG2P()
    parts = []
    for part in re.findall(r"[A-Za-z]+(?:[ '-]+[A-Za-z]+)*|[0-9]+|[^A-Za-z0-9]+", mandarin_reading(text)):
        if part[0].isascii() and part[0].isalpha():
            parts.append(english_phones(part, lib))
        else:
            if part.isascii() and part.isdigit():
                part = cn2an.an2cn(part, "direct" if part.startswith("0") or len(part)>12 else "low")
            ipa = g2p(part)[0]
            if any(c.isalpha() and c not in vocab for c in ipa):
                raise ValueError("Unsupported Mandarin pronunciation")
            parts.append(ipa)
    return " ".join(parts)


def english_phones(text, phonemizer):
    
    if "\0" in text:
        raise ValueError("Invalid narration")
    # eSpeak consumes punctuation at clause boundaries. Keep it for Kokoro prosody.
    phones = []
    for part in re.split(r'([!?;,…]|\.(?!\d)|:(?!\d))', text):
        if not part.strip():
            continue
        if part in "!?;,….:":
            phones.append(part)
            continue
        executable, data = phonemizer
        completed = subprocess.run([executable, data], input=part.strip().encode("utf8"),
                                   capture_output=True, timeout=30, check=True,
                                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        for value in completed.stdout.decode("utf8").split("\n")[:-1]:
            for old, new in (("tʃ", "ʧ"), ("dʒ", "ʤ"), ("aɪ", "I"), ("aʊ", "W"), ("eɪ", "A"),
                             ("oʊ", "O"), ("ɔɪ", "Y"), ("ɜː", "ɜɹ"), ("ɚ", "əɹ"), ("ɝ", "ɜɹ"),
                             ("r", "ɹ"), ("ɬ", "l"), ("ᵻ", "ɪ")):
                value = value.replace(old, new)
            phones.extend((" ", value))
    return "".join(phones)


def kokoro_chunks(text, lib, vocab, mandarin=False):
    if "\0" in text:
        raise ValueError("Invalid narration")
    phones = mandarin_phones(text, lib, vocab) if mandarin else english_phones(text, lib)
    line = "".join(c for c in phones if c in vocab).strip()
    if not line or not any(c.isalpha() for c in line):
        raise ValueError("No pronounceable text")
    while line:
        stop = len(line)
        if stop > 510:
            stop = max(line.rfind(c, 0, 510) + 1 for c in ".!?;")
            if stop < 160:
                stop = line.rfind(" ", 0, 510)
            if stop <= 0:
                stop = 510
        yield [vocab[c] for c in line[:stop].strip()]
        line = line[stop:].lstrip()


def kokoro_synthesize(root, directory, request, progress):
    import zipfile
    import numpy as np

    started = monotonic()
    voice = kokoro_voice(request.get("parameters", {}), request.get("language"))
    session, lib = kokoro_session(root)
    vocab = json.loads((root / "config.json").read_text(encoding="utf8"))["vocab"]
    # Read just the pinned float tensor. Never execute a PyTorch pickle.
    if voice in MANDARIN_TENSORS:
        from io import BytesIO
        raw = (root / "voices" / f"{voice}.npy").read_bytes()
        if hashlib.sha256(raw).hexdigest() != MANDARIN_TENSORS[voice]:
            raise ValueError("Unexpected Mandarin tensor")
        styles = np.load(BytesIO(raw), allow_pickle=False)
    else:
        with zipfile.ZipFile(root / "voices" / f"{voice}.pt") as archive:
            info = archive.getinfo(f"{voice}/data/0")
            if info.file_size != 510 * 256 * 4:
                raise ValueError("Unexpected voice tensor")
            styles = np.frombuffer(archive.read(info), dtype="<f4").reshape(510, 256)
    loaded = monotonic()
    segments = request["segments"]
    for index, text in enumerate(segments):
        with wave.open(str(directory / f"voice-{index}.wav"), "wb") as output:
            output.setparams((1, 2, 24000, 0, "NONE", ""))
            counts = dict(phones=0, tones=0)
            tones = {vocab.get(c) for c in "→↗↓↘"}
            for tokens in kokoro_chunks(text, lib, vocab, voice in MANDARIN_TENSORS):
                counts["phones"] += sum(t != vocab.get(" ") for t in tokens)
                counts["tones"] += sum(t in tones for t in tokens)
                audio = session.run(None, {"input_ids": np.array([[0, *tokens, 0]], dtype=np.int64),
                                           "style": styles[[len(tokens) - 1]],
                                           "speed": np.array([request.get("parameters", {}).get("production_speed",100)/100], dtype=np.float32)})[0].ravel()
                if not np.isfinite(audio).all() or not np.any(audio):
                    raise ValueError("Invalid Kokoro output")
                if voice in MANDARIN_TENSORS:
                    audio = audio / max(1.0, float(np.max(np.abs(audio))) / 0.99)
                output.writeframes((np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes())
        (directory / f"voice-{index}.counts").write_text(json.dumps(counts), encoding="ascii")
        progress((index + 1) / len(segments))
    return {"count": len(segments), "worker_timings": {"loading_seconds": loaded - started,
                                                       "inference_seconds": monotonic() - loaded}}


TTS_LANGUAGES = {
    KOKORO: ("en", "zh"),
    "gpt-sovits-v2": tuple(GPT_SOVITS_LANGUAGES),
    CHATTERBOX: tuple("ar da de el en es fi fr he hi it ja ko ms nl no pl pt ru sv sw tr zh".split()),
}
LANGUAGE_ALIASES = {name.casefold(): code for code, name in LEGACY_LANGUAGE_NAMES.items()}
LANGUAGE_ALIASES.update({"mandarin chinese": "zh", "chinese (mandarin)": "zh", "mandarin": "zh", "cmn": "zh",
                         "cantonese": "yue", "chinese (cantonese)": "yue", "arabic": "ar"})


def language_code(language):
    name = language.strip().casefold()
    base = name.replace("_", "-").split("-", 1)[0]
    return LANGUAGE_ALIASES.get(name, LANGUAGE_ALIASES.get(base, base))


def tts_language(engine, language):
    code = language_code(language)
    return code if code in TTS_LANGUAGES.get(engine, ()) else None


SOURCE_CHECKOUTS = {
    "gpt-sovits-v2": {"GPT-SoVITS": "d7c2210da8c013e81a94bfc7b811a477c99fd506"},
}
PACKAGES = {
    "gpt-sovits-v2": ("transformers", "4.50.3", "20250606v2pro"),
}


BLOCKED_IMAGE_MODULES = {"pil.imagemath", "pil._imagingmath"}


def restrict_chatterbox_images():
    # Diffusers needs Pillow detection for imports. The audio workers never need
    # either ImageMath module. Reject a runtime that loaded one before startup.
    if any(name.casefold() in BLOCKED_IMAGE_MODULES for name in sys.modules):
        raise ValueError("ImageMath was loaded before Chatterbox runtime verification")

    class AudioOnlyImages(MetaPathFinder):
        def find_spec(self, fullname, path=None, target=None):
            if fullname.casefold() in BLOCKED_IMAGE_MODULES:
                raise ModuleNotFoundError("ImageMath is disabled in the Chatterbox worker", name=fullname)
            return None

    original = importlib.util.find_spec

    def find_spec(name, package=None):
        fullname = importlib.util.resolve_name(name, package) if name.startswith(".") else name
        if fullname.casefold() in BLOCKED_IMAGE_MODULES:
            return None
        return original(name, package)

    sys.meta_path.insert(0, AudioOnlyImages())
    importlib.util.find_spec = find_spec


def block_network(event, arguments):
    if event == "socket.getaddrinfo" and arguments and arguments[0] == "127.0.0.1":
        return
    if event == "socket.connect" and len(arguments) > 1:
        address = arguments[1]
        if isinstance(address, tuple) and address and address[0] == "127.0.0.1":
            return
    if event in {"socket.connect", "socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyname_ex"}:
        raise RuntimeError("Voice cloning requires an offline runtime")


def verify_runtime(engine, runtime):
    if engine == KOKORO:
        if (version("onnxruntime"), version("numpy"), version("misaki"), version("cn2an")) != (
                "1.32.0", "2.2.6", "0.9.4", "0.5.22"):
            raise ValueError("Unexpected Kokoro CPU environment")
        kokoro_phonemizer(runtime, verify=True)
        return "1.32.0"
    if engine == CHATTERBOX:
        package = distribution("chatterbox-tts")
        if package.version == "0.1.7+voxora.1":
            if (version("torch"), version("numpy"), version("soundfile")) != ("2.16.0", "1.26.4", "0.14.0+voxora.1"):
                raise ValueError("Unverified Chatterbox dependencies")
            site = runtime / "Lib/site-packages"
            pins = {
                "_soundfile_data/libsndfile_x64.dll": "7e29ef17436d44229162dd996708fc65a37bc7ba66dbbfc7d94a7df2a66fcb00",
                "torch/lib/libiomp5md.dll": "61679840dbf53b350ca981ae7a7e6eb6e1d67f63dd9e6add8634c8a944c1a617",
                "torch/lib/libiompstubs5md.dll": "4ef93d543681e80cf8da73a0b7e2232bbd754462b59d63932a83a6315c91b005",
                "torch/lib/uv.dll": "fa569e682fc5fb7a8eb94c6829af9f30a569748dbbc6bce39735d48bc960bcf8",
            }
            for relative, expected in pins.items():
                with (site / relative).open("rb") as native:
                    if hashlib.file_digest(native, "sha256").hexdigest() != expected:
                        raise ValueError("Unverified Chatterbox native code")
            return "0.1.7"
        origin = json.loads(package.read_text("direct_url.json") or "{}")
        if (package.version != "0.1.7" or version("torch").split("+")[0] != "2.16.0"
                or origin.get("vcs_info", {}).get("commit_id") != CHATTERBOX_COMMIT
                or origin.get("url") != "https://github.com/resemble-ai/chatterbox.git"):
            raise ValueError("Unverified Chatterbox runtime")
        return package.version
    package, expected, revision = PACKAGES[engine]
    torch_version = version("torch")
    torch_supported = torch_version == "2.8.0+cpu"
    if version(package) != expected or not torch_supported:
        raise ValueError("Unverified TTS runtime")
    for name, commit in SOURCE_CHECKOUTS.get(engine, {}).items():
        head = runtime / "source" / name / ".git" / "HEAD"
        if head.read_text(encoding="ascii").strip() != commit:
            raise ValueError("Unverified source checkout")
    if engine == "gpt-sovits-v2":
        for resource in ("corpora/cmudict", "taggers/averaged_perceptron_tagger_eng"):
            if not (runtime / "nltk-data" / resource).is_dir():
                raise ValueError("Missing local English dictionary")
    return revision


def torch_devices():
    import torch
    import torchaudio

    devices = ["cpu"]
    if torch.version.cuda and torch.cuda.is_available():
        try:
            # Test the actual worker's CUDA stack rather than display adapter detection.
            torch.ones(1, device="cuda:0").add_(1).item()
            devices.append("gpu")
        except RuntimeError:
            pass
    return devices


def load_chatterbox(root, language, device):
    from safetensors.torch import load_file
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS, SUPPORTED_LANGUAGES
    from chatterbox.models.s3gen import S3Gen
    from chatterbox.models.t3 import T3
    from chatterbox.models.t3.modules.t3_config import T3Config
    from chatterbox.models.tokenizers import tokenizer as tokenizer_module
    from chatterbox.models.voice_encoder import VoiceEncoder

    if language not in SUPPORTED_LANGUAGES or device not in torch_devices():
        raise ValueError("Chatterbox language or device is unavailable")
    target = "cuda:0" if device == "gpu" else "cpu"
    # The publisher's helper fetches the Cangjie table even with local weights.
    # Resolve that one asset from the pinned, verified snapshot.
    def local_dictionary(repo_id, filename, **kwargs):
        if repo_id == "ResembleAI/chatterbox" and filename == "Cangjie5_TC.json":
            return str(root / filename)
        raise ValueError("Unexpected Chatterbox tokenizer asset")

    class OfflineCangjie(tokenizer_module.ChineseCangjieConverter):
        def _init_segmenter(self):
            # Keep Chatterbox's built-in character path. The optional word segmenter
            # tries to fetch another model even when the requested language is English.
            self.segmenter = None

    tokenizer_module.hf_hub_download = local_dictionary
    tokenizer_module.ChineseCangjieConverter = OfflineCangjie
    tokenizer = tokenizer_module.MTLTokenizer(str(root / "grapheme_mtl_merged_expanded_v1.json"))
    voice_encoder = VoiceEncoder()
    voice_encoder.load_state_dict(load_file(root / "ve.safetensors"))
    t3 = T3(T3Config.multilingual())
    t3.load_state_dict(load_file(root / "t3_mtl23ls_v3.safetensors"))
    decoder = S3Gen()
    missing, unexpected = decoder.load_state_dict(load_file(root / "s3gen_v3.safetensors"), strict=False)
    if unexpected or set(missing).difference(decoder.ignore_state_dict_missing):
        raise ValueError("Chatterbox V3 decoder is incompatible with the pinned runtime")
    return ChatterboxMultilingualTTS(t3.to(target).eval(), decoder.to(target).eval(),
                                   voice_encoder.to(target).eval(), tokenizer, target)


def chatterbox(root, reference, language, device):
    import torch
    import soundfile
    model = load_chatterbox(root, language, device)
    with torch.inference_mode():
        model.prepare_conditionals(str(conditioning_clip(reference)), exaggeration=0.5)

    def generate(text, output):
        with torch.inference_mode():
            speech = model.generate(text, language_id=language, exaggeration=0.5)
        soundfile.write(output, speech.detach().cpu().numpy().reshape(-1), model.sr, subtype="PCM_16")

    return generate


def conditioning_clip(reference):
    """Use a short voiced excerpt for engines with bounded reference inputs."""
    import numpy as np

    with wave.open(str(reference), "rb") as source:
        channels, width, rate, frames, _, _ = source.getparams()
        if (channels, width) != (1, 2):
            raise ValueError("Expected mono PCM16 reference")
        length = min(frames, 19 * rate // 2)
        if length == frames:
            return reference
        pcm = np.frombuffer(source.readframes(frames), dtype="<i2")
    # Find the strongest window so silence at the start cannot become the prompt.
    block = rate // 2
    energy = np.mean(pcm[:len(pcm) // block * block].reshape(-1, block).astype(np.float32) ** 2, axis=1)
    offset = int(np.convolve(energy, np.ones(length // block), mode="valid").argmax()) * block
    trimmed = reference.with_name("conditioning.wav")
    with wave.open(str(trimmed), "wb") as target:
        target.setparams((channels, width, rate, 0, "NONE", "not compressed"))
        target.writeframes(pcm[offset:offset + length].tobytes())
    return trimmed


def synthesize(engine, root, runtime, directory, request, progress):
    started = monotonic()
    language = tts_language(engine, request["language"])
    if language is None:
        raise ValueError("Unsupported output language")
    if engine == KOKORO:
        return kokoro_synthesize(root, directory, request, progress)
    device = request.get("device", "cpu")
    import numpy as np
    import soundfile
    import torch

    torch.set_num_threads(min(8, os.cpu_count() or 1))
    reference = directory / "reference.wav"
    segments = request["segments"]
    generate = chatterbox(root, reference, language, device)
    loaded = monotonic()
    for index, text in enumerate(segments):
        output = directory / f"voice-{index}.wav"
        generate(text, output)
        pcm, rate = soundfile.read(output, dtype="float32")
        if rate <= 0 or not pcm.size or not np.isfinite(pcm).all() or not np.any(pcm):
            raise ValueError("Engine did not produce usable speech")
        progress((index + 1) / len(segments))
    return {"count": len(segments), "worker_timings": {"loading_and_conditioning_seconds": round(loaded - started, 3),
                                                       "inference_seconds": round(monotonic() - loaded, 3)}}
