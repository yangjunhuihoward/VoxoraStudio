"""Local, versioned snapshots. No content is written to the legacy catalog."""
import hashlib
import json
import os
from contextlib import contextmanager
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import RLock
from time import sleep
from uuid import uuid4

from storage import safe_child


def uid():
    return str(uuid4())


def encoded(value):
    return json.dumps(value, allow_nan=False, sort_keys=True, separators=(',', ':')).encode()


def identity(value):
    return hashlib.sha256(encoded(value)).hexdigest()


def retry_sharing(operation, *, windows=os.name == "nt"):
    delays = (0.01, 0.02, 0.04, 0.08, 0.16) if windows else ()
    for delay in delays:
        try:
            return operation()
        except PermissionError as error:
            if getattr(error, "winerror", None) not in (None, 5, 32, 33):
                raise
            sleep(delay)
    return operation()


def atomic(path, data):
    temp = None
    try:
        with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
            temp = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        retry_sharing(lambda: os.replace(temp, path))
    finally:
        if temp:
            temp.unlink(missing_ok=True)


class Conflict(Exception):
    pass


_lock = RLock()


@contextmanager
def exclusive(path):
    with _lock, path.open('a+b') as stream:
        stream.seek(0)
        if os.name == 'nt':
            import msvcrt
            msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


class Snapshot:
    def __init__(self, root, name, initial=dict):
        root.mkdir(parents=True, exist_ok=True)
        self.path = safe_child(root, name + '.json')
        self.previous = safe_child(root, name + '.previous.json')
        self.guard = safe_child(root, name + '.lock')
        self.initial = initial

    def _load(self):
        damaged = False
        for path in (self.path, self.previous):
            try:
                raw = retry_sharing(path.read_bytes)
            except FileNotFoundError:
                continue
            try:
                doc = json.loads(raw)
                if doc['version'] != 1:
                    raise Conflict('unsupported snapshot version')
                checksum = doc.pop('sha256')
                if identity(doc) == checksum and type(doc['revision']) is int:
                    return doc['revision'], doc['value'], raw, damaged
            except (ValueError, KeyError, TypeError, AttributeError):
                pass
            damaged = True
        if damaged:
            raise Conflict('no valid snapshot')
        return 0, self.initial(), None, False

    def read(self):
        with _lock:
            return self._load()[:2]

    def update(self, change, expected=None):
        with exclusive(self.guard):
            revision, value, prior, damaged = self._load()
            if expected is not None and expected != revision:
                raise Conflict('stale revision')
            result = change(value)
            doc = dict(version=1, revision=revision+1, value=value)
            current = encoded(dict(doc, sha256=identity(doc)))
            if damaged and self.path.exists():
                atomic(self.path.with_name(uid()+'.damaged'), self.path.read_bytes())
            if prior:
                atomic(self.previous, prior)
            atomic(self.path, current)
            return result


class Settings:
    def __init__(self, root):
        self.snapshot = Snapshot(root, 'settings')

    def remember(self, operation, directory):
        directory = Path(directory)
        if directory.is_dir():
            self.snapshot.update(lambda data: data.setdefault('directories', {}).update({operation:str(directory)}))

    def directory(self, operation, explicit=None, fallback=None):
        saved = self.snapshot.read()[1].get('directories', {}).get(operation)
        for path in (explicit, saved, fallback, Path.home()):
            if path and Path(path).is_dir():
                return Path(path)


class Cache:
    def __init__(self, root):
        self.root = root
        root.mkdir(parents=True, exist_ok=True)

    def entry(self, content, model_revision, reference, parameters):
        key = identity([1, content, model_revision, reference, parameters])
        return safe_child(self.root, key + '.json')

    def get(self, *args):
        try:
            doc = json.loads(self.entry(*args).read_bytes())
            if identity(doc['data']) == doc['sha256']:
                return doc['data']
        except (OSError, ValueError, KeyError, TypeError):
            pass

    def put(self, data, *args):
        atomic(self.entry(*args), encoded(dict(data=data, sha256=identity(data))))
