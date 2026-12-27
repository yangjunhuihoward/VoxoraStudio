"""Sentence boundaries derived from Faster-Whisper native word timings."""

import re
from uuid import uuid4

END = re.compile(r'[.!?]+["\u2019\u201d)]*$')
TECHNICAL_PERIOD = re.compile(
    r"(?:\b(?:\d{1,3}\.){1,3}\d{0,3}|\b(?:e\.g|i\.e|etc|vs|mr|mrs|dr)\.)$",
    re.IGNORECASE,
)


def sentence_rows(segments, duration_ms):
    """Group adjacent recognized words into sentence cues without losing timing."""
    output = []
    pending = []
    counter = 0

    def emit():
        nonlocal counter, pending
        if not pending:
            return
        counter += 1
        first, last = pending[0], pending[-1]
        output.append({
            "id": str(uuid4()),
            "sequence": counter,
            "start_ms": max(0, round(first["start"] * 1000)),
            "end_ms": min(duration_ms, round(last["end"] * 1000)),
            "text": "".join(word.get("word", "") for word in pending).strip(),
            "words": [dict(word) for word in pending],
            "confidence": min((float(word.get("probability", 1)) for word in pending), default=0),
            "timing_source": "word",
        })
        pending = []

    def uncertain_segment(segment):
        nonlocal counter, prior_end
        emit()
        try:
            start, end = float(segment["start"]), float(segment["end"])
        except (KeyError, TypeError, ValueError):
            raise ValueError("Native alignment is invalid and segment timing is unavailable") from None
        text = str(segment.get("text") or "").strip()
        if not 0 <= start < end or not text:
            raise ValueError("Native alignment is invalid and segment timing is unavailable")
        counter += 1
        output.append({
            "id": str(uuid4()),
            "sequence": counter,
            "start_ms": max(0, round(start * 1000)),
            "end_ms": min(duration_ms, round(end * 1000)),
            "text": text,
            "words": [],
            "confidence": 0,
            "uncertain": True,
            "timing_source": "segment",
        })
        prior_end = max(prior_end, end)

    prior_end = 0.0
    for index, segment in enumerate(segments):
        words = segment.get("words") or []
        if not words:
            uncertain_segment(segment)
            continue
        alignment_end = prior_end
        invalid = False
        for word in words:
            try:
                start, end = float(word["start"]), float(word["end"])
            except (KeyError, TypeError, ValueError):
                invalid = True
                break
            if not 0 <= start < end or start < alignment_end - 0.2:
                invalid = True
                break
            alignment_end = end
        if invalid:
            uncertain_segment(segment)
            continue
        for word in words:
            start, end = float(word["start"]), float(word["end"])
            if pending and start - prior_end >= 0.65:
                emit()
            pending.append(word)
            prior_end = end
            text = "".join(item.get("word", "") for item in pending).strip()
            without_terminal = re.sub(r'[.!?]+["\u2019\u201d)]*$', "", text).rstrip()
            if END.search(text) and not TECHNICAL_PERIOD.search(without_terminal):
                emit()
        if pending and index + 1 < len(segments):
            following = segments[index + 1]
            if following.get("start") is not None and float(following["start"]) - prior_end >= 0.65:
                emit()
    emit()
    for index, row in enumerate(output):
        row["duration_ms"] = row["end_ms"] - row["start_ms"]
        previous_end = output[index - 1]["end_ms"] if index else 0
        next_start = output[index + 1]["start_ms"] if index + 1 < len(output) else duration_ms
        row["silence_before_ms"] = max(0, row["start_ms"] - previous_end)
        row["silence_after_ms"] = max(0, next_start - row["end_ms"])
        row["uncertain"] = row.get("uncertain", False) or row["confidence"] < 0.35 or row["duration_ms"] <= 0
    return output
