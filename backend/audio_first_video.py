"""Natural paragraph narration followed by a separate measured video sync pass."""

from __future__ import annotations

import math
import wave

from database import ProjectError

RATE = 48000
MAX_TEMPO = 1.08
MIN_GAP_MS = 80


def group_paragraphs(segments, *, max_chars=320, max_duration_ms=24000, max_pause_ms=1000):
    """Join nearby sentences for fluent TTS while preserving their source anchors."""
    rows = []
    for index, cue in enumerate(segments):
        text = cue.get("text")
        start, end = cue.get("start_ms"), cue.get("end_ms")
        if (not isinstance(text, str) or not text.strip() or isinstance(start, bool) or isinstance(end, bool)
                or not isinstance(start, (int, float)) or not isinstance(end, (int, float))
                or not math.isfinite(start) or not math.isfinite(end) or start < 0 or end <= start):
            raise ProjectError("timing_unavailable", 422)
        row = {"id": str(cue.get("id") or f"paragraph-{len(rows) + 1:04d}"), "text": text.strip(),
               "start_ms": round(start), "end_ms": round(end), "first_cue": index + 1,
               "cue_ids": [str(cue.get("id", index + 1))]}
        if rows:
            prior = rows[-1]
            gap = row["start_ms"] - prior["end_ms"]
            if (0 <= gap <= max_pause_ms and row["end_ms"] - prior["start_ms"] <= max_duration_ms
                    and len(prior["text"]) + len(row["text"]) + 1 <= max_chars):
                prior["text"] += " " + row["text"]
                prior["end_ms"] = row["end_ms"]
                prior["cue_ids"].extend(row["cue_ids"])
                continue
        rows.append(row)
    if not rows:
        raise ProjectError("no_speech", 422)
    return rows


def transcript_segments(paragraphs, texts):
    """Project internal paragraph analysis rows onto the strict transcript schema."""
    if len(paragraphs) != len(texts):
        raise ProjectError("provider_output", 422)
    result = []
    for row, text in zip(paragraphs, texts):
        if not isinstance(text, str) or not text.strip():
            raise ProjectError("provider_output", 422)
        result.append({
            "id": row["id"],
            "text": text,
            "start_ms": row["start_ms"],
            "end_ms": row["end_ms"],
            "lineage": row.get("cue_ids", [row["id"]]),
        })
    return result


def _frames(path):
    try:
        with wave.open(str(path), "rb") as stream:
            count, rate, channels, width = (stream.getnframes(), stream.getframerate(),
                                            stream.getnchannels(), stream.getsampwidth())
            if count <= 0 or rate <= 0 or channels <= 0 or width != 2:
                raise ValueError()
            return round(count * RATE / rate), rate, channels
    except (OSError, ValueError, wave.Error):
        raise ProjectError("output_unavailable", 422) from None


def _schedule(rows, durations, total_frames, tempo):
    placements = []
    cursor = 0
    for index, (row, frames) in enumerate(zip(rows, durations)):
        source_start = round(row["start_ms"] * RATE / 1000)
        gap = (max(0, row["start_ms"] - rows[index - 1]["end_ms"]) if index else row["start_ms"])
        # Preserve original paragraph anchors until speech collides; then use the
        # prior natural gap and re-anchor at each later paragraph start.
        minimum = round(min(MIN_GAP_MS, gap) * RATE / 1000) if index else 0
        start = max(source_start, cursor + minimum)
        output_frames = math.ceil(frames / tempo)
        placements.append({"start": start, "frames": output_frames, "source_start": source_start,
                           "tempo": tempo, "row": row, "input_frames": frames})
        cursor = start + output_frames
    return placements, cursor <= total_frames


