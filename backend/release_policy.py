"""Release catalog membership and execution are separate decisions."""
import json
from pathlib import Path

POLICY = json.loads(Path(__file__).with_name("release-allowlist.json").read_text(encoding="utf-8"))
COMPONENTS = POLICY["components"]


def retained(engine, model=None, revision=None):
    if model is None:
        return any(row["engine"] == engine for row in COMPONENTS.values())
    row = COMPONENTS.get(model)
    return bool(row and row["engine"] == engine and row["revision"] in (None, revision))


def cleared(engine, model, revision):
    return retained(engine, model, revision) and COMPONENTS[model]["state"] in ("approved", "offline")
