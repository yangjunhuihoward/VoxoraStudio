import json
import logging
import os
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from pydantic import ValidationError
from license_policy import audit_for, notice_version
from schemas import (Acknowledgement, CommercialUse, EngineManifest, EngineRecord,
                     LicenseClassification, ModelLicenses, ModelManifest, ModelRecord)
from storage import safe_child

log = logging.getLogger("voxora")
MAX_MANIFEST = 256 * 1024


def commercial_recommendation(records, revision: str) -> bool:
    return (any(record.kind == "model_weights" for record in records) and
            all(record.license.commercial_use == CommercialUse.PERMITTED
                and record.license.verification == "verified"
                and record.license.exact_revision == revision for record in records))


class Registry:
    def __init__(self):
        self.engines: dict[str, EngineRecord] = {}
        self.models: dict[tuple[str, str], ModelRecord] = {}
        self.declarations: dict[tuple[str, str], Acknowledgement] = {}
        self.reviews = {}
        self._acknowledgement_lock = Lock()

    def register_engine(self, item: EngineManifest):
        if item.id in self.engines:
            raise ValueError("Duplicate engine")
        self.engines[item.id] = EngineRecord(**item.model_dump())

    def register_model(self, item: ModelManifest, *, builtin=False):
        key = item.id, item.revision
        engine = self.engines.get(item.engine_id)
        if key in self.models or engine is None or not item.capabilities <= engine.capabilities:
            raise ValueError("Duplicate model, unknown engine or incompatible capabilities")
        if item.source == "catalog":
            raise ValueError("The official catalog has no approved entries")
        review = audit_for(item) if builtin else None
        fields = item.model_dump()
        classification = LicenseClassification.REVIEW_REQUIRED
        if review:
            classification, reviewed_on, notes, records = review
            self.reviews[key] = reviewed_on, notes
            fields["licenses"] = records
        self.models[key] = ModelRecord(**fields, license_classification=classification,
                                       connection_status="unverified" if item.connection else "unconfigured")

    def model(self, model_id: str, revision: str | None):
        if revision is not None:
            return self.models.get((model_id, revision))
        matches = [model for (key, _), model in self.models.items() if key == model_id]
        if len(matches) > 1:
            raise ValueError("A revision is required")
        return next(iter(matches), None)

    def licenses(self, model: ModelRecord):
        key = model.id, model.revision
        date, notes = self.reviews.get(key, (None, None))
        classification = LicenseClassification.EVALUATION_ONLY if model.evaluation_only else model.license_classification
        version = notice_version(model, classification, notes)
        declaration = self.declarations.get(key)
        return ModelLicenses(model_id=model.id, revision=model.revision, records=model.licenses,
                             commercial_recommendation=classification == LicenseClassification.PERMITTED,
                             classification=classification, reviewed_on=date, review_notes=notes, notice_version=version,
                             accepted=bool(declaration and declaration.notice_version == version), user_declaration=declaration)

    def acknowledge_license(self, settings: Path, model_id: str, revision: str, version: str):
        with self._acknowledgement_lock:
            item = self.model(model_id, revision)
            notice = self.licenses(item) if item else None
            if not notice or notice.notice_version != version:
                raise ValueError("License notice changed")
            if notice.accepted:
                return notice
            self.record_acknowledgement(settings, Acknowledgement(model_id=model_id, revision=revision,
                notice_version=version, declared_on=datetime.now(timezone.utc), authorization="declared"))
            return self.licenses(item)

    def record_acknowledgement(self, settings: Path, acknowledgement: Acknowledgement):
        """Persist an explicit declaration for an exact registered revision."""
        key = acknowledgement.model_id, acknowledgement.revision
        if key not in self.models:
            raise ValueError("Unknown model revision")
        updates = self.declarations | {key: acknowledgement}
        destination = safe_child(settings, "license-acknowledgements.json")
        payload = json.dumps([item.model_dump(mode="json") for item in updates.values()])
        if len(payload.encode("utf-8")) > MAX_MANIFEST:
            raise ValueError("Acknowledgement file too large")
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=settings, delete=False) as temporary:
            path = Path(temporary.name)
            try:
                temporary.write(payload)
                temporary.flush()
                os.fsync(temporary.fileno())
            except OSError:
                temporary.close()
                path.unlink(missing_ok=True)
                raise
        try:
            os.replace(path, destination)
        finally:
            path.unlink(missing_ok=True)
        self.declarations = updates

    @classmethod
    def load(cls, settings: Path):
        registry = cls()
        for prefix, schema, register in (("engine", EngineManifest, registry.register_engine),
                                         ("model", ModelManifest, registry.register_model)):
            for path in sorted(settings.glob(f"{prefix}-*.json")):
                try:
                    with safe_child(settings, path.name).open("rb") as source:
                        data = source.read(MAX_MANIFEST + 1)
                    if len(data) > MAX_MANIFEST:
                        raise ValueError("Manifest too large")
                    item = schema.model_validate_json(data)
                    # Drop untrusted verification claims without dropping the declared license terms.
                    for record in item.licenses:
                        record.license.verification = "unverified"
                        record.license.verified_on = None
                        record.license.verification_source = None
                    register(item)
                except (OSError, ValueError, ValidationError):
                    log.warning("registry.invalid_%s_manifest", prefix)
        try:
            path = safe_child(settings, "license-acknowledgements.json")
            if path.exists():
                with path.open("rb") as source:
                    data = source.read(MAX_MANIFEST + 1)
                if len(data) > MAX_MANIFEST:
                    raise ValueError("Acknowledgement file too large")
                for row in json.loads(data):
                    item = Acknowledgement.model_validate(row)
                    key = item.model_id, item.revision
                    # Trusted built-in models are registered after loading settings.
                    registry.declarations[key] = item
        except (OSError, ValueError, TypeError):
            log.warning("registry.invalid_acknowledgements")
        return registry
