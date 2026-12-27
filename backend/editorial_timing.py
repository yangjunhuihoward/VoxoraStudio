"""Offline timing priors and explicit observation edits. All times are milliseconds."""
import re
from statistics import median

from narration_text import TOKEN, spoken

KINDS = ("essential", "teaching", "breathing", "flexible")


def speed_limits(engine):
    from production_engines import KOKORO
    return [85,115] if engine==KOKORO else [100,100]


def features(text):
    # Approximate articulatory work without importing an engine into the sidecar.
    tokens = re.findall(r'[\u3400-\u9fff]|[^\W\d_]+|\d+|[^\s]',text)
    syllables = sum(max(1,len(re.findall(r'[aeiouy]+',t,re.I))) for t in tokens if t.isalpha())
    digits = sum(len(t) for t in tokens if t.isdigit())
    stops = len(re.findall(r'[.!?。！？](?!\d)',text))
    clauses = len(re.findall(r'[,;:，、；]',text))
    return dict(work=max(1,syllables + digits + stops*1.6 + clauses*.8),
                tokens=len(tokens), pauses=stops+clauses)


def describe(samples):
    if not samples:
        return {}
    weights = []
    for text, ms, speed in samples:
        if text.strip() and ms > 0:
            weights.append(ms * speed / 100 / features(text)["work"])
    if not weights:
        return {}
    pace = median(weights)
    return dict(ms_per_work=round(pace,3), relative_mad=round(median(abs(x-pace) for x in weights)/pace,3),
                basis="spoken syllable proxy, digits and punctuation pauses")


def forecast(script, calibration, language, terms, duration):
    available = duration - sum(p["end_ms"]-p["start_ms"] for p in script["observation"])
    result = dict(available_ms=available, confidence=(calibration or {}).get("confidence","unknown"))
    rate = (calibration or {}).get("ms_per_work")
    if not rate:
        return result
    total = 0
    excess = []
    for index,row in enumerate(script["sections"]):
        display = row["narration"]
        reading = spoken(display,language,terms,row.get("pronunciations",[]))
        predicted = round(rate*features(reading)["work"])
        total += predicted
        window = row["end_ms"]-row["start_ms"]
        if predicted > window:
            excess.append(dict(index=index, available_ms=window, estimate_ms=predicted,
                expansion_ms=predicted-round(rate*features(display)["work"])))
    uncertainty = max(.08,calibration.get("relative_mad",.2))
    return dict(result, predicted_ms=total, overflow=excess,
                dense=calibration.get("samples",0)>=5 and total > available*(1+uncertainty))


def overview(rows, pauses, duration):
    speech = sum(r["duration_ms"] for r in rows)
    reserved = sum(p["end_ms"]-p["start_ms"] for p in pauses)
    return dict(speech_ms=speech, reserved_ms=reserved, deficit_ms=max(0,speech+reserved-duration),
                unused_ms=sum(max(0,r["slack_ms"]) for r in rows),
                overflow_ms=sum(max(0,-r["slack_ms"]) for r in rows))


def revise_pauses(pauses, updates, duration, receipts):
    result = [dict(p) for p in pauses]
    failures = []
    seen = set()
    for edit in updates:
        i,a,b = edit["index"],edit["start_ms"],edit["end_ms"]
        if (not 0 <= i < len(pauses) or i in seen or not 0 <= a <= b <= duration
                or edit["kind"] not in KINDS or not edit["reason"].strip()):
            failures.append(dict(ids=[],reason="invalid_pause",index=i))
            continue
        seen.add(i)
        prior = pauses[i]
        if prior.get("kind","essential") == "essential":
            # Legacy pauses are essential until the Director explicitly inspects that event.
            if not any(prior["start_ms"] <= t*1000 < prior["end_ms"] for t in receipts):
                failures.append(dict(ids=[],reason="inspect_essential_interval_with_video_read",index=i))
                continue
        result[i] = dict(start_ms=a,end_ms=b,kind=edit["kind"])
    result = sorted((p for p in result if p["end_ms"]>p["start_ms"]),key=lambda p:p["start_ms"])
    if any(a["end_ms"]>b["start_ms"] for a,b in zip(result,result[1:])):
        return pauses, [dict(ids=[],reason="overlapping_pauses")]
    return result, failures
