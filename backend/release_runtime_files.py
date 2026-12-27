"""Extract file bytes from an already attested component archive."""
from pathlib import PurePosixPath
from zipfile import ZipFile

from production_engines import artifact_path


def unpack(archive_path, target, check, *, prefixes=None):
    # The entire archive is checked before reading any entry.
    with ZipFile(archive_path) as archive:
        for item in archive.infolist():
            check()
            parts = PurePosixPath(item.filename).parts
            if item.is_dir() or prefixes is not None and parts[0] not in prefixes:
                continue
            dest = artifact_path(target, item.filename)
            dest.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(item) as incoming, dest.open("xb") as outgoing:
                while block := incoming.read(1024 * 1024):
                    check()
                    outgoing.write(block)
