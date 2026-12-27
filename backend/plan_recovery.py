"""Local plan.v2 preflight. No model calls, text edits or inferred source links."""
from copy import deepcopy
import json
from threading import Timer
from time import time
from uuid import UUID


def preflight(script, count, duration, findings, changes):
    """Work on a copy. Only reduce speech capacity, never move an anchor."""
    from editorial_timing import KINDS
    plan = deepcopy(script)
    pauses = plan["observation"]
    beats = plan["sections"]
    if not beats:
        findings.append("sections:empty")
    for i, pause in enumerate(pauses, 1):
        label = f"observation-{i}"
        kind = pause["kind"].strip().lower()
        if kind not in KINDS:
            findings.append(label + ".kind:unknown")
        elif kind != pause["kind"]:
            changes.append(label + ".kind:case")
            pause["kind"] = kind
        a, b = pause["start_ms"], pause["end_ms"]
        if not 0 <= a < b <= duration:
            findings.append(f"{label}.interval:{a}-{b}/{duration}")
    ordered = sorted(pauses, key=lambda p: p["start_ms"])
    if ordered != pauses:
        changes.append("observation:chronological")
        pauses[:] = ordered
    previous = -1
    chapters = []
    covered = set()
    for i, beat in enumerate(beats, 1):
        label = f"beat-{i}."
        a, b = beat["start_ms"], beat["end_ms"]
        anchor = beat["anchor"].strip().lower()
        if anchor not in ("hard", "soft", "flexible"):
            findings.append(label + "anchor:unknown")
        elif anchor != beat["anchor"]:
            changes.append(label + "anchor:case")
            beat["anchor"] = anchor
        for field in ("step", "chapter", "visual_anchor", "narration"):
            if not beat[field].strip():
                findings.append(label + field + ":empty")
        if len(beat["narration"]) > 16384:
            findings.append(label + "narration:too_long")
        if not chapters or chapters[-1] != beat["chapter"]:
            if beat["chapter"] in chapters:
                findings.append(label + "chapter:discontinuous")
            chapters.append(beat["chapter"])
        for field in ("early_ms", "late_ms"):
            if not 0 <= beat[field] <= duration:
                findings.append(f"{label}{field}:{beat[field]}/{duration}")
        refs = beat["transcript_indices"]
        unique = list(dict.fromkeys(refs))
        if unique != refs:
            changes.append(label + "transcript_indices:deduplicated")
            beat["transcript_indices"] = unique
        if (not unique or len(unique) > 128 or unique[0] < previous
                or any(not 0 <= j < count for j in unique)
                or any(y != x+1 for x, y in zip(unique, unique[1:]))):
            findings.append(f"{label}transcript_indices:{unique[:10]}/{count}")
        if unique:
            previous = unique[0]
            covered.update(unique)
        if not 0 <= a < b or a >= duration:
            findings.append(f"{label}interval:{a}-{b}/{duration}")
            continue
        if b > duration:
            changes.append(f"{label}end_ms:{b}->{duration}")
            beat["end_ms"] = duration
    # Keep the original anchor and its absolute allowed range. Only the editor
    # representation must be chronological. Never move hard starts here.
    # Project preferred starts onto ordered feasible ranges, without widening them.
    floor = 0
    lower = []
    for beat in beats:
        floor = max(floor, beat["start_ms"] - (0 if beat["anchor"] == "hard" else beat["early_ms"]))
        lower.append(floor)
    latest = duration
    for i in range(len(beats)-1, -1, -1):
        beat = beats[i]
        a = beat["start_ms"]
        limit = min(latest, beat["end_ms"] - 1, duration - 1)
        if beat["anchor"] == "hard":
            limit = min(limit, a)
        if lower[i] > limit:
            findings.append(f"beat-{i+1}.start_ms:{a} no ordered window {lower[i]}..{limit}")
            continue
        latest = min(limit, max(a, lower[i]))
        if latest != a:
            changes.append(f"beat-{i+1}.start_ms:{a}->{latest}")
            beat["start_ms"] = latest
            beat["early_ms"] = min(duration, beat["early_ms"] + latest - a)
    missing = sorted(set(range(count))-covered)
    if missing:
        findings.append(f"transcript_indices:missing {missing[:20]}")
    return plan


