"""Offline, data-only packages for a built-in runtime. No package code is executed."""

from hashlib import sha256
from datetime import datetime, timezone
import logging
import os
from pathlib import Path
import shutil
import stat
from tempfile import NamedTemporaryFile, TemporaryDirectory
from typing import Annotated, Literal

from pydantic import Field, HttpUrl, model_validator

from database import ProjectError
from production_engines import LOCAL_MODELS, WHISPER, LocalModel
from schemas import CommercialUse, Connection, License, LicenseRecord, ModelManifest, StrictModel
from storage import safe_child

MAX_MANIFEST = 256 * 1024
log = logging.getLogger("voxora")
MODEL_ID_PATTERN = r"^local-[a-z0-9][a-z0-9-]{0,47}$"
MODEL_ID = Annotated[str, Field(pattern=MODEL_ID_PATTERN)]
REVISION = Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9.-]{0,93}[a-z0-9]$|^[a-z0-9]$")]


class PackageFile(StrictModel):
    path: Literal["model.bin", "config.json", "tokenizer.json", "vocabulary.json", "vocabulary.txt", "preprocessor_config.json"]
    size_bytes: int = Field(gt=0, le=16 * 1024**3)
    sha256: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


class DependencyLicense(StrictModel):
    name: str = Field(min_length=1, max_length=120)
    identifier: str = Field(min_length=1, max_length=120)
    document: HttpUrl
    commercial_use: CommercialUse = CommercialUse.UNKNOWN
    redistribution: Literal["permitted", "restricted", "prohibited", "unknown"] = "unknown"

    def record(self):
        return LicenseRecord(kind="dependency", license=License(name=self.name, identifier=self.identifier,
            official_url=self.document, commercial_use=self.commercial_use, redistribution=self.redistribution))


class ModelPackage(StrictModel):
    schema_version: Literal[1]
    adapter: Literal["faster-whisper"]
    runtime_version: Literal["1.2.1"]
    id: MODEL_ID
    revision: REVISION
    name: str = Field(min_length=1, max_length=120)
    developer: str | None = Field(None, min_length=1, max_length=120)
    source: HttpUrl | None = None
    languages: list[Annotated[str, Field(pattern=r"^[a-z]{2,3}$")]] = Field(min_length=1, max_length=128)
    ram_mib: int | None = Field(None, gt=0)
    vram_mib: int | None = Field(None, gt=0)
    devices: set[Literal["cpu", "gpu"]] = {"cpu"}
    license: str = Field(min_length=1, max_length=120)
    license_document: HttpUrl | None = None
    terms: str = Field(min_length=1, max_length=2000)
    dependencies: list[DependencyLicense] = Field(default_factory=list, max_length=40)
    files: list[PackageFile] = Field(min_length=4, max_length=6)

    @model_validator(mode="after")
    def compatible_files(self):
        paths = {file.path for file in self.files}
        if (len(paths) != len(self.files) or not {"model.bin", "config.json", "tokenizer.json"} <= paths
                or len(paths & {"vocabulary.json", "vocabulary.txt"}) != 1 or "cpu" not in self.devices
                or len(set(self.languages)) != len(self.languages)):
            raise ValueError("Invalid Faster-Whisper package dependencies")
        if any(file.size_bytes > 32 * 1024**2 for file in self.files if file.path != "model.bin"):
            raise ValueError("Oversized supporting file")
        return self

    def definition(self):
        weight, = (item for item in self.files if item.path == "model.bin")
        return LocalModel(self.id, self.name, "", self.revision, self.runtime_version, self.license, "stt",
                          weight.path, weight.size_bytes, weight.sha256,
                          side_artifacts=tuple((file.path, file.size_bytes, file.sha256)
                                               for file in self.files if file != weight))


