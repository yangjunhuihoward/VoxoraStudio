from hashlib import sha256
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, model_validator

from database import ProjectError
from project_contracts import Contract, EngineSelection, Key
from projects import asset_exists, encode, identify, now, project_row, uid

TaskState = Literal["queued", "running", "completed", "failed", "cancelled", "interrupted"]
Outcome = Literal["completed", "failed", "cancelled"]
SafeError = Literal["narration_clip", "narration_conflict", "video_duration_invalid", "cancelled", "owner_lost", "worker_failed", "invalid_input", "output_unavailable", "timeout",
                    "provider_auth", "provider_quota", "provider_failed", "provider_output", "provider_speech_mismatch", "timing_overlap",
                    "provider_access", "provider_input", "provider_model_missing", "provider_rate_limit", "provider_request_uncertain",
                    "cloud_model_unverified", "cloud_configuration_changed", "cloud_audio_too_large", "cloud_text_too_large",
                    "model_not_ready",
                    "timing_mismatch", "save_conflict", "runtime_missing", "runtime_version", "media_missing",
                    "media_tools_missing", "disk_full", "no_speech", "credential_required",
                    "invalid_reference_duration", "voice_engine_mismatch", "invalid_video", "video_audio_missing", "timing_unavailable",
                    "tts_text_encoding", "tts_runtime_dependency", "tts_memory",
                    "video_result_needs_review", "video_review_changed", "director_understanding_invalid",
                    "director_understanding_incomplete", "director_plan_invalid", "director_model_required",
                    "director_narration_review_invalid", "director_narration_review_required",
                    "director_spending_limit", "director_model_unpriced", "director_usage_unavailable",
                    "director_deadline", "director_token_limit", "director_call_limit", "director_image_limit",
                    "director_image_pixel_limit", "director_context_unavailable", "director_invalid_range",
                    "director_invalid_timestamp", "director_invalid_crop", "director_transcript_reference_invalid",
                    "director_screenshot_reference_invalid"]


class Artifact(Contract):
    asset_id: UUID | None = None
    revision_id: UUID | None = None

    @model_validator(mode="after")
    def one_reference(self):
        if (self.asset_id is None) == (self.revision_id is None):
            raise ValueError("Specify exactly one artifact")
        return self


class TaskRequest(Contract):
    request_id: UUID
    operation: Key
    contract_version: Annotated[int, Field(strict=True, ge=1, le=65535)] = 1
    requested_identity: EngineSelection | None = None
    retryable: bool = False
    inputs: Annotated[list[Artifact], Field(max_length=128)] = []
    dependencies: Annotated[list[UUID], Field(max_length=128)] = []


class TaskTransition(Contract):
    attempt_id: UUID
    outcome: Outcome
    error_code: SafeError | None = None
    actual_identity: EngineSelection | None = None
    outputs: Annotated[list[Artifact], Field(max_length=128)] = []

    @model_validator(mode="after")
    def validate_outcome(self):
        if self.outcome == "completed" and self.error_code or self.outcome != "completed" and self.outputs:
            raise ValueError("Inconsistent attempt outcome")
        if self.outcome == "failed" and self.error_code is None:
            raise ValueError("Failure requires a structured error code")
        return self


