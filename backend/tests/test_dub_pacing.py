import tempfile
import unittest
import wave
from pathlib import Path
from uuid import uuid4

from dub_alignment import Alignment, align
from dub_pacing import RATE, distribute, pace, quiet_edges


class PacingTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "fixture.wav"
        with wave.open(str(self.path), "wb") as wav:
            wav.setparams((1, 3, RATE, 0, "NONE", ""))
            wav.writeframes(bytes(14400) + b"\x00\x00\x10"*33600 + bytes(28800))

    def test_inherent_pauses_are_credited(self):
        self.assertEqual(quiet_edges(self.path), (4800, 9600))
        values = distribute([0, 24000], [14400, 0], ["phrase", "observe"], True, [False, True])
        self.assertEqual(values, [0, 24000])

    def test_protected_slack_and_reserve(self):
        rows = [dict(start=i*2*RATE, end=(i*2+1)*RATE, choices=[dict(asset=uuid4())],
                     estimated=True, pause="observe" if i==1 else "phrase") for i in range(7)]
        rows[3]["fixed"] = 6*RATE
        req = Alignment(rows=rows, adaptive=True, total=14*RATE, protected=[(9*RATE,10*RATE)])
        source = lambda _: self.path
        original = align(req, source)
        self.assertEqual(len(original), 7)
        req.reserve = [12000]*7
        self.assertEqual(original, align(req, source))
        paced = pace(req, original, source, [3*RATE])
        self.assertEqual(paced[3], original[3])
        for index, item in enumerate(paced):
            self.assertEqual(item["end"]-item["start"], RATE)
            self.assertTrue(item["end"]<=9*RATE or item["start"]>=10*RATE)
            if index:
                self.assertGreaterEqual(item["start"], paced[index-1]["end"])
        self.assertEqual(paced, pace(req, original, source, [3*RATE]))

    def test_conserve_slack(self):
        kinds = ["sentence", "topic", "paragraph", "observe"]
        pauses = distribute([48000]*4, [0]*4, kinds, True, [False]*4)
        self.assertAlmostEqual(sum(pauses), 192000)
        self.assertGreater(pauses[3], pauses[0])
        self.assertGreater(pauses[2], pauses[0])
