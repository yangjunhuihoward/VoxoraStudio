"""Windows Graphics Capture through FFmpeg's native gfxcapture source."""

import functools
import json
import math
import os
import struct
import subprocess
import time
import zlib
from threading import Lock

from database import ProjectError
from production_media import MediaTools, execute


@functools.lru_cache(maxsize=1)
def available():
    if os.name != "nt" or os.environ.get("VOXORA_SCREEN_CAPTURE") == "webview":
        return False
    media = MediaTools()
    if not media.ready:
        return False
    try:
        output = execute([media.ffmpeg[0], "-hide_banner", "-filters"], lambda: None, timeout=5)
        return b"gfxcapture" in output
    except (OSError, ProjectError):
        return False


def probe(path):
    tools = MediaTools()
    return json.loads(execute([tools.ffprobe[0], "-v", "error", "-protocol_whitelist", "file",
                               "-show_entries", "format=duration:stream=codec_type,width,height",
                               "-of", "json", path], lambda: None))


class NativeScreen:
    def __init__(self, folder):
        self.folder = folder
        self.lock = Lock()
        self.process = None
        self.started = None
        self.segment = None
        self.acknowledged = False

    def start(self, source, kind, *, warmup=False):
        with self.lock:
            if self.process is not None:
                raise ProjectError("invalid_transition")
            if not available():
                raise ProjectError("native_screen_unavailable", 503)
            self.folder.mkdir(exist_ok=True)
            index = len(list(self.folder.glob("take-*.mp4")))
            target = self.folder / ("warmup.mp4" if warmup else f"take-{index:06d}.mp4")
            progress = target.with_suffix(".progress")
            selector = "hwnd" if kind == "window" else "hmonitor"
            # WGC supplies physical pixels. Never use a renderer or Win32 logical rectangle as a crop.
            graph = f"gfxcapture={selector}={source}:max_framerate=30:display_border=1:resize_mode=scale_aspect"
            media = MediaTools()
            # A hardware encoder advertised by FFmpeg is not proof of a usable bitstream.
            # The tested Media Foundation path produced invalid H.264 packets.
            args = [media.ffmpeg[0], "-hide_banner", "-loglevel", "warning", "-n", "-stats_period", "0.1",
                    "-progress", progress, "-f", "lavfi", "-i", graph + ",hwdownload,format=bgra",
                    "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0:color=black,fps=30,format=yuv420p",
                    "-an", "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency", "-crf", "19",
                    "-g", "30", "-flush_packets", "1", "-movflags", "+empty_moov+default_base_moof+frag_keyframe",
                    "-frag_duration", "250000", "-f", "mp4", target]
            launched = time.perf_counter_ns()
            with target.with_suffix(".log").open("wb") as errors:
                try:
                    process = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=errors,
                                               creationflags=subprocess.CREATE_NO_WINDOW)
                except OSError:
                    raise ProjectError("native_screen_unavailable", 503) from None
            try:
                deadline = time.monotonic() + 7
                while process.poll() is None and time.monotonic() < deadline:
                    if target.exists() and target.stat().st_size > 1500:
                        # Confirm an encoded frame can be decoded before minimizing the app.
                        try:
                            execute([media.ffmpeg[0], "-v", "error", "-xerror", "-protocol_whitelist", "file",
                                     "-i", target, "-frames:v", "1", "-abort_on", "empty_output", "-f", "null", "-"], lambda: None, timeout=2)
                        except (OSError, ProjectError):
                            time.sleep(0.1)
                            continue
                        self.process, self.segment = process, target
                        self.launched, self.started, self.acknowledged = launched, None, False
                        return
                    time.sleep(0.04)
            finally:
                if self.process is not process:
                    self.terminate(process)
            raise ProjectError("native_screen_start_failed", 422)

    @staticmethod
    def terminate(process):
        try:
            if process.poll() is None:
                process.stdin.write(b"q\n")
                process.stdin.flush()
                process.wait(timeout=8)
        except (OSError, subprocess.TimeoutExpired):
            process.kill()
            process.wait()
        finally:
            process.stdin.close()

    def control(self, action, stamp=None):
        stamp = stamp if stamp is not None else time.perf_counter_ns()
        with self.lock:
            if action == "status":
                return (self.process is not None and self.process.poll() is None and
                        self.segment.is_file() and self.segment.stat().st_size < 16 * 1024**3)
            if action == "sync":
                if self.process is None or self.process.poll() is not None:
                    raise ProjectError("capture_ended")
                self.started = stamp
                self.acknowledged = True
            if action in ("pause", "stop") and self.process is not None:
                process, segment = self.process, self.segment
                self.process = None
                self.terminate(process)
                if self.acknowledged:
                    segment.with_suffix(".bounds").write_text(json.dumps({
                        "lead": max(0, self.started - self.launched) / 1e9,
                        "length": max(1, stamp - self.started) / 1e9,
                    }), encoding="ascii")
            return False


