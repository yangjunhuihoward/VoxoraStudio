"""Fit a single narration track to a fixed video timeline."""

import array
import math
import wave

from database import ProjectError

RATE = 48000
MAX_TEMPO = 1.20
MAX_SHIFT_MS = 250
MAX_CONTINUOUS_DRIFT_MS = 5000


class TimingFitError(ProjectError):
    def __init__(self, diagnostic, code="timing_mismatch"):
        self.diagnostic = diagnostic
        super().__init__(code, 422)


def finite_ms(value):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and math.isfinite(value))


def safe_ms(value):
    return round(value, 3) if finite_ms(value) else None


def timed_windows(segments, duration):
    windows = []
    if not finite_ms(duration) or duration <= 0:
        raise TimingFitError({"code": "invalid_video_duration", "video_duration_ms": None,
                              "message": "The source video duration is missing or invalid."}, "timing_unavailable")
    ceiling = round(duration * 1000)
    for index, item in enumerate(segments):
        start, end = item.get("start_ms"), item.get("end_ms")
        cue = index + 1
        sentence_id = str(item.get("id")) if item.get("id") is not None else None
        diagnostic = {"cue": cue, "sentence_id": sentence_id, "source_start_ms": safe_ms(start),
                      "source_end_ms": safe_ms(end), "video_duration_ms": safe_ms(ceiling)}
        if end is None:
            raise TimingFitError(diagnostic | {"code": "missing_end_timestamp", "field": "end_ms",
                "message": f"Sentence {cue} is missing its end time. Restore the sentence timing and retry."},
                "timing_unavailable")
        if start is None:
            raise TimingFitError(diagnostic | {"code": "missing_start_timestamp", "field": "start_ms",
                "message": f"Sentence {cue} is missing its start time. Restore the sentence timing and retry."},
                "timing_unavailable")
        text = item.get("text")
        if (not finite_ms(start) or not finite_ms(end) or not isinstance(text, str) or not text.strip()
                or not 0 <= start < end <= ceiling):
            raise TimingFitError(diagnostic | {"code": "invalid_sentence_timestamp",
                "message": f"Sentence {cue} has an invalid time range. Check its start and end times against the video."},
                "timing_unavailable")
        if windows and start < windows[-1][0]:
            raise TimingFitError(diagnostic | {"code": "unordered_sentence_timestamp",
                "message": f"Sentence {cue} starts before the previous sentence. Correct the transcript order or timing."},
                "timing_overlap")
        windows.append((start, end))
    if not windows:
        raise TimingFitError({"code": "no_timed_sentences", "video_duration_ms": safe_ms(ceiling),
            "message": "No timed narration sentences are available to synchronize."}, "timing_unavailable")
    return windows


