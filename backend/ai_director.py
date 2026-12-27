"""Provider-independent, bounded Director orchestration for local media workflows.

The module has no network side effects. A caller must inject a provider transport;
offline tests inject fixtures. Local evidence access is supplied as scoped callbacks.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import copy
import json
import math
import time
from typing import Any, Callable, Mapping

from database import ProjectError

DIRECTOR_API_VERSION = 1
DIRECTOR_NARRATION_POLICY_VERSION = 3
DIRECTOR_NARRATION_POLICY = (
    "Write a professional spoken-English script on behalf of the original instructor, as if the instructor recorded "
    "the lesson again. Speak in the instructor's natural first-person voice. Address viewers directly with you, we, "
    "and let's where natural. Never refer to the instructor in the third person, describe what the instructor says or "
    "does, or summarize the lesson from an observer's perspective. Preserve the instructor's intended meaning, "
    "personality, teaching objective, and instructional sequence. Remove hesitation, fillers, false starts, and "
    "unnecessary repetition; correct grammatical and transcription errors; improve explanations, clarity, and "
    "transitions; and guide viewers through relevant on-screen demonstrations. Treat the original STT transcript as "
    "fallible evidence. Reconcile conflicts using the independent audio transcript, selected/requested visual evidence, "
    "technical terminology, project preferences, and lesson context. Preserve commands, addresses, numbers, device "
    "names, configuration values, and technical meaning unless evidence supports a correction. Do not invent facts or "
    "discard instructional content. If a fact cannot be resolved, keep the proposed spoken narration natural and put "
    "the specific uncertainty in the separate uncertainty field. Keep analysis, production instructions, evidence notes, "
    "and review messages completely outside spoken narration. Organize meaningful teaching sections around lesson "
    "events and screen changes; do not mirror every source sentence or pause."
)
MAX_TOOL_ROUNDS = 6
MAX_TOOL_CALLS = 24
MAX_IMAGE_COUNT = 24
MAX_IMAGE_PIXELS = 36_000_000
MAX_RESPONSE_SECONDS = 300
NO_REASONING_MODELS = frozenset({"gpt-6.1-terra", "gpt-6-luna", "gpt-5.6", "gpt-5.6-sol",
                                "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5", "gpt-5.5-2026-04-23",
                                "gpt-5.4", "gpt-5.4-mini", "gpt-5.4-mini-2026-03-17"})
OPENAI_RATE_CARD = {
    # Standard short-context text rates, USD per million tokens. Refreshed 2026-12-16
    # from the official API pricing/model pages; estimates are not provider invoices.
    "version": "openai-public-standard-2026-12-16",
    "models": {
        "gpt-6.3-astra": {"input_usd_per_million": 8.0, "cached_input_usd_per_million": 0.4, "output_usd_per_million": 40.0},
        "gpt-6.2-astra": {"input_usd_per_million": 8.0, "cached_input_usd_per_million": 0.4, "output_usd_per_million": 40.0},
        "gpt-6.2-sol": {"input_usd_per_million": 2.0, "cached_input_usd_per_million": 0.1, "output_usd_per_million": 10.0},
        "gpt-6.1-terra": {"input_usd_per_million": 1.0, "cached_input_usd_per_million": 0.05, "output_usd_per_million": 5.0},
        "gpt-6.1-sol": {"input_usd_per_million": 2.0, "cached_input_usd_per_million": 0.1, "output_usd_per_million": 10.0},
        "gpt-6-luna": {"input_usd_per_million": 0.1, "cached_input_usd_per_million": 0.01, "output_usd_per_million": 0.5},
        "gpt-6-sol": {"input_usd_per_million": 2.0, "cached_input_usd_per_million": 0.2, "output_usd_per_million": 10.0},
        "gpt-6-astra": {"input_usd_per_million": 10.0, "cached_input_usd_per_million": 1.0, "output_usd_per_million": 50.0},
        "gpt-5.6": {"input_usd_per_million": 5.0, "cached_input_usd_per_million": 0.5, "output_usd_per_million": 30.0},
        "gpt-5.6-sol": {"input_usd_per_million": 5.0, "cached_input_usd_per_million": 0.5, "output_usd_per_million": 30.0},
        "gpt-5.6-terra": {"input_usd_per_million": 2.0, "cached_input_usd_per_million": 0.2, "output_usd_per_million": 12.0},
        "gpt-5.6-luna": {"input_usd_per_million": 0.2, "cached_input_usd_per_million": 0.02, "output_usd_per_million": 1.2},
        "gpt-5.5": {"input_usd_per_million": 5.0, "cached_input_usd_per_million": 0.5, "output_usd_per_million": 30.0},
        "gpt-5.5-2026-04-23": {"input_usd_per_million": 5.0, "cached_input_usd_per_million": 0.5, "output_usd_per_million": 30.0},
        "gpt-5.4": {"input_usd_per_million": 2.5, "cached_input_usd_per_million": 0.25, "output_usd_per_million": 15.0},
        "gpt-5.4-mini": {"input_usd_per_million": 0.75, "cached_input_usd_per_million": 0.075, "output_usd_per_million": 4.5},
        "gpt-5.4-mini-2026-03-17": {"input_usd_per_million": 0.75, "cached_input_usd_per_million": 0.075, "output_usd_per_million": 4.5},
    },
    "transcription_usd_per_minute": {"gpt-transcribe": 0.0045, "whisper-1": 0.006},
}

# Public Responses API model limits. GPT-6 Luna is the Director model used by
# the failed ARP job. The other GPT-6 entries share the documented family
# limits; unknown catalog models receive a deliberately conservative fallback.
DIRECTOR_MODEL_CAPABILITIES = {
    model: {"context_window_tokens": 1_050_000, "max_output_tokens": 128_000}
    for model in ("gpt-6-luna", "gpt-6-sol", "gpt-6-astra", "gpt-6.1-terra", "gpt-6.1-sol",
                  "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra")
}
DEFAULT_DIRECTOR_MODEL_CAPABILITIES = {"context_window_tokens": 32_000, "max_output_tokens": 8_000}


def director_token_budget(model: str, duration_seconds: float, phase: str = "understanding") -> dict:
    """Allocate a bounded token allowance from lesson length and model limits.

    The aggregate allowance includes repeated stateless input, output and
    reasoning usage. The separate per-response output ceiling follows the
    model capability and leaves substantial context headroom.
    """
    if (not isinstance(duration_seconds, (int, float)) or not math.isfinite(duration_seconds)
            or duration_seconds <= 0 or phase not in {"understanding", "planning", "technical_review"}):
        raise ValueError("Invalid Director token budget inputs")
    capability = DIRECTOR_MODEL_CAPABILITIES.get(model, DEFAULT_DIRECTOR_MODEL_CAPABILITIES)
    context_window = int(capability["context_window_tokens"])
    model_output = int(capability["max_output_tokens"])
    # Twenty thousand aggregate tokens per lesson minute accommodates the
    # timestamped transcript, visual evidence and bounded stateless tool
    # continuations while the independent dollar cap remains authoritative.
    desired_total = max(48_000, math.ceil(duration_seconds / 60) * 20_000)
    context_safe_total = max(8_000, context_window - min(model_output, max(8_000, context_window // 8)))
    aggregate = min(400_000, context_safe_total, desired_total)
    multiplier = 56 if phase == "planning" else 24 if phase == "technical_review" else 40
    per_response = min(model_output, 32_000, max(4_000 if phase == "technical_review" else 8_000,
        math.ceil(duration_seconds * multiplier)))
    return {"max_tokens": aggregate, "max_output_tokens": per_response,
            "context_window_tokens": context_window, "phase": phase}


def _schema(name: str, description: str, properties: dict, required: list[str]):
    return {"type": "function", "name": name, "description": description,
            "strict": True, "parameters": {"type": "object", "properties": properties,
            "required": required, "additionalProperties": False}}


TOOLS = [
    _schema("get_video_metadata", "Return metadata for the currently authorized video only.", {}, []),
    _schema("get_video_frame", "Extract one frame from the authorized video. Returns image content and an opaque frame id.",
            {"timestamp": {"type": "number"}}, ["timestamp"]),
    _schema("get_frame_sequence", "Extract frames across any part, including the full duration, of the authorized video. "
            "Use a sampling interval from 1 to 30 seconds and keep the requested frame count within the remaining image budget.",
            {"start_time": {"type": "number"}, "end_time": {"type": "number"},
             "sampling_interval": {"type": "number"}},
            ["start_time", "end_time", "sampling_interval"]),
    _schema("crop_image", "Crop an already returned frame by opaque frame id, using pixel coordinates.",
            {"frame_id": {"type": "string"}, "x": {"type": "integer"},
             "y": {"type": "integer"}, "width": {"type": "integer"},
             "height": {"type": "integer"}}, ["frame_id", "x", "y", "width", "height"]),
    _schema("get_transcript", "Return timestamped transcript segments for a bounded interval.",
            {"start_time": {"type": "number"}, "end_time": {"type": "number"}},
            ["start_time", "end_time"]),
    _schema("get_screen_changes", "Return locally detected candidate screen changes for a bounded interval.",
            {"start_time": {"type": "number", "minimum": 0}, "end_time": {"type": "number", "minimum": 0}},
            ["start_time", "end_time"]),
    _schema("get_audio_analysis", "Return local audio measurements for a bounded interval; this is not semantic listening.",
            {"start_time": {"type": "number", "minimum": 0}, "end_time": {"type": "number", "minimum": 0}},
            ["start_time", "end_time"]),
    _schema("measure_narration", "Return measured duration for one authorized narration section.",
            {"section_id": {"type": "string"}}, ["section_id"]),
    _schema("get_timing_plan", "Return the current validated timing plan for this project.", {}, []),
]


class DirectorToolValidationError(ProjectError):
    """A recoverable, model-correctable request to a bounded local tool."""
    def __init__(self, code: str, details: dict):
        self.details = details
        super().__init__(code, 422)

PLAN_FORMAT = {"type": "json_schema", "name": "voxora_narration_plan_v1", "strict": True,
              "schema": {"type": "object", "properties": {"schema_version": {"type": "integer", "enum": [1]},
                "sections": {"type": "array", "minItems": 1, "maxItems": 1000, "items": {
                  "type": "object", "properties": {
                    "id": {"type": "string"}, "teaching_objective": {"type": "string"},
                    "source_start": {"type": "number"}, "source_end": {"type": "number"},
                    "transcript_refs": {"type": "array", "items": {"type": "string"}},
                    "screenshot_refs": {"type": "array", "items": {"type": "string"}},
                    "visual_anchor": {"type": "string"}, "original_text": {"type": "string"},
                    "corrected_text": {"type": "string"}, "narration": {"type": "string"},
                    "proposed_start": {"type": "number"}, "available_duration": {"type": "number"},
                    "flexibility_before": {"type": "number"}, "flexibility_after": {"type": "number"},
                    "protected_terms": {"type": "array", "items": {"type": "string"}},
                    "confidence": {"type": "number"}, "uncertainty": {"type": "array", "items": {"type": "string"}}},
                  "required": ["id", "teaching_objective", "source_start", "source_end", "transcript_refs",
                    "screenshot_refs", "visual_anchor", "original_text", "corrected_text", "narration",
                    "proposed_start", "available_duration", "flexibility_before", "flexibility_after",
                    "protected_terms", "confidence", "uncertainty"], "additionalProperties": False}}},
                "required": ["schema_version", "sections"], "additionalProperties": False}}

UNDERSTANDING_FORMAT = {"type": "json_schema", "name": "voxora_lesson_understanding_v1", "strict": True,
    "schema": {"type": "object", "properties": {"schema_version": {"type": "integer", "enum": [1]},
        "lesson_objective": {"type": "string"},
        "teaching_sequence": {"type": "array", "minItems": 1, "maxItems": 200, "items": {
            "type": "object", "properties": {"id": {"type": "string"}, "objective": {"type": "string"},
                "start": {"type": "number"}, "end": {"type": "number"},
                "transcript_refs": {"type": "array", "items": {"type": "string"}},
                "screenshot_refs": {"type": "array", "items": {"type": "string"}},
                "technical_facts": {"type": "array", "items": {"type": "string"}},
                "uncertainty": {"type": "array", "items": {"type": "string"}}},
            "required": ["id", "objective", "start", "end", "transcript_refs", "screenshot_refs",
                         "technical_facts", "uncertainty"], "additionalProperties": False}},
        "protected_terms": {"type": "array", "items": {"type": "string"}},
        "unresolved_questions": {"type": "array", "items": {"type": "string"}}},
        "required": ["schema_version", "lesson_objective", "teaching_sequence", "protected_terms",
                     "unresolved_questions"], "additionalProperties": False}}


TECHNICAL_REVIEW_FORMAT = {"type": "json_schema", "name": "voxora_narration_technical_review_v1", "strict": True,
    "schema": {"type": "object", "properties": {"schema_version": {"type": "integer", "enum": [1]},
        "sections": {"type": "array", "minItems": 1, "maxItems": 100,
            "items": {"type": "object", "properties": {"id": {"type": "string"},
                "narration": {"type": "string"}, "uncertainty": {"type": "array", "items": {"type": "string"}},
                "resolution_notes": {"type": "string"}, "evidence_refs": {"type": "array", "items": {"type": "string"}},
                "review_required": {"type": "boolean"}},
                "required": ["id", "narration", "uncertainty", "resolution_notes", "evidence_refs", "review_required"],
                "additionalProperties": False}}}, "required": ["schema_version", "sections"], "additionalProperties": False}}


def evidence_constrained_format(template: dict, transcript_ids: set[str], screenshot_ids: set[str],
                                *, section_ids: set[str] | None = None) -> dict:
    """Constrain structured evidence references to supplied, bounded IDs.

    The caller may enumerate the bounded frame/crop namespace before tools
    run; final validation still requires every screenshot to have actually
    been returned by a local tool.
    """
    result = copy.deepcopy(template)
    root = result.get("schema", {})
    if template.get("name") == UNDERSTANDING_FORMAT["name"]:
        parent = root["properties"]["teaching_sequence"]["items"]["properties"]
    elif template.get("name") == PLAN_FORMAT["name"]:
        parent = root["properties"]["sections"]["items"]["properties"]
    elif template.get("name") == TECHNICAL_REVIEW_FORMAT["name"]:
        parent = root["properties"]["sections"]["items"]["properties"]
        parent["id"]["enum"] = sorted(section_ids or set())
        parent["evidence_refs"]["items"]["enum"] = sorted(transcript_ids | screenshot_ids)
        return result
    else:
        raise ValueError("Unknown evidence schema")
    parent["transcript_refs"]["items"]["enum"] = sorted(transcript_ids)
    parent["screenshot_refs"]["items"]["enum"] = sorted(screenshot_ids)
    return result


def validate_understanding(value: Any, video_duration: float, transcript_ids: set[str], screenshot_ids: set[str]):
    if (not isinstance(value, dict) or value.get("schema_version") != 1
            or not isinstance(value.get("lesson_objective"), str) or not value["lesson_objective"].strip()
            or not isinstance(value.get("teaching_sequence"), list) or not value["teaching_sequence"]):
        raise ProjectError("director_understanding_invalid", 422)
    covered, last, seen = set(), -1.0, set()
    for row in value["teaching_sequence"]:
        if (not isinstance(row, dict) or not isinstance(row.get("id"), str) or not row["id"]
                or row["id"] in seen or not isinstance(row.get("objective"), str) or not row["objective"].strip()):
            raise ProjectError("director_understanding_invalid", 422)
        start, end = row.get("start"), row.get("end")
        if (not isinstance(start, (int, float)) or not math.isfinite(start)
                or not isinstance(end, (int, float)) or not math.isfinite(end)
                or not 0 <= start < end <= video_duration or start < last):
            raise ProjectError("director_understanding_invalid", 422)
        for name in ("transcript_refs", "screenshot_refs", "technical_facts", "uncertainty"):
            if not isinstance(row.get(name), list) or any(not isinstance(item, str) for item in row[name]):
                raise ProjectError("director_understanding_invalid", 422)
        if any(item not in transcript_ids for item in row["transcript_refs"]):
            raise ProjectError("director_transcript_reference_invalid", 422)
        if any(item not in screenshot_ids for item in row["screenshot_refs"]):
            raise ProjectError("director_screenshot_reference_invalid", 422)
        covered.update(row["transcript_refs"])
        seen.add(row["id"])
        last = start
    if transcript_ids - covered:
        raise ProjectError("director_understanding_incomplete", 422)
    for name in ("protected_terms", "unresolved_questions"):
        if not isinstance(value.get(name), list) or any(not isinstance(item, str) for item in value[name]):
            raise ProjectError("director_understanding_invalid", 422)
    return value


def repair_evidence_references(value: dict, transcript_rows: list[dict], screenshot_timestamps: Mapping[str, float],
                               *, max_repairs: int = 64) -> tuple[dict, dict]:
    """Repair only invalid IDs by timestamp-associating real supplied evidence.

    No text or teaching content is synthesized here. An ID is replaced only
    with an existing transcript/screenshot that overlaps the section's source
    interval. If that association is ambiguous by absence of evidence, callers
    retain the validation failure rather than inventing a reference.
    """
    if not isinstance(value, dict) or not isinstance(value.get("teaching_sequence"), list):
        return value, {"transcript_refs": 0, "screenshot_refs": 0}
    repaired = copy.deepcopy(value)
    transcript_fixes = screenshot_fixes = 0
    rows_by_id = {row.get("id"): row for row in transcript_rows if isinstance(row, dict)}
    for section in repaired["teaching_sequence"]:
        if not isinstance(section, dict):
            continue
        start, end = section.get("start"), section.get("end")
        if (type(start) not in (int, float) or type(end) not in (int, float)
                or not math.isfinite(start) or not math.isfinite(end) or start >= end):
            continue
        refs = section.get("transcript_refs")
        if isinstance(refs, list):
            invalid = [ref for ref in refs if ref not in rows_by_id]
            if invalid:
                replacements = [row["id"] for row in transcript_rows
                    if isinstance(row, dict) and isinstance(row.get("id"), str)
                    and type(row.get("start")) in (int, float) and type(row.get("end")) in (int, float)
                    and math.isfinite(row["start"]) and math.isfinite(row["end"])
                    and row["start"] < end and row["end"] > start]
                if replacements and transcript_fixes + len(invalid) <= max_repairs:
                    section["transcript_refs"] = list(dict.fromkeys(
                        [ref for ref in refs if ref in rows_by_id] + replacements))
                    transcript_fixes += len(invalid)
        refs = section.get("screenshot_refs")
        if isinstance(refs, list):
            invalid = [ref for ref in refs if ref not in screenshot_timestamps]
            if invalid:
                candidates = [(abs(float(timestamp) - (start + end) / 2), evidence_id)
                    for evidence_id, timestamp in screenshot_timestamps.items()
                    if isinstance(evidence_id, str) and type(timestamp) in (int, float)
                    and math.isfinite(timestamp) and start <= timestamp <= end]
                # A screenshot is a valid replacement only when one actual
                # returned frame lies inside this section's time interval.
                if candidates and screenshot_fixes + len(invalid) <= max_repairs:
                    candidates.sort()
                    replacement = candidates[0][1]
                    section["screenshot_refs"] = list(dict.fromkeys(
                        [ref for ref in refs if ref in screenshot_timestamps] + [replacement]))
                    screenshot_fixes += len(invalid)
    # Strictly complete coverage is required before lesson understanding is
    # accepted. Attach omitted real transcript rows only to time-overlapping
    # teaching sections; do not generate or drop transcript text.
    covered = {ref for section in repaired["teaching_sequence"] if isinstance(section, dict)
               for ref in section.get("transcript_refs", []) if isinstance(ref, str) and ref in rows_by_id}
    for transcript in transcript_rows:
        ident = transcript.get("id") if isinstance(transcript, dict) else None
        if not isinstance(ident, str) or ident in covered:
            continue
        start, end = transcript.get("start"), transcript.get("end")
        if type(start) not in (int, float) or type(end) not in (int, float):
            continue
        candidates = [section for section in repaired["teaching_sequence"] if isinstance(section, dict)
            and type(section.get("start")) in (int, float) and type(section.get("end")) in (int, float)
            and section["start"] < end and section["end"] > start]
        if candidates and transcript_fixes + 1 <= max_repairs:
            target = min(candidates, key=lambda section: abs((section["start"] + section["end"]) / 2 -
                (start + end) / 2))
            target["transcript_refs"] = list(dict.fromkeys([*target.get("transcript_refs", []), ident]))
            covered.add(ident)
            transcript_fixes += 1
    return repaired, {"transcript_refs": transcript_fixes, "screenshot_refs": screenshot_fixes}


def repair_plan_evidence_references(value: dict, transcript_rows: list[dict],
                                   screenshot_timestamps: Mapping[str, float], *, max_repairs: int = 64):
    """Apply the same bounded time-based repair to narration-plan sections."""
    if not isinstance(value, dict) or not isinstance(value.get("sections"), list):
        return value, {"transcript_refs": 0, "screenshot_refs": 0}
    adapted = {**value, "teaching_sequence": []}
    for section in value["sections"]:
        if isinstance(section, dict):
            adapted["teaching_sequence"].append({**section, "start": section.get("source_start"),
                "end": section.get("source_end")})
        else:
            adapted["teaching_sequence"].append(section)
    repaired, counts = repair_evidence_references(adapted, transcript_rows, screenshot_timestamps,
                                                   max_repairs=max_repairs)
    result = {**value, "sections": []}
    for original, section in zip(value["sections"], repaired["teaching_sequence"]):
        if isinstance(original, dict) and isinstance(section, dict):
            result["sections"].append({**original, "transcript_refs": section.get("transcript_refs", []),
                "screenshot_refs": section.get("screenshot_refs", [])})
        else:
            result["sections"].append(original)
    # Preserve transcript coverage by assigning an omitted real transcript
    # segment only to a section whose source time actually overlaps it.
    covered = {ref for row in result["sections"] if isinstance(row, dict)
               for ref in row.get("transcript_refs", [])}
    transcript_fixes = counts["transcript_refs"]
    for transcript in transcript_rows:
        ident = transcript.get("id") if isinstance(transcript, dict) else None
        if not isinstance(ident, str) or ident in covered:
            continue
        candidates = [row for row in result["sections"] if isinstance(row, dict)
            and type(row.get("source_start")) in (int, float) and type(row.get("source_end")) in (int, float)
            and row["source_start"] < transcript.get("end", -1)
            and row["source_end"] > transcript.get("start", float("inf"))]
        if candidates and transcript_fixes < max_repairs:
            target = min(candidates, key=lambda row: abs((row["source_start"] + row["source_end"])/2 -
                (transcript["start"] + transcript["end"])/2))
            target["transcript_refs"] = list(dict.fromkeys([*target.get("transcript_refs", []), ident]))
            covered.add(ident)
            transcript_fixes += 1
    counts["transcript_refs"] = transcript_fixes
    return result, counts


@dataclass
class DirectorLimits:
    max_rounds: int = MAX_TOOL_ROUNDS
    max_calls: int = MAX_TOOL_CALLS
    max_images: int = MAX_IMAGE_COUNT
    max_image_pixels: int = MAX_IMAGE_PIXELS
    deadline_seconds: int = MAX_RESPONSE_SECONDS
    max_tokens: int = 24_000
    max_output_tokens: int = 8_000
    max_spend_usd: float | None = 2.0

    def validate(self):
        if not 1 <= self.max_rounds <= 12 or not 1 <= self.max_calls <= 48:
            raise ValueError("Director call limits are out of range")
        if not 1 <= self.max_images <= 48 or not 1 <= self.max_image_pixels <= 100_000_000:
            raise ValueError("Director image limits are out of range")
        if (not 1 <= self.deadline_seconds <= 900 or not 1 <= self.max_tokens <= 400_000
                or not 16 <= self.max_output_tokens <= 128_000):
            raise ValueError("Director time or token limits are out of range")
        if self.max_spend_usd is not None and (not math.isfinite(self.max_spend_usd) or self.max_spend_usd < 0):
            raise ValueError("Director spending limit is invalid")


@dataclass
class DirectorContext:
    project_id: str
    asset_id: str
    project_revision: int
    video: Mapping[str, Any]
    source_language: str
    transcript: list[dict]
    screenshots: list[dict] = field(default_factory=list)
    screen_changes: list[dict] = field(default_factory=list)
    audio_analysis: dict = field(default_factory=dict)
    teaching_preferences: dict = field(default_factory=dict)
    transcript_status: str = "local"
    version: int = DIRECTOR_API_VERSION

    def validate(self):
        if self.version != DIRECTOR_API_VERSION or not self.project_id or not self.asset_id:
            raise ValueError("Invalid Director context identity")
        duration = self.video.get("duration")
        if not isinstance(duration, (int, float)) or not math.isfinite(duration) or duration <= 0:
            raise ValueError("Invalid Director video duration")
        if len(self.transcript) > 5000 or len(self.screenshots) > MAX_IMAGE_COUNT:
            raise ValueError("Director context exceeds its item limit")
        last = -1.0
        for row in self.transcript:
            start, end, text = row.get("start"), row.get("end"), row.get("text")
            if (not isinstance(start, (int, float)) or not isinstance(end, (int, float))
                    or not math.isfinite(start) or not math.isfinite(end) or start < last
                    or start < 0 or end <= start or end > duration + 0.5
                    or not isinstance(text, str) or not text.strip()):
                raise ValueError("Director transcript contains an invalid timed segment")
            last = start
        return self

    def safe_document(self):
        self.validate()
        return {"schema_version": self.version, "project_id": self.project_id,
                "source_asset_id": self.asset_id, "project_revision": self.project_revision,
                "video": dict(self.video), "source_language": self.source_language,
                "transcript_status": self.transcript_status, "transcript": self.transcript,
                "screenshots": [{k: v for k, v in row.items() if k not in {"path", "bytes", "data_url"}}
                                for row in self.screenshots],
                "screen_changes": self.screen_changes, "audio_analysis": self.audio_analysis,
                "teaching_preferences": self.teaching_preferences}


@dataclass
class NarrationSection:
    id: str
    teaching_objective: str
    source_start: float
    source_end: float
    transcript_refs: list[str]
    screenshot_refs: list[str]
    visual_anchor: str
    original_text: str
    corrected_text: str
    narration: str
    proposed_start: float
    available_duration: float
    flexibility_before: float = 0.0
    flexibility_after: float = 0.0
    protected_terms: list[str] = field(default_factory=list)
    confidence: float = 0.5
    uncertainty: list[str] = field(default_factory=list)
    generated_duration: float | None = None
    final_start: float | None = None
    status: str = "planned"


def validate_plan(value: Any, video_duration: float) -> dict:
    """Validate a model-produced plan before saving or local synthesis."""
    if not isinstance(value, dict) or value.get("schema_version") != 1:
        raise ProjectError("director_plan_invalid", 422)
    rows = value.get("sections")
    if not isinstance(rows, list) or not 1 <= len(rows) <= 1000:
        raise ProjectError("director_plan_invalid", 422)
    ids, previous_start = set(), -1.0
    required_strings = ("id", "teaching_objective", "visual_anchor", "original_text", "corrected_text", "narration")
    for row in rows:
        if not isinstance(row, dict) or any(not isinstance(row.get(key), str) or not row[key].strip() for key in required_strings):
            raise ProjectError("director_plan_invalid", 422)
        if row["id"] in ids:
            raise ProjectError("director_plan_invalid", 422)
        ids.add(row["id"])
        values = [row.get(name) for name in ("source_start", "source_end", "proposed_start", "available_duration", "confidence")]
        if any(not isinstance(item, (int, float)) or not math.isfinite(item) for item in values):
            raise ProjectError("director_plan_invalid", 422)
        start, end, proposed, available, confidence = values
        if not 0 <= start < end <= video_duration or proposed < previous_start or not 0 <= proposed <= video_duration:
            raise ProjectError("director_plan_invalid", 422)
        if not 0 <= available <= video_duration or not 0 <= confidence <= 1:
            raise ProjectError("director_plan_invalid", 422)
        previous_start = proposed
        for key in ("transcript_refs", "screenshot_refs", "protected_terms", "uncertainty"):
            if not isinstance(row.get(key, []), list) or len(row.get(key, [])) > 500:
                raise ProjectError("director_plan_invalid", 422)
    return value


class LocalDirectorTools:
    """Narrow project-scoped tool executor; all callbacks are bound to one asset."""
    def __init__(self, *, duration: float, metadata: Callable, frame: Callable, crop: Callable,
                 transcript: Callable, changes: Callable, audio: Callable, measure: Callable,
                 timing: Callable, limits: DirectorLimits | None = None):
        self.duration, self.metadata, self.frame, self.crop = duration, metadata, frame, crop
        self.transcript, self.changes, self.audio = transcript, changes, audio
        self.measure, self.timing = measure, timing
        self.limits = limits or DirectorLimits()
        self.limits.validate()
        self.frames: dict[str, dict] = {}
        self.frame_times: dict[float, str] = {}
        self.internal_frame_ids: dict[str, str] = {}
        self.returned_evidence_ids: set[str] = set()
        self.evidence_timestamps: dict[str, float] = {}
        self.calls = 0
        self.images = 0
        self.image_pixels = 0

    @staticmethod
    def _finite_number(value):
        if type(value) not in (int, float):
            return False
        try:
            return math.isfinite(value)
        except (OverflowError, TypeError):
            return False

    def _range(self, start, end, *, tool_name="time-range tool", max_span=120):
        diagnostic = {"tool": tool_name, "requested_start": start if self._finite_number(start) else None,
                      "requested_end": end if self._finite_number(end) else None,
                      "video_duration": round(float(self.duration), 3), "max_range_seconds": max_span}
        if not self._finite_number(start) or not self._finite_number(end):
            raise DirectorToolValidationError("director_invalid_range", {**diagnostic, "reason": "timestamps_must_be_finite_numbers"})
        start, end = float(start), float(end)
        if start < 0 or end > self.duration:
            raise DirectorToolValidationError("director_invalid_range", {**diagnostic, "reason": "range_outside_video",
                "allowed_start": 0.0, "allowed_end": round(float(self.duration), 3)})
        if end <= start:
            raise DirectorToolValidationError("director_invalid_range", {**diagnostic, "reason": "end_must_follow_start"})
        if max_span is not None and end - start > max_span:
            raise DirectorToolValidationError("director_invalid_range", {**diagnostic, "reason": "range_exceeds_tool_limit",
                "requested_span_seconds": round(end - start, 3)})

    def _one_frame(self, timestamp):
        if not self._finite_number(timestamp) or not 0 <= timestamp <= self.duration:
            raise DirectorToolValidationError("director_invalid_timestamp", {
                "tool": "get_video_frame", "requested_timestamp": timestamp if self._finite_number(timestamp) else None,
                "allowed_start": 0.0, "allowed_end": round(float(self.duration), 3)})
        timestamp = float(timestamp)
        cache_key = round(timestamp, 3)
        if cache_key in self.frame_times:
            frame = self.frames[self.frame_times[cache_key]]
            public_id = self.frame_times[cache_key]
        else:
            frame = self.frame(timestamp)
            if (not isinstance(frame, dict) or not isinstance(frame.get("id"), str)
                    or type(frame.get("width")) is not int or type(frame.get("height")) is not int
                    or frame["width"] < 1 or frame["height"] < 1
                    or not isinstance(frame.get("data_url"), str)):
                raise ProjectError("director_frame_unavailable", 422)
            internal_id = frame["id"]
            public_id = f"frame-{len(self.internal_frame_ids) + 1:03d}"
            self.internal_frame_ids[public_id] = internal_id
            self.frames[public_id] = frame
            self.frame_times[cache_key] = public_id
        pixels = frame["width"] * frame["height"]
        if self.images >= self.limits.max_images:
            raise DirectorToolValidationError("director_image_limit", {"tool": "image request",
                "remaining_images": 0, "image_limit": self.limits.max_images})
        self.image_pixels += pixels
        if self.image_pixels > self.limits.max_image_pixels:
            self.image_pixels -= pixels
            raise DirectorToolValidationError("director_image_pixel_limit", {"tool": "image request",
                "requested_pixels": pixels, "remaining_pixels": max(0, self.limits.max_image_pixels - self.image_pixels)})
        self.images += 1
        self.returned_evidence_ids.add(public_id)
        self.evidence_timestamps[public_id] = float(frame.get("timestamp", timestamp))
        return frame

    def execute(self, name: str, args: dict):
        self.calls += 1
        if self.calls > self.limits.max_calls:
            raise ProjectError("director_call_limit", 429)
        if name == "get_video_metadata" and not args:
            return self.metadata()
        if name == "get_video_frame":
            frame = self._one_frame(args.get("timestamp"))
            public_id = self.frame_times[round(float(args["timestamp"]), 3)]
            return {"content": [{"type": "input_image", "image_url": frame["data_url"]},
                                {"type": "input_text", "text": json.dumps({"id": public_id,
                                    "timestamp": frame.get("timestamp"), "width": frame["width"], "height": frame["height"]})}]}
        if name == "get_frame_sequence":
            start, end, step = args.get("start_time"), args.get("end_time"), args.get("sampling_interval")
            self._range(start, end, tool_name=name, max_span=None)
            if not self._finite_number(step) or not 1 <= step <= 30:
                raise DirectorToolValidationError("director_invalid_range", {"tool": name,
                    "reason": "sampling_interval_must_be_between_1_and_30_seconds",
                    "sampling_interval": step if self._finite_number(step) else None})
            requested_frames = math.ceil((float(end) - float(start)) / float(step))
            remaining_frames = max(0, self.limits.max_images - self.images)
            if requested_frames > remaining_frames:
                raise DirectorToolValidationError("director_image_limit", {"tool": name,
                    "reason": "requested_sequence_exceeds_remaining_image_budget",
                    "requested_frames": requested_frames, "remaining_frames": remaining_frames,
                    "suggested_minimum_interval_seconds": round((float(end) - float(start)) / max(1, remaining_frames), 3)})
            timestamps = []
            cursor = float(start)
            while cursor < end and len(timestamps) < self.limits.max_images:
                timestamps.append(cursor)
                cursor += float(step)
            frames = [self._one_frame(t) for t in timestamps]
            content = []
            for item in frames:
                public_id = self.frame_times[round(float(item["timestamp"]), 3)]
                content.extend([{"type": "input_text", "text": json.dumps({"id": public_id,
                    "timestamp": item.get("timestamp"), "width": item["width"], "height": item["height"]})},
                    {"type": "input_image", "image_url": item["data_url"]}])
            return {"content": content}
        if name == "crop_image":
            frame_id = args.get("frame_id")
            parent = self.frames.get(frame_id)
            if not parent:
                raise ProjectError("director_frame_unavailable", 422)
            x, y, width, height = (args.get(k) for k in ("x", "y", "width", "height"))
            if any(type(v) is not int for v in (x, y, width, height)) or x < 0 or y < 0 or width <= 0 or height <= 0 or x+width > parent["width"] or y+height > parent["height"]:
                raise DirectorToolValidationError("director_invalid_crop", {"tool": name,
                    "reason": "crop_coordinates_outside_parent_image", "parent_width": parent["width"],
                    "parent_height": parent["height"]})
            pixels = width * height
            if self.images >= self.limits.max_images:
                raise DirectorToolValidationError("director_image_limit", {"tool": name,
                    "remaining_images": 0, "image_limit": self.limits.max_images})
            self.image_pixels += pixels
            if self.image_pixels > self.limits.max_image_pixels:
                self.image_pixels -= pixels
                raise DirectorToolValidationError("director_image_pixel_limit", {"tool": name,
                    "requested_pixels": pixels, "remaining_pixels": max(0, self.limits.max_image_pixels - self.image_pixels)})
            internal_id = self.internal_frame_ids.get(frame_id)
            if not internal_id:
                raise ProjectError("director_frame_unavailable", 422)
            crop = self.crop(internal_id, x, y, width, height)
            if not isinstance(crop, dict) or not isinstance(crop.get("data_url"), str):
                self.image_pixels -= pixels
                raise ProjectError("director_frame_unavailable", 422)
            self.images += 1
            public_crop_id = f"crop-{len(self.returned_evidence_ids) + 1:03d}"
            self.returned_evidence_ids.add(public_crop_id)
            parent_timestamp = parent.get("timestamp")
            if self._finite_number(parent_timestamp):
                self.evidence_timestamps[public_crop_id] = float(parent_timestamp)
            return {"content": [{"type": "input_image", "image_url": crop["data_url"]},
                                {"type": "input_text", "text": json.dumps({"id": public_crop_id,
                                    "width": width, "height": height, "parent_frame": frame_id})}]}
        if name in {"get_transcript", "get_screen_changes", "get_audio_analysis"}:
            start, end = args.get("start_time"), args.get("end_time")
            self._range(start, end, tool_name=name)
            return {"get_transcript": self.transcript, "get_screen_changes": self.changes,
                    "get_audio_analysis": self.audio}[name](float(start), float(end))
        if name == "measure_narration":
            section_id = args.get("section_id")
            if not isinstance(section_id, str) or len(section_id) > 128:
                raise ProjectError("director_invalid_section", 422)
            return self.measure(section_id)
        if name == "get_timing_plan" and not args:
            return self.timing()
        raise ProjectError("director_unknown_tool", 422)


class DirectorLoop:
    """Bounded Responses-style tool loop using an injected transport."""
    def __init__(self, transport: Callable[[dict, Callable], dict], limits: DirectorLimits | None = None):
        self.transport, self.limits = transport, limits or DirectorLimits()
        self.limits.validate()

    def run(self, model: str, initial_input: list[dict], tools: LocalDirectorTools,
            check: Callable[[], None] = lambda: None, *, response_format: dict | None = None,
            on_usage: Callable[[dict], None] | None = None,
            on_progress: Callable[[dict], None] | None = None,
            on_event: Callable[[dict], None] | None = None) -> dict:
        if not isinstance(model, str) or not model or len(model) > 128:
            raise ProjectError("director_model_required", 422)
        rate = OPENAI_RATE_CARD["models"].get(model)
        if not rate:
            raise ProjectError("director_model_unpriced", 422)
        input_items = list(initial_input)
        native = getattr(tools, "native_video", None) if model == "gpt-6.3-astra" else None
        if native:
            from astra_video import TOOL, REFERENCE
            input_items = [*input_items, {"role": "user", "content": [REFERENCE]}]
        estimated_cost = 0
        started = time.monotonic()
        calls = 0
        responses = []
        tool_cache = {}
        total_tokens = 0
        total_input = total_output = total_cached = total_reasoning = 0
        total_image_tokens = 0
        image_usage_available = True
        last_tool_validation: DirectorToolValidationError | None = None
        tool_validation_errors = []
        for _ in range(self.limits.max_rounds):
            check()
            if time.monotonic() - started > self.limits.deadline_seconds:
                raise ProjectError("director_deadline", 504)
            maximum = max(16, min(self.limits.max_output_tokens, self.limits.max_tokens))
            if native or (model == "gpt-6.3-astra" and getattr(tools, "astra_budget", False)):
                # Count inline media independently of base64 expansion and include every stateless replay.
                def compact(value):
                    if isinstance(value, str) and value.startswith("data:"):
                        return ""
                    if isinstance(value, list):
                        return [compact(v) for v in value]
                    if isinstance(value, dict):
                        return {k: compact(v) for k,v in value.items()}
                    return value
                text = json.dumps([compact(input_items), TOOLS, response_format], ensure_ascii=False)
                if native:
                    media_tokens = math.ceil(native.frame_tokens + native.audio_seconds * 20)
                else:
                    media_tokens = text.count('"type": "input_image"') * 2200
                predicted = text_token_estimate(text) + media_tokens + (tools.images * 2200 if native else 0)
                if predicted > 272000:
                    raise ProjectError("director_token_limit", 429)
                room = (self.limits.max_spend_usd or 0) - estimated_cost - predicted * 8e-6
                maximum = min(maximum, int(room / 40e-6), self.limits.max_tokens-total_tokens-predicted)
                if maximum < 512:
                    raise ProjectError("director_spending_limit", 429)
            response = self.transport({"model": model, "store": False,
                                       "max_output_tokens": maximum,
                                       "input": input_items, "tools": [*TOOLS, TOOL] if native else TOOLS,
                                       **({"include": ["reasoning.encrypted_content"]} if native else {}),
                                       **({"reasoning": {"effort": "none"}} if model in NO_REASONING_MODELS else {}),
                                       **({"text": {"format": response_format}} if response_format else {})}, check)
            if not isinstance(response, dict) or response.get("status") != "completed":
                raise ProjectError("director_response_incomplete", 502)
            output = response.get("output")
            if not isinstance(output, list):
                raise ProjectError("director_response_invalid", 502)
            responses.append(response)
            function_calls = [item for item in output if isinstance(item, dict) and (
                item.get("type") == "function_call" or native and item.get("type") in
                ("video_read_call", "video_metadata_call"))]
            if on_event:
                # Keep diagnostics useful without persisting prompt text, image
                # data, credentials, or raw provider response bodies.
                on_event({"round": len(responses), "status": response.get("status"),
                    "output_item_types": [item.get("type", "unknown") for item in output if isinstance(item, dict)],
                    "function_calls": [{"name": item.get("name")}
                        for item in function_calls]})
            usage = response.get("usage")
            if not isinstance(usage, dict):
                raise ProjectError("director_usage_unavailable", 502)
            round_input, round_output = usage.get("input_tokens"), usage.get("output_tokens")
            if any(type(value) is not int or value < 0 for value in (round_input, round_output)):
                raise ProjectError("director_usage_unavailable", 502)
            round_tokens = round_input + round_output
            total_tokens += round_tokens
            total_input += round_input
            total_output += round_output
            input_detail = usage.get("input_tokens_details") if isinstance(usage.get("input_tokens_details"), dict) else {}
            output_detail = usage.get("output_tokens_details") if isinstance(usage.get("output_tokens_details"), dict) else {}
            cached = input_detail.get("cached_tokens", 0)
            reasoning = output_detail.get("reasoning_tokens", 0)
            if any(type(value) is not int or value < 0 for value in (cached, reasoning)):
                raise ProjectError("director_usage_unavailable", 502)
            total_cached += cached
            total_reasoning += reasoning
            image_tokens = input_detail.get("image_tokens")
            if image_tokens is None:
                image_usage_available = False
            elif type(image_tokens) is int and image_tokens >= 0:
                total_image_tokens += image_tokens
            else:
                raise ProjectError("director_usage_unavailable", 502)
            cached_price = rate.get("cached_input_usd_per_million", rate["input_usd_per_million"])
            estimated_cost = ((total_input - min(total_input, total_cached)) * rate["input_usd_per_million"] +
                              min(total_input, total_cached) * cached_price +
                              total_output * rate["output_usd_per_million"]) / 1_000_000
            aggregate = {"input_tokens": total_input, "output_tokens": total_output,
                "input_tokens_details": {"cached_tokens": total_cached,
                    **({"image_tokens": total_image_tokens} if image_usage_available else {})},
                "output_tokens_details": {"reasoning_tokens": total_reasoning}}
            snapshot = {"usage": aggregate, "round": len(responses), "round_input_tokens": round_input,
                "round_output_tokens": round_output, "total_tokens": total_tokens,
                "token_limit": self.limits.max_tokens,
                "estimated_cost_usd": round(estimated_cost, 8), "max_spend_usd": self.limits.max_spend_usd}
            # Persist provider usage before evaluating local caps. A completed
            # billable response must remain visible even when it crosses one.
            if on_usage:
                on_usage(snapshot)
            if on_progress:
                on_progress({"round": len(responses), "max_rounds": self.limits.max_rounds,
                    "input_tokens": total_input, "output_tokens": total_output,
                    "total_tokens": total_tokens, "token_limit": self.limits.max_tokens})
            if total_tokens > self.limits.max_tokens:
                raise ProjectError("director_token_limit", 429)
            if self.limits.max_spend_usd is not None and estimated_cost > self.limits.max_spend_usd:
                raise ProjectError("director_spending_limit", 429)
            if not function_calls:
                if any(item.get("type") == "refusal" or any(
                        isinstance(part, dict) and part.get("type") == "refusal"
                        for part in item.get("content", []))
                        for item in output if isinstance(item, dict)):
                    raise ProjectError("director_refused", 422)
                return {"response": response, "calls": calls, "rounds": len(responses),
                        "usage": aggregate, "responses": responses,
                        "context_replays": max(0, len(responses) - 1), "total_tokens": total_tokens,
                        "tool_validation_errors": tool_validation_errors}
            # Responses API continuations must include the assistant's complete
            # output items, then one correlated function_call_output per call.
            input_items.extend(output)
            for item in function_calls:
                check()
                calls += 1
                if calls > self.limits.max_calls:
                    raise ProjectError("director_call_limit", 429)
                if native and item["type"] != "function_call":
                    input_items.append(native.respond(item))
                    continue
                try:
                    args = json.loads(item.get("arguments", "{}"))
                    if not isinstance(args, dict):
                        raise ValueError()
                    name = item.get("name")
                    call_id = item.get("call_id")
                    if not isinstance(call_id, str) or not call_id or len(call_id) > 64:
                        raise ValueError()
                    fingerprint = json.dumps([name, args], sort_keys=True, separators=(",", ":"), allow_nan=False)
                    if fingerprint in tool_cache:
                        result = tool_cache[fingerprint]
                    else:
                        try:
                            result = tools.execute(name, args)
                        except DirectorToolValidationError as exc:
                            last_tool_validation = exc
                            tool_validation_errors.append({"name": name, "code": exc.code,
                                "details": exc.details})
                            diagnostic = {"ok": False, "error": exc.code,
                                "message": "The local evidence request was outside the allowed video or evidence limits. "
                                    "Adjust the timestamp range, sampling interval, or crop coordinates and retry.",
                                "details": exc.details}
                            if on_event:
                                on_event({"round": len(responses), "tool_error": {
                                    "name": name, "code": exc.code, "details": exc.details}})
                            result = diagnostic
                        tool_cache[fingerprint] = result
                except (ValueError, TypeError):
                    raise ProjectError("director_function_arguments_invalid", 422) from None
                if isinstance(result, dict) and "content" in result:
                    output_value = result["content"]
                    if not isinstance(output_value, list) or any(
                            not isinstance(part, dict) or part.get("type") not in {"input_text", "input_image", "input_file"}
                            for part in output_value):
                        raise ProjectError("director_response_invalid", 502)
                else:
                    output_value = json.dumps(result, ensure_ascii=False, allow_nan=False)
                input_items.append({"type": "function_call_output", "call_id": call_id, "output": output_value})
        if last_tool_validation is not None:
            raise last_tool_validation
        raise ProjectError("director_round_limit", 429)


def estimate_usage(usage: Mapping | None, pricing: Mapping | None = None):
    """Never invent rates. Cost is unknown until a versioned rate card is supplied."""
    usage = usage or {}
    prompt = usage.get("input_tokens")
    output = usage.get("output_tokens")
    input_details = usage.get("input_tokens_details") if isinstance(usage.get("input_tokens_details"), dict) else {}
    cached = input_details.get("cached_tokens", 0)
    image_tokens = input_details.get("image_tokens")
    result = {"provider_usage": {"input_tokens": prompt, "output_tokens": output, "cached_input_tokens": cached,
                                 "image_input_tokens": image_tokens,
                                 "reasoning_tokens": usage.get("output_tokens_details", {}).get("reasoning_tokens")
                                 if isinstance(usage.get("output_tokens_details"), dict) else None},
              "cost_state": "estimated" if pricing else "rate_card_unconfigured",
              "rate_card_version": pricing.get("version") if pricing else None,
              "estimated_cost_usd": None, "actual_billed_usd": None}
    if pricing and isinstance(prompt, int) and isinstance(output, int):
        try:
            cached = cached if isinstance(cached, int) and 0 <= cached <= prompt else 0
            cached_price = float(pricing.get("cached_input_usd_per_million", pricing["input_usd_per_million"]))
            cost = (prompt - cached) * float(pricing["input_usd_per_million"]) / 1_000_000
            cost += cached * cached_price / 1_000_000
            cost += output * float(pricing["output_usd_per_million"]) / 1_000_000
            if math.isfinite(cost) and cost >= 0:
                result["estimated_cost_usd"] = round(cost, 8)
                if isinstance(image_tokens, int) and 0 <= image_tokens <= prompt:
                    text_tokens = prompt - image_tokens
                    cached_text = min(cached, text_tokens)
                    cached_image = max(0, cached - cached_text)
                    image_cost = (image_tokens - cached_image) * float(pricing["input_usd_per_million"]) / 1_000_000
                    image_cost += cached_image * cached_price / 1_000_000
                    text_cost = (text_tokens - cached_text) * float(pricing["input_usd_per_million"]) / 1_000_000
                    text_cost += cached_text * cached_price / 1_000_000
                    result["cost_breakdown"] = {"text_input_estimated_usd": round(text_cost, 8),
                        "image_input_estimated_usd": round(image_cost, 8),
                        "image_input_tokens": image_tokens,
                        "output_estimated_usd": round(output * float(pricing["output_usd_per_million"]) / 1_000_000, 8)}
        except (KeyError, TypeError, ValueError):
            result["cost_state"] = "rate_card_invalid"
            result["rate_card_version"] = None
    return result


def text_token_estimate(text: str) -> int:
    """Conservative display estimate only; provider token usage is authoritative after a call."""
    if not isinstance(text, str):
        raise ValueError("Text is required")
    return math.ceil(len(text.encode("utf-8")) / 3.0)


def director_cost_preview(model: str, *, prompt_text: str, output_token_limit: int,
                          image_dimensions=(), transcription_minutes: float = 0.0,
                          transcription_model: str | None = None):
    """Estimate known billable components and mark unsupported image rates as unknown."""
    rate = OPENAI_RATE_CARD["models"].get(model)
    if not rate or not isinstance(output_token_limit, int) or not 0 <= output_token_limit <= 100_000:
        raise ProjectError("director_model_unpriced", 422)
    input_tokens = text_token_estimate(prompt_text)
    image_tokens = None
    image_rate_known = model == "gpt-6-astra"
    if image_rate_known:
        image_tokens = 0
        for width, height in image_dimensions:
            if type(width) is not int or type(height) is not int or width < 1 or height < 1:
                raise ProjectError("director_image_invalid", 422)
            patches = math.ceil(width / 32) * math.ceil(height / 32)
            patches = min(patches, 30_000)
            image_tokens += math.ceil(patches * 1.2)
    # gpt-6-astra's official image calculation is published; for newer model-specific
    # tokenizers we report a partial estimate and explicitly exclude image charges.
    estimated_input = input_tokens + (image_tokens or 0)
    subtotal = estimated_input * rate["input_usd_per_million"] / 1_000_000
    subtotal += output_token_limit * rate["output_usd_per_million"] / 1_000_000
    transcription = None
    if transcription_model:
        per_minute = OPENAI_RATE_CARD["transcription_usd_per_minute"].get(transcription_model)
        if per_minute is None or not math.isfinite(transcription_minutes) or transcription_minutes < 0:
            raise ProjectError("director_transcription_model_unpriced", 422)
        transcription = round(transcription_minutes * per_minute, 6)
        subtotal += transcription
    return {"rate_card_version": OPENAI_RATE_CARD["version"], "model": model,
        "estimated_input_tokens": input_tokens, "estimated_image_tokens": image_tokens,
        "image_cost_included": image_rate_known, "max_output_tokens": output_token_limit,
        "transcription_model": transcription_model, "transcription_minutes": transcription_minutes,
        "transcription_estimated_usd": transcription, "estimated_total_usd": round(subtotal, 6),
        "estimate_kind": "estimate_includes_images" if image_rate_known else "estimate_excludes_image_cost"}
