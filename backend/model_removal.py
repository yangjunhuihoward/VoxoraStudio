"""Removal plans derived from registered model ownership, never from caller paths."""

from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import shutil
import stat
import time

import psutil

from catalog_packages import HubRevision
from database import ProjectError
from media_processing import DENOISE
from model_packages import read_bounded
from production_engines import WHISPER
from storage import safe_child


def checked(path):
    if not path.is_absolute() or path.resolve() != path:
        raise ValueError("Redirected model path")
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if (getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            or not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode))):
        raise ValueError("Unsupported model file")
    return info


def files(path):
    info = checked(path)
    if info and stat.S_ISDIR(info.st_mode):
        for child in path.iterdir():
            yield from files(safe_child(path, child.name))
    elif info:
        yield path, info


def totals(entries):
    unique = {}
    for path, info in dict(entries).items():
        identity = (info.st_dev, info.st_ino) if info.st_ino else path
        row = unique.setdefault(identity, [info.st_size, getattr(info, "st_blocks", None), info.st_nlink, 0])
        row[3] += 1
    return (sum(row[0] for row in unique.values()),
            sum(row[0] if row[1] is None else 512 * row[1] for row in unique.values() if row[3] >= row[2]))


def purge(path, keep_manifest=False):
    info = checked(path)
    if not info:
        return
    if not stat.S_ISDIR(info.st_mode):
        path.unlink()
        return
    for entry in path.iterdir():
        if not (keep_manifest and entry.name == "model.json"):
            purge(safe_child(path, entry.name))
    if not keep_manifest:
        path.rmdir()


@dataclass
class RemovalPlan:
    roots: dict[Path, bool]
    retained_bytes: int
    recoverable_bytes: int

    def locations(self):
        return [str(path.parent if path.is_file() else path) for path in self.roots if checked(path)]

    def locations_for_measurement(self):
        return set(self.roots)

    def delete(self, check):
        for path, keep_manifest in self.roots.items():
            check()
            purge(path, keep_manifest=keep_manifest)


def catalog_receipts(catalog, name):
    folder = catalog.folder(name)
    if not checked(folder):
        return
    for entry in folder.iterdir():
        if re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", entry.name):
            path = safe_child(folder, entry.name)
            data = json.loads(read_bounded(path))
            item = HubRevision.model_validate(data)
            if item.id != name or item.revision != entry.name:
                raise ValueError("Package identity mismatch")
            yield item


def removal_plan(catalog, packages, name, state):
    key = name, state.active
    roots = {}
    if name in packages.states:
        folder = safe_child(packages.directory, name)
        if checked(folder):
            for entry in sorted(folder.iterdir(), key=lambda path: (path.name != state.active, path.name)):
                info = checked(safe_child(folder, entry.name))
                if not info or not stat.S_ISDIR(info.st_mode):
                    continue
                if entry.name.startswith(("stage-", "probe-")) or not checked(safe_child(entry, "model.json")):
                    continue
                item = packages.read_version(folder, entry.name)
                if item.id != name or item.revision != entry.name:
                    raise ValueError("Package identity mismatch")
                roots[entry] = True
    else:
        revisions = {revision for owner, revision in catalog.available.copy() if owner == name}
        for revision in sorted(revisions, key=lambda value: (value != state.active, value)):
            record = name, revision
            if record in catalog.local:
                roots[catalog.engines.paths(*catalog.local[record])[0]] = False
            elif record in catalog.media_versions:
                path = catalog.media.model(name, catalog.media_versions[record])
                # DeepFilterNet is a dedicated executable in the runtime tree.
                roots[safe_child(path, "deep-filter.exe") if name == DENOISE else path] = False
        for item in catalog_receipts(catalog, name):
            if isinstance(item, HubRevision):
                definition = catalog.hub_definition(item)
                baseline = catalog.hub_baselines[name]
                path = (catalog.media.model(name, definition) if baseline in catalog.media_versions
                        else catalog.engines.paths(catalog.local[baseline][0], definition)[0])
                roots[path] = False
    if not roots:
        raise ProjectError("model_delete_unavailable", 422)
    others = [catalog.engines.paths(*owner)[0] for (model, _), owner in catalog.local.copy().items() if model != name]
    if catalog.media:
        others.extend(catalog.media.model(model, definition) for (model, _), definition
                      in catalog.media_versions.copy().items() if model != name)
    if any(root == other or root in other.parents or other in root.parents for root in roots for other in others):
        raise ProjectError("model_delete_unavailable", 422)
    retained, recoverable = totals((path, info) for root, keep in roots.items() for path, info in files(root)
                                  if not (keep and path == root / "model.json"))
    return RemovalPlan(roots, retained, recoverable)


