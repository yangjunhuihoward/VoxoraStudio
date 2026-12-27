"""Explicit, offline recovery from a closed copy. Never imported by the sidecar."""
import argparse
import hashlib
import json
from pathlib import Path
import sqlite3
from uuid import UUID

from file_state import Snapshot, atomic, encoded
from project_media import TYPES, fingerprint, info, selected
from storage import safe_child


def read_only(path):
    if not path.is_file() or any(path.parent.glob(path.name+'-*')):
        raise ValueError('Use a consistent, closed snapshot with no pending journal.')
    db = sqlite3.connect(path.resolve().as_uri()+'?mode=ro&immutable=1', uri=True)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA query_only=ON')
    db.execute('PRAGMA trusted_schema=OFF')
    if db.execute('PRAGMA quick_check').fetchone()[0]!='ok':
        db.close()
        raise ValueError('Damaged snapshot')
    return db


def recover(root, destination, *, media=False, profiles=None):
    destination.mkdir(exist_ok=False)
    db = read_only(root/'catalog.sqlite3')
    try:
        inventory = [dict(r) for r in db.execute("""SELECT a.id, a.name, a.project_id, a.removed_at,
            f.ownership, f.location, f.mime, f.digest, f.size FROM media_assets a
            JOIN media_files f ON a.file_id=f.id""")]
        portable = dict(db.execute('SELECT id,manifest FROM portable_voices'))
        for table in ('transcripts','transcript_revisions','transcript_segments','captures','saved_voices',
                      'run_outputs','exported_files','portable_voices'):
            rows = [dict(row) for row in db.execute('SELECT * FROM '+table)]
            atomic(destination/(table+'.json'),encoded(rows))
    finally:
        db.close()
    for entry in inventory:
        if not media or entry['ownership']!='managed':
            continue
        source = (root/entry['location']).resolve()
        if not source.is_relative_to(root.resolve()):
            raise ValueError('Path outside snapshot')
        ext = next((s for s,t in TYPES.items() if t==entry['mime']),'.media')
        output = destination/(str(UUID(entry['id']))+ext)
        if not source.is_file():
            entry['missing'] = True
            continue
        details = info(source)
        if details.st_size!=entry['size'] or fingerprint(source,details)!=entry['digest']:
            raise ValueError('Content mismatch')
        with output.open('xb') as stream:
            fingerprint(source,details,stream)
        entry['export'] = output.name
    atomic(destination/'inventory.json',encoded(inventory))
    stats = read_only(root/'voiceover-stats.sqlite3')
    try:
        samples = [list(r) for r in stats.execute('SELECT voice,audio,ratio,metrics FROM samples ORDER BY rowid')]
    finally:
        stats.close()
    Snapshot(destination,'voiceover-stats',list).update(lambda rows: rows.extend(samples),0)
    if profiles:
        for manifest in profiles.rglob('profile.json'):
            if not manifest.resolve().is_relative_to(profiles.resolve()):
                continue
            key = json.loads(manifest.read_bytes()).get('id')
            if key in portable:
                portable[key] = str(manifest.resolve())
    return len(inventory), len(samples), portable


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('snapshot', type=Path)
    parser.add_argument('destination', type=Path)
    parser.add_argument('--media',action='store_true')
    parser.add_argument('--profiles',type=Path)
    args = parser.parse_args()
    count, samples, profiles = recover(args.snapshot,args.destination,media=args.media,profiles=args.profiles)
    atomic(args.destination/'profile-locations.json',encoded(profiles))
    print(count,'media references,',samples,'samples,',len(profiles),'profile references')
