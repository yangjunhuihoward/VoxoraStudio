"""Local project-scoped video operations. Input paths come from the catalog only."""
import json
import math

from database import ProjectError
from production_media import execute

RATE = 48000


def inspect(media, source, check):
    raw = execute([media.ffprobe[0], "-v", "error", "-protocol_whitelist", "file",
                   "-show_entries", "format=duration:stream=codec_type,start_time,duration",
                   "-of", "json", source], check, timeout=30)
    data = json.loads(raw)
    tracks = [s for s in data["streams"] if s["codec_type"] == "audio"]
    video = next((s for s in data["streams"] if s["codec_type"] == "video"), {})
    end = (float(video["duration"]) + float(video.get("start_time", 0))
           if "duration" in video else float(data["format"]["duration"]))
    if not math.isfinite(end) or end <= 0:
        raise ProjectError("invalid_input", 422)
    return end, tracks, bool(video)


def produce(core, project, req, folder, check):
    media = core.media
    source = core.source(project, str(req.asset_id))
    end, tracks, video = inspect(media, source, check)
    if not video:
        raise ProjectError("invalid_media_type", 422)
    if req.tool == "voiceover":
        from voiceover import assemble
        return assemble(core, project, req, folder, check, source, end)
    if req.tool == "reference":
        reference, _, _ = core.services.voices.synthesis(
            str(req.voice_id), core.services.workflow.voices(), check, include_language=True)
        sample = folder / "sample.wav"
        media.render(["-i", reference, "-t", "10", "-ac", "1", "-c:a", "pcm_s16le", sample], check)
        return [sample]
    if req.audio_track >= len(tracks):
        raise ProjectError("video_no_track", 422)
    base = ["-copyts", "-i", source]
    stream = ["-map", "0:V:0", "-c:v", "copy"]
    audio = ["-i", source, "-map", f"0:a:{req.audio_track}", "-vn"]
    def verify(path, sound):
        length, streams, visual = inspect(media, path, check)
        if not visual or len(streams) != int(sound) or abs(length-end) > .05:
            raise ProjectError("video_duration_invalid", 422)
    if req.tool == "detach":
        silent = folder / "silent.mp4"
        track = folder / ("audio." + req.audio_format)
        media.render([*audio, *{"wav": ["-c:a", "pcm_s24le"], "mp3": ["-c:a", "libmp3lame", "-q:a", "2"],
                              "aac": ["-c:a", "aac", "-b:a", "192k"], "flac": ["-c:a", "flac"]}[req.audio_format], track], check)
        media.render([*base, *stream, "-an", "-movflags", "+faststart", silent], check)
        verify(silent, False)
        return [silent, track]
    if req.tool == "convert":
        if not req.voice_id:
            raise ProjectError("voice_required", 422)
        reference, _, _ = core.services.voices.synthesis(
            str(req.voice_id), core.services.workflow.voices(), check, include_language=True)
        track = tracks[req.audio_track]
        offset = float(track.get("start_time", 0))
        mono = ["-ar", str(RATE), "-ac", "1", "-c:a", "pcm_f32le"]
        limit = ["-t", track["duration"]] if "duration" in track else []
        media.render([*audio, *mono, *limit, folder / "original.wav"], check)
        media.render(["-i", reference, *mono, folder / "reference.wav"], check)
        result = core.engines.local(req.converter, folder, "video_voice", check, preview=req.tool_preview)
        wav = folder / "converted.wav"
        duration = inspect(media, wav, check)[0]
        if abs(duration - result["samples"]/RATE) > .0001:
            raise ProjectError("video_duration_invalid", 422)
        if req.tool_preview:
            return [folder / "comparison.wav", wav]
        if abs(duration - inspect(media, folder / "original.wav", check)[0]) > .0001:
            raise ProjectError("video_duration_invalid", 422)
    else:
        raise ProjectError("invalid_input", 422)
    output = folder / (req.tool + ".mp4")
    from video_subtitles import preserve, streams
    extra, subtitles, count = preserve(media, source, folder, check)
    media.render([*base, "-itsoffset", str(offset), "-i", wav, *extra, *stream, "-map", "1:a:0", *subtitles,
                  "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", output], check)
    verify(output, True)
    if len(streams(media,output,check)) != count:
        raise ProjectError('output_unavailable',422)
    return [output, wav]
