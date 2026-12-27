from hashlib import sha256
import os
from pathlib import Path
import re
import shutil
import stat
from threading import Lock
from uuid import UUID

from database import ProjectError
from project_contracts import MediaRecord
from projects import now, project_row, uid
from storage import safe_child

TYPES = {
    ".wav": "audio/wav", ".mp3": "audio/mpeg", ".flac": "audio/flac", ".m4a": "audio/mp4",
    ".aac": "audio/aac", ".ogg": "audio/ogg", ".opus": "audio/ogg", ".wma": "audio/x-ms-wma",
    ".aiff": "audio/aiff", ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm",
    ".mov": "video/quicktime", ".mkv": "video/x-matroska", ".avi": "video/x-msvideo",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
}
CHUNK = 1024 * 1024
MAX_RANGE = 8 * CHUNK
RANGE = re.compile(r"bytes=(\d{0,19})-(\d{0,19})\Z")


def info(path):
    details = path.stat(follow_symlinks=False)
    if not stat.S_ISREG(details.st_mode) or getattr(details, "st_file_attributes", 0) & 0x400:
        raise ProjectError("invalid_media_path", 422)
    return details


def selected(path_text):
    path = Path(path_text)
    try:
        if (not path.is_absolute() or ".." in path.parts or path.resolve(strict=True) != path
                or (os.name == "nt" and (path.drive.startswith("\\") or ":" in str(path)[2:]))):
            raise ProjectError("invalid_media_path", 422)
        for ancestor in path.parents:
            if getattr(ancestor.stat(follow_symlinks=False), "st_file_attributes", 0) & 0x400:
                raise ProjectError("invalid_media_path", 422)
        details = info(path)
    except (OSError, ValueError):
        raise ProjectError("media_missing", 404) from None
    mime = TYPES.get(path.suffix.lower())
    if not mime or details.st_size == 0:
        raise ProjectError("invalid_media_type", 422)
    return path, details, mime


def fingerprint(path, expected, output=None):
    digest = sha256()
    with path.open("rb") as source:
        initial = os.fstat(source.fileno())
        if (initial.st_dev, initial.st_ino, initial.st_size, initial.st_mtime_ns) != (
            expected.st_dev, expected.st_ino, expected.st_size, expected.st_mtime_ns
        ):
            raise ProjectError("media_changed")
        total = 0
        while block := source.read(CHUNK):
            total += len(block)
            if total > initial.st_size:
                raise ProjectError("media_changed")
            digest.update(block)
            if output is not None:
                output.write(block)
        final = os.fstat(source.fileno())
        if (total, final.st_size, final.st_mtime_ns) != (initial.st_size, initial.st_size, initial.st_mtime_ns):
            raise ProjectError("media_changed")
    return digest.hexdigest()


