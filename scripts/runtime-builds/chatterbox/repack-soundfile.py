"""Package the source-qualified libsndfile DLL with the unchanged SoundFile wrapper."""
import argparse
import base64
import csv
import hashlib
from io import StringIO
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ORIGINAL = "299491d3499460fb1b74bb4bd78b57ffc2d243a5fafa7b6ec1b264875c78453e"
REMEDIATED = "7e29ef17436d44229162dd996708fc65a37bc7ba66dbbfc7d94a7df2a66fcb00"
CORRESPONDENCE = "5eccb166a54743338fe4d7effbd5ab2fa3bd26ba748d3f0a9a919a408fbb37ba"
OLD_METADATA = "soundfile-0.14.0.dist-info/"
NEW_METADATA = "soundfile-0.14.0+voxora.1.dist-info/"
DLL_PATH = "_soundfile_data/libsndfile_x64.dll"
RECORD = NEW_METADATA + "RECORD"


def check(path, expected):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise ValueError(f"Unexpected artifact hash: {path.name}")


def wheel_entry(archive, path, data):
    entry = ZipInfo(path, date_time=(2026, 12, 25, 0, 0, 0))
    entry.external_attr = 0o100644 << 16
    archive.writestr(entry, data, compress_type=ZIP_DEFLATED)
    digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode("ascii")
    return path, f"sha256={digest}", len(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("original_wheel", type=Path)
    parser.add_argument("correspondence", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    check(args.original_wheel, ORIGINAL)
    check(args.correspondence, CORRESPONDENCE)
    with ZipFile(args.correspondence) as sources:
        dll = sources.read("bin/libsndfile-1.dll")
        copying = sources.read("notices/COPYING")
    if hashlib.sha256(dll).hexdigest() != REMEDIATED:
        raise ValueError("Unexpected libsndfile DLL")
    output = args.destination / "soundfile-0.14.0+voxora.1-py2.py3-none-win_amd64.whl"
    with ZipFile(args.original_wheel) as original, ZipFile(output, "x") as prepared:
        rows = []
        for name in sorted(original.namelist()):
            if name.endswith("/") or name == OLD_METADATA + "RECORD":
                continue
            data = original.read(name)
            path = name.replace(OLD_METADATA, NEW_METADATA, 1)
            if name == DLL_PATH:
                data = dll
            elif name == "_soundfile_data/COPYING":
                data = copying
            elif name == OLD_METADATA + "METADATA":
                if data.count(b"\nVersion: 0.14.0\n") != 1:
                    raise ValueError("Unexpected version declaration")
                data = data.replace(b"\nVersion: 0.14.0\n", b"\nVersion: 0.14.0+voxora.1\n")
            rows.append(wheel_entry(prepared, path, data))
        note = (
            "Voxora Studio qualification build. This wheel uses the unchanged SoundFile wrapper.\n"
            "Its Windows libsndfile DLL is derived from upstream 31d95ae2222bef10f5215354060926f8be3e42e3.\n"
            "Install only with the exact binary and corresponding source reviewed together.\n"
            f"Correspondence archive SHA-256: {CORRESPONDENCE}\n"
            "External codecs and MPEG were disabled. The LGPL applies to the replacement DLL.\n"
            "INTERNAL-HOLD. This wheel has not been approved for redistribution.\n"
        ).encode("ascii")
        rows.append(wheel_entry(prepared, NEW_METADATA + "VOXORA-SOURCE-NOTICE.txt", note))
        manifest = StringIO(newline="")
        csv.writer(manifest).writerows([*rows, (RECORD, "", "")])
        wheel_entry(prepared, RECORD, manifest.getvalue().encode("utf-8"))
    with ZipFile(args.original_wheel) as original, ZipFile(output) as prepared:
        assert prepared.testzip() is None
        for name in original.namelist():
            if name.endswith(".py"):
                if original.read(name) != prepared.read(name):
                    raise ValueError(f"Unexpected change in Python wrapper: {name}")
    print(output)


if __name__ == "__main__":
    main()
