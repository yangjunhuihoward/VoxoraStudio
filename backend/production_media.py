"""Scoped FFmpeg subprocesses for the first production workflow."""

from array import array
import json
import math
import os
import shutil
import subprocess
import sys
import time
import wave
import psutil
from pathlib import Path
from tempfile import TemporaryFile

from database import ProjectError


class Cancelled(Exception):
    pass


def execute(arguments, check, *, timeout=1800, environment=None, measured=None, on_failure=None, process_tree=False,
            progress_file=None, idle_timeout=900):
    started = time.monotonic()
    last_progress, last_change = -1.0, started
    with TemporaryFile() as output, TemporaryFile() as errors:
        with subprocess.Popen(
            [os.fspath(arg) for arg in arguments], stdin=subprocess.DEVNULL,
            stdout=output, stderr=errors, env=environment,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ) as process:
            peak = 0
            cpu_by_pid = {}
            cpu_sample_at, cpu_sample_seconds, peak_cpu_percent = started, 0.0, 0.0
            monitor = psutil.Process(process.pid) if measured is not None or process_tree else None
            try:
                while process.poll() is None:
                    check()
                    if measured is not None:
                        try:
                            memory = monitor.memory_info()
                            children = monitor.children(recursive=True) if process_tree else []
                            if process_tree:
                                memory_total = memory.rss
                                for child in children:
                                    try:
                                        memory_total += child.memory_info().rss
                                    except psutil.NoSuchProcess:
                                        pass
                            else:
                                memory_total = getattr(memory, "peak_wset", memory.rss)
                            peak = max(peak, memory_total)
                            current = time.monotonic()
                            if current - cpu_sample_at >= 1:
                                for worker in [monitor, *children]:
                                    try:
                                        times = worker.cpu_times()
                                        cpu_by_pid[worker.pid] = times.user + times.system
                                    except psutil.NoSuchProcess:
                                        pass
                                cpu_seconds = sum(cpu_by_pid.values())
                                peak_cpu_percent = max(peak_cpu_percent, 100 * (cpu_seconds - cpu_sample_seconds) /
                                                       (current - cpu_sample_at) / (os.cpu_count() or 1))
                                cpu_sample_at, cpu_sample_seconds = current, cpu_seconds
                        except psutil.Error:
                            pass
                    current = time.monotonic()
                    if progress_file is not None:
                        try:
                            value = float(progress_file.read_text(encoding="ascii"))
                            if last_progress < value <= 1:
                                last_progress, last_change = value, current
                        except (OSError, ValueError):
                            pass
                    if current - started >= timeout or (progress_file is not None and current - last_change >= idle_timeout):
                        raise ProjectError("timeout")
                    time.sleep(0.15)
            finally:
                if process.poll() is None:
                    descendants = []
                    if process_tree:
                        try:
                            descendants = monitor.children(recursive=True)
                        except psutil.NoSuchProcess:
                            pass
                    process.kill()
                    process.wait()
                    for child in reversed(descendants):
                        try:
                            child.kill()
                        except psutil.NoSuchProcess:
                            pass
                    if descendants:
                        psutil.wait_procs(descendants, timeout=3)
            if process.returncode:
                failure = None
                if on_failure is not None:
                    size = errors.seek(0, os.SEEK_END)
                    errors.seek(max(0, size - 8192))
                    failure = on_failure(process.returncode, errors.read(8192))
                raise ProjectError(failure or "worker_failed")
            if measured is not None:
                measured.update(elapsed_seconds=round(time.monotonic() - started, 3), peak_working_set=peak or None,
                                sampled_cpu_seconds=round(cpu_sample_seconds, 3),
                                peak_cpu_percent=round(min(100, peak_cpu_percent), 1))
        output.seek(0)
        return output.read(2 * 1024 * 1024)


