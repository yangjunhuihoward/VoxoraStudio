import base64
import binascii
import os
import json
from threading import Lock
from uuid import UUID

from database import ProjectError
from projects import now, project_row, uid
from project_media import fingerprint, info
from storage import safe_child

CAPTURE_TYPES = {
    "audio/webm": ".webm", "audio/mp4": ".m4a", "audio/ogg": ".ogg", "audio/wav": ".wav",
    "video/webm": ".webm", "video/mp4": ".mp4",
}
MAX_CAPTURE = 16 * 1024**3


class WorkflowMedia:
    def __init__(self, database, media):
        self.database = database
        self.media = media
        self.lock = Lock()
        self.native_screens = {}
        self.loopbacks = {}
        self.capture_control = Lock()

    def stage(self, project, capture, create=False):
        folder = safe_child(safe_child(self.database.root, str(UUID(project))), "captures")
        if create:
            folder.mkdir(parents=True, exist_ok=True)
        return safe_child(folder, str(UUID(capture)) + ".part")

    def capture_row(self, db, project, capture):
        project_row(db, project)
        row = db.execute("SELECT * FROM captures WHERE project_id=? AND id=?", (project, capture)).fetchone()
        if row is None:
            raise ProjectError("media_missing", 404)
        return row

    def begin(self, project, mime):
        capture = uid()
        with self.database.transaction(write=True) as db:
            project_row(db, project)
            if db.execute("SELECT 1 FROM captures WHERE project_id=? AND state='recording'", (project,)).fetchone():
                raise ProjectError("capture_active")
            name = "Recording " + now().replace(":", "-")[:19] + CAPTURE_TYPES[mime]
            self.stage(project, capture, True).touch(exist_ok=False)
            db.execute("INSERT INTO captures VALUES (?,?,?,?, 'recording', NULL)", (project, capture, name, mime))
        return {"id": capture}

    def append(self, project, capture, offset, encoded):
        try:
            chunk = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            raise ProjectError("invalid_request", 422) from None
        if not chunk or len(chunk) > 512 * 1024 or offset + len(chunk) > MAX_CAPTURE:
            raise ProjectError("payload_too_large", 413)
        with self.lock:
            with self.database.transaction() as db:
                row = self.capture_row(db, project, capture)
                if row["state"] != "recording":
                    raise ProjectError("invalid_transition")
                if row["mime"] == "audio/wav" and offset + len(chunk) > 0xFFFFFFFF - 64:
                    raise ProjectError("payload_too_large", 413)
            try:
                path = self.stage(project, capture)
                with path.open("r+b") as stream:
                    size = stream.seek(0, os.SEEK_END)
                    if size == offset:
                        stream.write(chunk)
                    elif size >= offset + len(chunk):
                        stream.seek(offset)
                        if stream.read(len(chunk)) != chunk:
                            raise ProjectError("request_conflict")
                    else:
                        raise ProjectError("request_conflict")
            except OSError as exc:
                full = exc.errno == 28 or getattr(exc, "winerror", 0) == 112
                raise ProjectError("disk_full" if full else "media_io", 507 if full else 503) from None
        return {"offset": offset + len(chunk)}

    def list(self, project):
        with self.database.transaction() as db:
            project_row(db, project)
            return [dict(row) for row in db.execute("""SELECT id,name,mime,state FROM captures
                WHERE project_id=? AND state IN ('interrupted','recording') ORDER BY name DESC""", (project,))]

    def prepare_finish(self, project, capture, final, name, mime, details, digest):
        with self.database.transaction(write=True) as db:
            db.execute("INSERT OR IGNORE INTO media_files VALUES (?,?,?,?,?,?,?,?,?)", (
                capture, project, f"{project}/assets/{capture}.media", "managed", mime,
                details.st_size, digest, details.st_mtime_ns, "pending",
            ))
            db.execute("INSERT OR IGNORE INTO media_assets VALUES (?,?,?,?,?,NULL)",
                       (project, capture, capture, name, now()))
            if not final.exists():
                db.execute("UPDATE media_files SET mime=?,size=?,digest=?,mtime_ns=? WHERE id=?",
                           (mime, details.st_size, digest, details.st_mtime_ns, capture))
                db.execute("UPDATE media_assets SET name=? WHERE project_id=? AND id=?", (name, project, capture))

    def publish_finish(self, project, capture, final, name, mime, details):
        with self.database.transaction(write=True) as db:
            db.execute("UPDATE media_files SET state='ready',mtime_ns=? WHERE id=?", (details.st_mtime_ns, capture))
            db.execute("UPDATE captures SET state='finished',asset_id=? WHERE project_id=? AND id=?",
                       (capture, project, capture))
            db.execute("UPDATE projects SET modified_at=? WHERE id=?", (now(), project))
            records = self.media.list(db, project)
        return records

    def studio(self, db, project):
        return project_row(db, project)["studio"]

    def finish(self, project, capture, *, canonical=False, expect_audio=False):
        with self.lock:
            with self.database.transaction() as db:
                row = self.capture_row(db, project, capture)
                if row["state"] == "finished":
                    return self.media.list(db, project)
                if row["state"] == "discarded":
                    raise ProjectError("invalid_transition")
            stage = self.stage(project, capture)
            raw = stage
            prepared = None
            mime, name = row["mime"], row["name"]
            asset = {"storage_project": project, "file_id": capture}
            final = self.media.managed(asset, create=True)
            screen = self.screen_folder(project, capture)
            try:
                if screen.is_dir() and not final.exists() and canonical:
                    from pathlib import Path
                    from tempfile import TemporaryDirectory
                    from native_recording import assemble, assemble_system_only_or_camera
                    settings = json.loads(safe_child(screen, "settings.json").read_text(encoding="utf-8"))
                    self.screen_control(project, capture, "stop")
                    prepared = TemporaryDirectory(prefix="finalize-", dir=stage.parent)
                    loopback = safe_child(screen, "loopback.wav") if settings.get("system") else None
                    if settings.get("native_video", True):
                        stage = Path(prepared.name) / "recording.mp4"
                        assemble(screen, raw, mime, stage, settings["audio"], settings, loopback)
                        mime, name = "video/mp4", name.rsplit(".", 1)[0] + ".mp4"
                    elif loopback is not None:
                        extension = ".mp4" if mime.startswith("video/") else ".wav"
                        stage = Path(prepared.name) / ("recording" + extension)
                        assemble_system_only_or_camera(raw, loopback, mime, stage, settings["audio"])
                        mime = "video/mp4" if extension == ".mp4" else "audio/wav"
                        name = name.rsplit(".", 1)[0] + extension
                    else:
                        raise ProjectError("recording_encoding", 422)
                elif stage.exists() and not final.exists() and canonical:
                    from recording_media import finish_pcm, finish_video
                    if mime == "audio/wav":
                        finish_pcm(stage)
                    elif mime.startswith("video/"):
                        from tempfile import TemporaryDirectory
                        prepared = TemporaryDirectory(prefix="finalize-", dir=stage.parent)
                        from pathlib import Path
                        stage = Path(prepared.name) / "recording.mp4"
                        finish_video(raw, stage, mime, expect_audio)
                        mime, name = "video/mp4", name.rsplit(".", 1)[0] + ".mp4"
                    else:
                        raise ProjectError("recording_encoding", 422)
                elif final.exists() and canonical:
                    stage = final
                if stage.exists():
                    details = info(stage)
                    if not details.st_size:
                        raise ProjectError("media_missing", 404)
                    with stage.open("r+b") as stream:
                        os.fsync(stream.fileno())
                    digest = fingerprint(stage, details)
                    self.prepare_finish(project, capture, final, name, mime, details, digest)
                    if stage != final:
                        stage.replace(final)
                details = info(final)
                records = self.publish_finish(project, capture, final, name, mime, details)
                if canonical and raw.exists():
                    try:
                        raw.unlink()
                    except OSError:
                        pass
                if screen.is_dir():
                    self.clear_screen(project, capture)
                return records
            except OSError as exc:
                full = exc.errno == 28 or getattr(exc, "winerror", 0) == 112
                raise ProjectError("disk_full" if full else "media_io", 507 if full else 503) from None
            except ValueError:
                raise ProjectError("media_io", 503) from None
            finally:
                if prepared:
                    prepared.cleanup()

    def screen_folder(self, project, capture):
        return safe_child(self.stage(project, capture).parent, f"{UUID(capture)}.screen")

    def screen_control(self, project, capture, action, source=None, kind=None, settings=None):
        from native_recording import NativeScreen
        from wasapi_loopback import Loopback, qpc_ns
        stamp = qpc_ns()
        with self.database.transaction() as db:
            row = self.capture_row(db, project, capture)
            if self.studio(db, project) != "live":
                raise ProjectError("invalid_input", 422)
            if row["state"] not in ("recording", "interrupted"):
                raise ProjectError("invalid_transition")
        key = (project, capture)
        with self.capture_control:
            folder = self.screen_folder(project, capture)
            if action == "layout":
                layout = settings["layout"]
                if not folder.is_dir() or not layout or any(b[0] <= a[0] for a, b in zip(layout, layout[1:])):
                    raise ProjectError("invalid_request", 422)
                safe_child(folder, "layout.json").write_text(json.dumps(layout), encoding="ascii")
                return True
            if action in ("prepare", "start"):
                folder.mkdir(exist_ok=True)
                configuration = safe_child(folder, "settings.json")
                if not configuration.exists():
                    saved = settings | {"native_video": source is not None}
                    configuration.write_text(json.dumps(saved), encoding="utf-8")
                if action == "prepare":
                    if settings["system"] and key not in self.loopbacks:
                        self.loopbacks[key] = Loopback(safe_child(folder, "loopback.wav"))
                    if source is not None:
                        screen = self.native_screens.setdefault(key, NativeScreen(folder))
                        screen.start(source, kind, warmup=True)
                        screen.control("stop")
                elif source is not None:
                    screen = self.native_screens.setdefault(key, NativeScreen(folder))
                    screen.start(source, kind)
                return True
            screen = self.native_screens.get(key)
            loopback = self.loopbacks.get(key)
            if action == "status":
                if loopback:
                    loopback.check()
                return not screen or screen.control("status")
            if action == "sync":
                if screen:
                    screen.control("sync", stamp)
                if loopback:
                    loopback.begin(stamp)
            if action in ("pause", "stop"):
                # Establish both cutoffs before waiting for either encoder or audio worker.
                if loopback:
                    loopback.cutoff(stamp)
                try:
                    if screen:
                        screen.control(action, stamp)
                finally:
                    if loopback:
                        if action == "stop":
                            self.loopbacks.pop(key, None)
                            loopback.close(stamp)
                        else:
                            loopback.pause(stamp)
            return True

    def clear_screen(self, project, capture):
        self.native_screens.pop((project, capture), None)
        folder = self.screen_folder(project, capture)
        if folder.is_dir():
            for entry in folder.iterdir():
                try:
                    safe_child(folder, entry.name).unlink(missing_ok=True)
                except OSError:
                    pass
            try:
                folder.rmdir()
            except OSError:
                pass

    def transfer(self, destination, source, capture, media_type):
        with self.database.transaction(write=True) as db:
            target = project_row(db, destination)
            origin = project_row(db, source)
            if target["studio"] != "file" or not target["working"] or origin["studio"] != "live":
                raise ProjectError("invalid_input", 422)
            row = self.capture_row(db, source, capture)
            if row["state"] != "finished":
                raise ProjectError("invalid_transition")
            asset = self.media.get_row(db, source, row["asset_id"])
            if not asset["mime"].startswith(media_type + "/") or self.media.status(asset) != "ready":
                raise ProjectError("media_missing", 404)
            existing = db.execute("SELECT id FROM media_assets WHERE project_id=? AND file_id=? AND removed_at IS NULL",
                                  (destination, asset["file_id"])).fetchone()
            identifier = existing["id"] if existing else uid()
            if not existing:
                db.execute("INSERT INTO media_assets VALUES (?,?,?,?,?,NULL)",
                           (destination, identifier, asset["file_id"], asset["name"], now()))
                db.execute("UPDATE projects SET modified_at=? WHERE id=?", (now(), destination))
            return {"id": identifier, "media": self.media.list(db, destination)}

    def discard(self, project, capture):
        with self.lock, self.database.transaction(write=True) as db:
            row = self.capture_row(db, project, capture)
            if row["state"] == "finished":
                raise ProjectError("invalid_transition")
            if self.screen_folder(project, capture).is_dir():
                self.screen_control(project, capture, "stop")
            self.clear_screen(project, capture)
            self.stage(project, capture).unlink(missing_ok=True)
            db.execute("UPDATE captures SET state='discarded' WHERE project_id=? AND id=?", (project, capture))
            return {"id": capture}

    def recover(self):
        with self.database.transaction(write=True) as db:
            db.execute("UPDATE captures SET state='interrupted' WHERE state='recording'")

    def voices(self):
        import json
        with self.database.transaction() as db:
            return [dict(row) | {key: json.loads(row[key]) if row[key] else None
                                for key in ("engine", "reference_engine")}
                    for row in db.execute("SELECT * FROM saved_voices ORDER BY lower(name),id")]

    def save_voice(self, body):
        profile = uid()
        with self.database.transaction(write=True) as db:
            project, asset = str(body.project_id), str(body.asset_id)
            row = self.media.get_row(db, project, asset)
            if not row["mime"].startswith("audio/"):
                raise ProjectError("invalid_media_type", 422)
            if self.media.status(row) != "ready":
                raise ProjectError("media_missing", 404)
            db.execute("""INSERT INTO saved_voices (id,name,language,reference_text,project_id,asset_id,
                          authorization_at,engine,reference_engine) VALUES (?,?,?,?,?,?,?,?,?)""", (
                profile, body.name, body.language, body.reference_text, project, asset, now(),
                body.engine.model_dump_json() if body.engine else None,
                body.reference_engine.model_dump_json() if body.reference_engine else None,
            ))
        return {"id": profile}

    def configure_voice(self, profile, body):
        with self.database.transaction(write=True) as db:
            updated = db.execute("""UPDATE saved_voices SET language=?,reference_text=?,engine=?,reference_engine=?
                                  WHERE id=?""", (body.language, body.reference_text,
                                                body.engine.model_dump_json() if body.engine else None,
                                                body.reference_engine.model_dump_json() if body.reference_engine else None,
                                                profile))
            if not updated.rowcount:
                raise ProjectError("media_missing", 404)
        return {"id": profile}

    def update_voice(self, profile, name=None):
        with self.database.transaction(write=True) as db:
            row = db.execute("SELECT id FROM saved_voices WHERE id=?", (profile,)).fetchone()
            if row is None:
                raise ProjectError("media_missing", 404)
            if name is None:
                db.execute("DELETE FROM saved_voices WHERE id=?", (profile,))
            else:
                db.execute("UPDATE saved_voices SET name=? WHERE id=?", (name, profile))
        return {"id": profile}

    def exports(self, project, path=None):
        with self.database.transaction(write=path is not None) as db:
            project_row(db, project)
            if path is not None:
                db.execute("""INSERT INTO exported_files VALUES (?,?,?) ON CONFLICT(project_id,path)
                              DO UPDATE SET exported_at=excluded.exported_at""", (project, path, now()))
            return [dict(row) for row in db.execute("""SELECT path,exported_at FROM exported_files
                WHERE project_id=? ORDER BY exported_at DESC,path LIMIT 100""", (project,))]
