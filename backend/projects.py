from datetime import datetime, timezone
import json
from uuid import uuid4

from database import Database, ProjectError
from project_contracts import Draft, ProjectData, ProjectInfo, Settings, Transcript
from storage import ProjectRepository


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def uid():
    return str(uuid4())


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def identify(value):
    return str(value) if value is not None else None


def project_row(db, project_id, revision=None):
    row = db.execute("SELECT * FROM projects WHERE id=? AND deleted_at IS NULL", (project_id,)).fetchone()
    if row is None:
        raise ProjectError("project_missing", 404)
    if revision is not None and row["revision"] != revision:
        raise ProjectError("save_conflict")
    return dict(row)


def asset_exists(db, project_id, asset_id, *, active=True):
    if asset_id and not db.execute(
        """SELECT 1 FROM media_assets WHERE project_id=? AND id=?
           AND (removed_at IS NULL OR ?)""", (project_id, asset_id, not active)
    ).fetchone():
        raise ProjectError("invalid_reference", 422)


class Projects(ProjectRepository):
    def __init__(self, database: Database, media):
        self.database = database
        self.media = media

    def list(self, query, sort, recent, offset, limit, working=False):
        order = {"recent": "opened_at DESC", "modified": "modified_at DESC",
                 "created": "created_at DESC", "title": "title COLLATE NOCASE"}[sort]
        with self.database.transaction() as db:
            rows = db.execute(f"""
                SELECT id,title,kind,description,revision,created_at,modified_at,opened_at,working,studio FROM projects
                WHERE deleted_at IS NULL AND working=? AND (opened_at IS NOT NULL OR NOT ?)
                AND (instr(lower(title),lower(?)) OR instr(lower(description),lower(?)) OR ?='')
                ORDER BY {order},id LIMIT ? OFFSET ?
            """, (working, recent, query, query, query, limit, offset))
            return [dict(row) for row in rows]

    def create(self, request):
        project_id, stamp = uid(), now()
        with self.database.transaction(write=True) as db:
            db.execute("""INSERT INTO projects (id,title,kind,description,created_at,modified_at,opened_at,working,studio)
                          VALUES (?,?,?,?,?,?,?,?,?)""",
                       (project_id, request.title, request.kind, request.description, stamp, stamp, stamp,
                        request.working, request.studio))
            db.execute("INSERT INTO project_settings VALUES (?,?,?,?,?)",
                       (project_id, Settings().model_dump_json(), "", "", ""))
            snapshot = self.read(db, project_id)
        return self.describe(snapshot)

    def get(self, project_id, *, opened=False):
        with self.database.transaction(write=opened) as db:
            project_row(db, project_id)
            if opened:
                db.execute("UPDATE projects SET opened_at=? WHERE id=?", (now(), project_id))
            snapshot = self.read(db, project_id)
        return self.describe(snapshot)

    def rename(self, project_id, request):
        with self.database.transaction(write=True) as db:
            project_row(db, project_id, request.revision)
            db.execute("""UPDATE projects SET title=?,description=?,revision=revision+1,modified_at=?,
                          working=CASE WHEN ? THEN 0 ELSE working END WHERE id=?""",
                       (request.title, request.description, now(), request.promote, project_id))
            snapshot = self.read(db, project_id)
        return self.describe(snapshot)

    def delete(self, project_id, request):
        with self.database.transaction(write=True) as db:
            project_row(db, project_id, request.revision)
            if db.execute("SELECT 1 FROM saved_voices WHERE project_id=?", (project_id,)).fetchone():
                raise ProjectError("voice_reference_in_use")
            if db.execute("SELECT 1 FROM captures WHERE project_id=? AND state='recording'", (project_id,)).fetchone():
                raise ProjectError("capture_active")
            if db.execute("SELECT 1 FROM tasks WHERE project_id=? AND state IN ('queued','running')",
                          (project_id,)).fetchone():
                raise ProjectError("project_has_tasks")
            db.execute("UPDATE projects SET deleted_at=?,revision=revision+1 WHERE id=?", (now(), project_id))
            return {"id": project_id}

    def duplicate(self, project_id, request):
        new_id, stamp = uid(), now()
        with self.database.transaction(write=True) as db:
            row = project_row(db, project_id, request.revision)
            db.execute("""INSERT INTO projects (id,title,kind,description,created_at,modified_at,opened_at,studio)
                          VALUES (?,?,?,?,?,?,?,?)""",
                       (new_id, request.title, row["kind"], row["description"], stamp, stamp, stamp, row["studio"]))
            # IDs below are project-scoped. Copy the revision graph and immutable file references.
            for table, columns in (
                ("project_settings", "settings,dubbing_script,source_entry,voice_script"),
                ("media_assets", "id,file_id,name,imported_at,removed_at"),
                ("transcripts", "id,stage,language,asset_id,active"),
                ("transcript_revisions", "id,transcript_id,sequence,input_revision_id,created_at"),
                ("transcript_segments", "revision_id,id,position,text,start_ms,end_ms,lineage"),
                ("transcription_metadata", "revision_id,metadata"),
                ("video_documents", "revision_id,document_text,timing_revision_id,timing_mode,media_duration_ms,review_notes,director_plan"),
                ("video_preview_captions", "asset_id,content"),
                ("subtitle_tracks", "kind,input_revision_id"),
                ("subtitle_cues", "track,id,position,text,translation,start_ms,end_ms,input_revision_id,input_segment_id"),
                ("terminology", "position,entry"),
            ):
                db.execute(f"INSERT INTO {table}(project_id,{columns}) SELECT ?,{columns} "
                           f"FROM {table} WHERE project_id=?", (new_id, project_id))
            snapshot = self.read(db, new_id)
        return self.describe(snapshot)

    def save(self, project_id, revision, draft):
        data = draft.model_dump(mode="json")
        with self.database.transaction(write=True) as db:
            project_row(db, project_id, revision)
            asset_exists(db, project_id, data["settings"]["active_asset_id"])
            db.execute("""UPDATE project_settings SET settings=?,dubbing_script=?,source_entry=?,voice_script=?
                          WHERE project_id=?""",
                       (encode(data["settings"]), data["dubbing_script"], data["source_entry"], data["voice_script"], project_id))
            transcripts = data["transcripts"]
            ids = {item["id"] for item in transcripts}
            for row in db.execute("SELECT id FROM transcripts WHERE project_id=? AND active=1",
                                  (project_id,)).fetchall():
                if row["id"] not in ids:
                    db.execute("UPDATE transcripts SET active=0 WHERE project_id=? AND id=?",
                               (project_id, row["id"]))
            for item in sorted(transcripts, key=lambda item: ("source", "corrected", "polished", "translated").index(item["stage"])):
                self.save_transcript(db, project_id, item, transcripts)
            for track in ("subtitles", "dubbing"):
                setting = "subtitle_input_revision_id" if track == "subtitles" else "dubbing_input_revision_id"
                db.execute("""INSERT INTO subtitle_tracks(project_id,kind,input_revision_id) VALUES (?,?,?)
                              ON CONFLICT(project_id,kind) DO UPDATE SET input_revision_id=excluded.input_revision_id""",
                           (project_id, track, data["settings"][setting]))
                db.execute("DELETE FROM subtitle_cues WHERE project_id=? AND track=?", (project_id, track))
                db.executemany("INSERT INTO subtitle_cues VALUES (?,?,?,?,?,?,?,?,?,?)", [
                    (project_id, track, cue["id"], index, cue["text"], cue["translation"],
                     cue["start_ms"], cue["end_ms"], cue["input_revision_id"], cue["input_segment_id"])
                    for index, cue in enumerate(data[track])
                ])
            db.execute("DELETE FROM terminology WHERE project_id=?", (project_id,))
            db.executemany("INSERT INTO terminology VALUES (?,?,?)", [
                (project_id, index, encode(entry)) for index, entry in enumerate(data["terms"])
            ])
            db.execute("UPDATE projects SET revision=revision+1,modified_at=? WHERE id=?", (now(), project_id))
            snapshot = self.read(db, project_id)
        return self.describe(snapshot)

    @staticmethod
    def segments(db, project_id, revision_id):
        return [dict(row) | {"lineage": json.loads(row["lineage"])} for row in db.execute("""
            SELECT id,text,start_ms,end_ms,lineage FROM transcript_segments
            WHERE project_id=? AND revision_id=? ORDER BY position
        """, (project_id, revision_id))]

    @staticmethod
    def head(db, project_id, transcript_id):
        return db.execute("""
            SELECT id,sequence,input_revision_id FROM transcript_revisions
            WHERE project_id=? AND transcript_id=? ORDER BY sequence DESC LIMIT 1
        """, (project_id, transcript_id)).fetchone()

    @staticmethod
    def video_document(db, project_id, revision_id):
        row = db.execute("SELECT document_text,timing_revision_id,timing_mode,media_duration_ms,review_notes,director_plan "
                         "FROM video_documents WHERE project_id=? AND revision_id=?",
                         (project_id, revision_id)).fetchone()
        if not row:
            return {"document_text": None, "timing_revision_id": None, "timing_mode": "source",
                    "media_duration_ms": None, "review_notes": [], "director_plan": None}
        return dict(row) | {"review_notes": json.loads(row["review_notes"]),
                            "director_plan": json.loads(row["director_plan"]) if row["director_plan"] else None}

    def save_transcript(self, db, project_id, item, batch, *, trusted_director_plan=False):
        transcript_id, stage = item["id"], item["stage"]
        current = db.execute("SELECT * FROM transcripts WHERE project_id=? AND id=?",
                             (project_id, transcript_id)).fetchone()
        asset_exists(db, project_id, item["asset_id"], active=current is None)
        head = self.head(db, project_id, transcript_id)
        previous = self.segments(db, project_id, head["id"]) if head else []
        if current:
            if any(current[key] != item[key] for key in ("stage", "language", "asset_id")):
                raise ProjectError("invalid_transcript_identity", 422)
            if stage == "source" and previous != item["segments"]:
                raise ProjectError("immutable_source", 422)
            if head["id"] != item["revision_id"]:
                raise ProjectError("save_conflict")
        else:
            if item["revision_id"] is not None:
                raise ProjectError("invalid_reference", 422)
            db.execute("INSERT INTO transcripts VALUES (?,?,?,?,?,1)",
                       (project_id, transcript_id, stage, item["language"], item["asset_id"]))
        input_id = item["input_revision_id"]
        document = {key: item.get(key) for key in ("document_text", "timing_revision_id")}
        document.update({"timing_mode": item.get("timing_mode", "source"),
                         "media_duration_ms": item.get("media_duration_ms"),
                         "review_notes": item.get("review_notes", []),
                         "director_plan": item.get("director_plan")})
        timing = document["timing_revision_id"]
        director_timing = document["timing_mode"] == "director_plan"
        if (document["document_text"] is not None or timing is not None or director_timing
                or document["media_duration_ms"] is not None or document["review_notes"]):
            video = db.execute("""SELECT f.mime FROM media_assets a JOIN media_files f ON f.id=a.file_id
                                WHERE a.project_id=? AND a.id=?""", (project_id, item["asset_id"])).fetchone()
            if (item["asset_id"] and (not video or not video["mime"].startswith("video/"))) or stage == "source":
                raise ProjectError("invalid_reference", 422)
        if director_timing:
            duration = document["media_duration_ms"]
            plan = document["director_plan"]
            if (stage != "polished" or not timing or type(duration) is not int or duration <= 0
                    or not isinstance(document["review_notes"], list) or not isinstance(plan, dict)
                    or not isinstance(plan.get("sections"), list)
                    or len(plan["sections"]) != len(item["segments"])
                    or len(encode(plan)) > 1_048_576):
                raise ProjectError("invalid_timing_plan", 422)
            if trusted_director_plan:
                for section, segment in zip(plan["sections"], item["segments"]):
                    try:
                        expected_start = round(section["proposed_start"] * 1000)
                        expected_end = min(duration, expected_start + round(section["available_duration"] * 1000))
                        valid = (isinstance(section.get("id"), str) and section["id"]
                            and section["narration"] == segment["text"]
                            and section.get("transcript_refs") == segment["lineage"]
                            and segment["start_ms"] == expected_start and segment["end_ms"] == expected_end)
                    except (TypeError, KeyError, ValueError, OverflowError):
                        valid = False
                    if not valid:
                        raise ProjectError("invalid_timing_plan", 422)
            elif not current or not head or self.video_document(db, project_id, head["id"])["director_plan"] != plan:
                # Clients may edit the saved narration but cannot forge or replace
                # its Director evidence and plan provenance.
                raise ProjectError("invalid_reference", 422)
        elif document["director_plan"] is not None:
            raise ProjectError("invalid_timing_plan", 422)
        if timing:
            anchor = db.execute("""SELECT 1 FROM transcript_revisions r JOIN transcripts t
                                ON t.project_id=r.project_id AND t.id=r.transcript_id
                                WHERE r.project_id=? AND r.id=? AND t.asset_id=? AND t.stage='source'""",
                                (project_id, timing, item["asset_id"])).fetchone()
            source = self.segments(db, project_id, timing) if anchor else []
            positions = {part["id"]: index for index, part in enumerate(source)}
            slots = {(part["start_ms"], part["end_ms"]) for part in source}
            source_ids = {part["id"] for part in source}
            def follows_source(part):
                if (part["start_ms"], part["end_ms"]) in slots:
                    return True
                indices = [positions.get(identifier) for identifier in part["lineage"]]
                if not indices or any(index is None for index in indices):
                    return False
                first, last = indices[0], indices[-1]
                return (indices == list(range(first, last + 1))
                        and part["start_ms"] == source[first]["start_ms"]
                        and part["end_ms"] == source[last]["end_ms"])
            if director_timing:
                positions = {part["id"]: index for index, part in enumerate(source)}
                def director_evidence_valid(part):
                    indices = [positions.get(identifier) for identifier in part["lineage"]]
                    return (part["start_ms"] is not None and part["end_ms"] is not None
                            and part["start_ms"] < part["end_ms"] <= document["media_duration_ms"]
                            and bool(indices) and all(index is not None for index in indices)
                            and indices == list(range(indices[0], indices[-1] + 1))
                            and set(part["lineage"]) <= source_ids)
                invalid = any(not director_evidence_valid(part) for part in item["segments"])
            else:
                invalid = any(not follows_source(part) for part in item["segments"])
            if not anchor or invalid:
                raise ProjectError("invalid_reference", 422)
        if not input_id and stage != "source":
            upstream_order = {"corrected": ("source",), "polished": ("corrected", "source"),
                              "translated": ("polished", "corrected", "source")}
            for upstream in upstream_order[stage]:
                candidate = next((other for other in batch if other["stage"] == upstream and other["asset_id"] == item["asset_id"] and
                                  (upstream == "source" or other["language"] == item["language"] or
                                   stage == "translated")), None)
                if candidate:
                    input_id = self.head(db, project_id, candidate["id"])["id"]
                    break
        base_segments = self.segments(db, project_id, input_id) if input_id else []
        if input_id:
            upstream = db.execute("""SELECT t.stage FROM transcript_revisions r JOIN transcripts t
                                    ON t.project_id=r.project_id AND t.id=r.transcript_id
                                    WHERE r.project_id=? AND r.id=?""", (project_id, input_id)).fetchone()
            rank = {"source": 0, "corrected": 1, "polished": 2, "translated": 3}
            if not upstream or rank[upstream["stage"]] >= rank[stage]:
                raise ProjectError("invalid_reference", 422)
        if head and previous == item["segments"] and head["input_revision_id"] == input_id and (
                self.video_document(db, project_id, head["id"]) == document):
            db.execute("UPDATE transcripts SET active=1 WHERE project_id=? AND id=?", (project_id, transcript_id))
            return
        lineage = {segment["id"] for segment in previous + base_segments}
        if timing:
            lineage.update(segment["id"] for segment in self.segments(db, project_id, timing))
        lineage.update(ancestor for segment in previous + base_segments for ancestor in segment["lineage"])
        for segment in item["segments"]:
            if not set(segment["lineage"]) <= lineage:
                raise ProjectError("invalid_lineage", 422)
        revision_id = uid()
        db.execute("INSERT INTO transcript_revisions VALUES (?,?,?,?,?,?)", (
            project_id, revision_id, transcript_id, (head["sequence"] if head else 0) + 1, input_id, now()
        ))
        db.execute("UPDATE transcripts SET active=1 WHERE project_id=? AND id=?", (project_id, transcript_id))
        db.executemany("INSERT INTO transcript_segments VALUES (?,?,?,?,?,?,?,?)", [
            (project_id, revision_id, segment["id"], index, segment["text"],
             segment["start_ms"], segment["end_ms"], encode(segment["lineage"]))
            for index, segment in enumerate(item["segments"])
        ])
        if (document["document_text"] is not None or timing is not None or director_timing
                or document["media_duration_ms"] is not None or document["review_notes"]):
            db.execute("""INSERT INTO video_documents
                (project_id,revision_id,document_text,timing_revision_id,timing_mode,media_duration_ms,review_notes,director_plan)
                VALUES (?,?,?,?,?,?,?,?)""", (project_id, revision_id, document["document_text"], timing,
                document["timing_mode"], document["media_duration_ms"], encode(document["review_notes"]),
                encode(document["director_plan"]) if document["director_plan"] is not None else None))

    def history(self, project_id, transcript_id, offset, limit):
        with self.database.transaction() as db:
            project_row(db, project_id)
            return [dict(row) for row in db.execute("""
                SELECT r.id,r.sequence,r.input_revision_id,r.created_at,t.stage,t.language,t.id AS transcript_id
                FROM transcript_revisions r JOIN transcripts t ON t.project_id=r.project_id AND t.id=r.transcript_id
                WHERE r.project_id=? AND (t.id=? OR ? IS NULL)
                ORDER BY r.created_at DESC,t.id,r.sequence DESC LIMIT ? OFFSET ?
            """, (project_id, transcript_id, transcript_id, limit, offset))]

    def revision(self, project_id, revision_id, offset, limit):
        with self.database.transaction() as db:
            project_row(db, project_id)
            rev = db.execute("SELECT 1 FROM transcript_revisions WHERE project_id=? AND id=?",
                             (project_id, revision_id)).fetchone()
            if rev is None:
                raise ProjectError("revision_missing", 404)
            rows = db.execute("""SELECT id,text,start_ms,end_ms,lineage FROM transcript_segments
                               WHERE project_id=? AND revision_id=? ORDER BY position LIMIT ? OFFSET ?""",
                              (project_id, revision_id, limit, offset))
            return [dict(row) | {"lineage": json.loads(row["lineage"])} for row in rows]

    def read(self, db, project_id):
        row = project_row(db, project_id)
        row.pop("deleted_at")
        payload = db.execute("SELECT settings,dubbing_script,source_entry,voice_script FROM project_settings WHERE project_id=?",
                             (project_id,)).fetchone()
        settings = Settings.model_validate_json(payload["settings"])
        media = self.media.rows(db, project_id)
        if settings.active_asset_id and not any(item["id"] == str(settings.active_asset_id) for item in media):
            settings.active_asset_id = None
        transcripts = []
        for transcript in db.execute("""
            SELECT id,stage,language,asset_id FROM transcripts WHERE project_id=? AND active=1
            ORDER BY CASE stage WHEN 'source' THEN 0 WHEN 'corrected' THEN 1 WHEN 'polished' THEN 2 ELSE 3 END,language,id
        """, (project_id,)):
            head = self.head(db, project_id, transcript["id"])
            transcripts.append(Transcript(**dict(transcript), revision_id=head["id"],
                                          input_revision_id=head["input_revision_id"],
                                          **self.video_document(db, project_id, head["id"]),
                                          segments=self.segments(db, project_id, head["id"])))
        cues = {}
        for track in ("subtitles", "dubbing"):
            cues[track] = [dict(cue) for cue in db.execute("""
                SELECT id,text,translation,start_ms,end_ms,input_revision_id,input_segment_id FROM subtitle_cues
                WHERE project_id=? AND track=? ORDER BY position
            """, (project_id, track))]
        terms = [json.loads(term["entry"]) for term in db.execute(
            "SELECT entry FROM terminology WHERE project_id=? ORDER BY position", (project_id,))]
        return ProjectData(project=ProjectInfo(**row), media=[], draft=Draft(
            settings=settings, transcripts=transcripts, terms=terms, dubbing_script=payload["dubbing_script"],
            source_entry=payload["source_entry"], voice_script=payload["voice_script"], **cues
        )), media

    def describe(self, snapshot):
        project, media = snapshot
        project.media = self.media.describe(media)
        return project
