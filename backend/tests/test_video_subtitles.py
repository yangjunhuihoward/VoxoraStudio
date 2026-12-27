import subprocess
import tempfile
import unittest
from pathlib import Path

from production_media import MediaTools
from video_subtitles import add_script, final_script, preserve, streams, tracks


class SubtitleRoundTrip(unittest.TestCase):
    def test_final_timeline_and_multiple_languages(self):
        media = MediaTools()
        if not media.ready:
            self.skipTest('FFmpeg required')

        def check():
            pass

        def hashes(path):
            return subprocess.check_output([media.ffmpeg[0], '-v', 'error', '-i', path,
                '-map', '0:v', '-map', '0:a', '-c', 'copy', '-f', 'streamhash', '-'])

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'original.mp4'
            media.render(['-f', 'lavfi', '-i', 'color=blue:s=160x90:d=3',
                          '-f', 'lavfi', '-i', 'sine=duration=3', source], check)
            embedded = root / 'embedded.mp4'
            script = final_script([(6001, 36000, '中文 DNS 服务器'), (72000, 24000, 'English café')])
            self.assertIn('00:00:00,125 --> 00:00:00,875', script)
            add_script(media, source, script, embedded, check)
            self.assertEqual(hashes(source), hashes(embedded))
            saved = embedded.rename(root / 'saved.mp4')
            other = final_script([(0, 24000, '第二轨')])
            (root / 'saved.zh-CN.srt').write_text(other, encoding='utf-16')
            (root / 'saved-old.srt').write_text(other, encoding='utf-8')
            inputs, mapping, count = preserve(media, saved, root, check)
            self.assertEqual(count, 2)
            converted = root / 'converted.mp4'
            media.render(['-copyts', '-i', saved, '-i', source, *inputs, '-map', '0:v',
                          '-map', '1:a', '-c', 'copy', *mapping, converted], check)
            self.assertEqual([t['codec_name'] for t in streams(media, converted, check)], ['mov_text']*2)
            for path in (saved, converted):
                self.assertEqual([t['text'].replace('\r','').strip() for t in tracks(media, path, check)],
                                 [script.strip(), other.strip()])
