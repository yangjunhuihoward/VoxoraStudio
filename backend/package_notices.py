"""Collect application-side license texts for the Windows release payload."""

from importlib import metadata
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys


BACKEND = Path(__file__).resolve().parent
ROOT = BACKEND.parent
NOTICE = re.compile(r"(?:licen[cs]e|copying|notice|copyright)(?:[._-][\w.-]+)?$", re.IGNORECASE)


def is_notice(path):
    return (path.is_file() and not path.is_symlink() and NOTICE.fullmatch(path.name)
            and path.suffix.lower() not in {".py", ".pyc", ".rs", ".js", ".dll", ".exe"}
            and path.stat().st_size <= 1024 * 1024)


def dependency_notices(destination, components):
    destination.mkdir()
    inventory = []
    for name, version, declared, directory, explicit in sorted(components):
        # License metadata and texts are read from the same installed package source.
        safe_name = re.sub(r"[^a-zA-Z0-9_.-]", "_", f"{name}-{version}")
        notices = sorted({path for path in [*directory.iterdir(), *explicit] if is_notice(path)})
        summary = f"{name} {version} | {declared or 'License identifier not declared'} | "
        inventory.append(summary + (", ".join(path.name for path in notices) or "No separate license text found in package root"))
        for path in notices:
            target = destination / safe_name / path.name
            target.parent.mkdir(exist_ok=True)
            target.write_bytes(path.read_bytes())
    (destination / "components.txt").write_text("\n".join(inventory) + "\n", encoding="utf-8")


def frontend_components():
    lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
    for relative, item in lock["packages"].items():
        if not relative or item.get("dev") or not relative.startswith("node_modules/"):
            continue
        directory = ROOT / relative
        if not (directory / "package.json").is_file():
            continue  # Optional packages for other platforms are outside this build.
        package = json.loads((directory / "package.json").read_text(encoding="utf-8"))
        yield package["name"], package["version"], package.get("license"), directory, ()


def rust_components():
    cargo = shutil.which("cargo") or str(Path.home() / ".cargo" / "bin" / "cargo.exe")
    metadata_json = subprocess.check_output([cargo, "metadata", "--locked", "--offline", "--format-version", "1",
        "--filter-platform", "x86_64-pc-windows-msvc"], cwd=ROOT / "src-tauri", encoding="utf-8")
    graph = json.loads(metadata_json)
    dependencies = {node["id"] for node in graph["resolve"]["nodes"]} - set(graph["workspace_members"])
    for package in graph["packages"]:
        if package["id"] not in dependencies:
            continue
        directory = Path(package["manifest_path"]).parent
        file = package.get("license_file")
        explicit = (directory / file,) if file and (directory / file).resolve().is_relative_to(directory.resolve()) else ()
        yield package["name"], package["version"], package.get("license"), directory, explicit


def collect(destination):
    destination.mkdir()
    dependencies = [line.split("==", 1)[0] for line in (BACKEND / "requirements.txt").read_text(encoding="utf-8").splitlines() if line]
    inventory = [f"CPython {sys.version.split()[0]}"]
    for name in (*dependencies, "pyinstaller", "setuptools"):
        package = metadata.distribution(name)
        inventory.append(f"{package.metadata['Name']} {package.version}")
        for item in package.files or []:
            if ".." not in item.parts and is_notice(package.locate_file(item)):
                output = destination.joinpath(name, *item.parts)
                output.parent.mkdir(parents=True, exist_ok=True)
                output.write_bytes(package.locate_file(item).read_bytes())
    for filename in ("LICENSE_PYTHON.txt", "LICENSE.txt"):
        candidate = Path(sys.prefix) / filename
        if candidate.is_file():
            (destination / "CPython.txt").write_bytes(candidate.read_bytes())
            break
    (destination / "python-components.txt").write_text("\n".join(inventory) + "\n", encoding="utf-8")
    dependency_notices(destination / "frontend", frontend_components())
    dependency_notices(destination / "rust", rust_components())
    (destination / "third-party-notices.md").write_bytes((ROOT / "docs" / "third-party-notices.md").read_bytes())


if __name__ == "__main__":
    core = BACKEND / "dist" / "voxora-core"
    collect(core / "notices")
    # Exclude app-local Microsoft runtimes from the new build only. Require supported Windows and the official x64 runtime.
    internal = core / "_internal"
    for file in internal.iterdir():
        if file.is_file() and (file.name.lower().startswith("api-ms-win-") or file.name.lower() in
                               {"ucrtbase.dll", "vcruntime140.dll", "vcruntime140_1.dll"}):
            file.unlink()
    shutil.copytree(ROOT / "licenses", core / "notices" / "supplement")

    shutil.copyfile(ROOT / "LICENSE", core / "notices" / "LICENSE.Voxora-Apache-2.0.txt")
    shutil.copyfile(ROOT / "NOTICE", core / "notices" / "NOTICE.Voxora.txt")
