"""Provider-independent sample scheduler shared with plan.v2."""
from database import ProjectError


def schedule(rows, sections, pauses, total, policy, rate=48000, *, _borrow=None):
    """Find exact sample bounds across chapters. Anchor displacement never accumulates."""
    def ticks(ms):
        return round(ms*rate/1000)
    protected = sorted((ticks(p["start_ms"]), ticks(p["end_ms"])) for p in pauses
                       if p.get("kind", "essential") == "essential")

    def clear(start, i, *, reverse=False):
        # Jump across forbidden spans in the direction of this scheduling pass.
        frames = rows[i]["frames"]
        for a, b in (reversed(protected) if reverse else protected):
            if start < b and start + frames > a:
                start = a - frames if reverse else b
        return start

    bounds = []
    for index,(r,s) in enumerate(zip(rows,sections,strict=True)):
        a,b = ticks(r["start_ms"]),ticks(r["end_ms"])
        original=ticks(s["start_ms"])
        lo,hi = max(0,original-ticks(s["early_ms"])),min(total,b+ticks(s["late_ms"]))
        if _borrow and index in _borrow:
            # A contiguous optional gap can absorb speech. Do not move its
            # start, span a demonstration or consume the next sentence gap.
            for pause in pauses:
                left,right = ticks(pause["start_ms"]),ticks(pause["end_ms"])
                if pause.get("kind") in ("breathing","flexible") and b <= left <= hi < right:
                    hi = min(total, max(hi, right-ticks(policy.gap_low)))
                    break
        # A mandatory interval beyond the authorized window cannot be jumped.
        for p_start, p_end in protected:
            if p_end >= hi and p_start >= lo:
                hi = min(hi, p_start)
                break
        last=hi-r["frames"]
        if s["anchor"]=="hard" or r.get("locked_start"):
            lo,last=max(lo,a),min(last,a)
        bounds.append((lo,last,a))
    # First prove feasibility at the hard gap. Minimize the worst displacement
    # of action cues before spending spare room on preferred sentence breaks.
    gaps=[ticks(policy.minimum_gap) if i and not s["connected"] else 0 for i,s in enumerate(sections)]
    def envelope(radius):
        forward=[]
        cursor=0
        for i,(lo,_,target) in enumerate(bounds):
            if sections[i]["anchor"]=="soft":
                lo=max(lo,target-radius)
            earliest = max(cursor+gaps[i],lo)
            forward.append(earliest if earliest > bounds[i][1] else clear(earliest, i))
            # An impossible start must not propagate across a protected interval
            # and mark an unrelated later chapter for resynthesis.
            cursor=min(forward[-1], bounds[i][1])+rows[i]["frames"]
        latest=[0]*len(rows)
        cursor=total
        for i in reversed(range(len(rows))):
            _,last,target=bounds[i]
            if sections[i]["anchor"]=="soft":
                last=min(last,target+radius)
            candidate = min(last,cursor-rows[i]["frames"])
            latest[i] = candidate if candidate < bounds[i][0] else clear(candidate, i, reverse=True)
            cursor=max(latest[i], bounds[i][0])-gaps[i]
        return forward,latest,{i:f-l for i,(f,l) in enumerate(zip(forward,latest)) if f>l}
    _,_,problems=envelope(total)
    if problems:
        if _borrow is None and any(p.get("kind") in ("breathing","flexible") for p in pauses):
            return schedule(rows, sections, pauses, total, policy, rate, _borrow=problems)
        # Report the actual deficit at a fixed start, not the distance of
        # two infeasible placements on opposite sides of a protected pause.
        for i in problems:
            lo,last,target = bounds[i]
            if sections[i]["anchor"] == "hard" or rows[i].get("locked_start"):
                stop = next((max(target,a) for a,b in protected if b > target), total)
                deficit = max(target-last, target+rows[i]["frames"]-stop)
                if deficit > 0:
                    problems[i] = deficit
        return [],problems
    left,right=0,total
    while left<right:
        mid=(left+right)//2
        if envelope(mid)[2]:
            left=mid+1
        else:
            right=mid
    forward,latest,_=envelope(left)
    starts=[]
    cursor=0
    for i,(_,_,target) in enumerate(bounds):
        floor=max(forward[i],cursor+gaps[i])
        wish=target
        if i and not sections[i]["connected"] and sections[i]["anchor"]=="flexible":
            wish=max(wish,cursor+ticks(policy.gap_low))
        if i+1<len(rows) and not sections[i+1]["connected"]:
            spare=bounds[i+1][2]-rows[i]["frames"]-ticks(policy.gap_high)
            if sections[i]["anchor"]=="flexible":
                wish=min(wish,spare)
        start=max(floor,min(wish,latest[i]))
        candidates = (clear(start, i), clear(start, i, reverse=True))
        start = min((x for x in candidates if floor <= x <= latest[i]),
                    key=lambda x: abs(x-start), default=latest[i]+1)
        if start>latest[i]:
            raise ProjectError("timing_overlap",422)
        starts.append(start)
        cursor=start+rows[i]["frames"]
    return starts,{}
