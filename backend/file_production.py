"""Direct file job execution. The existing v1 renderer receives task-shaped views."""
import json
import logging
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import local

from database import ProjectError
from file_sessions import resolve
from file_state import Conflict, identity, uid
from file_workspace import Workspaces, Recordings, VoiceFiles, workspace, media_entry
from production import Production, Artifact
from project_contracts import Transcript
from projects import now

log = logging.getLogger('voxora.files')


def task_view(row):
    meta = row['metadata']
    state = {'interrupted':'cancelled', 'superseded':'cancelled'}.get(row['status'],row['status'])
    return dict(id=row['id'], project_id=row['workspace'], operation='prototype:'+meta['operation'],
                requested_identity=meta['identity'], state=state, created_at=meta['created'],
                started_at=meta['created'], updated_at=meta.get('finished',meta['created']),
                finished_at=meta.get('finished'), cancel_requested=state=='cancelled',
                error_code=meta.get('error'), retryable=False, progress=1 if state=='completed' else None)


class JobViews:
    def __init__(self, owner):
        self.owner = owner
        self.file = owner.file

    def list(self, handle, state, offset, limit):
        jobs = self.file.read()[1]['jobs'].values()
        rows = [task_view(j) for j in jobs if not handle or j['workspace']==handle]
        rows.sort(key=lambda t:t['created_at'], reverse=True)
        return [t for t in rows if state is None or t['state']==state][offset:offset+limit]

    def history(self, job, offset, limit):
        data = self.file.read()[1]
        if job not in data['jobs']:
            raise ProjectError('task_missing',404)
        row = data['jobs'][job]
        meta = row['metadata']
        ws = workspace(data,row['workspace'])
        accepted = row['status']=='completed' and ws['accepted'].get(row['lane'])==row['result']
        return dict(task=task_view(row), outdated_inputs=not accepted, attempts=[], events=[], dependencies=[],
                    inputs=[dict(asset_id=meta['asset'], revision_id=meta.get('revision'))],
                    reference_text=meta.get('reference') if accepted else None,
                    runs=[dict(id=row['result'], outcome='completed', actual_identity=meta['identity'],
                               outputs=meta['outputs'])] if row['status']=='completed' else [])

    def cancel(self, job):
        if job not in self.file.read()[1]['jobs']:
            raise ProjectError('task_missing',404)
        self.owner.sessions.jobs.stop(job)
        return self.history(job,0,1)['task']

    def retry(self, job):
        raise ProjectError('invalid_transition')


class FileServices:
    problem = None

    def __init__(self, root):
        self.database = self.projects = Workspaces(root)
        self.media = self.projects.media
        self.workflow = Recordings(self.projects,self.media)
        self.voices = VoiceFiles(self.projects,self.media)
        self.tasks = JobViews(self.projects)

    def require(self):
        return None

    def start(self):
        return None


# Release decisions are compiled into the application, never read from installed packages.
from release_policy import cleared, retained

