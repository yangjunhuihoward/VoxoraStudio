import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from worker_install import cached_fetch


class QuickInstallCache(unittest.TestCase):
    def test_retry_reuses_only_verified_artifacts(self):
        content = b"verified runtime"
        digest = hashlib.sha256(content).hexdigest()
        pin = ("https://example.invalid/runtime.zip", len(content), digest)

        def download(entry, folder, check, progress):
            result = folder / "runtime.zip"
            result.write_bytes(content)
            progress(len(content))
            return result

        with TemporaryDirectory() as temporary:
            base = Path(temporary)
            cache = base / "cache"
            cache.mkdir()
            for index in range(2):
                stage = base / str(index)
                stage.mkdir()
                with patch("worker_install.fetch", side_effect=download) as fetch:
                    received = []
                    result = cached_fetch(pin, stage, cache, lambda: None, received.append)
                    self.assertEqual(result.read_bytes(), content)
                    self.assertEqual(fetch.call_count, 1 - index)
                    self.assertEqual(sum(received), len(content) if index == 0 else 0)

            (cache / digest).write_bytes(b"bad")
            with patch("worker_install.fetch") as fetch, self.assertRaises(ValueError):
                cached_fetch(pin, stage, cache, lambda: None, lambda _: None)
            fetch.assert_not_called()
            self.assertFalse((cache / digest).exists())