def director_sections(segments, plan):
    sections = plan["sections"] if plan else [{} for _ in segments]
    result = []
    for row, section in zip(segments, sections, strict=True):
        ident = section.get("id", row["id"])
        result.append(dict(row, id=ident, cue_ids=[ident],
            director_anchor={"timestamp_ms": row["start_ms"], "description": section.get("visual_anchor", "")},
            available_duration=(row["end_ms"] - row["start_ms"]) / 1000,
            pronunciations=section.get("pronunciations", []) if section.get("narration") == row["text"] else [],
            protected_plan=bool(plan and plan.get("policy") == "hosted-events-v1"),
            early_ms=round((section.get("flexibility_before") or 0) * 1000),
            late_ms=round((section.get("flexibility_after") or 0) * 1000)))
    return result


def _shorten_quiet_pauses(source, target, needed, check):
    """Keep at least 350 ms per long pause and remove only near-silent interiors."""
    import array
    step = RATE // 100
    with wave.open(str(source), "rb") as stream:
        if (stream.getnchannels(), stream.getsampwidth(), stream.getframerate()) != (1, 2, RATE):
            return 0
        pauses = []
        quiet = 0
        while data := stream.readframes(step):
            if stream.tell() % RATE == 0:
                check()
            samples = array.array("h", data)
            if max(samples) <= 32 and min(samples) >= -32:
                quiet += len(samples)
                continue
            if quiet > 35 * step:
                pauses.append((stream.tell() - len(samples) - quiet, quiet - 35 * step))
            quiet = 0
        capacity = sum(size for _, size in pauses)
        if not capacity:
            return 0
        stream.rewind()
        removed = 0
        with wave.open(str(target), "wb") as out:
            out.setparams(stream.getparams())
            for start, size in pauses:
                count = round(size * min(1, needed / capacity))
                cut = start + 17 * step
                out.writeframesraw(stream.readframes(cut - stream.tell()))
                stream.setpos(cut + count)
                removed += count
            while data := stream.readframes(RATE):
                check()
                out.writeframesraw(data)
        return removed


