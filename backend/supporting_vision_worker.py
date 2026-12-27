"""Process media in the optional vision runtime. No network access is needed."""

from collections import deque
from fractions import Fraction
import json
import os
from pathlib import Path
import sys
import subprocess

# Bound allocation for externally selected images before importing OpenCV.
os.environ["OPENCV_IO_MAX_IMAGE_PIXELS"] = "40000000"
import cv2
import numpy as np

MAX_TEXT_OBSERVATIONS = 2000


class PairedFrames:
    """Read frames through the core's verified FFmpeg pair, without OpenCV codecs."""

    def __init__(self, tools, source):
        ffmpeg, ffprobe = tools
        metadata = subprocess.run([
            ffprobe, "-v", "error", "-protocol_whitelist", "file", "-select_streams", "V:0",
            "-show_entries", "stream=width,height,avg_frame_rate", "-of", "json", source,
        ], check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=15)
        stream, = json.loads(metadata.stdout)["streams"]
        self.width, self.height = stream["width"], stream["height"]
        self.rate = Fraction(stream["avg_frame_rate"])
        if not (0 < self.width * self.height <= 40_000_000 and 0 < self.rate <= 240):
            raise ValueError("Invalid video geometry or frame rate")
        self.size = self.width * self.height * 3
        self.count = 0
        self.process = subprocess.Popen([
            ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-xerror",
            "-protocol_whitelist", "file,pipe", "-noautorotate", "-i", source,
            "-map", "0:V:0", "-an", "-sn", "-dn", "-vf", f"fps={self.rate}",
            "-pix_fmt", "bgr24", "-f", "rawvideo", "pipe:1",
        ], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)

    def read(self):
        data = self.process.stdout.read(self.size)
        if not data and self.process.wait(timeout=15) == 0:
            return False, None
        if len(data) != self.size:
            raise ValueError("Paired FFmpeg produced an incomplete frame")
        self.count += 1
        return True, np.frombuffer(data, dtype=np.uint8).reshape(self.height, self.width, 3)

    def release(self):
        if self.process.poll() is None:
            self.process.kill()
        self.process.stdout.close()
        self.process.wait(timeout=15)


class PairedWriter:
    def __init__(self, ffmpeg, output, rate, width, height):
        self.process = subprocess.Popen([
            ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-n",
            "-f", "rawvideo", "-pix_fmt", "bgr24", "-video_size", f"{width}x{height}",
            "-framerate", str(rate), "-i", "pipe:0", "-an", "-c:v", "mpeg4",
            "-pix_fmt", "yuv420p", output,
        ], stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)

    def isOpened(self):
        return self.process.poll() is None

    def write(self, frame):
        self.process.stdin.write(frame.tobytes())

    def release(self):
        try:
            self.process.stdin.close()
            if self.process.wait(timeout=30):
                raise ValueError("Paired FFmpeg could not write the vertical output")
        finally:
            if self.process.poll() is None:
                self.process.kill()
                self.process.wait(timeout=15)


def paired_scenes(source, tools):
    from scenedetect import ContentDetector, FrameTimecode
    from scenedetect.scene_manager import compute_downscale_factor

    detector = ContentDetector(min_scene_len="0.28s")
    reader = PairedFrames(tools, source)
    starts = [0.0]
    factor = compute_downscale_factor(max(reader.width, reader.height))
    try:
        while (frame := reader.read())[0]:
            image = frame[1]
            if factor > 1:
                image = cv2.resize(image, (round(reader.width / factor), round(reader.height / factor)))
            starts.extend(cut.seconds for cut in detector.process_frame(
                FrameTimecode(reader.count - 1, fps=reader.rate), image))
    finally:
        reader.release()
    end = float(reader.count / reader.rate)
    if not reader.count:
        raise ValueError("No video frames")
    if len(starts) > 1 and end - starts[-1] < .28:
        starts.pop()
    return {"scenes": [{"start": start, "end": stop}
                       for start, stop in list(zip(starts, starts[1:] + [end]))[:2000]]}


def scenes(source):
    from scenedetect import ContentDetector, detect

    detector = ContentDetector(min_scene_len="0.28s")
    intervals = detect(str(source), detector, start_in_scene=True)
    if len(intervals) > 1:
        final_start, final_end = intervals[-1]
        if final_end.get_seconds() - final_start.get_seconds() < .28:
            intervals[-2:] = [(intervals[-2][0], final_end)]
    return {"scenes": [{"start": start.get_seconds(), "end": end.get_seconds()}
                       for start, end in intervals[:2000]]}




def capture(source):
    reader = cv2.VideoCapture(str(source))
    if not reader.isOpened():
        reader.release()
        raise ValueError("Could not open source video")
    fps = reader.get(cv2.CAP_PROP_FPS)
    if not np.isfinite(fps) or fps <= 0:
        reader.release()
        raise ValueError("No video frame rate")
    return reader, fps






def face_detector():
    asset = Path(cv2.__file__).parent / "data" / "haarcascade_frontalface_default.xml"
    classifier = cv2.CascadeClassifier(str(asset))
    if classifier.empty():
        raise ValueError("Bundled OpenCV face cascade is unavailable")
    return classifier


def find_faces(detector, gray):
    faces = detector.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=4, minSize=(22, 22))
    if len(faces) or gray.shape[1] <= 480:
        return faces
    # A second scale helps the Haar cascade with smaller, lower-contrast faces.
    ratio = 480 / gray.shape[1]
    resized = cv2.resize(gray, (480, round(gray.shape[0] * ratio)))
    smaller = detector.detectMultiScale(resized, scaleFactor=1.1, minNeighbors=5, minSize=(24, 24))
    return np.asarray(smaller) / ratio


