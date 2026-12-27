"""Conservative static holds. All positions are ORIGINAL 48 kHz ticks."""
import hashlib
import json
from file_state import Cache
import time
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from dub_planning import RATE
from production_media import execute
from database import ProjectError


def block_motion(a,b,width=96):
    """Sparse integer block matching near the strongest changed pixel."""
    if a==b:
        return 0,0
    i = max(range(len(a)),key=lambda j:abs(a[j]-b[j]))
    change = abs(a[i]-b[i])
    x,y = i%width,i//width
    if x<5 or x>=width-5 or y<5 or y>=len(a)//width-5:
        return change,0
    offsets = [i+dy*width+dx for dy in range(-2,3) for dx in range(-2,3)]
    def cost(dx,dy):
        return sum(abs(a[j]-b[j+dy*width+dx]) for j in offsets)
    score,shift = min((cost(dx,dy),abs(dx)+abs(dy)) for dx in range(-3,4) for dy in range(-3,4))
    return change,shift if score<cost(0,0)*.7 else 0


def stable_frames(records):
    first=last=previous=None
    count=0
    for at,digest in records:
        if previous!=digest or at<=last or at-last>RATE//2:
            if count>=4 and last-first>=RATE:
                yield first,last
            count=0
            first=at
        count+=1
        last,previous=at,digest
    if count>=4 and last-first>=RATE:
        yield first,last


def records(path):
    with path.open('rb') as lines:
        for line in lines:
            if line.startswith(b'#'):
                continue
            fields=line.split(b',')
            yield int(fields[2]),fields[-1].strip()



def tolerant_runs(media,args,folder,check):
    """Bound per-pixel change AND local energy. Treat even a one-frame spike as motion."""
    import re
    manifest=folder/'difference.txt'
    # Compare every native plane before any spatial averaging. Also measure the
    # busiest ~12x12 patch, so a localized low-contrast edit can't hide in a mean.
    graph=(r"settb=1/48000,tblend=all_mode=difference,signalstats,"
           r"metadata=print:file=-,scale=ceil(iw/24)*2:ceil(ih/24)*2:flags=area,"
           r"signalstats,metadata=print:file=-")
    # Separate metadata streams by routing the pre-scale statistics to a
    # named file in the temporary directory (avoid FFmpeg path escaping).
    location=manifest.as_posix().replace(':',r'\:').replace("'","'\\''")
    graph=graph.replace('file=-',f"file='{location}'",1)
    stats=execute([media.ffmpeg[0],'-nostdin','-v','error',*args,'-vf',graph,
                   '-fps_mode','passthrough','-f','null','-'],check,timeout=25)
    def parse(data):
        for block in data.split(b'frame:')[1:]:
            at=int(re.search(rb'pts:\s*(-?\d+)',block)[1])
            peaks=[int(n) for n in re.findall(rb'[YUV]MAX=(\d+)',block)]
            means=[float(n) for n in re.findall(rb'[YUV]AVG=([0-9.e+-]+)',block)]
            if len(peaks)!=3 or len(means)!=3:
                raise ValueError('Incomplete motion data')
            yield at,max(peaks),max(means)
    def labels():
        label=0
        drift=0.
        for (at,peak,avg),(tick,patch,_) in zip(parse(manifest.read_bytes()),parse(stats),strict=True):
            if at!=tick:
                raise ValueError('Motion clocks disagree')
            # Allow sparse codec residuals only. Reset at blinks and transients
            # even if the same picture returns after the event.
            drift+=avg
            if peak>6 or patch>1 or avg>.10 or drift>4:
                label+=1
                drift=0.
                continue
            yield at,label
    return list(stable_frames(labels()))