def prepare_speech(media, source, work, check, *, deep_edges=False):
    """Remove only near-silent edge samples while retaining a 40 ms phoneme guard."""
    pcm, output = work.with_suffix(".pcm.wav"), work.with_suffix(".wav")
    media.extract(source, pcm, check, rate=48000)
    with wave.open(str(pcm), "rb") as stream:
        total = stream.getnframes()
        cap = min(28800 if deep_edges else 9600, total // 4)
        head = array.array("h", stream.readframes(cap))
        stream.setpos(total - cap)
        tail = array.array("h", stream.readframes(cap))
        edge = lambda values: next((i for i, sample in enumerate(values) if abs(sample) > 32), cap)
        left, right = max(0, edge(head) - 1920), max(0, edge(reversed(tail)) - 1920)
        stream.setpos(left)
        remaining = total - left - right
        audible = False
        with wave.open(str(output), "wb") as joined:
            joined.setparams(stream.getparams())
            while remaining:
                check()
                count = min(remaining, 48000)
                data = stream.readframes(count)
                if len(data) != count * 2:
                    raise ProjectError("output_unavailable")
                if not audible:
                    audible = any(abs(sample) > 32 for sample in array.array("h", data))
                joined.writeframes(data)
                remaining -= count
        if not audible:
            raise ProjectError("output_unavailable")
    pcm.unlink()
    return output


def timestamp(ms):
    seconds, fraction = divmod(ms, 1000)
    return f"{seconds // 3600:02d}:{seconds // 60 % 60:02d}:{seconds % 60:02d},{fraction:03d}"


def write_narration(media, prepared, windows, duration, narration, check, report, diagnostics):
    """Use measured PCM frame counts for both placement and collision checks."""
    total = round(duration * RATE)
    frames_per_ms = RATE // 1000
    cursor = 0
    with wave.open(str(narration), "wb") as joined:
        joined.setparams((1, 2, RATE, 0, "NONE", "not compressed"))

        def silence(frames):
            while frames:
                check()
                count = min(frames, RATE)
                joined.writeframesraw(b"\0\0" * count)
                frames -= count

        for index, (part, (start_ms, end_ms)) in enumerate(zip(prepared, windows)):
            check()
            next_start = windows[index + 1][0] if index + 1 < len(windows) else round(duration * 1000)
            start = max(start_ms * frames_per_ms, cursor)
            primary_end = min(total, min(next_start, end_ms + min(MAX_SHIFT_MS, max(0, next_start - end_ms - 80))) * frames_per_ms)
            latest_end = min(total, (min(end_ms, next_start) + MAX_SHIFT_MS) * frames_per_ms)
            with wave.open(str(part), "rb") as source:
                generated = source.getnframes()
            entry = {"cue": index + 1, "source_start_ms": start_ms, "source_end_ms": end_ms,
                     "generated_ms": round(generated / frames_per_ms, 3),
                     "start_ms": round(start / frames_per_ms, 3), "latest_end_ms": round(latest_end / frames_per_ms, 3),
                     "next_source_start_ms": next_start}
            available = latest_end - start
            if (start - start_ms * frames_per_ms > MAX_SHIFT_MS * frames_per_ms or available <= 0
                    or generated / MAX_TEMPO > available):
                raise TimingFitError(entry)
            preferred = max(primary_end - start, 0)
            # Prefer normal speed for short spill and use bounded tempo change only to fit measured speech.
            if generated <= min(available, preferred + 20 * frames_per_ms):
                speed = 1.0
            elif preferred and generated / preferred <= MAX_TEMPO:
                speed = max(1.0, generated / preferred)
            else:
                speed = max(1.0, generated / available)
            normalized = part.with_suffix(".normalized.wav")
            while True:
                filters = "alimiter=limit=0.95:level=0:latency=1"
                if speed > 1:
                    # Feed a short silent tail to the tempo filter so it drains the last speech samples.
                    filters = f"apad=pad_dur=0.06,atempo={speed:.8f}," + filters
                media.render(["-i", part, "-af", filters, "-c:a", "pcm_s16le", normalized], check)
                with wave.open(str(normalized), "rb") as samples:
                    count = samples.getnframes()
                    if speed > 1 and count:
                        tail = min(count, 60 * frames_per_ms)
                        samples.setpos(count - tail)
                        values = array.array("h", samples.readframes(tail))
                        quiet = next((i for i, sample in enumerate(reversed(values)) if abs(sample) > 32), tail)
                        count -= max(0, quiet - 15 * frames_per_ms)
                    if 0 < count <= available:
                        samples.rewind()
                        silence(start - cursor)
                        remaining = count
                        while remaining:
                            check()
                            data = samples.readframes(min(remaining, RATE))
                            if not data:
                                raise ProjectError("output_unavailable")
                            joined.writeframesraw(data)
                            remaining -= len(data) // 2
                        break
                if count <= 0:
                    raise ProjectError("output_unavailable")
                if speed >= MAX_TEMPO:
                    raise TimingFitError(entry | {"tempo": speed, "prepared_ms": round(count / frames_per_ms, 3)})
                normalized.unlink()
                speed = min(MAX_TEMPO, max(speed + .01, speed * (count + frames_per_ms) / available))
            normalized.unlink()
            part.unlink()
            cursor = start + count
            diagnostics.append(entry | {"end_ms": round(cursor / frames_per_ms, 3), "tempo": round(speed, 4)})
            report((index + 1) / len(prepared))
        silence(total - cursor)


def write_sentence_narration(media, prepared, windows, duration, narration, check, report, diagnostics,
                             sentence_ids=None):
    """Fit complete sentence audio on one continuous track, re-anchoring to source pauses."""
    if not finite_ms(duration) or duration <= 0 or len(prepared) != len(windows) or not prepared:
        raise TimingFitError({"code": "invalid_timeline_input", "video_duration_ms": safe_ms(duration * 1000)
            if finite_ms(duration) else None,
            "message": "The video duration or sentence audio list is invalid. Keep the saved narration and retry."},
            "timing_unavailable")
    total = round(duration * RATE)
    frames_per_ms = RATE // 1000
    ceiling_ms = round(duration * 1000)
    for index, bounds in enumerate(windows):
        start_ms, end_ms = bounds if isinstance(bounds, (tuple, list)) and len(bounds) == 2 else (None, None)
        cue = index + 1
        if (not finite_ms(start_ms) or not finite_ms(end_ms) or not 0 <= start_ms < end_ms <= ceiling_ms):
            raise TimingFitError({"cue": cue, "sentence_id": sentence_ids[index] if sentence_ids and index < len(sentence_ids) else None,
                "source_start_ms": safe_ms(start_ms), "source_end_ms": safe_ms(end_ms),
                "video_duration_ms": ceiling_ms, "code": "invalid_sentence_timestamp",
                "message": f"Sentence {cue} has a missing or invalid time range. Check its start and end times against the video."},
                "timing_unavailable")
    cursor = 0
    placements = []

    for index, (part, (start_ms, end_ms)) in enumerate(zip(prepared, windows)):
            check()
            source_start = start_ms * frames_per_ms
            next_start = windows[index + 1][0] * frames_per_ms if index + 1 < len(windows) else total
            source_gap = max(0, start_ms - windows[index - 1][1]) * frames_per_ms if index else 0
            # Treat source timestamps as preferred starts on a continuous narration
            # clock. If a sentence runs long, carry only the collision forward, retain
            # a short version of the source pause, and snap back to later source starts
            # whenever the timeline has caught up. This prevents overlaps without
            # stretching speech aggressively or accumulating drift across empty gaps.
            start = max(source_start, cursor + min(source_gap, 120 * frames_per_ms))
            start_shift_ms = round((start - source_start) / frames_per_ms, 3)
            with wave.open(str(part), "rb") as source:
                generated = source.getnframes()
            if generated <= 0 or start_ms >= end_ms:
                raise TimingFitError({"cue": index + 1,
                    "sentence_id": sentence_ids[index] if sentence_ids and index < len(sentence_ids) else None,
                    "source_start_ms": safe_ms(start_ms), "source_end_ms": safe_ms(end_ms),
                    "video_duration_ms": ceiling_ms, "generated_ms": 0,
                    "code": "empty_sentence_audio",
                    "message": f"Sentence {index + 1} has no valid generated speech. Its saved checkpoint was not accepted."})
            original_ms = end_ms - start_ms
            generated_ms = generated / frames_per_ms
            tts_generated_ms = generated_ms
            tempo = 1.0
            if abs(generated_ms - original_ms) > 500:
                target = original_ms * frames_per_ms
                capacity = next_start - start
                if generated <= target:
                    # Keep naturally shorter speech and preserve the remaining source-clock silence.
                    pass
                elif generated <= capacity:
                    # Natural speech fits in the real inter-sentence gap; keep it unaltered.
                    pass
                elif capacity > 0:
                    # Keep the absolute start and allow only enough modest tempo change to
                    # meet the requested +/-500 ms duration envelope. The following source
                    # timestamp remains a hard ceiling when a modest adjustment can fit it.
                    duration_ceiling = min(capacity, target + 500 * frames_per_ms)
                    required_tempo = generated / duration_ceiling if duration_ceiling > 0 else float("inf")
                    if .95 <= required_tempo <= 1.05:
                        tempo = required_tempo
                    # Larger mismatches keep the complete natural sentence and move
                    # later speech forward on the continuous timeline below.
            normalized = part.with_suffix(".sentence.wav")
            if tempo > 1:
                # FFmpeg's atempo output is frame-rounded; refine against measured PCM so
                # the rendered sentence truly fits its source-clock gap.
                fit_limit = min(next_start - start,
                                (end_ms - start_ms + 500) * frames_per_ms)
                for _ in range(6):
                    # MediaTools intentionally invokes FFmpeg with -n. A prior
                    # refinement pass owns this temporary output, so remove it
                    # before retrying instead of making FFmpeg fail on overwrite.
                    normalized.unlink(missing_ok=True)
                    media.render(["-i", part, "-af", f"atempo={tempo:.8f},alimiter=limit=0.95:level=0:latency=1",
                                  "-c:a", "pcm_s16le", normalized], check)
                    with wave.open(str(normalized), "rb") as source:
                        generated = source.getnframes()
                    if generated <= fit_limit:
                        break
                    tempo = min(1.05, tempo * generated / fit_limit)
            else:
                normalized = part
            adjusted_error = generated / frames_per_ms - original_ms
            cursor = start + generated
            diagnostics.append({"sentence": index + 1,
                                "sentence_id": sentence_ids[index] if sentence_ids else f"sentence-{index + 1:04d}",
                                "source_start_ms": start_ms,
                                "source_end_ms": end_ms, "original_ms": original_ms,
                                "prepared_ms": round(tts_generated_ms, 3),
                                "generated_ms": round(generated / frames_per_ms, 3),
                                "duration_error_ms": round(adjusted_error, 3),
                                "tempo": round(tempo, 5), "absolute_start_ms": round(start / frames_per_ms, 3),
                                "start_shift_ms": start_shift_ms, "cumulative_drift_ms": start_shift_ms,
                                "timing_review_required": start_shift_ms > MAX_CONTINUOUS_DRIFT_MS,
                                "source_gap_ms": round(source_gap / frames_per_ms, 3)})
            placements.append({"path": normalized, "start": start, "frames": generated, "source_start": source_start})
            report((index + 1) / len(prepared))

    # First pass follows the original source clock, carrying overlaps forward. If the
    # final utterance would exceed the video, recover time from inter-sentence silence
    # across the track (down to a short intelligibility guard) before considering failure.
    cursor = placements[-1]["start"] + placements[-1]["frames"] if placements else 0
    overflow = max(0, cursor - total)
    minimum_gap = 50 * frames_per_ms
    for index in range(1, len(placements)):
        if not overflow:
            break
        previous, current = placements[index - 1], placements[index]
        gap = current["start"] - (previous["start"] + previous["frames"])
        reducible = max(0, gap - minimum_gap)
        shift = min(overflow, reducible)
        if shift:
            for item in placements[index:]:
                item["start"] -= shift
            overflow -= shift
    if overflow and placements:
        leading = placements[0]["start"]
        shift = min(overflow, leading)
        for item in placements:
            item["start"] -= shift
        overflow -= shift
    if overflow:
        last = placements[-1]
        cue = len(placements)
        source_start, source_end = windows[-1]
        scheduled_start = last["start"] / frames_per_ms
        remaining_ms = total / frames_per_ms - scheduled_start
        raise TimingFitError({"cue": cue, "sentence": cue,
                              "sentence_id": sentence_ids[-1] if sentence_ids else f"sentence-{cue:04d}",
                              "code": "video_tail_overflow",
                              "source_start_ms": source_start, "source_end_ms": source_end,
                              "source_remaining_ms": round(total / frames_per_ms - source_start, 3),
                              "scheduled_start_ms": round(scheduled_start, 3),
                              "generated_ms": round(last["frames"] / frames_per_ms, 3),
                              "video_duration_ms": round(total / frames_per_ms, 3),
                              "remaining_ms": round(remaining_ms, 3),
                              "unrecoverable_ms": round(overflow / frames_per_ms, 3),
                              "message": (f"Earlier sentence placement leaves {remaining_ms / 1000:.3f} seconds "
                                          f"for the final sentence, which requires "
                                          f"{last['frames'] / RATE:.3f} seconds. After reclaiming available "
                                          f"pauses, narration still exceeds the video by "
                                          f"{overflow / RATE:.3f} seconds. No speech was truncated.")})

    for index, (placement, row) in enumerate(zip(placements, diagnostics)):
        if index and placement["start"] < placements[index - 1]["start"] + placements[index - 1]["frames"]:
            raise TimingFitError({"sentence": index + 1, "code": "overlap"})
        row["absolute_start_ms"] = round(placement["start"] / frames_per_ms, 3)
        row["start_shift_ms"] = round((placement["start"] - placement["source_start"]) / frames_per_ms, 3)
        row["cumulative_drift_ms"] = row["start_shift_ms"]
        row["timing_review_required"] = row["start_shift_ms"] > MAX_CONTINUOUS_DRIFT_MS
        row["end_ms"] = round((placement["start"] + placement["frames"]) / frames_per_ms, 3)

    def silence(joined, frames):
        while frames:
            check()
            count = min(frames, RATE)
            joined.writeframesraw(b"\0\0" * count)
            frames -= count

    cursor = 0
    with wave.open(str(narration), "wb") as joined:
        joined.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        for placement in placements:
            silence(joined, placement["start"] - cursor)
            with wave.open(str(placement["path"]), "rb") as source:
                remaining = source.getnframes()
                while remaining:
                    check()
                    data = source.readframes(min(remaining, RATE))
                    if not data:
                        raise ProjectError("output_unavailable")
                    joined.writeframesraw(data)
                    remaining -= len(data) // 2
            cursor = placement["start"] + placement["frames"]
        silence(joined, total - cursor)
    for placement, part in zip(placements, prepared):
        if placement["path"] != part:
            placement["path"].unlink(missing_ok=True)


def subtitle_text(cues):
    return "\n\n".join(
        f"{i}\n{timestamp(start)} --> {timestamp(end)}\n{text}"
        for i, (start, end, text) in enumerate(cues, 1)) + "\n"


def subtitle_track(cues):
    """Represent simultaneous source cues as multiline text for a single MP4 subtitle track."""
    events = {}
    for index, (start, end, _) in enumerate(cues):
        events.setdefault(start, []).append((index, True))
        events.setdefault(end, []).append((index, False))
    active, previous = set(), None
    for timestamp_ms, changes in sorted(events.items()):
        if active:
            yield previous, timestamp_ms, "\n".join(cues[index][2] for index in sorted(active))
        for index, starting in changes:
            if starting:
                active.add(index)
            else:
                active.remove(index)
        previous = timestamp_ms


def tutorial_narration(media, prepared, segments, screen, duration, narration, check, report, diagnostics):
    from tutorial_video import fit_sections

    rows = []
    for path, row in zip(prepared, segments):
        with wave.open(str(path), "rb") as audio:
            rows.append({"cue": row["first_cue"], "paragraph_id": row.get("id"),
                         "section_id": row.get("id"), "source_start_ms": row["start_ms"], "source_end_ms": row["end_ms"],
                         "generated_ms": round(audio.getnframes() / 48, 3)})
    holds = fit_sections(rows, screen["anchors"], screen["static"], round(duration * 1000))
    total = round(duration * RATE) + sum(ms * 48 for _, ms in holds)
    cursor = 0
    with wave.open(str(narration), "wb") as output:
        output.setparams((1, 2, RATE, 0, "NONE", "not compressed"))

        def silence(frames):
            while frames > 0:
                check()
                chunk = min(RATE, frames)
                output.writeframesraw(b"\0\0" * chunk)
                frames -= chunk

        for index, (row, path) in enumerate(zip(rows, prepared)):
            start = row["start_ms"] * 48
            if start < cursor:
                raise TimingFitError(row)
            silence(start - cursor)
            normalized = path.with_suffix(".paced.wav")
            speed = row["tempo"]
            filters = "alimiter=limit=0.95:level=0:latency=1"
            if speed > 1:
                filters = f"apad=pad_dur=0.025,atempo={speed:.8f}," + filters
            media.render(["-i", path, "-af", filters, "-c:a", "pcm_s16le", normalized], check)
            with wave.open(str(normalized), "rb") as audio:
                cursor = start + audio.getnframes()
                following = rows[index + 1]["start_ms"] * 48 if index + 1 < len(rows) else total
                if cursor > following:
                    raise TimingFitError(row | {"end_ms": round(cursor / 48, 3), "latest_end_ms": following / 48})
                while data := audio.readframes(RATE):
                    check()
                    output.writeframesraw(data)
            row["end_ms"] = math.ceil(cursor / 48)
            diagnostics.append(row)
            normalized.unlink()
            path.unlink()
            report((index + 1) / len(prepared))
        silence(total - cursor)
    cues = [(row["start_ms"], row["end_ms"], cue["text"]) for row, cue in zip(rows, segments)]
    return cues, holds


def extended_video(duration, holds):
    end_ms = round(duration * 1000)
    cuts = holds if holds[-1][0] == end_ms else [*holds, (end_ms, 0)]
    chains = []
    if len(cuts) > 1:
        chains.append(f"[0:V:0]split={len(cuts)}" + "".join(f"[input{i}]" for i in range(len(cuts))))
    beginning = 0
    for i, (end, hold) in enumerate(cuts):
        source = f"[input{i}]" if len(cuts) > 1 else "[0:V:0]"
        chain = source + f"trim=start={beginning / 1000:.3f}:end={end / 1000:.3f},setpts=PTS-STARTPTS"
        if hold:
            chain += f",tpad=stop_mode=clone:stop_duration={hold / 1000:.3f}"
        chains.append(chain + (f"[part{i}]" if len(cuts) > 1 else "[video]"))
        beginning = end
    if len(cuts) > 1:
        chains.append("".join(f"[part{i}]" for i in range(len(cuts))) + f"concat=n={len(cuts)}:v=1:a=0[video]")
    return ";".join(chains)


def compose(media, source, speech, segments, output, check, report, *, subtitles=False, diagnostics=None,
            screen=None, details=None, stage=lambda _: None, timeline=None, absolute_sentences=False,
            audio_first=False, preserve_audio=None):
    details = details or media.inspect_video(source, check)
    windows = timed_windows(segments, details["duration"])
    if len(windows) != len(speech):
        raise ProjectError("output_unavailable")
    directory = output.parent
    stage("synchronizing_audio")
    prepared = [prepare_speech(media, item, directory / f"ready-{i}", check,
                               deep_edges=bool(segments[i].get("measured_approval"))) for i,item in enumerate(speech)]
    if segments and segments[0].get("measured_approval"):
        from hashlib import sha256
        if any(sha256(path.read_bytes()).hexdigest() != row["audio_sha256"]
               for path,row in zip(prepared,segments,strict=True)):
            raise ProjectError("output_unavailable")
    narration = directory / ("SynchronizedNarration.wav" if audio_first else "aligned.wav")
    diagnostics = diagnostics if diagnostics is not None else []
    holds = []
    if screen and screen["tutorial"] and not absolute_sentences:
        cues, holds = tutorial_narration(media, prepared, segments, screen, details["duration"], narration, check, report, diagnostics)
        if timeline is not None:
            timeline.update(anchors_ms=screen["anchors"], holds_ms=holds,
                            input_duration_ms=round(details["duration"] * 1000),
                            output_duration_ms=round(details["duration"] * 1000) + sum(hold for _, hold in holds))
    elif audio_first:
        from audio_first_video import write_synchronized
        audio_plan = write_synchronized(media, prepared, segments, details["duration"], narration,
                                        check, report, diagnostics=diagnostics)
        if timeline is not None:
            timeline["audio_first"] = audio_plan
        cues = [(round(row["start_ms"]), max(round(row["start_ms"]) + 1, round(row["end_ms"])),
                 " ".join(item["text"].split())) for item, row in zip(segments, diagnostics[-len(segments):])]
    else:
        if absolute_sentences:
            diagnostic_offset = len(diagnostics)
            write_sentence_narration(media, prepared, windows, details["duration"], narration, check, report,
                                     diagnostics, [item["id"] for item in segments])
            final_cues = diagnostics[diagnostic_offset:]
            cues = [(round(row["absolute_start_ms"]),
                     max(round(row["absolute_start_ms"]) + 1, round(row["end_ms"])),
                     " ".join(item["text"].split()))
                    for item, row in zip(segments, final_cues)]
        else:
            write_narration(media, prepared, windows, details["duration"], narration, check, report, diagnostics)
            cues = [(start, end, " ".join(item["text"].split())) for item, (start, end) in zip(segments, windows)]
    if preserve_audio:
        preserve_audio(narration)
    args = ["-i", source, "-i", narration]
    subtitle_options = []
    if audio_first and segments and "director_anchor" in segments[0]:
        from narration_text import reading_cues
        cues = list(reading_cues(cues))
    if segments and "start_sample" in segments[0]:
        if (not cues or any(not text.strip() or not 0<=a<b<=round(details["duration"]*1000) for a,b,text in cues)
                or any(x[1]>y[0] for x,y in zip(cues,cues[1:]))):
            raise ProjectError("invalid_timing_plan",422)
    captions = subtitle_text(cues)
    if subtitles:
        file = directory / "captions.srt"
        file.write_text(subtitle_text(subtitle_track(cues)), encoding="utf-8")
        args += ["-i", file]
        subtitle_options = ["-map", "2:s:0", "-c:s", "mov_text"]
    video_options = ["-c:v", "copy"] if details["codec_name"] in ("h264", "hevc", "av1", "mpeg4") else []
    video_stream = "0:V:0"
    if holds:
        args += ["-filter_complex", extended_video(details["duration"], holds)]
        video_stream = "[video]"
        video_options = ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p"]
    elif not video_options:
        video_options = ["-c:v", "libx264", "-preset", "fast", "-pix_fmt", "yuv420p",
                         "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0"]
    stage("assembling_video")
    media.render([*args, "-map", video_stream, "-map", "1:a:0", "-map_metadata", "-1", "-map_chapters", "-1",
                  *video_options, "-c:a", "aac", "-b:a", "96k", *subtitle_options, "-movflags", "+faststart", output], check)
    stage("verifying_output")
    finished = media.inspect_video(output, check)
    if (not finished["audio"] or finished["subtitles"] != subtitles
            or abs(details["duration"] + sum(hold for _, hold in holds) / 1000 - finished["duration"]) > max(.12, .05 * len(holds))
            or abs(details["width"] - finished["width"]) > 1 or abs(details["height"] - finished["height"]) > 1):
        raise ProjectError("invalid_video", 422)
    return captions