def tracking_box(candidates, kind, focus, crop_width, crop_height):
    if kind == "face":
        left = min(x for x, _, _, _ in candidates)
        top = min(y for _, y, _, _ in candidates)
        right = max(x + w for x, _, w, _ in candidates)
        bottom = max(y + h for _, y, _, h in candidates)
        if right - left <= crop_width * .9 and bottom - top <= crop_height * .9:
            return left, top, right - left, bottom - top
        if focus and focus[0] == kind:
            _, x, y, _, _ = focus
            return min(candidates, key=lambda box: (box[0] + box[2] / 2 - x)**2 + (box[1] + box[3] / 2 - y)**2)
    return max(candidates, key=lambda box: box[2] * box[3])


def crop(source, output, tools=None):
    detector = face_detector()
    motion = cv2.createBackgroundSubtractorMOG2(detectShadows=False)
    if tools:
        reader = PairedFrames(tools, source)
        fps = float(reader.rate)
    else:
        reader, fps = capture(source)
    writer = None
    center = None
    targets = deque(maxlen=5)
    focus = None
    previous_gray = None
    observations = {"face": 0, "object": 0, "center": 0}
    try:
        index = 0
        while True:
            ok, image = reader.read()
            if not ok:
                break
            height, width = image.shape[:2]
            if writer is None:
                unit = min(width // 18, height // 32, 40)
                if unit < 1:
                    raise ValueError("Source video is too small for 9:16 output")
                output_width, output_height = unit * 18, unit * 32
                window_width = min(width, round(height * 9 / 16))
                window_height = min(height, round(width * 16 / 9))
                writer = (PairedWriter(tools[0], output, reader.rate, output_width, output_height) if tools
                          else cv2.VideoWriter(str(output), cv2.VideoWriter_fourcc(*"mp4v"), fps,
                                               (output_width, output_height)))
                if not writer.isOpened():
                    raise ValueError("Could not start vertical video writer")
            scale = min(1, 640 / width)
            gray = cv2.cvtColor(cv2.resize(image, (round(width * scale), round(height * scale))), cv2.COLOR_BGR2GRAY)
            foreground = motion.apply(gray)
            if index % max(1, round(fps / 5)) == 0 or focus is None:
                faces = find_faces(detector, gray)
                candidates, kind = faces, "face"
                if not len(faces):
                    contours, _ = cv2.findContours(foreground, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                    candidates = [cv2.boundingRect(c) for c in contours
                                  if gray.size * .008 < cv2.contourArea(c) < gray.size * .45]
                    kind = "object"
                if len(candidates):
                    x, y, w, h = tracking_box(candidates, kind, focus, window_width * scale, window_height * scale)
                    focus = (kind, x + w / 2, y + h / 2, w, h)
                else:
                    focus = None
            elif previous_gray is not None:
                _, x, y, w, h = focus
                points = np.array([[[x, y]]], dtype=np.float32)
                moved, status, _ = cv2.calcOpticalFlowPyrLK(previous_gray, gray, points, None)
                if moved is not None and status[0, 0] and np.isfinite(moved).all():
                    focus = (focus[0], *map(float, moved[0, 0]), w, h)
            previous_gray = gray
            kind, x, y, w, h = focus or ("center", width * scale / 2, height * scale / 2, 0, 0)
            observations[kind] += 1
            targets.append((x / scale, y / scale))
            goal = np.median(targets, axis=0)
            center = goal if center is None else .86 * center + .14 * goal
            if focus:
                position = np.array([x, y]) / scale
                margins = np.maximum(0, (np.array([window_width, window_height]) - np.array([w, h]) / scale) / 2 - 8)
                center = np.clip(center, position - margins, position + margins)
            left = max(0, min(width - window_width, round(center[0] - window_width / 2)))
            top = max(0, min(height - window_height, round(center[1] - window_height / 2)))
            frame = image[top:top + window_height, left:left + window_width]
            writer.write(cv2.resize(frame, (output_width, output_height)))
            index += 1
    finally:
        reader.release()
        if writer is not None:
            writer.release()
    if not sum(observations.values()) or not output.is_file() or output.stat().st_size == 0:
        raise ValueError("No vertical video was produced")
    return {"tracking_frames": observations, "width": output_width, "height": output_height}


def main():
    cv2.setNumThreads(2)
    action, source, *arguments = sys.argv[1:]
    source = Path(source)
    if action == "verify":
        tool = arguments[0] if arguments else None
        if tool in (None, "pyscenedetect"):
            import scenedetect

            if scenedetect.__version__ != "0.7.4":
                raise ValueError("Unexpected PySceneDetect version")
        if tool in (None, "opencv-tracking"):
            face_detector()
        if cv2.__version__ != (arguments[1] if len(arguments) > 1 else "4.12.0"):
            raise ValueError("Unexpected OpenCV version")
        print("Pinned vision runtime and checkpoints initialized")
        return
    tools = None
    if len(arguments) >= 3 and arguments[-3] == "--paired-media":
        tools = tuple(Path(arg) for arg in arguments[-2:])
        arguments = arguments[:-3]
    result_path = Path(arguments[0])
    if action == "scenes":
        result = paired_scenes(source, tools) if tools else scenes(source)
    elif action == "vertical":
        result = crop(source, Path(arguments[1]), tools)
    else:
        raise ValueError("Unknown vision action")
    result_path.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding="utf-8")


if __name__ == "__main__":
    main()
