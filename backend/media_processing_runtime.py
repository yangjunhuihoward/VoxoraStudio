"""Offline workers for speech boundaries and forced alignment of supplied text."""

from importlib.metadata import version
from pathlib import Path
import json
import sys
import wave


RATE = 16000


def offline(event, arguments):
    if event in {"socket.connect", "socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyname_ex"}:
        raise RuntimeError("The media worker requires local assets")


def read_pcm(source):
    import numpy as np

    with wave.open(str(source), "rb") as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, RATE):
            raise ValueError("Expected 16 kHz mono PCM audio")
        return np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2").astype(np.float32) / 32768


def speech_ranges(model, audio):
    import numpy as np
    import onnxruntime as ort

    if ort.__version__ != "1.32.0":
        raise ValueError("Unverified Silero runtime")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    # The small, sequential VAD model is inexpensive on one CPU thread.
    runner = ort.InferenceSession(model.read_bytes(), sess_options=options, providers=["CPUExecutionProvider"])
    state = np.zeros((2, 1, 128), dtype=np.float32)
    context = np.zeros(64, dtype=np.float32)
    samplerate = np.asarray(RATE, dtype=np.int64)
    probability = []
    for offset in range(0, len(audio), 512):
        samples = audio[offset:offset + 512]
        samples = np.pad(samples, (0, 512 - len(samples))) if len(samples) != 512 else samples
        level, state = runner.run(None, {
            "input": np.concatenate((context, samples))[None, :], "state": state, "sr": samplerate,
        })
        context = samples[-64:]
        probability.append(float(level.item()))

    ranges = []
    start = stop = None
    for frame, level in enumerate(probability):
        position = frame * 512
        if level >= 0.50:
            if start is None:
                start = position
            stop = None
        elif level < 0.35 and start is not None:
            if stop is None:
                stop = position
            if position - stop >= 0.16 * RATE:
                if stop - start >= 0.16 * RATE:
                    ranges.append([start, stop])
                start = stop = None
    if start is not None and len(audio) - start >= 0.16 * RATE:
        ranges.append([start, stop if stop is not None else len(audio)])
    return [[first / RATE, last / RATE] for first, last in ranges]




def main():
    work = Path(sys.argv[1])
    request = json.loads((work / "request.json").read_text(encoding="utf-8"))
    sys.addaudithook(offline)
    audio = read_pcm(work / "audio.wav")
    model = Path(request["model"])
    if request["tool"] == "silero-vad":
        result = {"speech": speech_ranges(model, audio)}
    else:
        raise ValueError("Unknown media worker")
    (work / "result.json").write_text(json.dumps(result, allow_nan=False), encoding="utf-8")


if __name__ == "__main__":
    main()
