from pathlib import Path
import os
import shutil
import sys
from typing import Protocol, TYPE_CHECKING

if TYPE_CHECKING:
    from project_contracts import Draft, ProjectData

DIRECTORIES = ("settings", "projects", "logs", "processing", "models", "runtimes", "cache")


class ProjectRepository(Protocol):
    def get(self, project_id: str, *, opened: bool = False) -> "ProjectData": ...
    def save(self, project_id: str, revision: int, draft: "Draft") -> "ProjectData": ...


def data_root() -> Path:
    if sys.platform == "win32":
        return Path(os.environ["LOCALAPPDATA"]) / "Voxora Studio Release"
    return Path(os.getenv("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "voxora-studio"


def safe_child(root: Path, name: str) -> Path:
    if name in ("", ".", "..") or Path(name).name != name or ":" in name:
        raise ValueError("Invalid storage entry")
    candidate = root / name
    try:
        attributes = getattr(candidate.lstat(), "st_file_attributes", 0)
    except FileNotFoundError:
        attributes = 0
    if (candidate.resolve() != root.resolve() / name or candidate.is_symlink() or candidate.is_junction()
            or attributes & 0x400):
        raise ValueError("Redirected storage entry")
    return candidate


class Storage:
    def __init__(self, root: Path, *, direct=False):
        if not root.is_absolute() or root.is_symlink() or root.is_junction():
            raise ValueError("Storage requires an absolute, non-redirected root")
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)
        self.paths = {name: safe_child(root, {'projects':'work','processing':'work-scratch','cache':'work-cache'}.get(name,name) if direct else name)
                      for name in DIRECTORIES}
        for path in self.paths.values():
            path.mkdir(exist_ok=True)

    def report(self):
        total, _, free = shutil.disk_usage(self.root)
        return {"root": str(self.root), "locations": {k: str(v) for k, v in self.paths.items()},
                "total_bytes": total, "free_bytes": free}
