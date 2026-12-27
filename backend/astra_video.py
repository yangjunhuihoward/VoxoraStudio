"""Project-bound Astra client video reads. No network or caller-selected files."""
import base64
import hashlib
import json
import math
import os
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory

from database import ProjectError

MODEL = "gpt-6.3-astra"
VIDEO = "lesson"
TOOL = {"type": "video_read", "execution": "client"}
REFERENCE = {"type": "input_video_reference", "execution": "client", "video_id": VIDEO}


def budget():
    try:
        value = float(os.environ.get("VOXORA_ASTRA_BUDGET_USD", "2"))
        if 0 < value <= 2:
            return value
    except ValueError:
        pass
    raise ProjectError("director_spending_limit", 429)


def url(path, mime):
    return "data:" + mime + ";base64," + base64.b64encode(path.read_bytes()).decode("ascii")


def sampling(scores, duration):
    """4 Hz local scan. Require sustained movement before switching to animation cadence."""
    selected = [(0., "start")]
    for index, score in enumerate(scores, 1):
        t = index / 4
        if t >= duration:
            break
        recent = scores[max(0, index-4):index]
        if len(recent) == 4 and min(recent) >= .018:
            step, kind = (.25 if min(recent) > .07 else .5), "rapid"
        elif max(recent) >= .012:
            step, kind = 1, "change"
        elif max(scores[max(0, index-20):index]) >= .0006:
            step, kind = 5, "normal"
        else:
            step, kind = 20, "static"
        if t - selected[-1][0] >= step:
            selected.append((t, kind))
    if duration - selected[-1][0] > 1:
        selected.append((duration - .25, "end"))
    return selected