def pcm_companion(path, directory, filename):
    import shutil
    from recording_media import finish_pcm
    copy = directory / filename
    shutil.copyfile(path, copy)
    finish_pcm(copy)
    return copy


def audio_mix(inputs, *, video):
    """One configured source stays at unity. Two sources reserve 6 dB each."""
    if not inputs:
        return [], ["-an"] if video else []
    codec = ["-c:a", "aac", "-b:a", "128k"] if video else ["-c:a", "pcm_s16le"]
    if len(inputs) == 1:
        pad = ["-af", "apad"] if video else []
        return [], ["-map", inputs[0].removeprefix("[").removesuffix("]"), *codec, *pad]
    chain = ("aresample=48000:async=1:first_pts=0,"
             "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,volume=0.5")
    filters = [f"{label}{chain}[mix{i}]" for i, label in enumerate(inputs)]
    filters.append("[mix0][mix1]amix=inputs=2:duration=longest:normalize=0"
                   + (",apad" if video else "") + "[sound]")
    return filters, ["-map", "[sound]", *codec]


def rounded_mask(path, width, height):
    """Static grayscale alpha mask. Scale with the camera so the preview and file have matching corners."""
    radius = max(1, min(round(width * .025), width // 2, height // 2))
    solid = b"\0" + bytes([255]) * width
    rows = []
    for y in range(height):
        dy = max(radius - y - .5, y + .5 - (height - radius), 0)
        if not dy:
            rows.append(solid)
            continue
        corner = bytes(max(0, min(255, round(255 * (radius + .5 - math.hypot(radius - x - .5, dy)))))
                       for x in range(radius))
        rows.append(b"\0" + corner + bytes([255]) * (width - 2 * radius) + corner[::-1])
    def chunk(name, body):
        return struct.pack("!I", len(body)) + name + body + struct.pack("!I", zlib.crc32(name + body))
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack("!IIBBBBB", width, height, 8, 0, 0, 0, 0))
                     + chunk(b"IDAT", zlib.compress(b"".join(rows))) + chunk(b"IEND", b""))


