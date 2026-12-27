from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Request, Response

from database import Database, ProjectError
from pydantic import Field, StringConstraints
from dub_alignment import Alignment, align, compatible_runs
from dub_planning import Forecast, forecast
from project_contracts import Contract, Delete, Duplicate, EngineSelection, Key, Language, MediaImport, MediaRecord, MediaSelection, PathText, ProjectCreate, ProjectData, ProjectInfo, Relink, Rename, Save, Text, Title
from project_media import Media
from projects import Projects, identify
from schemas import Envelope
from tasks import Tasks, TaskState
from workflow_media import WorkflowMedia
from voice_profiles import VoiceProfiles

Offset = Annotated[int, Query(ge=0, le=100_000)]
Limit = Annotated[int, Query(ge=1, le=100)]
MAX_DRAFT_BYTES = 8 * 1024 * 1024


class BeginCapture(Contract):
    mime: Literal["audio/webm", "audio/mp4", "audio/ogg", "audio/wav", "video/webm", "video/mp4"]


class FinishCapture(Contract):
    canonical: bool = False
    expect_audio: bool = False


class NativeCapture(Contract):
    action: Literal["prepare", "start", "sync", "pause", "stop", "status", "layout"]
    source: Annotated[int, Field(strict=True, ge=1, le=2**64-1)] | None = None
    kind: Literal["window", "monitor"] | None = None
    audio: bool = False
    system: bool = False
    position: Literal["top-left", "top-right", "bottom-left", "bottom-right"] = "bottom-right"
    size: Literal["small", "medium", "large"] = "medium"
    layout: Annotated[list[tuple[
        Annotated[int, Field(strict=True, ge=0, le=86400000)],
        Annotated[int, Field(strict=True, ge=0, le=10000)],
        Annotated[int, Field(strict=True, ge=0, le=10000)],
        Annotated[int, Field(strict=True, ge=500, le=6500)],
    ]], Field(max_length=36000)] = []


class TransferCapture(Contract):
    source: UUID
    capture: UUID
    media_type: Literal["audio", "video"]


class CaptureChunk(Contract):
    offset: Annotated[int, Field(strict=True, ge=0)]
    data: Annotated[str, StringConstraints(min_length=1, max_length=699_052)]


class VoiceName(Contract):
    name: Title


class VoiceConfiguration(Contract):
    language: Language
    reference_text: Text
    engine: EngineSelection | None = None
    reference_engine: EngineSelection | None = None


class SaveVoice(VoiceName, VoiceConfiguration):
    project_id: UUID
    asset_id: UUID
    authorized: Literal[True]


class RecordExport(Contract):
    path: PathText


class VoicePath(Contract):
    path: PathText


class SavePortableVoice(Contract):
    name: Annotated[str, StringConstraints(min_length=1, max_length=160)]
    language: Language
    reference_text: Annotated[str, StringConstraints(min_length=1, max_length=16_384)]
    directory: PathText
    project_id: UUID
    asset_id: UUID
    source_type: Literal["recorded", "imported"]
    clean_reference: bool = False
    edited_asset_id: UUID | None = None


class VoiceTrim(Contract):
    start: Annotated[float, Field(ge=0, le=3600)]
    end: Annotated[float, Field(gt=0, le=3600)]


class RecoverDirectorProposal(Contract):
    task_id: UUID
    expected_project_revision: Annotated[int, Field(strict=True, ge=0)]
    expected_source_revision_id: UUID | None = None
    expected_polished_revision_id: UUID | None = None


class VoiceEdit(Contract):
    project_id: UUID
    asset_id: UUID
    revision: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
    reference_text: Annotated[str, StringConstraints(min_length=1, max_length=16_384)]


class ProjectServices:
    def __init__(self, root):
        self.database = Database(root)
        self.media = Media(self.database)
        self.projects = Projects(self.database, self.media)
        self.tasks = Tasks(self.database)
        self.workflow = WorkflowMedia(self.database, self.media)
        self.voices = VoiceProfiles(self.database, self.media)
        self.problem = None

    def start(self):
        try:
            self.database.initialize()
            self.media.recover()
            self.workflow.recover()
            self.tasks.recover()
        except ProjectError as exc:
            self.problem = exc.code

    def require(self):
        if self.problem:
            raise ProjectError(self.problem, 503)