class MediaTools:
    def __init__(self, runtimes=None):
        if runtimes is None and os.name == "nt" and getattr(sys, "frozen", False):
            from storage import data_root, safe_child
            runtimes = safe_child(data_root(), "runtimes")
        if runtimes is not None and os.name == "nt":
            from release_media_pair import DIRECTORY, discover_pair

            if os.path.lexists(runtimes / DIRECTORY):
                # A present but damaged managed installation must never be executed.
                try:
                    self.ffmpeg, self.ffprobe = discover_pair(runtimes)
                except (OSError, ProjectError, ValueError, TypeError):
                    self.ffmpeg = self.ffprobe = None
                return
        self.ffmpeg = self.discover("ffmpeg")
        self.ffprobe = self.discover("ffprobe")

    @staticmethod
    def discover(name):
        location = shutil.which(name)
        if location:
            try:
                output = execute([location, "-version"], lambda: None, timeout=5)
                if output.startswith(f"{name} version ".encode()):
                    return Path(location).resolve(), output.splitlines()[0].decode("ascii", errors="replace")
            except (OSError, ProjectError):
                pass
        return None

    @property
    def ready(self):
        return bool(self.ffmpeg and self.ffprobe)

    def probe(self, source, check):
        if not self.ready:
            raise ProjectError("media_tools_missing", 503)
        output = execute([self.ffprobe[0], "-v", "error", "-protocol_whitelist", "file",
                          "-show_entries", "format=duration:stream=codec_type,duration", "-of", "json", source], check)
        metadata = json.loads(output)
        try:
            duration = float(metadata["format"]["duration"])
        except (KeyError, TypeError, ValueError):
            raise ProjectError("invalid_input", 422) from None
        if not math.isfinite(duration) or not 0 < duration <= 3600:
            raise ProjectError("invalid_input", 422)
        return duration, {entry["codec_type"] for entry in metadata.get("streams", [])}

    def inspect_video(self, source, check):
        if not self.ready:
            raise ProjectError("media_tools_missing", 503)
        try:
            metadata = json.loads(execute([
                self.ffprobe[0], "-v", "error", "-protocol_whitelist", "file", "-of", "json",
                "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,duration,start_time:stream_disposition=attached_pic",
                source,
            ], check, timeout=15))
            streams = metadata.get("streams", [])
            video = next(s for s in streams if s["codec_type"] == "video" and not s.get("disposition", {}).get("attached_pic"))
            duration = float(video.get("duration") or metadata["format"]["duration"])
            if not math.isfinite(duration) or duration <= 0 or not video["width"] or not video["height"]:
                raise ValueError()
            return {**video, "duration": duration,
                    "video_end": duration + float(video.get("start_time", 0)) if "duration" in video else duration,
                    "track_count": sum(s["codec_type"] == "audio" for s in streams), "audio": any(s["codec_type"] == "audio" for s in streams),
                    "subtitles": any(s["codec_type"] == "subtitle" for s in streams)}
        except (ValueError, TypeError, KeyError, StopIteration, ProjectError) as exc:
            if isinstance(exc, ProjectError) and exc.code != "worker_failed":
                raise
            raise ProjectError("invalid_video", 422) from None

    def render(self, arguments, check):
        if not self.ready:
            raise ProjectError("media_tools_missing", 503)
        execute([self.ffmpeg[0], "-hide_banner", "-nostdin", "-loglevel", "error", "-n",
                 "-protocol_whitelist", "file", *arguments], check)

    def extract(self, source, output, check, *, rate=16000):
        self.render(["-i", source, "-map", "0:a:0", "-vn", "-ac", "1",
                     "-ar", str(rate), "-c:a", "pcm_s16le", output], check)

    def voice_reference_pcm(self, source, output, check):
        """Measure peaks after the model's channel mix and resampler, before quantizing."""
        floating = output.with_suffix(".f32")
        try:
            self.render(["-i", source, "-map", "0:a:0", "-vn",
                         "-af", "aresample=24000:out_chlayout=mono:out_sample_fmt=flt:rematrix_maxval=1",
                         "-f", "f32le", floating], check)
            peak = 0.0
            with floating.open("rb") as stream:
                while block := stream.read(192_000):
                    check()
                    samples = array("f")
                    samples.frombytes(block)
                    if sys.byteorder != "little":
                        samples.byteswap()
                    peak = max(peak, abs(min(samples)), abs(max(samples)))
            if not math.isfinite(peak):
                raise ProjectError("invalid_input", 422)
            if peak < 1:
                self.extract(source, output, check, rate=24000)
            else:
                level = 10 ** (-1 / 20) / peak
                self.render(["-f", "f32le", "-ar", "24000", "-ac", "1", "-i", floating,
                             "-af", f"volume={level:.9f}", "-c:a", "pcm_s16le", output], check)
        finally:
            floating.unlink(missing_ok=True)

    def synchronize(self, parts, source_duration, output, check, report=lambda fraction: None):
        """Place mono segments on their original clock without dropping speech."""
        if any(second[1] < first[2] for first, second in zip(parts, parts[1:])):
            raise ProjectError("timing_overlap", 422)
        rate = 48000
        cursor = 0
        total = round(source_duration * rate)
        with wave.open(str(output), "wb") as joined:
            joined.setparams((1, 2, rate, 0, "NONE", "not compressed"))

            def silence(frames):
                while frames:
                    check()
                    count = min(frames, rate)
                    joined.writeframes(b"\0\0" * count)
                    frames -= count

            for index, (part, start, end) in enumerate(parts):
                check()
                position = round(start * rate / 1000)
                limit = min(total, round(end * rate / 1000))
                if position < cursor or limit <= position:
                    raise ProjectError("timing_overlap", 422)
                duration, _ = self.probe(part, check)
                speed = max(1.0, duration * rate / (limit - position))
                if speed > 1.2:
                    raise ProjectError("timing_mismatch", 422)
                normalized = output.with_name(f"{output.stem}-normalized-{index}.wav")
                self.render(["-i", part, "-af", f"atempo={speed:.8f},alimiter=limit=0.95:level=0:latency=1",
                             "-ac", "1", "-ar", str(rate), "-c:a", "pcm_s16le", normalized], check)
                with wave.open(str(normalized), "rb") as samples:
                    frames = samples.getnframes()
                    if frames > limit - position + rate // 50:
                        raise ProjectError("timing_mismatch", 422)
                    if position + frames > total:
                        raise ProjectError("timing_mismatch", 422)
                    silence(position - cursor)
                    while chunk := samples.readframes(rate):
                        check()
                        joined.writeframes(chunk)
                cursor = position + frames
                report((index + 1) / len(parts))
            silence(total - cursor)

    @staticmethod
    def join_speech(parts, output, check):
        with wave.open(str(output), "wb") as destination:
            for index, part in enumerate(parts):
                with wave.open(str(part), "rb") as samples:
                    if index == 0:
                        destination.setparams(samples.getparams())
                    elif samples.getparams()[:3] != destination.getparams()[:3]:
                        raise ProjectError("output_unavailable")
                    while chunk := samples.readframes(48000):
                        check()
                        destination.writeframes(chunk)

    def mux(self, source, audio, output, check, *, transcode=False):
        video_options = ["-c:v", "libx264", "-preset", "fast", "-pix_fmt", "yuv420p"] if transcode else ["-c:v", "copy"]
        self.render(["-i", source, "-i", audio, "-map", "0:v:0", "-map", "1:a:0",
                     "-map_metadata", "-1", "-map_chapters", "-1", *video_options, "-c:a", "aac",
                     "-b:a", "192k", "-movflags", "+faststart", output], check)
