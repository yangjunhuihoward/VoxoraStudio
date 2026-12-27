"""Fixed first-install offers for the independent Windows release."""
import hashlib
import os
import shutil
from storage import safe_child
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock

from database import ProjectError
from model_updates import ModelUpdates
from release_policy import cleared
from release_deepfilter import DEEPFILTER_KEY, MANIFEST as DEEPFILTER_MANIFEST
from release_kokoro import KOKORO_KEY, MANIFEST as KOKORO_MANIFEST
import release_kokoro
from release_vision import MANIFESTS as VISION_MANIFESTS, NUMPY as VISION_NUMPY, WORKSPACE_BYTES as VISION_WORKSPACE
from release_chatterbox import KEY as CHATTERBOX_KEY, MANIFEST as CHATTERBOX_MANIFEST, UPSTREAM as CHATTERBOX_UPSTREAM

LOCAL_KITS = {KOKORO_KEY: ("kokoro-delivery-v1", KOKORO_MANIFEST),
              DEEPFILTER_KEY: ("deepfilter-delivery-v1", DEEPFILTER_MANIFEST),
              **{key: (f"vision-delivery-{key[0]}-v1", manifest) for key, manifest in VISION_MANIFESTS.items()},
              CHATTERBOX_KEY: ("chatterbox-delivery-v1", CHATTERBOX_MANIFEST)}
from worker_install import provision
from worker_lock import RUNTIME, WHISPER_SMALL, WHISPER_TURBO

SMALL = ("whisper-small", "536b0662742c02347bc0e980a01041f333bce120")
TURBO = ("whisper-large-v3-turbo", "0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf")
SILERO = ("silero-vad", "63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01")
SILERO_SOURCE = "https://github.com/snakers4/silero-vad"
SILERO_FILES = ((
    f"https://raw.githubusercontent.com/snakers4/silero-vad/{SILERO[1]}/src/silero_vad/data/silero_vad.onnx",
    2204103,
    "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
),)
TREE = "1aa3e8b635114541ef3dce6931588d0681c2630ec8908f7cce21926474586217"


def verify_tree(root, check, expected=TREE, *, alternate=None):
    if os.name == "nt" and root.is_absolute() and not root.drive.startswith(("\\\\?\\", "\\\\.\\")):
        # Windows can silently omit long descendants when globbing an ordinary path.
        path = str(root)
        root = Path("\\\\?\\UNC\\" + path[2:] if path.startswith("\\\\") else "\\\\?\\" + path)
    h = hashlib.sha256()
    files = []
    for path in root.rglob("*"):
        check()
        if path.is_symlink() or path.is_junction():
            raise ProjectError("runtime_version", 422)
        if path.is_file():
            files.append(path)
    for path in sorted(files, key=lambda p: p.relative_to(root).as_posix()):
        check()
        h.update(path.relative_to(root).as_posix().encode() + b"\0")
        with path.open("rb") as stream:
            h.update(hashlib.file_digest(stream, "sha256").digest())
    if h.hexdigest() not in (expected, alternate):
        raise ProjectError("runtime_version", 422)