# Benchmark outputs and license records may be kept beside an interpreter.
def retained_runtime_entry(path):
    name = path.name.casefold()
    return (name.startswith(("evaluation", "evaluate-")) or name in {
        "recordings", "projects", "voices", "exports", "voxora-dependency-license-inventory.json",
    } or path.suffix.casefold() in {".wav", ".mp3", ".mp4", ".flac", ".ogg", ".m4a", ".srt", ".vtt", ".log"})


@dataclass
class RuntimeRemoval:
    root: Path

    def children(self):
        if not checked(self.root):
            return []
        return [safe_child(self.root, entry.name) for entry in self.root.iterdir() if not retained_runtime_entry(entry)]

    def bytes(self):
        return totals(
            item for child in self.children() for item in runtime_files(child))[1]

    def delete(self, check):
        for child in self.children():
            check()
            info = checked(child)
            if info:
                delete_runtime_entry(child, info, check)
        if self.children():
            raise ProjectError("model_runtime_delete_failed")
        if checked(self.root) and not any(self.root.iterdir()):
            retry_runtime_delete(self.root.rmdir, check)


def delete_runtime_entry(path, info, check):
    check()
    if stat.S_ISDIR(info.st_mode):
        if not checked(path):
            return
        with os.scandir(path) as entries:
            for entry in entries:
                child = Path(entry.path)
                try:
                    data = entry.stat(follow_symlinks=False)
                except FileNotFoundError:
                    continue
                if (getattr(data, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
                        or not (stat.S_ISREG(data.st_mode) or stat.S_ISDIR(data.st_mode))):
                    raise ValueError("Unsupported runtime file")
                delete_runtime_entry(child, data, check)
        retry_runtime_delete(path.rmdir, check)
    elif os.name == "nt" and info.st_file_attributes & stat.FILE_ATTRIBUTE_READONLY:
        retry_runtime_delete(lambda: unlink_readonly_windows(path), check)
    else:
        retry_runtime_delete(path.unlink, check)


def retry_runtime_delete(remove, check):
    # Allow a short window for Windows to release a process's handles.
    for delay in (0.0, 0.1, 0.3, 0.6, 1.0):
        if delay:
            time.sleep(delay)
        check()
        try:
            remove()
            return
        except FileNotFoundError:
            return
        except OSError as exc:
            if getattr(exc, "winerror", None) not in (32, 33) or delay == 1.0:
                raise


def unlink_readonly_windows(path):
    from ctypes import Structure, WinDLL, WinError, byref, get_last_error, sizeof, wintypes

    class FileDispositionInfoEx(Structure):
        _fields_ = [("Flags", wintypes.DWORD)]

    kernel = WinDLL("kernel32", use_last_error=True)
    open_file = kernel.CreateFileW
    open_file.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                          wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    open_file.restype = wintypes.HANDLE
    set_info = kernel.SetFileInformationByHandle
    set_info.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPVOID, wintypes.DWORD]
    set_info.restype = wintypes.BOOL
    close_handle = kernel.CloseHandle
    close_handle.argtypes = [wintypes.HANDLE]
    close_handle.restype = wintypes.BOOL

    delete_access = 0x10000
    share_all = 0x7
    open_existing = 3
    open_reparse_point = 0x00200000
    handle = open_file(str(path), delete_access, share_all, None, open_existing, open_reparse_point, None)
    if handle == wintypes.HANDLE(-1).value:
        raise WinError(get_last_error(), f"Could not open runtime file for deletion: {path.name}")
    try:
        # Delete this link without clearing the read-only attribute on other hard links.
        delete, posix_semantics, ignore_readonly = 0x1, 0x2, 0x10
        file_disposition_info_ex = 21
        info = FileDispositionInfoEx(delete | posix_semantics | ignore_readonly)
        if not set_info(handle, file_disposition_info_ex, byref(info), sizeof(info)):
            raise WinError(get_last_error(), f"Could not delete read-only runtime file: {path.name}")
    finally:
        close_handle(handle)


