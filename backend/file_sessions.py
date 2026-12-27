"""Session, file, recovery and job ownership for the local file workflow."""
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

from file_state import Snapshot, Conflict, uid, identity, encoded
from database import ProjectError
from project_media import selected, fingerprint
from storage import safe_child


def describe(path):
    path, stat, mime = selected(str(path))
    return dict(path=str(path), size=stat.st_size, mime=mime, digest=fingerprint(path, stat),
                stamp=[stat.st_dev, stat.st_ino, stat.st_mtime_ns])


def resolve(record):
    path = Path(record['path'])
    if describe(path) != record:
        raise Conflict('source changed')
    return path


class Recovery:
    def __init__(self, root):
        self.root = root
        root.mkdir(parents=True, exist_ok=True)

    def retain(self, path, validate):
        # Keep failed copies out of the published namespace. Never consume the input.
        src, stat, _ = selected(str(path))
        result = uid()
        dest = safe_child(self.root, result + src.suffix.lower())
        with NamedTemporaryFile(dir=self.root, suffix=src.suffix, delete=False) as out:
            temp = Path(out.name)
            digest = fingerprint(src, stat, out)
            out.flush()
            os.fsync(out.fileno())
        validate(temp)
        if describe(temp)['digest'] != digest:
            raise Conflict('output changed')
        os.replace(temp, dest)
        return result, describe(dest)


def new_session():
    return dict(session=uid(), current=None, workspaces={}, jobs={}, results={}, history=[])


class SessionManager:
    def __init__(self, root):
        self.file = Snapshot(root, 'session', new_session)
        self.recovery = Recovery(safe_child(root, 'recovery'))
        self.jobs = JobManager(self)
        def restart(data):
            for job in data['jobs'].values():
                if job['status'] in ('queued', 'running'):
                    job['status'] = 'interrupted'
            for ws in data['workspaces'].values():
                ws['pending'] = {}
                for capture in ws.get('captures', {}).values():
                    if capture['state'] == 'recording':
                        capture['state'] = 'interrupted'
        self.file.update(restart)

    def activate(self, workspace):
        def switch(data):
            data['current'] = workspace
            if workspace not in data['workspaces']:
                data['workspaces'][workspace] = self.blank()
            return data['workspaces'][workspace]
        return self.file.update(switch)

    @staticmethod
    def blank():
        return dict(context=uid(), source=None, revision=0, draft={}, view={}, pending={}, accepted={}, order=0)

    def open(self, workspace, path, expected=None):
        source = describe(path)
        def activate(data):
            workspaces = data['workspaces']
            if workspace in workspaces:
                old = workspaces[workspace]
                if expected is not None and expected != (old['context'], old['revision']):
                    raise Conflict('workspace changed')
                self.invalidate(data, old)
                data['history'].append(dict(workspace=workspace, state=old))
            ws = workspaces[workspace] = self.blank()
            ws['source'] = source
            data['current'] = workspace
            return ws
        return self.file.update(activate)

    @staticmethod
    def invalidate(data, ws):
        for job in ws['pending'].values():
            data['jobs'][job]['status'] = 'superseded'
        ws['pending'].clear()

    def edit(self, workspace, context, revision, draft):
        def change(data):
            ws = data['workspaces'][workspace]
            if (ws['context'], ws['revision']) != (context, revision):
                raise Conflict('stale draft')
            self.invalidate(data, ws)
            ws['draft'] = draft
            ws['revision'] += 1
            return ws['revision']
        return self.file.update(change)

    def view(self, workspace, context, **changes):
        def change(data):
            ws = data['workspaces'][workspace]
            if ws['context'] != context:
                raise Conflict('stale view')
            ws['view'].update(changes)
        self.file.update(change)

    def accepted(self, workspace, lane, result_id):
        data = self.file.read()[1]
        ws = data['workspaces'][workspace]
        if ws['accepted'].get(lane) != result_id:
            raise Conflict('result replaced')
        result = data['results'][result_id]
        job = data['jobs'][result['job']]
        if job['revision'] != ws['revision'] or job['context'] != ws['context']:
            raise Conflict('stale result')
        if ws['source']:
            resolve(ws['source'])
        for record in result['files'].values():
            resolve(record)
        return result


class JobManager:
    def __init__(self, manager):
        self.manager = manager
        self.file = manager.file

    def submit(self, workspace, lane, context, revision, configuration, *, metadata=None):
        frozen = json.loads(encoded(configuration))
        def submit(data):
            ws = data['workspaces'][workspace]
            if (ws['context'], ws['revision']) != (context, revision):
                raise Conflict('stale submission')
            if ws['source']:
                resolve(ws['source'])
            previous = ws['pending'].get(lane)
            if previous:
                data['jobs'][previous]['status'] = 'superseded'
            ws['order'] += 1
            job = uid()
            ws['pending'][lane] = job
            data['jobs'][job] = dict(id=job, workspace=workspace, session=data['session'],
                context=context, revision=revision, order=ws['order'], lane=lane, source=ws['source'],
                metadata=metadata, configuration=frozen, draft_hash=identity(ws['draft']), status='running', result=None)
            return job
        return self.file.update(submit)

    def stop(self, job, status='cancelled'):
        if status not in ('failed', 'cancelled'):
            raise ValueError(status)
        def stop(data):
            row = data['jobs'][job]
            pending = data['workspaces'][row['workspace']]['pending']
            if pending.get(row['lane']) == job:
                pending.pop(row['lane'])
                row['status'] = status
                return True
            return False
        return self.file.update(stop)

    def publish(self, job, payload, paths, validate, apply=None):
        if not paths and payload is None:
            raise ValueError('empty output')
        files = {}
        for name, path in paths.items():
            _, files[name] = self.manager.recovery.retain(path, validate)
        result = uid()
        def commit(data):
            row = data['jobs'][job]
            ws = data['workspaces'][row['workspace']]
            lane = row['lane']
            data['results'][result] = dict(id=result, files=files, payload=payload, job=job)
            if row['result'] is not None:
                raise Conflict('already finished')
            row['result'] = result
            if (row['status'] != 'running' or ws['pending'].get(lane) != job or
                    row['session'] != data['session'] or row['context'] != ws['context'] or
                    row['revision'] != ws['revision'] or row['draft_hash'] != identity(ws['draft'])):
                return None
            ws['pending'].pop(lane)
            if ws['source']:
                try:
                    resolve(ws['source'])
                except (Conflict, OSError, ValueError, ProjectError):
                    row['status'] = 'superseded'
                    return None
            if apply:
                apply(ws, row, data['results'][result])
            row['status'] = 'completed'
            ws['accepted'][lane] = result
            return result
        return self.file.update(commit)
