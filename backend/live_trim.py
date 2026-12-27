"""Live Studio edits use a separate managed output. Never write to a capture."""
import json
from bisect import bisect_right, bisect_left
from pathlib import Path

from database import ProjectError
from production_media import execute

RATE = 90000


def inspect(media, path, folder, check, label):
    probe = [media.ffprobe[0], '-v', 'error', '-protocol_whitelist', 'file']
    streams = json.loads(execute(probe + ['-show_entries',
        'stream=codec_type,width,height,sample_aspect_ratio,start_time,duration,has_b_frames',
        '-of', 'json', path], check))['streams']
    video = next(s for s in streams if s['codec_type'] == 'video')
    audio = [s for s in streams if s['codec_type'] == 'audio']
    dest = folder / (label + '.csv')
    execute(probe + ['-select_streams', 'V:0', '-show_entries', 'packet=pts_time,flags',
                     '-of', 'csv=p=0', '-o', dest, path], check)
    times, keys = [], set()
    with dest.open() as stream:
        for index, row in enumerate(stream):
            if not index % 4096:
                check()
            if row.strip():
                stamp, flags, *_ = row.split(',')
                pts = round(float(stamp)*RATE)
                times.append(pts)
                if 'K' in flags:
                    keys.add(pts)
    times.sort()
    if not times or any(a >= b for a,b in zip(times,times[1:])):
        raise ProjectError('video_duration_invalid', 422)
    return video, audio, times, keys


def produce(core, project, req, folder, check):
    media = core.media
    source = core.source(project, str(req.asset_id))
    video, audio, pts, keys = inspect(media, source, folder, check, 'original')
    start, stop = req.trim_ms
    origin = round(float(video.get('start_time', 0))*RATE)
    end = origin + round(float(video['duration'])*RATE)
    if not 0 <= start < stop <= round(end/90):
        raise ProjectError('invalid_input', 422)
    a, b = 90*start, min(90*stop, end)
    if stop == round(end/90):
        b = end
    first = max(0, bisect_right(pts,a)-1)
    last = bisect_left(pts,b)
    expected = [max(0,t-a) for t in pts[first:last]]
    if not expected:
        raise ProjectError('invalid_input', 422)
    duration = (b-a)/RATE
    dest = folder/'trimmed.mp4'
    progress = folder/'ffmpeg-progress'
    def update():
        check()
        if progress.exists():
            try:
                with progress.open() as f:
                    f.seek(max(0,progress.stat().st_size-2048))
                    values = [int(s[12:]) for s in f if s.startswith('out_time_us=')]
                if values:
                    (folder/'progress').write_text(str(min(.88,.88*values[-1]/1e6/duration)))
            except (ValueError,OSError):
                pass
    full = a == 0 and b == end
    exact = a in keys and (b in pts or b == end) and not video['has_b_frames']
    args = ['-progress',progress,'-copyts']
    if full:
        args += ['-i',source,'-map','0:V:0','-map','0:a?','-c','copy']
    else:
        # Include the picture already on screen at in-point, even on VFR input.
        # Decode from a nearby keyframe, constrain by absolute source timestamps.
        if pts[first]>RATE:
            args += ['-ss',str(max(0,(pts[first]-origin)/RATE-.5))]
        args += ['-i',source,'-map','0:V:0','-map','0:a?']
        if exact and not audio:
            args = ['-copyts','-ss',str((a-origin)/RATE),'-i',source,'-map','0:V:0',
                    '-c:v','copy','-frames:v',str(len(expected)),'-output_ts_offset',str(-a/RATE)]
        else:
            vf = f"settb=1/{RATE},trim=start_pts={pts[first]}:end_pts={b},setpts='max(0,PTS-{a})'"
            final = b-a-expected[-1]
            args += ['-vf',vf,'-fps_mode','passthrough','-enc_time_base',f'1:{RATE}',
                     '-c:v','libx264','-preset','veryfast','-crf','15','-bf','0','-threads','4',
                     '-bsf:v',f"setts=duration='if(eq(N,{len(expected)-1}),{final},DURATION)'"]
            if audio:
                fade = min(.003,duration/4)
                af = (f'atrim=start={a/RATE}:end={b/RATE},asetpts=PTS-{a/RATE}/TB,'
                      f'afade=t=in:d={fade},afade=t=out:st={duration-fade}:d={fade}')
                args += ['-af',af,'-c:a','aac','-aac_coder','fast','-b:a','192k']
    media.render(args+['-video_track_timescale',str(RATE),'-movflags','+faststart',dest],update)
    (folder/'progress').write_text('.9')
    out, tracks, actual, _ = inspect(media,dest,folder,check,'result')
    if (any(video.get(k)!=out.get(k) for k in ('width','height','sample_aspect_ratio'))
            or len(audio)!=len(tracks) or len(actual)!=len(expected)
            or any(abs(t-u)>2 for t,u in zip(actual,expected))
            or abs(float(out['duration'])+float(out.get('start_time',0))-duration)>.002):
        raise ProjectError('video_duration_invalid',422)
    for before,after in zip(audio,tracks):
        begin = float(before.get('start_time',0))
        finish = begin+float(before['duration'])
        if (abs(float(after.get('start_time',0))-max(0,begin-a/RATE))>.035
                or abs(float(after['duration'])-max(0,min(b/RATE,finish)-max(a/RATE,begin)))>.05):
            raise ProjectError('video_duration_invalid',422)
    execute([media.ffmpeg[0],'-nostdin','-v','error','-xerror','-i',dest,'-map','0:V:0',
             '-map','0:a?','-f','null','-'],check)
    check()
    artifact = core.import_output(project,dest)
    if hasattr(core, "services") and hasattr(core.services, "projects") and hasattr(core.services.projects, "sessions"):
        return lambda _: [artifact]
    def publish(db):
        asset = str(artifact.asset_id)
        db.execute("""INSERT OR IGNORE INTO captures(project_id,id,name,mime,state,asset_id)
                      VALUES (?,?,?,'video/mp4','finished',?)""",(project,asset,dest.name,asset))
        return [artifact]
    return publish
