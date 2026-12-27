"""Version 1 execution boundary for the built-in provider adapters."""

from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterator, Protocol, TypedDict
import re

from database import ProjectError
import production_openai as openai
from production_engines import DEVICE_PROBED_ENGINES, LOCAL_MODELS, STT_ENGINES
from project_contracts import EngineSelection
from tts_runtime_adapters import KOKORO, kokoro_voice, tts_language

PROVIDER_API_VERSION = 1


@dataclass(frozen=True)
class ProviderContext:
    directory: Path
    check: Callable[[], None]

    def report(self, fraction: float) -> None:
        if 0 <= fraction <= 1:
            (self.directory / "progress").write_text(str(fraction), encoding="ascii")
        self.check()


@dataclass(frozen=True)
class Recognize:
    identity: EngineSelection
    language: str | None


@dataclass(frozen=True)
class Synthesize:
    identity: EngineSelection
    language: str
    segments: list[str]
    reference_text: str
    reference_language: str | None = None
    sentence_ids: list[str] | None = None
    sentence_windows_ms: list[int] | None = None


@dataclass(frozen=True)
class Rewrite:
    identity: EngineSelection
    source_language: str
    output_language: str
    translate: bool
    instructions: str
    terms: list


class RecognitionResult(TypedDict):
    language: str
    segments: list[dict]


class SpeechResult(TypedDict):
    metrics: dict


class RewriteSession(Protocol):
    def __call__(self, rows: list[dict], **options) -> list[str]: ...


class MediaProvider(Protocol):
    def transcribe(self, media_kind, operation, source, directory, check, identity, recognize,
                   *, use_clips=False) -> tuple[RecognitionResult, dict | None]: ...


class AIProvider(Protocol):
    def resolve(self, operation: str, selection: EngineSelection | None, language: str) -> EngineSelection: ...
    def transcribe(self, request: Recognize, context: ProviderContext, **options) -> RecognitionResult: ...
    def synthesize(self, request: Synthesize, context: ProviderContext) -> SpeechResult: ...
    def rewrite(self, request: Rewrite, context: ProviderContext): ...


