"""Canonical local recording containers. Input paths come from the capture catalog."""

import json
import shutil
import struct
from functools import lru_cache

from database import ProjectError
from production_media import MediaTools, execute


@lru_cache(maxsize=1)
def tools():
    return MediaTools()


def finish_pcm(path):
    with path.open("r+b") as stream:
        header = stream.read(44)
        if len(header) != 44 or header[0:4] != b"RIFF" or header[8:16] != b"WAVEfmt " or header[36:40] != b"data":
            raise ProjectError("recording_encoding", 422)
        length, kind, channels, rate, byte_rate, align, bits = struct.unpack_from("<IHHIIHH", header, 16)
        if (length != 16 or kind != 1 or channels not in (1, 2) or not 8000 <= rate <= 192000 or
                bits not in (16, 24) or align != channels * (bits // 8) or byte_rate != rate * align):
            raise ProjectError("recording_encoding", 422)
        size = stream.seek(0, 2) - 44
        size -= size % align
        if not 0 < size <= 0xFFFFFFFF - 36:
            raise ProjectError("recording_encoding", 422)
        stream.truncate(44 + size)
        stream.seek(4)
        stream.write(struct.pack("<I", 36 + size))
        stream.seek(40)
        stream.write(struct.pack("<I", size))


def recording_streams(source, input_format, media):
    payload = execute([media.ffprobe[0], "-v", "error", "-protocol_whitelist", "file", "-f", input_format,
                       "-show_entries", "stream=codec_type,codec_name,sample_rate", "-of", "json", source], lambda: None)
    return {row["codec_type"]: row for row in json.loads(payload)["streams"]}


def finish_video(source, stage, mime, expect_audio):
    media = tools()
    if not media.ready:
        raise ProjectError("media_tools_missing", 503)
    if shutil.disk_usage(stage.parent).free < source.stat().st_size + 1024 * 1024:
        raise ProjectError("disk_full", 507)
    input_format = "mov" if mime == "video/mp4" else "matroska"
    try:
        streams = recording_streams(source, input_format, media)
        if "video" not in streams or expect_audio and "audio" not in streams:
            raise ProjectError("recording_missing_track", 422)
        video = ["-c:v", "copy"] if streams["video"]["codec_name"] == "h264" else [
            "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p"]
        audio = ["-an"]
        if "audio" in streams:
            audio = ["-map", "0:a:0", "-c:a", "copy"] if streams["audio"]["codec_name"] == "aac" and streams["audio"].get("sample_rate") == "48000" else [
                "-map", "0:a:0", "-c:a", "aac", "-ar", "48000", "-b:a", "192k"]
        media.render(["-f", input_format, "-i", source, "-map", "0:v:0", *video, *audio,
                      "-movflags", "+faststart", "-f", "mp4", stage], lambda: None)
        finished = recording_streams(stage, "mov", media)
        if finished.get("video", {}).get("codec_name") != "h264" or expect_audio and finished.get("audio", {}).get("codec_name") != "aac":
            raise ProjectError("recording_encoding", 422)
    except (KeyError, ValueError, ProjectError) as exc:
        if isinstance(exc, ProjectError) and exc.code == "recording_missing_track":
            raise
        if shutil.disk_usage(stage.parent).free < 1024 * 1024:
            raise ProjectError("disk_full", 507) from None
        raise ProjectError("recording_encoding", 422) from None
