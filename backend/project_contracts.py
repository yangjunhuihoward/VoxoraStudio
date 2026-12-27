from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Key = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$")]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
Language = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)]
Text = Annotated[str, StringConstraints(max_length=16_384)]
Short = Annotated[str, StringConstraints(max_length=2048)]
PathText = Annotated[str, StringConstraints(min_length=1, max_length=32_767)]
Milliseconds = Annotated[int, Field(strict=True, ge=0, le=9_007_199_254_740_991)]
Revision = Annotated[int, Field(strict=True, ge=0, le=9_007_199_254_740_991)]
ProjectKind = Literal["speech", "localization", "voice"]
Stage = Literal["source", "corrected", "polished", "translated"]
TranscriptTimingMode = Literal["source", "director_plan"]
Parameter = bool | float | Short
# Parameters describe processing behavior. Connections always use opaque IDs.
RESERVED = {"apikey", "key", "token", "password", "secret", "authorization", "credential",
            "credentials", "accesstoken", "refreshtoken", "clientsecret", "bearer", "endpoint", "url"}


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class ProjectCreate(Contract):
    title: Title
    kind: ProjectKind
    description: Short = ""
    studio: Literal["live", "file", "voice"] | None = None
    working: bool = False


class Change(Contract):
    revision: Revision


class Rename(Change):
    title: Title
    description: Short
    promote: bool = False


class Duplicate(Change):
    title: Title


class Delete(Change):
    confirmed: Literal[True]


class ProjectInfo(ProjectCreate):
    id: UUID
    revision: Revision
    created_at: str
    modified_at: str
    opened_at: str | None


class Timed(Contract):
    start_ms: Milliseconds | None = None
    end_ms: Milliseconds | None = None

    @model_validator(mode="after")
    def interval(self):
        if (self.start_ms is None) != (self.end_ms is None) or (
            self.start_ms is not None and self.end_ms <= self.start_ms
        ):
            raise ValueError("Incomplete or invalid time interval")
        return self


class Segment(Timed):
    id: UUID
    text: Text
    lineage: Annotated[list[UUID], Field(max_length=128)] = []


class Transcript(Contract):
    id: UUID
    stage: Stage
    language: Language
    asset_id: UUID | None = None
    input_revision_id: UUID | None = None
    # Refers to the latest revision the user edited, used for new lineage.
    revision_id: UUID | None = None
    segments: Annotated[list[Segment], Field(max_length=5000)] = []
    document_text: Annotated[str, StringConstraints(max_length=1_048_576)] | None = None
    timing_revision_id: UUID | None = None
    # The source revision remains the immutable evidence anchor. Director plans
    # carry independent narration intervals bounded by this measured video length.
    timing_mode: TranscriptTimingMode = "source"
    media_duration_ms: Milliseconds | None = None
    review_notes: Annotated[list[Short], Field(max_length=256)] = []
    # Full Director provenance is separate from the immutable source transcript
    # and the editable narration segments.
    director_plan: dict[str, object] | None = None

    @model_validator(mode="after")
    def segment_order(self):
        ids = {item.id for item in self.segments}
        timestamps = [item.start_ms for item in self.segments if item.start_ms is not None]
        if len(ids) != len(self.segments) or timestamps != sorted(timestamps):
            raise ValueError("Invalid segment identity or ordering")
        if self.timing_mode == "director_plan":
            if (self.stage != "polished" or self.timing_revision_id is None
                    or self.media_duration_ms is None or self.media_duration_ms <= 0
                    or any(item.start_ms is None or item.end_ms is None
                           or item.end_ms > self.media_duration_ms for item in self.segments)
                    or not isinstance(self.director_plan, dict)
                    or not isinstance(self.director_plan.get("sections"), list)
                    or len(self.director_plan["sections"]) != len(self.segments)):
                raise ValueError("Invalid Director timing plan")
        elif self.director_plan is not None:
            raise ValueError("A Director plan requires Director timing mode")
        return self


class Cue(Timed):
    id: UUID
    text: Text
    translation: Text = ""
    input_revision_id: UUID | None = None
    input_segment_id: UUID | None = None

    @model_validator(mode="after")
    def lineage(self):
        if self.input_segment_id is not None and self.input_revision_id is None:
            raise ValueError("A segment reference requires its revision")
        return self