class BuiltinProviders:
    """Translate workflow requests into trusted, isolated adapter calls.

    The existing ProjectError codes and cancellation exception cross this boundary.
    The task service remains responsible for persistence and output publication.
    """

    def __init__(self, engines, cloud=None):
        self.engines = engines
        self.cloud = cloud or {}

    def resolve(self, operation: str, selection: EngineSelection | None, language: str) -> EngineSelection:
        expected = {"polish": "text_polishing", "translate": "translation"}.get(operation)
        if not selection:
            raise ProjectError("model_required", 422)
        engine = self.engines.registry.engines.get(selection.engine)
        model = self.engines.registry.model(selection.model, selection.model_revision)
        if (not engine or engine.id not in self.engines.enabled or not model or model.engine_id != engine.id
                or selection.capability not in model.capabilities):
            raise ProjectError("model_required", 422)
        if selection.adapter_api_version not in (None, PROVIDER_API_VERSION):
            raise ProjectError("unsupported_processing_model", 422)
        if model.package_selectable is False:
            raise ProjectError("model_not_ready", 422)
        remote = engine.id in self.cloud
        if expected and (not remote or selection.capability != expected):
            raise ProjectError("unsupported_processing_model", 422)
        if remote:
            spec = self.cloud[engine.id].driver.models.get(model.id)
            if not spec or selection.capability not in spec.capabilities:
                raise ProjectError("unsupported_processing_model", 422)
            required = {"transcribe": "stt", "speak": "tts", "render_video": "tts",
                        "polish": "text_polishing", "translate": "translation"}.get(operation)
            if required is None or selection.capability != required:
                raise ProjectError("unsupported_processing_model", 422)
            code = openai.LANGUAGES.get(language.casefold(), language.casefold().split("-")[0])
            if language == "Mandarin Chinese":
                code = "zh"
            if spec.languages and not (required == "stt" and code == "auto") and code not in spec.languages:
                raise ProjectError("unsupported_processing_model", 422)
            if required == "tts" and selection.parameters.get("cloud_voice", "alloy") not in spec.voices:
                raise ProjectError("unsupported_processing_model", 422)
        if operation in ("synthesize", "test_voice", "speak", "render_video") and not remote:
            if engine.id == KOKORO:
                if operation not in ("speak", "render_video") or selection.capability != "tts" or not tts_language(engine.id, language):
                    raise ProjectError("unsupported_processing_model", 422)
            elif selection.capability != "voice_cloning" or not tts_language(engine.id, language):
                raise ProjectError("unsupported_processing_model", 422)
        if operation in ("transcribe", "transcribe_reference") and not remote and (
                engine.id not in STT_ENGINES or selection.capability != "stt"):
            raise ProjectError("unsupported_processing_model", 422)
        if engine.id in LOCAL_MODELS:
            if (model.id, model.revision) not in self.engines.models[engine.id]:
                raise ProjectError("unsupported_processing_model", 422)
            if not model.ready:
                raise ProjectError("model_not_ready", 422)
        if model.managed_package:
            definition = self.engines.models[engine.id][model.id, model.revision]
            if not self.engines.model_status(engine.id, definition)[1]:
                raise ProjectError("model_not_ready", 422)
            if language != "auto" and ("en" if language == "English" else language) not in (model.languages or ()):
                raise ProjectError("unsupported_processing_model", 422)
        device = "remote" if remote else "cpu"
        verified_devices = model.devices if model.managed_package else engine.devices if engine.id in DEVICE_PROBED_ENGINES else None
        if "gpu" in (verified_devices or ()) and selection.device != "cpu":
            device = "gpu"
        if selection.device not in ("auto", device):
            raise ProjectError("unsupported_processing_model", 422)
        parameters = dict(selection.parameters)
        if engine.id == KOKORO:
            try:
                parameters["standard_voice"] = kokoro_voice(parameters, language)
                parameters.pop("mandarin_voice", None)
            except ValueError as exc:
                raise ProjectError("invalid_input", 422) from exc
        if remote and selection.capability == "tts":
            parameters["cloud_voice"] = parameters.get("cloud_voice", "alloy")
        return selection.model_copy(update={
            "provider": engine.provider_id, "adapter": engine.adapter_id, "adapter_version": engine.adapter_version,
            "adapter_api_version": engine.adapter_api_version, "runtime": engine.runtime.id,
            "runtime_version": engine.runtime.version, "connection": model.connection.id if model.connection else None,
            "device": device, "parameters": parameters,
        })

    def transcribe(self, request: Recognize, context: ProviderContext, **options) -> RecognitionResult:
        identity = request.identity
        if identity.device == "remote":
            connection = self.cloud[identity.engine]
            key = connection.authorize(identity.model, identity.parameters.get("cloud_config"))
            name = identity.parameters.get("transcription_audio_file", "input.wav")
            if name not in {"input.wav", "input.mp3"}:
                raise ProjectError("provider_input", 422)
            return connection.driver.transcribe(key, identity.model, context.directory / name, request.language, context.check)
        definition = self.engines.models[identity.engine][identity.model, identity.model_revision]
        return self.engines.local(identity.engine, context.directory, "transcribe", context.check,
                                  definition=definition, language=request.language, device=identity.device, **options)

    def synthesize(self, request: Synthesize, context: ProviderContext) -> SpeechResult:
        identity = request.identity
        if identity.device == "remote":
            if any(not 0 < len(text) <= 4096 for text in request.segments):
                raise ProjectError("cloud_text_too_large", 422)
            connection = self.cloud[identity.engine]
            for index, text in enumerate(request.segments):
                key = connection.authorize(identity.model, identity.parameters.get("cloud_config"))
                audio = connection.driver.speak(key, identity.model, text, identity.parameters["cloud_voice"], context.check)
                (context.directory / f"voice-{index}.wav").write_bytes(audio)
                context.report((index + 1) / len(request.segments))
            return {"metrics": {"elapsed_seconds": None, "peak_working_set": None}}
        definition = self.engines.models[identity.engine][identity.model, identity.model_revision]
        language = tts_language(identity.engine, request.language)
        if language is None:
            raise ProjectError("unsupported_processing_model", 422)
        device = {"device": identity.device} if identity.engine in DEVICE_PROBED_ENGINES else {}
        controls = {}
        if identity.engine == KOKORO:
            controls["parameters"] = {"standard_voice": kokoro_voice(identity.parameters)}
            if "production_speed" in identity.parameters:
                speed = identity.parameters["production_speed"]
                if type(speed) not in (int,float) or not 85 <= speed <= 115:
                    raise ProjectError("invalid_input", 422)
                controls["parameters"]["production_speed"] = speed
        return self.engines.local(identity.engine, context.directory, "synthesize", context.check,
                                  definition=definition, language=language, segments=request.segments,
                                  reference_text=request.reference_text,
                                  **({"sentence_ids": request.sentence_ids} if request.sentence_ids else {}),
                                  **({"sentence_windows_ms": request.sentence_windows_ms}
                                     if request.sentence_windows_ms else {}),
                                  **device, **controls)

    @contextmanager
    def rewrite(self, request: Rewrite, context: ProviderContext) -> Iterator[RewriteSession]:
        identity = request.identity
        target = request.output_language if request.translate else None
        terms = request.terms[:100]
        if identity.device == "remote":
            model = self.engines.registry.model(identity.model, identity.model_revision)
            external = model.connection.external_model_id if model and model.connection else None
            if not external or not re.fullmatch(r"[A-Za-z0-9_.-]{1,96}", external):
                raise ProjectError("invalid_input", 422)
            connection = self.cloud[identity.engine]

            def remote(rows, **options):
                context.check()
                credential = connection.authorize(external, identity.parameters.get("cloud_config"))
                return connection.driver.rewrite(credential, external, rows, terms, request.instructions, target,
                    polish_language=request.output_language if not target else "English", check=context.check, **options)

            yield remote
            return
        raise ProjectError("unsupported_processing_model", 422)