class Media:
    def __init__(self, database):
        self.database = database
        self.imports = Lock()

    def managed(self, row, *, stage=False, create=False):
        project = str(UUID(row["storage_project"]))
        file_id = str(UUID(row["file_id"]))
        folder = safe_child(safe_child(self.database.root, project), "assets")
        if create:
            folder.mkdir(parents=True, exist_ok=True)
        return safe_child(folder, file_id + (".stage" if stage else ".media"))

    def asset_path(self, row):
        if row["ownership"] == "linked":
            return selected(row["location"])[0]
        return self.managed(row)

    def status(self, row):
        if row["state"] != "ready":
            return row["state"]
        try:
            current = info(self.asset_path(row))
            if current.st_size != row["size"] or current.st_mtime_ns != row["mtime_ns"]:
                return "changed"
            return "ready"
        except FileNotFoundError:
            return "missing"
        except ProjectError as exc:
            return "missing" if exc.code == "media_missing" else "unavailable"
        except (OSError, ValueError):
            return "unavailable"

    def rows(self, db, project_id):
        return db.execute("""
            SELECT a.*, f.storage_project,f.location,f.ownership,f.mime,f.size,f.digest,f.mtime_ns,f.state
            FROM media_assets a JOIN media_files f ON a.file_id=f.id
            WHERE a.project_id=? AND a.removed_at IS NULL ORDER BY a.imported_at,a.id
        """, (project_id,)).fetchall()

    def describe(self, rows):
        return [MediaRecord(id=row["id"], name=row["name"], location=row["location"], ownership=row["ownership"],
                            mime=row["mime"], size=row["size"], imported_at=row["imported_at"],
                            availability=self.status(row)) for row in rows]

    def list(self, db, project_id):
        return self.describe(self.rows(db, project_id))

    def get_row(self, db, project_id, asset_id):
        project_row(db, project_id)
        row = db.execute("""SELECT a.*, f.storage_project,f.location,f.ownership,f.mime,f.size,f.digest,f.mtime_ns,f.state
                           FROM media_assets a JOIN media_files f ON a.file_id=f.id
                           WHERE a.project_id=? AND a.id=? AND a.removed_at IS NULL""",
                         (project_id, asset_id)).fetchone()
        if row is None:
            raise ProjectError("media_missing", 404)
        return dict(row)

    def records(self, project_id):
        with self.database.transaction() as db:
            project_row(db, project_id)
            rows = self.rows(db, project_id)
        return self.describe(rows)

    def add(self, project_id, path_text, ownership, media_type=None, *, display_name=None, return_asset=False):
        path, details, mime = selected(path_text)
        if media_type == "audio" and path.suffix.lower() == ".webm":
            mime = "audio/webm"
        if media_type is not None and not mime.startswith(media_type + "/"):
            raise ProjectError("invalid_media_type", 422)
        asset_id, file_id = uid(), uid()
        row = {"storage_project": project_id, "file_id": file_id}
        stage = None
        with self.imports:
            if return_asset:
                with self.database.transaction() as db:
                    project_row(db, project_id)
                    candidates = [item for item in self.rows(db, project_id) if item["state"] == "ready"
                                  and item["ownership"] == ownership and item["mime"] == mime
                                  and item["size"] == details.st_size and (Path(item["location"]) == path
                                      if ownership == "linked" else item["name"] == (display_name or path.name))]
                if candidates:
                    try:
                        digest = fingerprint(path, details)
                    except OSError:
                        raise ProjectError("media_io", 503) from None
                    matches = {item["id"] for item in candidates if digest == item["digest"]}
                    records = self.records(project_id) if matches else []
                    existing = next((item for item in records if str(item.id) in matches and item.availability == "ready"), None)
                    if existing:
                        return {"asset": str(existing.id), "records": records}
            try:
                with self.database.transaction(write=True) as db:
                    project_row(db, project_id)
                    location = str(path) if ownership == "linked" else f"{project_id}/assets/{file_id}.media"
                    db.execute("INSERT INTO media_files VALUES (?,?,?,?,?,?,?,?,?)",
                               (file_id, project_id, location, ownership, mime, details.st_size, None,
                                details.st_mtime_ns, "pending"))
                    db.execute("INSERT INTO media_assets VALUES (?,?,?,?,?,NULL)",
                               (project_id, asset_id, file_id, display_name or path.name, now()))
                if ownership == "managed":
                    stage = self.managed(row, stage=True, create=True)
                    if shutil.disk_usage(stage.parent).free < details.st_size + 1_048_576:
                        raise ProjectError("disk_full", 507)
                    with stage.open("xb") as output:
                        digest = fingerprint(path, details, output)
                        output.flush()
                        os.fsync(output.fileno())
                    details = info(stage)
                else:
                    digest = fingerprint(path, details)
                with self.database.transaction(write=True) as db:
                    matches = db.execute("""
                        SELECT a.id,a.file_id,f.storage_project,f.location,f.ownership,f.mime,f.size,f.mtime_ns,f.state
                        FROM media_assets a JOIN media_files f ON a.file_id=f.id
                        WHERE a.project_id=? AND a.removed_at IS NULL
                          AND f.ownership=? AND f.digest=? AND f.state='ready' AND f.mime=?
                        ORDER BY a.imported_at,a.id
                    """, (project_id, ownership, digest, mime))
                    duplicate = next((item for item in matches if
                                      (ownership == "managed" or Path(item["location"]) == path)
                                      and self.status(item) == "ready"), None)
                    if duplicate:
                        raise ProjectError("duplicate_media")
                    count = db.execute("""SELECT count(*) FROM media_assets
                                           WHERE project_id=? AND removed_at IS NULL AND id<>?""",
                                       (project_id, asset_id)).fetchone()[0]
                    if count >= 1000:
                        raise ProjectError("media_limit", 422)
                    db.execute("UPDATE media_files SET digest=?,mtime_ns=? WHERE id=?",
                               (digest, details.st_mtime_ns, file_id))
                if stage is not None:
                    final = self.managed(row)
                    stage.replace(final)
                    details = info(final)
                with self.database.transaction(write=True) as db:
                    project_row(db, project_id)
                    db.execute("UPDATE media_files SET state='ready',mtime_ns=? WHERE id=?", (details.st_mtime_ns, file_id))
                    db.execute("UPDATE projects SET modified_at=? WHERE id=?", (now(), project_id))
                    rows = self.rows(db, project_id)
                records = self.describe(rows)
                return {"asset": asset_id, "records": records} if return_asset else records
            except OSError as exc:
                self.abort_import(file_id, stage)
                raise ProjectError("disk_full" if exc.errno == 28 or getattr(exc, "winerror", 0) == 112
                                   else "media_io", 507 if exc.errno == 28 or getattr(exc, "winerror", 0) == 112 else 503) from None
            except ProjectError as exc:
                self.abort_import(file_id, stage)
                if return_asset and exc.code == "duplicate_media":
                    return {"asset": duplicate["id"], "records": self.records(project_id)}
                raise

    def abort_import(self, file_id, stage):
        with self.database.transaction(write=True) as db:
            # Keep a verified published file recoverable after a failed final transaction.
            row = db.execute("SELECT *,id AS file_id FROM media_files WHERE id=? AND state='pending'", (file_id,)).fetchone()
            if row is None or row["ownership"] == "managed" and self.managed(row).exists():
                return
            if stage is not None:
                self.managed(row, stage=True).unlink(missing_ok=True)
            db.execute("DELETE FROM media_assets WHERE file_id=?", (file_id,))
            db.execute("DELETE FROM media_files WHERE id=?", (file_id,))

    def recover(self):
        with self.database.transaction() as db:
            pending = list(db.execute("SELECT *,id AS file_id FROM media_files WHERE state='pending'"))
        for row in pending:
            try:
                if row["ownership"] == "managed":
                    final = self.managed(row)
                    stage = self.managed(row, stage=True)
                    if not final.exists() and row["digest"] and stage.exists():
                        if fingerprint(stage, info(stage)) == row["digest"]:
                            stage.replace(final)
                    path = final
                else:
                    stage = None
                    path = self.asset_path(row)
                details = info(path)
                if not row["digest"] or details.st_size != row["size"] or fingerprint(path, details) != row["digest"]:
                    raise ProjectError("media_changed")
                with self.database.transaction(write=True) as db:
                    db.execute("UPDATE media_files SET state='ready',mtime_ns=? WHERE id=?",
                               (details.st_mtime_ns, row["id"]))
            except (OSError, ValueError, ProjectError):
                with self.database.transaction(write=True) as db:
                    db.execute("UPDATE media_files SET state='unavailable' WHERE id=?", (row["id"],))
                if row["ownership"] == "managed":
                    try:
                        self.managed(row, stage=True).unlink(missing_ok=True)
                    except (OSError, ValueError):
                        pass

    def remove(self, project_id, asset_id):
        with self.database.transaction(write=True) as db:
            self.get_row(db, project_id, asset_id)
            if db.execute("SELECT 1 FROM saved_voices WHERE project_id=? AND asset_id=?", (project_id, asset_id)).fetchone():
                raise ProjectError("voice_reference_in_use")
            db.execute("UPDATE media_assets SET removed_at=? WHERE project_id=? AND id=?",
                       (now(), project_id, asset_id))
            db.execute("UPDATE projects SET modified_at=? WHERE id=?", (now(), project_id))
            return self.list(db, project_id)

    def relink(self, project_id, asset_id, path_text):
        path, details, mime = selected(path_text)
        with self.imports:
            with self.database.transaction() as db:
                row = self.get_row(db, project_id, asset_id)
            digest = fingerprint(path, details)
            if row["mime"] == "audio/webm" and mime == "video/webm":
                mime = "audio/webm"
            if not row["digest"] or digest != row["digest"] or mime != row["mime"]:
                raise ProjectError("media_mismatch")
            file_id = uid()
            with self.database.transaction(write=True) as db:
                self.get_row(db, project_id, asset_id)
                db.execute("INSERT INTO media_files VALUES (?,?,?,?,?,?,?,?,?)", (
                    file_id, project_id, str(path), "linked", mime, details.st_size, digest, details.st_mtime_ns, "ready"
                ))
                db.execute("UPDATE media_assets SET file_id=? WHERE project_id=? AND id=?",
                           (file_id, project_id, asset_id))
                db.execute("UPDATE projects SET modified_at=? WHERE id=?", (now(), project_id))
                return self.list(db, project_id)

    def read_range(self, project_id, asset_id, requested, *, head=False):
        with self.database.transaction() as db:
            row = self.get_row(db, project_id, asset_id)
        if self.status(row) != "ready":
            raise ProjectError("media_missing", 404)
        return self.range_for(row, requested, head)

    def range_for(self, row, requested, head):
        size = row["size"]
        if head:
            return b"", row["mime"], size, 0, size - 1
        match = RANGE.fullmatch(requested or "")
        if requested and (not match or not any(match.groups())):
            raise ProjectError("invalid_range", 416)
        if match and not match[1]:
            count = min(int(match[2]), MAX_RANGE, size)
            start, end = size - count, size - 1
        else:
            start = int(match[1]) if match else 0
            end = min(int(match[2]) if match and match[2] else size - 1, start + MAX_RANGE - 1, size - 1)
        if not 0 <= start <= end < size:
            raise ProjectError("invalid_range", 416)
        try:
            with self.asset_path(row).open("rb") as stream:
                details = os.fstat(stream.fileno())
                if (details.st_size, details.st_mtime_ns) != (size, row["mtime_ns"]):
                    raise ProjectError("media_changed")
                stream.seek(start)
                data = stream.read(end - start + 1)
                if len(data) != end - start + 1:
                    raise ProjectError("media_changed")
        except OSError:
            raise ProjectError("media_missing", 404) from None
        return data, row["mime"], size, start, end
