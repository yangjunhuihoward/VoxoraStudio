"""Acquire the fixed Kokoro assets and verify independent Windows runtimes."""
import os
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import quote, urlsplit
from zipfile import ZipFile

from database import ProjectError
from kokoro_runtime_lock import UPSTREAM, VC_REDIST
from model_updates import copy_offline_artifact
from production_engines import artifact_path
from release_policy import cleared
from release_kokoro_split import ESPEAK_BINARY, ESPEAK_SOURCE, SPLIT_TREE, SPLIT_TREE_V1, assemble_runtime, vc_runtime_ready
from storage import safe_child
from worker_install import cached_fetch

KOKORO_KEY = ("kokoro-82m", "f3ff3571791e39611d31c381e3a41a3af07b4987")
RUNTIME_ARCHIVE = 'kokoro-ort1320-win-x64.zip'
SOURCE_ARCHIVE = 'espeak-1.52.0-ipa-corresponding-source.zip'
ARTIFACTS = {'espeak-1.52.0-ipa-corresponding-source.zip': (23090394, '1ebf35629483da73824db1ad4b99c0d857ef9922da6e8406a9311c638603f162'), 'kokoro-ort1320-win-x64.zip': (89976125, '5b873f329812e9e8dac226c2fb1bde89ed5e1226775c34af347b1ec9e59ca3b8')}
RUNTIME_TREE = '070cc0a5f86afd2b16294d9b84e6c72b0742f250e1ee9613c43190c538f12857'
NOTICES = (('LICENSE-Kokoro-Apache-2.0.txt', 10847, 'a60eea817514531668d7e00765731449fe14d059d3249e0bc93b36de45f759f2'), ('NOTICE-Kokoro.txt', 517, '6ab2105271ab4e46417bd87ffb4ee05498e2e2b7983b1839003f782a5d09f661'))
MANIFEST = {"adapter": "release-kokoro", "id": KOKORO_KEY[0], "revision": KOKORO_KEY[1]}


# Reviewed public release tags. Existing artifact pins enforce exact bytes
# independently of the repository's release or tag settings.
KOKORO_HTTPS_ORIGIN = "https://github.com/yangjunhuihoward/voxora-model-assets/releases/download/kokoro-win-x64-v1"
KOKORO_ESPEAK_HTTPS_ORIGIN = "https://github.com/yangjunhuihoward/voxora-model-assets/releases/download/kokoro-espeak-win-x64-v2"


def asset_entries(paths, origin):
    url = urlsplit(origin)
    if (url.scheme != "https" or not url.hostname or url.username or url.password
            or url.query or url.fragment or not url.path or not url.path.strip("/")):
        raise ValueError("Invalid fixed Kokoro distribution origin")
    # Release assets share one flat namespace. Keep the logical kit paths for installation.
    release_assets = url.hostname == "github.com"
    if release_assets:
        parts = url.path.strip("/").split("/")
        if (len(parts) != 5 or parts[2:4] != ["releases", "download"]
                or any(not part or part in {".", ".."} for part in parts)):
            raise ValueError("Expected a versioned GitHub Releases download directory")
    return [
        (relative, (f"{origin.rstrip('/')}/{quote(relative.replace('/', '--') if release_assets else relative)}",
                    size, sha))
        for relative, size, sha in paths
    ]


def download_entries(definition, origin, espeak_origin=None):
    paths = [(f"model/{name}", size, sha) for name, size, sha in definition.pinned_artifacts()]
    entries = asset_entries([*paths, *NOTICES], origin)
    if espeak_origin is not None:
        entries.extend(asset_entries([ESPEAK_SOURCE, ESPEAK_BINARY],
                                     espeak_origin))
        entries.extend((f"upstream/{entry[0].rsplit('/', 1)[1]}", entry) for entry in UPSTREAM.values())

    return entries


def acquisition_entries(definition):
    if not vc_runtime_ready():
        return (VC_REDIST,)
    return tuple(entry for _, entry in download_entries(definition, KOKORO_HTTPS_ORIGIN,
                                                        KOKORO_ESPEAK_HTTPS_ORIGIN))


def split_delivery_available():
    return KOKORO_HTTPS_ORIGIN is not None and KOKORO_ESPEAK_HTTPS_ORIGIN is not None


def download_kokoro(updates, cache, check, report, total):
    if not split_delivery_available():
        raise ProjectError("model_not_ready", 422)
    received = 0

    def progress(size):
        nonlocal received
        received += size
        report("downloading", received, total)

    if not vc_runtime_ready():
        prerequisite = safe_child(cache.parent, "kokoro-prerequisites")
        prerequisite.mkdir(exist_ok=True)
        with TemporaryDirectory(prefix="vc-", dir=prerequisite) as folder:
            verified = cached_fetch(VC_REDIST, Path(folder), cache, check, progress)
            check()
            verified.replace(prerequisite / verified.name)
        # Installing a machine-wide Microsoft prerequisite requires a separate user action.
        raise ProjectError("runtime_missing", 422)

    _, definition = updates.catalog.local[KOKORO_KEY]
    with TemporaryDirectory(prefix="kokoro-download-", dir=cache.parent) as folder:
        delivery = Path(folder)
        for name, entry in download_entries(definition, KOKORO_HTTPS_ORIGIN, KOKORO_ESPEAK_HTTPS_ORIGIN):
            destination = artifact_path(delivery, name)
            destination.parent.mkdir(parents=True, exist_ok=True)
            fetched = cached_fetch(entry, destination.parent, cache, check, progress)
            if fetched != destination:
                fetched.rename(destination)
        install_kokoro(updates, delivery, MANIFEST, check, report, split=True)


