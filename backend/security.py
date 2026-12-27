from logging import Formatter, getLogger
from logging.handlers import RotatingFileHandler
from pathlib import Path
import json
import re
import secrets
from typing import Protocol

TOKEN = re.compile(r"[0-9a-f]{64}")
SENSITIVE = re.compile(r"(?i)(bearer\s+|(?:api[_ -]?key|token|password)\s*[:=]\s*)\S+|\b[0-9a-f]{64}\b")


def authenticated(header: str, token: str) -> bool:
    scheme, _, supplied = header.partition(" ")
    return (scheme.lower() == "bearer" and TOKEN.fullmatch(supplied) is not None
            and secrets.compare_digest(supplied, token))


class CredentialStore(Protocol):
    """Future OS-backed BYOK adapter. The core has no credential persistence."""
    def read(self, connection_id: str) -> str | None: ...
    def write(self, connection_id: str, secret: str) -> None: ...
    def remove(self, connection_id: str) -> None: ...


class JsonFormatter(Formatter):
    def format(self, record):
        return json.dumps({"time": self.formatTime(record), "level": record.levelname,
                           "event": SENSITIVE.sub("[redacted]", record.getMessage())})


def configure_logs(directory: Path):
    from storage import safe_child
    log = getLogger("voxora")
    handler = RotatingFileHandler(safe_child(directory, "core.log"), maxBytes=1_048_576,
                                  backupCount=2, encoding="utf-8")
    handler.setFormatter(JsonFormatter())
    log.addHandler(handler)
    log.setLevel("INFO")
