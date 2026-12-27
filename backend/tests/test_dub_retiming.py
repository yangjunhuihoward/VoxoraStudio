from dub_motion import shifted, unshift
import test_dub_adaptive as fixtures
from test_dub_adaptive import R,SimpleNamespace,Alignment,uuid4,subprocess,NarrationClip,assemble,presentation,measure
from dub_b2 import optimize, validate, mapped, words
from dub_alignment import align
import json,time
import unittest

class Retiming(unittest.TestCase):
    setUp=fixtures.Adaptive.setUp
    fixture=fixtures.Adaptive.fixture
    sound=fixtures.Adaptive.sound
    def test_mixed(self):
        edits=[(2*R,-R),(6*R,R//2)]
        self.assertEqual(shifted(2.5*R,edits),2*R)
        self.assertEqual(unshift(2*R,edits),3*R)
        for i in [0,1,3,4,5,6,7,3600]:
            self.assertEqual(unshift(shifted(i*R,edits),edits),i*R)
    def run_case(self,kind):
        start=time.perf_counter()
        src='color=white:s=480x270:r=25:d=12,drawgrid=w=40:h=30:t=2:c=blue'
        if kind=='motion':src='testsrc2=s=480x270:r=25:d=12'
        if kind=='typing':src+=r',drawbox=x=70:y=10:w=4:h=8:color=black:t=fill:enable=lt(mod(t\,0.6)\,0.3)'
        if kind=='pointer':src+='[bg];color=red:s=4x4:r=25:d=12[fg];[bg][fg]overlay=x=20+n:y=24'
        if kind=='vfr':
            path=self.root/'input.mp4'
            subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i',src,'-vf',r'select=not(eq(mod(n\,3)\,1))','-fps_mode','vfr','-c:v','libx264','-crf','0',path],check=True)
        else:path=self.fixture(src)
        take=self.sound(1)
        req=Alignment(total=12*R,rows=[dict(start=t*R,end=(11 if t else 9)*R,choices=[dict(asset=uuid4())],pause='sentence') for t in [0,9]],adaptive=True)
        srcfn=lambda _:take
        plan=align(req,srcfn)
        if kind=='mixed':
            plan[0]['holds']=[(10*R,R//2)]
        if kind=='protected':req.protected=[(R,9*R)]
        new=optimize(req,plan,self.media,path,self.root,srcfn,lambda:None)
        holds=new[0].get('holds',[])
        warp=new[0].get('warp',[])
        self.assertEqual(bool(warp),kind in ('static','vfr'))
        if warp:
            self.assertTrue(validate(warp,req.total))
            self.assertLess(mapped(warp,req.total),req.total)
        self.assertFalse(any(n<0 for t,n in holds))
        core=SimpleNamespace(media=self.media,source=lambda p,a:take)
        clips=[NarrationClip(asset=uuid4(),adaptive=True,ai_start=p['start'],start=i*9000,end=i*9000+2000,expected_frames=R) for i,p in enumerate(new)]
        out=assemble(core,None,SimpleNamespace(narration=clips,dub_warp=warp,dub_holds=holds,volume=.85,normalize_mix=False),self.root,lambda:None,path,12)
        self.assertEqual(round(presentation(self.media,out[0],lambda:None)*R),measure(out[1]))
        return dict(plan=new,duration=measure(out[1])/R,elapsed=time.perf_counter()-start)
    def test_static(self):self.run_case('static')
    def test_vfr(self):self.run_case('vfr')
    def test_edits(self):self.run_case('mixed')
    def test_guard(self):self.run_case('protected')
    def test_input_and_motion(self):
        for kind in ('typing','pointer','motion'):
            with self.subTest(kind=kind):
                case=Retiming()
                case.setUp()
                self.addCleanup(case.doCleanups)
                case.run_case(kind)

    def test_clock_limits(self):
        from dub_b2 import clock
        marks=clock(7*R,['wait','static','navigation','critical','observe','uncertain','low'],[1]*7,False)
        self.assertTrue(validate(marks,7*R))
        for i in (3,5,6):
            self.assertEqual(marks[i+1][1]-marks[i][1],R)
        self.assertFalse(validate([(0,0),(R,R//2)],R))

    def test_semantic_tokens(self):
        self.assertEqual(words('PC1 D N S google dot com I P version four'),
                         words('P C one DNS google.com IPv4'))
