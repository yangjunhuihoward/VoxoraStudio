from datetime import date
from enum import StrEnum
from typing import Annotated, Any, Generic, Literal, TypeVar
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, HttpUrl, field_validator, model_validator

Id = Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$")]
T = TypeVar("T")


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Envelope(StrictModel, Generic[T]):
    data: T


class Health(StrictModel):
    api_version: Literal[1] = 1
    status: Literal["ready"] = "ready"


class SystemInfo(StrictModel):
    os: str
    os_version: str
    architecture: str
    python: str


class Gpu(StrictModel):
    name: str
    vendor_id: int
    dedicated_bytes: int
    shared_bytes: int


class Hardware(StrictModel):
    cpu: str | None
    physical_cores: int | None
    logical_cores: int | None
    ram_total_bytes: int
    ram_available_bytes: int
    gpus: list[Gpu] | None
    nvidia_driver: str | None
    runtimes: dict[str, bool | None]


class StorageReport(StrictModel):
    root: str
    locations: dict[str, str]
    total_bytes: int
    free_bytes: int


class Capability(StrEnum):
    STT = "stt"
    LLM = "llm"
    POLISH = "text_polishing"
    TRANSLATION = "translation"
    TTS = "tts"
    CLONE = "voice_cloning"
    VAD = "speech_activity_detection"
    DENOISE = "noise_reduction"
    SEPARATE = "audio_separation"
    ALIGN = "audio_alignment"
    DIARIZE = "speaker_diarization"
    OCR = "optical_character_recognition"
    SCENES = "scene_detection"
    TRACK = "subject_tracking"
    LIP_SYNC = "lip_sync"
    VISION = "vision"
    TIMESTAMPS = "transcription_timestamps"
    FUNCTION_CALLING = "function_calling"
    STRUCTURED_OUTPUTS = "structured_outputs"
    OPENAI_DIRECTOR = "openai_director"


class Execution(StrEnum):
    MANAGED = "local_managed"
    EXTERNAL = "local_external"
    CLOUD = "cloud_api"
    CUSTOM = "custom_endpoint"


class Device(StrEnum):
    CPU = "cpu"
    GPU = "gpu"
    REMOTE = "remote"


class CommercialUse(StrEnum):
    PERMITTED = "permitted"
    RESTRICTED = "restricted"
    NONCOMMERCIAL = "non_commercial_only"
    UNKNOWN = "unknown"
    SEPARATE = "separately_licensed"


class LicenseClassification(StrEnum):
    PERMITTED = "permitted"
    CONDITIONAL = "conditional"
    EVALUATION_ONLY = "evaluation_only"
    REVIEW_REQUIRED = "review_required"


class License(StrictModel):
    name: str | None = None
    identifier: str | None = None
    official_url: HttpUrl | None = None
    source_repository: HttpUrl | None = None
    exact_revision: str | None = None
    commercial_use: CommercialUse = CommercialUse.UNKNOWN
    redistribution: Literal["permitted", "restricted", "prohibited", "unknown"] = "unknown"
    attribution: str | None = None
    restrictions: list[str] = []
    verification: Literal["unverified", "verified"] = "unverified"
    verified_on: date | None = None
    verification_source: HttpUrl | None = None

    @model_validator(mode="after")
    def verification_evidence(self):
        if self.verification == "verified" and not (self.verified_on and self.verification_source and self.exact_revision):
            raise ValueError("Verification requires a source, date and exact revision")
        return self


class LicenseRecord(StrictModel):
    kind: Literal["source_code", "model_weights", "runtime", "dependency", "provider_terms", "output"]
    license: License


class Acknowledgement(StrictModel):
    model_id: Id
    revision: Id
    notice_version: Id
    declared_on: AwareDatetime
    authorization: Literal["declared", "separate_permission_declared"]


class Runtime(StrictModel):
    id: Id
    version: str | None = None
    requirements: list[str] = []
    ram_bytes: int | None = Field(None, gt=0)
    vram_bytes: int | None = Field(None, gt=0)


class Artifact(StrictModel):
    id: Id
    relative_path: str | None = None
    sha256: Annotated[str, Field(pattern=r"^[0-9a-fA-F]{64}$")] | None = None
    format: str | None = None
    size_bytes: int | None = Field(None, ge=0)

    @field_validator("relative_path")
    @classmethod
    def portable_path(cls, value):
        if value is not None and ("\\" in value or ":" in value or any(
                part in ("", ".", "..") or part.endswith((".", " ")) for part in value.split("/"))):
            raise ValueError("Artifact path must be relative to its approved model directory")
        return value


class Connection(StrictModel):
    id: Id
    runtime_instance_id: Id | None = None
    external_model_id: str | None = None
    endpoint: HttpUrl | None = None

    @field_validator("endpoint")
    @classmethod
    def credential_free_endpoint(cls, url):
        if url and (url.username or url.password or url.query or url.fragment):
            raise ValueError("Endpoint must not embed credentials, queries or fragments")
        return url


class EngineManifest(StrictModel):
    schema_version: Literal[1]
    adapter_api_version: Literal[1]
    id: Id
    adapter_id: Id
    adapter_version: Id
    provider_id: Id
    provider_name: str
    name: str
    description: str = ""
    capabilities: set[Capability] = Field(min_length=1)
    execution: Execution
    runtime: Runtime | None = None
    devices: set[Device] | None = None
    cpu_supported: bool | None = None
    gpu_supported: bool | None = None
    languages: list[str] | None = None
    configuration_schema: dict[str, Any] | None = None
    publisher: str | None = None
    source: HttpUrl | None = None
    licenses: list[LicenseRecord] = []


class ModelManifest(StrictModel):
    schema_version: Literal[1]
    id: Id
    engine_id: Id
    name: str
    revision: Id
    capabilities: set[Capability] = Field(min_length=1)
    languages: list[str] | None = None
    source: Literal["byom", "catalog"]
    source_url: HttpUrl | None = None
    artifacts: list[Artifact] = []
    licenses: list[LicenseRecord] = []
    connection: Connection | None = None


class EngineRecord(EngineManifest):
    installed: bool = False
    connection_status: Literal["unverified", "unconfigured"] = "unconfigured"
    compatibility: Literal["unknown"] = "unknown"


class ModelRecord(ModelManifest):
    installed: bool = False
    ready: bool = False
    is_default: bool = False
    evaluation_only: bool = False
    cloud_voices: list[str] = []
    license_classification: LicenseClassification = LicenseClassification.REVIEW_REQUIRED
    managed_package: bool = False
    package_selectable: bool | None = None
    package_removed: bool = False
    active_revision: bool = False
    devices: set[Device] | None = None
    default_source_language: str | None = None
    connection_status: Literal["unverified", "unconfigured"] = "unconfigured"
    compatibility: Literal["unknown"] = "unknown"


class ModelLicenses(StrictModel):
    model_id: Id
    revision: Id
    records: list[LicenseRecord]
    commercial_recommendation: bool
    classification: LicenseClassification = LicenseClassification.REVIEW_REQUIRED
    reviewed_on: date | None = None
    review_notes: str | None = None
    notice_version: Id
    accepted: bool = False
    user_declaration: Acknowledgement | None = None
