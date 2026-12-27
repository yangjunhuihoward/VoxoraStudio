"""Local statistical priors. Time fields use 48 kHz samples, never wall-clock ticks."""
import audioop
import hashlib
import json
import math
import re
from calibration import Samples
from file_state import Conflict
import statistics
import wave
from contextlib import closing

from pydantic import Field
from project_contracts import Contract

RATE = 48000


class ScriptWindow(Contract):
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    spoken: str = Field(max_length=1500)
    text: str = Field(max_length=1500)
    estimated: bool = False
    known: int = Field(0, ge=0)


class Forecast(Contract):
    voice_key: str = Field(max_length=8192)
    windows: list[ScriptWindow] = Field(min_length=1, max_length=5000)
    total: int = Field(gt=0, le=RATE*86400)
    protected: list[tuple[int, int]] = Field(default_factory=list, max_length=5000)


def union(intervals, total):
    merged = []
    for a,b in sorted(intervals):
        a,b = max(0,a), min(total,b)
        if b <= a:
            continue
        if merged and a <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(b,merged[-1][1]))
        else:
            merged.append((a,b))
    return merged


def features(spoken, text=''):
    # Work on pronounced tokens, using the display form for technical density only.
    tokens = re.findall(r"[A-Za-z]+(?:'\w+)?|[\u3400-\u9fff]|\d", spoken)
    syllables = sum(max(1,len(re.findall('[aeiouy]+', w.lower()))) for w in tokens)
    chinese = len(re.findall(r'[\u3400-\u9fff]',spoken))
    pauses = len(re.findall('[,;:!?。，；！？]|\\.(?:\\s|$)',spoken))
    paragraphs = len(re.findall(r'\n\s*\n',spoken))
    technical = [len(re.findall(p,text or spoken)) for p in (
        r'\b[A-Z]{2,}\b',r'\d+',r'(?:\d+\.){3}\d+',r'(?:[\da-fA-F]{2}[:-]){5}[\da-fA-F]{2}|(?:[\da-fA-F]{4}\.){2}[\da-fA-F]{4}',
        r'\s[-/]\w+',r'(?:Gi|Fa|GigabitEthernet|FastEthernet)\d+/')]
    seconds = .12+.22*len(tokens)+.108*syllables-.09*chinese+.13*pauses+.24*paragraphs
    return [seconds,len(tokens),len(spoken),syllables,pauses,paragraphs,*technical]


store = Samples


def key(voice, speed):
    return hashlib.sha256(f'1:{speed}:{voice}'.encode()).hexdigest()


def prior(db, voice):
    ratios = db.ratios(voice)
    if len(ratios)<6:
        return 1.,0.
    center = statistics.median(ratios)
    mad = statistics.median(abs(x-center) for x in ratios)
    good = [x for x in ratios if abs(x-center)<=max(.15,3*mad)]
    if len(good)<6:
        return 1.,0.
    confidence = min(1,len(good)/30)/(1+mad)
    return 1+(statistics.median(good)-1)*len(good)/(len(good)+6), confidence


def observe(db, voice, speed, path, spoken, text=''):
    from dub_alignment import measure, padding
    duration = measure(path)/RATE
    f = features(spoken,text)
    base = f[0]*100/speed
    if not .25<=duration<=600 or not .38<=duration/base<=2.4 or not f[1]:
        return
    digest = hashlib.sha256()
    peak = 0
    with wave.open(str(path),'rb') as wav:
        while block:=wav.readframes(RATE):
            digest.update(block)
            peak = max(peak,audioop.max(block,3))
    if not 8000<=peak<8388607:
        return
    ident = key(voice,speed)
    scale,_ = prior(db,ident)
    metrics = dict(features=f,seconds=duration,words_s=f[1]/duration,characters_s=f[2]/duration,
                   syllable_s=duration/f[3],padding_ms=padding(path),error=duration-base*scale)
    db.add(ident, digest.hexdigest(), duration/base, json.dumps(metrics))


def forecast(request,root):
    try:
        with closing(store(root)) as db:
            scale, confidence = prior(db,key(request.voice_key,100))
    except (Conflict, OSError):
        scale,confidence = 1.,0.
    rows,total = request.windows,request.total
    f = [features(r.spoken,r.text) for r in rows]
    predicted = [r.known or round(feat[0]*scale*RATE) for r,feat in zip(rows,f)]
    blocked = union(request.protected,total)
    occupied = union([(r.start,r.end) for r in rows]+blocked,total)
    # Credit only internal gaps. Long demonstrations keep their central pause.
    gaps = [b[0]-a[1] for a,b in zip(occupied,occupied[1:])]
    usable = sum(min(2*RATE,g) for g in gaps)
    intro = occupied[0][0] if occupied else total
    outro = total-occupied[-1][1] if occupied else 0
    # Repeated uniform cue-end margins also apply to the last cue, never its entire outro.
    if gaps and statistics.median(gaps)>0 and sum(abs(g-statistics.median(gaps))<480 for g in gaps)>=len(rows)*.75:
        credit = min(outro,int(statistics.median(gaps)),2*RATE)
        usable += credit
        outro -= credit
    protected = sum(b-a for a,b in blocked)
    budget = total-protected
    density = sum(predicted)/max(1,budget)
    ratio = .065 if .6<=density<=1 else (.05 if density>1 else .08)
    target = round(total*ratio)
    extra = max(0,target-usable)
    weights = [math.sqrt(n)*(1+.04*min(10,sum(feat[6:]))+.08*feat[4]+.2*feat[5]+
                           .15*(1-confidence) * (not r.known)+.15*r.estimated)
               for n,feat,r in zip(predicted,f,rows)]
    # Favor a natural break following the cue. Existing gaps need less new space.
    for i,(a,b) in enumerate(zip(rows,rows[1:])):
        weights[i] /= 1+min(2,max(0,b.start-a.end)/RATE)
        if a.text.rstrip().endswith(('.', '!', '?', '。', '！', '？')):
            weights[i] *= 1.15
    denominator = sum(weights)
    portions = [round(extra*w/denominator) for w in weights]
    portions[weights.index(max(weights))] += extra-sum(portions)
    # Never accelerate to satisfy a reserve. Require strong evidence of real overflow.
    speed = 100
    if confidence>.7 and density>1.08 and extra:
        speed = min(103,round(density*100))
    return dict(total=total,predicted=predicted,confidence=confidence,target=target,usable=usable,
                additional=extra,portions=portions,intro=intro,outro=outro,protected=protected,
                speech_target=max(0,budget-max(usable,target)),speed=speed)
