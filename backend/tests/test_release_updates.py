import io
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from file_production import cleared
from release_updates import SMALL, verify_tree
from release_kokoro import download_entries, download_kokoro
from production_media import MediaTools
from release_media_pair import DIRECTORY, inspect_pair
from database import ProjectError
from worker_install import fetch, provision


class ReleaseGate(unittest.TestCase):
    def test_exact_approval(self):
        self.assertTrue(cleared("faster-whisper", *SMALL))
        self.assertFalse(cleared("other", *SMALL))
        self.assertFalse(cleared("faster-whisper", SMALL[0], "other"))
        self.assertFalse(cleared("faster-whisper", "whisper-medium", SMALL[1]))

    def test_download_validation(self):
        for body in (b"x", b"xy", b"xyz"):
            with self.subTest(size=len(body)), TemporaryDirectory() as tmp:
                with patch("worker_install.build_opener") as opener:
                    opener.return_value.open.return_value = io.BytesIO(body)
                    with self.assertRaises(ValueError):
                        fetch(("https://example.invalid/weight", 2, "0"*64), Path(tmp), lambda: None)

    def test_kokoro_github_assets_preserve_logical_paths(self):
        definition = unittest.mock.Mock()
        definition.pinned_artifacts.return_value = (("voices/example.pt", 3, "a" * 64),)
        origin = "https://github.com/owner/assets/releases/download/fixed-v1"
        logical, entry = download_entries(definition, origin)[0]
        self.assertEqual(logical, "model/voices/example.pt")
        self.assertEqual(entry, (f"{origin}/model--voices--example.pt", 3, "a" * 64))
        _, direct = download_entries(definition, "https://example.com/version")[0]
        self.assertTrue(direct[0].endswith("/model/voices/example.pt"))
        with self.assertRaises(ValueError):
            download_entries(definition, "https://github.com/owner/assets/releases/latest")
        espeak = "https://github.com/owner/assets/releases/download/espeak-v1"
        split = dict(download_entries(definition, origin, espeak))
        self.assertNotIn("kokoro-ort1320-win-x64.zip", split)
        self.assertTrue(split["kokoro-espeak-win-x64-v2.zip"][0].startswith(espeak + "/"))
        self.assertTrue(split["espeak-1.52.0-ipa-v2-corresponding-source.zip"][0].startswith(espeak + "/"))
        self.assertTrue(any(name.startswith("upstream/") and entry[0].startswith("https://files.pythonhosted.org/")
                            for name, entry in split.items()))

        with TemporaryDirectory() as tmp:
            cache = Path(tmp) / "cache"
            updates = unittest.mock.Mock()
            from release_kokoro import KOKORO_KEY
            updates.catalog.local = {KOKORO_KEY: (None, definition)}

            def fetch(item, folder, *_):
                target = folder / item[0].rsplit("/", 1)[1]
                target.write_bytes(b"kit")
                return target

            def install(_, source, *_args, split):
                self.assertTrue(split)
                self.assertEqual((source / logical).read_bytes(), b"kit")
                self.assertFalse(any(source.rglob("model--*.pt")))
                self.assertFalse((source / "kokoro-ort1320-win-x64.zip").exists())

            with patch("release_kokoro.KOKORO_HTTPS_ORIGIN", origin), \
                    patch("release_kokoro.KOKORO_ESPEAK_HTTPS_ORIGIN", espeak), \
                    patch("release_kokoro.vc_runtime_ready", return_value=True), \
                    patch("release_kokoro.cached_fetch", side_effect=fetch), \
                    patch("release_kokoro.install_kokoro", side_effect=install) as installed:
                download_kokoro(updates, cache, lambda: None, lambda *_: None, 0)
            installed.assert_called_once()

    def test_kokoro_missing_system_prerequisite_downloads_only_pinned_redist(self):
        from release_kokoro import VC_REDIST, acquisition_entries

        with TemporaryDirectory() as tmp:
            work = Path(tmp)
            cache = work / "cache"
            cache.mkdir()
            origin = "https://github.com/owner/assets/releases/download/fixed-v1"

            def fetch(entry, folder, *_):
                self.assertEqual(entry, VC_REDIST)
                file = folder / "VC_redist.x64.exe"
                file.write_bytes(b"mock verified vendor bytes")
                return file

            with patch("release_kokoro.KOKORO_HTTPS_ORIGIN", origin), \
                    patch("release_kokoro.KOKORO_ESPEAK_HTTPS_ORIGIN", origin), \
                    patch("release_kokoro.vc_runtime_ready", return_value=False), \
                    patch("release_kokoro.cached_fetch", side_effect=fetch) as downloaded, \
                    patch("release_kokoro.install_kokoro") as install:
                self.assertEqual(acquisition_entries(None), (VC_REDIST,))
                with self.assertRaisesRegex(ProjectError, "runtime_missing"):
                    download_kokoro(None, cache, lambda: None, lambda *_: None, VC_REDIST[1])
            self.assertTrue((work / "kokoro-prerequisites/VC_redist.x64.exe").is_file())
            downloaded.assert_called_once()
            install.assert_not_called()

    def test_managed_media_does_not_execute_unverified_binary(self):
        with TemporaryDirectory() as tmp, patch("release_media_pair.verify_file",
                                               side_effect=ProjectError("invalid_model_package", 422)):
            with patch("production_media.execute") as execute:
                with self.assertRaises(ProjectError):
                    inspect_pair(Path(tmp), lambda: None)
                execute.assert_not_called()

    @unittest.skipUnless(__import__("os").name == "nt", "Windows managed media")
    def test_damaged_managed_media_does_not_fall_back_to_path(self):
        with TemporaryDirectory() as tmp, patch.object(MediaTools, "discover") as fallback:
            (Path(tmp) / DIRECTORY).mkdir()
            self.assertFalse(MediaTools(Path(tmp)).ready)
            fallback.assert_not_called()

    @unittest.skipUnless(__import__("os").name == "nt", "Windows rename semantics")
    def test_deepfilter_retries_only_locked_commit_and_preserves_destination(self):
        from release_deepfilter import publish_verified_path

        locked = PermissionError("Windows access denied")
        locked.winerror = 5
        source = unittest.mock.Mock()
        destination = Path("verified-model")
        source.rename.side_effect = [locked, destination]
        check = unittest.mock.Mock()
        with patch("file_state.sleep"):
            publish_verified_path(source, destination, check)
        self.assertEqual(check.call_count, 2)
        self.assertEqual(source.rename.call_args_list, [unittest.mock.call(destination)] * 2)

        source.rename.reset_mock(side_effect=True)
        source.rename.side_effect = locked
        with patch("file_state.sleep"), self.assertRaisesRegex(ProjectError, "model_runtime_files_locked"):
            publish_verified_path(source, destination, check)

    @unittest.skipUnless(__import__("os").name == "nt", "Windows long paths")
    def test_tree_verification_includes_long_windows_paths(self):
        import hashlib
        import shutil

        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            long_root = Path("\\\\?\\" + str(root))
            relative = Path("a" * 110, "b" * 110, "LICENSE.Apache-2.0")
            path = long_root / relative
            try:
                path.parent.mkdir(parents=True)
                content = b"license evidence"
                path.write_bytes(content)
                self.assertGreater(len(str(root / relative)), 260)
                tree = hashlib.sha256(relative.as_posix().encode() + b"\0"
                                      + hashlib.sha256(content).digest()).hexdigest()
                verify_tree(root, lambda: None, tree)
                path.write_bytes(b"unexpected data")
                with self.assertRaises(ProjectError):
                    verify_tree(root, lambda: None, tree)
            finally:
                shutil.rmtree(long_root)

    def test_preserve_existing_destination(self):
        with TemporaryDirectory() as tmp:
            marker = Path(tmp) / "keep"
            marker.write_text("original")
            with self.assertRaises(ValueError):
                provision(tmp, True, lambda: None)
            self.assertEqual(marker.read_text(), "original")
            with self.assertRaises(ProjectError):
                verify_tree(Path(tmp), lambda: None)

    @unittest.skipUnless(__import__("os").name == "nt", "Windows installer")
    def test_cancel_keeps_parent_empty(self):
        with TemporaryDirectory() as tmp:
            with patch("worker_install.prepare", side_effect=InterruptedError):
                with self.assertRaises(InterruptedError):
                    provision(Path(tmp) / "runtime", True, lambda: None)
            self.assertEqual(list(Path(tmp).iterdir()), [])