class Term(Contract):
    source: Language
    target: Language
    original: Short
    preferred: Short
    translation: Short = ""
    notes: Short = ""
    pronunciation: Short
    keepOriginal: bool

    @model_validator(mode="after")
    def required_text(self):
        if not self.original.strip() or not (self.keepOriginal or self.preferred.strip()):
            raise ValueError("Missing terminology text")
        return self


class EngineSelection(Contract):
    provider: Key
    engine: Key
    adapter: Key
    adapter_version: Key | None = None
    adapter_api_version: Annotated[int, Field(strict=True, ge=1, le=65535)] | None = None
    model: Key
    model_revision: Key
    runtime: Key | None = None
    runtime_version: Key | None = None
    connection: Key | None = None
    capability: Key
    device: Literal["auto", "cpu", "gpu", "remote"] = "auto"
    parameters: Annotated[dict[Key, Parameter], Field(max_length=80)] = {}

    @model_validator(mode="after")
    def no_credentials(self):
        for key, value in self.parameters.items():
            normalized = "".join(character for character in key.lower() if character.isalnum())
            if any(normalized.endswith(item) for item in RESERVED) or (
                isinstance(value, str) and ("://" in value or value.lower().startswith("bearer "))
            ):
                raise ValueError("A processing parameter cannot contain credentials or endpoints")
        return self


class Settings(Contract):
    source: Language = "English"
    target: Language = "Mandarin Chinese"
    subtitle_source: Language = "English"
    subtitle_target: Language = "Mandarin Chinese"
    subtitle_format: Literal["SRT", "VTT", "ASS"] = "SRT"
    dubbing_language: Language = "English"
    bilingual: bool = False
    active_asset_id: UUID | None = None
    subtitle_input_revision_id: UUID | None = None
    dubbing_input_revision_id: UUID | None = None
    engines: Annotated[dict[Key, EngineSelection], Field(max_length=80)] = {}
    workflows: Annotated[dict[Literal["live", "file"], "Workflow"], Field(max_length=2)] = {}
    polishing_style: Literal["professional", "conversational", "academic", "technical"] = "professional"
    text_audio_selection: Annotated[list[Language], Field(max_length=128)] | None = None
    audio_source_language: Language = "auto"
    video_source_language: Language = "auto"


class Workflow(Contract):
    input: Literal["video", "audio", "text"] = "video"
    options: Annotated[list[Key], Field(max_length=16)] = []
    targets: Annotated[list[Language], Field(max_length=500)] = []
    voice: Key | None = None
    review: bool = True
    concurrent: bool = False
    profile: Literal["performance", "balanced", "quality", "custom"] = "balanced"
    processing_mode: Literal["local_ai", "openai_director", "openai_hosted", "director_v2"] = "local_ai"
    hosted_language: Language = "English"
    director_model: Key | None = None
    director_transcription: Literal["local", "openai"] = "local"
    director_audio_review: bool = False


Settings.model_rebuild()


class Draft(Contract):
    settings: Settings = Settings()
    transcripts: Annotated[list[Transcript], Field(max_length=128)] = []
    subtitles: Annotated[list[Cue], Field(max_length=5000)] = []
    dubbing: Annotated[list[Cue], Field(max_length=5000)] = []
    dubbing_script: Text = ""
    source_entry: Text = ""
    voice_script: Text = ""
    terms: Annotated[list[Term], Field(max_length=5000)] = []

    @model_validator(mode="after")
    def identities(self):
        keys = [(item.stage, item.language, item.asset_id) for item in self.transcripts]
        ids = {item.id for item in self.transcripts}
        if len(set(keys)) != len(keys) or len(ids) != len(keys):
            raise ValueError("Duplicate transcript")
        for track in (self.subtitles, self.dubbing):
            if len({item.id for item in track}) != len(track):
                raise ValueError("Duplicate cue")
        return self


class Save(Change):
    draft: Draft


class MediaImport(Contract):
    path: PathText
    ownership: Literal["managed", "linked"]
    media_type: Literal["audio", "video", "image"] | None = None


class Relink(Contract):
    path: PathText
    confirmed: Literal[True]


class MediaRecord(Contract):
    id: UUID
    name: str
    location: str
    ownership: Literal["managed", "linked"]
    mime: str
    size: int
    imported_at: str
    duration_ms: Milliseconds | None = None
    availability: Literal["ready", "missing", "changed", "pending", "unavailable"]


class MediaSelection(Contract):
    asset: UUID
    records: list[MediaRecord]


class ProjectData(Contract):
    project: ProjectInfo
    draft: Draft
    media: list[MediaRecord]
