"""Local AI dubbing adapter. All internal time coordinates are 48 kHz frames."""
import wave
import json
from types import SimpleNamespace
from uuid import UUID

from pydantic import Field
from project_contracts import Contract
from database import ProjectError
from sync_kernel import schedule

GAP = 7200
POLICY = SimpleNamespace(minimum_gap=GAP, gap_low=12000, gap_high=24000)


class Choice(Contract):
    asset: UUID
    lead: int = Field(0, ge=0)
    tail: int = Field(0, ge=0)
    rate: int = Field(100, ge=85, le=115)


class Cue(Contract):
    text: str = ''
    pause: str = Field('',pattern='^(|phrase|sentence|paragraph|topic|observe)$')
    estimated: bool = False
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    basis: int | None = Field(None,gt=0)
    fixed: int | None = None
    choices: list[Choice] = Field(min_length=1, max_length=32)


class Alignment(Contract):
    slowdown: bool = False
    shorten: int = Field(0,ge=0,le=2)
    allow_holds: bool = False
    reserve: list[int] = Field(default_factory=list,max_length=5000)
    adaptive: bool = False
    video: UUID | None = None
    tempo: float = Field(1, ge=1, le=1.15)
    total: int = Field(gt=0, le=48000*86400)
    rows: list[Cue] = Field(min_length=1, max_length=5000)
    protected: list[tuple[int, int]] = Field(default_factory=list, max_length=5000)


def measure(path):
    with wave.open(str(path), "rb") as f:
        if (f.getframerate(), f.getnchannels(), f.getsampwidth()) != (48000,1,3):
            raise ProjectError("recording_encoding",422)
        n = f.getnframes()
        # Validate PCM payload including the last frame, not catalog file size.
        f.setpos(max(0,n-1))
        if not n or len(f.readframes(1)) != 3:
            raise ProjectError("recording_encoding",422)
        return n


def compatible_runs(db, project):
    signatures = {}
    for asset, raw in db.execute("""
        SELECT o.asset_id,r.actual_identity FROM run_outputs o
        JOIN processing_runs r ON r.id=o.run_id AND r.project_id=o.project_id
        WHERE o.project_id=? AND r.outcome='completed' AND o.asset_id IS NOT NULL
        """, (project,)):
        record = json.loads(raw or "{}")
        params = record.get("parameters") or {}
        if params.get("dub_job") and record.get("model_revision"):
            params.pop("production_speed", None)
            params.pop("dub_job", None)  # batch UUID, not voice identity
            signatures[asset] = record
    return signatures


def padding(path):
    # Only contiguous digital zero, rounded down to whole ms. Keep a 25 ms guard.
    with wave.open(str(path), "rb") as audio:
        n = audio.getnframes()
        size = min(n, 48000)
        head = audio.readframes(size)
        audio.setpos(n-size)
        tail = audio.readframes(size)
    left = (len(head)-len(head.lstrip(b"\x00")))//144
    right = (len(tail)-len(tail.rstrip(b"\x00")))//144
    if left+right >= n//48:
        return 0,0
    return max(0,left-25),max(0,right-25)


def align(request, source, signatures=None, prepare=None, extend=None):
    spans = []
    cache = {}
    for row in request.rows:
        options = []
        for c in row.choices:
            if signatures is not None and c is not row.choices[0]:
                sig = signatures.get(str(c.asset))
                if not sig or sig != signatures.get(str(row.choices[0].asset)):
                    # Preserve submitted choice indices. Ineligible alternatives cannot win.
                    options.append(options[0])
                    continue
            if c.asset not in cache:
                cache[c.asset] = measure(source(str(c.asset)))
            frames = cache[c.asset] - 48*(c.lead+c.tail)
            if frames<=0:
                raise ProjectError("narration_conflict",422)
            if prepare and request.tempo>1 and row.fixed is None:
                frames = prepare(c, request.tempo)
            options.append(frames)
        spans.append(options)
    if request.adaptive:
        # Reserve guides forecasting only. Never pad measured clips to spend it.
        plan = adaptive(request.rows, spans, request.total, request.protected)
        if plan:
            return plan
        if request.tempo != 1:
            return extend(request,spans) if extend and request.allow_holds else []
        trims = {}
        reduced = []
        for row, lengths in zip(request.rows, spans):
            options = []
            for i, (c, n) in enumerate(zip(row.choices, lengths)):
                if i and n>=lengths[0] or row.fixed is not None or c.lead or c.tail:
                    options.append(n)
                    continue
                if c.asset not in trims:
                    trims[c.asset] = padding(source(str(c.asset)))
                options.append(n-48*sum(trims[c.asset]))
            reduced.append(options)
        plan = adaptive(request.rows, reduced, request.total, request.protected)
        for row, item in zip(request.rows, plan):
            c = row.choices[item["choice"]]
            if not c.lead and not c.tail and row.fixed is None and c.asset in trims:
                item["lead"], item["tail"] = trims[c.asset]
        if not plan and extend and request.allow_holds:
            return extend(request,spans)
        return plan
    return solve(request.rows, spans, request.total, request.protected)


