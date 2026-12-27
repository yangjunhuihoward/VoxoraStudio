"""Audio-driven optional Voice-over planning. Clocks are absolute PCM ticks."""
import audioop
import hashlib
import json
import re
from bisect import bisect_right
from collections import Counter
from difflib import SequenceMatcher
from pathlib import Path
from tempfile import TemporaryDirectory

from dub_pacing import RATE as R, quiet_edges
from production_media import execute


def validate(points, total):
    return (len(points) >= 2 and tuple(points[0]) == (0, 0) and points[-1][0] == total
            and all(0 < 5*(x-a) <= 8*(y-b) <= 8*(x-a)
                    for (a,b),(x,y) in zip(points,points[1:])))


def mapped(points, t):
    i = max(0,min(len(points)-2,bisect_right(points,t,key=lambda p:p[0])-1))
    a,b = points[i]
    x,y = points[i+1]
    return b+round((t-a)*(y-b)/(x-a))


def expression(points):
    # Balanced tree to bound FFmpeg expression stack depth on long lessons.
    def branch(i,j):
        a,b = points[i]
        x,y = points[j]
        if j == i+1:
            return f'{b}+(PTS-{a})*{y-b}/{x-a}'
        k = (i+j)//2
        return f'if(lt(PTS,{points[k][0]}),{branch(i,k)},{branch(k,j)})'
    return 'round('+branch(0,len(points)-1)+')'


W,H = 256,144
MASK = bytes(int(abs(i if i<128 else i-256)>=12) for i in range(256))


def difference(a,b):
    return audioop.add(a,audioop.mul(b,1,-1),1).translate(MASK)


