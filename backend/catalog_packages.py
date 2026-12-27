"""Lifecycle for trusted built-in catalog entries."""

from dataclasses import replace
import logging
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Annotated, Literal

from pydantic import Field

from database import ProjectError
from model_packages import PackageState, atomic_write, read_bounded, windows_folder_date
from media_processing import ALIGN, DENOISE, TOOLS, VAD
from model_update_policy import HUB_INSTALL_MODELS, WEIGHT_SUFFIXES, WHISPER_MODELS, model_files, valid_files
from production_engines import DEVICE_PROBED_ENGINES, RETIRED_LOCAL_MODELS
from schemas import Id, License, LicenseRecord, ModelManifest, StrictModel
from storage import safe_child
from supporting_tools import VISION_TOOLS


log = logging.getLogger("voxora")
class BuiltinPackage(StrictModel):
    schema_version: Literal[1]
    adapter: Literal["builtin-local"]
    engine: Id
    id: Id
    revision: Id
    runtime_version: Id
    adapter_api_version: Literal[1]


class RevisionFile(StrictModel):
    path: str = Field(pattern=r"^[A-Za-z0-9_][A-Za-z0-9_.-]*(/[A-Za-z0-9_][A-Za-z0-9_.-]*)?$", max_length=128)
    size_bytes: int = Field(gt=0, le=16 * 1024**3)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")


class HubRevision(StrictModel):
    schema_version: Literal[1]
    adapter: Literal["hugging-face"]
    id: Id
    revision: Annotated[str, Field(pattern=r"^[a-f0-9]{40}$")]
    files: list[RevisionFile] = Field(min_length=1, max_length=20)


class OfflineCatalogRevision(StrictModel):
    schema_version: Literal[1]
    adapter: Literal["offline-catalog"]
    id: Id
    revision: Annotated[str, Field(pattern=r"^[a-f0-9]{40}$")]
    runtime_version: Id
    license: str = Field(min_length=1, max_length=120)
    files: list[RevisionFile] = Field(min_length=1, max_length=20)


