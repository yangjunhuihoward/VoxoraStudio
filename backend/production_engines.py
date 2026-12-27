"""Built-in adapters registered through the common inventory."""

import hashlib
import json
import logging
import os
import re
import sys
from pathlib import Path
from typing import NamedTuple

from database import ProjectError
from production_media import execute
from schemas import CommercialUse, Connection, EngineManifest, License, LicenseRecord, ModelManifest, Runtime
from storage import safe_child
from tts_runtime_adapters import KOKORO, TTS_LANGUAGES

WHISPER = "faster-whisper"
INDEXTTS = "indextts2"
INDEXTTS25 = "indextts25"
RETIRED_LOCAL_MODELS = frozenset((INDEXTTS, INDEXTTS25))
CHATTERBOX = "chatterbox-multilingual-v3"
NEW_TTS_LANGUAGES = {engine: TTS_LANGUAGES[engine] for engine in (CHATTERBOX,)}
GPT_SOVITS = "gpt-sovits-v2"
OPENAI = "openai-responses"
PARAKEET = "parakeet-tdt-0.6b-v2"
CANARY = "canary-1b-v2"
CANARY_QWEN = "canary-qwen-2.5b"
SPEECH_LLM_ENGINES = {CANARY_QWEN}
DEVICE_PROBED_ENGINES = {*NEW_TTS_LANGUAGES, *SPEECH_LLM_ENGINES}
ONNX_STT = {PARAKEET, CANARY}
STT_ENGINES = {WHISPER, *ONNX_STT, *SPEECH_LLM_ENGINES}
TTS_ENGINES = {KOKORO, GPT_SOVITS, *NEW_TTS_LANGUAGES}
OFFLINE_ONLY_ENGINES = {KOKORO, *ONNX_STT, *SPEECH_LLM_ENGINES, GPT_SOVITS, *NEW_TTS_LANGUAGES}
log = logging.getLogger("voxora")


def worker_failure(engine, operation, status, stderr):
    # Keep diagnostic coordinates and error codes. Raw stderr can contain private
    # paths, reference text, environment details, or credentials from libraries.
    trace = stderr.decode("utf-8", errors="replace").replace("\r\n", "\n").rstrip()
    if not trace:
        log.warning("production.worker_exit engine=%s operation=%s exit=%s", engine, operation, status)
        return
    frames = re.findall(r'(?m)^  File "[^"\r\n]*[/\\]production_runtime\.py", line (\d{1,6}), in ([a-zA-Z_<>]{1,80})$', trace)
    exception = re.match(r"([A-Za-z_][A-Za-z_0-9.]{0,79})(?::|$)", trace.splitlines()[-1]) if frames else None
    os_error = re.search(r"\[(?:WinError|Errno) (\d{1,10})\]", trace.splitlines()[-1]) if exception else None
    line, function = frames[-1] if frames else ("-", "-")
    log.warning("production.worker_exit engine=%s operation=%s exit=%s worker_line=%s function=%s exception=%s os_error=%s",
                engine, operation, status, line, function, exception.group(1) if exception else "-",
                os_error.group(1) if os_error else "-")
    if operation == "synthesize" and exception:
        kind = exception.group(1).rsplit(".", 1)[-1]
        if kind in {"UnicodeEncodeError", "UnicodeDecodeError"}:
            return "tts_text_encoding"
        if kind in {"ImportError", "ModuleNotFoundError"} or os_error and os_error.group(1) in {"126", "127", "193"}:
            return "tts_runtime_dependency"
        if kind in {"MemoryError", "OutOfMemoryError"}:
            return "tts_memory"


class LocalModel(NamedTuple):
    id: str
    name: str
    repository: str
    revision: str
    runtime_version: str
    license: str
    capability: str
    artifact: str
    weight_bytes: int = 0
    weight_sha256: str = ""
    support_files: tuple[str, ...] = ()
    supports_cantonese: bool = False
    side_artifacts: tuple[tuple[str, int, str], ...] = ()
    preinstalled: bool = False
    languages: tuple[str, ...] = ()

    def pinned_artifacts(self):
        return ((self.artifact, self.weight_bytes, self.weight_sha256), *self.side_artifacts)