def _director_schedule(rows, durations, total, limit, measure=None):
    from video_alignment import TimingFitError
    placements, problems = [], []
    cursor = 0
    for i, (row, frames) in enumerate(zip(rows, durations, strict=True)):
        anchor = round(row["start_ms"] * RATE / 1000)
        boundary = total
        if i + 1 < len(rows):
            following = rows[i + 1]
            boundary = min(total, round((following["start_ms"] + following["late_ms"]) * RATE / 1000))
        if row.get("protected_plan"):
            boundary = min(boundary, round((row["end_ms"] + row["late_ms"]) * RATE / 1000))
        early = min(round(row["early_ms"] * RATE / 1000), max(0, anchor + frames - boundary))
        start = max(cursor, anchor - early)
        available = max(0, boundary - start)
        # Leave room for filter frame rounding. Never trim the returned waveform.
        ratio = 1.0 if frames <= available else min(limit, frames / max(1, available - RATE // 25))
        if measure:
            length, ratio = measure(i, ratio, frames, available, limit)
        else:
            length = math.ceil(frames / ratio)
        if length > available:
            problems.append(dict(paragraph=row["id"], source_start_ms=row["start_ms"],
                source_end_ms=row["end_ms"], generated_ms=round(frames * 1000 / RATE),
                available_ms=round(available * 1000 / RATE),
                missing_ms=math.ceil((length - available) * 1000 / RATE)))
        placements.append(dict(row=row, start=start, source_start=anchor, frames=length,
                               input_frames=frames, tempo=ratio, boundary=boundary))
        cursor = min(boundary, start + length)
    if problems:
        worst = max(problems, key=lambda issue: issue["missing_ms"])
        raise TimingFitError(dict(worst, code="director_anchor_overflow", sections=problems,
            message="Narration exceeds visual timing at " + ", ".join(
                f"{p['paragraph']} (+{p['missing_ms']/1000:.2f}s)" for p in problems)
                + ". Shorten these sections or approve timing correction. Audio retained."))
    return placements


def plan_paragraphs(rows, speech_paths, duration_seconds, *, max_tempo=MAX_TEMPO, measure=None):
    """Find the least global moderate tempo that fits all anchored paragraphs."""
    if (not isinstance(duration_seconds, (int, float)) or isinstance(duration_seconds, bool)
            or not math.isfinite(duration_seconds) or duration_seconds <= 0
            or len(rows) != len(speech_paths) or not rows):
        raise ProjectError("timing_unavailable", 422)
    durations = [_frames(path)[0] for path in speech_paths]
    total_frames = round(duration_seconds * RATE)
    placements, fits = _schedule(rows, durations, total_frames, 1.0)
    selected_tempo = 1.0
    if "director_anchor" in rows[0]:
        placements = _director_schedule(rows, durations, total_frames, max_tempo, measure)
        selected_tempo = max(p["tempo"] for p in placements)
    elif not fits:
        _, possible = _schedule(rows, durations, total_frames, max_tempo)
        if not possible:
            last = placements[-1]
            overflow = last["start"] + last["frames"] - total_frames
            from video_alignment import TimingFitError
            raise TimingFitError({
                "code": "audio_first_timing_overflow", "paragraph": last["row"]["id"],
                "source_start_ms": last["row"]["start_ms"], "source_end_ms": last["row"]["end_ms"],
                "generated_ms": round(last["input_frames"] * 1000 / RATE, 3),
                "video_duration_ms": round(duration_seconds * 1000, 3),
                "available_ms": round(max(0, total_frames - last["start"]) * 1000 / RATE, 3),
                "unrecoverable_ms_at_max_tempo": round(overflow * 1000 / RATE, 3),
                "max_tempo": max_tempo,
                "message": "Natural narration cannot fit the video within the 1.08 tempo limit. The saved natural audio is intact; review timing or extend a suitable static section."},
                "timing_mismatch") from None
        low, high = 1.0, max_tempo
        for _ in range(28):
            middle = (low + high) / 2
            _, possible = _schedule(rows, durations, total_frames, middle)
            if possible:
                high = middle
            else:
                low = middle
        selected_tempo = high
        placements, fits = _schedule(rows, durations, total_frames, selected_tempo)
    diagnostics = []
    for placement in placements:
        row = placement["row"]
        diagnostics.append({"paragraph_id": row["id"], "sentence_ids": row.get("cue_ids") or [row["id"]],
            "source_start_ms": row["start_ms"], "source_end_ms": row["end_ms"],
            "start_ms": round(placement["start"] * 1000 / RATE),
            "end_ms": round((placement["start"] + placement["frames"]) * 1000 / RATE),
            "natural_ms": round(placement["input_frames"] * 1000 / RATE),
            "synchronized_ms": round(placement["frames"] * 1000 / RATE),
            "tempo": placement["tempo"],
            "start_shift_ms": round((placement["start"] - placement["source_start"]) * 1000 / RATE)})
    return placements, diagnostics, selected_tempo


def write_natural(media, speech_paths, output, check, *, pause_ms=250):
    """Persist complete, unretimed paragraph TTS with natural paragraph pauses."""
    if not speech_paths:
        raise ProjectError("no_speech", 422)
    first_frames, rate, channels = _frames(speech_paths[0])
    del first_frames
    with wave.open(str(output), "wb") as destination:
        destination.setparams((channels, 2, rate, 0, "NONE", "not compressed"))
        pause = max(0, round(rate * pause_ms / 1000))
        silence = b"\0\0" * channels
        for index, path in enumerate(speech_paths):
            check()
            with wave.open(str(path), "rb") as source:
                if source.getparams()[:3] != destination.getparams()[:3]:
                    raise ProjectError("output_unavailable", 422)
                while chunk := source.readframes(rate):
                    check()
                    destination.writeframesraw(chunk)
            if index + 1 < len(speech_paths):
                destination.writeframesraw(silence * pause)


def write_synchronized(media, speech_paths, rows, duration_seconds, output, check, report, *, diagnostics=None):
    """Place complete natural paragraphs on the source clock with a measured global plan."""
    from pathlib import Path
    from tempfile import TemporaryDirectory
    total_frames = round(duration_seconds * RATE)
    adjusted = []

    def measure(index, speed, frames=None, available=None, limit=None):
        check()
        path = speech_paths[index]
        if frames is not None and frames > available and not rows[index].get("protected_plan"):
            compact = scratch / f"pause-{index}.wav"
            removed = _shorten_quiet_pauses(path, compact, frames - available, check)
            if removed:
                path = compact
                frames -= removed
                speed = 1 if frames <= available else min(limit, frames / max(1, available - RATE // 25))
        target = scratch / f"paragraph-{index:04d}.wav"
        filters = "" if speed == 1 else f"atempo={speed:.9f},"
        media.render(["-i", path, "-af", filters + "alimiter=limit=0.95:level=0:latency=1",
                      "-ac", "1", "-ar", str(RATE), "-c:a", "pcm_s16le", target], check)
        adjusted.append(target)
        report((index + 1) / len(speech_paths))
        return _frames(target)[0], speed

    with TemporaryDirectory(dir=output.parent) as folder:
        scratch = Path(folder)
        if any(row.get("prefer_revision") for row in rows):
            plan_paragraphs(rows, speech_paths, duration_seconds, max_tempo=1.0)
        if rows and "start_sample" in rows[0]:
            placements,details,tempo=[],[],1
            for row,path in zip(rows,speech_paths,strict=True):
                count,rate,channels=_frames(path)
                start=row["start_sample"]
                if count!=row["frames"] or rate!=RATE or channels!=1 or start+count>total_frames:
                    raise ProjectError("timing_mismatch",422)
                placements.append(dict(start=start,frames=count))
                adjusted.append(path)
                source_start=row["director_anchor"]["timestamp_ms"]
                details.append(dict(paragraph_id=row["id"],sentence_ids=[row["id"]],start_ms=round(start/48),
                    source_start_ms=source_start,start_shift_ms=round(start/48)-source_start,
                    source_end_ms=source_start+round(1000*row["available_duration"]),
                    start_sample=start,end_sample=start+count,natural_ms=round(count/48),synchronized_ms=round(count/48),
                    speed_percent=row["speed_percent"],variant=row.get("variant","preferred"),tempo=1))
        else:
            placements, details, tempo = plan_paragraphs(rows, speech_paths, duration_seconds, measure=measure)
        if not adjusted:
            for index, placement in enumerate(placements):
                measure(index, placement["tempo"])
        cursor = 0
        with wave.open(str(output), "wb") as destination:
            destination.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
            for placement, path, detail in zip(placements, adjusted, details):
                start = placement["start"]
                if start < cursor:
                    raise ProjectError("timing_overlap", 422)
                silence = start - cursor
                while silence:
                    check()
                    count = min(silence, RATE)
                    destination.writeframesraw(b"\0\0" * count)
                    silence -= count
                with wave.open(str(path), "rb") as source:
                    frames = source.getnframes()
                    if frames > placement["frames"] + RATE // 100:
                        raise ProjectError("timing_mismatch", 422)
                    while chunk := source.readframes(RATE):
                        check()
                        destination.writeframesraw(chunk)
                    cursor = start + frames
                detail["end_ms"] = round(cursor * 1000 / RATE)
            silence = total_frames - cursor
            if silence < 0:
                raise ProjectError("timing_mismatch", 422)
            while silence:
                check()
                count = min(silence, RATE)
                destination.writeframesraw(b"\0\0" * count)
                silence -= count
    if diagnostics is not None:
        diagnostics.extend(details)
    return {"paragraphs": len(rows), "selected_tempo": tempo,
            "natural_audio_seconds": round(sum(item["natural_ms"] for item in details) / 1000, 3),
            "synchronized_audio_seconds": round(duration_seconds, 3), "rows": details}
