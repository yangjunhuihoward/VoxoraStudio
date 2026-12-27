"""Install the fixed Windows FFmpeg pair and its matching source as one kit."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from database import ProjectError
from model_updates import copy_offline_artifact
from storage import safe_child

DIRECTORY = "ffmpeg-137076"
ARCHIVE = "FFmpeg-FFprobe-137076-Windows-x64-INTERNAL-HOLD.zip"
ARCHIVE_BYTES = 178641136
ARCHIVE_SHA256 = "281ba326ea628d54247c01e188bbc1cea28ba0cb89e021fd5ee63cfa814edb32"
BINARIES = (
    ("ffmpeg.exe", 37272576, "219e5333b6523ff45d3a4dbb1350a82e20ccaeec4568964958e1445899787fdc"),
    ("ffprobe.exe", 37054976, "2b63cfdc40073df256f6ec94576eabd314c47950ebd6050b66276a3e4fc2cecc"),
)
LEGACY_ARCHIVE_BYTES = 180142218
LEGACY_ARCHIVE_SHA256 = "2330682f175d35e34cb90ed9eadf0d9a6a80f2e73f6ee59893de943ac1407705"
LEGACY_BINARIES = (
    ("ffmpeg.exe", 37274112, "729bcd83a633035bdd270a5fc27fba1a7f7389c6387c883754ca252267200152"),
    ("ffprobe.exe", 37057024, "a7af43bbee0628a78ceace9b0b77f5286b4fe8ea8c86b59d425ae3bce630784b"),
)
MANIFEST = {"adapter": "release-ffmpeg", "id": "ffmpeg-external", "revision": "137076-win1"}


def verify_file(root, item, check):
    name, size, digest = item
    return copy_offline_artifact(safe_child(root, name), None, size, digest, digest, check, lambda _: None)


def select_installed_pin(directory, current, legacy):
    # Select an already-installed generation. Every selected pin is still hashed.
    return legacy if safe_child(directory, current[0]).stat().st_size == legacy[1] else current


def installed_pair_pins(directory):
    archive = select_installed_pin(directory, (ARCHIVE, ARCHIVE_BYTES, ARCHIVE_SHA256),
                                  (ARCHIVE, LEGACY_ARCHIVE_BYTES, LEGACY_ARCHIVE_SHA256))
    return archive, LEGACY_BINARIES if archive[2] == LEGACY_ARCHIVE_SHA256 else BINARIES


def inspect_pair(root, check, binaries=BINARIES):
    from production_media import execute

    result = []
    for name, size, digest in binaries:
        verify_file(root, (name, size, digest), check)
        binary = safe_child(root, name)
        output = execute([binary, "-version"], check, timeout=10).splitlines()
        if not output or not output[0].startswith(f"{binary.stem} version ".encode("ascii")):
            raise ProjectError("invalid_model_package", 422)
        result.append((binary, output[0].decode("ascii", errors="replace")))
    return tuple(result)


def discover_pair(runtimes):
    directory = safe_child(runtimes, DIRECTORY)
    if not os.path.lexists(directory):
        return None
    archive, binaries = installed_pair_pins(directory)
    verify_file(directory, archive, lambda: None)
    return inspect_pair(directory, lambda: None, binaries)


def install_pair(runtimes, source, check, report):
    if os.name != "nt":
        raise ProjectError("unsupported_processing_model", 422)
    destination = safe_child(runtimes, DIRECTORY)
    if os.path.lexists(destination):
        raise ProjectError("model_revision_conflict", 409)
    with TemporaryDirectory(prefix="ff-", dir=runtimes) as tmp:
        stage = Path(tmp) / "payload"
        stage.mkdir()
        source_zip = safe_child(source, ARCHIVE)
        retained_zip = safe_child(stage, ARCHIVE)
        copied = 0

        def progress(size):
            nonlocal copied
            copied += size
            report("copying", copied, ARCHIVE_BYTES)

        copy_offline_artifact(source_zip, retained_zip, ARCHIVE_BYTES, ARCHIVE_SHA256,
                              ARCHIVE_SHA256, check, progress)
        report("verifying", copied, ARCHIVE_BYTES)
        with ZipFile(retained_zip) as archive:
            for name, size, _ in BINARIES:
                check()
                item = archive.getinfo("bin/" + name)
                if item.file_size != size:
                    raise ProjectError("invalid_model_package", 422)
                with archive.open(item) as content, safe_child(stage, name).open("xb") as output:
                    while block := content.read(1024 * 1024):
                        check()
                        output.write(block)
        inspect_pair(stage, check)
        check()
        stage.rename(destination)
    return discover_pair(runtimes)
