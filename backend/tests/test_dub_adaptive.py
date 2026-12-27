import tempfile
import unittest
import subprocess
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4
from contextlib import closing

from dub_motion import block_motion, stable_frames, stretch_plan, shifted, candidates
from dub_planning import RATE as R, Forecast, forecast, store, observe, prior, key, features
from dub_alignment import Alignment, adaptive, measure
from production import NarrationClip
from production_media import MediaTools
from voiceover import assemble, presentation


class Adaptive(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.media=MediaTools()

    def budget(self,times,total,protected=(),estimated=False):
        return forecast(Forecast(total=total,voice_key='a',protected=protected,
                        windows=[dict(start=a,end=b,spoken='Hello.',text='Hello.',estimated=estimated)
                                 for a,b in times]),self.root)

    def test_reserve(self):
        for minutes in (5,15,30,60):
            end=minutes*60*R
            f=self.budget([(0,end)],end,estimated=True)
            self.assertEqual(f['usable'],0)
            self.assertLessEqual(f['target'],.08*end)
            self.assertEqual(f['additional'],f['target'])
        self.assertEqual(self.budget([(0,4*R),(3*R,6*R),(7*R,10*R)],10*R)['additional'],0)
        self.assertEqual(self.budget([(0,1),(2,3)],100)['usable'],1)
        self.assertEqual(self.budget([(R,3*R),(6*R,9*R)],10*R,[(3*R,5*R),(4*R,6*R)])['usable'],0)

    def test_margin(self):
        windows=[dict(start=i*9*R,end=i*9*R-30000+9*R,text='CPU',spoken='C P U',known=8*R) for i in range(96)]
        f=forecast(Forecast(total=921*R,voice_key='v',windows=windows),self.root)
        self.assertEqual(f['usable'],60*R)
        self.assertEqual(f['target'],round(59.865*R))
        self.assertEqual(f['additional'],0)
        self.assertEqual(f['speed'],100)

    def test_motion(self):
        a=bytearray(96*54)
        b=a.copy()
        a[1600]=255
        b[1602]=255
        self.assertEqual(block_motion(a,b),(255,2))
        for change in ('cursor','typing','transition','scroll','packet'):
            self.assertFalse(list(stable_frames((i*1600,(change,i//12)) for i in range(100))))
        self.assertEqual(list(stable_frames((i*2400,'slide') for i in range(41))),[(0,96000)])

    def fixture(self,source):
        path=self.root/'input.mp4'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i',source,'-c:v','libx264','-crf','0',path],check=True)
        return path

    def sound(self,duration,f=440):
        path=self.root/f'{f}.wav'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i',f'sine=f={f}:r=48000:d={duration}','-c:a','pcm_s24le',path],check=True)
        return path

    def test_learning(self):
        with closing(store(self.root)) as db:
            for i in range(9):
                path=self.sound(1.5,i+300)
                for _ in range(2):
                    observe(db,'model:voice:en',100,path,'test sentence')
            self.assertEqual(len(db.rows),9)
            self.assertGreater(prior(db,key('model:voice:en',100))[1],0)
            for v in ('other:voice:en','model:voice:zh','model:user:en'):
                self.assertEqual(prior(db,key(v,100)),(1,0))
            self.assertEqual(prior(db,key('model:voice:en',105)),(1,0))
            observe(db,'x',100,self.sound(4),'hi')
            self.assertEqual(len(db.rows),9)
        self.assertGreater(features('one nine two dot one six eight dot one dot two')[0],features('word')[0])

    def test_real_motion(self):
        path=self.fixture('testsrc2=s=320x180:r=25:d=4')
        self.assertFalse(candidates(self.media,path,self.root,[(0,4*R)],lambda:None))

    def test_small_motion_and_transitions(self):
        # 4x4 moving pointer or packet, scrolling grid, typing, slide transition.
        for label,graph in [
            ('pointer','color=white:s=640x360:r=20:d=2[bg];color=red:s=4x4:r=20:d=2[fg];[bg][fg]overlay=x=20+2*n:y=24'),
            ('scroll','color=white:s=320x180:r=20:d=2,drawgrid=w=30:h=15:t=1,scroll=v=0.01'),
            ('typing','color=white:s=320x180:r=20:d=2,drawbox=x=70:y=10:w=4:h=8:color=black:t=fill:enable=lt(mod(t\\,0.6)\\,0.3)'),
            ('transition','color=black:s=320x180:r=20:d=2,fade=t=in:d=2:color=white')]:
            with self.subTest(label=label):
                source=self.root/(label+'.mp4')
                subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i',graph,'-c:v','libx264','-crf','0',source],check=True)
                self.assertFalse(candidates(self.media,source,self.root,[(0,2*R)],lambda:None))

    def test_variable_frame_timing(self):
        source=self.root/'vfr.mp4'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i',
                        'color=white:s=320x180:r=25:d=5,drawgrid=w=40:h=30:t=2:c=blue',
                        '-vf',r"select=if(lt(t\,2)\,not(mod(n\,2))\,1)",'-fps_mode','vfr',
                        '-c:v','libx264','-crf','0',source],check=True)
        take=self.sound(5.25)
        core=SimpleNamespace(media=self.media,source=lambda p,a:take)
        clip=NarrationClip(asset=uuid4(),adaptive=True,ai_start=0,start=0,end=5000,expected_frames=measure(take))
        out=assemble(core,None,SimpleNamespace(narration=[clip],dub_holds=[(3*R,R//4)],volume=.85,normalize_mix=False),
                     self.root,lambda:None,source,5)
        self.assertEqual(round(presentation(self.media,out[0],lambda:None)*R),measure(take))

    def test_cancel_scan(self):
        path=self.fixture('color=white:s=160x90:r=10:d=2')
        def stop():
            raise InterruptedError
        with self.assertRaises(InterruptedError):
            candidates(self.media,path,self.root,[(0,2*R)],stop)

    def test_real_extension(self):
        path=self.fixture('color=c=white:s=320x180:r=25:d=4,drawgrid=w=40:h=30:t=2:c=blue')
        take=self.sound(4.4)
        req=Alignment(total=4*R,rows=[dict(start=0,end=4*R,choices=[dict(asset=uuid4())])],adaptive=True)
        core=SimpleNamespace(media=self.media,source=lambda p,a:take)
        plan=stretch_plan(req,[[measure(take)]],self.media,path,self.root,lambda:None)
        holds=plan[0]['holds']
        self.assertEqual(holds,stretch_plan(req,[[measure(take)]],self.media,path,self.root,lambda:None)[0]['holds'])
        self.assertFalse(adaptive(req.rows,[[measure(take)]],req.total))
        self.assertEqual(shifted(0,holds),0)
        clip=NarrationClip(asset=uuid4(),adaptive=True,ai_start=0,start=0,end=4000,expected_frames=measure(take))
        out=assemble(core,None,SimpleNamespace(narration=[clip],dub_holds=holds,volume=.85,normalize_mix=False),
                     self.root,lambda:None,path,4)
        self.assertEqual(round(presentation(self.media,out[0],lambda:None)*R),measure(out[1]))
        self.assertGreaterEqual(measure(out[1]),measure(take))
        self.assertLess(measure(out[1])-measure(take),481)
        self.assertFalse(stretch_plan(req.model_copy(update={'protected':[(0,4*R)]}),[[measure(take)]],self.media,path,self.root,lambda:None))
