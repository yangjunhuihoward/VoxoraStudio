from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from file_state import Conflict, Settings, Cache
from file_sessions import SessionManager
from calibration import Samples


class Files(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.source = self.root / "source.wav"
        self.source.write_bytes(b"fixture")
        self.manager = SessionManager(self.root)
        self.ws = self.manager.open("audio", self.source)
        self.jobs = self.manager.jobs

    def submit(self):
        return self.jobs.submit("audio", "stt", self.ws['context'], 0, {"model":"a", "revision":"v1"})

    def finish(self, job):
        return self.jobs.publish(job, {"text":job}, {}, None)

    def test_cancel_and_late(self):
        first = self.submit()
        second = self.submit()
        accepted = self.finish(second)
        self.assertIsNone(self.finish(first))
        third = self.submit()
        self.jobs.stop(third)
        self.assertIsNone(self.finish(third))
        self.assertEqual(self.manager.accepted("audio", "stt", accepted)["payload"]["text"], second)

    def test_same_open_and_edit(self):
        first = self.submit()
        self.manager.edit('audio', self.ws['context'], 0, {'voice':'other', 'text':'unsaved'})
        self.assertIsNone(self.finish(first))
        with self.assertRaises(Conflict):
            self.submit()
        current = self.manager.open("audio", self.source)
        self.assertNotEqual(current["context"], self.ws["context"])
        self.assertEqual(current['accepted'], {})
        self.assertEqual(self.manager.file.read()[1]['history'][0]['state']['draft']['text'], 'unsaved')

    def test_change(self):
        first = self.submit()
        self.source.write_bytes(b'replace')
        self.assertIsNone(self.finish(first))

    def test_reopen(self):
        job = self.submit()
        self.manager.view('audio',self.ws['context'], position=7)
        self.manager.activate('video')
        data = SessionManager(self.root).file.read()[1]
        self.assertEqual(data['jobs'][job]['status'], 'interrupted')
        self.assertEqual(data['current'], 'video')
        self.assertEqual(data['workspaces']['audio']['view']['position'], 7)

    def test_full_disk(self):
        prior = self.manager.file.read()
        with patch('file_state.os.replace', side_effect=OSError("disk full")), self.assertRaises(OSError):
            self.submit()
        self.assertEqual(self.manager.file.read(), prior)
        self.submit()
        self.manager.file.path.write_bytes(b'{')
        self.assertEqual(self.manager.file.read(), prior)

    def test_recovery(self):
        job = self.submit()
        result = self.jobs.publish(job, {}, {'main':self.source}, lambda p: self.assertEqual(p.read_bytes(), b'fixture'))
        data = self.manager.accepted("audio", "stt", result)
        self.assertNotEqual(data['files']['main']['path'], str(self.source))
        self.assertEqual(self.source.read_bytes(), b'fixture')

    def test_settings_cache_and_calibration(self):
        settings = Settings(self.root)
        settings.remember('open-video',self.root)
        settings.remember('open-video',self.root/'missing')
        self.assertEqual(settings.directory('open-video'), self.root)
        cache = Cache(self.root/'cache')
        cache.put([1], 'c','m','v',{})
        self.assertIsNone(cache.get('c','m','other',{}))
        with Samples(self.root) as stats:
            stats.add('a','b',1.1,'{}')
        self.assertEqual(Samples(self.root).ratios('a'), [1.1])
        self.assertFalse(list(self.root.rglob('*.sqlite3')))