class PackageState(StrictModel):
    active: REVISION
    previous: REVISION | None = None
    enabled: bool = True
    removed: bool = False
    deleted: bool = False
    deletion_blobs: list[Annotated[str, Field(pattern=r"^sha256:[0-9a-f]{64}$")]] | None = None
    installed_dates: dict[REVISION, datetime] = Field(default_factory=dict)
    runtime_cleanup_pending: bool = False
    runtime_removed: bool = False
    free_space_change: int | None = None

    def activate(self, revision, *, record_date=True, preserve_enabled=False):
        dates = dict(self.installed_dates)
        if record_date and revision not in dates:
            dates[revision] = datetime.now(timezone.utc)
        return self.model_copy(update={"active": revision,
            "previous": None if self.deleted else self.active if self.active != revision else self.previous,
            "enabled": self.enabled if preserve_enabled and not self.deleted else True,
            "removed": False, "deleted": False, "deletion_blobs": None, "installed_dates": dates,
            "runtime_cleanup_pending": False, "runtime_removed": False, "free_space_change": None})

    def facts(self, eligible, estimate=None):
        date = self.installed_dates.get(self.active)
        estimated = None if date or not estimate else estimate()
        date = date or estimated
        return {"active": self.active, "previous": self.previous, "enabled": self.enabled, "removed": self.removed,
                "deleting": self.deletion_blobs is not None,
                "installed_at": date.isoformat() if date else None,
                "installed_at_estimated": estimated is not None,
                "can_rollback": bool(self.previous and not self.removed and eligible(self.previous))}


def windows_folder_date(folder):
    if os.name != "nt":
        return None
    try:
        info = folder.lstat()
        if stat.S_ISDIR(info.st_mode) and not info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            return datetime.fromtimestamp(info.st_birthtime, timezone.utc)
    except (OSError, OverflowError, ValueError):
        pass
    return None


def read_bounded(path: Path):
    with path.open("rb") as source:
        data = source.read(MAX_MANIFEST + 1)
    if len(data) > MAX_MANIFEST:
        raise ValueError("Package manifest is too large")
    return data


def atomic_write(destination: Path, data: bytes):
    with NamedTemporaryFile(dir=destination.parent, delete=False) as temporary:
        path = Path(temporary.name)
        try:
            temporary.write(data)
            temporary.flush()
            os.fsync(temporary.fileno())
            temporary.close()
            os.replace(path, destination)
        finally:
            temporary.close()
            path.unlink(missing_ok=True)