class Tasks:
    """Queue and worker contract. Only application services can create or execute jobs."""

    def __init__(self, database):
        self.database = database
        self.owner = uid()

    @staticmethod
    def event(db, task_id, event, attempt=None, error=None):
        db.execute("""INSERT INTO task_events SELECT ?,coalesce(max(sequence),0)+1,?,?,?,?
                      FROM task_events WHERE task_id=?""", (task_id, attempt, event, now(), error, task_id))

    @staticmethod
    def task(db, task_id):
        row = db.execute("""SELECT t.* FROM tasks t JOIN projects p ON t.project_id=p.id
                           WHERE t.id=? AND p.deleted_at IS NULL""", (task_id,)).fetchone()
        if row is None:
            raise ProjectError("task_missing", 404)
        return row

    @staticmethod
    def serialize(row):
        import json
        result = dict(row)
        result.pop("request_hash")
        result["retryable"] = bool(result["retryable"])
        result["cancel_requested"] = bool(result["cancel_requested"])
        result["requested_identity"] = json.loads(result["requested_identity"]) if result["requested_identity"] else None
        result["progress_detail"] = json.loads(result["progress_detail"]) if result.get("progress_detail") else None
        return result

    def submitted(self, db, project_id, request: TaskRequest):
        fingerprint = sha256(encode(request.model_dump(mode="json")).encode()).hexdigest()
        request_id = str(request.request_id)
        existing = db.execute("SELECT * FROM tasks WHERE project_id=? AND request_id=?",
                              (project_id, request_id)).fetchone()
        if existing and existing["request_hash"] != fingerprint:
            raise ProjectError("request_conflict")
        return existing, fingerprint

    def enqueue(self, project_id, request: TaskRequest, *, guard=None):
        with self.database.transaction(write=True) as db:
            project_row(db, project_id)
            existing, fingerprint = self.submitted(db, project_id, request)
            if existing:
                return self.serialize(existing)
            if guard:
                guard(db)
            task_id, stamp = uid(), now()
            db.execute("""INSERT INTO tasks (id,project_id,request_id,request_hash,operation,contract_version,state,
                          retryable,requested_identity,created_at,updated_at) VALUES (?,?,?,?,?,?,'queued',?,?,?,?)""",
                       (task_id, project_id, str(request.request_id), fingerprint, request.operation, request.contract_version,
                        request.retryable, request.requested_identity.model_dump_json() if request.requested_identity else None,
                        stamp, stamp))
            db.execute("INSERT INTO task_attempts (id,task_id,sequence) VALUES (?,?,1)", (uid(), task_id))
            db.executemany("INSERT INTO task_dependencies VALUES (?,?,?)", [(project_id, task_id, str(dep))
                           for dep in set(request.dependencies)])
            for index, reference in enumerate(request.inputs):
                asset_exists(db, project_id, identify(reference.asset_id))
                db.execute("INSERT INTO run_inputs VALUES (?,?,?,?,?)", (
                    project_id, task_id, index, identify(reference.asset_id), identify(reference.revision_id)
                ))
            self.event(db, task_id, "queued")
            return self.serialize(self.task(db, task_id))

    def start(self, task_id):
        with self.database.transaction(write=True) as db:
            task = self.task(db, task_id)
            if task["state"] != "queued" or db.execute("""
                SELECT 1 FROM task_dependencies d JOIN tasks t ON t.id=d.dependency_id
                WHERE d.task_id=? AND t.state!='completed'""", (task_id,)).fetchone():
                raise ProjectError("invalid_transition")
            attempt = db.execute("SELECT id FROM task_attempts WHERE task_id=? ORDER BY sequence DESC LIMIT 1",
                                 (task_id,)).fetchone()["id"]
            stamp = now()
            db.execute("UPDATE task_attempts SET owner=?,started_at=? WHERE id=?", (self.owner, stamp, attempt))
            db.execute("UPDATE tasks SET state='running',started_at=?,updated_at=? WHERE id=?", (stamp, stamp, task_id))
            self.event(db, task_id, "running", attempt)
            return attempt

    def owned_attempt(self, db, task_id, attempt):
        row = db.execute("""SELECT * FROM task_attempts WHERE id=? AND task_id=? AND owner=?
                           AND finished_at IS NULL""", (attempt, task_id, self.owner)).fetchone()
        if row is None or self.task(db, task_id)["state"] != "running":
            raise ProjectError("invalid_transition")
        return row

    def progress(self, task_id, attempt, progress, detail=None):
        if not isinstance(progress, (int, float)) or not 0 <= progress <= 1:
            raise ProjectError("invalid_progress", 422)
        with self.database.transaction(write=True) as db:
            self.owned_attempt(db, task_id, attempt)
            current = self.task(db, task_id)
            if current["progress"] is not None and progress < current["progress"]:
                raise ProjectError("invalid_progress", 422)
            db.execute("UPDATE tasks SET progress=?,updated_at=?,progress_detail=? WHERE id=?",
                       (progress, now(), encode(detail) if detail is not None else None, task_id))
            return bool(current["cancel_requested"])

    def finish(self, task_id, transition: TaskTransition, publish_outputs=None, *, honor_cancel=False):
        attempt_id = str(transition.attempt_id)
        with self.database.transaction(write=True) as db:
            task = self.task(db, task_id)
            existing = db.execute("SELECT id FROM processing_runs WHERE task_id=? AND attempt_id=?",
                                  (task_id, attempt_id)).fetchone()
            if existing:
                published = db.execute("SELECT * FROM processing_runs WHERE id=?", (existing["id"],)).fetchone()
                outputs = [tuple(row) for row in db.execute(
                    "SELECT asset_id,revision_id FROM run_outputs WHERE run_id=? ORDER BY position", (existing["id"],))]
                if (published["outcome"], published["error_code"], published["actual_identity"], outputs) != (
                    transition.outcome, transition.error_code,
                    transition.actual_identity.model_dump_json() if transition.actual_identity else None,
                    [(identify(ref.asset_id), identify(ref.revision_id)) for ref in transition.outputs],
                ):
                    raise ProjectError("request_conflict")
                return existing["id"]
            attempt = self.owned_attempt(db, task_id, attempt_id)
            if honor_cancel and task["cancel_requested"]:
                transition.outcome = "cancelled"
                transition.error_code = "cancelled"
                transition.outputs = []
                publish_outputs = None
            if task["cancel_requested"] and transition.outcome == "completed":
                raise ProjectError("invalid_transition")
            if transition.outcome == "cancelled" and not task["cancel_requested"]:
                raise ProjectError("invalid_transition")
            if publish_outputs is not None:
                transition.outputs = publish_outputs(db)
            run_id = self.publish(db, task, attempt, transition.outcome, transition.error_code,
                                  transition.actual_identity)
            for index, reference in enumerate(transition.outputs):
                if reference.asset_id and not db.execute("""
                    SELECT 1 FROM media_assets a JOIN media_files f ON a.file_id=f.id
                    WHERE a.project_id=? AND a.id=? AND a.removed_at IS NULL AND f.state='ready'
                """, (task["project_id"], str(reference.asset_id))).fetchone():
                    raise ProjectError("output_unavailable")
                db.execute("INSERT INTO run_outputs VALUES (?,?,?,?,?)", (
                    task["project_id"], run_id, index, identify(reference.asset_id), identify(reference.revision_id)
                ))
            return run_id

    def publish(self, db, task, attempt, outcome, error, identity=None):
        run_id, stamp = uid(), now()
        db.execute("UPDATE task_attempts SET finished_at=?,outcome=?,error_code=? WHERE id=?",
                   (stamp, outcome, error, attempt["id"]))
        db.execute("""UPDATE tasks SET state=?,updated_at=?,finished_at=?,error_code=?,
                      progress=CASE WHEN ?='completed' THEN 1 ELSE progress END WHERE id=?""",
                   (outcome, stamp, stamp, error, outcome, task["id"]))
        db.execute("INSERT INTO processing_runs VALUES (?,?,?,?,?,?,?,?,?)", (
            run_id, task["project_id"], task["id"], attempt["id"], identity.model_dump_json() if identity else None,
            attempt["started_at"], stamp, outcome, error
        ))
        self.event(db, task["id"], outcome, attempt["id"], error)
        return run_id

    def cancelled(self, task_id):
        with self.database.transaction() as db:
            return bool(self.task(db, task_id)["cancel_requested"])

    def cancel(self, task_id):
        with self.database.transaction(write=True) as db:
            task = self.task(db, task_id)
            if task["cancel_requested"]:
                return self.serialize(task)
            if task["state"] not in ("queued", "running"):
                raise ProjectError("invalid_transition")
            stamp = now()
            db.execute("UPDATE tasks SET cancel_requested=1,updated_at=? WHERE id=?", (stamp, task_id))
            if task["state"] == "queued":
                db.execute("UPDATE tasks SET state='cancelled',finished_at=? WHERE id=?", (stamp, task_id))
                db.execute("""UPDATE task_attempts SET finished_at=?,outcome='cancelled'
                              WHERE task_id=? AND finished_at IS NULL""", (stamp, task_id))
                self.event(db, task_id, "cancelled")
            else:
                self.event(db, task_id, "cancel_requested")
            return self.serialize(self.task(db, task_id))

    def retry(self, task_id):
        with self.database.transaction(write=True) as db:
            task = self.task(db, task_id)
            if not task["retryable"] or task["state"] not in ("failed", "cancelled", "interrupted"):
                raise ProjectError("invalid_transition")
            stamp, attempt = now(), uid()
            db.execute("""INSERT INTO task_attempts (id,task_id,sequence) SELECT ?,?,max(sequence)+1
                          FROM task_attempts WHERE task_id=?""", (attempt, task_id, task_id))
            db.execute("""UPDATE tasks SET state='queued',started_at=NULL,finished_at=NULL,
                          progress=NULL,error_code=NULL,cancel_requested=0,updated_at=? WHERE id=?""", (stamp, task_id))
            self.event(db, task_id, "retried", attempt)
            return self.serialize(self.task(db, task_id))

    def recover(self):
        with self.database.transaction(write=True) as db:
            attempts = db.execute("""SELECT a.* FROM task_attempts a JOIN tasks t ON a.task_id=t.id
                                     WHERE t.state='running' AND a.started_at IS NOT NULL AND a.finished_at IS NULL
                                     AND a.owner<>?""", (self.owner,)).fetchall()
            for attempt in attempts:
                self.publish(db, self.task(db, attempt["task_id"]), attempt, "interrupted", "owner_lost")

    def list(self, project_id, state, offset, limit):
        with self.database.transaction() as db:
            return [self.serialize(row) for row in db.execute("""
                SELECT t.* FROM tasks t JOIN projects p ON t.project_id=p.id
                WHERE p.deleted_at IS NULL AND (t.project_id=? OR ? IS NULL) AND (t.state=? OR ? IS NULL)
                ORDER BY t.updated_at DESC,t.id LIMIT ? OFFSET ?
            """, (project_id, project_id, state, state, limit, offset))]

    def history(self, task_id, offset, limit):
        import json
        with self.database.transaction() as db:
            task = self.serialize(self.task(db, task_id))
            outdated = bool(db.execute("""
                WITH RECURSIVE input_revisions(project_id, revision_id) AS (
                    SELECT project_id,revision_id FROM run_inputs WHERE task_id=? AND revision_id IS NOT NULL
                    UNION
                    SELECT r.project_id,r.input_revision_id FROM input_revisions i
                    JOIN transcript_revisions r ON r.project_id=i.project_id AND r.id=i.revision_id
                    WHERE r.input_revision_id IS NOT NULL
                )
                SELECT 1 FROM input_revisions i
                JOIN transcript_revisions r ON r.project_id=i.project_id AND r.id=i.revision_id
                JOIN transcripts t ON t.project_id=r.project_id AND t.id=r.transcript_id
                WHERE (t.active=0 OR EXISTS (
                    SELECT 1 FROM transcript_revisions n WHERE n.project_id=r.project_id
                    AND n.transcript_id=r.transcript_id AND n.sequence>r.sequence
                )) LIMIT 1
            """, (task_id,)).fetchone())
            runs = []
            for row in db.execute("SELECT * FROM processing_runs WHERE task_id=? ORDER BY finished_at,id LIMIT ? OFFSET ?",
                                  (task_id, limit, offset)):
                run = dict(row)
                run["actual_identity"] = json.loads(run["actual_identity"]) if run["actual_identity"] else None
                run["outputs"] = [dict(ref) for ref in db.execute(
                    "SELECT asset_id,revision_id FROM run_outputs WHERE run_id=? ORDER BY position", (run["id"],))]
                runs.append(run)
            reference = db.execute("SELECT reference_text FROM voice_reference_results WHERE task_id=?",
                                   (task_id,)).fetchone()
            vision = db.execute("SELECT result FROM supporting_vision_results WHERE task_id=?", (task_id,)).fetchone()
            timing = db.execute("SELECT result FROM video_render_timing WHERE task_id=?", (task_id,)).fetchone()
            from production_recovery import history_view
            return {
                "task": task,
                "reference_text": reference["reference_text"] if reference else None,
                "supporting_vision": json.loads(vision["result"]) if vision else None,
                "video_timing": history_view(getattr(self,"recovery_root",None),task_id,json.loads(timing["result"])) if timing else None,
                "outdated_inputs": outdated,
                "inputs": [dict(row) for row in db.execute(
                    "SELECT asset_id,revision_id FROM run_inputs WHERE task_id=? ORDER BY position", (task_id,))],
                "dependencies": [row[0] for row in db.execute(
                    "SELECT dependency_id FROM task_dependencies WHERE task_id=? ORDER BY dependency_id", (task_id,))],
                "attempts": [dict(row) for row in db.execute("""
                    SELECT id,sequence,started_at,finished_at,outcome,error_code FROM task_attempts
                    WHERE task_id=? ORDER BY sequence LIMIT ? OFFSET ?
                """, (task_id, limit, offset))],
                "events": [dict(row) for row in db.execute(
                    "SELECT * FROM task_events WHERE task_id=? ORDER BY sequence LIMIT ? OFFSET ?", (task_id, limit, offset))],
                "runs": runs
            }
