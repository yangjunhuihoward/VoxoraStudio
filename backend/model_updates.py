"""Revision discovery and staged installs for the existing local model catalog."""

from contextlib import nullcontext
from concurrent.futures import ThreadPoolExecutor
from errno import ENOSPC
from hashlib import sha1, sha256
from http.client import HTTPException
import json
from pathlib import Path
import re
import shutil
from tempfile import TemporaryDirectory
from typing import NamedTuple, Callable
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from catalog_packages import HubRevision, OfflineCatalogRevision, RevisionFile
from database import ProjectError
from model_packages import atomic_write, read_bounded
from media_processing import ALIGN, DENOISE, VAD
from model_update_policy import HUB_CHECK_ONLY, WEIGHT_SUFFIXES, WHISPER_MODELS, valid_files
from production_engines import CHATTERBOX, DEVICE_PROBED_ENGINES, RETIRED_LOCAL_MODELS, WHISPER, artifact_path
from storage import safe_child
from supporting_tools import VISION_TOOLS


HUB = "https://huggingface.co"
LIMIT = 16 * 1024**3
BLOCK = 1024**2
GITHUB = "https://api.github.com"
SOURCE_HOSTS = {"huggingface.co", "api.github.com", "raw.githubusercontent.com"}
SILERO_REPO = "snakers4/silero-vad"
SILERO_FILE = "src/silero_vad/data/silero_vad.onnx"
OFFLINE_TOOLS = {VAD, ALIGN}
OFFLINE_TTS = {CHATTERBOX}


class SourceRedirect(HTTPRedirectHandler):
    max_redirections = 4

    def __init__(self, hosts):
        self.hosts = hosts

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urlsplit(newurl)
        if (target.scheme != "https" or target.netloc != target.hostname or target.hostname not in self.hosts):
            raise ProjectError("model_update_source", 422)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def source_open(url, *, blobs=False):
    target = urlsplit(url)
    origin = target.hostname
    if target.scheme != "https" or target.netloc != origin or origin not in SOURCE_HOSTS:
        raise ProjectError("model_update_source", 422)
    hosts = {origin}
    if blobs and origin == "huggingface.co":
        hosts.update({"cdn-lfs.huggingface.co", "cdn-lfs.hf.co", "cdn-lfs-us-1.hf.co",
                      "cas-bridge.xethub.hf.co", "us.aws.cdn.hf.co"})
    opener = build_opener(ProxyHandler({}), SourceRedirect(hosts))
    request = Request(url, headers={"Accept": "*/*",
                                    "Accept-Encoding": "identity", "User-Agent": "Voxora-Studio"})
    return opener.open(request, timeout=15)


def read_source(url, limit=1024**2, *, blobs=False):
    with source_open(url, blobs=blobs) as incoming:
        data = incoming.read(limit + 1)
    if len(data) > limit:
        raise ProjectError("model_update_incompatible", 422)
    return data


def download_attempt(url, path, size, digest, check, progress):
    actual = sha256()
    git_blob = sha1(f"blob {size}\0".encode(), usedforsecurity=False) if len(digest) == 40 else None
    received = 0
    with source_open(url, blobs=True) as incoming, path.open("xb") as output:
        while received < size:
            check()
            data = incoming.read(min(BLOCK, size - received))
            if not data:
                break
            output.write(data)
            received += len(data)
            actual.update(data)
            if git_blob:
                git_blob.update(data)
            progress(len(data))
        if received != size:
            raise ConnectionError("Incomplete model download")
        if incoming.read(1) or (git_blob or actual).hexdigest() != digest:
            raise ProjectError("invalid_model_package", 422)
    return actual.hexdigest()