def detect(media,path,start,end,folder,check):
    # Use coarse block matching only for rejection.
    low=folder/'low.raw'
    args=['-copyts','-ss',str(start/RATE),'-t',str((end-start)/RATE),'-i',path,'-map','0:V:0','-an']
    media.render([*args,'-vf','fps=5,scale=96:54:flags=area,format=gray','-threads','1','-f','rawvideo',low],check)
    run=best=0
    with low.open('rb') as f:
        prev=f.read(5184)
        while cur:=f.read(5184):
            check()
            delta,flow=block_motion(prev,cur)
            run=run+1 if delta<5 and not flow else 0
            best=max(best,run)
            prev=cur
    if best<3:
        return []
    fmt=execute([media.ffprobe[0],'-v','error','-select_streams','V:0','-show_entries',
                 'stream=pix_fmt','-of','csv=p=0',path],check).strip()
    if fmt in (b'yuv420p',b'yuv444p',b'yuv422p'):
        runs=tolerant_runs(media,args,folder,check)
        return [(a,b) for a,b in runs if start<=a<b<=end]
    manifest=folder/'pixels.txt'
    media.render([*args,'-fps_mode','passthrough','-enc_time_base','1:48000','-threads','1',
                  '-c:v','rawvideo','-f','framehash','-hash','sha256',manifest],check)
    return [(a,b) for a,b in stable_frames(records(manifest)) if start<=a<b<=end]


def candidates(media,path,root,windows,check):
    h=hashlib.sha256()
    with open(path,'rb') as f:
        while chunk:=f.read(1024*1024):
            check()
            h.update(chunk)
    digest=h.hexdigest()
    result=[]
    deadline=time.monotonic()+60
    cache = Cache(root / 'motion-cache')
    for a,b in windows:
        check()
        if time.monotonic()>deadline:
            break
        key = (digest, 'regional-v2', None, [a,b])
        runs = cache.get(*key)
        if runs is None:
            with TemporaryDirectory() as tmp:
                runs=detect(media,path,a,b,Path(tmp),check)
            cache.put(runs, *key)
        result.extend(runs)
    return result


def shifted(t,holds):
    return t+sum(max(n,at-t) for at,n in holds if at<=t)