class AstraVideo:
    def __init__(self, media, source, folder, check):
        self.media, self.source, self.folder, self.check = media, source, Path(folder), check
        info = media._probe(source, check)
        video, audio = info["video"], info["audio"]
        if not audio or audio["duration"] > 1200 or info["duration"] > 1200:
            raise ProjectError("cloud_audio_too_large", 422)
        self.metadata = dict(duration_seconds=info["duration"], width=video["width"], height=video["height"],
                             source_fps=float(Fraction(video["frame_rate"])), has_audio=True)
        self.audio_start = audio["start_time"] - min(audio["start_time"], video["start_time"])
        self.audio_duration = audio["duration"]
        self.video_start = video["start_time"] - min(audio["start_time"], video["start_time"])
        self.copy_audio = audio["codec"] == "aac"
        self.reads = set()
        self.frame_count = 0
        self.audio_seconds = self.audio_duration
        self.frame_tokens = 0
        self.scan = []

    def _scan(self):
        with TemporaryDirectory(dir=self.folder) as tmp:
            raw = Path(tmp) / "scan.raw"
            self.media._run(["-i", self.source, "-an", "-vf", "fps=4,scale=160:90:flags=area,format=gray",
                             "-f", "rawvideo", raw], self.check, timeout=180)
            scores = []
            with raw.open("rb") as stream:
                prev = stream.read(14400)
                while current := stream.read(14400):
                    if len(scores) % 40 == 0:
                        self.check()
                    scores.append(sum(abs(x-y) for x, y in zip(current, prev)) / (255 * 14400))
                    prev = current
        return sampling(scores, self.metadata["duration_seconds"])

    def overview(self):
        # The owner supplies a project/asset directory keyed by source digest and algorithm version.
        index = self.folder / "activity.json"
        try:
            points = json.loads(index.read_text(encoding="utf8"))
            if not points or not all(type(t) in (int,float) and 0 <= t < self.metadata["duration_seconds"]
                    and kind in ("start","end","static","normal","rapid","change") for t,kind in points):
                raise ValueError()
            self.scan = points
        except (ValueError, TypeError, OSError):
            self.scan = self._scan()
            with TemporaryDirectory(dir=self.folder) as tmp:
                path = Path(tmp) / "activity.json"
                path.write_text(json.dumps(self.scan), encoding="utf8")
                path.replace(index)
        # Bound the initial media estimate, keeping coverage across the source.
        slots = max(1, int(budget() * .15 * 1e6 / (8 * 404)))
        chosen = self.scan
        if len(chosen) > slots:
            chosen = [chosen[round(i*(len(chosen)-1)/max(1, slots-1))] for i in range(slots)]
        seen, result = set(), []
        for t, kind in chosen:
            self.check()
            target = self.folder / f"sample-{t:.3f}.jpg"
            if not target.exists():
                with TemporaryDirectory(dir=self.folder) as tmp:
                    frame = Path(tmp) / "sample.jpg"
                    self.frame(frame, t, "scale=768:432:force_original_aspect_ratio=decrease")
                    frame.replace(target)
            data = target.read_bytes()
            digest = hashlib.sha256(data).hexdigest()
            if digest in seen:
                continue
            seen.add(digest)
            image = self.media._image_data(target, data)
            result.append(dict(id=f"overview-{len(result)+1:03d}", timestamp=t, kind="overview",
                width=image["width"], height=image["height"], path=str(target), sha256=digest))
        self.frame_tokens = 404 * len(result)
        return result

    def frame(self, target, t, filters):
        self.media._run(["-ss", str(max(0, t-self.video_start)), "-i", self.source, "-map", "0:v:0",
                         "-frames:v", "1", "-vf", filters, "-q:v", "2", target], self.check, timeout=30)
        if not target.is_file():
            raise ProjectError("director_frame_unavailable", 422)

    def soundtrack(self):
        with TemporaryDirectory(dir=self.folder) as tmp:
            path = Path(tmp) / ("source.m4a" if self.copy_audio else "source.wav")
            codec = ["-c:a", "copy"] if self.copy_audio else ["-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le"]
            self.media._run(["-i", self.source, "-map", "0:a:0", "-vn", "-map_metadata", "-1",
                             *codec, path], self.check, timeout=180)
            if path.stat().st_size > 37 * 1024**2:
                raise ProjectError("cloud_audio_too_large", 422)
            return {"type": "input_audio", "audio_url": url(path, "audio/mp4" if self.copy_audio else "audio/wav")}

    def respond(self, call):
        cid = call.get("call_id")
        if not isinstance(cid, str) or not cid or len(cid) > 128:
            raise ProjectError("director_response_invalid", 502)
        result = dict(type=call["type"] + "_output", execution="client", call_id=cid)
        if call["type"] == "video_read_call":
            result["status"] = "completed"
        try:
            if call.get("video_id") != VIDEO or call.get("execution") != "client":
                raise ValueError()
            if call["type"] == "video_metadata_call":
                return dict(result, output=self.metadata)
            key = json.dumps([call.get(k) for k in ("start_seconds","end_seconds","frames","modalities")],
                             sort_keys=True, allow_nan=False)
            if key in self.reads:
                return dict(result, output="Already returned. Use the earlier result.")
            with TemporaryDirectory(dir=self.folder) as tmp:
                output = self.read(call, Path(tmp))
            self.reads.add(key)
            return dict(result, output=output)
        except ProjectError as exc:
            if exc.code not in ("director_frame_unavailable", "media_output_invalid", "invalid_video"):
                raise
            return dict(result, output="Media unavailable for this range. Try an earlier time or smaller crop.")
        except (TypeError, ValueError, AttributeError, KeyError, OverflowError, OSError):
            return dict(result, output="Unavailable read. Check lesson ID, time, crop, or request a smaller interval.")

    def read(self, call, tmp):
        a, b = call["start_seconds"], call["end_seconds"]
        if any(type(x) not in (int, float) for x in (a,b)) or not 0 <= a < b <= self.metadata["duration_seconds"]:
            raise ValueError()
        modes = set(call["modalities"])
        if not modes or modes - {"frames", "audio"}:
            raise ValueError()
        output = {}
        tokens = 0
        if "frames" in modes:
            spec = call["frames"]
            fps = spec["fps"]
            if type(fps) not in (float,int) or not .01 <= fps <= 4:
                raise ValueError()
            w,h = self.metadata["width"], self.metadata["height"]
            crop = spec.get("crop") or dict(x=0,y=0,width=w,height=h)
            x,y,cw,ch = [crop[k] for k in ("x","y","width","height")]
            size = spec.get("size") or crop
            ow,oh = size["width"],size["height"]
            if (any(type(n) is not int for n in (x,y,cw,ch,ow,oh)) or min(cw,ch,ow,oh)<1
                    or min(x,y)<0 or x+cw>w or y+ch>h or max(ow,oh)>4096):
                raise ValueError()
            count = math.ceil((b-a)*fps)
            tokens = count * math.ceil(ow/32) * math.ceil(oh/32) * 1.21
            if b-a > 120 or (tokens+self.frame_tokens)*8e-6 > budget()*.4 or count*ow*oh > 100_000_000:
                raise ValueError()
            frames = []
            for i in range(count):
                t = a + i/fps
                if t >= b:
                    break
                frame = tmp / f"{i}.jpg"
                self.frame(frame,t,f"crop={cw}:{ch}:{x}:{y}:exact=1,scale={ow}:{oh}")
                frames.append(dict(timestamp_seconds=t,image_url=url(frame,"image/jpeg")))
            output["frames"] = frames
        if "audio" in modes:
            if a < self.audio_start or b > self.audio_start + self.audio_duration or b-a < .0125 or self.audio_seconds + b-a > 1300:
                raise ValueError()
            path = tmp / "clip.wav"
            self.media._run(["-i",self.source,"-map","0:a:0","-ss",str(a-self.audio_start),"-t",str(b-a),
                             "-ac","1","-ar","24000","-c:a","pcm_s16le",path], self.check,timeout=90)
            if not 600 <= path.stat().st_size < 37*1024**2:
                raise ValueError()
            output["audio"] = dict(start_seconds=a,audio_url=url(path,"audio/wav"))
            self.audio_seconds += b-a
        self.frame_count += len(output.get("frames", []))
        self.frame_tokens += tokens
        return output
