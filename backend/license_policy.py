"""Bundled, revision-scoped licensing evidence. Local manifests cannot grant clearance."""

from datetime import date
from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path

from schemas import LicenseClassification, LicenseRecord


@lru_cache(maxsize=1)
def catalog():
    return json.loads(Path(__file__).with_name("model-license-audit.json").read_text(encoding="utf-8"))


def audit_for(model):
    audit = catalog()
    entry = audit["models"].get(model.id)
    if not entry or (model.engine_id, model.revision) != (entry["engine"], entry["revision"]):
        return None
    reviewed_on = entry.get("reviewed_on", audit["reviewed_on"])
    records = []
    for item in entry["records"]:
        kind = item["kind"]
        values = {key: value for key, value in item.items() if key not in {"kind", "verified"}}
        if item["verified"] and item.get("exact_revision"):
            values.update(verification="verified", verified_on=reviewed_on,
                          verification_source=item["official_url"])
        records.append(LicenseRecord(kind=kind, license=values))
    return LicenseClassification(entry["classification"]), date.fromisoformat(reviewed_on), entry["notes"], records


def notice_version(model, classification, notes):
    body = {"id": model.id, "revision": model.revision, "classification": classification, "notes": notes,
            "records": [record.model_dump(mode="json") for record in model.licenses]}
    return sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()
