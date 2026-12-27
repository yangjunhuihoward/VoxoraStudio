export type Cue = {
  id: string;
  start: string;
  end: string;
  text: string;
  translation: string;
  input_revision_id?: string | null;
  input_segment_id?: string | null;
};

export type SubtitleFormat = 'SRT' | 'VTT' | 'ASS';
export function newCue(data: Partial<Omit<Cue, 'id'>> = {}): Cue {
  return { id: crypto.randomUUID(), start: '', end: '', text: '', translation: '', ...data };
}

export function timeInMilliseconds(input: string) {
  const match = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)[.,](\d{3})$/.exec(input.trim());
  if (!match) return null;
  const [, hours, minutes, seconds, milliseconds] = match;
  const result = ((Number(hours ?? 0) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 + Number(milliseconds);
  return Number.isSafeInteger(result) ? result : null;
}

export function formatTime(ms: number, format: SubtitleFormat) {
  const hours = Math.floor(ms / 3600000);
  const minutes = String(Math.floor(ms / 60000) % 60).padStart(2, '0');
  const seconds = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
  const fraction = String(ms % 1000).padStart(3, '0');
  if (format === 'ASS') return `${hours}:${minutes}:${seconds}.${fraction.slice(0, 2)}`;
  return `${String(hours).padStart(2, '0')}:${minutes}:${seconds}${format === 'SRT' ? ',' : '.'}${fraction}`;
}

export function readCues(content: string, plainText: boolean): Cue[] | null {
  const text = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!text) return null;
  if (plainText) return text.split('\n').map(line => line.trim()).filter(Boolean).map(line => newCue({ text: line }));
  const webVtt = /^WEBVTT(?:\s|$)/.test(text);
  const cues: Cue[] = [];
  for (const block of text.split(/\n[ \t]*\n/)) {
    const lines = block.split('\n');
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)(?:[ \t]|$)/.test(lines[0])) continue;
    const index = lines[0].includes('-->') ? 0 : 1;
    const timing = /^\s*(\S+)\s+-->\s+(\S+)(?:\s|$)/.exec(lines[index] ?? '');
    if (!timing) return null;
    const start = timeInMilliseconds(timing[1]);
    const end = timeInMilliseconds(timing[2]);
    const caption = lines.slice(index + 1).join('\n').trim();
    if (start === null || end === null || start >= end || !caption) return null;
    const literal = webVtt ? caption.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : caption;
    cues.push(newCue({ start: formatTime(start, 'VTT'), end: formatTime(end, 'VTT'), text: literal }));
  }
  return cues.length ? cues : null;
}

const assHeader = `[Script Info]
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 720

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Segoe UI,36,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,1,2,30,30,24,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

export function writeCues(cues: Cue[], format: SubtitleFormat, bilingual: boolean): string | null {
  if (!cues.length) return null;
  const entries: string[] = [];
  for (const [index, cue] of cues.entries()) {
    const start = timeInMilliseconds(cue.start);
    const end = timeInMilliseconds(cue.end);
    const text = [cue.text.trim(), bilingual ? cue.translation.trim() : ''].filter(Boolean).join('\n').replace(/\r\n?/g, '\n');
    if (start === null || end === null || start >= end || !text) return null;
    if (format === 'ASS' && Math.floor(start / 10) >= Math.floor(end / 10)) return null;
    const from = formatTime(start, format);
    const to = formatTime(end, format);
    if (format === 'ASS') {
      const subtitle = text.replace(/\\/g, '＼').replace(/[{}]/g, character => character === '{' ? '｛' : '｝').replace(/\n/g, '\\N');
      entries.push(`Dialogue: 0,${from},${to},Default,,0,0,0,,${subtitle}`);
    } else {
      const subtitle = text.split('\n').filter(line => line.trim()).join('\n');
      const rendered = format === 'VTT'
        ? subtitle.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        : subtitle;
      entries.push(`${format === 'SRT' ? `${index + 1}\n` : ''}${from} --> ${to}\n${rendered}`);
    }
  }
  const header = { SRT: '', VTT: 'WEBVTT\n\n', ASS: assHeader }[format];
  return header + entries.join(format === 'ASS' ? '\n' : '\n\n') + '\n';
}
