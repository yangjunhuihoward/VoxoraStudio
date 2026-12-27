from types import SimpleNamespace as Row
import tempfile
import wave
from pathlib import Path
from uuid import uuid4
import unittest
from database import ProjectError
from dub_alignment import solve, GAP
from voiceover import timeline
from production import NarrationClip


def run(frames, locks=None, pauses=()):
    return solve([Row(start=i*48000,end=(i+1)*48000,fixed=(locks or {}).get(i))
                  for i in range(len(frames))],frames,len(frames)*48000,pauses)


class Scheduling(unittest.TestCase):
    def test_cluster(self):
        plan=run([[24000],[56000],[51000],[19000]])
        self.assertEqual(len(plan),4)
        self.assertLess(plan[1]['start'],48000)
        self.assertGreater(plan[3]['start'],144000)
        self.assertTrue(all(b['start']-a['end']>=GAP for a,b in zip(plan,plan[1:])))
        self.assertEqual(plan,run([[24000],[56000],[51000],[19000]]))

    def test_alternative_locks(self):
        self.assertFalse(run([[56000],[47000]]))
        self.assertFalse(run([[56000,29000],[47000]],{0:0}))
        self.assertEqual(run([[56000,29000],[47000]])[0]['choice'],1)
        self.assertEqual(run([[20000],[20000]],{1:55000})[1]['start'],55000)
        self.assertFalse(run([[20001],[20000]],pauses=[(20000,36000)]))
        self.assertFalse(run([[48001]]))

    def test_alternative_keeps_reference_pause(self):
        # The shorter replacement must not invent a larger protected pause on replay.
        cues=[Row(start=0,end=480000,fixed=None),Row(start=480000,end=960000,fixed=None),
              Row(start=960000,end=1440000,fixed=None)]
        cues[2].fixed=960000
        spans=[[518400],[450000,375000],[440000]]
        first=solve(cues,spans,1440000)
        self.assertEqual(len(first),3)
        self.assertEqual(first[1]['choice'],1)
        for cue,options in zip(cues,spans):
            cue.basis=options[0]
        again=solve(cues,[[p["end"]-p["start"]] for p in first],1440000)
        self.assertEqual([p['start'] for p in first],[p['start'] for p in again])

    def test_hour(self):
        plan=run([[39000]]*3600)
        self.assertTrue(all(p['start']==i*48000 for i,p in enumerate(plan)))
        self.assertEqual(len(plan),3600)

    def test_preview_and_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp)
            file=folder/'clip.wav'
            with wave.open(str(file),'wb') as f:
                f.setparams((1,3,48000,0,'NONE',''))
                f.writeframes(bytes([0,0,32])*4800)
            core=Row(source=lambda *args:file)
            clips=[NarrationClip(asset=uuid4(),start=i*50,end=i*50+50,ai_start=i*2400,ai_preview=True) for i in range(2)]
            def render():
                return timeline(core,None,clips,48000,folder,lambda:None).read_bytes()
            data=render()
            self.assertEqual(data[:3],bytes(3))
            self.assertNotEqual(data[9000:9003],bytes(3))
            for c in clips:
                c.ai_preview=False
            with self.assertRaises(ProjectError):
                render()
            clips[1].ai_start=12000
            self.assertEqual(len(render()),144000)
            clips[1].ai_start=47999
            with self.assertRaises(ProjectError):
                render()

class Adaptive(unittest.TestCase):
    def test_soft_clock_and_reservations(self):
        from dub_alignment import adaptive
        rows=[Row(start=x,end=x+48000,fixed=None) for x in (0,48000,96000)]
        plan=adaptive(rows,[[105000],[16000],[12000]],140000)
        self.assertEqual(len(plan),3)
        self.assertGreater(plan[1]['start']-48000,48000)
        self.assertLessEqual(plan[-1]['end'],140000)
        self.assertFalse(adaptive(rows,[[105000],[16000],[12000]],140000,[(40000,47000)]))
        self.assertFalse(adaptive(rows,[[105000],[16000],[12000]],130000))
        self.assertEqual(adaptive(rows,[[48000]]*3,144000)[-1]['end'],144000)
        rows[1].fixed=48000
        self.assertFalse(adaptive(rows,[[49000],[20000],[20000]],200000))

    def test_digital_padding_preserves_signal(self):
        from dub_alignment import padding, Alignment, align
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/"a.wav"
            with wave.open(str(path),"wb") as wav:
                wav.setparams((1,3,48000,0,'NONE',''))
                wav.writeframes(bytes(4800*3)+b'\x04\x03\x02'*24000+bytes(4800*3))
            self.assertEqual(padding(path),(75,75))
            request=Alignment(total=27000,adaptive=True,rows=[dict(start=0,end=27000,choices=[dict(asset=uuid4())])])
            plan=align(request,lambda _:path)
            self.assertEqual(plan[0]['end'],26400)
            self.assertEqual(plan[0]['lead'],75)

    def test_remeasured_tempo_and_cancellation(self):
        from production_media import MediaTools
        from voiceover import adjusted
        import subprocess
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory)
            path=folder/'source.wav'
            media=MediaTools()
            if not media.ready:
                self.skipTest('FFmpeg unavailable')
            subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','sine=duration=2:sample_rate=48000',
                            '-c:a','pcm_s24le',path],check=True)
            frames=adjusted(media,path,0,96000,1.1,folder/'measure.wav',lambda:None)
            self.assertTrue(84000<frames<95000)
            core=Row(media=media,source=lambda *_:path)
            clip=NarrationClip(asset=uuid4(),adaptive=True,ai_start=0,start=0,end=1000,
                               expected_frames=frames,tempo=1.1)
            self.assertEqual(timeline(core,None,[clip],frames,folder,lambda:None).stat().st_size,frames*3)
            def stop():
                raise InterruptedError()
            with self.assertRaises(InterruptedError):
                timeline(core,None,[clip],frames,folder,stop)
            self.assertTrue(path.exists())