class ReleaseUpdates(ModelUpdates):
    def __init__(self, catalog, packages):
        super().__init__(catalog, packages)
        self.install_lock = Lock()

    def approved_media(self, key):
        return key == SILERO and key in self.catalog.media_versions and cleared(key[0], *key)

    def check_media_worker(self, tool, python, check):
        if tool == SILERO[0]:
            if not self.approved_media(SILERO) or python != self.paths(SILERO)[1]:
                raise ProjectError("unsupported_processing_model", 422)
            verify_tree(python.parent, check)
        for key in VISION_MANIFESTS:
            if tool == key[0]:
                from release_vision import verify_vision
                if not cleared(tool, *key) or python != self.catalog.media.runtime(tool):
                    raise ProjectError("unsupported_processing_model", 422)
                verify_vision(python, check)
                return

    def paths(self, key):
        if key == SILERO:
            return (self.catalog.media.model(key[0], self.catalog.media_versions[key]),
                    self.engines.paths(*self.catalog.local[SMALL])[1])
        return self.engines.paths(*self.catalog.local[key])

    @staticmethod
    def model_entries(key):
        return {SILERO: SILERO_FILES, SMALL: WHISPER_SMALL, TURBO: WHISPER_TURBO}[key]

    def check_worker(self, engine, definition, model, python, operation, check):
        key = definition.id, definition.revision
        if key == CHATTERBOX_KEY:
            from release_chatterbox import check_chatterbox
            return check_chatterbox(self, engine, definition, model, python, operation, check)
        from release_kokoro import check_kokoro
        if key == KOKORO_KEY:
            check_kokoro(self, engine, definition, model, python, operation, check)
            return
        if (engine != "faster-whisper" or key not in (SMALL, TURBO)
                or not cleared(engine, *key) or operation not in ("probe", "transcribe")):
            raise ProjectError("unsupported_processing_model", 422)
        expected_model, expected_python = self.paths(key)
        preparing = (key == TURBO and operation == "probe" and model.name == "model"
                     and model.parent.parent == expected_model.parent
                     and model.parent.name.startswith("turbo-install-"))
        if python != expected_python or model != expected_model and not preparing:
            raise ProjectError("unsupported_processing_model", 422)
        # Explicit verification and first use after restart recheck the independent tree.
        entries = self.model_entries(key)
        files = [python] + [model / item[0].rsplit("/", 1)[1] for item in entries]
        signature = tuple((p, p.stat().st_size, p.stat().st_mtime_ns) for p in files)
        if operation != "probe" and getattr(self, "_verified", None) == signature:
            return
        self._verified = None
        verify_tree(python.parent, check)
        for url, size, expected in entries:
            check()
            file = model / url.rsplit("/", 1)[1]
            if file.is_symlink() or not file.is_file() or file.stat().st_size != size:
                raise ProjectError("model_not_ready", 422)
            with file.open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
                    raise ProjectError("model_not_ready", 422)
        self._verified = signature

    def local_delivery(self, key):
        try:
            folder = safe_child(self.engines.storage.paths["cache"], LOCAL_KITS[key][0])
            manifest = safe_child(folder, "model.json")
            return folder if manifest.is_file() else None
        except (OSError, ValueError):
            return None

    def supports(self, key, *, check_only=False):
        return os.name == "nt" and not check_only and (
            key in (SMALL, TURBO) and cleared('faster-whisper', *key) or self.approved_media(key)
            or key in LOCAL_KITS and cleared(key[0], *key) and (
                self.local_delivery(key) is not None or key == KOKORO_KEY and release_kokoro.split_delivery_available()
            )
        )

    def can_verify(self, key, installed):
        return installed and (self.supports(key) or key in LOCAL_KITS and cleared(key[0], *key))

    def import_attested_component(self, source, manifest, check, report):
        if manifest == CHATTERBOX_MANIFEST:
            from release_chatterbox import install_chatterbox
            return install_chatterbox(self, source, check, report)
        for key, expected in VISION_MANIFESTS.items():
            if manifest == expected:
                from release_vision import install_vision
                return install_vision(self, key, source, check, report)
        if manifest == KOKORO_MANIFEST:
            from release_kokoro import install_kokoro
            return install_kokoro(self, source, manifest, check, report)
        if manifest == DEEPFILTER_MANIFEST:
            from release_deepfilter import install_deepfilter
            return install_deepfilter(self, source, check, report)
        from release_media_pair import MANIFEST as MEDIA_MANIFEST, install_pair
        if manifest == MEDIA_MANIFEST:
            media = self.catalog.media.media
            media.ffmpeg, media.ffprobe = install_pair(self.engines.storage.paths["runtimes"], source, check, report)
            return
        raise ProjectError("unsupported_processing_model", 422)

    def supports_offline(self, key):
        return False

    def remember_offline_review(self, key, candidate):
        # The compiled offer is available offline. Never trust cached replacements.
        return None

    def artifact_cache(self):
        return safe_child(self.engines.storage.paths["cache"], "quick-install-v1")

    def needed(self, key):
        model, python = self.paths(key)
        if os.path.lexists(model):
            raise ProjectError("model_revision_conflict", 409)
        files = self.model_entries(key)
        return files if python.is_file() else RUNTIME + files

    def kokoro_downloads(self):
        if not release_kokoro.split_delivery_available() or self.local_delivery(KOKORO_KEY):
            return ()
        _, definition = self.catalog.local[KOKORO_KEY]
        return release_kokoro.acquisition_entries(definition)

    def remaining_bytes(self, entries):
        cache = self.artifact_cache()
        return sum(size for _, size, digest in entries
                   if not (path := safe_child(cache, digest)).is_file() or path.stat().st_size != size)

    def quick_plan(self, record, media):
        if not self.supports(SMALL) or not record:
            return None
        silero = self.engines.registry.models.get(SILERO) if self.approved_media(SILERO) else None
        records = [(SMALL, record)] + ([(SILERO, silero)] if silero else [])
        for key in LOCAL_KITS:
            if key == CHATTERBOX_KEY:
                continue
            item = self.engines.registry.models.get(key)
            if item and cleared(key[0], *key) and (item.ready or self.supports(key)):
                records.append((key, item))
        entries = tuple(dict.fromkeys(entry for key, item in records if key not in LOCAL_KITS and not item.installed
                                       and not self.catalog.states[key[0]].removed
                                      for entry in self.needed(key)))
        if any(key == KOKORO_KEY and not (item.installed or self.catalog.states[key[0]].removed)
               for key, item in records):
            entries += self.kokoro_downloads()
        vision_pending = any(key in VISION_MANIFESTS and not (item.ready or self.catalog.states[key[0]].removed)
                             for key, item in records)
        if vision_pending and not self.catalog.media.runtime("opencv-tracking").is_file():
            entries += (VISION_NUMPY,)
        remaining = self.remaining_bytes(entries)
        # Budget for retained verified downloads, staging copies and expanded files.
        # This is a conservative preflight budget, not an estimate of final installed size.
        installed_budget = 1_000_000_000 if entries else 0
        disk_budget = (sum(x[1] for x in entries) + remaining + installed_budget) if entries else 0
        for key, item in records:
            if key in LOCAL_KITS and key not in VISION_MANIFESTS and not (item.ready or self.catalog.states[key[0]].removed):
                disk_budget += 1_000_000_000 if key == KOKORO_KEY else 50_000_000
        if vision_pending:
            disk_budget += VISION_WORKSPACE
        return dict(
                    steps=[dict(model=key[0], revision=key[1], ready=item.ready, installed=item.installed,
                                removed=self.catalog.states[key[0]].removed)
                           for key, item in records],
                    ready=all(item.ready or self.catalog.states[key[0]].removed for key, item in records),
                    download_bytes=remaining, workspace_bytes=disk_budget,
                    free_bytes=shutil.disk_usage(self.engines.storage.paths["cache"]).free,
                    ffmpeg_detected=bool(media.ffmpeg), ffprobe_detected=bool(media.ffprobe))

    def acquisition_candidate(self, key):
        if not self.supports(key):
            raise ProjectError("unsupported_processing_model", 422)
        if key == KOKORO_KEY:
            hub = "https://huggingface.co/hexgrad/Kokoro-82M"
            downloads = self.kokoro_downloads()
            if downloads == (release_kokoro.VC_REDIST,):
                return dict(revision=key[1], source=downloads[0][0],
                            license="Microsoft Visual C++ Redistributable",
                            license_url="https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist",
                            bytes=self.remaining_bytes(downloads),
                            restrictions=["Downloads the pinned Microsoft prerequisite. Install it separately, then retry Kokoro."])
            return dict(revision=key[1], source=release_kokoro.KOKORO_HTTPS_ORIGIN if downloads else f"{hub}/tree/{key[1]}",
                        license="Apache-2.0", license_url=f"{hub}/blob/{key[1]}/README.md",
                        bytes=self.remaining_bytes(downloads),
                        restrictions=["Installs the fixed Kokoro runtime and matching GPL corresponding source.",
                                      "Online setup uses a separately installed Microsoft Visual C++ x64 prerequisite.",
                                      "使用本地提供的 Kokoro 安装文件及匹配的 GPL 对应源码。"])
        if key == DEEPFILTER_KEY:
            info = self.catalog.media_versions[key]
            return dict(revision=key[1], source=info.source, license=info.weights_license,
                        license_url=info.source, bytes=0,
                        restrictions=["Installs the fixed local Windows executable with its notices."])
        if key == CHATTERBOX_KEY:
            from release_chatterbox import model_downloads
            _, definition = self.catalog.local[key]
            entries = model_downloads(definition)
            if not self.paths(key)[1].is_file():
                entries += CHATTERBOX_UPSTREAM
            hub = f"https://huggingface.co/{definition.repository}"
            return dict(revision=key[1], source=f"{hub}/tree/{key[1]}", license="MIT",
                        license_url=f"{hub}/blob/{key[1]}/README.md", bytes=self.remaining_bytes(entries),
                        restrictions=["Fetches the fixed model from Resemble AI and the exact PyTorch and NumPy publisher wheels. Keep the corresponding-source archive."])
        if key in VISION_MANIFESTS:
            info = self.catalog.media_versions[key]
            ready_runtime = self.catalog.media.runtime(key[0]).is_file()
            return dict(revision=key[1], source=info.source, license=info.source_license,
                        license_url=info.source, bytes=0 if ready_runtime else self.remaining_bytes((VISION_NUMPY,)),
                        restrictions=["Installs the fixed vision kit and fetches the pinned NumPy wheel from PyPI."])
        entries = self.needed(key)
        if key == SILERO:
            return dict(revision=key[1], source=f"{SILERO_SOURCE}/tree/{key[1]}", license="MIT",
                        license_url=f"{SILERO_SOURCE}/blob/{key[1]}/LICENSE",
                        restrictions=["Uses the shared, verified Python AI runtime. Keep the MIT notice.",
                                      "使用共用的已验证 Python AI 运行环境。请保留 MIT 许可声明。"],
                        bytes=self.remaining_bytes(entries))
        hub = ("https://huggingface.co/dropbox-dash/faster-whisper-large-v3-turbo" if key == TURBO
               else "https://huggingface.co/Systran/faster-whisper-small")
        return dict(revision=key[1], source=hub + "/tree/" + key[1], license="MIT",
                    license_url=hub + "/blob/" + key[1] + "/README.md",
                    restrictions=["Includes an isolated CPU runtime from GitHub and PyPI. Keep all notices.",
                                  "包含从 GitHub 和 PyPI 下载的独立 CPU 运行环境。请保留所有许可声明。"],
                    bytes=self.remaining_bytes(entries))

    def install(self, key, plan, check, report):
        while not self.install_lock.acquire(timeout=0.1):
            check()
        try:
            self.install_verified(key, plan, check, report)
        finally:
            self.install_lock.release()

    def install_verified(self, key, plan, check, report):
        check()
        current = self.acquisition_candidate(key)
        # Other authorized installs can satisfy shared-runtime artifacts while an offer waits.
        if current["bytes"] > plan["bytes"] or any(
                value != plan.get(name) for name, value in current.items() if name != "bytes"):
            raise ProjectError("model_update_expired", 409)
        if key in LOCAL_KITS:
            delivery = self.local_delivery(key)
            if delivery is not None:
                if key == CHATTERBOX_KEY:
                    from release_chatterbox import install_chatterbox
                    return install_chatterbox(self, delivery, check, report, download=True)
                if key in VISION_MANIFESTS:
                    from release_vision import install_vision
                    return install_vision(self, key, delivery, check, report, download=True)
                return self.import_attested_component(delivery, LOCAL_KITS[key][1], check, report)
            if key == KOKORO_KEY and release_kokoro.split_delivery_available():
                from release_kokoro import download_kokoro
                cache = self.artifact_cache()
                if shutil.disk_usage(cache.parent).free < 1_000_000_000 + plan["bytes"]:
                    raise ProjectError("model_disk_space", 422)
                cache.mkdir(exist_ok=True)
                return download_kokoro(self, cache, check, report, plan["bytes"])
            raise ProjectError("model_not_ready", 422)
        model, python = self.paths(key)
        received = 0

        def progress(size):
            nonlocal received
            received += size
            report("downloading", received, plan["bytes"])

        entries = self.needed(key)
        cache = self.artifact_cache()
        budget = sum(x[1] for x in entries) + plan["bytes"] + 1_000_000_000
        if shutil.disk_usage(cache.parent).free < budget:
            raise ProjectError("model_disk_space", 422)
        cache.mkdir(exist_ok=True)
        if not python.is_file():
            provision(python.parent, True, check, progress, cache=cache)
        report("installing", received, plan["bytes"])
        if key == TURBO:
            with TemporaryDirectory(prefix="turbo-install-", dir=model.parent) as tmp:
                work = Path(tmp)
                staged = work / "model"
                provision(staged, False, check, progress, cache=cache, model_entries=WHISPER_TURBO)
                engine, definition = self.catalog.local[key]
                report("verifying", received, plan["bytes"])
                self.engines.local(engine, work, "probe", check, definition=definition,
                                   model_directory=staged, update_probe=True)
                check()
                (staged / "voxora-ready.json").write_bytes(self.engines.model_signature(definition, staged, python))
                staged.rename(model)
        elif key == SILERO:
            # Publish only a tree whose exact model and runtime passed inference.
            model.parent.mkdir(parents=True, exist_ok=True)
            with TemporaryDirectory(prefix="silero-install-", dir=model.parent) as tmp:
                work = Path(tmp)
                staged = work / "model"
                provision(staged, False, check, progress, cache=cache, model_entries=SILERO_FILES)
                report("verifying", received, plan["bytes"])
                self.probe_candidate(key, self.catalog.media_versions[key], work, staged, check)
                check()
                staged.rename(model)
        else:
            provision(model, False, check, progress, cache=cache, model_entries=self.model_entries(key))
            report("verifying", received, plan["bytes"])
            try:
                with TemporaryDirectory(dir=self.engines.storage.paths["processing"]) as tmp:
                    self.verify(key, Path(tmp), check)
            finally:
                self.catalog.refresh(key[0])
        state = self.catalog.states[key[0]]
        self.catalog.persist(key[0], state.activate(key[1], record_date=True))