def defaults(value, changes):
    """Default only absent nonessential fields. Never infer evidence or a reading."""
    if not isinstance(value, dict) or not isinstance(value.get("sections"), list):
        return
    for i, beat in enumerate(value["sections"], 1):
        if not isinstance(beat, dict):
            continue
        for k, default in dict(optional_clauses=[], pronunciations=[], uncertainty=[],
                               connected=False, concise="", short="", early_ms=0, late_ms=0).items():
            if k not in beat:
                beat[k] = default
                changes.append(f"beat-{i}.{k}:default")
        for k in ("start_ms", "end_ms", "early_ms", "late_ms"):
            n = beat.get(k)
            if isinstance(n, float) and n.is_integer():
                beat[k] = int(n)
                changes.append(f"beat-{i}.{k}:integer")


def retain(root, task, days, record, slot=0):
    """Reuse the measured-production private file lifecycle and expiry sweeper."""
    if days not in (1, 7) or slot not in (0, 1, 2):
        return False
    from director_media import _atomic_json
    from production_recovery import purge_expired
    task = str(UUID(str(task)))
    folder = root / "measured-v2" / task
    if folder.is_symlink() or folder.parent.is_symlink() or not folder.resolve().is_relative_to(root.resolve()):
        return False
    path = folder / f"private-{task}-{slot}.json"
    if path.exists() or path.with_suffix(".json.next").is_symlink():
        return False
    delay = days * 86400
    _atomic_json(path, dict(record, expires=time()+delay, version="plan-review.v1"))
    timer = Timer(delay+1, purge_expired, args=(root,))
    timer.daemon = True
    timer.start()
    return True


class Receipt:
    """Independent immutable response, validation and normalized draft checkpoints."""
    def __init__(self, root, task, days, scope):
        self.root, self.task, self.days = root, task, days
        self.scope = scope
        self.saved = False
        self.error = False

    def write(self, slot, data):
        if not self.days:
            return False
        try:
            return retain(self.root, self.task, self.days, dict(self.scope, **data), slot)
        except (OSError, ValueError, RuntimeError, TypeError):
            self.error = True
            return False

    def __call__(self, body):
        if self.days and not self.saved:
            from hashlib import sha256
            from base64 import b64encode
            self.saved = self.write(1, dict(body=b64encode(body).decode("ascii"),
                                            digest=sha256(body).hexdigest()))


def load_receipt(root, task, project, asset):
    from base64 import b64decode
    from hashlib import sha256
    task = str(UUID(str(task)))
    path = root / "measured-v2" / task / f"private-{task}-1.json"
    if path.is_symlink() or not path.resolve().is_relative_to(root.resolve()):
        raise ValueError("Invalid receipt path")
    record = json.loads(path.read_bytes())
    if (record["version"] != "plan-review.v1" or not time() < record["expires"] <= time()+7*86400+1
            or record["project"] != str(project) or record["asset"] != str(asset)
            or record["task"] != task):
        raise ValueError("Expired or unrelated response")
    body = b64decode(record.pop("body"), validate=True)
    if sha256(body).hexdigest() != record["digest"]:
        raise ValueError("Response integrity mismatch")
    return record, json.loads(body)


def inspect_retained(root, task):
    """Read-only draft inspection. Never publish or authorize synthesis from diagnostics."""
    task = str(UUID(str(task)))
    path = root / "measured-v2" / task / f"private-{task}-0.json"
    if path.is_symlink() or not path.resolve().is_relative_to(root.resolve()):
        raise ValueError("Invalid diagnostic path")
    record = json.loads(path.read_bytes())
    if record.get("version") != "plan-review.v1" or record["expires"] <= time():
        raise ValueError("Missing or expired review")
    from director_v2 import PLAN
    from hosted_video import validate
    text, = record["output_text"]
    value = json.loads(text)
    findings, changes = [], []
    defaults(value, changes)
    validate(PLAN, value)
    count = record["local_count"] or len(value["lesson"]["transcript"])
    candidate = preflight(value, count, record["duration_ms"], findings, changes)
    return candidate["sections"], record["findings"], findings, changes


if __name__ == "__main__":
    import argparse
    from pathlib import Path
    parser = argparse.ArgumentParser(description="Review a retained V2 draft offline. No project writes.")
    parser.add_argument("processing", type=Path)
    parser.add_argument("task", type=UUID)
    parser.add_argument("--beat", type=int, help="Display a specific private narration beat locally")
    args = parser.parse_args()
    try:
        rows, original, issues, edits = inspect_retained(args.processing, args.task)
        print(len(rows), "draft beats. Original findings:", original)
        print("Current preflight:", issues, "Normalization:", edits)
        if args.beat is not None and 1 <= args.beat <= len(rows):
            print(json.dumps(rows[args.beat-1], ensure_ascii=False))
    except (ValueError, KeyError, OSError, TypeError):
        parser.error("No readable, unexpired structured plan for this task.")
