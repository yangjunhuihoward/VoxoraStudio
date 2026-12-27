"""Read bounded local recovery views without exposing provider files or raw diagnostics."""
import json
import re
import time
from uuid import UUID

from database import ProjectError


def purge_expired(root, *, restart=False):
    folder = root / "measured-v2"
    if folder.is_symlink() or not folder.is_dir():
        return
    soonest = None
    for file in folder.glob("*/private-*.json"):
        if not re.fullmatch(r"private-[a-f0-9-]{36}-[0-8]\.json",file.name):
            continue
        try:
            if file.is_symlink() or not file.resolve().is_relative_to(folder.resolve()):
                continue
            expiry = json.loads(file.read_text(encoding="utf8")).get("expires")
            if type(expiry) in (float,int) and 0 < expiry <= time.time():
                file.unlink(missing_ok=True)
            elif type(expiry) in (float,int) and 0 < expiry-time.time() <= 7*86400:
                soonest = min(soonest or expiry, expiry)
        except (OSError,ValueError,AttributeError):
            continue

    if restart and soonest:
        from threading import Timer
        sweep = Timer(max(1, soonest-time.time()+1), purge_expired, args=(root,), kwargs={"restart":True})
        sweep.daemon = True
        sweep.start()


def history_view(root, task, timing):
    """Legacy sidecars are joined by the task UUID, never by a provider-supplied path."""
    failure = timing.get("failure") or {}
    if failure.get("code")!="production_review" or failure.get("candidate") or not root:
        return timing
    task = str(UUID(str(task)))
    base = root / "measured-v1"
    for usage in base.glob("*/"+task+"-usage.json"):
        try:
            if not usage.resolve().is_relative_to(base.resolve()):
                continue
            receipt = json.loads(usage.read_text(encoding="utf8"))
            path = usage.parent/"best.json"
            if not path.resolve().is_relative_to(base.resolve()):
                continue
            state = json.loads(path.read_text(encoding="utf8"))
            # Only a demonstrably matching best snapshot may be attributed to this task.
            if state["snapshot"]!=receipt["snapshot"] or state["conflicts"]!=[{k:v for k,v in i.items() if k!="origins"} for i in failure["sections"]]:
                continue
            failure["candidate"] = [{k:r[k] for k in ("id","display","start_ms","end_ms","speed_percent","origins",
                                                        "duration_ms","hints")} for r in state["timeline"]]
            break
        except (OSError,ValueError,TypeError,KeyError):
            continue
    return timing


def recover(root, db, project, asset, revision, plan, rows, request):
    owner = str(request.recovery_task)
    record = db.execute("""SELECT v.result FROM video_render_timing v JOIN tasks t ON t.id=v.task_id
        WHERE t.project_id=? AND t.id=? AND t.operation='prototype:render_video'
        AND EXISTS(SELECT 1 FROM run_inputs WHERE task_id=t.id AND asset_id=?)
        AND EXISTS(SELECT 1 FROM run_inputs WHERE task_id=t.id AND revision_id=?)""",
        (project, owner, asset, revision)).fetchone()
    if not record:
        raise ProjectError("video_review_changed",409)
    failure = history_view(root, owner,json.loads(record[0])).get("failure") or {}
    items = failure.get("candidate")
    if not items or failure.get("code")!="production_review":
        raise ProjectError("video_review_changed",409)
    sections = {s["id"]:s for s in plan["sections"]}
    original = {r["id"]:r for r in rows}
    result,anchors = [],[]
    if {k for item in items for k in item["origins"]} != set(original):
        raise ProjectError("video_review_changed",409)
    for i,item in enumerate(items):
        parents = item["origins"]
        text = request.candidate_edits.get(item["id"],item["display"]).strip()
        if not text or len(text)>4096 or "\0" in text:
            raise ProjectError("invalid_input",422)
        anchor = sections[parents[0]]
        start = item["start_ms"]
        end = min(item["end_ms"],items[i+1]["start_ms"] if i+1<len(items) else plan["duration_limit"])
        if start>=end:
            raise ProjectError("invalid_timing_plan",422)
        hints = item.get("hints",[]) if item["display"]==text else []
        result.append(dict(original[parents[0]],id=item["id"],text=text,start_ms=start,end_ms=end,
                           origins=parents,cue_ids=[item["id"]],pronunciations=hints,
                           recovered_speed=item["speed_percent"]))
        anchors.append(dict(anchor,id=item["id"],narration=text,pronunciations=hints))
    return result,dict(plan,sections=anchors,observation=failure.get("observation",plan["observation"]))