LOCAL_MODELS = {
    CHATTERBOX: LocalModel(
        CHATTERBOX, "Chatterbox Multilingual V3", "ResembleAI/chatterbox",
        "5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18", "0.1.7", "MIT", "voice_cloning",
        "t3_mtl23ls_v3.safetensors", 2143989928, "5abca8321ede76f8e61f1cc0d19aea6c946b28871017ce8726f8a69203f05953",
        side_artifacts=(
            ("s3gen_v3.safetensors", 1056381804, "4a46190f3dccc2230fbb3488a930bccc925862ee68f2662433dfcfe93ce6c2cb"),
            ("ve.safetensors", 5695784, "f0921cab452fa278bc25cd23ffd59d36f816d7dc5181dd1bef9751a7fb61f63c"),
            ("grapheme_mtl_merged_expanded_v1.json", 69989, "69632f47220a788a52ce2661d096453c5655e9bf25289d89a8d832c46ee07dbf"),
            ("Cangjie5_TC.json", 1920163, "7073fd9de919443ae88e0bd2449917a65fe54898a4413ed1edcc4b67f28bce8c"),
        ), preinstalled=True,
    ),
    WHISPER: LocalModel("whisper-small", "Whisper Small", "Systran/faster-whisper-small",
                        "536b0662742c02347bc0e980a01041f333bce120", "1.2.1", "MIT", "stt", "model.bin"),
    KOKORO: LocalModel(
        KOKORO, "Kokoro-82M v1.0", "hexgrad/Kokoro-82M", "f3ff3571791e39611d31c381e3a41a3af07b4987",
        "1.32.0", "Apache-2.0", "tts", 'onnx/model_quantized.onnx', 92361116, 'fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478',
        side_artifacts=(
            ('config.json', 2351, '5abb01e2403b072bf03d04fde160443e209d7a0dad49a423be15196b9b43c17f'),
            ('voices/af_alloy.pt', 523425, '6d877149dd8b348fbad12e5845b7e43d975390e9f3b68a811d1d86168bef5aa3'),
            ('voices/af_aoede.pt', 523425, 'c03bd1a4c3716c2d8eaa3d50022f62d5c31cfbd6e15933a00b17fefe13841cc4'),
            ('voices/af_bella.pt', 523425, '8cb64e02fcc8de0327a8e13817e49c76c945ecf0052ceac97d3081480e8e48d6'),
            ('voices/af_heart.pt', 523425, '0ab5709b8ffab19bfd849cd11d98f75b60af7733253ad0d67b12382a102cb4ff'),
            ('voices/af_jessica.pt', 523435, 'cdfdccb8cc975aa34ee6b89642963b0064237675de0e41a30ae64cc958dd4e87'),
            ('voices/af_kore.pt', 523420, '8bfbc512321c3db49dff984ac675fa5ac7eaed5a96cc31104d3a9080e179d69d'),
            ('voices/af_nicole.pt', 523430, 'c5561808bcf5250fe8c5f5de32caf2d94f27e57e95befdb098c5c85991d4c5da'),
            ('voices/af_nova.pt', 523420, 'e0233676ddc21908c37a1f102f6b88a59e4e5c1bd764983616eb9eda629dbcd2'),
            ('voices/af_river.pt', 523425, 'e149459bd9c084416b74756b9bd3418256a8b839088abb07d463730c369dab8f'),
            ('voices/af_sarah.pt', 523425, '49bd364ea3be9eb3e9685e8f9a15448c4883112a7c0ff7ab139fa4088b08cef9'),
            ('voices/af_sky.pt', 523351, 'c799548aed06e0cb0d655a85a01b48e7f10484d71663f9a3045a5b9362e8512c'),
            ('voices/am_adam.pt', 523420, 'ced7e284aba12472891be1da3ab34db84cc05cc02b5889535796dbf2d8b0cb34'),
            ('voices/am_echo.pt', 523420, '8bcfdc852bc985fb45c396c561e571ffb9183930071f962f1b50df5c97b161e8'),
            ('voices/am_eric.pt', 523420, 'ada66f0eefff34ec921b1d7474d7ac8bec00cd863c170f1c534916e9b8212aae'),
            ('voices/am_fenrir.pt', 523430, '98e507eca1db08230ae3b6232d59c10aec9630022d19accac4f5d12fcec3c37a'),
            ('voices/am_liam.pt', 523420, 'c82550757ddb31308b97f30040dda8c2d609a9e2de6135848d0a948368138518'),
            ('voices/am_michael.pt', 523435, '9a443b79a4b22489a5b0ab7c651a0bcd1a30bef675c28333f06971abbd47bd37'),
            ('voices/am_onyx.pt', 523420, 'e8452be16cd0f6da7b4579eaf7b1e4506e92524882053d86d72b96b9a7fed584'),
            ('voices/am_puck.pt', 523420, 'dd1d8973f4ce4b7d8ae407c77a435f485dabc052081b80ea75c4f30b84f36223'),
            ('voices/am_santa.pt', 523425, '7f2f7582fa2b1f160e90aafe6d0b442a685e773608b6667e545d743b073e97a7'),
            ('voices/zf_xiaobei.npy', 522368, '724396a699dcfcdddfe6e0401fd999aa5eb7e309920aa06d64c8777573493667'),
            ('voices/zf_xiaoni.npy', 522368, 'b4c5631d527488e123f081a801b0df272dfd25b68f8cb3b90a773c1a03f38963'),
            ('voices/zf_xiaoxiao.npy', 522368, '43f2909f4b653ddad32238a11ad3abe8c895521cbdfd0e78b11987c5eed19cd4'),
            ('voices/zf_xiaoyi.npy', 522368, 'ee0f61472ce41e69db3116467727eb3cba9982d92dbb03e0dfeea270c192c283'),
            ('voices/zm_yunjian.npy', 522368, '69c1b319a07552044b92685a964fce9c0776bab8a39d0e8e477a557841418474'),
            ('voices/zm_yunxi.npy', 522368, 'c533d5af3009b830114aeca0542dbcce08a2592f4cdbc386040ed22f71ef6c2b'),
            ('voices/zm_yunxia.npy', 522368, 'aadbf3aec940f1921f4fa192ff942627069b9dc74954c67a9ceeb8a5583b112d'),
            ('voices/zm_yunyang.npy', 522368, '8ec700efba83b23376b468def4f74deffe58dafc0b0a6c9d4d8a341d6374a77a'),
        ), preinstalled=True,
    ),
}
WHISPER_ALTERNATES = (
    LocalModel("whisper-tiny-en", "Whisper Tiny English", "Systran/faster-whisper-tiny.en",
               "0d3d19a32d3338f10357c0889762bd8d64bbdeba", "1.2.1", "MIT", "stt", "model.bin", 75537502,
               "1a5afae06a4db91c975c9a9d78be5cc110ee4ea022ad57d55492e4550e936b2a",
               ("config.json", "tokenizer.json", "vocabulary.txt"), languages=("en",)),
    LocalModel("whisper-large-v3-turbo", "Whisper Large-v3-Turbo", "dropbox-dash/faster-whisper-large-v3-turbo",
               "0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf", "1.2.1", "MIT", "stt", "model.bin", 1617884929,
               "e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da",
               ("config.json", "tokenizer.json", "preprocessor_config.json", "vocabulary.json"), supports_cantonese=True),
)
# Multilingual tokenizer codes provided by the pinned Faster-Whisper adapter.
WHISPER_LANGUAGES = """af am ar as az ba be bg bn bo br bs ca cs cy da de el en es et eu fa fi fo fr gl gu
ha haw he hi hr ht hu hy id is it ja jw ka kk km kn ko la lb ln lo lt lv mg mi mk ml mn mr ms mt my ne nl nn no oc pa
pl ps pt ro ru sa sd si sk sl sn so sq sr su sv sw ta te tg th tk tl tr tt uk ur uz vi yi yo zh""".split()


