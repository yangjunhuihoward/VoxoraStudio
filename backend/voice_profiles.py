"""Portable voice references and the legacy catalog bridge."""

from array import array
import errno
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import stat
from struct import error as StructError, unpack
import sys
from tempfile import TemporaryDirectory
from threading import Lock
from uuid import UUID

from database import ProjectError
from production_media import MediaTools, execute
from project_media import selected
from projects import now, uid


FORMATS = "wav,mp3,flac,mov,matroska,webm,ogg,aac,asf,aiff"
RESTRICTED = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
DEVICE = re.compile(r"(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])", re.I)
LANGUAGES = frozenset(("English", "Chinese (Mandarin)", "Chinese (Cantonese)", "Japanese", "Korean", "French", "German",
                       "Spanish", "Italian", "Portuguese", "Russian", "Arabic", "Hindi", "Other"))
MAX_TEXT = 16_384
ANALYSIS_RATE = 4_000
WINDOW_SECONDS = 0.02
EDGE_PADDING = 0.20
MIN_TRIM_SECONDS = 0.10


def reference_filters(samples, spikes, seconds):
    """Only cut confidently quiet edges, with guard time for softer consonants."""
    if not samples:
        return []
    window = round(0.24 / WINDOW_SECONDS)
    edges = sorted(samples[:window] + samples[-window:])
    noise = edges[len(edges) // 4]
    threshold = max(-49, min(-37, noise + 7))
    audible = [index for index, level in enumerate(samples) if level >= threshold]
    # An isolated impulse at microphone startup is safe to drop only when
    # separated from the rest of the recording by a clear quiet interval.
    if (len(audible) >= 3 and audible[0] < 3 and audible[0] in spikes and audible[1] - audible[0] >= 16
            and samples[audible[0]] >= threshold + 14):
        audible.pop(0)
    if len(audible) < 3 or max(samples) < threshold + 8:
        return []
    start = max(0, audible[0] * WINDOW_SECONDS - EDGE_PADDING)
    end = min(seconds, (audible[-1] + 1) * WINDOW_SECONDS + EDGE_PADDING)
    if end - start < min(3, seconds):
        end = min(seconds, start + 3)
        start = max(0, end - 3)
    filters = []
    # Keep short references usable by models that require three seconds.
    if start >= 0.10 or seconds - end >= 0.10:
        filters.extend((f"atrim=start={start:.3f}:end={end:.3f}", "asetpts=PTS-STARTPTS"))
    # Reduce only a measurable, steady low noise floor and leave dynamics alone.
    quiet = [level for level in edges if noise - 4 <= level <= noise + 4]
    if -60 <= noise <= -36 and len(quiet) >= window and max(samples) >= noise + 18:
        filters.append(f"afftdn=nr=4:nf={max(-60, min(-36, noise)):.1f}")
    return filters


def valid_wave(path):
    """Check a portable PCM header and data extent without starting FFmpeg."""
    with path.open("rb") as stream:
        size = os.fstat(stream.fileno()).st_size
        header = stream.read(12)
        if header[:4] not in (b"RIFF", b"RF64") or header[8:] != b"WAVE":
            return False
        rf64_bytes = None
        alignment = 0
        for _ in range(128):
            chunk = stream.read(8)
            if len(chunk) != 8:
                return False
            tag, length = unpack("<4sI", chunk)
            offset = stream.tell()
            if tag == b"data" and length == 0xFFFFFFFF and header[:4] == b"RF64":
                length = rf64_bytes
            if length is None or offset + length > size:
                return False
            if tag == b"ds64" and length >= 28:
                _, rf64_bytes = unpack("<QQ", stream.read(16))
            elif tag == b"fmt " and length >= 16:
                kind, channels, rate, _, block, bits = unpack("<HHIIHH", stream.read(16))
                if kind not in (1, 3, 65534) or not channels or not rate or not bits or block != channels * ((bits + 7) // 8):
                    return False
                alignment = block
            elif tag == b"data":
                return bool(alignment and length >= alignment and length % alignment == 0)
            stream.seek(offset + length + (length & 1))
    return False


def valid_name(name, limit=160):
    return (isinstance(name, str) and 0 < len(name) <= limit and name.strip() == name
            and not name.endswith(".") and not RESTRICTED.search(name)
            and not DEVICE.fullmatch(name.split(".")[0].rstrip()))


def local_path(value, *, directory):
    path = Path(value)
    if (not path.is_absolute() or ".." in path.parts or "\0" in str(path)
            or os.name == "nt" and (not re.fullmatch(r"[A-Za-z]:", path.drive)
                                     or any(not valid_name(part, 255) for part in path.parts[1:]))):
        raise ProjectError("voice_location_invalid", 422)
    for part in (*reversed(path.parents), path):
        details = part.lstat()
        expected = stat.S_ISDIR if part != path or directory else stat.S_ISREG
        if not expected(details.st_mode) or getattr(details, "st_file_attributes", 0) & 0x400:
            raise ProjectError("voice_location_invalid", 422)
    return path


def file_error(error):
    if error.errno == errno.ENOSPC or getattr(error, "winerror", None) in (39, 112):
        return ProjectError("disk_full", 507)
    if isinstance(error, PermissionError):
        return ProjectError("voice_access_denied", 403)
    return ProjectError("voice_location_unavailable", 422)


def write_file(path, data):
    with path.open("xb") as output:
        output.write(data)
        output.flush()
        os.fsync(output.fileno())


def profile_file(directory, name, kind):
    pattern = r"(?:reference(?:-[a-f0-9-]{36})?|original)\.wav" if kind == "audio" else r"(?:reference(?:-[a-f0-9-]{36})?)\.txt"
    if not isinstance(name, str) or not re.fullmatch(pattern, name):
        raise ValueError
    return local_path(directory / name, directory=False)


class VoiceProfiles:
    def __init__(self, database, media):
        self.database = database
        self.media = media
        self.default = database.root.parent / "voices"
        self.tools = None
        self.publish = Lock()

    def location(self):
        with self.database.transaction() as db:
            row = db.execute("SELECT directory FROM voice_preferences WHERE id=1").fetchone()
        return {"directory": row["directory"] if row else str(self.default)}

    def destination(self, value):
        try:
            directory = Path(value)
            if directory == self.default and not os.path.lexists(directory):
                local_path(directory.parent, directory=True)
            else:
                local_path(directory, directory=True)
            return {"directory": str(directory)}
        except OSError as exc:
            raise file_error(exc) from None

    def source(self, project, asset):
        with self.database.transaction() as db:
            row = self.media.get_row(db, project, asset)
            if not row["mime"].startswith("audio/"):
                raise ProjectError("invalid_media_type", 422)
            if self.media.status(row) != "ready":
                raise ProjectError("media_missing", 404)
            return self.media.asset_path(row)

    def audio(self, path, check=lambda: None, *, wave=False):
        tools = self.tools
        if tools is None or not tools.ready:
            tools = self.tools = MediaTools()
        if not tools.ready:
            raise ProjectError("media_tools_missing", 503)
        try:
            result = execute([tools.ffprobe[0], "-v", "error", "-protocol_whitelist", "file",
                              "-format_whitelist", FORMATS, "-select_streams", "a:0",
                              "-show_entries", "stream=codec_name,channels,sample_rate,bits_per_raw_sample,sample_fmt,duration:format=duration,format_name",
                              "-of", "json", path], check, timeout=20)
            data = json.loads(result)
            stream = data["streams"][0]
            if wave and (data["format"]["format_name"] != "wav" or not stream["codec_name"].startswith("pcm_")):
                raise ValueError
            durations = (stream.get("duration"), data.get("format", {}).get("duration"))
            duration = next((float(value) for value in durations if value and value != "N/A"), None)
            rate, channels = int(stream["sample_rate"]), int(stream["channels"])
            if (duration is not None and (not math.isfinite(duration) or not 0 < duration <= 3600)
                    or rate <= 0 or channels <= 0):
                raise ValueError
        except (ProjectError, ValueError, KeyError, IndexError, TypeError):
            raise ProjectError("voice_audio_invalid", 422) from None
        return tools, stream, {"duration": duration, "sample_rate": rate, "channels": channels}

    def decode(self, tools, source, arguments, output):
        try:
            tools.render(["-xerror", "-format_whitelist", FORMATS, "-i", source, "-map", "0:a:0",
                          "-vn", "-sn", "-dn", *arguments, output], lambda: None)
        except ProjectError as exc:
            if exc.code == "worker_failed":
                raise ProjectError("voice_audio_decode", 422) from None
            raise

    def to_wave(self, source, output, filters=()):
        tools, stream, meta = self.audio(source)
        fmt = stream.get("sample_fmt")
        bits = stream.get("bits_per_raw_sample")
        codec = ("pcm_f64le" if fmt in ("dbl", "dblp") else "pcm_f32le" if fmt in ("flt", "fltp")
                 else "pcm_s24le" if bits == "24" else "pcm_s32le" if fmt in ("s32", "s32p")
                 else "pcm_u8" if fmt in ("u8", "u8p") else "pcm_s16le")
        sample_bytes = {"pcm_f64le": 8, "pcm_f32le": 4, "pcm_s32le": 4, "pcm_s24le": 3,
                        "pcm_s16le": 2, "pcm_u8": 1}[codec]
        if (meta["duration"] or 0) * meta["sample_rate"] * meta["channels"] * sample_bytes + 1_048_576 > shutil.disk_usage(output.parent).free:
            raise ProjectError("disk_full", 507)
        effects = ["-af", ",".join(filters)] if filters else []
        self.decode(tools, source, [*effects, "-c:a", codec, "-rf64", "auto"], output)
        with output.open("r+b") as file:
            os.fsync(file.fileno())
        metadata = self.audio(output)[2]
        if metadata["duration"] is None:
            raise ProjectError("voice_audio_invalid", 422)
        return metadata

    def preview(self, project, asset):
        source = self.source(project, asset)
        try:
            tools, stream, meta = self.audio(source)
            with TemporaryDirectory(prefix="voice-peaks-", dir=self.database.root) as temp:
                raw = Path(temp) / "samples.raw"
                self.decode(tools, source, ["-ac", "1", "-ar", "1000", "-f", "s16le"], raw)
                points = []
                frames = raw.stat().st_size // 2
                if not 0 < frames <= 3_600_000:
                    raise ProjectError("voice_audio_invalid", 422)
                size = max(1, math.ceil(frames / 1000))
                with raw.open("rb") as file:
                    while block := file.read(size * 2):
                        values = array("h")
                        values.frombytes(block)
                        if sys.byteorder != "little":
                            values.byteswap()
                        points.append(max(abs(min(values)), abs(max(values))) / 32768)
                return meta | {"duration": frames / 1000, "peaks": points, "codec": stream.get("codec_name")}
        except OSError as exc:
            raise file_error(exc) from None

    def cleaned_name(self, asset):
        return f"reference-clean-v1-{asset}.wav"

    def cleaned_asset(self, project, asset):
        with self.database.transaction() as db:
            name = self.cleaned_name(asset)
            return next((row["id"] for row in self.media.rows(db, project)
                         if row["name"] == name and row["ownership"] == "managed"
                         and self.media.status(row) == "ready"), None)

    def retain_audio(self, *args, **kwargs):
        return self.media.add(*args, **kwargs)

    def prepare_asset(self, project, asset):
        source = self.source(project, asset)
        cleaned = self.cleaned_asset(project, asset)
        if cleaned is None:
            try:
                tools, _, meta = self.audio(source)
                with TemporaryDirectory(prefix="voice-clean-", dir=self.database.root) as temp:
                    raw = Path(temp) / "analysis.raw"
                    self.decode(tools, source, ["-af", "highpass=f=70", "-ar", str(ANALYSIS_RATE), "-f", "s16le"], raw)
                    samples = []
                    spikes = set()
                    frame_bytes = 2 * meta["channels"]
                    with raw.open("rb") as signal:
                        while block := signal.read(frame_bytes * round(ANALYSIS_RATE * WINDOW_SECONDS)):
                            values = array("h")
                            values.frombytes(block)
                            if sys.byteorder != "little":
                                values.byteswap()
                            rms = math.sqrt(sum(value * value for value in values) / len(values))
                            if len(samples) < 3 and max(abs(min(values)), abs(max(values))) > 4 * rms:
                                spikes.add(len(samples))
                            samples.append(20 * math.log10(max(1, rms) / 32768))
                    seconds = raw.stat().st_size / (frame_bytes * ANALYSIS_RATE)
                    filters = reference_filters(samples, spikes, seconds)
                    if filters:
                        output = Path(temp) / "cleaned.wav"
                        self.to_wave(source, output, filters)
                        cleaned = self.retain_audio(project, str(output), "managed", "audio",
                                                 display_name=self.cleaned_name(asset), return_asset=True)["asset"]
            except OSError as exc:
                raise file_error(exc) from None
        return cleaned or asset

    def prepare(self, project, asset):
        playback = self.prepare_asset(project, asset)
        return self.preview(project, playback) | {"asset_id": playback}

    def trim(self, project, asset, start, end):
        source = self.source(project, asset)
        try:
            meta = self.audio(source)[2]
            duration = meta["duration"]
            if (duration is None or end > duration + .025 or end - start < MIN_TRIM_SECONDS - 1e-6
                    or duration - start < MIN_TRIM_SECONDS - 1e-6):
                raise ProjectError("invalid_input", 422)
            end = min(end, duration)
            if start == 0 and end == duration:
                return self.preview(project, asset) | {"asset_id": asset}
            with TemporaryDirectory(prefix="voice-trim-", dir=self.database.root) as temp:
                wave = Path(temp) / "trimmed.wav"
                self.to_wave(source, wave, [f"atrim=start={start:.6f}:end={end:.6f}", "asetpts=PTS-STARTPTS"])
                edited = self.retain_audio(project, str(wave), "managed", "audio",
                                        display_name="Trimmed voice reference.wav", return_asset=True)["asset"]
            return self.preview(project, edited) | {"asset_id": edited}
        except OSError as exc:
            raise file_error(exc) from None

    def import_audio(self, project, value):
        try:
            original, _, mime = selected(value)
            if not mime.startswith("audio/"):
                raise ProjectError("invalid_media_type", 422)
            with TemporaryDirectory(prefix="voice-import-", dir=self.database.root) as temp:
                wave = Path(temp) / "reference.wav"
                self.to_wave(original, wave)
                return self.retain_audio(project, str(wave), "managed", "audio",
                                      display_name=original.name, return_asset=True)
        except OSError as exc:
            raise file_error(exc) from None

    def save(self, body):
        name = body.name
        if not valid_name(name):
            raise ProjectError("voice_name_invalid", 422)
        if body.language not in LANGUAGES or not body.reference_text.strip():
            raise ProjectError("voice_reference_required", 422)
        project, asset = str(body.project_id), str(body.asset_id)
        original = self.source(project, asset)
        playback = (str(body.edited_asset_id) if body.edited_asset_id else
                    self.prepare_asset(project, asset) if body.clean_reference else asset)
        cleaned = playback != asset
        audio = self.source(project, playback) if cleaned else original
        try:
            directory = Path(body.directory)
            if directory == self.default:
                local_path(directory.parent, directory=True)
                directory.mkdir(exist_ok=True)
            directory = local_path(directory, directory=True)
            target = directory / name
            with self.publish:
                if os.path.lexists(target):
                    raise ProjectError("voice_name_conflict")
                with TemporaryDirectory(prefix=".voxora-voice-", dir=directory) as temp:
                    stage = Path(temp) / "profile"
                    stage.mkdir()
                    meta = self.to_wave(audio, stage / "reference.wav")
                    manifest = {"schema_version": 1, "id": uid(), "name": name, "language": body.language,
                                "reference_audio": "reference.wav", "reference_text": "reference.txt",
                                "created_at": now(), "source_type": body.source_type, **meta}
                    if cleaned:
                        self.to_wave(original, stage / "original.wav")
                        manifest["original_audio"] = "original.wav"
                        if body.edited_asset_id:
                            manifest["original_text_unavailable"] = True
                    write_file(stage / "reference.txt", body.reference_text.encode("utf-8"))
                    write_file(stage / "profile.json", json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"))
                    local_path(directory, directory=True)
                    if os.path.lexists(target):
                        raise ProjectError("voice_name_conflict")
                    try:
                        stage.rename(target)
                    except FileExistsError:
                        raise ProjectError("voice_name_conflict") from None
            # The published bundle is usable even if indexing the successful save fails.
            try:
                self.index(manifest, target / "profile.json", remember=directory)
            except ProjectError:
                return {"id": manifest["id"], "location": str(target), "indexed": False}
            return {"id": manifest["id"], "location": str(target), "indexed": True}
        except OSError as exc:
            raise file_error(exc) from None

    def read(self, path, *, check=lambda: None, probe=True, content=None):
        try:
            file = local_path(path, directory=False)
            if file.name.lower() != "profile.json" or file.stat().st_size > 64_000:
                raise ValueError
            manifest = json.loads(file.read_bytes() if content is None else content)
            profile_id = str(UUID(manifest["id"]))
            if (type(manifest["schema_version"]) is not int or manifest["schema_version"] != 1
                    or not valid_name(manifest["name"]) or manifest["language"] not in LANGUAGES
                    or manifest["source_type"] not in ("recorded", "imported")):
                raise ValueError
            reference = profile_file(file.parent, manifest["reference_text"], "text")
            if reference.stat().st_size > MAX_TEXT * 4:
                raise ValueError
            text = reference.read_bytes().decode("utf-8")
            if not text.strip() or len(text) > MAX_TEXT:
                raise ValueError
            wave = profile_file(file.parent, manifest["reference_audio"], "audio")
            if probe:
                self.audio(wave, check, wave=True)
            elif not valid_wave(wave):
                raise ValueError
            return manifest | {"id": profile_id}, wave, text
        except (ValueError, TypeError, KeyError, OSError, StructError):
            raise ProjectError("voice_profile_invalid", 422) from None

    def indexed_manifest(self, profile):
        with self.database.transaction() as db:
            row = db.execute("SELECT manifest FROM portable_voices WHERE id=?", (profile,)).fetchone()
        if not row:
            raise ProjectError("voice_profile_invalid", 422)
        return Path(row["manifest"])

    def edit_manifest(self, profile):
        path = self.indexed_manifest(profile)
        try:
            if local_path(path, directory=False).stat().st_size > 64_000:
                raise ValueError
            content = path.read_bytes()
            revision = hashlib.sha256(content).hexdigest()
            manifest, audio, text = self.read(path, content=content)
            if manifest["id"] != profile:
                raise ValueError
            original = profile_file(path.parent, manifest.get("original_audio", audio.name), "audio")
            original_text = None if manifest.get("original_text_unavailable") else profile_file(
                path.parent, manifest.get("original_text", manifest["reference_text"]), "text")
            return path, revision, manifest, audio, text, original, original_text
        except (OSError, ValueError) as exc:
            if isinstance(exc, OSError):
                raise file_error(exc) from None
            raise ProjectError("voice_profile_invalid", 422) from None

    def open_edit(self, project, profile):
        _, revision, manifest, audio, text, original, original_text = self.edit_manifest(profile)
        def media(path):
            asset = self.retain_audio(project, str(path), "managed", "audio", return_asset=True)["asset"]
            return self.preview(project, asset) | {"asset_id": asset}
        current = media(audio)
        if original_text and original_text.stat().st_size > MAX_TEXT * 4:
            raise ProjectError("voice_profile_invalid", 422)
        return {"id": profile, "name": manifest["name"], "language": manifest["language"], "revision": revision,
                "text": text, "original_text": original_text.read_text(encoding="utf-8") if original_text else "",
                "current": current, "original": current if original == audio else media(original)}

    def update_reference(self, profile, body):
        if not body.reference_text.strip():
            raise ProjectError("voice_reference_required", 422)
        source = self.source(str(body.project_id), str(body.asset_id))
        # Publish immutable revision files first. The manifest is the single
        # switch point, so readers always see a matching audio and transcript.
        with self.publish:
            path, revision, manifest, _, _, original, original_text = self.edit_manifest(profile)
            if revision != body.revision:
                raise ProjectError("save_conflict", 409)
            tag = uid()
            audio_name, text_name = f"reference-{tag}.wav", f"reference-{tag}.txt"
            try:
                with TemporaryDirectory(prefix=".voxora-voice-edit-", dir=path.parent) as temp:
                    stage = Path(temp)
                    meta = self.to_wave(source, stage / audio_name)
                    write_file(stage / text_name, body.reference_text.encode("utf-8"))
                    updated = manifest | meta | {"reference_audio": audio_name, "reference_text": text_name,
                                                "original_audio": original.name,
                                                "updated_at": now()}
                    if original_text:
                        updated["original_text"] = original_text.name
                    data = json.dumps(updated, ensure_ascii=False, indent=2).encode("utf-8")
                    write_file(stage / "profile.json", data)
                    (stage / audio_name).rename(path.parent / audio_name)
                    (stage / text_name).rename(path.parent / text_name)
                    if hashlib.sha256(path.read_bytes()).hexdigest() != revision:
                        raise ProjectError("save_conflict", 409)
                    (stage / "profile.json").replace(path)
                return {"revision": hashlib.sha256(data).hexdigest()}
            except OSError as exc:
                raise file_error(exc) from None

    def index(self, manifest, path, *, remember=None):
        with self.database.transaction(write=True) as db:
            if db.execute("SELECT 1 FROM saved_voices WHERE id=?", (manifest["id"],)).fetchone():
                raise ProjectError("voice_profile_invalid", 422)
            db.execute("""INSERT INTO portable_voices VALUES (?,?) ON CONFLICT(id)
                          DO UPDATE SET manifest=excluded.manifest""", (manifest["id"], str(path)))
            if remember is not None:
                db.execute("""INSERT INTO voice_preferences VALUES (1,?) ON CONFLICT(id)
                              DO UPDATE SET directory=excluded.directory""", (str(remember),))

    def browse(self, path):
        manifest, wave, _ = self.read(path)
        self.decode(self.tools, wave, ["-f", "null"], "-")
        self.index(manifest, path)
        return {"id": manifest["id"]}

    def portable_paths(self):
        with self.database.transaction() as db:
            return list(db.execute("SELECT id,manifest FROM portable_voices"))

    def list(self, legacy, *, verified=False):
        paths = self.portable_paths()
        if verified:
            return self.verified_choices(legacy, paths)
        result = [{"id": row["id"], "name": row["name"], "language": row["language"],
                   "reference_ready": bool(row["reference_text"].strip())} for row in legacy]
        for row in paths:
            try:
                path = local_path(row["manifest"], directory=False)
                if path.stat().st_size > 64_000:
                    continue
                manifest = json.loads(path.read_text(encoding="utf-8"))
                if manifest["id"] != row["id"] or not valid_name(manifest["name"]):
                    continue
                result.append({"id": row["id"], "name": manifest["name"], "language": manifest["language"],
                               "reference_ready": True, "portable": True})
            except (ProjectError, ValueError, OSError, KeyError, TypeError):
                continue
        return sorted(result, key=lambda row: row["name"].casefold())

    def verified_choices(self, legacy, paths):
        choices = []
        references = {}
        for row in legacy:
            try:
                text = row["reference_text"].strip()
                if not text:
                    continue
                path = self.source(row["project_id"], row["asset_id"])
                with path.open("rb") as stream:
                    if not stream.read(1):
                        continue
                details = path.stat()
                key = (details.st_dev, details.st_ino, row["language"], text)
                if key in references:
                    references[key]["aliases"].append(row["id"])
                    continue
                choice = {"id": row["id"], "name": row["name"], "language": row["language"],
                          "reference_ready": True, "aliases": []}
                references[key] = choice
                choices.append(choice)
            except (ProjectError, OSError, ValueError):
                continue
        for row in paths:
            try:
                manifest, _, _ = self.read(row["manifest"], probe=False)
                if manifest["id"] == row["id"]:
                    choices.append({"id": row["id"], "name": manifest["name"], "language": manifest["language"],
                                    "reference_ready": True, "portable": True})
            except ProjectError:
                continue
        return sorted(choices, key=lambda row: (row["name"].casefold(), row["id"]))

    def synthesis(self, profile, legacy, check, *, include_language=False):
        path = next((item for item in self.portable_paths() if item["id"] == profile), None)
        if path:
            manifest, wave, text = self.read(path["manifest"], check=check)
            if manifest["id"] != profile:
                raise ProjectError("voice_profile_invalid", 422)
            return (wave, text, manifest["language"]) if include_language else (wave, text)
        voice = next((voice for voice in legacy if voice["id"] == profile), None)
        if not voice or not voice["reference_text"].strip():
            raise ProjectError("voice_reference_required", 422)
        reference = self.source(voice["project_id"], voice["asset_id"]), voice["reference_text"]
        return (*reference, voice.get("language")) if include_language else reference
