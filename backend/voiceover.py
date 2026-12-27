"""Absolute 48 kHz placement of project-owned narration takes."""
import wave
from database import ProjectError
from production_media import execute
from video_tools import inspect, RATE


def packet_manifest(media, path, target, check):
    media.render(["-copyts", "-i", path, "-map", "0:V:0", "-c:v", "copy",
                  "-bsf:v", "setts=time_base=1/1000000:pts=round(PTS*TB*1000000):dts=round(DTS*TB*1000000):duration=round(DURATION*TB*1000000)",
                  "-f", "framehash", "-hash", "sha256", target], check)
    with target.open("rb") as src:
        return [line for line in src if not line.startswith(b"#")]


def presentation(media, source, check):
    from fractions import Fraction
    import json
    result = execute([media.ffprobe[0], "-v", "error", "-select_streams", "V:0",
                      "-show_entries", "stream=start_pts,duration_ts,time_base",
                      "-of", "json", source], check, timeout=30)
    stream = json.loads(result)["streams"][0]
    if "duration_ts" in stream:
        return (int(stream.get("start_pts", 0))+int(stream["duration_ts"]))*Fraction(stream["time_base"])
    # Missing stream duration: derive presentation end from actual packets.
    result = execute([media.ffprobe[0], "-v", "error", "-select_streams", "V:0",
                      "-show_entries", "packet=pts,duration", "-of", "csv=p=0", source], check)
    ends = [int(p)+int(d) for p,d,*_ in (line.split(",") for line in result.decode().splitlines() if line)]
    return max(ends)*Fraction(stream["time_base"])


def adjusted(media, path, first, count, tempo, dest, check):
    from dub_alignment import measure
    chain = []
    if first or count != measure(path):
        chain.append(f"atrim=start_sample={first}:end_sample={first+count}")
    if tempo<1:
        # Give the final analysis window a zero guard even on hard-ended takes.
        chain.append("apad=pad_len=1440")
    chain.append(f"atempo={tempo}")
    media.render(["-i", path, "-af", ",".join(chain), "-c:a","pcm_s24le",dest],check)
    return measure(dest)