def download(url, path, size, digest, check, progress):
    received = 0

    def transferred(count):
        nonlocal received
        received += count
        progress(count)

    for attempt in range(2):
        check()
        try:
            return download_attempt(url, path, size, digest, check, transferred)
        except HTTPError as exc:
            exc.close()
            if exc.code in (401, 403):
                raise ProjectError("model_update_download_access", 422) from None
            if exc.code not in (408, 429, 500, 502, 503, 504):
                raise ProjectError("model_update_download", 422) from None
            failure = "model_update_download"
        except (URLError, TimeoutError, ConnectionError, HTTPException) as exc:
            cause = exc.reason if isinstance(exc, URLError) else exc
            failure = "model_update_download_timeout" if isinstance(cause, TimeoutError) else "model_update_download"
        except OSError as exc:
            if exc.errno == ENOSPC:
                raise ProjectError("model_disk_space", 422) from None
            raise
        if attempt == 0:
            path.unlink(missing_ok=True)
            if received:
                progress(-received)
                received = 0
    raise ProjectError(failure, 422)


def copy_offline_artifact(source, destination, size, digest, declared, check, progress):
    checksum = sha256()
    git_blob = sha1(f"blob {size}\0".encode(), usedforsecurity=False) if len(digest) == 40 else None
    if not source.is_file() or source.stat().st_size != size:
        raise ProjectError("invalid_model_package", 422)
    received = 0
    try:
        with source.open("rb") as incoming, (destination.open("xb") if destination else nullcontext()) as outgoing:
            while block := incoming.read(BLOCK):
                check()
                received += len(block)
                if received > size:
                    raise ProjectError("invalid_model_package", 422)
                checksum.update(block)
                if git_blob:
                    git_blob.update(block)
                if outgoing:
                    outgoing.write(block)
                progress(len(block))
    except OSError as exc:
        if exc.errno == ENOSPC:
            raise ProjectError("model_disk_space", 422) from None
        raise
    if received != size or checksum.hexdigest() != declared or (git_blob or checksum).hexdigest() != digest:
        raise ProjectError("invalid_model_package", 422)


def remote_json(url):
    return json.loads(read_source(url))


def remote_json_file(url):
    return json.loads(read_source(url, 32 * BLOCK, blobs=True))


def hub_revision(repo, current, *, artifacts=True):
    url = f"{HUB}/api/models/{repo}"
    query = "?blobs=true" if artifacts else ""
    info = remote_json(f"{url}/revision/main{query}")
    revision = info["sha"]
    if info.get("id", info.get("modelId")) != repo or not re.fullmatch(r"[a-f0-9]{40}", revision):
        raise ProjectError("model_update_incompatible", 422)
    if revision == current:
        return None
    ids = [entry["id"] for entry in remote_json(f"{url}/commits/main")]
    if revision not in ids or current not in ids or ids.index(revision) >= ids.index(current):
        raise ProjectError("model_update_incompatible", 422)
    return info


def review_candidate(revision, validate, *args):
    try:
        return validate(*args)
    except ProjectError as exc:
        if exc.code == "model_update_incompatible":
            reason = "model_update_review_metadata"
        elif exc.code.startswith("model_update_review_"):
            reason = exc.code
        else:
            raise
    except (KeyError, TypeError, ValueError, AttributeError):
        reason = "model_update_review_metadata"
    return {"revision": revision, "metadata_only": True, "review_reason": reason}


class UpdateSource(NamedTuple):
    discover: Callable
    install: Callable | None = None