def verify_runtime(runtime, check):
    from release_updates import verify_tree
    python = safe_child(runtime, "python")
    source, size, digest = ESPEAK_SOURCE
    if os.path.lexists(safe_child(runtime, source)):
        verify_tree(python, check, SPLIT_TREE)
    else:
        source = SOURCE_ARCHIVE
        size, digest = ARTIFACTS[source]
        verify_tree(python, check, RUNTIME_TREE, alternate=SPLIT_TREE_V1)
    copy_offline_artifact(safe_child(runtime, source), None, size, digest, digest, check, lambda _: None)


def check_kokoro(updates, engine, definition, model, python, operation, check):
    expected_model, expected_python = updates.paths(KOKORO_KEY)
    preparing = (operation == "probe" and model.parent.parent == expected_model.parent
                 and model.parent.name.startswith("kokoro-import-") and model.name == "model")
    if (engine != KOKORO_KEY[0] or not cleared(engine, *KOKORO_KEY)
            or python != expected_python or operation not in {"probe", "synthesize"}
            or model != expected_model and not preparing):
        raise ProjectError("unsupported_processing_model", 422)
    verify_runtime(python.parent.parent, check)
    if operation == "synthesize":
        for name, size, digest in definition.pinned_artifacts():
            copy_offline_artifact(artifact_path(model, name), None, size, digest, digest, check, lambda _: None)


def install_kokoro(updates, source, manifest, check, report, *, split=False):
    if os.name != "nt" or manifest != MANIFEST or not cleared(KOKORO_KEY[0], *KOKORO_KEY):
        raise ProjectError("unsupported_processing_model", 422)
    engines = updates.engines
    engine, definition = updates.catalog.local[KOKORO_KEY]
    model, python = updates.paths(KOKORO_KEY)
    runtime = python.parent.parent
    if any(shutil.disk_usage(folder).free < 1_000_000_000 for folder in (model.parent, runtime.parent)):
        raise ProjectError("model_disk_space", 422)
    if os.path.lexists(model):
        raise ProjectError("model_revision_conflict", 409)
    artifacts = definition.pinned_artifacts()
    source_archive, source_size, source_digest = ESPEAK_SOURCE if split else (SOURCE_ARCHIVE, *ARTIFACTS[SOURCE_ARCHIVE])
    total = sum(size for _, size, _ in (*artifacts, *NOTICES)) + source_size
    if not split:
        total += ARTIFACTS[RUNTIME_ARCHIVE][0]
    copied = 0

    def progress(size):
        nonlocal copied
        copied += size
        report("copying", copied, total)

    with TemporaryDirectory(prefix="kokoro-import-", dir=model.parent) as directory:
        work = Path(directory)
        staged = work / "model"
        staged.mkdir()
        for name, size, digest in artifacts:
            dest = artifact_path(staged, name)
            dest.parent.mkdir(exist_ok=True)
            copy_offline_artifact(artifact_path(source, "model/" + name), dest, size, digest,
                                  digest, check, progress)
        for name, size, digest in NOTICES:
            copy_offline_artifact(safe_child(source, name), safe_child(staged, name), size, digest,
                                  digest, check, progress)
        # Keep the staged interpreter path no deeper than its final path on Windows.
        with TemporaryDirectory(prefix="k-", dir=runtime.parent) as runtime_dir:
            bundle = Path(runtime_dir)
            (bundle / "python").mkdir()
            if not os.path.lexists(runtime):
                copy_offline_artifact(safe_child(source, source_archive), bundle / source_archive,
                                      source_size, source_digest, source_digest, check, progress)
                if split:
                    report("installing", 0, 0)
                    assemble_runtime(source / "upstream", source, bundle / "python", check)
                else:
                    binary_archive = work / RUNTIME_ARCHIVE
                    size, digest = ARTIFACTS[RUNTIME_ARCHIVE]
                    copy_offline_artifact(safe_child(source, RUNTIME_ARCHIVE), binary_archive,
                                          size, digest, digest, check, progress)
                    with ZipFile(binary_archive) as archive:
                        for entry in archive.infolist():
                            check()
                            archive.extract(entry, bundle / "python")
                verify_runtime(bundle, check)
                check()
                bundle.rename(runtime)
            else:
                verify_runtime(runtime, check)
        job = work / "probe"
        job.mkdir()
        report("verifying", copied, total)
        engines.local(engine, job, "probe", check, definition=definition, model_directory=staged, update_probe=True)
        check()
        (staged / "voxora-ready.json").write_bytes(engines.model_signature(definition, staged, python))
        staged.rename(model)
    state = updates.catalog.states[engine]
    updates.catalog.persist(engine, state.activate(KOKORO_KEY[1], record_date=True))
