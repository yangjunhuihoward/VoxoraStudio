"""Identify persistent screen changes and group timed narration for a static tutorial."""

import math


WIDTH, HEIGHT, FPS = 192, 108, 2
FRAME_BYTES = WIDTH * HEIGHT


def screen_changes(media, source, directory, duration, check):
    if not 30 <= duration <= 3600:
        return {"tutorial": False, "anchors": [], "static": []}
    raw = directory / "screen-samples.gray"
    media.render(["-i", source, "-map", "0:V:0", "-an", "-sn", "-vf",
                  f"fps={FPS},scale={WIDTH}:{HEIGHT}:flags=area,format=gray", "-f", "rawvideo", raw], check)
    with raw.open("rb") as samples:
        return detect_screen(samples, check)


def tile_changes(before, after):
    """Ignore isolated moving pixels, but retain changes in a compact terminal region."""
    changed = 0
    for row in range(0, HEIGHT, 12):
        for col in range(0, WIDTH, 12):
            material = 0
            for y in range(row, row + 12, 2):
                position = y * WIDTH
                for x in range(col, col + 12, 2):
                    material += abs(before[position + x] - after[position + x]) >= 24
            changed += material >= 5
    return changed


def detect_screen(samples, check):
    first = samples.read(FRAME_BYTES)
    before, candidate = first, samples.read(FRAME_BYTES)
    index, static, anchors, subtle, detail = 1, [], [], [], 0
    static_start = 0
    while len(candidate) == FRAME_BYTES:
        check()
        following = samples.read(FRAME_BYTES)
        delta = tile_changes(before, candidate)
        if index % 8 == 1:
            # Flat slides or synthetic test cards alone do not establish a screen recording.
            detail += sum(abs(candidate[i] - candidate[i + 2]) >= 32 for i in range(0, FRAME_BYTES - 2, 4)) >= 80
        if delta >= 2:
            boundary = index * 500
            if len(following) == FRAME_BYTES and tile_changes(candidate, following) <= 1 and tile_changes(before, following) >= 2:
                priority = anchors if delta >= 10 else subtle
                if not priority or boundary - priority[-1] >= 1500:
                    priority.append(boundary)
            if boundary - static_start >= 1500:
                static.append([static_start, boundary - 500])
            static_start = boundary
        before, candidate = candidate, following
        index += 1
    if index * 500 - static_start >= 1500:
        static.append([static_start, (index - 1) * 500])
    still = sum(end - start for start, end in static) / max(1, index * 500)
    screen = bool(anchors) and still >= .55 and detail >= max(2, index // 40)
    return {"tutorial": screen, "anchors": anchors if screen else [], "subtle": subtle if screen else [],
            "static": static if screen else []}


def instructional_anchors(segments, screen):
    # An isolated change during continuous speech can be a pointer, typing, or animation.
    # A persistent region change during a speech pause provides a useful extra anchor.
    pauses = [(left["end_ms"], right["start_ms"]) for left, right in zip(segments, segments[1:])
              if right["start_ms"] - left["end_ms"] >= 450]
    return sorted(set(screen["anchors"]) | {
        hit for hit in screen.get("subtle", []) if any(start + 100 <= hit <= end - 100 for start, end in pauses)
    })


def paragraphs(segments, anchors, language, *, max_chars=None):
    """Preserve order and exact cue text, joining only neighboring speech on the same screen."""
    limit = max_chars or (145 if language.lower().startswith(("zh", "chinese", "mandarin")) else 280)
    result = []
    for index, cue in enumerate(segments):
        row = {"id": str(cue.get("id") or f"paragraph-{index + 1:04d}"),
               "text": cue["text"].strip(), "start_ms": cue["start_ms"], "end_ms": cue["end_ms"],
               "first_cue": index + 1}
        if result:
            prior = result[-1]
            gap = row["start_ms"] - prior["end_ms"]
            if (-200 <= gap <= 800 and row["end_ms"] - prior["start_ms"] <= 19000
                    and len(prior["text"]) + len(row["text"]) + 1 <= limit
                    and not any(prior["start_ms"] < hit <= row["start_ms"] + 250 for hit in anchors)):
                prior["text"] += " " + row["text"]
                prior["end_ms"] = max(prior["end_ms"], row["end_ms"])
                continue
        result.append(row)
    return result


def fit_sections(rows, anchors, static, duration):
    """Use natural duration first, coordinating starts within each visual section."""
    from video_alignment import TimingFitError

    groups = []
    left = 0
    for right in [*anchors, duration]:
        selected = [row for row in rows if left <= row["source_start_ms"] < right]
        if selected:
            groups.append((left, right, selected))
        left = right

    offset = previous_end = 0
    holds = []
    for group, (left, right, selected) in enumerate(groups):
        start_next = groups[group + 1][2][0]["source_start_ms"] if group + 1 < len(groups) else duration
        # Keep source narration that already spans a sampled change on its original clock.
        if selected[-1]["source_end_ms"] > right:
            right = min(start_next, selected[-1]["source_end_ms"] + 250)
        first = min(right, max(left, previous_end - offset, selected[0]["source_start_ms"] - 600))
        gap = 75
        voiced = sum(row["generated_ms"] for row in selected)
        pauses = gap * (len(selected) - 1)
        shortage = voiced + pauses - (right - first)
        speed = 1.0
        if shortage > 0:
            speed = min(1.08, max(1.0, (voiced + len(selected) * 55) / max(1, right - first - pauses)))
        lengths = [math.ceil(row["generated_ms"] / speed) + (55 if speed > 1 else 0) for row in selected]
        required = sum(lengths) + pauses
        hold = max(0, required - (right - first))
        if hold:
            # Extend only at the end of a verified static span. A nearby transition
            # keeps its original visual order and shifts by the same amount as narration.
            freeze = next((right for start, end in static if start <= right - 1000 and end >= right - 550), None)
            if freeze is None:
                freeze = max((min(right, end) for start, end in static
                              if max(first, start) + 1000 <= min(right, end) and min(right, end) >= right - 3000), default=None)
            if (freeze is None or len(holds) >= 120 or hold > min(6000, max(1800, int((right - left) * .25)))
                    or offset + hold > duration * .12):
                raise TimingFitError(selected[0] | {"section_end_ms": right,
                    "available_ms": max(0, right - first), "missing_ms": hold,
                    "section_speech_ms": round(voiced, 3)})
            holds.append((freeze, hold))
        cursor = first + offset
        latest_end = right + offset + hold
        for index, (row, length) in enumerate(zip(selected, lengths)):
            remaining = required - sum(lengths[:index]) - index * gap
            preferred = row["source_start_ms"] + offset
            start = max(cursor, min(preferred, latest_end - remaining))
            row.update(start_ms=start, planned_ms=length, tempo=speed)
            cursor = start + length + gap
        previous_end = cursor - gap
        offset += hold
    return holds
