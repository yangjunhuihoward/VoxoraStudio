import base64
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from file_workspace import Recordings, Workspaces, resolve


class CaptureTypes(unittest.TestCase):
    def test_webm_types(self):
        with TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            for slot, mime in [('voice', 'audio/webm'), ('live:unified', 'video/webm')]:
                db = Workspaces(root)
                handle = db.activate(slot)['project']['id']
                recorder = Recordings(db, db.media)
                capture = recorder.begin(handle, mime)['id']
                recorder.append(handle, capture, 0, base64.b64encode(b'fixture').decode())
                self.assertEqual(recorder.finish(handle, capture)[0]['mime'], mime)
                reopened = Workspaces(root)
                self.assertEqual(reopened.activate(slot)['media'][0]['mime'], mime)
                row = reopened.media.get_row(reopened.file.read()[1], handle, capture)
                self.assertEqual(resolve(row['record']).read_bytes(), b'fixture')