def runtime_files(path):
    # Windows directory-entry metadata suffices for preflight. Only use full
    # stat for allocation/hard-link accounting, and never recurse into a reparse point.
    info = checked(path)
    if not info:
        return
    if not stat.S_ISDIR(info.st_mode):
        yield path, info
        return
    with os.scandir(path) as children:
        for child in children:
            data = child.stat(follow_symlinks=False)
            if getattr(data, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT or stat.S_ISLNK(data.st_mode):
                raise ValueError("Redirected runtime file")
            candidate = Path(child.path)
            if stat.S_ISDIR(data.st_mode):
                yield from runtime_files(candidate)
            elif stat.S_ISREG(data.st_mode):
                yield candidate, candidate.lstat()
            else:
                raise ValueError("Unexpected runtime file")


def runtime_for(catalog, packages, name, state):
    key = name, state.active
    if key in catalog.media_versions:
        executable = catalog.media.runtime(name)
        # A native executable already included in the model deletion plan
        # owns that file only. Its directory may hold independent dependencies.
        definition = catalog.media_versions[key]
        if executable.parent == catalog.media.model(name, definition):
            return None
        if getattr(catalog.media, "release_catalog", False) and name == "silero-vad" and os.name == "nt":
            return executable.parent, executable
        return executable.parent.parent, executable
    owner = catalog.local.get(key)
    if owner is None and key in packages.versions:
        owner = WHISPER, packages.versions[key].definition()
    if owner:
        engine, _ = owner
        _, executable = catalog.engines.paths(*owner)
        root = catalog.engines.storage.paths["runtimes"]
        return safe_child(root, engine), executable
    return None


def other_model_uses_runtime(catalog, packages, name, revision, root):
    models = catalog.registry.models.copy()
    engine = models[name, revision].engine_id
    if any(other != name and record.engine_id == engine and (record.installed or record.ready)
           for (other, _), record in models.items()):
        return True
    for owner in (catalog, packages):
        for model, state in owner.states.copy().items():
            if model == name or state.deleted:
                continue
            target = runtime_for(catalog, packages, model, state)
            if not target or target[0] != root:
                continue
            if state.removed:
                return True
            key = model, state.active
            for (other, _), record in models.items():
                if other == model and (record.installed or record.ready):
                    return True
            if owner is catalog and catalog.availability(key)[0]:
                return True
            if owner is packages and key in packages.versions and catalog.engines.model_status(
                    WHISPER, packages.versions[key].definition())[0]:
                return True
    return False


def has_runtime_dependents(root):
    for sibling in root.parent.iterdir():
        if sibling == root:
            continue
        # Reject a linked sibling rather than following it into an external environment.
        if not checked(sibling) or not sibling.is_dir():
            continue
        candidate = safe_child(sibling, "pyvenv.cfg")
        if checked(candidate):
            for line in read_bounded(candidate).decode("utf-8-sig").splitlines():
                key, _, value = line.partition("=")
                if key.strip().casefold() not in {"home", "executable", "base-executable", "base-prefix"}:
                    continue
                path = Path(value.strip().strip('"'))
                if path.is_absolute() and path.resolve().is_relative_to(root):
                    return True
        site = sibling / "Lib" / "site-packages"
        if checked(site):
            for entry in site.glob("*.pth"):
                data = read_bounded(safe_child(site, entry.name)).decode("utf-8-sig")
                prefix = re.escape(str(root).casefold().replace("\\", "/"))
                if re.search(prefix + r"""(?=[/\s'"]|$)""", data.casefold().replace("\\", "/")):
                    return True
                for line in data.splitlines():
                    line = line.strip()
                    if line and not line.startswith(("#", "import ")):
                        if (site / line).resolve().is_relative_to(root):
                            return True
    return False


def runtime_removal(catalog, packages, name, state, model_plan=None):
    selection = runtime_for(catalog, packages, name, state)
    if not selection:
        return None
    root, executable = selection
    managed = catalog.engines.storage.paths["runtimes"]
    configured = os.environ.get("VOXORA_RUNTIME_DIRECTORY")
    if root.parent != managed or configured and Path(configured) != managed:
        return None
    models = Path(os.environ.get("VOXORA_MODEL_DIRECTORY") or catalog.engines.storage.paths["models"]).resolve()
    if models.is_relative_to(root) or root.is_relative_to(models):
        return None
    if not checked(root):
        return RuntimeRemoval(root) if state.runtime_cleanup_pending else None
    if not root.is_dir():
        return None
    if not state.runtime_cleanup_pending and not (executable and executable.is_relative_to(root) and checked(executable) and executable.is_file()):
        return None
    if other_model_uses_runtime(catalog, packages, name, state.active, root) or has_runtime_dependents(root):
        return None
    return RuntimeRemoval(root)


def stop_runtime_processes(runtime):
    if not runtime:
        return
    running = []
    for process in psutil.process_iter(["exe"]):
        executable = process.info.get("exe")
        if not executable or not Path(executable).is_relative_to(runtime.root):
            continue
        try:
            # Only an executable under this exclusive runtime is in scope.
            # Leave processes running elsewhere alone even if they are children.
            if not checked(Path(executable)):
                continue
            process.terminate()
            running.append(process)
        except psutil.NoSuchProcess:
            continue
        except (psutil.AccessDenied, OSError, ValueError) as exc:
            raise ProjectError("model_in_use", 409) from exc
    _, alive = psutil.wait_procs(running, timeout=5)
    if alive:
        raise ProjectError("model_in_use", 409)


def disk_free(paths):
    drives = set()
    for path in paths:
        while not path.exists() and path.parent != path:
            path = path.parent
        drives.add(Path(path.anchor))
    return {drive: shutil.disk_usage(drive).free for drive in drives}


def space_change(before):
    if before is None:
        return None
    return sum(shutil.disk_usage(drive).free - free for drive, free in before.items())