def stretch_plan(request,spans,media,path,root,check):
    from dub_alignment import adaptive
    rows,total=request.rows,request.total
    # Scan only high pressure sections. Bound decode cost on long recordings.
    order=sorted(range(len(rows)),key=lambda i:min(spans[i])-(rows[i].end-rows[i].start),reverse=True)
    windows=[]
    for i in order:
        r=rows[i]
        center=(r.start+min(total,r.end))//2
        a,b=max(0,center-5*RATE),min(total,center+5*RATE)
        if b-a<RATE or any(a<y and x<b for x,y in windows):
            continue
        windows.append((a,b))
        if len(windows)>=18:
            break
    ranked=[]
    for a,b in candidates(media,path,root,windows,check):
        for i,r in enumerate(rows):
            lo,hi=max(a,r.start),min(b,r.end)
            if hi-lo<RATE or any(lo<y and x<hi for x,y in request.protected):
                continue
            mid=(lo+hi)//2
            pressure=min(spans[i])/max(1,r.end-r.start)
            score=min(1,(hi-lo)/(4*RATE))+.5*min(2,pressure)-abs(mid-(r.start+r.end)/2)/max(RATE,r.end-r.start)
            ranked.append((score,mid,min(3*RATE,(hi-lo)//2)))
    chosen=[]
    for score,mid,capacity in sorted(ranked,reverse=True):
        if all(abs(mid-at)>RATE for at,_ in chosen):
            chosen.append((mid,capacity))
        if len(chosen)>=32:
            break
    limit=min(sum(n for _,n in chosen),max(RATE*2,total*6//100),120*RATE)
    if not limit:
        return []

    def attempt(extra):
        holds=[]
        # Favor the best site for a short hold, share longer holds.
        remain=extra
        for i,(at,n) in enumerate(chosen):
            left=sum(c for _,c in chosen[i+1:])
            portion=min(n,max(min(RATE,remain),remain-left,(remain+len(chosen)-i-1)//(len(chosen)-i)))
            if portion:
                holds.append((at,portion))
            remain-=portion
        holds.sort()
        move=lambda t:shifted(t,holds)
        mapped=[r.model_copy(update=dict(start=move(r.start),end=move(r.end),
                                         fixed=None if r.fixed is None else move(r.fixed))) for r in rows]
        plan=adaptive(mapped,spans,total+extra,[(move(a),move(b)) for a,b in request.protected])
        if plan:
            plan[0].update(holds=holds,candidates=len(ranked))
        return plan
    lo,hi=0,limit
    best=attempt(hi)
    if not best:
        return []
    while hi-lo>480:
        mid=(lo+hi)//2
        plan=attempt(mid)
        if plan:
            best,hi=plan,mid
        else:
            lo=mid
    return best



def unshift(t, edits):
    delta=0
    for at,n in edits:
        if t<at+delta:
            break
        if t<at+delta+n:
            return at
        delta+=n
    return t-delta


def valid_edits(edits,total):
    last=0
    for at,n in edits:
        if at<=last or not n or not 0<n<=3*RATE:
            return False
        last=at+max(0,-n)
    return (last<total and len(edits)<=32
            and sum(max(0,n) for _,n in edits)<=min(120*RATE,max(2*RATE,total*6//100))
            and sum(max(0,-n) for _,n in edits)<=total//5)


def quiet_source(media,path,total,check):
    """Only use confirmed quiet time. Ambiguous multi-track audio is protected."""
    tracks=execute([media.ffprobe[0],'-v','error','-select_streams','a','-show_entries',
                    'stream=index','-of','csv=p=0',path],check).splitlines()
    if not tracks:
        return [(0,total)]
    if len(tracks)!=1:
        return []
    raw=execute([media.ffmpeg[0],'-nostdin','-v','error','-copyts','-i',path,'-map','0:a:0',
                 '-af','silencedetect=n=-36dB:d=0.45,ametadata=print:file=-','-f','null','-'],
                check,timeout=25)
    import re
    events=re.findall(rb'lavfi.silence_(start|end)=([0-9.e+-]+)',raw)
    spans=[]
    start=None
    for kind,value in events:
        at=round(float(value)*RATE)
        if kind==b'start':
            start=at
        elif start is not None:
            spans.append((start,at))
            start=None
    if start is not None:
        spans.append((start,total))
    return spans


def render_extended(media,source,audio,video,holds,total,folder,check,warp=()):
    if not warp and (not holds or not valid_edits(holds,total)):
        raise ProjectError('invalid_input',422)
    # Revalidate the actual input at render time, even after a cache hit.
    # This also rejects stale edits if a linked file changed since scheduling.
    for at,n in holds:
        stop=at+max(0,-n)
        check()
        with TemporaryDirectory() as tmp:
            runs=detect(media,source,max(0,at-RATE),min(total,stop+RATE),Path(tmp),check)
        if not any(lo+RATE//4<=at and stop<=hi-RATE//4 for lo,hi in runs):
            raise ProjectError('video_duration_invalid',422)
    from dub_b2 import expression, mapped
    expr=expression(warp) if warp else 'PTS'+''.join(f'{n:+d}*gte(PTS,{at})' for at,n in holds)
    graph=folder/'clock.txt'
    graph.write_text(f"settb=1/48000,setpts='{expr}'",encoding='ascii')
    media.render(['-copyts','-i',source,'-i',audio,'-map','0:V:0','-map','1:a:0',
                  '-/filter:v',graph,'-fps_mode','passthrough','-enc_time_base','1:48000',
                  '-video_track_timescale','48000','-c:v','libx264','-crf','14','-preset','veryfast',
                  '-threads','4','-bf','0','-c:a','aac','-aac_coder','fast','-b:a','192k','-movflags','+faststart',video],check)
    def pts(path,name):
        dest=folder/name
        execute([media.ffprobe[0],'-v','error','-select_streams','V:0','-show_entries','packet=pts_time',
                 '-of','csv=p=0','-o',dest,path],check)
        import heapq
        queue=[]
        with dest.open() as f:
            for line in f:
                if line.strip():
                    heapq.heappush(queue,round(float(line.split(',')[0])*RATE))
                    if len(queue)>64:
                        yield heapq.heappop(queue)
        yield from sorted(queue)
    from itertools import zip_longest
    for before,after in zip_longest(pts(source,'before.csv'),pts(video,'after.csv')):
        if before is None or after is None or abs((mapped(warp,before) if warp else shifted(before,holds))-after)>1:
            raise ProjectError('video_duration_invalid',422)