class CatalogPackages:
    def __init__(self, engines, media=None):
        self.engines = engines
        self.registry = engines.registry
        self.directory = safe_child(engines.storage.paths["settings"], "model-inventory-v2")
        self.states: dict[str, PackageState] = {}
        self.available = {}
        self.local = {}
        self.hub_baselines = {}
        self.media = media
        self.media_versions = {}
        for engine, definitions in self.engines.models.items():
            for key, definition in definitions.items():
                if self.registry.models[key].managed_package:
                    continue
                self.local[key] = engine, definition
                self.adopt(*key)
                if key[0] in HUB_INSTALL_MODELS:
                    self.hub_baselines[key[0]] = key
        for name in (VAD, ALIGN, DENOISE, *VISION_TOOLS):
            tool = TOOLS[name]
            key = name, tool.revision
            if media and key in self.registry.models and name in media.ready:
                self.media_versions[key] = tool
                self.adopt(*key)
                if name in (VAD, ALIGN):
                    self.hub_baselines[name] = key

    def adopt(self, name, revision):
        key = name, revision
        self.available[key] = self.registry.models[key]
        self.states[name] = PackageState(active=revision)

    def folder(self, name):
        return safe_child(self.directory, name)

    def load(self):
        for path in self.directory.glob("*/active.json"):
            try:
                folder = self.folder(path.parent.name)
                state = PackageState.model_validate_json(read_bounded(safe_child(folder, "active.json")))
                items = []
                for revision in {state.active, state.previous} - {None}:
                    if (folder.name, revision) in self.available:
                        continue
                    version = safe_child(folder, revision)
                    item = HubRevision.model_validate_json(read_bounded(version))
                    if item.id != folder.name or item.revision != revision:
                        raise ValueError("Package identity mismatch")
                    self.hub_definition(item)
                    items.append(item)
                for item in items:
                    self.register_hub(item)
                self.states[folder.name] = state
            except (OSError, ValueError, AttributeError, ProjectError):
                log.warning("model_package.invalid_catalog_inventory")
        for name in self.states.copy():
            self.refresh(name)

    def hub_definition(self, item):
        key = self.hub_baselines.get(item.id)
        if key is None:
            raise ProjectError("unsupported_processing_model", 422)
        files = {file.path: file for file in item.files}
        required, allowed = self.revision_files(item.id)
        if (len(files) != len(item.files) or not valid_files(files.keys(), required, allowed, whisper=item.id in WHISPER_MODELS)
                or any(file.size_bytes > 32 * 1024**2 for file in item.files if not file.path.endswith(WEIGHT_SUFFIXES))):
            raise ProjectError("invalid_model_package", 422)
        artifacts = tuple((file.path, file.size_bytes, file.sha256) for file in item.files)
        if key in self.media_versions:
            source = self.media_versions[key]
            return replace(source, revision=item.revision, folder=f"{item.id}-{item.revision}", files=artifacts)
        source = self.local[key][1]
        weight = files[source.artifact]
        return source._replace(revision=item.revision, weight_bytes=weight.size_bytes, weight_sha256=weight.sha256,
                               support_files=(), side_artifacts=tuple(file for file in artifacts if file[0] != weight.path))

    def revision_files(self, name):
        baseline = self.hub_baselines[name]
        if baseline in self.media_versions:
            files = {name for name, _, _ in self.media_versions[baseline].files}
            return files, files
        return model_files(self.local[baseline][1])

    def register_hub(self, item):
        key = item.id, item.revision
        if key in self.local or key in self.media_versions:
            return
        definition = self.hub_definition(item)
        baseline_key = self.hub_baselines[item.id]
        baseline = self.available[baseline_key]
        if item.id == VAD:
            source = "https://github.com/snakers4/silero-vad"
            terms = f"{source}/blob/{item.revision}/LICENSE"
        else:
            repository = "facebook/wav2vec2-base-960h" if item.id == ALIGN else definition.repository
            source = f"https://huggingface.co/{repository}"
            terms = f"{source}/blob/{item.revision}/README.md"
        license_id = definition.weights_license if baseline_key in self.media_versions else definition.license
        self.registry.register_model(ModelManifest(schema_version=1, id=item.id, name=baseline.name, engine_id=baseline.engine_id,
            revision=item.revision, source="byom", source_url=source, capabilities=baseline.capabilities,
            languages=baseline.languages, connection=baseline.connection,
            artifacts=[{"id": f"file-{index}", "relative_path": file.path, "size_bytes": file.size_bytes,
                        "sha256": file.sha256} for index, file in enumerate(item.files)],
            licenses=[LicenseRecord(kind="model_weights", license=License(identifier=license_id,
                exact_revision=item.revision, official_url=terms,
                restrictions=list(dict.fromkeys(text for item in baseline.licenses if item.kind == "model_weights"
                     for text in item.license.restrictions)),
                attribution=next((item.license.attribution for item in baseline.licenses
                                  if item.kind == "model_weights" and item.license.attribution), None))),
                *(record for record in baseline.licenses if record.kind != "model_weights")]))
        self.registry.models[key] = self.registry.models[key].model_copy(update={
            "evaluation_only": baseline.evaluation_only, "is_default": baseline.is_default,
            "default_source_language": baseline.default_source_language,
        })
        if baseline_key in self.media_versions:
            self.media_versions[key] = definition
        else:
            self.local[key] = baseline.engine_id, definition
            self.engines.models[baseline.engine_id][key] = definition
        self.available[key] = self.registry.models[key]

    def import_builtin(self, payload, check):
        item = BuiltinPackage.model_validate_json(payload)
        key = item.id, item.revision
        if item.id in RETIRED_LOCAL_MODELS or item.engine in RETIRED_LOCAL_MODELS or key not in self.local:
            raise ProjectError("unsupported_processing_model", 422)
        engine, definition = self.local[key]
        record = self.registry.engines[engine]
        if (item.engine != engine or item.runtime_version != definition.runtime_version
                or item.adapter_api_version != record.adapter_api_version):
            raise ProjectError("unsupported_processing_model", 422)
        if not self.engines.model_status(engine, definition)[0]:
            raise ProjectError("model_not_ready", 422)
        with TemporaryDirectory(prefix="catalog-probe-", dir=self.engines.storage.paths["processing"]) as work:
            self.engines.local(engine, Path(work), "probe", check, definition=definition)
        state = self.states[item.id]
        if state.deletion_blobs is not None:
            raise ProjectError("model_delete_pending")
        self.persist(item.id, state.activate(item.revision, record_date=state.deleted or state.active != item.revision))
        return key

    def availability(self, key):
        if key in self.media_versions:
            tool = self.media_versions[key]
            try:
                root = self.media.model(key[0], tool)
                installed = all((file := safe_child(root, name)).is_file() and file.stat().st_size == size
                                for name, size, _ in tool.files)
                return installed, installed and self.media.runtime(key[0]).is_file()
            except (OSError, ValueError):
                return False, False
        if key in self.local:
            engine, definition = self.local[key]
            installed, ready = self.engines.model_status(engine, definition)
            return installed, ready and (engine not in DEVICE_PROBED_ENGINES or bool(self.engines.runtime_devices.get(engine)))

        return False, False

    def refresh(self, name):
        state = self.states[name]
        for key, record in self.available.copy().items():
            if key[0] != name:
                continue
            installed, ready = (False, False) if state.removed or state.deleted else self.availability(key)
            active = key[1] == state.active
            selectable = active and state.enabled and not (state.removed or state.deleted)
            if active and key in self.media_versions:
                definition = self.media_versions[key]
                self.media.active[name] = definition
                ready = ready and selectable and self.media.is_installed(name, definition)
                if getattr(self.media, "release_catalog", False):
                    from release_policy import cleared
                    ready = ready and cleared(name, *key)
                self.media.ready[name] = ready and selectable
            self.registry.models[key] = record.model_copy(update={"installed": installed and not state.removed,
                "ready": ready and selectable, "package_selectable": selectable, "active_revision": active,
                "package_removed": state.removed or state.deleted})

    def persist(self, name, state):
        self.directory.mkdir(exist_ok=True)
        folder = self.folder(name)
        folder.mkdir(exist_ok=True)
        atomic_write(safe_child(folder, "active.json"), state.model_dump_json().encode())
        self.states[name] = state
        self.refresh(name)

    def change(self, name, action, expected_revision):
        state = self.states.get(name)
        if not state or state.active != expected_revision:
            raise ProjectError("model_revision_conflict", 409)
        if action == "rollback" and state.previous and not state.removed:
            key = name, state.previous
            if (not self.availability(key)[1] or
                    key in self.media_versions and not self.media.is_installed(name, self.media_versions[key])):
                raise ProjectError("model_not_ready", 422)
            state = state.model_copy(update={"active": state.previous, "previous": state.active})
        elif action in ("enable", "disable", "remove", "restore"):
            if state.deleted or state.deletion_blobs is not None or action == "restore" and not state.removed or action == "disable" and state.removed:
                raise ProjectError("model_not_ready", 422)
            if (name, state.active) in self.media_versions and action == "disable":
                raise ProjectError("unsupported_processing_model", 422)
            if state.removed and action in ("restore", "enable") and not self.availability((name, state.active))[0]:
                raise ProjectError("model_not_ready", 422)
            state = state.model_copy(update={"enabled": action in ("enable", "restore"), "removed": action == "remove"})
        else:
            raise ProjectError("model_not_ready", 422)
        self.persist(name, state)

    def inventory(self):
        result = []
        for name, state in self.states.copy().items():
            key = name, state.active
            record = self.registry.models[key]
            engine = self.registry.engines[record.engine_id]
            licenses = [license.model_dump(mode="json") for license in record.licenses]
            result.append({**state.facts(lambda previous: self.availability((name, previous))[1],
                lambda: self.estimate_installation(key) if record.installed else None),
                "id": name, "name": record.name, "languages": record.languages or [],
                "developer": engine.provider_name,
                "adapter": engine.adapter_id, "runtime": engine.runtime.id,
                "builtin": key in self.local, "media_tool": key in self.media_versions,
                "model_path": str(self.engines.paths(*self.local[key])[0]) if key in self.local
                    and name in self.hub_baselines and key != self.hub_baselines[name] else None,
                "runtime_version": self.local[key][1].runtime_version if key in self.local else engine.runtime.version,
                "ram_mib": None, "vram_mib": None,
                "source": str(record.source_url or ""),
                "capabilities": sorted(record.capabilities), "devices": sorted(engine.devices or []),
                "installed": record.installed, "ready": record.ready, "evaluation_only": record.evaluation_only,
                "licenses": licenses})
        return result

    def estimate_installation(self, key):
        try:
            if key in self.local:
                return windows_folder_date(self.engines.paths(*self.local[key])[0])
            if key in self.media_versions:
                return windows_folder_date(self.media.model(key[0], self.media_versions[key]))
        except (OSError, ValueError, ProjectError):
            pass
        return None