class ModelUpdates:
    def __init__(self, catalog, packages):
        self.catalog = catalog
        self.packages = packages
        self.engines = catalog.engines
        self.hugging_face = UpdateSource(self.hub_candidate, self.install_files)
        self.github = {
            VAD: UpdateSource(self.silero_candidate, self.install_files),
            DENOISE: UpdateSource(self.deepfilter_release),
        }
        self.hugging_face_metadata = UpdateSource(self.hub_metadata)

    def supports_offline(self, key):
        if key[0] in RETIRED_LOCAL_MODELS or key[0] not in self.catalog.hub_baselines:
            return False
        if key in self.catalog.media_versions:
            return key[0] in OFFLINE_TOOLS
        local = self.catalog.local.get(key)
        return bool(local and (local[0] in OFFLINE_TTS or key[0] in WHISPER_MODELS))

    def offline_identity(self, key):
        if key in self.catalog.media_versions:
            tool = self.catalog.media_versions[key]
            return tool.release, tool.weights_license
        definition = self.catalog.local[key][1]
        return definition.runtime_version, definition.license

    def offline_receipt(self, name, revision, *, create=False):
        folder = safe_child(self.engines.storage.paths["cache"], "offline-model-reviews-v1")
        if create:
            folder.mkdir(exist_ok=True)
        return safe_child(folder, f"{name}-{revision}.json")

    def remember_offline_review(self, key, candidate):
        if self.supports_offline(key):
            path = self.offline_receipt(key[0], candidate["revision"], create=True)
            atomic_write(path, json.dumps({"id": key[0], "revision": candidate["revision"],
                "identity": self.offline_identity(key), "files": candidate["files"]}).encode())

    def offline_files(self, key, revision):
        name = key[0]
        known = name, revision
        if known in self.catalog.media_versions:
            files = self.catalog.media_versions[known].files
        elif known in self.catalog.local:
            files = self.catalog.local[known][1].pinned_artifacts()
        else:
            files = ()
        required, allowed = self.catalog.revision_files(name)
        if (files and valid_files({path for path, _, _ in files}, required, allowed, whisper=name in WHISPER_MODELS)
                and all(size and re.fullmatch(r"[a-f0-9]{64}", digest) for _, size, digest in files)):
            return {path: (size, digest) for path, size, digest in files}
        try:
            receipt = json.loads(read_bounded(self.offline_receipt(name, revision)))
            if (receipt["id"], receipt["revision"], tuple(receipt["identity"])) == (name, revision, self.offline_identity(key)):
                return {path: (size, digest) for path, (size, digest) in receipt["files"].items()}
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            pass
        raise ProjectError("model_import_review_required", 422)

    def import_offline(self, key, source, payload, check, report):
        package = OfflineCatalogRevision.model_validate_json(payload)
        if (package.runtime_version, package.license) != self.offline_identity(key):
            raise ProjectError("model_update_incompatible", 422)
        item = HubRevision(schema_version=1, adapter="hugging-face", id=package.id,
                           revision=package.revision, files=package.files)
        self.catalog.hub_definition(item)
        expected = self.offline_files(key, item.revision)
        files = {file.path: file for file in item.files}
        if files.keys() != expected.keys() or any(
                file.size_bytes != expected[path][0] or len(expected[path][1]) == 64 and file.sha256 != expected[path][1]
                for path, file in files.items()):
            raise ProjectError("invalid_model_package", 422)

        total = sum(size for size, _ in expected.values())
        copied = 0

        def progress(size):
            nonlocal copied
            copied += size
            report("copying", copied, total)

        def read_file(path, destination, size, digest):
            copy_offline_artifact(artifact_path(source, path), destination, size, digest,
                                  files[path].sha256, check, progress)
            return files[path].sha256

        self.install_files(key, {"revision": item.revision, "files": expected, "bytes": total},
                           check, progress, report, local_reader=read_file)

    def state(self, model):
        return self.catalog.states.get(model) or self.packages.states.get(model)

    def can_verify(self, key, installed):
        if not installed:
            return False
        if key in self.catalog.media_versions:
            return key[0] != DENOISE and self.catalog.media.runtime(key[0]).is_file()
        owner = self.catalog.local.get(key)
        if not owner and key in self.packages.versions:
            owner = WHISPER, self.packages.versions[key].definition()
        if not owner:
            return False
        try:
            return self.engines.paths(*owner)[1].is_file()
        except (OSError, ValueError, ProjectError):
            return False

    def limit(self, key):
        model, _ = key
        if model in VISION_TOOLS:
            return "managed_vision_runtime"
        if model == DENOISE:
            return "native_executable"
        return HUB_CHECK_ONLY.get(model)

    def source(self, key):
        model, revision = key
        if model in RETIRED_LOCAL_MODELS:
            return None
        if key in self.catalog.media_versions and model in self.github:
            return self.github[model]
        if model in self.catalog.hub_baselines and (key in self.catalog.local or key in self.catalog.media_versions):
            return self.hugging_face
        if key in self.catalog.local and model in HUB_CHECK_ONLY:
            return self.hugging_face_metadata
        return None

    def supports(self, key, *, check_only=False):
        source = self.source(key)
        return source is not None and (check_only or source.install is not None)

    def search(self, query, category="all", *, allowed=None):
        query = query.strip()
        if not query:
            return []
        normalize = lambda value: re.sub(r"[^a-z0-9]", "", value.casefold())
        matched = []
        repository_names = {definition.repository: key[0] for key, (_, definition) in self.catalog.local.items()}
        for name, state in self.catalog.states.copy().items():
            key = name, state.active
            if allowed is not None and key not in allowed:
                continue
            record = self.catalog.available[key]
            kinds = set()
            if "stt" in record.capabilities:
                kinds.add("stt")
            if {"tts", "voice_cloning"} & record.capabilities:
                kinds.add("tts")
            if not kinds:
                kinds.add("tools")
            kind = next(iter(sorted(kinds)))
            local = self.catalog.local.get(key)
            repository = (local[1].repository if local else str(record.source_url or ""))
            if ((category == "all" or category in kinds) and self.supports(key) and normalize(query)
                    and any(normalize(query) in normalize(label) for label in (name, record.name, repository))):
                matched.append((key, kind, repository))

        def catalog_match(entry):
            key, kind, repository = entry
            # Check publisher metadata only. The approval action independently builds the installation offer.
            try:
                result = self.acquisition_candidate(key)
            except ProjectError as exc:
                return {"repository": repository, "model": key[0], "category": kind, "status": exc.code}
            return {"repository": repository, "model": key[0], "category": kind, "status": "available", "source": result["source"]}

        def discover(entry):
            author, prefix, kind = entry
            query_repo = next((repository for key, _, repository in matched if repository.startswith(f"{author}/")
                               and self.catalog.available[key].name.casefold() == query.casefold()), query)
            params = urlencode({"author": author, "search": query_repo.split("/")[-1].replace(" ", "-"), "limit": 20})
            rows = remote_json(f"{HUB}/api/models?{params}")
            if not isinstance(rows, list):
                raise ValueError("Unexpected Hub search result")
            return [{"repository": row["id"], "model": repository_names.get(row["id"]), "category": kind,
                     "status": "review_required", "source": f"{HUB}/{row['id']}"}
                    for row in rows[:20] if isinstance(row, dict) and isinstance(row.get("id"), str)
                    and re.fullmatch(re.escape(f"{author}/{prefix}") + r"[A-Za-z0-9_.-]{1,90}", row["id"])
                    and not row.get("private")]

        publishers = [] if allowed is not None else [("Systran", "faster-whisper-", "stt")]
        with ThreadPoolExecutor(max_workers=4) as pool:
            known = list(pool.map(catalog_match, matched[:6]))
            found = []
            try:
                for rows in pool.map(discover, [item for item in publishers if category in ("all", item[2])]):
                    found.extend(rows)
            except (OSError, HTTPException, ValueError):
                if not known:
                    raise ProjectError("model_update_source", 422) from None
        seen = {row["repository"] for row in known}
        return known + [row for row in found if row["repository"] not in seen]

    def acquisition_candidate(self, key):
        if not self.supports(key):
            raise ProjectError("unsupported_processing_model", 422)
        name, revision = key
        try:
            if name == VAD:
                repo = f"{GITHUB}/repos/{SILERO_REPO}"
                commit = remote_json(f"{repo}/commits/{revision}")
                tree = commit["commit"]["tree"]["sha"]
                if commit["sha"] != revision or not re.fullmatch(r"[a-f0-9]{40}", tree):
                    raise ProjectError("model_update_review_metadata", 422)
                return self.silero_plan(key, repo, revision, tree)
            if name == ALIGN:
                repo, license_id = "facebook/wav2vec2-base-960h", self.catalog.media_versions[key].weights_license
            else:
                definition = self.catalog.local[key][1]
                repo, license_id = definition.repository, definition.license
            info = remote_json(f"{HUB}/api/models/{repo}/revision/{revision}?blobs=true")
            if info["sha"] != revision or info.get("id", info.get("modelId")) != repo:
                raise ProjectError("model_update_review_metadata", 422)
            return self.hub_plan(key, repo, license_id, info)
        except (OSError, HTTPException):
            raise ProjectError("model_update_source", 422) from None
        except (KeyError, TypeError, ValueError, AttributeError):
            raise ProjectError("model_update_incompatible", 422) from None

    def verify(self, key, directory, check):
        if item := self.packages.versions.get(key):
            self.engines.local(WHISPER, directory, "probe", check, definition=item.definition(),
                               package_probe=True, package_cuda="gpu" in item.devices)
            self.packages.refresh(key[0])
        elif key in self.catalog.media_versions:
            definition = self.catalog.media_versions[key]
            if not self.catalog.media.is_installed(key[0], definition):
                raise ProjectError("model_not_ready", 422)
            self.catalog.media.verify_update(key[0], directory, self.catalog.media.model(key[0], definition), check)
        else:
            engine, definition = self.catalog.local[key]
            self.engines.local(engine, directory, "probe", check, definition=definition)
            self.catalog.refresh(key[0])

    def discover(self, key):
        try:
            source = self.source(key)
            if not source:
                raise ProjectError("unsupported_processing_model", 422)
            return source.discover(key)
        except (OSError, HTTPException):
            raise ProjectError("model_update_source", 422) from None
        except (KeyError, TypeError, ValueError, AttributeError):
            raise ProjectError("model_update_incompatible", 422) from None

    def hub_metadata(self, key):
        info = hub_revision(self.catalog.local[key][1].repository, key[1], artifacts=False)
        return {"revision": info["sha"], "metadata_only": True} if info else None

    def hub_candidate(self, key):
        if key[0] == ALIGN:
            repo, license_id = "facebook/wav2vec2-base-960h", self.catalog.media_versions[key].weights_license
        else:
            definition = self.catalog.local[key][1]
            repo, license_id = definition.repository, definition.license
        info = hub_revision(repo, key[1])
        if not info:
            return None
        return review_candidate(info["sha"], self.hub_plan, key, repo, license_id, info)

    def hub_plan(self, key, repo, license_id, info):
        revision = info["sha"]
        if info.get("private") or info.get("gated"):
            raise ProjectError("model_update_review_access", 422)
        if (info.get("cardData") or {}).get("license") != license_id.lower():
            raise ProjectError("model_update_review_license", 422)
        siblings = {entry["rfilename"]: entry for entry in info["siblings"]}
        if "README.md" not in siblings:
            raise ProjectError("model_update_review_license", 422)
        required, allowed = self.catalog.revision_files(key[0])
        names = allowed & siblings.keys()
        if not valid_files(names, required, allowed, whisper=key[0] in WHISPER_MODELS):
            raise ProjectError("model_update_review_layout", 422)
        files = {}
        for name in sorted(names):
            entry = siblings[name]
            size = entry["size"]
            lfs = entry.get("lfs")
            digest = lfs["sha256"] if lfs else entry["blobId"]
            weight = name.endswith(WEIGHT_SUFFIXES)
            if ((weight and not lfs) or type(size) is not int or not 0 < size <= (LIMIT if weight else 32 * BLOCK)
                    or not re.fullmatch(r"[a-f0-9]{64}" if lfs else r"[a-f0-9]{40}", digest)
                    or lfs and lfs["size"] != size):
                raise ProjectError("model_update_review_metadata", 422)
            files[name] = size, digest
        if key[0] == ALIGN or key[0] not in WHISPER_MODELS:
            for path in ("config.json", "preprocessor_config.json", "speech_tokenizer/config.json"):
                if path in files:
                    config = remote_json_file(f"{HUB}/{repo}/resolve/{revision}/{path}")
                    if config.get("auto_map") or config.get("custom_pipelines"):
                        raise ProjectError("model_update_review_runtime", 422)
        baseline = self.catalog.available[self.catalog.hub_baselines[key[0]]]
        return {"revision": revision, "source": f"{HUB}/{repo}/tree/{revision}", "license": license_id,
                "license_url": f"{HUB}/{repo}/blob/{revision}/README.md", "download_root": f"{HUB}/{repo}/resolve/{revision}",
                "files": files, "bytes": sum(size for size, _ in files.values()),
                "restrictions": list(dict.fromkeys(text for item in baseline.licenses if item.kind == "model_weights"
                                                   for text in item.license.restrictions))}

    def silero_candidate(self, key):
        repo = f"{GITHUB}/repos/{SILERO_REPO}"
        release = remote_json(f"{repo}/releases/latest")
        tag = release["tag_name"]
        if not re.fullmatch(r"v\d+\.\d+(?:\.\d+)?", tag):
            raise ProjectError("model_update_incompatible", 422)
        commit = remote_json(f"{repo}/commits/{tag}")
        revision = commit["sha"]
        tree = commit["commit"]["tree"]["sha"]
        if not all(re.fullmatch(r"[a-f0-9]{40}", value) for value in (revision, tree)):
            raise ProjectError("model_update_incompatible", 422)
        if revision == key[1]:
            return None
        if remote_json(f"{repo}/compare/{key[1]}...{revision}")["status"] != "ahead":
            raise ProjectError("model_update_incompatible", 422)
        return review_candidate(revision, self.silero_plan, key, repo, revision, tree)

    def silero_plan(self, key, repo, revision, tree):
        directory = remote_json(f"{repo}/git/trees/{tree}?recursive=1")
        paths = {entry["path"]: entry for entry in directory["tree"]}
        if directory["truncated"]:
            raise ProjectError("model_update_review_metadata", 422)
        license_blob = remote_json(f"{repo}/contents/LICENSE?ref={key[1]}")
        if paths.get("LICENSE", {}).get("sha") != license_blob["sha"]:
            raise ProjectError("model_update_review_license", 422)
        if SILERO_FILE not in paths:
            raise ProjectError("model_update_review_layout", 422)
        file = paths[SILERO_FILE]
        size, digest = file["size"], file["sha"]
        if (file["type"] != "blob"
                or file["mode"] != "100644" or type(size) is not int or not 200000 < size <= 32 * BLOCK
                or not re.fullmatch(r"[a-f0-9]{40}", digest)):
            raise ProjectError("model_update_review_metadata", 422)
        root = f"https://github.com/{SILERO_REPO}"
        return {"revision": revision, "source": f"{root}/tree/{revision}", "license": "MIT",
                "license_url": f"{root}/blob/{revision}/LICENSE", "restrictions": [], "bytes": size,
                "download_root": f"https://raw.githubusercontent.com/{SILERO_REPO}/{revision}/src/silero_vad/data",
                "files": {"silero_vad.onnx": (size, digest)}}

    def deepfilter_release(self, key):
        release = remote_json(f"{GITHUB}/repos/Rikorose/DeepFilterNet/releases/latest")["tag_name"]
        if not re.fullmatch(r"v\d+\.\d+\.\d+", release):
            raise ProjectError("model_update_incompatible", 422)
        version = lambda name: tuple(int(part) for part in name.split("."))
        current = self.catalog.media_versions[key].release
        return {"revision": release, "metadata_only": True} if version(release[1:]) > version(current) else None

    def install(self, key, plan, check, report):
        received = 0

        def progress(size):
            nonlocal received
            received += size
            report("downloading", received, plan["bytes"])

        report("downloading", 0, plan["bytes"])
        source = self.source(key)
        if not source or not source.install:
            raise ProjectError("unsupported_processing_model", 422)
        source.install(key, plan, check, progress, report)

    def install_files(self, key, plan, check, progress, report, *, local_reader=None):
        revision = plan["revision"]
        name = key[0]
        if key in self.catalog.media_versions:
            root = self.catalog.media.models
            if not root.is_absolute() or root.resolve() != root:
                raise ProjectError("invalid_model_directory", 422)
            known = self.catalog.media_versions.get((name, revision))
            destination = self.catalog.media.model(name, known) if known else safe_child(root, f"{name}-{revision}")
        else:
            engine, current = self.catalog.local[key]
            destination, _ = self.engines.paths(engine, current._replace(revision=revision))
        folder = self.catalog.folder(name)
        entry = safe_child(folder, revision)
        if destination.exists():
            if local_reader:
                source_files = [RevisionFile(path=path, size_bytes=size, sha256=local_reader(path, None, size, digest))
                                for path, (size, digest) in plan["files"].items()]
            if local_reader and not entry.exists() and ((name, revision) in self.catalog.local or
                                                        (name, revision) in self.catalog.media_versions):
                item = HubRevision(schema_version=1, adapter="hugging-face", id=name, revision=revision, files=source_files)
            else:
                item = HubRevision.model_validate_json(read_bounded(entry))
            if (item.id != key[0] or item.revision != revision or
                    {file.path for file in item.files} != plan["files"].keys()):
                raise ProjectError("model_revision_conflict", 409)
            for file in item.files:
                size, digest = plan["files"][file.path]
                if file.size_bytes != size or (len(digest) == 64 and file.sha256 != digest):
                    raise ProjectError("model_revision_conflict", 409)
                if len(digest) == 40:
                    with artifact_path(destination, file.path).open("rb") as original:
                        data = original.read(size + 1)
                    if len(data) != size or sha1(f"blob {size}\0".encode() + data, usedforsecurity=False).hexdigest() != digest:
                        raise ProjectError("invalid_model_package", 422)
            definition = self.catalog.hub_definition(item)
            report("verifying", 0, plan["bytes"])
            with TemporaryDirectory(prefix="verify-", dir=destination.parent) as work:
                devices = self.probe_candidate(key, definition, Path(work), destination, check)
            check()
        else:
            if shutil.disk_usage(destination.parent).free < plan["bytes"]:
                raise ProjectError("model_disk_space", 422)
            with TemporaryDirectory(prefix="model-update-", dir=destination.parent) as work:
                directory = Path(work)
                stage = directory / "weights"
                stage.mkdir()
                files = []
                for path, (size, digest) in plan["files"].items():
                    target = artifact_path(stage, path)
                    target.parent.mkdir(exist_ok=True)
                    sha = local_reader(path, target, size, digest) if local_reader else download(
                        f"{plan['download_root']}/{path}", target, size, digest, check, progress)
                    files.append(RevisionFile(path=path, size_bytes=size, sha256=sha))
                item = HubRevision(schema_version=1, adapter="hugging-face", id=name, revision=revision, files=files)
                definition = self.catalog.hub_definition(item)
                report("verifying", plan["bytes"], plan["bytes"])
                devices = self.probe_candidate(key, definition, directory, stage, check)
                known_local = self.catalog.local.get((name, revision))
                if known_local:
                    engine, baseline = known_local
                    _, runtime = self.engines.paths(engine, baseline)
                    safe_child(stage, "voxora-ready.json").write_bytes(self.engines.model_signature(baseline, stage, runtime))
                check()
                report("installing", plan["bytes"], plan["bytes"])
                self.catalog.directory.mkdir(exist_ok=True)
                folder.mkdir(exist_ok=True)
                atomic_write(entry, item.model_dump_json().encode())
                stage.rename(destination)
        report("installing", plan["bytes"], plan["bytes"])
        self.catalog.register_hub(item)
        if devices:
            self.engines.runtime_devices[self.catalog.local[key][0]] = set(devices)
        self.catalog.persist(name, self.catalog.states[name].activate(revision, preserve_enabled=True))

    def probe_candidate(self, key, definition, work, model, check):
        media = key in self.catalog.media_versions
        files = definition.files if media else definition.pinned_artifacts()
        for path, size, expected in files:
            candidate = artifact_path(model, path)
            if media:
                sha = sha256()
                with candidate.open("rb") as source:
                    for block in iter(lambda: source.read(BLOCK), b""):
                        check()
                        sha.update(block)
                if candidate.stat().st_size != size or sha.hexdigest() != expected:
                    raise ProjectError("invalid_model_package", 422)
            if path.endswith(".json") and path.rsplit("/", 1)[-1].endswith("config.json"):
                config = json.loads(candidate.read_bytes())
                if config.get("auto_map") or config.get("custom_pipelines"):
                    raise ProjectError("model_update_incompatible", 422)
        if media:
            self.catalog.media.verify_update(key[0], work, model, check)
            return None
        engine = self.catalog.local[key][0]
        result = self.engines.local(engine, work, "probe", check, definition=definition,
                                    model_directory=model, update_probe=True)
        return result.get("devices") if engine in DEVICE_PROBED_ENGINES else None