class ModelPackages:
    def __init__(self, engines):
        self.engines = engines
        configured = os.environ.get("VOXORA_MODEL_DIRECTORY")
        root = Path(configured) if configured else engines.storage.paths["models"]
        if not root.is_absolute() or root.is_symlink() or root.is_junction():
            root = engines.storage.paths["models"]
        self.directory = safe_child(root, "voxora-packages-v1")
        self.states: dict[str, PackageState] = {}
        self.versions: dict[tuple[str, str], ModelPackage] = {}

    def load(self):
        if WHISPER not in self.engines.enabled:
            return
        for entry in self.directory.glob("local-*/active.json"):
            try:
                folder = safe_child(self.directory, entry.parent.name)
                state = PackageState.model_validate_json(read_bounded(safe_child(folder, "active.json")))
                revisions = {}
                for revision in (state.active, state.previous):
                    if revision is None:
                        continue
                    item = self.read_version(folder, revision)
                    if item.id != folder.name or item.revision != revision:
                        raise ValueError("Package identity mismatch")
                    revisions[revision] = item
                self.states[folder.name] = state
                for item in revisions.values():
                    self.register(item)
                self.refresh(folder.name)
            except (OSError, ValueError, ProjectError):
                # Keep malformed user inventory from affecting the built-in catalog.
                log.warning("model_package.invalid_saved_inventory")

    def read_version(self, folder, revision):
        return ModelPackage.model_validate_json(read_bounded(safe_child(safe_child(folder, revision), "model.json")))

    def register(self, item):
        key = item.id, item.revision
        if key in self.versions:
            return
        registry = self.engines.registry
        existing = registry.models.get(key)
        if existing and existing.engine_id != WHISPER:
            raise ProjectError("invalid_model_package", 422)
        if existing:
            # Runnable package metadata comes only from the validated state and manifest.
            del registry.models[key]
        registry.register_model(ModelManifest(schema_version=1, id=item.id, name=item.name, engine_id=WHISPER,
            revision=item.revision, source="byom", source_url=item.source, capabilities={"stt"}, languages=item.languages,
            connection=Connection(id=WHISPER, runtime_instance_id=WHISPER),
            licenses=[LicenseRecord(kind="model_weights", license=License(identifier=item.license,
                official_url=item.license_document, commercial_use=CommercialUse.UNKNOWN, restrictions=[item.terms])),
                *(dependency.record() for dependency in item.dependencies)]))
        self.engines.models[WHISPER][key] = item.definition()
        self.versions[key] = item

    def path(self, item):
        return safe_child(safe_child(self.directory, item.id), item.revision)

    def refresh(self, model_id):
        state = self.states[model_id]
        for key, item in self.versions.copy().items():
            if item.id != model_id:
                continue
            installed, verified = self.engines.model_status(WHISPER, item.definition())
            active = state.active == item.revision and not (state.removed or state.deleted)
            devices = self.engines.package_devices(item.definition()) if verified else set()
            registry = self.engines.registry
            registry.models[key] = registry.models[key].model_copy(update={
                "installed": installed and not (state.removed or state.deleted), "ready": active and state.enabled and verified and bool(devices),
                "evaluation_only": True, "devices": devices, "managed_package": True,
                "package_selectable": active and state.enabled, "package_removed": state.removed or state.deleted,
                "active_revision": state.active == item.revision,
            })

    def persist(self, model_id, state):
        folder = safe_child(self.directory, model_id)
        destination = safe_child(folder, "active.json")
        atomic_write(destination, state.model_dump_json().encode())
        self.states[model_id] = state
        self.refresh(model_id)

    def import_package(self, source, check, *, payload=None, report=None, preserve_enabled=False):
        if WHISPER not in self.engines.enabled:
            raise ProjectError("runtime_missing", 422)
        source = Path(source)
        if (not source.is_absolute() or source.name.lower() != "model.json"
                or source.parent.resolve() != source.parent):
            raise ValueError("Expected local model.json")
        manifest = safe_child(source.parent, source.name)
        item = ModelPackage.model_validate_json(read_bounded(manifest) if payload is None else payload)
        report = report or (lambda *args: None)
        key = item.id, item.revision
        if any(owner == item.id and model.engine_id != WHISPER
               for (owner, _), model in self.engines.registry.models.copy().items()):
            raise ProjectError("invalid_model_package", 422)
        state = self.states.get(item.id)
        if state and state.deletion_blobs is not None:
            raise ProjectError("model_delete_pending")
        self.directory.mkdir(exist_ok=True)
        folder = safe_child(self.directory, item.id)
        folder.mkdir(exist_ok=True)
        destination = self.path(item)
        definition = item.definition()
        replacing_receipt = state is not None and state.deleted and destination.exists()
        if destination.exists() and not replacing_receipt:
            if self.read_version(folder, item.revision) != item:
                raise ProjectError("model_revision_conflict", 409)
            with TemporaryDirectory(prefix="probe-", dir=folder) as work:
                report("verifying")
                self.engines.local(WHISPER, Path(work), "probe", check, definition=definition,
                                   model_directory=destination, package_probe=True, package_cuda="gpu" in item.devices)
            check()
            report("installing")
        else:
            total = sum(file.size_bytes for file in item.files)
            if shutil.disk_usage(folder).free < total:
                raise ProjectError("model_disk_space", 422)
            copied = 0

            def progress(size):
                nonlocal copied
                copied += size
                report("copying", copied, total)

            with TemporaryDirectory(prefix="stage-", dir=folder) as temporary:
                stage = Path(temporary)
                model = stage / "weights"
                model.mkdir()
                for file in item.files:
                    self.copy_verified(safe_child(source.parent, file.path), model / file.path, file, check, progress)
                (model / "model.json").write_text(item.model_dump_json(), encoding="utf-8")
                report("verifying")
                self.engines.local(WHISPER, stage, "probe", check, definition=definition,
                                   model_directory=model, package_probe=True, package_cuda="gpu" in item.devices)
                check()
                report("installing")
                if replacing_receipt:
                    if (set(destination.iterdir()) != {safe_child(destination, "model.json")}
                            or self.read_version(folder, item.revision) != item):
                        raise ProjectError("model_revision_conflict", 409)
                    destination.rename(stage / "old-receipt")
                try:
                    model.rename(destination)
                except OSError:
                    if replacing_receipt:
                        (stage / "old-receipt").rename(destination)
                    raise
        self.register(item)
        self.persist(item.id, (state or PackageState(active=item.revision)).activate(item.revision,
            record_date=state is None or state.deleted or state.active != item.revision, preserve_enabled=preserve_enabled))
        return key

    @staticmethod
    def copy_verified(source, destination, file, check, progress):
        digest = sha256()
        if not source.is_file() or source.stat().st_size != file.size_bytes:
            raise ValueError("Invalid package artifact size")
        size = 0
        with source.open("rb") as original, destination.open("xb") as target:
            for block in iter(lambda: original.read(4 * 1024**2), b""):
                check()
                size += len(block)
                if size > file.size_bytes:
                    raise ValueError("Package artifact changed during import")
                digest.update(block)
                target.write(block)
                progress(len(block))
        if size != file.size_bytes or digest.hexdigest() != file.sha256:
            raise ValueError("Invalid package artifact digest")

    def change(self, model_id, action, expected_revision):
        state = self.states.get(model_id)
        if not state or state.active != expected_revision:
            raise ProjectError("model_revision_conflict", 409)
        if action == "rollback" and state.previous and not state.removed:
            if not self.engines.model_status(WHISPER, self.versions[model_id, state.previous].definition())[1]:
                raise ProjectError("model_not_ready", 422)
            state = state.model_copy(update={"active": state.previous, "previous": state.active})
        elif action in ("enable", "disable", "remove", "restore"):
            if state.deleted or state.deletion_blobs is not None or action == "restore" and not state.removed or action == "disable" and state.removed:
                raise ProjectError("model_not_ready", 422)
            if state.removed and action in ("restore", "enable") and not self.engines.model_status(
                    WHISPER, self.versions[model_id, state.active].definition())[0]:
                raise ProjectError("model_not_ready", 422)
            state = state.model_copy(update={"enabled": action in ("enable", "restore"), "removed": action == "remove"})
        else:
            raise ProjectError("model_not_ready", 422)
        self.persist(model_id, state)

    def inventory(self):
        return [{**state.facts(lambda previous: self.engines.model_status(
                    WHISPER, self.versions[model_id, previous].definition())[1],
                    lambda: windows_folder_date(self.path(item))),
                 "id": model_id, "name": item.name, "languages": item.languages,
                 "ram_mib": item.ram_mib, "vram_mib": item.vram_mib, "license": item.license, "terms": item.terms,
                 "adapter": WHISPER, "runtime": WHISPER, "runtime_version": item.runtime_version,
                 "developer": item.developer, "source": str(item.source or ""),
                 "licenses": [license.model_dump(mode="json") for license in self.engines.registry.models[model_id, state.active].licenses],
                 "capabilities": ["stt"], "evaluation_only": True,
                 "installed": self.engines.registry.models[model_id, state.active].installed,
                 "ready": self.engines.registry.models[model_id, state.active].ready,
                 "devices": sorted(self.engines.package_devices(item.definition()))}
                for model_id, state in self.states.copy().items()
                if not state.deleted and (item := self.versions.get((model_id, state.active)))]
