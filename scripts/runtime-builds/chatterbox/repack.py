"""Build a downstream metadata-only Chatterbox wheel from a verified source snapshot."""
import argparse
import hashlib
from pathlib import Path
import subprocess
import sys
import tarfile
from zipfile import ZipFile

PINNED_REQUIREMENTS = (
    ('"torch==2.6.0; python_version < \'3.14\'"', '"torch==2.16.0; python_version < \'3.14\'"'),
    ('"torchaudio==2.6.0; python_version < \'3.14\'"', '"torchaudio==2.11.1; python_version < \'3.14\'"'),
    ('"transformers==5.2.0"', '"transformers==5.27.1"'),
    ('"diffusers==0.29.0"', '"diffusers==0.43.0"'),
    ('"safetensors==0.5.3"', '"safetensors==0.8.0"'),
    ('    "gradio==6.8.0",\n', ''),
    ('"resemble-perth @ git+https://github.com/resemble-ai/Perth.git@master"', '"resemble-perth==1.1.0"'),
    ('version = "0.1.7"', 'version = "0.1.7+voxora.1"'),
)
SOURCE_REVISION = "ab55923c27757c90cfcc407baa57dc25a7d25217"
SOURCE_SHA256 = '46ee991e5b68f7c8adad6bb68a8f2465b5f8f669e95116e859b34b67ada3a3d6'
BACKEND_VERSION = "84.2.1"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source_archive", type=Path)
    parser.add_argument("work", type=Path)
    args = parser.parse_args()
    with args.source_archive.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != SOURCE_SHA256:
            raise ValueError("Unverified Chatterbox source")
    work = args.work.resolve()
    work.mkdir()
    with tarfile.open(args.source_archive) as source:
        source.extractall(work, filter="data")
    checkout = work / f"chatterbox-{SOURCE_REVISION}"
    project = checkout / "pyproject.toml"
    metadata = project.read_text(encoding="utf-8")
    for original, qualified in PINNED_REQUIREMENTS:
        if metadata.count(original) != 1:
            raise ValueError(f"Unexpected original dependency declaration: {original}")
        metadata = metadata.replace(original, qualified)
    metadata += '\n[project.optional-dependencies]\ndemo = ["gradio==6.8.0"]\n'
    project.write_text(metadata, encoding="utf-8", newline="\n")

    from importlib.metadata import version
    if version("setuptools") != BACKEND_VERSION:
        raise ValueError("Unexpected setuptools version")
    wheels = work / "wheels"
    subprocess.run([sys.executable, "-I", "-B", "-m", "pip", "--disable-pip-version-check",
                    "wheel", "--no-build-isolation", "--no-index", "--no-deps", "--no-cache-dir",
                    "--wheel-dir", str(wheels), str(checkout)], check=True)
    wheel, = wheels.glob("chatterbox_tts-0.1.7+voxora.1-*.whl")
    payload = checkout / "src/chatterbox"
    with ZipFile(wheel) as archive:
        files = {str(path.relative_to(checkout / "src").as_posix()): path
                 for path in payload.rglob("*.py")}
        if set(files) != {name for name in archive.namelist() if name.startswith("chatterbox/") and name.endswith(".py")}:
            raise ValueError("Unexpected packaged inference code")
        for name, path in files.items():
            if archive.read(name) != path.read_bytes():
                raise ValueError(f"Unexpected modification of inference source: {name}")
    print(f"Verified {len(files)} upstream Python source files in {wheel.name}")


if __name__ == "__main__":
    main()
