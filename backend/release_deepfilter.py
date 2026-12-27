"""Install and probe the fixed DeepFilterNet3 Windows CLI with its notices."""
import logging
import math
import os
import struct
import wave
from pathlib import Path
from tempfile import TemporaryDirectory

from database import ProjectError
from file_state import retry_sharing
from model_updates import copy_offline_artifact
from release_media_pair import select_installed_pin
from production_media import execute
from release_policy import cleared
from storage import safe_child

log = logging.getLogger("voxora")

DEEPFILTER_KEY = ("deepfilternet", "978576aa8400552a4ce9730838c635aa30db5e61")
MANIFEST = {"adapter": "release-deepfilter", "id": DEEPFILTER_KEY[0], "revision": DEEPFILTER_KEY[1]}


LEGACY_BINARY = ("deep-filter.exe", 28650496, "ba058ef395fea2350f0ef2575e3083ae824bb59fc38b192d4a0b718ae588d761")


def installed_files(directory, pins):
    return tuple(select_installed_pin(directory, pin, LEGACY_BINARY) if pin[0] == LEGACY_BINARY[0] else pin
                 for pin in pins)


def probe_deepfilter(work, model, files, check):
    for name, size, digest in files:
        copy_offline_artifact(safe_child(model, name), None, size, digest, digest, check, lambda _: None)
    source = work / "probe.wav"
    rate = 48000
    with wave.open(str(source), "wb") as audio:
        audio.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        samples = [int(2000 * math.sin(i * 2 * math.pi * 220 / rate)) for i in range(rate * 2)]
        audio.writeframes(struct.pack(f"<{len(samples)}h", *samples))
    destination = work / "output"
    destination.mkdir()
    execute([safe_child(model, "deep-filter.exe"), "--compensate-delay", "--atten-lim-db", "9",
             "--output-dir", destination, source], check, process_tree=True, timeout=45)
    with wave.open(str(safe_child(destination, source.name)), "rb") as audio:
        if (audio.getframerate() != rate or audio.getnchannels() != 1 or audio.getsampwidth() != 2
                or abs(audio.getnframes() - rate * 2) > rate * 0.035
                or not any(audio.readframes(audio.getnframes()))):
            raise ProjectError("model_not_ready", 422)


def publish_verified_path(source, destination, check):
    # Windows can retain a directory or executable handle just after the probe
    # exits. Retry the no-overwrite rename while the verified payload is staged.
    def publish():
        check()
        return source.rename(destination)

    try:
        retry_sharing(publish)
    except PermissionError as error:
        if getattr(error, "winerror", None) not in (5, 32, 33):
            raise
        log.warning("deepfilter.publish_files_locked winerror=%s", error.winerror)
        raise ProjectError("model_runtime_files_locked", 409) from None


def install_deepfilter(updates, source, check, report):
    if os.name != "nt" or not cleared(DEEPFILTER_KEY[0], *DEEPFILTER_KEY):
        raise ProjectError("unsupported_processing_model", 422)
    catalog = updates.catalog
    definition = catalog.media_versions[DEEPFILTER_KEY]
    destination = catalog.media.model(DEEPFILTER_KEY[0], definition)
    binary_name = "deep-filter.exe"
    binary = safe_child(destination, binary_name)
    # Deletion removes the executable and deliberately keeps its notices.
    # Reinstall into that directory without overwriting any retained file.
    reuse_notices = destination.is_dir()
    if os.path.lexists(binary) or os.path.lexists(destination) and not reuse_notices:
        raise ProjectError("model_revision_conflict", 409)
    with TemporaryDirectory(prefix="deepfilter-import-", dir=destination.parent) as tmp:
        work = Path(tmp)
        staged = work / "native"
        staged.mkdir()
        total = sum(size for _, size, _ in definition.files)
        copied = 0

        def progress(size):
            nonlocal copied
            copied += size
            report("copying", copied, total)

        for name, size, digest in definition.files:
            copy_offline_artifact(safe_child(source, name), safe_child(staged, name), size, digest,
                                  digest, check, progress)
        report("verifying", copied, total)
        probe_deepfilter(work, staged, definition.files, check)
        check()
        if reuse_notices:
            for name, size, digest in definition.files:
                if name == binary_name:
                    continue
                retained = safe_child(destination, name)
                if os.path.lexists(retained):
                    copy_offline_artifact(retained, None, size, digest, digest, check, lambda _: None)
                else:
                    publish_verified_path(safe_child(staged, name), retained, check)
            check()
            publish_verified_path(safe_child(staged, binary_name), binary, check)
        else:
            publish_verified_path(staged, destination, check)
    state = catalog.states[DEEPFILTER_KEY[0]]
    catalog.persist(DEEPFILTER_KEY[0], state.activate(DEEPFILTER_KEY[1], record_date=True))
