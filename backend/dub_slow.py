"""Optional pitch-preserving slack consumption after picture edits."""
import audioop
import math
import statistics
import time
import wave

from dub_motion import shifted
from dub_pacing import RATE, TARGET, quiet_edges

RATES=(.98,.97,.95)


def profile(path,first,count):
    """Bounded-memory, 20 ms PCM envelope and edge diagnostics."""
    envelope=[]
    crossings=[]
    peak=jump=0
    previous=b''
    with wave.open(str(path),'rb') as wav:
        wav.setpos(first)
        for offset in range(0,count,960):
            n=min(count-offset,960)
            raw=wav.readframes(n)
            if len(raw)!=3*n:
                raise ValueError('Incomplete PCM')
            level=audioop.rms(raw,3)
            envelope.append(level)
            peak=max(peak,audioop.max(raw,3))
            if n==960 and level>30000:
                crossings.append(audioop.cross(raw,3)*25)
            pcm=previous+raw
            if len(pcm)>=6:
                jump=max(jump,audioop.max(audioop.add(pcm[3:],audioop.mul(pcm[:-3],3,-1),3),3))
            previous=raw[-3:]
    active=[i for i,x in enumerate(envelope) if x>14000]
    if not active or peak>=8388607:
        raise ValueError('Silent or clipped recording')
    pitch=None
    if len(crossings)>12:
        core=crossings[3:-3]  # Exclude onset, fade and padded flush windows.
        if statistics.pstdev(core)<15:
            pitch=statistics.mean(core)
    return envelope,active,peak,jump,pitch


def verify(original,first,count,path,frames,rate):
    if rate not in RATES or frames<=count or abs(frames-count/rate)>.095*RATE:
        raise ValueError('Unexpected tempo length')
    x,a,peak,jump,pitch=profile(original,first,count)
    y,b,out,delta,tone=profile(path,0,frames)
    if out>peak*1.5 or delta>max(jump*1.45,300000):
        raise ValueError('Peak or discontinuity')
    if pitch and (not tone or abs(tone-pitch)>max(12,pitch*.04)):
        raise ValueError('Unstable tone')
    gain=10*math.log10((sum(v*v for v in y)/len(y))/(sum(v*v for v in x)/len(x)))
    if abs(gain)>1.5 or abs(a[0]/rate-b[0])>4 or abs(a[-1]/rate-b[-1])>4:
        raise ValueError('Level or speech boundary mismatch')
    for i in a:
        j=round(i/rate)
        if x[i]>35000 and max(y[max(0,j-4):j+5],default=0)<x[i]*.12:
            raise ValueError('Unexpected audio dropout')
    return dict(gain_db=round(gain,3),peak=out,jump=delta,tone=tone)


def rates(duration,pause,space,kind):
    """Estimate useful pause savings before spending time processing PCM."""
    if pause<=1.5 or kind=='observe' or duration<2 or duration>60:
        return []
    feasible=[]
    for rate in RATES:
        gain=duration*(1/rate-1)
        if gain+.08>space or gain>pause-TARGET[kind]:
            continue
        # Favor crossing a perceptible gap boundary without chasing tiny gains.
        threshold=any(pause>t>=pause-gain for t in (1.5,3))
        feasible.append((rate,gain,threshold))
    for rate,gain,threshold in feasible:
        if threshold or gain>=min(.28,max(.10,(pause-1.5)*.12)):
            return [r for r,g,_ in reversed(feasible) if r>=rate and g>=.06]
    return [r for r,g,_ in reversed(feasible) if g>=.06] if feasible and feasible[-1][1]>=.09 else []


def optimize(req,plan,source,media,folder,check):
    from voiceover import adjusted
    if req.tempo!=1 or len(plan)<2:
        return plan
    deadline=time.monotonic()+25
    edits=plan[0].get('holds',[])
    protected=[(shifted(a,edits),shifted(b,edits)) for a,b in req.protected]
    result=[dict(p) for p in plan]
    def clip(i):
        p=plan[i]
        c=req.rows[i].choices[p['choice']]
        return source(str(c.asset)),48*p.get('lead',c.lead),48*p.get('tail',c.tail)
    metrics=[]
    before=[]
    after=[]
    for i,(p,q) in enumerate(zip(plan,plan[1:])):
        check()
        r,nxt=req.rows[i:i+2]
        if time.monotonic()>deadline:
            break
        gap=q['start']-p['end']
        if (r.fixed is not None or r.pause=='observe' or gap<.14*RATE or
            (not r.estimated and nxt.start-r.end>=2*RATE) or
            any(p['start']<b and a<q['start'] for a,b in protected)):
            continue
        src,first,tail=clip(i)
        count=p['end']-p['start']
        trailing=quiet_edges(src,first,tail)[1]
        leading=quiet_edges(*clip(i+1))[0]
        pause=(gap+trailing+leading)/RATE
        space=gap/RATE-.10
        if not r.estimated:
            space=min(space,(shifted(nxt.start,edits)-p['end'])/RATE)
        before.append(pause)
        after.append(pause)
        options=rates(count/RATE,pause,space,r.pause)
        if not options:
            continue
        # Prefer the adjacent sentence's accepted rate when equally useful.
        prev=result[i-1].get('tempo',1) if i else 1
        if prev in options and abs(prev-options[0])<=.01:
            options.remove(prev)
            options.insert(0,prev)
        for rate in options:
            check()
            dest=folder/f'slower-{i}-{rate}.wav'
            try:
                frames=adjusted(media,src,first,count,rate,dest,check)
                quality=verify(src,first,count,dest,frames,rate)
                head,end=quiet_edges(dest)
                saving=frames-count+trailing-end
                if (saving<.05*RATE or frames-count>space*RATE or
                    abs(head-quiet_edges(src,first,tail)[0])>.12*RATE):
                    continue
            except Exception:
                check()
                continue
            result[i].update(end=p['start']+frames,tempo=rate)
            after[-1]-=saving/RATE
            metrics.append(dict(index=i,rate=rate,seconds_saved=saving/RATE,**quality))
            break
    if metrics:
        def summary(values):
            return dict(mean=statistics.mean(values),median=statistics.median(values),
                        maximum=max(values),over15=sum(x>1.5 for x in values),
                        over3=sum(x>3 for x in values),excess=sum(max(0,x-1.5) for x in values))
        baseline,trial=summary(before),summary(after)
        if trial['excess']>=baseline['excess'] or any(trial[k]>baseline[k] for k in baseline):
            return plan
        result[0]['pacing']=metrics
        result[0]['pause_comparison']=[baseline,trial]
    return result
