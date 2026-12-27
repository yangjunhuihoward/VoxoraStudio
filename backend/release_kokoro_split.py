"""Assemble the pinned Kokoro runtime from verified publisher artifacts."""
import os
from pathlib import PurePosixPath
from shutil import copyfile, copyfileobj
from tarfile import open as open_tar

from kokoro_runtime_lock import UPSTREAM, VC_MINIMUM
from production_engines import artifact_path
from release_runtime_files import unpack

ESPEAK_BINARY = ("kokoro-espeak-win-x64-v2.zip", 9434084,
                 "6e3bde07cd34ae68cf0b792edfb3c776ff5c7b9068b6f4c0c6c5238e3f4166cd")
ESPEAK_SOURCE = ("espeak-1.52.0-ipa-v2-corresponding-source.zip", 23092747,
                 "ad5494a462488316747a3a80419a97eda3a4b0c69439129ee4331c8efa972169")
SPLIT_TREE_V1 = "8f200ac23f559f1381805b685017cbcc46587336670dad1ee0c61f355340c1ef"
SPLIT_TREE = "669bb916d66721ad5431255a61936ac2a7962db0a36cd8c0a6813c5480889666"


def vc_runtime_ready():
    if os.name != "nt":
        return False
    from winreg import HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY, OpenKey, QueryValueEx

    try:
        with OpenKey(HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64",
                     access=KEY_READ | KEY_WOW64_64KEY) as key:
            installed = QueryValueEx(key, "Installed")[0]
            version = tuple(int(part) for part in QueryValueEx(key, "Version")[0].lstrip("v").split("."))
    except (OSError, ValueError, AttributeError):
        return False
    return installed == 1 and version >= VC_MINIMUM


def archive_name(entry):
    return entry[0].rsplit("/", 1)[1]


def copy_tar_prefix(archive_path, target, prefix, check, *, exclude=()):
    with open_tar(archive_path) as source:
        for member in source:
            check()
            if not member.name.startswith(prefix):
                continue
            relative = member.name.removeprefix(prefix)
            parts = PurePosixPath(relative).parts
            if not relative or any(relative.startswith(folder) for folder in exclude):
                continue
            if "__pycache__" in parts or relative.endswith(".pyc") or member.isdir():
                continue
            if not member.isfile() or "/".join(parts) != relative:
                raise ValueError("Invalid fixed runtime archive member")
            dest = artifact_path(target, relative)
            dest.parent.mkdir(parents=True, exist_ok=True)
            with source.extractfile(member) as incoming, dest.open("xb") as outgoing:
                copyfileobj(incoming, outgoing)


def assemble_runtime(downloads, source, python, check):
    def archive(key):
        return artifact_path(downloads, archive_name(UPSTREAM[key]))

    copy_tar_prefix(archive("cpython"), python, "python/", check,
                    exclude=("Lib/site-packages/", "Scripts/", "include/", "libs/"))
    site = python / "Lib" / "site-packages"
    site.mkdir(parents=True, exist_ok=True)
    for key, entry in UPSTREAM.items():
        if archive_name(entry).endswith(".whl"):
            unpack(archive(key), site, check)
    jieba = site / "jieba"
    jieba.mkdir()
    copy_tar_prefix(archive("jieba"), jieba, "jieba-0.42.1/jieba/", check)
    notices = python / "licenses" / "kokoro"
    notices.mkdir(parents=True)
    copyfile(archive("jieba-notice"), notices / "jieba-MIT.txt")
    with open_tar(archive("ordered-set-notice")) as package:
        with package.extractfile("ordered-set-4.1.0/MIT-LICENSE") as license_file:
            (notices / "ordered-set-MIT.txt").write_bytes(license_file.read())
    unpack(source / ESPEAK_BINARY[0], python, check, prefixes={"espeak"})
