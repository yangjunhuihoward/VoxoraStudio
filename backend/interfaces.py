from typing import Awaitable, Callable, Generic, Literal, Mapping, Protocol, TypeVar
from pydantic import Field
from schemas import Capability, Device, EngineManifest, Id, StrictModel


class ExecutionIdentity(StrictModel):
    engine_id: Id
    adapter_version: Id
    runtime_id: Id | None = None
    runtime_version: str | None = None
    model_id: Id
    model_revision: Id
    connection_id: Id | None = None
    device: Device | None = None


class RunRequest(StrictModel):
    contract_version: Literal[1] = 1
    execution: ExecutionIdentity
    parameters: dict[str, str | int | float | bool] = {}


class RunError(StrictModel):
    code: Id
    message: str
    retryable: bool = False


class Progress(StrictModel):
    phase: Id
    fraction: float | None = Field(None, ge=0, le=1)


class MediaInput(RunRequest):
    audio_ref: Id


class TranscriptionRequest(MediaInput):
    language: str | None = None
    word_timestamps: bool = False


class Cue(StrictModel):
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)
    text: str


class Transcript(StrictModel):
    cues: list[Cue]
    detected_language: str | None = None


class PolishingRequest(RunRequest):
    text: str
    style: str | None = None


class TranslationRequest(RunRequest):
    text: str
    target_language: str
    source_language: str | None = None


class SpeechRequest(RunRequest):
    text: str
    language: str
    voice_profile_id: Id | None = None


class VoiceCloningRequest(SpeechRequest):
    reference_audio_ref: Id
    consent_record_id: Id


class SeparationRequest(MediaInput):
    stems: list[Id]


class NoiseReductionRequest(MediaInput):
    strength: float | None = Field(None, ge=0, le=1)


class AlignmentRequest(MediaInput):
    cues: list[Cue]


class TextOutput(StrictModel):
    text: str


class AudioOutput(StrictModel):
    audio_refs: dict[Id, Id]


T = TypeVar("T")


class Result(StrictModel, Generic[T]):
    execution: ExecutionIdentity
    value: T | None = None
    error: RunError | None = None


class TaskContext(Protocol):
    cancelled: Callable[[], bool]
    report: Callable[[Progress], Awaitable[None]]


class Adapter(Protocol):
    def get_metadata(self) -> EngineManifest: ...
    def get_capabilities(self) -> set[Capability]: ...
    def validate_configuration(self, configuration: Mapping[str, object]) -> list[RunError]: ...
    async def health_check(self) -> RunError | None: ...
    async def initialize(self) -> None: ...
    async def shutdown(self) -> None: ...


class Transcriber(Adapter, Protocol):
    async def transcribe(self, request: TranscriptionRequest, task: TaskContext) -> Result[Transcript]: ...


class Polisher(Adapter, Protocol):
    async def polish(self, request: PolishingRequest, task: TaskContext) -> Result[TextOutput]: ...


class Translator(Adapter, Protocol):
    async def translate(self, request: TranslationRequest, task: TaskContext) -> Result[TextOutput]: ...


class SpeechSynthesizer(Adapter, Protocol):
    async def synthesize(self, request: SpeechRequest, task: TaskContext) -> Result[AudioOutput]: ...


class VoiceCloner(Adapter, Protocol):
    async def synthesize_with_reference(self, request: VoiceCloningRequest, task: TaskContext) -> Result[AudioOutput]: ...


class Separator(Adapter, Protocol):
    async def separate(self, request: SeparationRequest, task: TaskContext) -> Result[AudioOutput]: ...


class NoiseReducer(Adapter, Protocol):
    async def reduce_noise(self, request: NoiseReductionRequest, task: TaskContext) -> Result[AudioOutput]: ...


class Aligner(Adapter, Protocol):
    async def align(self, request: AlignmentRequest, task: TaskContext) -> Result[Transcript]: ...