def project_routes(services, production=None):
    from fastapi import Depends

    routes = APIRouter(prefix="/api/v1", dependencies=[Depends(services.require)])
    projects, media, tasks = services.projects, services.media, services.tasks
    workflow = services.workflow

    if hasattr(projects, "sessions"):
        from file_state import Snapshot, identity
        import re

        class ActivateWorkspace(Contract):
            slot: Literal["voice", "live:unified", "file:text", "file:audio", "file:video",
                          "file:voiceover", "file:convert", "file:detach"]

        @routes.post("/projects/workspace", response_model=Envelope[ProjectData])
        def activate_workspace(body: ActivateWorkspace):
            return {"data":projects.activate(body.slot)}

        class SessionDocument(Contract):
            key: str = Field(max_length=200)
            expected: int | None = Field(None, ge=0)
            value: dict | None = None

        @routes.post("/projects/session-document")
        def session_document(body: SessionDocument):
            if not re.fullmatch(r"(?:[0-9a-f-]{36}\.(?:empty|[0-9a-f-]{36})(?:\.archive\.[0-9a-f-]{36})?|navigation|media-tabs|view\.[0-9a-f-]{36})", body.key):
                raise ProjectError("invalid_request",422)
            from storage import safe_child
            doc = Snapshot(safe_child(projects.root,'documents'),identity(body.key))
            if body.value is not None:
                if body.expected is None:
                    raise ProjectError('invalid_request',422)
                def save(value):
                    value.update(key=body.key, content=body.value)
                doc.update(save,body.expected)
                return {"data":{"revision":body.expected+1,"value":None}}
            revision, value = doc.read()
            return {"data":{"revision":revision,"value":value.get("content")}}

    if production:
        from production import ProductionRequest
        from pydantic import SecretStr

        class CredentialChange(Contract):
            key: SecretStr | None = None

        class InstallModel(Contract):
            engine: Key
            action: Literal["install", "probe"]
            approved: bool = False

        class ModelMaintenance(Contract):
            model: Key
            revision: Key
            action: Literal["check", "update", "verify", "review", "acquire", "cancel_acquisition"]
            token: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
            approved: bool = False

        class RegisterModel(Contract):
            model: Key
            action: Literal["add", "verify", "enable", "disable", "remove"] = "add"

        class RegisterCloudModels(Contract):
            models: list[Key] = Field(min_length=1, max_length=100)

        def cloud_connection(provider="openai-responses"):
            connection = production.cloud.get(provider)
            if not connection:
                raise ProjectError("invalid_provider_model", 422)
            return connection

        class PackageUpdateTarget(Contract):
            model: Key
            revision: Key

        class ImportPackage(Contract):
            path: str = Field(min_length=1, max_length=32767)
            update: PackageUpdateTarget | None = None

        class ChangePackage(Contract):
            model: Key
            revision: Key
            action: Literal["enable", "disable", "remove", "restore", "rollback", "delete"]
            approved: bool = False

        class ModelRemovalInfo(Contract):
            model: Key
            revision: Key

        @routes.get("/production")
        def production_status():
            return {"data": production.status()}

        @routes.get("/production/catalog/search")
        def search_model_catalog(search: str = Query(min_length=1, max_length=80),
                                 category: Literal["all", "stt", "tts", "tools"] = "all"):
            if hasattr(production.database, "sessions"):
                return {"data": production.model_updates.search(search, category, allowed=production.local_keys)}
            return {"data": production.model_updates.search(search, category)}

        @routes.put("/production/credential")
        def configure_provider(body: CredentialChange):
            cloud_connection().configure(body.key.get_secret_value() if body.key is not None else None)
            return {"data": production.status()}

        @routes.post("/production/credential/verify")
        def verify_provider():
            cloud_connection().verify_connection()
            return {"data": production.status()}

        @routes.post("/production/cloud/{provider}/catalog")
        def cloud_catalog(provider: Key):
            models = cloud_connection(provider).verify_connection()
            return {"data": {"models": models, "status": production.status()}}

        @routes.post("/production/cloud/{provider}/registrations")
        def register_cloud_models(provider: Key, body: RegisterCloudModels):
            cloud_connection(provider).register(body.models)
            return {"data": production.status()}

        @routes.post("/production/install", status_code=202)
        def install_model(body: InstallModel):
            return {"data": production.start_install(body.engine, body.action, body.approved)}

        @routes.post("/production/models/maintenance", status_code=202)
        def model_maintenance(body: ModelMaintenance):
            return {"data": production.start_model_maintenance(body.model, body.revision, body.action, body.token, body.approved)}

        @routes.post("/production/packages/import", status_code=202)
        def import_package(body: ImportPackage):
            update = (body.update.model, body.update.revision) if body.update else None
            return {"data": production.start_package_install(body.path, update)}

        @routes.post("/production/packages/removal-info")
        def model_removal_info(body: ModelRemovalInfo):
            return {"data": production.model_removal_info(body.model, body.revision)}

        @routes.post("/production/packages/state")
        def change_package(body: ChangePackage):
            return {"data": production.change_package(body.model, body.action, body.revision, body.approved)}

        @routes.post("/production/openai-model")
        def register_openai_model(body: RegisterModel):
            cloud_connection().manage(body.action, body.model)
            return {"data": production.status()}

        @routes.post("/projects/{project_id}/production", status_code=202)
        def submit_production(project_id: UUID, body: ProductionRequest):
            return {"data": production.submit(str(project_id), body)}

        @routes.post("/projects/{project_id}/director-proposals/recover")
        def recover_director_proposal(project_id: UUID, body: RecoverDirectorProposal):
            return {"data": production.recover_director_proposal(str(project_id), str(body.task_id),
                body.expected_project_revision, str(body.expected_source_revision_id) if body.expected_source_revision_id else None,
                str(body.expected_polished_revision_id) if body.expected_polished_revision_id else None)}

        @routes.get("/projects/{project_id}/dub-options")
        def dub_options(project_id: UUID, profile: UUID | None = None):
            import hashlib
            from production_engines import LOCAL_MODELS
            from tts_runtime_adapters import KOKORO_VOICES, TTS_LANGUAGES
            fingerprint = None
            if profile:
                audio, text, language = production.services.voices.synthesis(
                    str(profile), production.services.workflow.voices(), lambda: None, include_language=True)
                with open(audio, "rb") as stream:
                    digest = hashlib.file_digest(stream, "sha256")
                digest.update((str(language)+"\0"+text).encode("utf8"))
                fingerprint = digest.hexdigest()
            return {"data": {"voices": KOKORO_VOICES, "reference": fingerprint,
                             "languages": {k: sorted(v) for k,v in TTS_LANGUAGES.items() if k in LOCAL_MODELS}}}

        @routes.post("/projects/{project_id}/dub-align")
        def align_dubbing(project_id: UUID, body: Alignment | Forecast):
            if isinstance(body, Forecast):
                return {"data":{"forecast":forecast(body,production.database.root)}}
            with production.database.transaction() as db:
                signatures = (services.projects.signatures(db,str(project_id)) if hasattr(services.projects,"sessions")
                              else compatible_runs(db, str(project_id)))
            from voiceover import presentation, adjusted
            from dub_alignment import measure
            from pathlib import Path
            from tempfile import TemporaryDirectory
            def source(asset):
                return production.source(str(project_id), asset)
            if body.adaptive and body.video:
                body.total = round(presentation(production.media, source(str(body.video)), lambda: None)*48000)
            with TemporaryDirectory() as folder:
                def prepare(c, tempo):
                    path = source(str(c.asset))
                    dest = Path(folder)/f"{c.asset}-{c.lead}-{c.tail}.wav"
                    if dest.exists():
                        return measure(dest)
                    return adjusted(production.media, path, c.lead*48, measure(path)-(c.lead+c.tail)*48,
                                    tempo, dest, lambda: None)
                def extend(request,spans):
                    from dub_motion import stretch_plan
                    try:
                        return stretch_plan(request,spans,production.media,source(str(request.video)),
                                            production.database.root,lambda:None)
                    except Exception:
                        # Motion analysis is optional. Continue with existing audio fitting.
                        return []
                plan=align(body, source, signatures, prepare, extend)
                if plan and body.adaptive and all(r.pause for r in body.rows):
                    from dub_pacing import pace, transitions
                    paths={}
                    def cached(asset):
                        if asset not in paths:
                            paths[asset]=source(asset)
                        return paths[asset]
                    scenes=[]
                    if body.video and any(r.estimated for r in body.rows) and len(plan)>2:
                        scenes=transitions(production.media,cached(str(body.video)))
                    try:
                        plan=pace(body,plan,cached,scenes)
                    except (OSError,EOFError):
                        pass  # Final rendering separately validates all assets.
                    if body.shorten and body.video:
                        from dub_b2 import optimize
                        try:
                            plan=optimize(body,plan,production.media,cached(str(body.video)),
                                          production.database.root,cached,lambda:None,production.database)
                        except Exception:
                            pass  # Optional analysis cannot invalidate a feasible schedule.
                    if body.slowdown and not plan[0].get('warp'):
                        from dub_slow import optimize
                        try:
                            plan=optimize(body,plan,cached,production.media,Path(folder),lambda:None)
                        except Exception:
                            pass  # The original feasible placements remain available.
                return {"data":plan}

        @routes.get("/projects/{project_id}/media/{asset_id}/dub-peaks")
        def dub_peaks(project_id: UUID, asset_id: UUID, start: int, span: int):
            from voiceover import peaks
            with production.database.transaction() as db:
                row = services.media.get_row(db, str(project_id), str(asset_id))
                if not row["mime"].startswith(("video/", "audio/")):
                    raise ProjectError("invalid_media_type", 422)
            path = production.source(str(project_id), str(asset_id))
            return {"data": peaks(production.media, path, start, span)}

        @routes.get("/projects/{project_id}/media/{asset_id}/video-info")
        def video_info(project_id: UUID, asset_id: UUID):
            with production.database.transaction() as db:
                row = services.media.get_row(db, str(project_id), str(asset_id))
                if not row["mime"].startswith("video/"):
                    raise ProjectError("invalid_media_type", 422)
            source = production.source(str(project_id), str(asset_id))
            return {"data": production.media.inspect_video(source, lambda: None)}

        @routes.get("/projects/{project_id}/media/{asset_id}/video-tracks")
        def video_tracks(project_id: UUID, asset_id: UUID):
            from video_subtitles import tracks
            with production.database.transaction() as db:
                row = services.media.get_row(db, str(project_id), str(asset_id))
                if not row["mime"].startswith("video/"):
                    raise ProjectError("invalid_media_type", 422)
            source = production.source(str(project_id), str(asset_id))
            return {"data": tracks(production.media, source, lambda: None)}

        @routes.get("/projects/{project_id}/media/{asset_id}/video-captions")
        def video_captions(project_id: UUID, asset_id: UUID):
            from production_media import execute
            with production.database.transaction() as db:
                row = services.media.get_row(db, str(project_id), str(asset_id))
                if not row["mime"].startswith("video/"):
                    raise ProjectError("invalid_media_type", 422)
                recorded = None if hasattr(services.projects, "sessions") else db.execute("SELECT content FROM video_preview_captions WHERE project_id=? AND asset_id=?",
                                      (str(project_id), str(asset_id))).fetchone()
                if recorded:
                    return {"data": recorded["content"]}
            source = production.source(str(project_id), str(asset_id))
            if not production.media.ready:
                raise ProjectError("media_tools_missing", 503)
            if not production.media.inspect_video(source, lambda: None)["subtitles"]:
                return {"data": ""}
            data = execute([production.media.ffmpeg[0], "-v", "error", "-nostdin", "-protocol_whitelist", "file",
                            "-i", source, "-map", "0:s:0", "-f", "webvtt", "pipe:1"], lambda: None, timeout=15)
            if len(data) >= 2 * 1024 * 1024:
                raise ProjectError("output_unavailable", 422)
            return {"data": data.decode("utf-8", errors="replace")}

    @routes.get("/projects", response_model=Envelope[list[ProjectInfo]])
    def list_projects(q: Annotated[str, Query(max_length=160)] = "",
                      sort: Literal["recent", "modified", "created", "title"] = "recent",
                      recent: bool = False, offset: Offset = 0, limit: Limit = 50, working: bool = False):
        return {"data": projects.list(q.strip(), sort, recent, offset, limit, working)}

    @routes.post("/projects", response_model=Envelope[ProjectData], status_code=201)
    def create_project(body: ProjectCreate):
        return {"data": projects.create(body)}

    @routes.get("/projects/{project_id}", response_model=Envelope[ProjectData])
    def get_project(project_id: UUID):
        return {"data": projects.get(str(project_id))}

    @routes.post("/projects/{project_id}/open", response_model=Envelope[ProjectData])
    def open_project(project_id: UUID):
        return {"data": projects.get(str(project_id), opened=True)}

    @routes.put("/projects/{project_id}", response_model=Envelope[ProjectData])
    def save_project(project_id: UUID, body: Save):
        return {"data": projects.save(str(project_id), body.revision, body.draft)}

    @routes.patch("/projects/{project_id}", response_model=Envelope[ProjectData])
    def rename_project(project_id: UUID, body: Rename):
        return {"data": projects.rename(str(project_id), body)}

    @routes.post("/projects/{project_id}/duplicate", response_model=Envelope[ProjectData], status_code=201)
    def duplicate_project(project_id: UUID, body: Duplicate):
        return {"data": projects.duplicate(str(project_id), body)}

    @routes.delete("/projects/{project_id}")
    def delete_project(project_id: UUID, body: Delete):
        return {"data": projects.delete(str(project_id), body)}

    @routes.get("/projects/{project_id}/media", response_model=Envelope[list[MediaRecord]])
    def list_media(project_id: UUID):
        return {"data": media.records(str(project_id))}

    @routes.post("/projects/{project_id}/media", response_model=Envelope[list[MediaRecord]])
    def import_media(project_id: UUID, body: MediaImport):
        return {"data": media.add(str(project_id), body.path, body.ownership, body.media_type)}

    @routes.post("/projects/{project_id}/media/select", response_model=Envelope[MediaSelection])
    def select_media(project_id: UUID, body: MediaImport):
        return {"data": media.add(str(project_id), body.path, body.ownership, body.media_type, return_asset=True)}

    @routes.delete("/projects/{project_id}/media/{asset_id}", response_model=Envelope[list[MediaRecord]])
    def remove_media(project_id: UUID, asset_id: UUID):
        return {"data": media.remove(str(project_id), str(asset_id))}

    @routes.post("/projects/{project_id}/media/{asset_id}/relink", response_model=Envelope[list[MediaRecord]])
    def relink_media(project_id: UUID, asset_id: UUID, body: Relink):
        return {"data": media.relink(str(project_id), str(asset_id), body.path)}

    @routes.api_route("/projects/{project_id}/media/{asset_id}/content", methods=["GET", "HEAD"])
    def media_content(project_id: UUID, asset_id: UUID, request: Request):
        head = request.method == "HEAD"
        data, mime, size, start, end = media.read_range(str(project_id), str(asset_id),
                                                        request.headers.get("range"), head=head)
        partial = not head and (request.headers.get("range") is not None or len(data) != size)
        headers = {"Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff"}
        if partial:
            headers["Content-Range"] = f"bytes {start}-{end}/{size}"
        if head:
            headers["Content-Length"] = str(size)
        return Response(data, media_type=mime, status_code=206 if partial else 200, headers=headers)

    @routes.get("/projects/{project_id}/revisions")
    def revision_list(project_id: UUID, transcript_id: UUID | None = None, offset: Offset = 0, limit: Limit = 50):
        return {"data": projects.history(str(project_id), identify(transcript_id), offset, limit)}

    @routes.get("/projects/{project_id}/revisions/{revision_id}")
    def read_revision(project_id: UUID, revision_id: UUID, offset: Offset = 0, limit: Limit = 50):
        return {"data": projects.revision(str(project_id), str(revision_id), offset, limit)}

    @routes.get("/tasks")
    def list_tasks(project_id: UUID | None = None, state: TaskState | None = None,
                   offset: Offset = 0, limit: Limit = 50):
        return {"data": tasks.list(identify(project_id), state, offset, limit)}

    @routes.get("/tasks/{task_id}")
    def history(task_id: UUID, offset: Offset = 0, limit: Limit = 50):
        return {"data": tasks.history(str(task_id), offset, limit)}

    @routes.post("/tasks/{task_id}/cancel")
    def cancel_task(task_id: UUID):
        return {"data": tasks.cancel(str(task_id))}

    @routes.post("/tasks/{task_id}/retry")
    def retry_task(task_id: UUID):
        return {"data": tasks.retry(str(task_id))}

    @routes.get("/projects/{project_id}/captures")
    def captures(project_id: UUID):
        return {"data": workflow.list(str(project_id))}

    @routes.post("/projects/{project_id}/captures")
    def begin_capture(project_id: UUID, body: BeginCapture):
        return {"data": workflow.begin(str(project_id), body.mime)}

    @routes.put("/projects/{project_id}/captures/{capture_id}")
    def chunk(project_id: UUID, capture_id: UUID, body: CaptureChunk):
        return {"data": workflow.append(str(project_id), str(capture_id), body.offset, body.data)}

    @routes.get("/recording/native-screen")
    def native_screen_available():
        from native_recording import available
        return {"data": available()}

    @routes.post("/projects/{project_id}/captures/{capture_id}/native-screen")
    def native_screen(project_id: UUID, capture_id: UUID, body: NativeCapture):
        if (body.source is None) != (body.kind is None):
            raise ProjectError("invalid_request", 422)
        return {"data": workflow.screen_control(str(project_id), str(capture_id), body.action, body.source, body.kind,
                                                 body.model_dump(include={"audio", "system", "position", "size", "layout"}))}

    @routes.post("/projects/{project_id}/captures/{capture_id}/finish")
    def finish_capture(project_id: UUID, capture_id: UUID, body: FinishCapture | None = None):
        return {"data": workflow.finish(str(project_id), str(capture_id),
                canonical=body.canonical if body else False, expect_audio=body.expect_audio if body else False)}

    @routes.post("/projects/{project_id}/recording-transfer")
    def transfer_capture(project_id: UUID, body: TransferCapture):
        return {"data": workflow.transfer(str(project_id), str(body.source), str(body.capture), body.media_type)}

    @routes.delete("/projects/{project_id}/captures/{capture_id}")
    def discard_capture(project_id: UUID, capture_id: UUID):
        return {"data": workflow.discard(str(project_id), str(capture_id))}

    @routes.get("/voices")
    def voices():
        return {"data": workflow.voices()}

    @routes.get("/voice-profiles")
    def voice_profiles(verified: bool = False):
        return {"data": services.voices.list(workflow.voices(), verified=verified)}

    @routes.get("/voice-profiles/location")
    def voice_profile_location():
        return {"data": services.voices.location()}

    @routes.post("/voice-profiles/location")
    def validate_voice_location(body: VoicePath):
        return {"data": services.voices.destination(body.path)}

    @routes.post("/voice-profiles")
    def save_portable_voice(body: SavePortableVoice):
        return {"data": services.voices.save(body)}

    @routes.post("/voice-profiles/browse")
    def browse_voice_profile(body: VoicePath):
        return {"data": services.voices.browse(body.path)}

    @routes.post("/projects/{project}/voice-audio")
    def import_voice_audio(project: UUID, body: VoicePath):
        return {"data": services.voices.import_audio(str(project), body.path)}

    @routes.get("/projects/{project}/voice-audio/{asset}")
    def preview_voice_audio(project: UUID, asset: UUID):
        return {"data": services.voices.preview(str(project), str(asset))}

    @routes.post("/projects/{project}/voice-audio/{asset}/prepare")
    def prepare_voice_audio(project: UUID, asset: UUID):
        return {"data": services.voices.prepare(str(project), str(asset))}

    @routes.post("/projects/{project}/voice-audio/{asset}/trim")
    def trim_voice_audio(project: UUID, asset: UUID, body: VoiceTrim):
        return {"data": services.voices.trim(str(project), str(asset), body.start, body.end)}

    @routes.post("/projects/{project}/voice-profiles/{profile}/open")
    def open_voice_edit(project: UUID, profile: UUID):
        return {"data": services.voices.open_edit(str(project), str(profile))}

    @routes.put("/voice-profiles/{profile}/reference")
    def update_voice_reference(profile: UUID, body: VoiceEdit):
        return {"data": services.voices.update_reference(str(profile), body)}

    @routes.post("/voices")
    def save_voice(body: SaveVoice):
        return {"data": workflow.save_voice(body)}

    @routes.patch("/voices/{profile}")
    def rename_voice(profile: UUID, body: VoiceName):
        return {"data": workflow.update_voice(str(profile), body.name)}

    @routes.put("/voices/{profile}/configuration")
    def configure_voice(profile: UUID, body: VoiceConfiguration):
        return {"data": workflow.configure_voice(str(profile), body)}

    @routes.delete("/voices/{profile}")
    def remove_voice(profile: UUID):
        return {"data": workflow.update_voice(str(profile))}

    @routes.get("/projects/{project_id}/exports")
    def exports(project_id: UUID):
        return {"data": workflow.exports(str(project_id))}

    @routes.post("/projects/{project_id}/exports")
    def record_export(project_id: UUID, body: RecordExport):
        return {"data": workflow.exports(str(project_id), body.path)}

    return routes