class Engines:
    def __init__(self, storage, registry, *, release_catalog=False):
        self.storage, self.registry = storage, registry
        self.enabled = set()
        self.release_check = None
        self.models: dict[str, dict[tuple[str, str], LocalModel]] = {}
        self.runtime_devices: dict[str, set[str]] = {}
        from release_policy import retained
        for engine, default in LOCAL_MODELS.items():
            definitions = (default, *{WHISPER: WHISPER_ALTERNATES}.get(engine, ()))
            if release_catalog:
                definitions = tuple(item for item in definitions if retained(engine, item.id, item.revision))
                if not definitions:
                    continue
                default = definitions[0]
            if engine in registry.engines or (default.id, default.revision) in registry.models:
                continue
            capabilities = {default.capability} | ({"tts"} if engine in TTS_ENGINES else set())
            publisher = {PARAKEET: "NVIDIA", CANARY: "NVIDIA",
                         CANARY_QWEN: "NVIDIA",
                         CHATTERBOX: "Resemble AI"}.get(engine, default.repository.split("/")[0])
            self.register_engine(engine, publisher.lower().replace(" ", "-"), publisher,
                                 "Faster-Whisper" if engine == WHISPER else default.name,
                                 capabilities, "cpu", default.runtime_version)
            self.models[engine] = {}
            for definition in definitions:
                key = (definition.id, definition.revision)
                if key not in registry.models:
                    self.register_local_model(engine, definition, capabilities)
                    self.models[engine][key] = definition
            self.enabled.add(engine)
        if OPENAI not in registry.engines:
            self.register_engine(OPENAI, "openai", "OpenAI", "OpenAI Responses",
                                 {"llm", "text_polishing", "translation", "stt", "tts", "vision",
                                  "function_calling", "structured_outputs", "openai_director",
                                  "transcription_timestamps"}, "remote", "1")
            self.enabled.add(OPENAI)

    def register_local_model(self, engine, definition, capabilities):
        source = f"https://huggingface.co/{definition.repository}/tree/{definition.revision}"
        languages = list(definition.languages) or WHISPER_LANGUAGES + (["yue"] if definition.supports_cantonese else [])
        if engine in TTS_ENGINES:
            languages = list(TTS_LANGUAGES[engine])
        elif engine == PARAKEET:
            languages = ["en"]
        elif engine == CANARY:
            languages = "bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro sk sl es sv ru uk".split()
        elif engine == CANARY_QWEN:
            languages = ["en"]
        weights = {"identifier": definition.license, "exact_revision": definition.revision, "official_url": source}
        runtime_license = {"identifier": definition.license, "official_url": {
            WHISPER: "https://github.com/SYSTRAN/faster-whisper/blob/master/LICENSE",
            GPT_SOVITS: "https://github.com/RVC-Boss/GPT-SoVITS/blob/main/LICENSE",
            CHATTERBOX: "https://github.com/resemble-ai/chatterbox/blob/ab55923c27757c90cfcc407baa57dc25a7d25217/LICENSE",
        }.get(engine, "https://github.com/k2-fsa/sherpa-onnx/blob/master/LICENSE")}
        if engine in NEW_TTS_LANGUAGES:
            weights.update(commercial_use=CommercialUse.PERMITTED, redistribution="permitted",
                           restrictions=["Retain the applicable license and notices with redistribution."])
            runtime_license.update(identifier="MIT", commercial_use=CommercialUse.PERMITTED, redistribution="permitted")
        if engine == KOKORO:
            runtime_license.update(identifier="MIT", official_url="https://github.com/microsoft/onnxruntime/blob/v1.24.4/LICENSE")
        if engine in ONNX_STT:
            runtime_license["identifier"] = "Apache-2.0"
        if engine == CANARY:
            runtime_license.update(identifier="MIT", official_url="https://github.com/istupakov/onnx-asr/blob/main/LICENSE")
        elif engine == CANARY_QWEN:
            runtime_license.update(identifier="MIT",
                                   official_url=f"https://github.com/TigreGotico/onnx-asr/blob/{definition.runtime_version}/LICENSE")
        if engine in (PARAKEET, CANARY, CANARY_QWEN):
            exporter, original = {
                CANARY: ("onnx-asr", "nvidia/canary-1b-v2"),
                PARAKEET: ("sherpa-onnx", "nvidia/parakeet-tdt-0.6b-v2"),
                CANARY_QWEN: ("OpenVoiceOS", "nvidia/canary-qwen-2.5b"),
            }[engine]
            weights.update(official_url="https://creativecommons.org/licenses/by/4.0/",
                           commercial_use=CommercialUse.PERMITTED, redistribution="permitted",
                           source_repository=f"https://huggingface.co/{original}",
                           attribution=f"NVIDIA original weights; {exporter} INT8 conversion. Indicate modifications.")
        artifacts = ([{"id": f"file-{index}", "relative_path": name, "size_bytes": size, "sha256": digest}
                      for index, (name, size, digest) in enumerate(definition.pinned_artifacts())]
                     if definition.side_artifacts else [{"id": "weights", "relative_path": definition.artifact}])
        licenses = [LicenseRecord(kind="model_weights", license=License(**weights)),
                    LicenseRecord(kind="runtime" if engine in ONNX_STT | SPEECH_LLM_ENGINES | {KOKORO} else "source_code", license=License(**runtime_license))]
        self.registry.register_model(ModelManifest(
            schema_version=1, id=definition.id, name=definition.name, engine_id=engine,
            revision=definition.revision, source="byom", source_url=source, capabilities=capabilities,
            languages=languages,
            connection=Connection(id=engine, runtime_instance_id=engine),
            artifacts=artifacts,
            licenses=licenses,
        ), builtin=True)
        key = (definition.id, definition.revision)
        if engine in {CANARY, *SPEECH_LLM_ENGINES}:
            self.registry.models[key] = self.registry.models[key].model_copy(update={"default_source_language": "en"})
        elif engine == WHISPER and definition == LOCAL_MODELS[engine]:
            self.registry.models[key] = self.registry.models[key].model_copy(
                update={"is_default": True, "evaluation_only": False})

    def register_engine(self, engine_id, provider, label, name, capabilities, device, version):
        self.registry.register_engine(EngineManifest(
            schema_version=1, adapter_api_version=1, id=engine_id, adapter_id=engine_id, adapter_version="1",
            provider_id=provider, provider_name=label, name=name, capabilities=capabilities,
            execution="cloud_api" if device == "remote" else "local_managed",
            devices={device}, cpu_supported=device == "cpu",
            runtime=Runtime(id=engine_id, version=version), gpu_supported=False,
        ))

    def paths(self, engine, definition=None):
        definition = definition or LOCAL_MODELS[engine]
        configured = os.environ.get("VOXORA_MODEL_DIRECTORY")
        base = Path(configured) if configured else self.storage.paths["models"]
        if not base.is_absolute() or base.is_symlink() or base.is_junction():
            raise ProjectError("invalid_model_directory", 422)
        if engine == WHISPER and definition.id.startswith("local-"):
            model = safe_child(safe_child(safe_child(base, "voxora-packages-v1"), definition.id), definition.revision)
        else:
            model = safe_child(base, f"{definition.id}-{definition.revision}")
        runtime_base = Path(os.environ.get("VOXORA_RUNTIME_DIRECTORY") or self.storage.paths["runtimes"])
        if not runtime_base.is_absolute() or runtime_base.is_symlink() or runtime_base.is_junction():
            raise ProjectError("invalid_model_directory", 422)
        environment = safe_child(runtime_base, engine)
        if engine in (KOKORO, CHATTERBOX) and getattr(self, "release_check", None):
            return model, safe_child(safe_child(environment, "python"), "python.exe")
        python = safe_child(environment, "python.exe" if sys.platform == "win32" else "python")
        if (engine == KOKORO or engine in NEW_TTS_LANGUAGES) and sys.platform == "win32" and not python.is_file():
            python = safe_child(safe_child(environment, "Scripts"), "python.exe")
        return model, python

    def refresh(self, engine):
        ready = False
        devices = self.runtime_devices.get(engine, set())
        for key, definition in self.models[engine].items():
            model = self.registry.models[key]
            if model.managed_package:
                continue
            installed, model_ready = self.model_status(engine, definition)
            if engine in DEVICE_PROBED_ENGINES:
                model_ready = model_ready and bool(devices)
            model_ready = model_ready and model.package_selectable is not False
            self.registry.models[key] = model.model_copy(
                update={"installed": installed and not model.package_removed, "ready": model_ready})
            ready |= model_ready
        availability = {"installed": ready}
        if engine in DEVICE_PROBED_ENGINES:
            availability.update(devices=devices or {"cpu"}, gpu_supported="gpu" in devices)
        self.registry.engines[engine] = self.registry.engines[engine].model_copy(update=availability)

    def model_status(self, engine, definition):
        installed = ready = False
        try:
            model, python = self.paths(engine, definition)
            weight = artifact_path(model, definition.artifact)
            if definition.weight_bytes:
                installed = all(file.is_file() and file.stat().st_size == size
                                for name, size, _ in definition.pinned_artifacts()
                                for file in (artifact_path(model, name),)) and all(
                                    safe_child(model, name).is_file() for name in definition.support_files)
            else:
                installed = weight.is_file() and weight.stat().st_size > 100_000_000
            marker = safe_child(model, "voxora-ready.json")
            ready = installed and python.is_file() and marker.read_bytes()[:4096] == self.model_signature(definition, model, python)
        except (OSError, ValueError, ProjectError):
            pass
        return installed, ready

    @staticmethod
    def signature(version, python, weight):
        return json.dumps([version, str(python), python.stat().st_mtime_ns, weight.stat().st_mtime_ns]).encode()

    def model_signature(self, definition, model, python):
        weight = artifact_path(model, definition.artifact)
        signature = self.signature(definition.runtime_version, python, weight)
        if definition.side_artifacts:
            files = [(name, digest, file.stat().st_size, file.stat().st_mtime_ns)
                     for name, _, digest in definition.pinned_artifacts() for file in (artifact_path(model, name),)]
            if definition.preinstalled:
                # Keep the marker bounded for models with several nested assets.
                return hashlib.sha256(json.dumps([signature.decode(), files]).encode()).hexdigest().encode()
            return json.dumps([signature.decode(), files]).encode()
        if definition.weight_sha256:
            support = [(file.stat().st_size, file.stat().st_mtime_ns) for file in
                       (safe_child(model, name) for name in definition.support_files)]
            return json.dumps([signature.decode(), definition.weight_sha256, weight.stat().st_size, support]).encode()
        return signature

    def package_devices(self, definition):
        try:
            model, _ = self.paths(WHISPER, definition)
            devices = safe_child(model, "voxora-devices").read_text(encoding="ascii")
            return {"cpu", "gpu"} if devices == "cpu,gpu" else {"cpu"} if devices == "cpu" else set()
        except (OSError, ValueError, ProjectError):
            return set()

    def local(self, engine, directory, operation, check, *, definition=None, model_directory=None,
              package_probe=False, package_cuda=False, update_probe=False, **request):
        definition = definition or LOCAL_MODELS[engine]
        if operation == "install" and (engine in OFFLINE_ONLY_ENGINES or definition.preinstalled):
            raise ProjectError("unsupported_processing_model", 422)
        model, python = self.paths(engine, definition)
        if model_directory is not None:
            model = model_directory
        if not python.is_file():
            raise ProjectError("runtime_missing", 422)
        if self.release_check:
            self.release_check(engine, definition, model, python, operation, check)
        if operation == "install":
            model.parent.mkdir(parents=True, exist_ok=True)
        signature = None
        if operation == "probe" and definition.weight_sha256:
            installed, verified_files = ((True, False) if package_probe or update_probe else self.model_status(engine, definition))
            if not installed:
                raise ProjectError("model_not_ready", 422)
            signature = self.model_signature(definition, model, python)
            for name, _, expected in (() if engine in DEVICE_PROBED_ENGINES and verified_files else definition.pinned_artifacts()):
                digest = hashlib.sha256()
                with artifact_path(model, name).open("rb") as source:
                    for block in iter(lambda: source.read(8 * 1024 * 1024), b""):
                        check()
                        digest.update(block)
                if digest.hexdigest() != expected:
                    raise ProjectError("model_not_ready", 422)
        (directory / "request.json").write_text(json.dumps({
            **request, "operation": operation, "engine": engine, "model_path": str(model),
            "repository": definition.repository, "revision": definition.revision,
            "preinstalled": definition.preinstalled,
            "managed_package": engine == WHISPER and definition.id.startswith("local-"),
            "package_probe": package_probe, "package_cuda": package_cuda, "update_probe": update_probe,
        }, ensure_ascii=False), encoding="utf-8")
        env = dict(os.environ, HF_HUB_DISABLE_TELEMETRY="1", HF_HUB_DISABLE_IMPLICIT_TOKEN="1",
                   PYTHONUTF8="1")
        # Release sidecars set a private DLL directory for their bundled Python.
        # Independent Conda environments need their own native libraries.
        path = next((key for key in env if key.lower() == "path"), "Path")
        if sys.platform == "win32":
            env[path] = os.pathsep.join([str(python.parent / "Library" / "bin"), str(python.parent), env.get(path, "")])
        env.pop("_PYI_APPLICATION_HOME_DIR", None)
        if operation != "install":
            env.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
        if engine in TTS_ENGINES and (operation in ("synthesize", "convert_voice", "video_voice") or engine == CHATTERBOX):
            # Native JIT libraries can cache compiled audio kernels without writing to the runtime.
            cache = safe_child(self.storage.paths["cache"], engine)
            cache.mkdir(exist_ok=True)
            env["NUMBA_CACHE_DIR"] = str(cache)
        script = Path(__file__).with_name("video_voice_worker.py" if operation == "video_voice" else "production_runtime.py")
        native = sys.platform == "win32" and getattr(sys, "frozen", False)
        if native:
            from ctypes import windll
            windll.kernel32.SetDllDirectoryW(None)
        metrics = {}
        try:
            # Isolated mode ignores PYTHONUTF8. Set UTF-8 explicitly for redirected Windows worker streams.
            synthesis = operation in ("synthesize", "video_voice")
            execute([python, "-I", "-X", "utf8", "-B", script, directory], check,
                    timeout=14400 if synthesis else 3600,
                    progress_file=directory / "progress" if synthesis else None, environment=env, measured=metrics,
                    process_tree=operation == "video_voice" or engine in NEW_TTS_LANGUAGES,
                    on_failure=lambda status, stderr: worker_failure(engine, operation, status, stderr))
        finally:
            if native:
                windll.kernel32.SetDllDirectoryW(str(Path(sys._MEIPASS)))
        result = json.loads((directory / "result.json").read_text(encoding="utf-8"))
        metrics.update(result.get("worker_timings", {}))
        result["metrics"] = metrics
        if operation in ("install", "probe"):
            if result["version"] != definition.runtime_version:
                raise ProjectError("runtime_version", 422)
            verified = self.model_signature(definition, model, python)
            if signature is not None and verified != signature:
                raise ProjectError("model_not_ready", 422)
            if engine in DEVICE_PROBED_ENGINES:
                devices = result.get("devices")
                if devices not in (["cpu"], ["cpu", "gpu"]):
                    raise ProjectError("runtime_version", 422)
            marker = safe_child(model, "voxora-ready.json")
            temporary = safe_child(model, "voxora-ready.next")
            temporary.write_bytes(verified)
            os.replace(temporary, marker)
            if package_probe:
                devices = result.get("devices")
                if devices not in (["cpu"], ["cpu", "gpu"]):
                    raise ProjectError("runtime_version", 422)
                (model / "voxora-devices").write_text(",".join(devices), encoding="ascii")
            elif engine in DEVICE_PROBED_ENGINES and not update_probe:
                self.runtime_devices[engine] = set(devices)
            if not package_probe and not update_probe:
                self.refresh(engine)
        return result


def artifact_path(root, relative):
    for part in relative.split("/"):
        root = safe_child(root, part)
    return root