class FileProduction(Production):
    def __init__(self, services, storage, registry):
        super().__init__(services, storage, registry, release_catalog=True)
        self.local = local()
        from release_updates import ReleaseUpdates
        self.model_updates = ReleaseUpdates(self.catalog, self.packages)
        self.engines.release_check = self.model_updates.check_worker
        self.media_processing.release_runtime_check = self.model_updates.check_media_worker
        # Do not probe unapproved worker processes at startup.
        from production_engines import OPENAI
        self.local_keys = {
            key: engine for engine, models in self.engines.models.items()
            for key in models if cleared(engine, *key)
        }
        self.maintenance_keys = set(self.local_keys) | {
            key for key in self.catalog.media_versions if cleared(key[0], *key)
        }
        self.engines.enabled.intersection_update({OPENAI, *self.local_keys.values()})
        from release_kokoro import KOKORO_KEY
        from release_chatterbox import KEY as CHATTERBOX_KEY
        for key in (KOKORO_KEY, CHATTERBOX_KEY):
            if key in self.local_keys:
                self.catalog.refresh(key[0])

    def permits(self, engine, model=None, revision=None):
        if engine == 'openai-responses':
            return True
        if model is None:
            return engine in self.local_keys.values()
        key = model, revision
        return self.local_keys.get(key) == engine or (
            model == engine and key in self.catalog.media_versions and key in self.maintenance_keys
        )

    def status(self):
        result = super().status()
        result['packages'] = [row for row in result['packages']
                              if (record := self.engines.registry.models.get((row['id'], row['active'])))
                              and retained(record.engine_id, row['id'], row['active'])]
        for row in result['packages']:
            if (row['id'], row['active']) not in self.maintenance_keys:
                row.update(installed=False, ready=False, enabled=False, online_acquisition='review_required',
                           can_verify=False, can_import_update=False, online_updates=False, online_update_check=False)
        result['runtimes'] = {k: v for k, v in result['runtimes'].items() if self.permits(k)}
        from release_updates import SMALL
        # The polling read should still work if a model folder is damaged or half-installed.
        try:
            result["quick_install"] = self.model_updates.quick_plan(self.engines.registry.models.get(SMALL), self.media)
        except (ValueError, OSError, ProjectError):
            result["quick_install"] = None
        return result

    def start_install(self, engine, action, approved):
        # First installation must pass through the expiring review offer.
        if action != "probe":
            raise ProjectError("unsupported_processing_model", 422)
        from production_engines import LOCAL_MODELS
        item = LOCAL_MODELS.get(engine)
        if item and self.permits(engine, item.id, item.revision):
            state = self.catalog.states.get(item.id)
            if state and state.active == item.revision:
                return super().start_install(engine, action, approved)
        raise ProjectError('unsupported_processing_model', 422)

    def start_package_install(self, path, update=None):
        if update or Path(path).name.lower() != 'model.json':
            raise ProjectError('unsupported_processing_model', 422)
        return super().start_package_install(path)

    def start_model_maintenance(self, model, revision, action, token=None, approved=False):
        if (model, revision) not in self.maintenance_keys or action not in {
                'verify', 'review', 'acquire', 'cancel_acquisition'}:
            raise ProjectError('unsupported_processing_model', 422)
        return super().start_model_maintenance(model, revision, action, token, approved)

    def change_package(self, model, action, revision, approved=False):
        if (model, revision) not in self.maintenance_keys or action == 'rollback':
            raise ProjectError('unsupported_processing_model', 422)
        return super().change_package(model, action, revision, approved)

    def identity(self, request):
        from production_engines import LOCAL_MODELS
        if request.tool == 'convert':
            item = LOCAL_MODELS.get(request.converter)
            if not item or not self.permits(request.converter, item.id, item.revision):
                raise ProjectError('unsupported_processing_model', 422)
        selection = request.selection
        if selection and selection.engine != "openai-responses" and selection.engine not in self.cloud and self.local_keys.get(
                (selection.model, selection.model_revision)) != selection.engine:
            raise ProjectError('unsupported_processing_model', 422)
        return super().identity(request)

    def require_model_idle(self, model, revision):
        if self.tasks.list(None,'running',0,1):
            raise ProjectError('model_in_use',409)

    def source(self, handle, asset):
        row = self.services.media.get_row(self.database.file.read()[1],handle,str(asset))
        try:
            return resolve(row['record'])
        except Conflict:
            raise ProjectError('media_changed') from None

    def import_output(self, handle, path):
        key = uid()
        self.local.paths[key] = path
        return Artifact(asset_id=key)

    def publish_text(self, handle, stage, language, asset, upstream, segments, metadata=None, **kwargs):
        self.local.transcript = Transcript(id=uid(),stage=stage,language=language,asset_id=asset,
            revision_id=uid(),segments=segments).model_dump(mode='json')
        return lambda _: [Artifact(revision_id=self.local.transcript['revision_id'])]

    def submit(self, handle, request):
        if (request.operation not in ('transcribe','transcribe_reference','test_voice','video_tool','extract','speak')
                or (not request.asset_id and request.operation!='speak') or request.director_mode or request.hosted_video or request.quality_review
                or request.operation=='test_voice' and not request.approved):
            raise ProjectError('invalid_input',422)
        ws = workspace(self.database.file.read()[1],handle)
        asset = str(request.asset_id) if request.asset_id else None
        text = None
        if request.operation=='speak':
            text = next((t for t in ws['draft']['transcripts'] if t['revision_id']==str(request.revision_id)
                         and not t.get('asset_id') and t['stage']=='corrected'), None)
            if asset or not request.text_workflow or not text:
                raise ProjectError('invalid_reference',422)
        elif asset not in ws['files']:
            raise ProjectError('media_missing',404)
        if request.tool=='live_trim' and (ws['info']['studio']!='live' or
                not any(c.get('asset_id')==asset and c['state']=='finished' for c in ws['captures'].values())):
            raise ProjectError('invalid_input',422)
        if request.operation=='transcribe':
            request = request.model_copy(update={'fresh_processing': True})
        resolved = self.identity(request)
        if resolved.device=='remote':
            if not request.approved or request.operation not in ('speak','transcribe') or request.voice_id:
                raise ProjectError('processing_consent_required',422)
            self.cloud[resolved.engine].authorize(resolved.model, request.cloud_generation)
            resolved.parameters['cloud_config'] = request.cloud_generation
        if text:
            resolved.parameters['text_input_language'] = text['language']
        lane = request.tool or request.operation
        if text:
            lane += ':'+text['language']
        if request.tool_preview:
            lane += '_preview'
        metadata = dict(identity=resolved.model_dump(mode='json'),created=now(),asset=asset,
                        operation=request.operation,revision=text['revision_id'] if text else None)
        configuration = dict(request=str(request.request_id), model=resolved.model, revision=resolved.model_revision,
            voice=str(request.voice_id) if request.voice_id else None,
            takes=request.take_ids or [str(c.asset) for c in request.narration], input=identity(request.model_dump(mode='json')),
            asset=ws['files'][asset]['record'] if asset else None)
        job = self.database.sessions.jobs.submit(handle,lane,ws['context'],ws['revision'],configuration,metadata=metadata)
        row = self.database.file.read()[1]['jobs'][job]
        self.pool.submit(self.execute_file,handle,job,request,resolved,text)
        return task_view(row)

    def execute_file(self, handle, job, request, resolved, text=None):
        jobs = self.database.sessions.jobs
        self.local.paths = {}
        self.local.transcript = None
        self.local.reference = None
        next_read = 0
        def check():
            nonlocal next_read
            if self.stop.is_set():
                raise ProjectError('cancelled')
            if time.monotonic() >= next_read:
                if self.database.file.read()[1]['jobs'][job]['status']!='running':
                    raise ProjectError('cancelled')
                next_read = time.monotonic()+.2

        def validate(path):
            duration, streams = self.media.probe(path, check)
            if not streams or duration <= 0:
                raise ProjectError('output_unavailable',422)

        def accept(ws, row, result):
            meta = row['metadata']
            meta.update(outputs=outputs,finished=now(),reference=self.local.reference)
            for key, record in result['files'].items():
                name = self.local.paths[key].name
                ws['files'][key] = media_entry(key,record,name)
                if request.tool=='live_trim':
                    ws['captures'][key] = dict(id=key,name=name,mime=record['mime'],state='finished',asset_id=key)
            if self.local.transcript:
                draft = ws['draft']
                data = self.local.transcript
                result['previous_transcripts'] = [item for item in draft['transcripts']
                    if item['asset_id'] == data['asset_id'] and item['stage'] in ('source','corrected')]
                draft['transcripts'] = [item for item in draft['transcripts'] if item['asset_id']!=data['asset_id']
                                        or item['stage'] not in ('source','corrected')] + [data]
                ws['revision'] += 1
                ws['info'].update(revision=ws['revision'],modified_at=now())

        try:
            check()
            with TemporaryDirectory(dir=self.root, prefix='file-job-') as folder:
                from pathlib import Path
                if text:
                    from textwrap import wrap
                    ref, words, language = None, '', None
                    if resolved.capability=='voice_cloning':
                        ref, words, language = self.services.voices.synthesis(
                            str(request.voice_id), [], check, include_language=True)
                    lines = [r['text'].strip() for r in text['segments'] if r['text'].strip()]
                    lines = ['\n'.join(lines)] if resolved.device=='remote' else [
                        part for line in lines for part in wrap(line,width=320,break_long_words=False)]
                    if not lines or len(lines)>120:
                        raise ProjectError('invalid_input',422)
                    refs = self.generate_segments(handle,ref,words,request.language,lines,resolved,
                        Path(folder),check,combine=True,reference_language=language,task=job)
                else:
                    publish = self.process(handle,request,resolved,Path(folder),check,job)
                    refs = publish(None)
                    self.source(handle,str(request.asset_id))
                outputs = [ref.model_dump(mode='json') for ref in refs]
                check()
                jobs.publish(job,dict(transcript=self.local.transcript,outputs=outputs),self.local.paths,validate,accept)
        except Exception as exc:
            code = exc.code if isinstance(exc,ProjectError) else 'processing_failed'
            log.warning('file job failed type=%s code=%s',type(exc).__name__,code)
            jobs.stop(job,'cancelled' if code=='cancelled' else 'failed')
            self.database.file.update(lambda data:data['jobs'][job]['metadata'].update(error=code,finished=now()))
        finally:
            self.local.__dict__.clear()
