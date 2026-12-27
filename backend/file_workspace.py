"""Adapt file workspaces to the existing desktop bridge's v1 response shapes.

The opaque UUID in the v1 project field is a workspace handle. Media ownership
is by content plus import context; no catalog or legacy working record is opened.
"""
from contextlib import nullcontext
from pathlib import Path
from uuid import UUID

from database import ProjectError
from file_sessions import SessionManager, describe, resolve
from file_state import Conflict, Settings, uid
from project_contracts import Draft, ProjectCreate
from project_media import Media, info
from projects import now
from storage import safe_child
from voice_profiles import VoiceProfiles
from workflow_media import WorkflowMedia, CAPTURE_TYPES


def workspace(data, handle):
    try:
        return data['workspaces'][handle]
    except KeyError:
        raise ProjectError('project_missing', 404) from None


class Workspaces:
    def __init__(self, root):
        self.root = root
        self.sessions = SessionManager(root)
        self.file = self.sessions.file
        self.settings = Settings(root)
        self.media = FileMedia(self)

    def transaction(self):
        return nullcontext(self.file.read()[1])

    def close(self):
        pass

    def list(self, query, sort, recent, offset, limit, working=False):
        rows = self.file.read()[1]['workspaces'].values()
        return [ws['info'] for ws in rows if ws['info']['working'] == working][offset:offset+limit]

    def activate(self, slot):
        studio = slot.split(':')[0]
        request = ProjectCreate(title=slot, studio=studio, working=True,
                                kind='voice' if studio=='voice' else 'speech')
        return self.create(request)

    def create(self, request):
        stamp = now()
        def create(data):
            for handle, ws in data['workspaces'].items():
                if ws['info']['title'] == request.title and ws['info']['studio'] == request.studio:
                    data['current'] = handle
                    return handle
            handle = uid()
            ws = self.sessions.blank()
            ws.update(info=dict(request.model_dump(mode='json'), id=handle, created_at=stamp,
                                modified_at=stamp, opened_at=stamp, revision=0),
                      draft=Draft().model_dump(mode='json'), files={}, captures={})
            data['workspaces'][handle] = ws
            data['current'] = handle
            return handle
        return self.get(self.file.update(create))

    def get(self, handle, *, opened=False):
        data = self.file.read()[1]
        ws = workspace(data, handle)
        return dict(project=ws['info'], draft=ws['draft'], media=self.media.list(data, handle))

    def save(self, handle, revision, draft):
        value = draft.model_dump(mode='json')
        def save(data):
            ws = workspace(data, handle)
            if revision != ws['revision']:
                raise ProjectError('save_conflict')
            selected = value['settings']['active_asset_id']
            if selected and selected not in ws['files']:
                raise ProjectError('media_missing', 404)
            old = ws['draft']
            if old != value:
                self.sessions.invalidate(data, ws)
                if old['settings']['active_asset_id'] != selected:
                    ws['source'] = ws['files'][selected]['record'] if selected else None
                    ws['context'] = uid()
                    ws['accepted'] = {}
                for row in value['transcripts']:
                    prior = next((item for item in old['transcripts'] if item['id'] == row['id']), None)
                    if row != prior:
                        row['revision_id'] = uid()
                ws['draft'] = value
                ws['revision'] += 1
                ws['info'].update(revision=ws['revision'], modified_at=now())
        self.file.update(save)
        return self.get(handle)

    def signatures(self, data, handle):
        signatures = {}
        for job in data['jobs'].values():
            if job['workspace']==handle and job['status']=='completed' and job['lane']=='dub':
                meta = job['metadata']
                record = meta['identity']
                params = record['parameters']
                params.pop('production_speed', None)
                params.pop('dub_job', None)
                for ref in meta['outputs']:
                    signatures[ref['asset_id']] = record
        return signatures

    def transcript(self, digest):
        rows = []
        for ws in self.file.read()[1]['workspaces'].values():
            for item in ws['draft']['transcripts']:
                source = ws['files'].get(item['asset_id'])
                if item['stage']=='source' and source and source['record']['digest']==digest:
                    rows.append((ws['info']['modified_at'], item['segments']))
        segments = max(rows, key=lambda row:row[0])[1] if rows else []
        return [(s['start_ms'],s['end_ms'],s['text']) for s in segments
                if s.get('start_ms') is not None and s.get('end_ms') is not None]


def media_entry(asset, record, name, linked=False):
    return dict(id=asset, name=name, record=record, imported_at=now(), mime=record['mime'],
                ownership='linked' if linked else 'managed', size=record['size'], mtime_ns=record['stamp'][2])


