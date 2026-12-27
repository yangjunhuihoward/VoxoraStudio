import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from database import ProjectError
from file_production import FileProduction, FileServices
from registry import Registry
from release_policy import COMPONENTS, POLICY
from storage import Storage


class FinalReleaseCatalog(unittest.TestCase):
    def test_fresh_catalog_and_install_gates(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            storage = Storage(root, direct=True)
            registry = Registry.load(storage.paths["settings"])
            core = FileProduction(FileServices(root / "work"), storage, registry)
            try:
                rows = {row["id"]: row for row in core.status()["packages"]}
                self.assertEqual(len(COMPONENTS), 9)
                self.assertEqual(len(POLICY["excluded"]), 16)
                self.assertEqual(set(rows), {i for i, row in COMPONENTS.items() if row["category"] != "online"})
                self.assertFalse(set(rows).intersection(POLICY["excluded"]))
                self.assertNotIn("edge-tts", COMPONENTS)
                self.assertIn("edge-tts", POLICY["excluded"])
                self.assertNotIn("edge-tts", registry.engines)
                self.assertFalse(core.permits("edge-tts", "edge-tts", "7.4.2"))
                self.assertTrue(core.permits("silero-vad", "silero-vad", COMPONENTS["silero-vad"]["revision"]))
                self.assertFalse(core.permits("silero-vad", "silero-vad", "unreviewed"))
                self.assertCountEqual([m for m, row in rows.items() if row.get("online_acquisition") == "available"],
                                      ["whisper-small", "whisper-large-v3-turbo", "silero-vad", "kokoro-82m"])
                self.assertNotIn("whisper-large-v3-turbo",
                                 {step["model"] for step in core.status()["quick_install"]["steps"]})
                self.assertTrue({"silero-vad", "deepfilternet", "opencv-tracking", "pyscenedetect"} <= set(rows))
                self.assertFalse(any(row["ready"] for row in rows.values()))
                for model in POLICY["excluded"]:
                    with self.assertRaisesRegex(ProjectError, "unsupported_processing_model"):
                        core.start_model_maintenance(model, "historical", "acquire", approved=True)
                with self.assertRaisesRegex(ProjectError, "unsupported_processing_model"):
                    core.start_package_install(root / "unapproved.zip")
            finally:
                core.close()
