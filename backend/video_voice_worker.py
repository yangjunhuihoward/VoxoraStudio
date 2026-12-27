"""Offline waveform conversion in the installed speech environment. No text input."""
from importlib.util import module_from_spec, spec_from_file_location
import json
import math
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
from scipy.signal import resample_poly

RATE = 48000
FRAME = 480


def envelope(samples, step=FRAME):
    frames = samples[:len(samples) // step * step].reshape(-1, step)
    return np.sqrt(np.mean(frames ** 2, axis=1))


def intervals(mask):
    edges = np.diff(np.r_[0, mask, 0])
    return zip(np.flatnonzero(edges == 1).tolist(), np.flatnonzero(edges == -1).tolist())


def regions(x):
    energy = envelope(x)
    silence = [(a * FRAME, b * FRAME) for a, b in intervals(energy < .003) if b - a >= 20]
    # Split on long gaps, or on shorter pauses once a phrase is long enough.
    spans = []
    begin = 0
    for a, b in silence + [(len(x), len(x))]:
        if a == begin:
            begin = b
        elif b - a >= RATE or a - begin >= 10 * RATE or b == len(x):
            while a - begin > RATE * 24:
                low = (begin + 15 * RATE) // FRAME
                cut = (low + int(np.argmin(energy[low:low + 500]))) * FRAME
                spans.append((begin, cut))
                begin = cut
            if a > begin and np.max(np.abs(x[begin:a])) > .003:
                spans.append((begin, a))
            begin = b
    return silence, spans


def align(source, converted):
    a, b = envelope(source, 240), envelope(converted, 240)
    n = min(len(a), len(b))
    if n < 60:
        return 0
    def score(j):
        v, w = a[20:n-20], b[20+j:n-20+j]
        v, w = v - v.mean(), w - w.mean()
        return np.dot(v, w) / max(1e-12, np.linalg.norm(v) * np.linalg.norm(w))
    best = max(range(-19, 20), key=score)
    return best * 240 if score(best) > .35 else 0


def converter(engine, root, ref, device):
    if engine == "chatterbox-multilingual-v3":
        from chatterbox.vc import ChatterboxVC, S3Gen
        from safetensors.torch import load_file
        decoder = S3Gen()
        missing, extra = decoder.load_state_dict(load_file(str(root / "s3gen_v3.safetensors")), strict=False)
        if extra or set(missing).difference(decoder.ignore_state_dict_missing):
            raise ValueError("Incompatible speech checkpoint")
        model = ChatterboxVC(decoder.eval().to(device), device)
        model.set_target_voice(str(ref))
        return lambda path: (model.generate(audio=str(path)).cpu().numpy().flatten(), model.sr)
    raise ValueError("Unsupported converter")


def convert_segments(directory, model, count, progress):
    target = directory / "reference.wav"
    device = "cuda" if torch.cuda.is_available() else "cpu"
    torch.set_num_threads(min(6, torch.get_num_threads()))
    with torch.inference_mode():
        convert = converter("chatterbox-multilingual-v3", model, target, device)
        for index in range(count):
            speech, rate = convert(directory / f"input-{index}.wav")
            if rate <= 0 or not np.isfinite(speech).all() or not np.any(speech):
                raise ValueError("Invalid converted speech")
            sf.write(directory / f"converted-{index}.wav", speech, rate, subtype="PCM_16")
            progress((index + 1) / count)


def run(folder):
    torch.set_num_threads(min(6, torch.get_num_threads()))
    torch.manual_seed(42)
    request = json.loads((folder / "request.json").read_text(encoding="utf8"))
    x, rate = sf.read(folder / "original.wav", dtype="float32")
    ref, ref_rate = sf.read(folder / "reference.wav", dtype="float32")
    if rate != RATE or ref_rate != RATE or x.ndim != 1 or ref.ndim != 1:
        raise ValueError("Expected 48 kHz mono")
    levels = envelope(ref)
    start = max(range(30, len(levels)-1030, 5),
                key=lambda i: np.mean(levels[i:i+1000] > .011) - .2*(levels[i]+levels[i+999]), default=0)
    ref = ref[start*FRAME:(start+1000)*FRAME]
    if len(ref) < RATE or np.max(abs(ref)) < .001:
        raise ValueError("Unusable reference")
    prompt = folder / "prompt.wav"
    sf.write(prompt, ref * (.85 / np.max(abs(ref))), RATE)
    silence, spans = regions(x)
    if not spans:
        raise ValueError("No speech")
    origin = 0
    if request["preview"]:
        first, last = next((s for s in spans if s[1]-s[0] >= RATE), spans[0])
        origin = max(0, first - RATE // 4)
        x = x[origin:min(last+RATE//4, origin+10*RATE)]
        silence, spans = regions(x)
        if not spans:
            raise ValueError("No speech")
        sf.write(folder / "comparison.wav", x, RATE)
    spec = spec_from_file_location("tts_runtime_adapters", Path(__file__).with_name("tts_runtime_adapters.py"))
    adapter = module_from_spec(spec)
    spec.loader.exec_module(adapter)
    sys.addaudithook(adapter.block_network)
    adapter.restrict_chatterbox_images()
    runtime = Path(sys.executable).parent
    if runtime.name.lower() == "scripts":
        runtime = runtime.parent
    adapter.verify_runtime(request["engine"], runtime)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    convert = converter(request["engine"], Path(request["model_path"]), prompt, device)
    result = np.zeros(len(x), dtype=np.float32)
    handle = RATE // 4
    shifts = []
    with torch.no_grad():
        for index, (a, b) in enumerate(spans):
            # Pad even at the ends so model latency never cuts a phrase.
            clip = np.pad(x[max(0,a-handle):b+handle], (max(0, handle-a), max(0,b+handle-len(x))))
            if len(clip) < RATE:
                clip = np.pad(clip, (0, RATE-len(clip)))
            path = folder / "region.wav"
            sf.write(path, clip, RATE)
            raw, hz = convert(path)
            if abs(len(raw)/hz - len(clip)/RATE) > .15 or not np.isfinite(raw).all() or np.max(abs(raw)) < .001:
                raise ValueError("Unsafe conversion length or signal")
            g = math.gcd(hz, RATE)
            z = resample_poly(raw, RATE//g, hz//g)
            shift = align(clip, z)
            shifts.append(shift)
            z *= np.linalg.norm(clip) / max(np.linalg.norm(z), 1e-10)
            # Crossfade at forced cuts only. Each region is anchored independently.
            left = 480 if index and spans[index-1][1] == a else min(1920, a)
            right = 480 if index+1 < len(spans) and spans[index+1][0] == b else min(1920, len(x)-b)
            lo, hi = a-left, b+right
            take = handle + shift - left
            chunk = z[take:take+hi-lo]
            if take < 0 or len(chunk) != hi-lo:
                raise ValueError("Insufficient context")
            if left == 480 and index and spans[index-1][1] == a:
                chunk[:960] *= np.linspace(0, 1, 960)
            if right == 480 and index+1 < len(spans) and spans[index+1][0] == b:
                chunk[-960:] *= np.linspace(1, 0, 960)
            result[lo:hi] += chunk
            (folder / "progress").write_text(str(.1+.8*(index+1)/len(spans)))
    for a, b in silence:
        result[a+1920:b-1920] = 0
        result[a:a+1920] *= np.linspace(1, 0, 1920)
        result[b-1920:b] *= np.linspace(0, 1, 1920)
    result *= min(1, .85/max(1e-9, np.max(abs(result))))
    drops = (envelope(x) > .01) & (envelope(result) < .001)
    if not np.isfinite(result).all() or any(b-a > 20 for a, b in intervals(drops)):
        raise ValueError("Missing converted speech")
    sf.write(folder / "converted.wav", result, RATE, subtype="PCM_24")
    (folder / "result.json").write_text(json.dumps(dict(samples=len(result), start=origin, device=device,
        regions=len(spans), max_shift=max(map(abs, shifts), default=0))))


if __name__ == "__main__":
    run(Path(sys.argv[1]))