def camera_filter(layout, frame_width, frame_height, camera_width, camera_height, mask_index, defaults):
    margin = max(2, round(min(frame_width, frame_height) * .035))
    if not layout:
        width = round(frame_width * {"small": .18, "medium": .25, "large": .34}[defaults["size"]])
        height = round(width * camera_height / camera_width)
        x = margin if defaults["position"].endswith("left") else max(0, frame_width - width - margin)
        y = margin if defaults["position"].startswith("top") else max(0, frame_height - height - margin)
        layout = [[0, x * 10000 // frame_width, y * 10000 // frame_height, width * 10000 // frame_width]]

    def viewport(item):
        _, x, y, width = item
        w = max(2, 2 * (min(frame_width * width / 10000, frame_height * camera_width / camera_height) // 2))
        h = min(frame_height // 2 * 2, max(2, round(w * camera_height / camera_width / 2) * 2))
        return (min(round(x * frame_width / 10000), frame_width - int(w)),
                min(round(y * frame_height / 10000), frame_height - h), int(w), h)

    x, y, width, height = viewport(layout[0])
    commands = []
    previous = (x, y, width, height)
    for item in layout[1:]:
        frame = viewport(item)
        changes = [f"{target} {value}" for target, value, old in
                   zip(("overlay@placement x", "overlay@placement y", "scale@camera w", "scale@camera h"), frame, previous)
                   if value != old]
        if changes:
            commands.append(f"{item[0] / 1000:.3f} " + ",".join(changes))
            previous = frame
    schedule = "sendcmd=c='" + ";".join(commands) + "'," if commands else ""
    return (f"[1:v]format=yuv420p[camera];[{mask_index}:v]format=gray[mask];"
            f"[camera][mask]alphamerge=shortest=1,{schedule}scale@camera={width}:{height}[pip];"
            f"[0:v][pip]overlay@placement={x}:{y}:eval=frame:eof_action=pass[video]")


def assemble(folder, companion, mime, stage, has_audio, overlay, system=None):
    media = MediaTools()
    parts = sorted(folder.glob("take-*.mp4"))
    if not parts:
        raise ProjectError("recording_encoding", 422)
    camera = mime == "video/webm"
    work = stage.parent
    prepared = []
    for index, part in enumerate(parts):
        try:
            metadata = probe(part)
            duration = float(metadata["format"]["duration"])
            stamp = part.with_suffix(".elapsed")
            bounds = part.with_suffix(".bounds")
            cut = json.loads(bounds.read_text(encoding="ascii")) if bounds.is_file() else None
            elapsed = int(stamp.read_text(encoding="ascii")) if stamp.is_file() else 0
        except (ValueError, OSError, KeyError, ProjectError):
            if index == len(parts) - 1 and prepared:
                break
            raise ProjectError("recording_encoding", 422) from None
        if cut or elapsed and (camera or has_audio or len(parts) > 1):
            # Approximate lead-in measured at the acknowledgement boundary.
            # A short seek is decoded so the GOP boundary does not introduce additional drift.
            length = min(duration, cut["length"] if cut else elapsed / 1000)
            offset = min(max(0, duration - length), cut["lead"] if cut else 2)
            output = work / f"cut-{index:06d}.mp4"
            media.render(["-ss", f"{offset:.6f}", "-i", part, "-t", f"{length:.6f}", "-an", "-c:v", "libx264", "-preset", "veryfast",
                          "-crf", "18", "-pix_fmt", "yuv420p", output], lambda: None)
            prepared.append(output)
        else:
            prepared.append(part)
    base = prepared[0]
    if len(prepared) > 1:
        listing = work / "segments.ffconcat"
        linked = []
        for i, path in enumerate(prepared):
            target = work / f"segment-{i:06d}.mp4"
            os.link(path, target)
            linked.append(target.name)
        listing.write_text("".join(f"file {entry}\n" for entry in linked), encoding="ascii")
        base = work / "screen.mp4"
        media.render(["-f", "concat", "-safe", "1", "-i", listing, "-c", "copy", base], lambda: None)

    args = ["-i", base]
    if camera or has_audio:
        if has_audio and not camera:
            companion = pcm_companion(companion, work, "companion.wav")
        args += ["-i", companion]
    audio_inputs = ["[1:a:0]"] if has_audio else []
    if system is not None:
        args += ["-i", pcm_companion(system, work, "system.wav")]
        audio_inputs.append("[2:a:0]" if camera or has_audio else "[1:a:0]")
    filters = []
    if camera:
        dims = next(stream for stream in probe(base)["streams"] if stream["codec_type"] == "video")
        camera_dims = next(stream for stream in probe(companion)["streams"] if stream["codec_type"] == "video")
        camera_w, camera_h = camera_dims["width"], camera_dims["height"]
        mask = work / "camera-mask.png"
        rounded_mask(mask, camera_w, camera_h)
        args += ["-loop", "1", "-framerate", "30", "-i", mask]
        journal = folder / "layout.json"
        layout = json.loads(journal.read_text(encoding="ascii")) if journal.is_file() else []
        graph = camera_filter(layout, dims["width"], dims["height"], camera_w, camera_h, 3 if system else 2, overlay)
        filters.append(graph)
        video_options = ["-map", "[video]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p"]
    else:
        video_options = ["-map", "0:v:0", "-c:v", "copy"]
    mix, audio_options = audio_mix(audio_inputs, video=True)
    filters.extend(mix)
    if camera:
        # A long drag can exceed the Windows command-line limit. Journal values are typed integers.
        graph = work / "camera-composite.txt"
        graph.write_text(";".join(filters), encoding="ascii")
        args += ["-/filter_complex", graph]
    elif filters:
        args += ["-filter_complex", ";".join(filters)]
    args += video_options + audio_options + (["-shortest"] if audio_inputs else [])
    media.render([*args, "-movflags", "+faststart", "-f", "mp4", stage], lambda: None)
    result = probe(stage)
    if not any(stream["codec_type"] == "video" for stream in result["streams"]) or (
        audio_inputs and not any(stream["codec_type"] == "audio" for stream in result["streams"])
    ):
        raise ProjectError("recording_missing_track", 422)


def assemble_system_only_or_camera(companion, system, mime, output, microphone):
    system = pcm_companion(system, output.parent, "system.wav")
    video = mime.startswith("video/")
    if not video and not microphone:
        system.replace(output)
        return
    if not video:
        companion = pcm_companion(companion, output.parent, "microphone.wav")
    args = ["-i", companion, "-i", system]
    inputs = (["[0:a:0]"] if microphone else []) + ["[1:a:0]"]
    filters, audio_options = audio_mix(inputs, video=video)
    if filters:
        args += ["-filter_complex", ";".join(filters)]
    if video:
        args += ["-map", "0:v:0", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
                 "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0", "-movflags", "+faststart", "-shortest"]
    MediaTools().render([*args, *audio_options, output], lambda: None)
    streams = {stream["codec_type"] for stream in probe(output)["streams"]}
    if "audio" not in streams or video and "video" not in streams:
        raise ProjectError("recording_missing_track", 422)
