"""Local, deterministic evidence preparation for the Video Polishing Director."""

from __future__ import annotations

import base64
import hashlib
import html
import json
import math
import re
import struct
import time
import wave
from pathlib import Path
from typing import Callable
from uuid import UUID, uuid4

from database import ProjectError
from production_media import MediaTools, execute

MAX_AUDIO_UPLOAD_BYTES = 25_000_000
TARGET_AUDIO_UPLOAD_BYTES = 24_000_000
OVERVIEW_INTERVAL_SECONDS = 30
FRAME_MAX_SIDE = 1920
MAX_IMAGE_PIXELS = 36_000_000


def _uuid(value: str) -> str:
    try:
        return str(UUID(str(value)))
    except (TypeError, ValueError, AttributeError):
        raise ProjectError("director_invalid_asset", 422) from None


def _atomic_json(path: Path, value: dict):
    staged = path.with_suffix(path.suffix + ".next")
    payload = json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False)
    for attempt in range(2):
        path.parent.mkdir(parents=True, exist_ok=True)
        if not path.parent.is_dir():
            raise OSError("Director checkpoint directory could not be created")
        try:
            staged.write_text(payload, encoding="utf-8")
            staged.replace(path)
            return
        except FileNotFoundError:
            if attempt:
                raise


def _file_digest(path: Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


class DirectorMedia:
    """Use a project-owned input path and fixed FFmpeg operations only."""
    def __init__(self, tools: MediaTools):
        self.tools = tools

    def _run(self, args, check, timeout=900):
        if not self.tools.ready:
            raise ProjectError("media_tools_missing", 503)
        return execute([self.tools.ffmpeg[0], "-hide_banner", "-nostdin", "-loglevel", "error", "-n",
                        "-protocol_whitelist", "file", *[str(x) for x in args]], check, timeout=timeout)

    def _probe(self, source: Path, check):
        if not self.tools.ready:
            raise ProjectError("media_tools_missing", 503)
        raw = execute([self.tools.ffprobe[0], "-v", "error", "-protocol_whitelist", "file", "-show_format",
                       "-show_streams", "-of", "json", str(source)], check, timeout=20)
        try:
            metadata = json.loads(raw)
            fmt = metadata["format"]
            duration = float(fmt["duration"])
            streams = metadata["streams"]
            video = next(row for row in streams if row.get("codec_type") == "video" and not row.get("disposition", {}).get("attached_pic"))
            audio = next((row for row in streams if row.get("codec_type") == "audio"), None)
            if not math.isfinite(duration) or not 0 < duration <= 24 * 3600:
                raise ValueError()
            video_start = float(video.get("start_time") or 0)
            audio_start = float(audio.get("start_time") or 0) if audio else None
            return {"duration": duration, "format": fmt.get("format_name"),
                    "video": {"codec": video.get("codec_name"), "width": video.get("width"),
                              "height": video.get("height"), "frame_rate": video.get("avg_frame_rate"),
                              "start_time": video_start},
                    "audio": None if not audio else {"codec": audio.get("codec_name"),
                        "sample_rate": int(audio.get("sample_rate") or 0), "channels": int(audio.get("channels") or 0),
                        "channel_layout": audio.get("channel_layout"), "start_time": audio_start,
                        "duration": float(audio.get("duration") or duration)},
                    "audio_video_offset_seconds": None if audio_start is None else audio_start - video_start,
                    "has_audio": audio is not None, "has_subtitles": any(row.get("codec_type") == "subtitle" for row in streams)}
        except (TypeError, ValueError, KeyError, StopIteration):
            raise ProjectError("invalid_video", 422) from None

    def extract_audio(self, source: Path, output_dir: Path, check: Callable):
        source, output_dir = Path(source).resolve(strict=True), Path(output_dir).resolve()
        output_dir.mkdir(parents=True, exist_ok=True)
        metadata = self._probe(source, check)
        if not metadata["audio"]:
            raise ProjectError("video_audio_missing", 422)
        original = output_dir / "original-audio.wav"
        api_audio = output_dir / "transcription-audio.mp3"
        info = metadata["audio"]
        # Preserve the complete stream timeline, native sample rate and channels.
        # This extraction does not trim, downmix, resample or remove pauses.
        rate, channels = info["sample_rate"], info["channels"]
        if not 8000 <= rate <= 192000 or not 1 <= channels <= 8:
            raise ProjectError("invalid_video", 422)
        self._run(["-i", source, "-map", "0:a:0", "-vn", "-c:a", "pcm_s16le", original], check)
        self._run(["-i", original, "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame",
                   "-b:a", "64k", api_audio], check)
        if not original.is_file() or original.stat().st_size < 44:
            raise ProjectError("media_output_invalid", 422)
        if not api_audio.is_file() or api_audio.stat().st_size == 0:
            raise ProjectError("media_output_invalid", 422)
        with wave.open(str(original), "rb") as audio:
            measured = audio.getnframes() / audio.getframerate()
            audio_metadata = {"sample_rate": audio.getframerate(), "channels": audio.getnchannels(),
                              "sample_width_bytes": audio.getsampwidth(), "frames": audio.getnframes(),
                              "duration_seconds": measured}
        return {"video": metadata, "original_audio": str(original), "transcription_audio": str(api_audio),
                "original_audio_sha256": hashlib.sha256(original.read_bytes()).hexdigest(),
                "original_audio_bytes": original.stat().st_size, "transcription_audio_bytes": api_audio.stat().st_size,
                "api_upload_limit_bytes": MAX_AUDIO_UPLOAD_BYTES,
                "api_audio_needs_chunking": api_audio.stat().st_size > TARGET_AUDIO_UPLOAD_BYTES,
                "audio": audio_metadata,
                "timeline": {"video_start_seconds": metadata["video"]["start_time"],
                    "audio_start_seconds": info["start_time"], "audio_video_offset_seconds": metadata["audio_video_offset_seconds"],
                    "source_audio_duration_seconds": info["duration"], "decoded_audio_duration_seconds": measured}}

    def overview(self, source: Path, output_dir: Path, duration: float, check: Callable,
                 *, interval: int = OVERVIEW_INTERVAL_SECONDS):
        if not math.isfinite(duration) or duration <= 0 or not 1 <= interval <= 120:
            raise ProjectError("director_invalid_video_duration", 422)
        target = Path(output_dir) / "overview-screenshots"
        target.mkdir(parents=True, exist_ok=True)
        source_key = _file_digest(Path(source))[:12]
        timestamps = list(range(0, int(duration), interval))
        if not timestamps or timestamps[0] != 0:
            timestamps.insert(0, 0)
        try:
            numerator, denominator = map(float, self._probe(Path(source), check)["video"]["frame_rate"].split("/"))
            frame_duration = denominator / numerator if numerator > 0 else 0.05
        except (AttributeError, TypeError, ValueError, ZeroDivisionError):
            frame_duration = 0.05
        end_time = max(0, duration - max(0.25, frame_duration * 2))
        if not timestamps or abs(timestamps[-1] - end_time) > 1:
            timestamps.append(end_time)
        result, seen_hashes = [], set()
        for index, timestamp in enumerate(dict.fromkeys(timestamps)):
            check()
            frame = target / f"overview-{source_key}-{index + 1:03d}.jpg"
            if not frame.is_file():
                self._run(["-ss", f"{timestamp:.3f}", "-i", source, "-frames:v", "1", "-q:v", "2", frame], check, timeout=45)
            content = frame.read_bytes()
            digest = hashlib.sha256(content).hexdigest()
            if digest in seen_hashes:
                frame.unlink(missing_ok=True)
                continue
            seen_hashes.add(digest)
            image = self._image_data(frame, content)
            result.append({"id": f"overview-{index + 1:03d}", "timestamp": float(timestamp),
                           "path": str(frame), "sha256": digest, "width": image["width"], "height": image["height"],
                           "bytes": len(content), "kind": "overview"})
        return result

    def frame_at(self, source: Path, timestamp: float, output_dir: Path, check: Callable):
        duration = self._probe(Path(source), check)["duration"]
        if not math.isfinite(timestamp) or not 0 <= timestamp <= duration:
            raise ProjectError("director_invalid_timestamp", 422)
        directory = Path(output_dir) / "requested-screenshots"
        directory.mkdir(parents=True, exist_ok=True)
        frame_id = f"frame-{_file_digest(Path(source))[:12]}-{timestamp:010.3f}".replace(".", "_")
        path = directory / f"{frame_id}.jpg"
        if not path.is_file():
            self._run(["-ss", f"{timestamp:.3f}", "-i", source, "-frames:v", "1", "-q:v", "2", path], check, timeout=45)
        value = self._image_data(path, path.read_bytes())
        return {"id": frame_id, "timestamp": timestamp, "path": str(path), "width": value["width"],
                "height": value["height"], "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                "bytes": path.stat().st_size, "data_url": value["data_url"]}

    def crop(self, frame: dict, x: int, y: int, width: int, height: int, output_dir: Path, check: Callable):
        if any(type(item) is not int for item in (x, y, width, height)) or x < 0 or y < 0 or width < 1 or height < 1:
            raise ProjectError("director_invalid_crop", 422)
        if x + width > frame["width"] or y + height > frame["height"] or width * height > MAX_IMAGE_PIXELS:
            raise ProjectError("director_invalid_crop", 422)
        destination = Path(output_dir) / "image-crops"
        destination.mkdir(parents=True, exist_ok=True)
        crop_key = f"{frame['sha256']}:{x}:{y}:{width}:{height}"
        output = destination / f"crop-{hashlib.sha256(crop_key.encode()).hexdigest()[:16]}.jpg"
        if not output.is_file():
            self._run(["-i", frame["path"], "-vf", f"crop={width}:{height}:{x}:{y}", "-q:v", "2", output], check)
        return self._image_data(output, output.read_bytes()) | {"path": str(output), "id": output.stem}

    def screen_changes(self, source: Path, output_dir: Path, duration: float, check: Callable):
        """Low-resolution, two-fps change candidates; no OCR or semantic inference."""
        directory = Path(output_dir) / "screen-analysis"
        directory.mkdir(parents=True, exist_ok=True)
        raw = directory / f"gray-2fps-160x90-{uuid4().hex}.raw"
        self._run(["-i", source, "-vf", "fps=2,scale=160:90:force_original_aspect_ratio=decrease:flags=area,pad=160:90:(ow-iw)/2:(oh-ih)/2,format=gray",
                   "-fps_mode", "passthrough", "-f", "rawvideo", raw], check, timeout=max(60, duration * .5))
        frame_size, scores = 160 * 90, []
        with raw.open("rb") as stream:
            previous = stream.read(frame_size)
            index = 1
            while len(previous) == frame_size:
                check()
                current = stream.read(frame_size)
                if len(current) != frame_size:
                    break
                score = sum(abs(a - b) for a, b in zip(previous, current)) / (255 * frame_size)
                scores.append((index * 0.5, score))
                previous, index = current, index + 1
        raw.unlink(missing_ok=True)
        candidates = []
        for index in range(1, len(scores) - 1):
            timestamp, score = scores[index]
            next_score = scores[index + 1][1]
            # A hard change followed by a stable next frame is more likely a page or dialog
            # transition than cursor motion, blinking indicators, or compression noise.
            if score >= 0.11 and next_score <= 0.035 and (not candidates or timestamp - candidates[-1]["timestamp"] >= 2):
                candidates.append({"timestamp": timestamp, "change_score": round(score, 4), "method": "lowres-persistent-frame-difference"})
                if len(candidates) >= 120:
                    break
        return candidates

    @staticmethod
    def audio_analysis(path: Path, start_time: float, end_time: float):
        """Return local signal measures only; never label them as semantic audio understanding."""
        if not math.isfinite(start_time) or not math.isfinite(end_time) or start_time < 0 or end_time <= start_time:
            raise ProjectError("director_invalid_range", 422)
        with wave.open(str(path), "rb") as source:
            rate, channels = source.getframerate(), source.getnchannels()
            start = min(source.getnframes(), round(start_time * rate))
            end = min(source.getnframes(), round(end_time * rate))
            if end <= start:
                raise ProjectError("director_invalid_range", 422)
            source.setpos(start)
            remaining, peak, square_sum, count = end - start, 0, 0, 0
            while remaining:
                frames = min(remaining, rate)
                raw = source.readframes(frames)
                samples = struct.unpack("<" + "h" * (len(raw) // 2), raw)
                peak = max(peak, max((abs(value) for value in samples), default=0))
                square_sum += sum(value * value for value in samples)
                count += len(samples)
                remaining -= frames
        rms = math.sqrt(square_sum / max(1, count)) / 32768
        return {"start_time": start_time, "end_time": end_time, "rms": round(rms, 6),
                "peak": round(peak / 32768, 6), "sample_rate": rate, "channels": channels,
                "analysis": "signal-level only; no semantic audio recognition"}

    def chunk_transcription_audio(self, audio_path: Path, output_dir: Path, check: Callable,
                                  max_bytes: int = TARGET_AUDIO_UPLOAD_BYTES, overlap_seconds: float = 1.0):
        """Split oversized MP3 uploads near the lowest-energy local interval, retaining global offsets."""
        audio_path, output_dir = Path(audio_path), Path(output_dir)
        size = audio_path.stat().st_size
        if size <= max_bytes:
            return [{"path": str(audio_path), "start": 0.0, "overlap_seconds": 0.0, "bytes": size}]
        directory = output_dir / "audio-chunks"
        directory.mkdir(parents=True, exist_ok=True)
        pcm = directory / "measure.wav"
        self._run(["-i", audio_path, "-ac", "1", "-ar", "8000", "-c:a", "pcm_s16le", pcm], check)
        with wave.open(str(pcm), "rb") as source:
            duration = source.getnframes() / source.getframerate()
            rate = source.getframerate()
            segment_duration = max(60.0, duration * max_bytes / max(size, 1) * .9)
            # Locate quiet 100-ms windows around each planned boundary.
            window = max(1, rate // 10)
            boundaries, cursor = [], segment_duration
            while cursor < duration:
                check()
                center = round(cursor * rate)
                left = max(0, center - 5 * rate)
                right = min(source.getnframes(), center + 5 * rate)
                source.setpos(left)
                block = source.readframes(right - left)
                samples = struct.unpack("<" + "h" * (len(block) // 2), block)
                best, best_energy = center, float("inf")
                for pos in range(0, max(0, len(samples) - window), window):
                    rms = sum(x * x for x in samples[pos:pos + window]) / window
                    if rms < best_energy:
                        best_energy, best = rms, left + pos + window // 2
                boundary = best / rate
                if boundaries and boundary <= boundaries[-1] + 5:
                    boundary = cursor
                boundaries.append(boundary)
                cursor = boundary + segment_duration
        pcm.unlink(missing_ok=True)
        edges = [0.0, *boundaries, duration]
        chunks = []
        for index, (left, right) in enumerate(zip(edges, edges[1:])):
            start = max(0.0, left - (overlap_seconds if index else 0.0))
            end = min(duration, right + (overlap_seconds if index < len(edges) - 2 else 0.0))
            path = directory / f"chunk-{index + 1:03d}.mp3"
            self._run(["-ss", f"{start:.3f}", "-i", audio_path, "-t", f"{end-start:.3f}", "-c:a", "copy", path], check)
            if path.stat().st_size > MAX_AUDIO_UPLOAD_BYTES:
                raise ProjectError("cloud_audio_too_large", 422)
            chunks.append({"path": str(path), "start": start, "end": end,
                           "overlap_seconds": overlap_seconds if index else 0.0, "bytes": path.stat().st_size})
        return chunks

    def chunk_audio_review(self, audio_path: Path, output_dir: Path, check: Callable,
                           max_bytes: int = TARGET_AUDIO_UPLOAD_BYTES):
        """Create contiguous, sample-exact PCM chunks; every source sample is sent once."""
        audio_path, output_dir = Path(audio_path), Path(output_dir)
        if not 44 < max_bytes <= MAX_AUDIO_UPLOAD_BYTES:
            raise ProjectError("provider_input", 422)
        try:
            with wave.open(str(audio_path), "rb") as source:
                if source.getcomptype() != "NONE" or source.getsampwidth() != 2:
                    raise ProjectError("provider_input", 422)
                params = source.getparams()
                frame_bytes = params.nchannels * params.sampwidth
                max_frames = (max_bytes - 128) // frame_bytes
                total_frames = source.getnframes()
                if total_frames <= max_frames and audio_path.stat().st_size <= max_bytes:
                    return [{"path": str(audio_path), "start": 0.0,
                             "end": total_frames / params.framerate,
                             "first_frame": 0, "last_frame": total_frames,
                             "bytes": audio_path.stat().st_size}]
                directory = output_dir / "audio-review-chunks"
                directory.mkdir(parents=True, exist_ok=True)
                chunks, first, index = [], 0, 0
                while first < total_frames:
                    check()
                    hard_end = min(total_frames, first + max_frames)
                    if hard_end == total_frames:
                        last = hard_end
                    else:
                        target = min(hard_end, first + int(max_frames * .9))
                        radius = min(params.framerate * 5, max(1, (hard_end - first) // 5))
                        scan_start = max(first + min(params.framerate * 10, max_frames // 3), target - radius)
                        scan_end = min(hard_end, target + radius)
                        source.setpos(scan_start)
                        raw = source.readframes(scan_end - scan_start)
                        samples = struct.unpack("<" + "h" * (len(raw) // 2), raw)
                        frames_window = max(1, params.framerate // 10)
                        values_window = frames_window * params.nchannels
                        best_energy, best_frame = None, target
                        step = max(1, values_window // 2)
                        for offset in range(0, max(0, len(samples) - values_window + 1), step):
                            block = samples[offset:offset + values_window]
                            energy = sum(sample * sample for sample in block) / len(block)
                            candidate = scan_start + offset // params.nchannels + frames_window // 2
                            if first < candidate <= hard_end and (best_energy is None or energy < best_energy):
                                best_energy, best_frame = energy, candidate
                        last = best_frame if best_energy is not None else target
                    if not first < last <= hard_end:
                        raise ProjectError("provider_input", 422)
                    index += 1
                    path = directory / f"review-{index:03d}.wav"
                    source.setpos(first)
                    raw = source.readframes(last - first)
                    with wave.open(str(path), "wb") as output:
                        output.setparams(params)
                        output.writeframes(raw)
                    if path.stat().st_size > max_bytes:
                        path.unlink(missing_ok=True)
                        raise ProjectError("provider_input", 422)
                    chunks.append({"path": str(path), "start": first / params.framerate,
                        "end": last / params.framerate, "first_frame": first, "last_frame": last,
                        "bytes": path.stat().st_size})
                    first = last
                if chunks[0]["first_frame"] != 0 or chunks[-1]["last_frame"] != total_frames or any(
                        left["last_frame"] != right["first_frame"] for left, right in zip(chunks, chunks[1:])):
                    raise ProjectError("provider_input", 422)
                return chunks
        except (OSError, wave.Error, struct.error):
            raise ProjectError("director_context_unavailable", 503) from None

    @staticmethod
    def _image_data(path, data):
        try:
            from PIL import Image
            from io import BytesIO
            with Image.open(BytesIO(data)) as image:
                width, height = image.size
        except ImportError:
            # JPEG dimensions are parsed without requiring another package.
            width = height = 0
            cursor = 2
            while cursor + 9 < len(data):
                if data[cursor] != 0xFF:
                    break
                marker = data[cursor + 1]
                length = int.from_bytes(data[cursor + 2:cursor + 4], "big")
                if marker in {0xC0, 0xC2}:
                    height = int.from_bytes(data[cursor + 5:cursor + 7], "big")
                    width = int.from_bytes(data[cursor + 7:cursor + 9], "big")
                    break
                cursor += 2 + length
        if width < 1 or height < 1 or len(data) > 12 * 1024 * 1024:
            raise ProjectError("director_image_invalid", 422)
        return {"width": width, "height": height,
                "data_url": "data:image/jpeg;base64," + base64.b64encode(data).decode("ascii")}


class DirectorStore:
    """Versioned project-scoped context and plan persistence, outside source control."""
    def __init__(self, root: Path):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def path(self, project_id: str, asset_id: str):
        project, asset = _uuid(project_id), _uuid(asset_id)
        folder = self.root / "director-v1" / project / asset
        folder.mkdir(parents=True, exist_ok=True)
        return folder

    def save_context(self, project_id: str, asset_id: str, context: dict):
        folder = self.path(project_id, asset_id)
        _atomic_json(folder / "context.json", context)

    def load_context(self, project_id: str, asset_id: str):
        path = self.path(project_id, asset_id) / "context.json"
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
            if value.get("schema_version") != 1 or value.get("project_id") != _uuid(project_id) or value.get("source_asset_id") != _uuid(asset_id):
                raise ValueError()
            return value
        except FileNotFoundError:
            return None
        except (ValueError, TypeError):
            raise ProjectError("director_context_corrupt", 409) from None

    def save_plan(self, project_id: str, asset_id: str, plan: dict):
        folder = self.path(project_id, asset_id)
        _atomic_json(folder / "narration-plan.json", plan)

    def save_proposed_plan(self, project_id: str, asset_id: str, plan: dict, *, policy_version: int,
                           cache_key: str | None = None, usage: dict | None = None,
                           evidence_ids: list[str] | None = None, evidence_timestamps: dict | None = None,
                           validation_policy_version: int = 1):
        """Keep the Director's original proposal for local provenance and recovery."""
        if (type(policy_version) is not int or type(validation_policy_version) is not int
                or not isinstance(plan, dict)):
            raise ProjectError("director_context_corrupt", 409)
        folder = self.path(project_id, asset_id)
        if cache_key is not None and not re.fullmatch(r"[0-9a-f]{64}", cache_key):
            raise ProjectError("director_context_corrupt", 409)
        _atomic_json(folder / "narration-plan-proposed.json", {
            "schema_version": 1, "policy_version": policy_version,
            "validation_policy_version": validation_policy_version, "cache_key": cache_key,
            "plan": plan, "usage": usage or {}, "evidence_ids": evidence_ids or [],
            "evidence_timestamps": evidence_timestamps or {}})

    def load_proposed_plan(self, project_id: str, asset_id: str, cache_key: str):
        if not re.fullmatch(r"[0-9a-f]{64}", cache_key):
            raise ProjectError("director_context_corrupt", 409)
        path = self.path(project_id, asset_id) / "narration-plan-proposed.json"
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
            if (value.get("schema_version") != 1 or value.get("policy_version") is None
                    or value.get("cache_key") != cache_key or not isinstance(value.get("plan"), dict)
                    or not isinstance(value.get("usage"), dict) or not isinstance(value.get("evidence_ids"), list)
                    or any(not isinstance(item, str) for item in value["evidence_ids"])
                    or not isinstance(value.get("evidence_timestamps"), dict)):
                return None
            return value
        except FileNotFoundError:
            return None
        except (OSError, ValueError, TypeError):
            raise ProjectError("director_context_corrupt", 409) from None

    def save_validation_audit(self, project_id: str, asset_id: str, audit: dict):
        """Persist content-validation provenance without mixing notes into narration."""
        if not isinstance(audit, dict) or len(json.dumps(audit, ensure_ascii=False, allow_nan=False)) > 1_000_000:
            raise ProjectError("director_context_corrupt", 409)
        _atomic_json(self.path(project_id, asset_id) / "narration-validation-audit.json", {
            "schema_version": 1, **audit})

    def save_understanding(self, project_id: str, asset_id: str, summary: dict):
        _atomic_json(self.path(project_id, asset_id) / "lesson-understanding.json", summary)

    def load_understanding_cache(self, project_id: str, asset_id: str, cache_key: str):
        if not re.fullmatch(r"[0-9a-f]{64}", cache_key):
            raise ProjectError("director_context_corrupt", 409)
        folder = self.path(project_id, asset_id)
        path = folder / f"understanding-{cache_key[:32]}.json"
        legacy = folder / "understanding-cache" / f"{cache_key}.json"
        try:
            value = json.loads((path if path.is_file() else legacy).read_text(encoding="utf-8"))
            if (value.get("schema_version") != 1 or not isinstance(value.get("understanding"), dict)
                    or not isinstance(value.get("usage"), dict)
                    or not isinstance(value.get("evidence_ids"), list)
                    or any(not isinstance(item, str) for item in value["evidence_ids"])):
                raise ValueError()
            return value
        except FileNotFoundError:
            return None
        except (OSError, ValueError, TypeError):
            raise ProjectError("director_context_corrupt", 409) from None

    def save_understanding_cache(self, project_id: str, asset_id: str, cache_key: str, value: dict):
        if not re.fullmatch(r"[0-9a-f]{64}", cache_key) or not isinstance(value, dict):
            raise ProjectError("director_context_corrupt", 409)
        folder = self.path(project_id, asset_id)
        if len(json.dumps(value, ensure_ascii=False, allow_nan=False)) > 2_000_000:
            raise ProjectError("director_context_corrupt", 409)
        _atomic_json(folder / f"understanding-{cache_key[:32]}.json", {"schema_version": 1, **value})

    def load_plan_cache(self, project_id: str, asset_id: str, cache_key: str):
        if not re.fullmatch(r"[0-9a-f]{64}", cache_key):
            raise ProjectError("director_context_corrupt", 409)
        folder = self.path(project_id, asset_id)
        path = folder / f"plan-{cache_key[:32]}.json"
        legacy = folder / "planning-cache" / f"{cache_key}.json"
        try:
            value = json.loads((path if path.is_file() else legacy).read_text(encoding="utf-8"))
            if (value.get("schema_version") != 1 or not isinstance(value.get("understanding"), dict)
                    or not isinstance(value.get("plan"), dict) or not isinstance(value.get("usage"), dict)
                    or not isinstance(value.get("evidence_ids", []), list)
                    or any(not isinstance(item, str) for item in value.get("evidence_ids", []))):
                raise ValueError()
            return value
        except FileNotFoundError:
            return None
        except (OSError, ValueError, TypeError):
            raise ProjectError("director_context_corrupt", 409) from None

    def save_plan_cache(self, project_id: str, asset_id: str, cache_key: str, value: dict):
        if not re.fullmatch(r"[0-9a-f]{64}", cache_key) or not isinstance(value, dict):
            raise ProjectError("director_context_corrupt", 409)
        folder = self.path(project_id, asset_id)
        if len(json.dumps(value, ensure_ascii=False, allow_nan=False)) > 4_000_000:
            raise ProjectError("director_context_corrupt", 409)
        _atomic_json(folder / f"plan-{cache_key[:32]}.json", {"schema_version": 1, **value})

    def load_manifest(self, project_id: str, asset_id: str):
        path = self.path(project_id, asset_id) / "job-manifest.json"
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
            if (value.get("schema_version") != 1 or value.get("project_id") != _uuid(project_id)
                    or value.get("source_asset_id") != _uuid(asset_id)
                    or not isinstance(value.get("stages"), dict)):
                raise ValueError()
            return value
        except FileNotFoundError:
            return None
        except (OSError, ValueError, TypeError):
            raise ProjectError("director_context_corrupt", 409) from None

    def update_manifest(self, project_id: str, asset_id: str, task_id: str, stage: str, state: str,
                        *, source_digest: str | None = None, details: dict | None = None):
        """Atomically merge a stage checkpoint without storing credentials or media payloads."""
        allowed_stages = {"transcription", "screenshots", "lesson_understanding", "planning", "narration",
                          "corrections", "synchronization", "rendering"}
        allowed_states = {"pending", "running", "completed", "skipped", "failed", "cancelled", "recovered"}
        if (stage not in allowed_stages or state not in allowed_states or not isinstance(task_id, str)
                or source_digest is not None and not re.fullmatch(r"[0-9a-f]{64}", source_digest)):
            raise ProjectError("director_context_corrupt", 409)
        task_id = _uuid(task_id)
        safe_details = details or {}
        if (not isinstance(safe_details, dict) or len(json.dumps(safe_details, ensure_ascii=False,
                allow_nan=False)) > 16384):
            raise ProjectError("director_context_corrupt", 409)
        def has_secret_key(value):
            if isinstance(value, dict):
                return any(any(marker in str(key).casefold() for marker in ("api_key", "credential", "secret", "authorization"))
                           or has_secret_key(child) for key, child in value.items())
            if isinstance(value, list):
                return any(has_secret_key(child) for child in value)
            return False
        if has_secret_key(safe_details):
            raise ProjectError("director_context_corrupt", 409)
        folder = self.path(project_id, asset_id)
        current = self.load_manifest(project_id, asset_id) or {
            "schema_version": 1, "project_id": _uuid(project_id), "source_asset_id": _uuid(asset_id),
            "task_id": task_id, "source_sha256": source_digest, "stages": {}}
        if current.get("task_id") != task_id:
            # A new task starts a new manifest, while earlier task manifests are retained.
            old = folder / "job-manifest.json"
            if old.is_file():
                archive = folder / "jobs"
                archive.mkdir(exist_ok=True)
                _atomic_json(archive / f"{current['task_id']}.json", current)
            current = {"schema_version": 1, "project_id": _uuid(project_id),
                       "source_asset_id": _uuid(asset_id), "task_id": task_id,
                       "source_sha256": source_digest, "stages": {}}
        if source_digest:
            current["source_sha256"] = source_digest
        previous_stage = current["stages"].get(stage, {})
        current["stages"][stage] = {**previous_stage, **safe_details, "state": state, "updated_at": time.time()}
        _atomic_json(folder / "job-manifest.json", current)
        return current

    def load_correction(self, project_id: str, asset_id: str, cache_key: str):
        if not re.fullmatch(r"[0-9a-f]{64}", cache_key):
            raise ProjectError("director_context_corrupt", 409)
        path = self.path(project_id, asset_id) / "correction-cache" / f"{cache_key}.json"
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
            if (value.get("schema_version") != 1 or not isinstance(value.get("text"), str)
                    or not value["text"].strip()):
                raise ValueError()
            return value
        except FileNotFoundError:
            return None
        except (OSError, ValueError, TypeError):
            raise ProjectError("director_context_corrupt", 409) from None

    def save_correction(self, project_id: str, asset_id: str, cache_key: str, text: str, usage: dict):
        if (not re.fullmatch(r"[0-9a-f]{64}", cache_key) or not isinstance(text, str) or not text.strip()
                or not isinstance(usage, dict)):
            raise ProjectError("director_context_corrupt", 409)
        folder = self.path(project_id, asset_id) / "correction-cache"
        folder.mkdir(parents=True, exist_ok=True)
        _atomic_json(folder / f"{cache_key}.json", {"schema_version": 1, "text": text, "usage": usage})

    def load_audio_transcription(self, project_id: str, asset_id: str, cache_key: str):
        if not re.fullmatch(r"[0-9a-f]{64}", cache_key):
            raise ProjectError("director_context_corrupt", 409)
        path = self.path(project_id, asset_id) / "audio-review-cache" / f"{cache_key}.json"
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
            if (value.get("schema_version") != 1 or value.get("model") != "gpt-transcribe"
                    or not isinstance(value.get("text"), str) or not value["text"].strip()
                    or not isinstance(value.get("languages"), list)):
                raise ValueError()
            return value
        except FileNotFoundError:
            return None
        except (OSError, ValueError, TypeError):
            raise ProjectError("director_context_corrupt", 409) from None

    def save_audio_transcription(self, project_id: str, asset_id: str, cache_key: str, value: dict):
        if (not re.fullmatch(r"[0-9a-f]{64}", cache_key) or not isinstance(value, dict)
                or not isinstance(value.get("text"), str) or not value["text"].strip()):
            raise ProjectError("director_context_corrupt", 409)
        directory = self.path(project_id, asset_id) / "audio-review-cache"
        directory.mkdir(parents=True, exist_ok=True)
        _atomic_json(directory / f"{cache_key}.json", {"schema_version": 1, "model": "gpt-transcribe",
            "languages": value.get("languages", []), "text": value["text"]})
