"""File-only timed text import and lossless A/V remux for MP4."""
import json
import re
from pathlib import Path

from database import ProjectError
from production_media import execute
from project_media import info

MAX = 2 * 1024 * 1024


def stamp(ticks):
    seconds, ms = divmod((ticks + 24) // 48, 1000)
    return f'{seconds//3600:02}:{seconds//60%60:02}:{seconds%60:02},{ms:03}'


def final_script(rows):
    blocks = []
    previous = 0
    for start, frames, text in rows:
        if start is None or not frames or start < previous or not text.strip():
            raise ProjectError('invalid_input', 422)
        previous = start + frames
        text = re.sub(r'\n\s*\n', '\n', text.strip().replace('\r',''))
        blocks.append(f'{len(blocks)+1}\n{stamp(start)} --> {stamp(previous)}\n{text}\n')
    return '\n'.join(blocks)


def streams(media, path, check):
    data = execute([media.ffprobe[0], '-v','error','-protocol_whitelist','file','-select_streams','s',
                    '-show_entries','stream=index,codec_name:stream_tags=language,title,handler_name',
                    '-of','json',path],check,timeout=20)
    return json.loads(data)['streams']


def sidecars(source):
    source = Path(source)
    pattern = re.compile(re.escape(source.stem)+r'(?:\.[a-z]{2,3}(?:-[a-z0-9]+)*)?\.srt$', re.I)
    try:
        paths = sorted(p for p in source.parent.iterdir() if pattern.fullmatch(p.name))
    except OSError:
        return
    for path in paths:
        try:
            if not 0 < info(path).st_size < MAX:
                continue
            raw = path.read_bytes()
            text = raw.decode('utf-16' if raw.startswith((b'\xff\xfe',b'\xfe\xff')) else 'utf-8-sig')
            if re.search(r'\d+:\d+:\d+[,._]\d+\s*-->\s*\d+:\d+:\d+',text):
                yield path.name,text
        except (ProjectError,OSError,UnicodeError):
            continue


def tracks(media, path, check):
    result = []
    for i, stream in enumerate(streams(media,path,check)):
        tags = stream.get('tags',{})
        try:
            data = execute([media.ffmpeg[0],'-nostdin','-v','error','-protocol_whitelist','file',
                            '-i',path,'-map',f'0:s:{i}','-f','srt','pipe:1'],check,timeout=30)
        except ProjectError as exc:
            if exc.code == 'cancelled':
                raise
            continue  # Bitmap tracks cannot be rendered by the text overlay.
        if data and len(data)<MAX:
            label = tags.get('title') or tags.get('handler_name') or stream['codec_name']
            result.append(dict(name=f"{i+1} · {tags.get('language','und')} · {label}",text=data.decode('utf-8-sig')))
    result.extend(dict(name=name,text=text) for name,text in sidecars(path))
    return result


def add_script(media, video, script, output, check):
    language = 'zho' if re.search(r'[\u3400-\u9fff]',script) else 'und'
    srt = output.with_suffix('.srt')
    srt.write_text(script,encoding='utf-8',newline='\n')
    media.render(['-copyts','-i',video,'-f','srt','-i',srt,'-map','0:v','-map','0:a',
                  '-map','1:s:0','-c','copy','-c:s','mov_text','-metadata:s:s:0',f'language={language}',
                  '-metadata:s:s:0','handler_name=Voxora narration','-disposition:s:0','default',
                  '-movflags','+faststart',output],check)
    if [s['codec_name'] for s in streams(media,output,check)] != ['mov_text']:
        raise ProjectError('output_unavailable',422)


def preserve(media, source, folder, check):
    # Audio conversion must preserve sample count and the source time origin.
    embedded = streams(media,source,check)
    inputs, mapping = [], ['-map','0:s?', '-c:s','mov_text']
    for i, stream in enumerate(embedded):
        if stream['codec_name']=='mov_text':
            mapping.extend([f'-c:s:{i}','copy'])
    for i,(name,text) in enumerate(sidecars(source)):
        file = folder / f'external-{i}.srt'
        file.write_text(text,encoding='utf-8')
        inputs.extend(['-f','srt','-i',file])
        mapping.extend(['-map',f'{i+2}:s:0',f'-metadata:s:s:{len(embedded)+i}',f'handler_name={name}'])
    return inputs,mapping,len(embedded)+len(inputs)//4
