"""Registry and credential lifecycle for built-in cloud drivers."""

from dataclasses import dataclass
from datetime import date, datetime, timezone
from hashlib import sha256
import json
from threading import RLock
from typing import Callable, Mapping, Protocol
from uuid import uuid4

from database import ProjectError
from model_packages import atomic_write, read_bounded
import openai_realtime as realtime
import production_openai as openai
from schemas import Connection, License, LicenseRecord, ModelManifest
from storage import safe_child


@dataclass(frozen=True)
class CloudModel:
    capabilities: frozenset[str]
    languages: tuple[str, ...] = ()
    voices: tuple[str, ...] = ()
    ends_on: date | None = None

    def active(self) -> bool:
        return self.ends_on is None or datetime.now(timezone.utc).date() < self.ends_on


class CloudDriver(Protocol):
    id: str
    name: str
    terms_url: str
    models: Mapping[str, CloudModel]
    def read_key(self) -> str | None: ...
    def configure(self, key: str | None) -> None: ...
    def verify(self, key: str, model: str) -> None: ...
    def list_models(self, key: str) -> list[str]: ...
    def rewrite(self, key, model, segments, terms, instructions, target=None, **options): ...
    def transcribe(self, key, model, path, language, check: Callable[[], None]): ...
    def speak(self, key, model, text, voice, check: Callable[[], None]): ...


class OpenAIDriver:
    id = "openai-responses"  # Retain existing task and configuration identities.
    name = "OpenAI"
    terms_url = "https://openai.com/policies/services-agreement/"
    rewrite_model = CloudModel(frozenset({"llm", "text_polishing", "translation"}))
    director_model = CloudModel(frozenset({"llm", "text_polishing", "translation", "vision",
                                          "function_calling", "structured_outputs", "openai_director"}))
    # gpt-transcribe is the current low-cost text-only transcription endpoint. Whisper 1 remains
    # timestamp-capable during its documented transition window and is marked legacy in UI/docs.
    stt_model = CloudModel(frozenset({"stt"}), tuple("en zh ja ko es fr de it pt ru ar hi nl pl sv tr uk vi id he th".split()))
    timed_stt_model = CloudModel(stt_model.capabilities | {"transcription_timestamps"}, stt_model.languages,
                                 ends_on=date(2027, 2, 26))
    speech_model = CloudModel(frozenset({"tts"}),
        tuple("af ar hy az be bs bg ca zh hr cs da nl en et fi fr gl de el he hi hu is id it ja kn kk ko lv lt mk ms mr mi ne no fa pl pt ro ru sr sk sl es sw sv tl ta th tr uk ur vi cy".split()),
        tuple("alloy ash coral echo fable nova onyx sage shimmer".split()), date(2027, 1, 6))
    mini_speech = CloudModel(speech_model.capabilities, speech_model.languages,
        (*speech_model.voices, "ballad", "verse", "marin", "cedar"), speech_model.ends_on)
    models = {
        **dict.fromkeys(("gpt-4.1", "gpt-4.1-2025-04-14", "gpt-4.1-mini", "gpt-4.1-mini-2025-04-14",
                         "gpt-4.1-nano", "gpt-4.1-nano-2025-04-14", "gpt-5-mini", "gpt-5-mini-2025-08-07"), rewrite_model),
        **dict.fromkeys(("gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol",
                         "gpt-6-luna", "gpt-6-sol", "gpt-6-astra", "gpt-5.6", "gpt-5.6-sol",
                         "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5", "gpt-5.5-2026-04-23",
                         "gpt-5.4", "gpt-5.4-mini", "gpt-5.4-mini-2026-03-17"), director_model),
        "whisper-1": timed_stt_model, "gpt-transcribe": stt_model, "gpt-4o-mini-tts": mini_speech,
        "tts-1": speech_model, "tts-1-hd": speech_model,
        realtime.MODEL: CloudModel(speech_model.capabilities, voices=realtime.VOICES),
    }

    def read_key(self): return openai.read_key()

    def configure(self, key): openai.configure(key)

    def verify(self, key, model): openai.verify_model(key, model)

    def list_models(self, key): return openai.list_models(key)

    def rewrite(self, *args, **kwargs): return openai.rewrite(*args, **kwargs)

    def transcribe(self, *args, **kwargs): return openai.transcribe(*args, **kwargs)

    def director_response(self, key, payload, check): return openai.director_response(key, payload, check)

    def transcribe_director_audio(self, key, path, languages=(), prompt="", check=lambda: None, keywords=()):
        return openai.transcribe_text(key, path, languages, prompt, check, keywords)

    def speak(self, key, model, text, voice, check):
        if model == realtime.MODEL:
            return realtime.speak(key, text, voice, check)
        return openai.speak(key, model, text, voice, check)


