"""Local audio-to-audio conversion. No provider sees a script or network credentials."""
import shutil
import time
import wave
from typing import Protocol
from database import ProjectError
from production_engines import CHATTERBOX, LOCAL_MODELS

class Converter(Protocol):
    def convert(self, sources, directory, check): ...

class ChatterboxConverter:
    def __init__(self, production, project, target, digest, check):
        self.core = production
        definition = LOCAL_MODELS[CHATTERBOX]
        self.digest = digest
        if not production.engines.model_status(CHATTERBOX, definition)[1]:
            raise ProjectError("model_not_ready", 422)
        self.reference, _, _ = production.services.voices.synthesis(
            str(target), production.services.workflow.voices(), check, include_language=True)
        self.signature = ["chatterbox-vc-v1", project, definition.revision,
                          definition.runtime_version, digest(self.reference, check)]
        self.seconds = 0
        self.hits = 0
        self.durations = []

    def convert(self, sources, directory, check):
        start = time.monotonic()
        work = directory / "conversion"
        work.mkdir()
        self.core.describe(directory, "converting_voice", 0, len(sources))
        cache = self.core.media_processing
        results = []
        missing = []
        for i, path in enumerate(sources):
            check()
            key = cache.cache_file("converted", self.signature + [self.digest(path, check)], "wav")
            result = work / f"voice-{i}.wav"
            results.append(result)
            if key.is_file():
                shutil.copyfile(key, result)
                self.hits += 1
            else:
                shutil.copyfile(path, work / f"input-{len(missing)}.wav")
                missing.append((result, key))
        if missing:
            self.core.media.voice_reference_pcm(self.reference, work / "reference.wav", check)
            self.core.engines.local(CHATTERBOX, work, "convert_voice", check, count=len(missing))
            for i, (result, key) in enumerate(missing):
                (work / f"converted-{i}.wav").rename(result)
        for original, result in zip(sources, results, strict=True):
            check()
            def seconds(path):
                with wave.open(str(path), "rb") as wav:
                    return wav.getnframes() / wav.getframerate()
            before, after = seconds(original), seconds(result)
            if not 0 < after <= 121 or abs(before-after) > max(.2, before*.05):
                raise ProjectError("timing_mismatch", 422)
            self.durations.append((before, after))
        for result, key in missing:
            cache.remember(key, result)
        self.seconds += time.monotonic() - start
        return results
