# Append new migrations only. Each migration and user_version commit together.
MIGRATIONS = (
    """
    CREATE TABLE projects (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, description TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, modified_at TEXT NOT NULL,
      opened_at TEXT, deleted_at TEXT
    );
    CREATE INDEX projects_recent ON projects(opened_at DESC, id) WHERE deleted_at IS NULL;
    CREATE INDEX projects_modified ON projects(modified_at DESC, id) WHERE deleted_at IS NULL;
    CREATE TABLE project_settings (
      project_id TEXT PRIMARY KEY REFERENCES projects(id), settings TEXT NOT NULL, dubbing_script TEXT NOT NULL,
      source_entry TEXT NOT NULL, voice_script TEXT NOT NULL
    );
    CREATE TABLE media_files (
      id TEXT PRIMARY KEY, storage_project TEXT NOT NULL REFERENCES projects(id), location TEXT NOT NULL,
      ownership TEXT NOT NULL CHECK(ownership IN ('managed','linked')), mime TEXT NOT NULL,
      size INTEGER NOT NULL CHECK(size > 0), digest TEXT, mtime_ns INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','ready','unavailable'))
    );
    CREATE TABLE media_assets (
      project_id TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL,
      file_id TEXT NOT NULL REFERENCES media_files(id), name TEXT NOT NULL, imported_at TEXT NOT NULL,
      removed_at TEXT, PRIMARY KEY(project_id,id)
    );
    CREATE INDEX media_by_file ON media_assets(file_id);
    CREATE TABLE transcripts (
      project_id TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL,
      stage TEXT NOT NULL, language TEXT NOT NULL, asset_id TEXT, active INTEGER NOT NULL,
      PRIMARY KEY(project_id,id),
      FOREIGN KEY(project_id,asset_id) REFERENCES media_assets(project_id,id)
    );
    CREATE UNIQUE INDEX active_transcripts ON transcripts(project_id,stage,language) WHERE active=1;
    CREATE TABLE transcript_revisions (
      project_id TEXT NOT NULL, id TEXT NOT NULL, transcript_id TEXT NOT NULL, sequence INTEGER NOT NULL,
      input_revision_id TEXT, created_at TEXT NOT NULL, PRIMARY KEY(project_id,id),
      UNIQUE(project_id,transcript_id,sequence),
      FOREIGN KEY(project_id,transcript_id) REFERENCES transcripts(project_id,id),
      FOREIGN KEY(project_id,input_revision_id) REFERENCES transcript_revisions(project_id,id)
    );
    CREATE TABLE transcript_segments (
      project_id TEXT NOT NULL, revision_id TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL,
      text TEXT NOT NULL, start_ms INTEGER, end_ms INTEGER, lineage TEXT NOT NULL,
      PRIMARY KEY(project_id,revision_id,id), UNIQUE(project_id,revision_id,position),
      FOREIGN KEY(project_id,revision_id) REFERENCES transcript_revisions(project_id,id),
      CHECK((start_ms IS NULL AND end_ms IS NULL) OR (start_ms >= 0 AND end_ms > start_ms))
    );
    CREATE TABLE subtitle_tracks (
      project_id TEXT NOT NULL REFERENCES projects(id), kind TEXT NOT NULL,
      input_revision_id TEXT, PRIMARY KEY(project_id,kind),
      FOREIGN KEY(project_id,input_revision_id) REFERENCES transcript_revisions(project_id,id)
    );
    CREATE TABLE subtitle_cues (
      project_id TEXT NOT NULL, track TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL,
      text TEXT NOT NULL, translation TEXT NOT NULL, start_ms INTEGER, end_ms INTEGER,
      input_revision_id TEXT, input_segment_id TEXT,
      PRIMARY KEY(project_id,track,id), UNIQUE(project_id,track,position),
      FOREIGN KEY(project_id,track) REFERENCES subtitle_tracks(project_id,kind),
      FOREIGN KEY(project_id,input_revision_id) REFERENCES transcript_revisions(project_id,id),
      FOREIGN KEY(project_id,input_revision_id,input_segment_id) REFERENCES transcript_segments(project_id,revision_id,id),
      CHECK((start_ms IS NULL AND end_ms IS NULL) OR (start_ms >= 0 AND end_ms > start_ms))
    );
    CREATE TABLE terminology (
      project_id TEXT NOT NULL REFERENCES projects(id), position INTEGER NOT NULL, entry TEXT NOT NULL,
      PRIMARY KEY(project_id,position)
    );
    """,
    """
    CREATE TABLE tasks (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), request_id TEXT NOT NULL,
      request_hash TEXT NOT NULL, operation TEXT NOT NULL, contract_version INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('queued','running','completed','failed','cancelled','interrupted')),
      retryable INTEGER NOT NULL, requested_identity TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      started_at TEXT, finished_at TEXT, progress REAL CHECK(progress BETWEEN 0 AND 1),
      cancel_requested INTEGER NOT NULL DEFAULT 0, error_code TEXT,
      UNIQUE(project_id,request_id), UNIQUE(project_id,id)
    );
    CREATE INDEX tasks_project_time ON tasks(project_id,updated_at DESC,id);
    CREATE INDEX tasks_state_time ON tasks(state,updated_at DESC,id);
    CREATE TABLE task_dependencies (
      project_id TEXT NOT NULL, task_id TEXT NOT NULL, dependency_id TEXT NOT NULL,
      PRIMARY KEY(task_id,dependency_id),
      FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id),
      FOREIGN KEY(project_id,dependency_id) REFERENCES tasks(project_id,id)
    );
    CREATE TABLE task_attempts (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), sequence INTEGER NOT NULL,
      owner TEXT, started_at TEXT, finished_at TEXT, outcome TEXT, error_code TEXT,
      UNIQUE(task_id,sequence), UNIQUE(task_id,id)
    );
    CREATE TABLE task_events (
      task_id TEXT NOT NULL REFERENCES tasks(id), sequence INTEGER NOT NULL, attempt_id TEXT,
      event TEXT NOT NULL, at TEXT NOT NULL, error_code TEXT, PRIMARY KEY(task_id,sequence),
      FOREIGN KEY(task_id,attempt_id) REFERENCES task_attempts(task_id,id)
    );
    CREATE TABLE processing_runs (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT NOT NULL, attempt_id TEXT NOT NULL UNIQUE,
      actual_identity TEXT, started_at TEXT NOT NULL, finished_at TEXT, outcome TEXT, error_code TEXT,
      UNIQUE(project_id,id), FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id),
      FOREIGN KEY(task_id,attempt_id) REFERENCES task_attempts(task_id,id)
    );
    CREATE TABLE run_inputs (
      project_id TEXT NOT NULL, task_id TEXT NOT NULL, position INTEGER NOT NULL, asset_id TEXT, revision_id TEXT,
      PRIMARY KEY(task_id,position), FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id),
      FOREIGN KEY(project_id,asset_id) REFERENCES media_assets(project_id,id),
      FOREIGN KEY(project_id,revision_id) REFERENCES transcript_revisions(project_id,id),
      CHECK((asset_id IS NULL) <> (revision_id IS NULL))
    );
    CREATE TABLE run_outputs (
      project_id TEXT NOT NULL, run_id TEXT NOT NULL, position INTEGER NOT NULL, asset_id TEXT, revision_id TEXT,
      PRIMARY KEY(run_id,position), FOREIGN KEY(project_id,run_id) REFERENCES processing_runs(project_id,id),
      FOREIGN KEY(project_id,asset_id) REFERENCES media_assets(project_id,id),
      FOREIGN KEY(project_id,revision_id) REFERENCES transcript_revisions(project_id,id),
      CHECK((asset_id IS NULL) <> (revision_id IS NULL))
    );
    """,
    """
    ALTER TABLE projects ADD COLUMN working INTEGER NOT NULL DEFAULT 0 CHECK(working IN (0,1));
    ALTER TABLE projects ADD COLUMN studio TEXT CHECK(studio IN ('live','file','voice'));
    CREATE INDEX projects_working ON projects(working,modified_at DESC,id) WHERE deleted_at IS NULL;
    CREATE TABLE saved_voices (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, language TEXT NOT NULL, reference_text TEXT NOT NULL,
      project_id TEXT NOT NULL, asset_id TEXT NOT NULL, authorization_at TEXT NOT NULL, engine TEXT,
      FOREIGN KEY(project_id,asset_id) REFERENCES media_assets(project_id,id)
    );
    CREATE TABLE captures (
      project_id TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL,
      name TEXT NOT NULL, mime TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('recording','interrupted','finished','discarded')),
      asset_id TEXT, PRIMARY KEY(project_id,id),
      FOREIGN KEY(project_id,asset_id) REFERENCES media_assets(project_id,id)
    );
    CREATE TABLE exported_files (
      project_id TEXT NOT NULL REFERENCES projects(id), path TEXT NOT NULL,
      exported_at TEXT NOT NULL, PRIMARY KEY(project_id,path)
    );
    """,
    """
    CREATE TABLE transcription_metadata (
      project_id TEXT NOT NULL, revision_id TEXT NOT NULL, metadata TEXT NOT NULL,
      PRIMARY KEY(project_id,revision_id),
      FOREIGN KEY(project_id,revision_id) REFERENCES transcript_revisions(project_id,id)
    );
    """,
    """
    ALTER TABLE saved_voices ADD COLUMN reference_engine TEXT;
    CREATE TABLE voice_reference_results (
      task_id TEXT PRIMARY KEY REFERENCES tasks(id), reference_text TEXT NOT NULL
    );
    """,
    """
    CREATE TABLE portable_voices (id TEXT PRIMARY KEY, manifest TEXT NOT NULL);
    CREATE TABLE voice_preferences (id INTEGER PRIMARY KEY CHECK(id=1), directory TEXT NOT NULL);
    """,
    """
    DROP INDEX IF EXISTS active_transcripts;
    CREATE UNIQUE INDEX active_transcripts ON transcripts(project_id,stage,language,coalesce(asset_id,'')) WHERE active=1;
    """,
    """
    CREATE TABLE IF NOT EXISTS video_documents (
      project_id TEXT NOT NULL, revision_id TEXT NOT NULL, document_text TEXT, timing_revision_id TEXT,
      PRIMARY KEY(project_id,revision_id),
      FOREIGN KEY(project_id,revision_id) REFERENCES transcript_revisions(project_id,id),
      FOREIGN KEY(project_id,timing_revision_id) REFERENCES transcript_revisions(project_id,id)
    );
    CREATE TABLE IF NOT EXISTS video_preview_captions (
      project_id TEXT NOT NULL, asset_id TEXT NOT NULL, content TEXT NOT NULL,
      PRIMARY KEY(project_id,asset_id),
      FOREIGN KEY(project_id,asset_id) REFERENCES media_assets(project_id,id)
    );
    """,
    """
    CREATE TABLE supporting_vision_results (
      task_id TEXT PRIMARY KEY REFERENCES tasks(id), result TEXT NOT NULL
    );
    """,
    """
    CREATE TABLE video_render_timing (
      task_id TEXT PRIMARY KEY REFERENCES tasks(id), result TEXT NOT NULL
    );
    """,
    "ALTER TABLE tasks ADD COLUMN progress_detail TEXT;",
    """
    ALTER TABLE video_documents ADD COLUMN timing_mode TEXT NOT NULL DEFAULT 'source'
      CHECK(timing_mode IN ('source','director_plan'));
    ALTER TABLE video_documents ADD COLUMN media_duration_ms INTEGER
      CHECK(media_duration_ms IS NULL OR media_duration_ms > 0);
    ALTER TABLE video_documents ADD COLUMN review_notes TEXT NOT NULL DEFAULT '[]';
    """,
    "ALTER TABLE video_documents ADD COLUMN director_plan TEXT;",
)