class FileMedia(Media):
    def __init__(self, owner):
        self.database = owner

    def managed(self, row, **_):
        # The native capture encoder may change the container before finalization.
        return safe_child(self.database.sessions.recovery.root, str(UUID(row['file_id']))+'.part')

    def asset_path(self, row):
        return Path(row['record']['path'])

    def status(self, row):
        try:
            stat = info(self.asset_path(row))
            return 'ready' if (stat.st_size == row['size'] and
                [stat.st_dev, stat.st_ino, stat.st_mtime_ns] == row['record']['stamp']) else 'changed'
        except (OSError, ProjectError):
            return 'missing'

    def get_row(self, data, handle, asset):
        row = workspace(data, handle)['files'].get(asset)
        if not row:
            raise ProjectError('media_missing', 404)
        return row

    def rows(self, data, handle):
        return workspace(data, handle)['files'].values()

    def list(self, data, handle):
        return [dict(id=row['id'], name=row['name'], location=row['record']['path'],
                     ownership=row['ownership'], mime=row['mime'], size=row['size'],
                     imported_at=row['imported_at'], availability=self.status(row))
                for row in self.rows(data, handle) if not row.get('hidden')]

    def records(self, handle):
        return self.list(self.database.file.read()[1], handle)

    def add(self, handle, path_text, ownership, media_type=None, *, display_name=None,
            return_asset=False, generated=False):
        record = describe(Path(path_text))
        if media_type and not record['mime'].startswith(media_type+'/'):
            raise ProjectError('invalid_media_type', 422)
        if generated:
            asset, record = self.database.sessions.recovery.retain(Path(path_text), lambda p: None)
        else:
            asset = uid()
        entry = media_entry(asset, record, display_name or Path(path_text).name, not generated)
        def attach(data):
            ws = workspace(data, handle)
            if not generated:
                data['history'].append(dict(workspace=handle, context=ws['context'], draft=ws['draft'],
                    accepted=ws['accepted'], view=ws['view']))
                self.database.sessions.invalidate(data, ws)
                ws.update(context=uid(), source=record, accepted={}, view={})
                # Save of the selected asset follows from the native picker.
            ws['files'][asset] = entry
            return self.list(data, handle)
        records = self.database.file.update(attach)
        return dict(asset=asset, records=records) if return_asset else records

    def remove(self, handle, asset):
        def hide(data):
            self.get_row(data,handle,asset)['hidden'] = True
            return self.list(data,handle)
        return self.database.file.update(hide)


class VoiceFiles(VoiceProfiles):
    def retain_audio(self, *args, **kwargs):
        return self.media.add(*args, **kwargs, generated=True)

    def location(self):
        return {'directory':str(self.database.settings.directory('voice-save',fallback=self.default))}

    def index(self, manifest, path, *, remember=None):
        def index(data):
            data.setdefault('profiles', {})[manifest['id']] = str(path)
        self.database.file.update(index)
        if remember:
            self.database.settings.remember('voice-save',remember)

    def portable_paths(self):
        return [dict(id=k, manifest=v) for k,v in self.database.file.read()[1].get('profiles',{}).items()]

    def indexed_manifest(self, profile):
        try:
            return Path(self.database.file.read()[1]['profiles'][profile])
        except KeyError:
            raise ProjectError('voice_profile_invalid',422) from None


class Recordings(WorkflowMedia):
    def studio(self, data, handle):
        return workspace(data, handle)['info']['studio']

    def capture_row(self, data, handle, capture):
        try:
            return workspace(data, handle)['captures'][capture]
        except KeyError:
            raise ProjectError('media_missing',404) from None

    def begin(self, handle, mime):
        capture = uid()
        def begin(data):
            captures = workspace(data, handle)['captures']
            if any(c['state']=='recording' for c in captures.values()):
                raise ProjectError('capture_active')
            name = 'Recording '+now().replace(':','-')[:19]+CAPTURE_TYPES[mime]
            self.stage(handle,capture,True).touch(exist_ok=False)
            captures[capture] = dict(id=capture,name=name,mime=mime,state='recording')
        self.database.file.update(begin)
        return {'id':capture}

    def list(self, handle):
        return [c for c in workspace(self.database.file.read()[1],handle)['captures'].values()
                if c['state'] in ('recording','interrupted')]

    def prepare_finish(self, handle, capture, final, name, mime, details, digest):
        def prepare(data):
            self.capture_row(data,handle,capture).update(mime=mime,name=name,digest=digest)
        self.database.file.update(prepare)

    def publish_finish(self, handle, capture, final, name, mime, details):
        dest = final.with_suffix(Path(name).suffix)
        if final.exists() and not dest.exists():
            final.replace(dest)
        record = describe(dest)
        def publish(data):
            c = self.capture_row(data,handle,capture)
            if record['digest'] != c['digest']:
                raise ProjectError('media_changed')
            c.update(state='finished',asset_id=capture)
            # Keep the extension-based fingerprint intact for resolve(). WebM can also be audio-only.
            entry = media_entry(capture, record, name)
            if c['mime'] == 'audio/webm' and record['mime'] == 'video/webm':
                entry['mime'] = c['mime']
            workspace(data,handle)['files'][capture] = entry
            return self.media.list(data,handle)
        return self.database.file.update(publish)

    def discard(self, handle, capture):
        def discard(data):
            self.capture_row(data,handle,capture)['state']='discarded'
        self.database.file.update(discard)
        return True

    def transfer(self, destination, source, capture, media_type):
        def transfer(data):
            if self.studio(data,source)!='live' or self.studio(data,destination)!='file':
                raise ProjectError('invalid_input',422)
            c = self.capture_row(data,source,capture)
            if c['state']!='finished':
                raise ProjectError('invalid_transition')
            row = self.media.get_row(data,source,c['asset_id'])
            if not row['mime'].startswith(media_type+'/'):
                raise ProjectError('invalid_media_type',422)
            resolve(row['record'])
            asset = uid()
            workspace(data,destination)['files'][asset]=dict(row,id=asset)
            return dict(id=asset,media=self.media.list(data,destination))
        return self.database.file.update(transfer)

    def voices(self):
        return []

    def exports(self, handle, path=None):
        if path:
            self.database.file.update(lambda data: workspace(data,handle).setdefault('exports',{}).update({path:now()}))
        return [dict(path=k,exported_at=v) for k,v in workspace(self.database.file.read()[1],handle).get('exports',{}).items()]
