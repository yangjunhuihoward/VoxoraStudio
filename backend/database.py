from contextlib import contextmanager
import logging
from pathlib import Path
import sqlite3
from threading import RLock
import traceback

from project_migrations import MIGRATIONS
from storage import safe_child

log = logging.getLogger("voxora")


class ProjectError(Exception):
    def __init__(self, code: str, status: int = 409):
        self.code = code
        self.status = status
        super().__init__(code)


class Database:
    """Short-lived SQLite transactions admitted by one sidecar-local gate."""

    def __init__(self, root: Path):
        self.root = root
        self.gate = RLock()
        self.closed = False

    def connect(self):
        # Check rollback side files while an in-process commit cannot delete them on Windows.
        with self.gate:
            if self.closed:
                raise ProjectError("database_unavailable", 503)
            for name in ("catalog.sqlite3-journal", "catalog.sqlite3-wal", "catalog.sqlite3-shm"):
                safe_child(self.root, name)
            db = sqlite3.connect(safe_child(self.root, "catalog.sqlite3"), timeout=2.5, isolation_level=None)
            try:
                db.execute("PRAGMA foreign_keys=ON")
                db.execute("PRAGMA synchronous=FULL")
                db.row_factory = sqlite3.Row
                return db
            except BaseException:
                db.close()
                raise

    @contextmanager
    def transaction(self, *, write=False):
        # A rollback-journal reader holds a shared lock until close. Admit readers
        # and writers at the same boundary so a UI read cannot block our commit.
        with self.gate:
            try:
                db = self.connect()
                try:
                    db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                    yield db
                    db.commit()
                except BaseException:
                    db.rollback()
                    raise
                finally:
                    db.close()
            except sqlite3.Error as exc:
                code = getattr(exc, "sqlite_errorcode", 0) & 255
                if code in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                    raise ProjectError("database_busy", 503) from None
                if code == sqlite3.SQLITE_FULL:
                    raise ProjectError("disk_full", 507) from None
                if code == sqlite3.SQLITE_CONSTRAINT:
                    raise ProjectError("invalid_reference", 422) from None
                # Keep diagnostics actionable without including SQL parameters or user data.
                log.error("database.sqlite_error type=%s name=%s code=%s", type(exc).__name__,
                          getattr(exc, "sqlite_errorname", "unknown"), code)
                raise ProjectError("database_error", 503) from None
            except OSError as exc:
                log.error("database.os_error type=%s errno=%s winerror=%s", type(exc).__name__,
                          exc.errno, getattr(exc, "winerror", None))
                raise ProjectError("database_error", 503) from None
            except ValueError as exc:
                frames = [f"{Path(frame.filename).name}:{frame.lineno}:{frame.name}"
                          for frame in traceback.extract_tb(exc.__traceback__)]
                log.error("database.value_error type=%s frames=%s", type(exc).__name__, frames)
                raise ProjectError("database_error", 503) from None

    @staticmethod
    def check(db):
        if db.execute("PRAGMA quick_check").fetchone()[0] != "ok" or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ProjectError("database_integrity", 503)

    def initialize(self):
        with self.gate:
            try:
                db = self.connect()
                try:
                    version = db.execute("PRAGMA user_version").fetchone()[0]
                    if version > len(MIGRATIONS):
                        raise ProjectError("database_newer", 503)
                    self.check(db)
                    # Use the rollback journal, including on storage without verified WAL support.
                    db.execute("PRAGMA journal_mode=DELETE")
                    if 0 < version < len(MIGRATIONS):
                        self.backup(db, version)
                finally:
                    db.close()
                for index in range(version, len(MIGRATIONS)):
                    with self.transaction(write=True) as connection:
                        live = connection.execute("PRAGMA user_version").fetchone()[0]
                        if live > index:
                            continue
                        if live != index:
                            raise ProjectError("database_migration", 503)
                        for statement in MIGRATIONS[index].split(";"):
                            if statement.strip():
                                connection.execute(statement)
                        connection.execute(f"PRAGMA user_version={index + 1}")
                        self.check(connection)
            except (sqlite3.Error, ValueError, OSError):
                raise ProjectError("database_error", 503) from None

    def backup(self, source, version):
        from uuid import uuid4
        from datetime import datetime, timezone

        directory = safe_child(self.root, "backups")
        directory.mkdir(exist_ok=True)
        name = f"catalog-v{version}-{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}-{uuid4().hex}.sqlite3"
        temporary = safe_child(directory, name + ".tmp")
        try:
            target = sqlite3.connect(temporary)
            try:
                source.backup(target, pages=256)
                self.check(target)
            finally:
                target.close()
            temporary.replace(safe_child(directory, name))
            return directory / name
        finally:
            temporary.unlink(missing_ok=True)

    def close(self):
        with self.gate:
            self.closed = True