def resolved_timeline(core, project, clips, total, folder, check):
    """Stream complete PCM slices into a continuous bus. Preview may sum collisions."""
    import audioop
    from dub_alignment import measure
    raw = folder / "timeline.raw"
    preview = clips[0].ai_preview
    previous = -7200
    plan = []
    for i,c in enumerate(clips):
        check()
        at=c.ai_start
        if at is None or c.ai_preview!=preview or at<0:
            raise ProjectError("invalid_input",422)
        path=core.source(project,str(c.asset))
        first=48*c.lead
        count=measure(path)-48*c.tail-first
        if count<=0:
            raise ProjectError("narration_conflict",422)
        if c.tempo!=1:
            dest=folder/f"adjusted-{i}.wav"
            count=adjusted(core.media,path,first,count,c.tempo,dest,check)
            if c.tempo<1 and getattr(c,'adaptive',False):
                from dub_slow import verify
                verify(path,first,measure(path)-first-48*c.tail,dest,count,c.tempo)
            path,first=dest,0
        if getattr(c,"expected_frames",None) is not None and count!=c.expected_frames:
            raise ProjectError("recording_encoding",422)
        if at+count>total or (not preview and at<previous+(0 if getattr(c,"adaptive",False) else 7200)):
            raise ProjectError("narration_conflict",422)
        previous=at+count
        plan.append((at,first,count,path))
    depth=active=0
    for _,change in sorted((p,k) for a,_,n,_ in plan for p,k in [(a,1),(a+n,-1)]):
        active+=change
        depth=max(depth,active)
    with raw.open("w+b") as out:
        out.truncate(total*3)
        for at,first,count,path in plan:
            with wave.open(str(path),"rb") as wav:
                wav.setpos(first)
                for pos in range(0,count,RATE):
                    check()
                    n=min(RATE,count-pos)
                    block=bytearray(wav.readframes(n))
                    if len(block)!=3*n:
                        raise ProjectError("recording_encoding",422)
                    # Ramp only an exposed nonzero edge (e.g. a user trim).
                    for start in (True,False):
                        if (pos==0 if start else pos+n==count) and any(block[:3] if start else block[-3:]):
                            fade=min(96,n//2)
                            for j in range(fade):
                                k=3*(j if start else n-1-j)
                                block[k:k+3]=audioop.mul(block[k:k+3],3,j/fade)
                    out.seek(3*(at+pos))
                    if depth>1:
                        block=audioop.add(out.read(3*n),audioop.mul(block,3,.98/depth),3)
                        out.seek(3*(at+pos))
                    out.write(block)
    return raw


def timeline(core, project, clips, total, folder, check):
    if any(c.ai_start is not None or c.ai_preview for c in clips):
        return resolved_timeline(core,project,clips,total,folder,check)
    raw = folder / "timeline.raw"
    previous = 0
    with raw.open("wb") as out:
        out.truncate(total * 3)
        for i, clip in enumerate(clips):
            check()
            start = (clip.start + clip.offset) * 48
            stop = min(total, clip.end * 48)
            if clip.start < previous or start < previous * 48 or start >= stop or clip.end*48 > total+24:
                raise ProjectError("narration_conflict", 422)
            path = core.source(project, str(clip.asset))
            with wave.open(str(path), "rb") as wav:
                if wav.getnchannels()!=1 or wav.getframerate()!=RATE or wav.getsampwidth()!=3:
                    raise ProjectError("recording_encoding", 422)
                count = wav.getnframes() - 48*(clip.lead + clip.tail)
                if count <= 0:
                    raise ProjectError("narration_conflict", 422)
                wav.setpos(48*clip.lead)
                out.seek(start*3)
                if clip.tempo != 1:
                    adjusted = folder / f"{i}.raw"
                    core.media.render(["-i", path, "-af", f"atrim=start_sample={48*clip.lead}:end_sample={48*clip.lead+count},atempo={clip.tempo}",
                                       "-f", "s24le", adjusted], check)
                    data = adjusted.read_bytes()
                    if not data or start + len(data)//3 > stop:
                        raise ProjectError("narration_conflict", 422)
                    out.write(data)
                else:
                    if start + count > stop:
                        raise ProjectError("narration_conflict", 422)
                    while count:
                        check()
                        data = wav.readframes(min(count, RATE))
                        if not data:
                            raise ProjectError("recording_encoding", 422)
                        out.write(data)
                        count -= len(data)//3
            previous = clip.end
            (folder / "progress").write_text(str(.6*(i+1)/len(clips)))
    return raw


def assemble(core, project, req, folder, check, source, end):
    media = core.media
    if getattr(req.narration[0],"adaptive",False):
        end = presentation(media, source, check)
    holds=getattr(req,"dub_holds",[])
    original=round(end*RATE)
    warp=getattr(req,"dub_warp",[])
    if warp:
        from dub_b2 import validate
        from fractions import Fraction
        if holds or not req.narration[0].adaptive or not validate(warp,original):
            raise ProjectError("invalid_input",422)
        end=Fraction(warp[-1][1],RATE)
    if holds:
        from dub_motion import valid_edits
        if not req.narration[0].adaptive or not valid_edits(holds,original):
            raise ProjectError("invalid_input",422)
        from fractions import Fraction
        end+=Fraction(sum(n for _,n in holds),RATE)
    total = round(end*RATE)
    raw = timeline(core, project, req.narration, total, folder, check)
    audio, video = folder/"narration.wav", folder/"voiceover.mp4"
    filters = ("loudnorm=I=-16:TP=-2:LRA=11,aresample=48000," if req.normalize_mix else "")+f"volume={req.volume}"
    media.render(["-f","s24le","-ar","48000","-ac","1","-i",raw,"-af",filters,"-c:a","pcm_s24le",audio],check)
    import audioop
    with wave.open(str(audio),"rb") as wav:
        if abs(wav.getnframes()-total)>(0 if getattr(req.narration[0],"adaptive",False) else 48):
            raise ProjectError("video_duration_invalid",422)
        while block:=wav.readframes(RATE):
            check()
            if audioop.max(block,3)>=8388607:
                raise ProjectError("narration_clip",422)
    (folder/"progress").write_text(".75")
    if holds or warp:
        from dub_motion import render_extended
        render_extended(media,source,audio,video,holds,original,folder,check,warp)
    else:
        media.render(["-copyts","-i",source,"-i",audio,"-map","0:V:0","-map","1:a:0","-c:v","copy",
                  "-c:a","aac","-aac_coder","fast","-b:a","192k","-movflags","+faststart",video],check)
    if any(getattr(c, 'subtitle', None) for c in req.narration):
        from video_subtitles import add_script, final_script
        script = final_script((c.ai_start,c.expected_frames,c.subtitle or '') for c in req.narration)
        bare = folder / 'picture-and-sound.mp4'
        video.rename(bare)
        add_script(media,bare,script,video,check)
    length, tracks, visual = inspect(media,video,check)
    if not visual or len(tracks)!=1 or abs(length-end)>.001 or abs(float(tracks[0]["duration"])-end)>.05:
        raise ProjectError("video_duration_invalid",422)
    if not holds and not warp:
        before = packet_manifest(media, source, folder/"source.hash", check)
        if not before or before != packet_manifest(media,video,folder/"result.hash",check):
            raise ProjectError("video_duration_invalid",422)
    (folder/"progress").write_text(".9")
    execute([media.ffmpeg[0],"-nostdin","-v","error","-xerror","-i",video,"-f","null","-"],check)
    return [video,audio]


def synthesize(core, project, req, identity, folder, check):
    """One local provider call per compatible batch. Keep the full output of each line."""
    from ai_provider import ProviderContext, Synthesize
    text, language = "", None
    if identity.capability == "voice_cloning":
        path, text, language = core.services.voices.synthesis(
            str(req.voice_id), core.services.workflow.voices(), check, include_language=True)
        core.media.voice_reference_pcm(path, folder/"reference.wav", check)
    core.providers.synthesize(Synthesize(identity, req.language, req.dub_lines, text, language),
                              ProviderContext(folder, check))
    result = []
    for i in range(len(req.dub_lines)):
        path = folder/f"dub-{req.request_id}-{i}.wav"
        core.media.render(["-i", folder/f"voice-{i}.wav", "-ac","1","-ar","48000","-c:a","pcm_s24le",path],check)
        with wave.open(str(path),"rb") as wav:
            if not wav.getnframes():
                raise ProjectError("recording_encoding",422)
        result.append(path)
    if getattr(req,"dub_key",""):
        from contextlib import closing
        from dub_planning import store, observe
        try:
            with closing(store(core.database.root)) as db, db:
                for i,path in enumerate(result):
                    display=req.dub_display[i] if i<len(req.dub_display) else ""
                    observe(db,req.dub_key,req.dub_rate,path,req.dub_lines[i],display)
        except Exception:
            pass  # Optional statistics cannot invalidate verified speech.
    return result


def peaks(media, source, start, span):
    """Only return bounded envelopes. A zero span reads the complete take."""
    import audioop
    import tempfile
    from pathlib import Path
    if not 0 <= start <= 86400000 or not 0 <= span <= 86400000:
        raise ProjectError("invalid_input",422)
    with tempfile.TemporaryDirectory(prefix="vo-envelope-") as tmp:
        path = Path(tmp)/"wave.pcm"
        rate = 8000 if span else RATE
        media.render(["-ss",str(start/1000),"-i",source,"-t",str(span/1000 if span else 86400),
                      "-map","0:a:0","-af","aresample=async=1:first_pts=0",
                      "-ac","1","-ar",str(rate),"-f","s16le",path],lambda:None)
        count = path.stat().st_size//2
        size = max(1,round(span*rate/1000) if span else count)
        bins = 2000 if span else min(40000,max(1,count//48))
        with path.open("rb") as f:
            values = [audioop.max(f.read(2*((i+1)*size//bins-i*size//bins)),2)/32768 for i in range(bins)]
        return dict(samples=count,peaks=values)