def adaptive(rows, spans, total, protected=()):
    """Search progressively wider absolute windows, then release optional pauses."""
    slack = total - sum(min(group) for group in spans)
    # Union reservations before budgeting. Exact per-cue bounds are checked by solve.
    cursor = 0
    for a, b in sorted(protected):
        slack -= max(0, b-max(a, cursor))
        cursor = max(cursor, b)
    preferred = min(GAP, max(0, slack // max(1, len(rows)-1)))
    for gap in dict.fromkeys((preferred, preferred//2, 0)):
        plan = solve(rows, spans, total, protected, adaptive_gap=gap)
        if plan:
            return plan
    return []


def solve(rows, spans, total, protected=(), *, adaptive_gap=None):
    adaptive_mode = adaptive_gap is not None
    gap = adaptive_gap if adaptive_mode else GAP
    policy = SimpleNamespace(minimum_gap=gap, gap_low=gap, gap_high=gap) if adaptive_mode else POLICY
    # Hard pauses stay on the same side of each cue. Reserve a central half
    # second of unannotated long gaps, and all explicit script breaks.
    lower, upper = [0]*len(rows), [total]*len(rows)
    for i,r in enumerate(rows):
        if r.end<=r.start or (not adaptive_mode and r.end>total+24) or (i and r.start<(rows[i-1].start if adaptive_mode else rows[i-1].end)):
            raise ProjectError("invalid_input",422)
        if i and not adaptive_mode:
            p=rows[i-1]
            if r.start>p.end:
                upper[i-1],lower[i]=p.end,r.start
            else:
                spare=r.start-p.start-(getattr(p,'basis',None) or spans[i-1][0])
                if spare>48000:
                    lower[i]=r.start-(spare-24000)//2
                    upper[i-1]=lower[i]-24000
        for a,b in protected:
            if not 0<=a<b<=total:
                raise ProjectError("invalid_input",422)
            if r.start>=b:
                lower[i]=max(lower[i],b)
            elif r.start<a:
                upper[i]=min(upper[i],a)
            else:
                return []
    def bounds(i,radius,length):
        r=rows[i]
        a,b=(r.fixed,r.fixed) if r.fixed is not None else (r.start-radius,r.start+radius)
        return max(lower[i],a),min(upper[i]-length,b)

    # For each number of substitutions retain the earliest reachable finish.
    # Later finishes with the same or higher cost cannot improve feasibility.
    def select(radius):
        frontier=[(0,-gap,None)]
        for i,options in enumerate(spans):
            states={}
            for k,length in enumerate(options):
                if k and (length>=options[0] or rows[i].fixed is not None):
                    continue
                lo,hi=bounds(i,radius,length)
                for cost,last,path in frontier:
                    at=max(lo,last+gap)
                    count=cost+int(k!=0)
                    if at<=hi and (count not in states or states[count][0]>at+length):
                        states[count]=(at+length,(path,k))
            frontier=[]
            for cost,(finish,path) in sorted(states.items()):
                if not frontier or finish<frontier[-1][1]:
                    frontier.append((cost,finish,path))
            if not frontier:
                return None
        path=frontier[0][2]
        picks=[]
        while path:
            path,k=path
            picks.append(k)
        return picks[::-1]

    for radius in ((0,12000,24000,48000,max(total, rows[-1].start)) if adaptive_mode else (0,12000,24000,48000)):
        picks=select(radius)
        if picks is not None:
            break
    else:
        return []
    work,sections=[],[]
    for i,k in enumerate(picks):
        length=spans[i][k]
        lo,hi=bounds(i,radius,length)
        target=min(hi,max(lo,rows[i].start))
        work.append(dict(start_ms=target,end_ms=hi+length,frames=length))
        sections.append(dict(start_ms=target,early_ms=target-lo,late_ms=0,connected=False,anchor="soft"))
    # rate=1000 makes the shared kernel's tick conversion the identity.
    starts,errors=schedule(work,sections,[],total,policy,rate=1000)
    if errors:
        return []
    result=[]
    for i,(at,k) in enumerate(zip(starts,picks)):
        length=spans[i][k]
        lo,hi=bounds(i,radius,length)
        if not lo<=at<=hi or (i and result[-1]["end"]+gap>at):
            raise ProjectError("narration_conflict",422)
        result.append(dict(choice=k,start=at,end=at+length))
    return result
