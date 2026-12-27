import type { Segment, Transcript } from './projectClient';
import { formatTime, writeCues, type SubtitleFormat } from './timedText';

import { timedVideoSegments } from './videoTiming';

export const videoDocument = (item?: Transcript) => item?.document_text ?? item?.segments.map(segment => segment.text).join('\n') ?? '';

export function videoSubtitles(segments: Segment[], format: SubtitleFormat, duration?: number) {
  if (!timedVideoSegments(segments, duration)) return null;
  return writeCues(segments.map(segment => ({
    id: segment.id, start: formatTime(segment.start_ms!, format), end: formatTime(segment.end_ms!, format),
    text: segment.text, translation: '',
  })), format, false);
}
