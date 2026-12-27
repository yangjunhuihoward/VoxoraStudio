"""Optional post-placement pacing for Voice-over. All quantities are 48 kHz frames."""
import audioop
import re
import wave
from bisect import bisect_left


RATE=48000
TARGET={'phrase':.22,'sentence':.45,'paragraph':.8,'topic':1.1,'observe':1.3}


def quiet_edges(path,first=0,tail=0):
    """Estimate low energy for spacing only. Never use the threshold to cut PCM."""
    with wave.open(str(path),'rb') as wav:
        length=wav.getnframes()-first-tail
        span=min(length//2,2*RATE)
        if span<=0:
            return 0,0
        wav.setpos(first)
        left=wav.readframes(span)
        wav.setpos(first+length-span)
        right=wav.readframes(span)
    def quiet(data,reverse):
        for n in range(span//480):
            i=len(data)-(n+1)*1440 if reverse else n*1440
            if audioop.rms(data[i:i+1440],3)>14500:
                return n*480
        return span
    return quiet(left,False),quiet(right,True)


def transitions(media,path):
    # Only used for untimed scripts with real surplus. No full-frame storage.
    from production_media import execute
    try:
        output=execute([media.ffmpeg[0],'-v','error','-nostdin','-threads','2','-i',path,
                        '-map','0:V:0','-an','-vf',
                        r"fps=2,scale=160:90,select=gt(scene\,0.13),metadata=print:file=-",
                        '-f','null','-'],lambda:None,timeout=15)
        return [round(float(x)*RATE) for x in re.findall(rb'pts_time:([0-9.]+)',output)]
    except Exception:
        return []


def distribute(gaps,edges,kinds,estimated,scene):
    """Fit soft pauses to the actual movable slack, independently of reserve."""
    total=sum(gaps)
    if not total:
        return gaps
    weights=[]
    targets=[]
    for i,(kind,internal) in enumerate(zip(kinds,edges)):
        target=TARGET[kind]
        if scene[i]:
            target=max(target,1.1)
        targets.append(max(0,round(target*RATE)-internal))
        weight={'phrase':.12,'sentence':.34,'paragraph':1.4,'topic':2.,'observe':2.4}[kind]
        if scene[i]:
            weight+=1.6
        if not estimated:
            weight+=min(3,gaps[i]/RATE)*.4
        weights.append(weight)
    minimum=sum(targets)
    if minimum>=total:
        return [n*total/minimum for n in targets]
    spare=total-minimum
    # Fill modest connective pauses first. Put excess at strong breaks rather
    # than adding a fixed amount of dead air to each uniformly timed sentence.
    capacities=[max(0,round((1.1 if k=='phrase' else 1.44)*RATE)-internal-t)
                for k,internal,t in zip(kinds,edges,targets)]
    base=min(spare,sum(capacities)*.10)
    if base:
        capacity=sum(capacities)
        targets=[t+base*c/capacity for t,c in zip(targets,capacities)]
        spare-=base
    # Blend in real pause structure if there is lots of headroom.
    scale=spare/sum(weights)
    return [t+scale*w for t,w in zip(targets,weights)]


def pace(request,plan,source,scene=()):
    """Adjust only feasible slack. Split on pins, hard intervals and explicit holds."""
    if len(plan)<2 or not all(r.pause for r in request.rows):
        return plan
    from dub_motion import shifted
    holds=plan[0].get('holds',[])
    protected=[(shifted(a,holds),shifted(b,holds)) for a,b in request.protected]
    result=[dict(p) for p in plan]
    edges=[]
    for r,p in zip(request.rows,plan):
        c=r.choices[p['choice']]
        head,tail=quiet_edges(source(str(c.asset)),48*p.get('lead',c.lead),48*p.get('tail',c.tail))
        speed=request.tempo if r.fixed is None else 1
        edges.append((round(head/speed),round(tail/speed)))
    cuts=sorted(shifted(t,holds) for t in scene)
    def nearby(a,b):
        j=bisect_left(cuts,a-RATE//2)
        return j<len(cuts) and cuts[j]<=b+RATE//2

    def cluster(lo,hi):
        if hi<=lo+1:
            return
        idx=range(lo,hi)
        estimated=all(request.rows[i].estimated for i in idx)
        finish=request.total+sum(n for _,n in holds)
        if estimated and hi==len(plan)-1 and request.rows[hi].fixed is None:
            extra=max(0,finish-plan[hi]['end']-RATE)
            if extra and not any(a>=plan[hi]['end'] for a,b in protected):
                result[hi]['start']+=extra
                result[hi]['end']+=extra
        gaps=[result[i+1]['start']-plan[i]['end'] for i in idx]
        quiet=[edges[i][1]+edges[i+1][0] for i in idx]
        kinds=[request.rows[i].pause for i in idx]
        visual=[nearby(plan[i]['end'],plan[i+1]['start']) for i in idx]
        desired=distribute(gaps,quiet,kinds,estimated,visual)
        # Keep already fluent connections short. Concentrate only the excess
        # in the stronger gaps, subject to a local displacement bound below.
        if not estimated:
            for i,g in enumerate(gaps):
                if g+quiet[i]<=1.5*RATE:
                    desired[i]=min(g,desired[i])
            long=[i for i,g in enumerate(gaps) if g+quiet[i]>1.5*RATE]
            if not long:
                return
            amount=sum(gaps)-sum(desired)
            for i in long:
                desired[i]+=amount/len(long)
        # Project cumulative target gaps into the monotonic feasible corridor.
        # Fix both endpoints so adjacent clusters and reserved time never drift.
        actual=ideal=used=0
        for i,g,d in zip(idx,gaps,desired):
            actual+=g
            ideal+=d
            if i+1==hi:
                break
            limit=max(4*RATE,result[hi]['end']-plan[hi]['end']) if estimated else RATE
            strength=.95 if estimated else .36
            target=round(actual+strength*(ideal-actual))
            used=max(used,min(actual+limit,max(actual-limit,target)))
            offset=used-actual
            result[i+1]['start']+=offset
            result[i+1]['end']+=offset

        # Moving one cue trades slack only between its two adjacent pauses.
        # Absorb small overruns into nearby observation or paragraph breaks.
        ceiling=max(2.45*RATE,min(4*RATE,max(gaps)+max(quiet)))
        for j in range(lo+1,hi):
            left=j-lo-1
            right=left+1
            before=result[j]['start']-result[j-1]['end']+quiet[left]
            after=result[j+1]['start']-result[j]['end']+quiet[right]
            delta=0
            if 1.49*RATE<before<1.85*RATE and 1.5*RATE<after<ceiling:
                delta=-min(before-1.48*RATE,ceiling-after)
            elif 1.49*RATE<after<1.85*RATE and 1.5*RATE<before<ceiling:
                delta=min(after-1.48*RATE,ceiling-before)
            step=round(delta)
            if abs(result[j]['start']+step-plan[j]['start'])<=limit:
                result[j]['start']+=step
                result[j]['end']+=step

    lo=0
    for i,(r,p) in enumerate(zip(request.rows,plan)):
        if i and (any(plan[i-1]['end']<=a<b<=p['start'] for a,b in protected)
                  or not r.estimated and r.start-request.rows[i-1].end>=2*RATE):
            cluster(lo,i-1)
            lo=i
        if r.fixed is not None:
            cluster(lo,i)
            lo=i
    cluster(lo,len(plan)-1)
    # Defense in depth: pacing is never required to validate a completed plan.
    for i,(before,after) in enumerate(zip(plan,result)):
        if ((i and after['start']<result[i-1]['end']) or
            after['end']-after['start']!=before['end']-before['start'] or
            (request.rows[i].fixed is not None and before!=after) or
            any(after['start']<b and after['end']>a for a,b in protected)):
            return plan
    def cost(items):
        gaps=[(items[i+1]['start']-p['end']+edges[i][1]+edges[i+1][0])/RATE for i,p in enumerate(items[:-1])]
        return sum(g>1.5 for g in gaps),max(gaps)
    old_count,old_peak=cost(plan)
    count,peak=cost(result)
    tail=(result[-1]['end']-plan[-1]['end'])/RATE
    return result if (count<=old_count and peak<=old_peak+.05) or (tail>0 and peak<tail+1) else plan
