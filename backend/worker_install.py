"""Explicit Windows worker installation from pinned upstream archives."""
import hashlib
import os
from pathlib import Path
import tarfile
from tempfile import TemporaryDirectory
from shutil import copyfile
from storage import safe_child
from urllib.request import HTTPRedirectHandler, build_opener
from zipfile import ZipFile

from worker_lock import RUNTIME, WHISPER_SMALL


class SecureRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not newurl.startswith("https://"):
            raise ValueError("Insecure redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch(entry, folder, check, progress=lambda size: None):
    url, size, digest = entry
    path = folder / url.rsplit("/", 1)[1]
    h = hashlib.sha256()
    remaining = size
    with build_opener(SecureRedirect).open(url, timeout=90) as response, path.open("xb") as out:
        while remaining:
            check()
            chunk = response.read(min(remaining, 1024 * 1024))
            if not chunk:
                raise ValueError("Truncated download")
            h.update(chunk)
            out.write(chunk)
            remaining -= len(chunk)
            progress(len(chunk))
        if response.read(1) or h.hexdigest() != digest:
            raise ValueError("Artifact verification failed")
    return path


def cached_fetch(entry, folder, cache, check, progress):
    if cache is None:
        return fetch(entry, folder, check, progress)
    _, size, digest = entry
    cached = safe_child(cache, digest)
    staged = safe_child(folder, entry[0].rsplit("/", 1)[1])
    if cached.is_file():
        with cached.open("rb") as stream:
            checksum = hashlib.file_digest(stream, "sha256").hexdigest()
        if cached.stat().st_size != size or checksum != digest:
            cached.unlink()
            raise ValueError("Invalid cached download. Review the installation again.")
    else:
        staged = fetch(entry, folder, check, progress)
        # Private cache and destination are under the same release application data directory.
        pending = safe_child(cache, digest + ".next")
        copyfile(staged, pending)
        os.replace(pending, cached)
        return staged
    check()
    copyfile(cached, staged)
    return staged


def prepare(folder, runtime, check, progress, cache=None, *, model_entries=WHISPER_SMALL):
    if runtime:
        with tarfile.open(cached_fetch(RUNTIME[0], folder, cache, check, progress)) as archive:
            for member in archive:
                check()
                if not (member.isfile() or member.isdir()) or not member.name.startswith("python/"):
                    raise ValueError("Unexpected interpreter archive entry")
                archive.extract(member, folder, filter="data")
        root = folder / "python"
        site = root / "Lib" / "site-packages"
        for entry in RUNTIME[1:]:
            check()
            with ZipFile(cached_fetch(entry, folder, cache, check, progress)) as wheel:
                for name in wheel.namelist():
                    if Path(name).is_absolute() or ".." in Path(name).parts or ":" in name:
                        raise ValueError("Invalid wheel path")
                wheel.extractall(site)
        if not (root / "python.exe").is_file():
            raise ValueError("Missing interpreter")
    else:
        root = folder / "model"
        root.mkdir()
        for entry in model_entries:
            cached_fetch(entry, root, cache, check, progress)
    return root


def provision(destination, runtime, check, progress=lambda size: None, *, cache=None, model_entries=WHISPER_SMALL):
    destination = Path(destination)
    if os.name != "nt" or os.path.lexists(destination):
        raise ValueError("Requires an empty Windows destination")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=destination.parent) as tmp:
        root = prepare(Path(tmp), runtime, check, progress, cache, model_entries=model_entries)
        check()
        root.rename(destination)
