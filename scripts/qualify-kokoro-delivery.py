"""Create or qualify a fixed local Windows Kokoro delivery in an empty directory."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
import wave
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

RUNTIME = "kokoro-ort1320-win-x64.zip"
SOURCE = "espeak-1.52.0-ipa-corresponding-source.zip"
SOURCE_SHA = "1ebf35629483da73824db1ad4b99c0d857ef9922da6e8406a9311c638603f162"
PHONEMIZER_SHA = "ffc13a281c4bc42f4871b252f701490c95c86cf03e8034e44cbd735dfb4d417d"
LOCK = Path(__file__).with_name("kokoro-delivery-lock.json")
PACKAGES = frozenset((
    "addict", "cn2an", "flatbuffers", "google", "jieba", "misaki", "numpy",
    "numpy.libs", "onnxruntime", "ordered_set", "packaging", "proces", "pypinyin",
    "pypinyin_dict", "regex",
))
DISTRIBUTIONS = (PACKAGES - {"google", "numpy.libs"}) | {"protobuf"}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def regular(path):
    require(path.is_file() and not path.is_symlink() and path.resolve() == path,
            f"Invalid input file: {path}")
    return path


def members(root):
    for path in sorted(root.rglob("*")):
        require(not path.is_symlink() and not path.is_junction(), f"Unexpected link: {path}")
        if path.is_file() and "__pycache__" not in path.parts and path.suffix != ".pyc":
            yield path


def selected_runtime(path, root):
    relative = path.relative_to(root)
    if relative.parts[0] == "espeak":
        return True
    if relative.parts[:2] == ("Lib", "site-packages"):
        if len(relative.parts) < 3:
            return False
        package = relative.parts[2]
        return (package in PACKAGES or
                package.endswith(".dist-info") and package.split("-", 1)[0] in DISTRIBUTIONS)
    return relative.parts[0] not in {"Scripts", "include", "libs"}


def write_json(path, value):
    with path.open("x", encoding="utf-8", newline="\n") as output:
        json.dump(value, output, ensure_ascii=False, indent=2, sort_keys=True)
        output.write("\n")


def verify_source(path, espeak):
    require(digest(regular(path)) == SOURCE_SHA, "Unexpected GPL corresponding source")
    with ZipFile(path) as archive:
        mapping = json.loads(archive.read("ipa-helper/binary-source-map.json"))
    manifest = regular(espeak / "phonemizer-manifest.json")
    require(digest(manifest) == PHONEMIZER_SHA, "Unexpected phonemizer manifest")
    require(mapping["manifest"] == json.loads(manifest.read_bytes()), "GPL source mapping mismatch")
    for name, expected in mapping["manifest"].items():
        require(digest(regular(espeak / name)) == expected, f"Asset mismatch: {name}")
    require(digest(espeak / "espeak-ipa.exe") == mapping["helper_sha256"], "Helper mismatch")
    require(digest(espeak / "espeak-ng.dll") == mapping["dll_sha256"], "DLL mismatch")


def build(root, source, dest):
    verify_source(source, root / "espeak")
    dest.mkdir()
    with ZipFile(dest / RUNTIME, "x", ZIP_DEFLATED, compresslevel=6) as archive:
        for path in members(root):
            if selected_runtime(path, root):
                info = ZipInfo(path.relative_to(root).as_posix())
                info.compress_type = ZIP_DEFLATED
                with path.open("rb") as data, archive.open(info, "w") as entry:
                    shutil.copyfileobj(data, entry)
    shutil.copyfile(source, dest / SOURCE)
    write_json(dest / "delivery.json", {
        name: {"sha256": digest(dest / name), "bytes": (dest / name).stat().st_size}
        for name in (RUNTIME, SOURCE)
    })


def extract_runtime(archive, target):
    seen = set()
    with ZipFile(archive) as payload:
        for entry in payload.infolist():
            path = PurePosixPath(entry.filename)
            names = path.parts
            require(bool(names) and path.as_posix() == entry.filename
                    and all(re.fullmatch(r"[\w .!()+-]+", name) and name not in (".", "..")
                            and not name.endswith((".", " ")) and not Path(name).is_reserved()
                            for name in names)
                    and entry.filename.casefold() not in seen and not entry.is_dir(),
                    f"Invalid runtime entry: {entry.filename}")
            seen.add(entry.filename.casefold())
            destination = target.joinpath(*names)
            destination.parent.mkdir(parents=True, exist_ok=True)
            with payload.open(entry) as data, destination.open("xb") as output:
                shutil.copyfileobj(data, output)


def run_worker(python, worker, model, job, request):
    job.mkdir()
    write_json(job / "request.json", dict(
        model_path=str(model), engine="kokoro-82m", preinstalled=True, **request
    ))
    env = {key: value for key, value in os.environ.items() if not key.startswith("PYTHON")}
    env.update(TEMP=str(job), TMP=str(job), APPDATA=str(job), LOCALAPPDATA=str(job))
    subprocess.run([python, "-I", "-B", "-X", "utf8", worker, job], env=env, check=True, timeout=180)
    return json.loads((job / "result.json").read_bytes())


def stage_model(source, target, files):
    for name, expected in files.items():
        original = regular(source / name)
        destination = target / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(original, destination)
        require(digest(destination) == expected, f"Model checksum mismatch: {name}")


def qualify(delivery, source_tree, model, reference, dest):
    runtime = regular(delivery / RUNTIME)
    source = regular(delivery / SOURCE)
    lock = json.loads(regular(LOCK.resolve()).read_bytes())
    for path in (runtime, source):
        require(path.stat().st_size == lock["artifacts"][path.name]["bytes"],
                "Delivery checksum mismatch")
    require(not os.path.lexists(dest), "Destination already exists")
    worker = regular(source_tree / "backend/production_runtime.py")
    cases = json.loads(regular(reference).read_bytes())
    with TemporaryDirectory(dir=dest.parent, prefix="kr-") as tmp:
        stage = Path(tmp)
        payload = stage / "delivery"
        python_dir = payload / "python"
        python_dir.mkdir(parents=True)
        notices = payload / "corresponding-source"
        notices.mkdir()
        extracted_from = stage / RUNTIME
        source_copy = notices / SOURCE
        for provided, staged in ((runtime, extracted_from), (source, source_copy)):
            shutil.copyfile(provided, staged)
            pin = lock["artifacts"][provided.name]
            require(staged.stat().st_size == pin["bytes"] and digest(staged) == pin["sha256"],
                    "Delivery checksum mismatch")
        extract_runtime(extracted_from, python_dir)
        verify_source(source_copy, python_dir / "espeak")
        model_dir = payload / "model"
        stage_model(model, model_dir, lock["model_files"])
        python = python_dir / "python.exe"
        probe = run_worker(python, worker, model_dir, stage / "probe", {"operation": "probe"})
        require(probe["version"] == "1.32.0", "Unexpected synthesis runtime")
        samples = {}
        for voice, language in (("am_michael", "en"), ("zm_yunxi", "zh")):
            expected_samples = cases[voice]
            job = stage / voice
            run_worker(python, worker, model_dir, job, dict(
                operation="synthesize", language=language,
                parameters=dict(standard_voice=voice, mandarin_voice=voice, production_speed=100),
                segments=[case["text"] for case in expected_samples],
            ))
            samples[voice] = []
            for index, case in enumerate(expected_samples):
                with wave.open(str(job / f"voice-{index}.wav")) as wav:
                    frames = wav.getnframes()
                    pcm = hashlib.sha256(wav.readframes(frames)).hexdigest()
                    require(wav.getframerate() == 24000 and frames == case["frames"]
                            and pcm == case["pcm_sha256"], "Synthesis parity changed")
                    samples[voice].append({"frames": frames, "pcm_sha256": pcm})
        write_json(payload / "verification.json", {
            "probe": probe, "samples": samples, "runtime_sha256": lock["artifacts"][RUNTIME]["sha256"], "source_sha256": SOURCE_SHA,
        })
        payload.rename(dest)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest="action", required=True)
    pack = commands.add_parser("build")
    for name in ("runtime", "source", "destination"):
        pack.add_argument(name, type=Path)
    test = commands.add_parser("qualify")
    for name in ("delivery", "source_tree", "model", "reference", "destination"):
        test.add_argument(name, type=Path)
    args = cli.parse_args()
    if args.action == "build":
        build(args.runtime.resolve(), args.source.resolve(), args.destination.absolute())
    else:
        qualify(args.delivery.resolve(), args.source_tree.resolve(),
                args.model.resolve(), args.reference.resolve(), args.destination.absolute())


if __name__ == "__main__":
    main()