class CloudConnection:
    def __init__(self, storage, registry, driver: CloudDriver):
        self.registry = registry
        self.driver = driver
        self.lock = RLock()
        self.path = safe_child(storage.paths["settings"], f"cloud-{driver.id}-v1.json")
        self.generation = uuid4().hex
        self.models: set[str] = set()
        self.verified: set[str] = set()
        self.key_fingerprint = None
        self.registered_at: dict[str, str] = {}
        self.disabled: set[str] = set()
        self.connection_result = None
        try:
            document = json.loads(read_bounded(self.path))
            self.generation = str(document["generation"])
            if len(self.generation) != 32 or not all(char in "0123456789abcdef" for char in self.generation):
                raise ValueError("Invalid generation")
            self.models = {name for name in document["models"] if name in driver.models}
            self.verified = set(document["verified"]) & self.models
            self.key_fingerprint = document.get("credential_fingerprint")
            dates = document.get("registered_at", {})
            if isinstance(dates, dict):
                self.registered_at = {name: value for name, value in dates.items()
                                      if name in self.models and isinstance(value, str)}
            disabled = document.get("disabled", [])
            if isinstance(disabled, list):
                self.disabled = {name for name in self.models if name in disabled}
            result = document.get("connection_result")
            if result in ("connected", "connection_failed"):
                self.connection_result = result
            elif document.get("connection_verified") is True:
                self.connection_result = "connected"
        except (OSError, TypeError, ValueError, KeyError):
            # Legacy registration never proved account access or model capability.
            legacy = safe_child(storage.paths["settings"], "prototype-openai-models.json")
            try:
                previous = json.loads(read_bounded(legacy))
                self.models = {name for name in previous if name in driver.models} if isinstance(previous, list) else set()
            except (OSError, TypeError, ValueError):
                self.models = set()
            self.models.add("gpt-4.1-mini-2025-04-14")
            self.generation = uuid4().hex
            self.verified.clear()
            self.key_fingerprint = None
        self.refresh()

    def configured(self):
        try:
            return bool(self.driver.read_key())
        except ProjectError:
            return False

    @staticmethod
    def fingerprint(key):
        # Used only inside the sidecar to invalidate verification after out-of-band vault changes.
        return sha256(key.encode("ascii")).hexdigest() if key else None

    def save(self, models, verified, generation, fingerprint=None, *,
             registered_at=None, disabled=None, connection_result=None):
        dates = self.registered_at if registered_at is None else registered_at
        dates = {name: value for name, value in dates.items() if name in models}
        disabled = (self.disabled if disabled is None else disabled) & models
        if connection_result is None and fingerprint and fingerprint == self.key_fingerprint:
            connection_result = self.connection_result
        atomic_write(self.path, json.dumps({"generation": generation, "models": sorted(models),
            "verified": sorted(verified), "credential_fingerprint": fingerprint, "registered_at": dates,
            "disabled": sorted(disabled), "connection_result": connection_result,
            "connection_verified": connection_result == "connected"}).encode())
        self.models, self.verified, self.generation, self.key_fingerprint = models, verified, generation, fingerprint
        self.registered_at, self.disabled, self.connection_result = dates, disabled, connection_result
        self.refresh()

    def refresh(self):
        try:
            credential = self.driver.read_key() if self.verified else None
        except ProjectError:
            credential = None
        available = bool(credential and self.fingerprint(credential) == self.key_fingerprint)
        for name in self.models:
            model = self.driver.models[name]
            key = name, name
            record = self.registry.models.get(key)
            if record and record.engine_id != self.driver.id:
                continue
            if not record:
                self.registry.register_model(ModelManifest(schema_version=1, id=name, name=name,
                    engine_id=self.driver.id, revision=name, source="byom", capabilities=model.capabilities,
                    languages=list(model.languages) or None, connection=Connection(id=self.driver.id, external_model_id=name),
                    licenses=[LicenseRecord(kind="provider_terms", license=License(name=f"{self.driver.name} Services Agreement",
                        official_url=self.driver.terms_url))]))
                record = self.registry.models[key]
            ready = available and name in self.verified and name not in self.disabled and model.active()
            # Cloud readiness describes account access, with no local weights installed.
            self.registry.models[key] = record.model_copy(update={"ready": ready, "cloud_voices": list(model.voices)})
        for key, record in self.registry.models.copy().items():
            if record.engine_id == self.driver.id and key[0] not in self.models:
                del self.registry.models[key]

    def configure(self, key):
        with self.lock:
            self.driver.configure(key)
            self.save(self.models, set(), uuid4().hex)

    def verify_connection(self):
        with self.lock:
            key = self.driver.read_key()
            if not key:
                raise ProjectError("credential_required", 422)
            generation = self.generation
            fingerprint = self.fingerprint(key)
        try:
            models = self.driver.list_models(key)
        except ProjectError as exc:
            with self.lock:
                if generation == self.generation and key == self.driver.read_key():
                    keep_proofs = exc.code != "provider_auth" and fingerprint == self.key_fingerprint
                    self.save(self.models, self.verified if keep_proofs else set(),
                              generation if keep_proofs else uuid4().hex, fingerprint,
                              connection_result="connection_failed")
            raise
        with self.lock:
            if generation != self.generation or key != self.driver.read_key():
                raise ProjectError("cloud_configuration_changed", 409)
            same_key = fingerprint == self.key_fingerprint
            self.save(self.models, self.verified if same_key else set(),
                      generation if same_key else uuid4().hex, fingerprint, connection_result="connected")
        return models

    def register(self, names):
        with self.lock:
            pending = set(names) - self.models
            for name in pending:
                model = self.driver.models.get(name)
                existing = self.registry.models.get((name, name))
                if not model or (existing and existing.engine_id != self.driver.id):
                    raise ProjectError("invalid_provider_model", 422)
                if not model.active():
                    raise ProjectError("provider_model_missing", 422)
            if pending:
                now = datetime.now(timezone.utc).isoformat()
                dates = {**self.registered_at, **dict.fromkeys(pending, now)}
                self.save(self.models | pending, self.verified, self.generation, self.key_fingerprint,
                          registered_at=dates)

    def manage(self, action, name):
        if name not in self.driver.models:
            raise ProjectError("invalid_provider_model", 422)
        if action == "add":
            self.register([name])
            return
        with self.lock:
            if action == "remove":
                self.save(self.models - {name}, self.verified - {name}, uuid4().hex, self.key_fingerprint)
                return
            if name not in self.models:
                raise ProjectError("invalid_provider_model", 422)
            if action in {"enable", "disable"}:
                disabled = self.disabled | {name} if action == "disable" else self.disabled - {name}
                if disabled != self.disabled:
                    self.save(self.models, self.verified, uuid4().hex, self.key_fingerprint, disabled=disabled)
                return
            if action != "verify" or name in self.disabled:
                raise ProjectError("cloud_model_unverified", 422)
            if not self.driver.models[name].active():
                raise ProjectError("provider_model_missing", 422)
            key = self.driver.read_key()
            if not key:
                raise ProjectError("credential_required", 422)
            generation = self.generation
            fingerprint = self.fingerprint(key)
        try:
            self.driver.verify(key, name)
        except ProjectError as exc:
            if exc.code in {"provider_auth", "provider_access", "provider_model_missing"}:
                with self.lock:
                    if generation == self.generation and key == self.driver.read_key():
                        if exc.code == "provider_auth":
                            self.save(self.models, set(), uuid4().hex, fingerprint,
                                      connection_result="connection_failed")
                        elif name in self.verified:
                            self.save(self.models, self.verified - {name}, uuid4().hex, self.key_fingerprint)
            raise
        with self.lock:
            if generation != self.generation or key != self.driver.read_key() or name not in self.models:
                raise ProjectError("cloud_configuration_changed", 409)
            same_key = self.key_fingerprint == fingerprint
            previous = self.verified if same_key else set()
            next_generation = generation if same_key or self.key_fingerprint is None else uuid4().hex
            self.save(self.models, previous | {name}, next_generation, fingerprint)

    def authorize(self, name, generation):
        with self.lock:
            key = self.driver.read_key()
            if not key:
                raise ProjectError("credential_required", 422)
            if generation != self.generation:
                raise ProjectError("cloud_configuration_changed", 409)
            if name in self.disabled or name not in self.verified or self.fingerprint(key) != self.key_fingerprint:
                raise ProjectError("cloud_model_unverified", 422)
            if not self.driver.models[name].active():
                raise ProjectError("provider_model_missing", 422)
            return key

    def status(self):
        with self.lock:
            self.refresh()
            key = None
            try:
                key = self.driver.read_key()
                status = "not_connected" if not key else "not_verified"
                if key and self.fingerprint(key) == self.key_fingerprint and self.connection_result:
                    status = self.connection_result
            except ProjectError:
                status = "connection_failed"
            return {"name": self.driver.name, "configured": bool(key), "connection_status": status,
                    "connection_verified": status == "connected",
                    "generation": self.generation,
                    "models": {name: {"capabilities": sorted(model.capabilities), "registered": name in self.models,
                        "registered_at": self.registered_at.get(name), "active": model.active(),
                        "disabled": name in self.disabled,
                        "verified": bool((record := self.registry.models.get((name, name))) and
                                         record.engine_id == self.driver.id and record.ready)}
                               for name, model in self.driver.models.items()}}