def classify(frames):
    """Sparse connected 8px regions, trajectory and persistence across one second."""
    track=[]
    mass=0
    spread=0
    for a,b in zip(frames,frames[1:]):
        diff=difference(a,b)
        count=diff.count(1)
        if count>W*H*.014:
            return 'critical'
        if not count:
            continue
        mass+=count
        cells=set()
        for m in re.finditer(b'\x01',diff):
            y,x=divmod(m.start(),W)
            cells.add((x//8,y//8))
        track.append((sum(x for x,y in cells)/len(cells),sum(y for x,y in cells)/len(cells)))
        groups=0
        while cells:
            groups+=1
            todo=[cells.pop()]
            while todo:
                x,y=todo.pop()
                for near in ((x+i,y+j) for i in (-1,0,1) for j in (-1,0,1)):
                    if near in cells:
                        cells.remove(near)
                        todo.append(near)
        spread=max(spread,groups)
    if not track:
        return 'static'
    persistent=difference(frames[0],frames[-1]).count(1)
    if spread>4 or mass>480 or persistent>60:
        return 'critical'
    if len(track)>2:
        distance=lambda a,b: abs(a[0]-b[0])+abs(a[1]-b[1])
        travel=sum(map(distance,track,track[1:]))
        if distance(track[0],track[-1])>=max(3,.72*travel) and persistent<=24:
            return 'navigation'
    if persistent<4 and mass<80 and len(track)<5:
        return 'low'
    return 'uncertain'


def motion(media,path,root,check):
    with open(path,'rb') as f:
        digest=hashlib.file_digest(f,'sha256').hexdigest()
    cache=Path(root)/('activity-b2-v4-'+digest+'.json')
    try:
        return digest,json.loads(cache.read_text())
    except (OSError,ValueError):
        pass
    labels=[]
    with TemporaryDirectory() as folder:
        raw=Path(folder)/'frames.gray'
        execute([media.ffmpeg[0],'-nostdin','-v','error','-threads','3','-copyts','-i',path,
                 '-map','0:V:0','-an','-vf',f'fps=8:start_time=0,scale={W}:{H}:flags=area',
                 '-pix_fmt','gray','-f','rawvideo',raw],check,timeout=70)
        # Detect tiny, persistent overlays by recurrence across independent windows.
        # Never discount a whole region on the basis of a single active scene.
        recurring=[]
        with raw.open('rb') as f:
            counts=Counter()
            for i in range(seconds:=raw.stat().st_size//(8*W*H)):
                f.seek(i*8*W*H)
                a=audioop.bias(f.read(W*H),1,-128)
                f.seek(5*W*H,1)
                b=audioop.bias(f.read(W*H),1,-128)
                diff=difference(a,b)
                if diff.count(1)<500:
                    counts.update({(m.start()%W//8,m.start()//W//8) for m in re.finditer(b'\x01',diff)})
            if seconds>=30:
                for (x,y),hits in counts.items():
                    if hits>seconds*.24 and (x in (0,W//8-1) or y in (0,H//8-1)):
                        recurring.extend((j*W+max(0,x*8-4),min(16,W-max(0,x*8-4))) for j in range(y*8,y*8+8))
            if len(recurring)>24:
                recurring=[]
            f.seek(0)
            prev=None
            while data:=f.read(W*H*8):
                check()
                frames=[audioop.bias(data[i:i+W*H],1,-128) for i in range(0,len(data),W*H)]
                group=([prev] if prev else [])+frames
                if recurring:
                    filtered=[]
                    for image in group:
                        copy=bytearray(image)
                        for pos,size in recurring:
                            copy[pos:pos+size]=bytes(size)
                        filtered.append(bytes(copy))
                    label=classify(filtered)
                    if label=='static' and any(difference(x,group[0]).count(1) for x in group[1:]):
                        label='low'
                else:
                    label=classify(group)
                labels.append(label)
                prev=frames[-1]
    # Repeated unresolved toggles without a verified peripheral overlay can
    # be keystrokes or changing indicators. Keep the original clock.
    if not recurring and all(label in ('uncertain','low') for label in labels):
        labels=['uncertain']*len(labels)
    try:
        cache.write_text(json.dumps(labels))
    except OSError:
        pass
    return digest,labels


def words(text):
    text=re.sub(r'\s+dot\s+','.',text.casefold())
    text=re.sub(r'\b(?:[a-z] ){1,7}[a-z]\b',lambda m:m[0].replace(' ',''),text)
    text=re.sub(r'ip\s*version\s*(four|six)',lambda m:'ipv'+('4' if m[1]=='four' else '6'),text)
    text=re.sub(r'\bpc\s*(one|two)',lambda m:'pc'+('1' if m[1]=='one' else '2'),text)
    return re.findall(r'[a-z0-9]+(?:[./][a-z0-9]+)*|[\u3400-\u9fff]',text)


def transcript(database,digest):
    if hasattr(database, "transcript"):
        return database.transcript(digest)
    with database.transaction() as db:
        return list(db.execute("""SELECT start_ms,end_ms,text FROM transcript_segments
          WHERE revision_id=(SELECT r.id FROM transcript_revisions r JOIN transcripts t
          ON t.id=r.transcript_id AND t.project_id=r.project_id JOIN media_assets a
          ON a.id=t.asset_id AND a.project_id=t.project_id JOIN media_files f ON f.id=a.file_id
          WHERE t.stage='source' AND f.digest=? ORDER BY r.created_at DESC LIMIT 1)
          AND start_ms IS NOT NULL AND end_ms IS NOT NULL ORDER BY position""",(digest,)))


def anchors(rows,tr,quiet,labels):
    # Flatten transcript boundaries. Monotone matching blocks can cross cues both ways.
    source=[]
    times=[]
    for a,b,text in tr:
        tokens=words(text)
        source.extend(tokens)
        times.extend(round(48*(a+(b-a)*j/len(tokens))) for j in range(len(tokens)))
    parts=[words(r.text) for r in rows]
    script=[w for line in parts for w in line]
    matches={}
    if len(source)+len(script)<25000:
        for i,j,n in SequenceMatcher(None,script,source,autojunk=False).get_matching_blocks():
            if n>=2:
                matches.update((i+k,times[j+k]) for k in range(n))
    offset=0
    result=[]
    for r,tokens in zip(rows,parts):
        hits=[(k,matches[offset+k]) for k in range(len(tokens)) if offset+k in matches]
        offset+=len(tokens)
        confidence=len(hits)/max(1,len(tokens))
        at=r.start
        if confidence>.32:
            k,t=hits[0]
            estimate=t-round(k*(r.end-r.start)/len(tokens))
            if abs(estimate-at)<(12 if r.estimated else 4)*R:
                at+=round((estimate-at)*confidence)
            else:
                confidence=.15
        near=[b for a,b in quiet if abs(b-at)<R*.45]
        if near:
            at=round(.8*at+.2*near[0])
            confidence+=.08
        if 'critical' in labels[max(0,at//R-1):at//R+2]:
            confidence+=.1
        result.append((max(0,at),min(1,confidence)))
    return result


def categories(labels,rows,quiet):
    result=list(labels)
    for i,label in enumerate(labels):
        if label=='critical':
            result[i]='critical'
            for j in range(max(0,i-1),min(len(labels),i+3)):
                if result[j] in ('static','low'):
                    result[j]='observe'
        elif label=='static' and labels[max(0,i-2):i+2]==['static']*4:
            if any(a<=i*R and b>=(i+1)*R for a,b in quiet):
                result[i]='wait'
    for row in rows:
        action=re.search(r'\b(click|type|press|enter|drag|highlight|packet|reply|request|command|select)\b|点击|输入|数据包',row.text,re.I)
        watch=row.pause=='observe' or re.search(r'\b(timeout|seconds|timer|delay|wait)\b',row.text,re.I)
        for j in range(max(0,row.start//R),min(len(labels),row.end//R+1)):
            if watch and result[j] not in ('critical','uncertain'):
                result[j]='observe'
            elif action and result[j] in ('navigation','uncertain') and j-row.start//R<3:
                result[j]='critical'
    return result


LIMITS=dict(critical=1.,observe=1.05,navigation=1.19,low=1.28,wait=1.52,static=1.46,uncertain=1.)
PAUSE=dict(phrase=.34,sentence=.79,paragraph=1.1,topic=1.55,observe=1.9)


def clock(total,labels,pressure,conservative):
    # Limit slew on both sides. Never smooth into a protected operation.
    rates=[1.]
    for i,label in enumerate(labels):
        cap=LIMITS[label]
        if conservative and label not in ('static','wait'):
            cap=1.
        rates.append(min(rates[-1]+.14,1+(cap-1)*pressure[i]))
    rates[-1]=1.
    for i in range(len(rates)-2,0,-1):
        rates[i]=min(rates[i],rates[i+1]+.14)
    pts=[(0,0)]
    elapsed=0.
    for i,speed in enumerate(rates[1:]):
        stop=min(total,(i+1)*R)
        elapsed+=(stop-i*R)/speed
        pts.append((stop,round(elapsed)))
    return pts


def place(items,refs,warp,gaps):
    # Weighted isotonic projection of anchor offsets relative to audio-first clock.
    slack=warp[-1][1]-sum(p['end']-p['start'] for p in items)
    if slack<0:
        return []
    fraction=min(1,slack/max(1,sum(gaps)))
    offsets=[]
    blocks=[]
    cursor=0
    for i,(p,(at,confidence)) in enumerate(zip(items,refs)):
        offsets.append(cursor)
        weight=1+5*confidence
        blocks.append((i,weight,(mapped(warp,at)-cursor)*weight))
        while len(blocks)>1 and blocks[-2][2]/blocks[-2][1]>blocks[-1][2]/blocks[-1][1]:
            _,w,v=blocks.pop()
            first,x,y=blocks.pop()
            blocks.append((first,x+w,y+v))
        cursor+=p['end']-p['start']+int(gaps[i]*fraction)
    result=[]
    for j,(i,w,v) in enumerate(blocks):
        delta=max(0,min(warp[-1][1]-cursor,round(v/w)))
        for k in range(i,blocks[j+1][0] if j+1<len(blocks) else len(items)):
            start=offsets[k]+delta
            result.append(dict(items[k],start=start,end=start+items[k]['end']-items[k]['start']))
    # Relax excess gaps locally without displacing reliable anchors or crossing neighbours.
    for _ in range(8):
        for i,p in enumerate(result):
            ref,conf=refs[i]
            before=result[i-1]['end']+gaps[i-1] if i else 0
            after=(result[i+1]['start']-gaps[i] if i+1<len(items) else warp[-1][1])
            weight=.25+1.6*conf
            delta=round((before-p['start']+after-p['end']+weight*(mapped(warp,ref)-p['start']))/(2+weight))
            limit=round(R*(1.85 if conf>.65 else 3.8))
            target=mapped(warp,ref)
            step=min(after-p['end'],max(before-p['start'],min(target+limit-p['start'],max(target-limit-p['start'],delta))))
            if fraction==1:
                p['start']+=step
                p['end']+=step
    return result


def optimize(req,plan,media,path,root,source,check,database=None):
    if (not plan or req.total>3600*R or len(plan)<2 or req.protected or req.tempo!=1
            or plan[0].get('holds') or any(r.fixed is not None for r in req.rows)):
        return plan
    from dub_alignment import padding
    edges=[]
    items=[]
    for row,p in zip(req.rows,plan):
        c=row.choices[p['choice']]
        if c.lead or c.tail or p.get('lead') or p.get('tail'):
            return plan
        wav=source(str(c.asset))
        edges.append(quiet_edges(wav))
        l,t=padding(wav)
        items.append(dict(choice=p['choice'],start=p['start']+48*l,end=p['end']-48*t,lead=l,tail=t))
    targets=[PAUSE[row.pause] for row in req.rows]
    def pauses(seq):
        return [(b['start']-a['end']+edges[i][1]+edges[i+1][0])/R for i,(a,b) in enumerate(zip(seq,seq[1:]))]
    old=pauses(plan)
    if max(old)<=1.5 or sum(p['end']-p['start'] for p in plan)>=req.total*.99:
        return plan
    digest,raw=motion(media,path,root,check)
    quiet=[]
    try:
        from dub_motion import quiet_source
        quiet=quiet_source(media,path,req.total,check)
    except (OSError,RuntimeError):
        pass
    tr=transcript(database,digest) if database else []
    refs=anchors(req.rows,tr,quiet,raw)
    count=(req.total+R-1)//R
    labels=categories((raw+['uncertain']*count)[:count],req.rows,quiet)
    for i,p in enumerate(items):
        edges[i]=(max(0,edges[i][0]-48*p['lead']),max(0,edges[i][1]-48*p['tail']))
    gaps=[max(0,round(targets[i]*R)-a[1]-b[0]) for i,(a,b) in enumerate(zip(edges,edges[1:]))]+[0]
    def score(seq,points,intervals):
        errors=[abs(mapped(points,t)-p['start'])/R for p,(t,c) in zip(seq,refs)]
        cost=sum((.2+c)*e**2 for e,(_,c) in zip(errors,refs))
        for i,gap in enumerate(intervals):
            excess=max(0,gap-targets[i])
            cost+=excess**2+max(0,gap-3)*2+.5*(gap>1.5)
        cost+=max(0,(points[-1][1]-seq[-1]['end'])/R-2)**2
        speeds=[(b-a)/(y-x) for (a,x),(b,y) in zip(points,points[1:])]
        cost+=sum(.3*(s-1)**2+2*(s-t)**2 for s,t in zip(speeds,speeds[1:]))
        return cost,errors
    best,errors=score(plan,[(0,0),(req.total,req.total)],old)
    winner=plan
    pressure=[0.]*count
    for i,g in enumerate(old):
        excess=max(0,g-targets[i])
        center=plan[i]['end']/R
        width=max(6,min(22,excess*5))
        for j in range(max(0,int(center-width)),min(count,int(center+width+g+1))):
            pressure[j]+=min(1,excess*.7)*max(0,1-max(center-j,j-center-g,0)/width)
    for conservative in (True,False):
        for strength in (.5,1.,1.6):
            points=clock(req.total,labels,[min(1,p*strength) for p in pressure],conservative)
            if points[-1][1]>=req.total-R//4:
                continue
            seq=place(items,refs,points,gaps)
            if not seq:
                continue
            intervals=pauses(seq)
            value,fit=score(seq,points,intervals)
            if (sum(x>3 for x in intervals)<=sum(x>3 for x in old) and value<best-.05 and max(intervals)<=max(old)+.2
                    and all(e<=max(2 if c>.65 else 4,prior+.6) for e,prior,(_,c) in zip(fit,errors,refs))):
                best=value
                winner=seq
                seq[0].update(warp=points,analysis=dict(strategy='B' if conservative else 'B2',
                              classes=dict(Counter(labels)),anchors=refs,errors=fit))
    return winner
