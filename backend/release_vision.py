"""Fixed Windows vision kit with publisher-sourced NumPy dependencies."""
import os
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory

from database import ProjectError
from model_updates import copy_offline_artifact
from release_runtime_files import unpack
from release_media_pair import DIRECTORY, installed_pair_pins, select_installed_pin, verify_file
from release_policy import cleared
from storage import safe_child
from supporting_tools import SCENES, TRACKING, VISION_TOOLS, marker
from worker_install import cached_fetch

KEYS = tuple((tool, VISION_TOOLS[tool].revision) for tool in (TRACKING, SCENES))
MANIFESTS = {key: {"adapter": "release-vision", "id": key[0], "revision": key[1]} for key in KEYS}
RUNTIME = ("vision-win-x64.zip", 29721497, "e4b5584e7a4d023e73c3c4aeac35fcb72c358949f31d21b80ed453baf677cedd")
SOURCE = ("vision-correspondence.zip", 98443973, "7346c4ea568ab94fa033499facfdd025229206d84bffc08828795c147656ceaa")
TREE = "1e96b13c6b3961c234c1c430344d408d262be9ffa8b8d2e56ac50e4eb9027b47"
LEGACY_SOURCE = ("vision-correspondence.zip", 98441758, "8c1e540f44c95558ccb1c1f419303cf567aa47a653a996a1a3be5c875c034c53")
LEGACY_TREE = "99dfa44b64a62d586b43e9c3a8804d36e67521a3628cdb33bf5f4cf097086643"
NUMPY = (
    "https://files.pythonhosted.org/packages/36/fa/8c9210162ca1b88529ab76b41ba02d433fd54fecaf6feb70ef9f124683f1/numpy-2.2.6-cp312-cp312-win_amd64.whl",
    12614190, "c1f9540be57940698ed329904db803cf7a402f3fc200bfe599334c9bd84a40b2",
)
NUMPY_NAME = NUMPY[0].rsplit("/", 1)[-1]
NUMPY_PREFIXES = {"numpy", "numpy.libs", "numpy-2.2.6.dist-info"}
WORKSPACE_BYTES = 512_000_000


def require_pair(media, runtimes, check):
    paired = safe_child(runtimes, DIRECTORY)
    if not media.ready or any(tool[0].parent != paired for tool in (media.ffmpeg, media.ffprobe)):
        raise ProjectError("media_tools_missing", 503)
    _, binaries = installed_pair_pins(paired)
    for item in binaries:
        verify_file(paired, item, check)
    return media.ffmpeg[0], media.ffprobe[0]


def verify_vision(python, check):
    from release_updates import verify_tree

    directory = python.parent.parent
    source = select_installed_pin(directory, SOURCE, LEGACY_SOURCE)
    verify_file(directory, source, check)
    verify_tree(python.parent, check, LEGACY_TREE if source == LEGACY_SOURCE else TREE)


def install_vision(updates, key, source, check, report, *, download=False):
    if os.name != "nt" or key not in MANIFESTS or not cleared(key[0], *key):
        raise ProjectError("unsupported_processing_model", 422)
    catalog = updates.catalog
    media = catalog.media
    runtimes = updates.engines.storage.paths["runtimes"]
    require_pair(media.media, runtimes, check)
    tool, revision = key
    model = media.model(tool, catalog.media_versions[key])
    python = media.runtime(tool)
    runtime = python.parent.parent
    if os.path.lexists(model):
        raise ProjectError("model_revision_conflict", 409)
    if shutil.disk_usage(runtimes).free < WORKSPACE_BYTES:
        raise ProjectError("model_disk_space", 422)
    if not os.path.lexists(runtime):
        with TemporaryDirectory(prefix="vi-", dir=runtimes) as tmp:
            stage = Path(tmp)
            environment = stage / "environment"
            interpreter = environment / "python"
            interpreter.mkdir(parents=True)
            received = 0
            total = RUNTIME[1] + SOURCE[1] + NUMPY[1]

            def progress(size):
                nonlocal received
                received += size
                report("copying", received, total)

            for item, root in ((RUNTIME, stage), (SOURCE, environment)):
                name, size, digest = item
                copy_offline_artifact(safe_child(source, name), safe_child(root, name), size, digest, digest,
                                      check, progress)
            numpy = safe_child(stage, NUMPY_NAME)
            if download:
                cache = updates.artifact_cache()
                cache.mkdir(exist_ok=True)
                cached_fetch(NUMPY, stage, cache, check, progress)
            else:
                copy_offline_artifact(safe_child(source, NUMPY_NAME), numpy, NUMPY[1], NUMPY[2], NUMPY[2],
                                      check, progress)
            unpack(stage / RUNTIME[0], interpreter, check)
            unpack(numpy, interpreter / "Lib/site-packages", check, prefixes=NUMPY_PREFIXES)
            report("verifying", received, total)
            verify_vision(interpreter / "python.exe", check)
            check()
            environment.rename(runtime)
    with TemporaryDirectory(prefix="vision-install-", dir=model.parent) as tmp:
        media.execute_worker(tool, "supporting_vision_worker.py", ["verify", tmp, tool, "4.15.0-dev"], check)
        (Path(tmp) / "installed.txt").write_bytes(marker(tool))
        check()
        Path(tmp).rename(model)
    catalog.persist(tool, catalog.states[tool].activate(revision, record_date=True))
