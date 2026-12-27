"""Install Chatterbox from an attested overlay and directly sourced publisher wheels."""
import os
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory

from database import ProjectError
from model_updates import copy_offline_artifact
from production_engines import CHATTERBOX, LOCAL_MODELS, artifact_path
from release_media_pair import select_installed_pin, verify_file
from release_policy import cleared
from release_runtime_files import unpack
from storage import safe_child
from worker_install import cached_fetch

KEY = (CHATTERBOX, LOCAL_MODELS[CHATTERBOX].revision)
MANIFEST = {"adapter": "release-chatterbox", "id": KEY[0], "revision": KEY[1]}
RUNTIME = ("chatterbox-runtime-overlay.zip", 239510340, "f9ea8ffe460829e8940e7a858eb1d90e0102fe5f1ab3a6e510c72af1a4c99487")
SOURCE = ("chatterbox-correspondence-and-notices.zip", 59210989, "c930a99949ff202d6885ddfad178dfa0766de54bc41edc7fed3c1132b1d9eea8")
LEGACY_SOURCE = ("chatterbox-correspondence-and-notices.zip", 59233052, "8098e49f845acf111cfd2961116050706e5cae9b9daf6f891239fbb933241b26")
TREE = "0524aaa5c5c14ab8d217a88592ef8a8cef5c9cd2573b76eed9da30c43c9d215a"
UPSTREAM = (
    ("https://files.pythonhosted.org/packages/16/2e/86f24451c2d530c88daf997cb8d6ac622c1d40d19f5a031ed68a4b73a374/numpy-1.26.4-cp312-cp312-win_amd64.whl",
     15517754, "08beddf13648eb95f8d867350f6a018a4be2e5ad54c8d8caed89ebca558b2818"),
    ("https://files.pythonhosted.org/packages/42/8d/a341a018b7f9d8ec5b67ae629936ace318968cd58b7cd0687388ca8adec0/torch-2.16.0-cp312-cp312-win_amd64.whl",
     132153894, "72066914976cd55cb3a56e4f82674f01683fcfb1e53d3403565ee5720b93d893"),
)
PREFIXES = {"functorch", "numpy", "numpy-1.26.4-cp312-cp312-win_amd64.whl", "numpy-1.26.4.dist-info",
            "numpy.libs", "torch", "torch-2.16.0.dist-info", "torchgen"}
WORKSPACE_BYTES = 9_000_000_000


def model_downloads(definition):
    origin = f"https://huggingface.co/{definition.repository}/resolve/{definition.revision}"
    return tuple((f"{origin}/{name}", size, sha) for name, size, sha in definition.pinned_artifacts())


def verify_runtime(interpreter, check):
    from release_updates import verify_tree

    directory = interpreter.parent.parent
    verify_file(directory, select_installed_pin(directory, SOURCE, LEGACY_SOURCE), check)
    verify_tree(interpreter.parent, check, TREE)


def check_chatterbox(updates, engine, definition, model, interpreter, operation, check):
    expected_model, expected_python = updates.paths(KEY)
    staging = (operation == "probe" and model.parent.parent == expected_model.parent
               and model.parent.name.startswith("chatterbox-install-") and model.name == "model")
    if (engine != CHATTERBOX or not cleared(engine, *KEY) or interpreter != expected_python
            or (model != expected_model and not staging)
            or operation not in {"probe", "synthesize", "convert_voice", "video_voice"}):
        raise ProjectError("unsupported_processing_model", 422)
    fingerprint = interpreter, interpreter.stat().st_mtime_ns
    if getattr(updates, "_chatterbox_runtime", None) != fingerprint:
        verify_runtime(interpreter, check)
        updates._chatterbox_runtime = fingerprint
    if operation != "probe" and not updates.engines.model_status(engine, definition)[1]:
        raise ProjectError("model_not_ready", 422)


def install_chatterbox(updates, source, check, report, *, download=False):
    if os.name != "nt" or not cleared(CHATTERBOX, *KEY):
        raise ProjectError("unsupported_processing_model", 422)
    _, definition = updates.catalog.local[KEY]
    engines = updates.engines
    model, python = updates.paths(KEY)
    runtime = python.parent.parent
    if os.path.lexists(model):
        raise ProjectError("model_revision_conflict", 409)
    if min(shutil.disk_usage(folder).free for folder in (model.parent, runtime.parent)) < WORKSPACE_BYTES:
        raise ProjectError("model_disk_space", 422)
    cache = updates.artifact_cache()
    if download:
        cache.mkdir(exist_ok=True)
    model_entries = model_downloads(definition)
    total = sum(size for _, size, _ in (RUNTIME, SOURCE, *UPSTREAM, *model_entries))
    received = 0

    def progress(size):
        nonlocal received
        received += size
        report("copying", received, total)

    def copy_from(folder, destination, entry):
        name, size, sha = entry
        copy_offline_artifact(artifact_path(folder, name), artifact_path(destination, name), size, sha, sha,
                              check, progress)

    if not os.path.lexists(runtime):
        with TemporaryDirectory(prefix="cb-", dir=runtime.parent) as tmp:
            stage = Path(tmp)
            kit = stage / "runtime"
            target = kit / "python"
            target.mkdir(parents=True)
            copy_from(source, stage, RUNTIME)
            copy_from(source, kit, SOURCE)
            unpack(stage / RUNTIME[0], target, check)
            for entry in UPSTREAM:
                url, size, sha = entry
                name = url.rsplit("/", 1)[-1]
                if download:
                    archive = cached_fetch(entry, stage, cache, check, progress)
                else:
                    copy_from(source, stage, (name, size, sha))
                    archive = stage / name
                unpack(archive, target / "Lib/site-packages", check, prefixes=PREFIXES)
            verify_runtime(target / "python.exe", check)
            check()
            kit.rename(runtime)
            updates._chatterbox_runtime = python, python.stat().st_mtime_ns
    with TemporaryDirectory(prefix="chatterbox-install-", dir=model.parent) as tmp:
        work = Path(tmp)
        staged = work / "model"
        staged.mkdir()
        for entry, pinned in zip(model_entries, definition.pinned_artifacts()):
            if download:
                cached_fetch(entry, staged, cache, check, progress)
            else:
                copy_from(source / "model", staged, pinned)
        report("verifying", received, total)
        result = engines.local(CHATTERBOX, work, "probe", check, definition=definition,
                               model_directory=staged, update_probe=True)
        check()
        staged.rename(model)
    engines.runtime_devices[CHATTERBOX] = set(result["devices"])
    updates.catalog.persist(KEY[0], updates.catalog.states[KEY[0]].activate(KEY[1], record_date=True))
