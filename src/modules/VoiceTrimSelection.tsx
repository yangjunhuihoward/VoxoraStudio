import { useEffect, useRef, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { Translate } from '../ui';

export type TrimRange = { start: number; end: number };
export const wholeReference = (duration: number): TrimRange => ({ start: 0, end: duration });
const minSelection = 0.10;
type Part = 'start' | 'end' | 'selection';

export function VoiceTrimSelection({ duration, range, change, tr }: {
  duration: number; range: TrimRange; change: (range: TrimRange) => void; tr: Translate;
}) {
  const overlay = useRef<HTMLDivElement>(null);
  const endDrag = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => endDrag.current?.(), []);
  const minimum = Math.min(minSelection, duration);

  function move(part: Part, initial: TrimRange, delta: number) {
    if (part === 'start') change({ ...initial, start: Math.max(0, Math.min(initial.end - minimum, initial.start + delta)) });
    else if (part === 'end') change({ ...initial, end: Math.min(duration, Math.max(initial.start + minimum, initial.end + delta)) });
    else {
      const length = initial.end - initial.start;
      const start = Math.max(0, Math.min(duration - length, initial.start + delta));
      change({ start, end: start + length });
    }
  }
  function begin(event: ReactPointerEvent<HTMLElement>, part: Part) {
    if (event.button !== 0 || !overlay.current) return;
    const { width } = overlay.current.getBoundingClientRect();
    if (!width) return;
    event.stopPropagation();
    endDrag.current?.();
    const { clientX: origin, pointerId } = event;
    function track(pointer: PointerEvent) {
      if (pointer.pointerId === pointerId) move(part, range, (pointer.clientX - origin) * duration / width);
    }
    function finish(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return;
      if (pointer.type === 'pointerup') track(pointer);
      cleanup();
    }
    function cleanup() {
      window.removeEventListener('pointermove', track);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', cleanup);
      endDrag.current = undefined;
    }
    window.addEventListener('pointermove', track);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', cleanup);
    endDrag.current = cleanup;
  }
  function key(event: KeyboardEvent<HTMLElement>, part: Part) {
    const step = event.shiftKey ? 1 : .05;
    const delta = { ArrowLeft: -step, ArrowRight: step, Home: -duration, End: duration }[event.key];
    if (delta === undefined) return;
    event.preventDefault();
    move(part, range, delta);
  }
  return <div className="voice-trim-overlay" ref={overlay}>
    <div className="voice-trim-selection" role="group" aria-label={tr('Trim selection', '裁剪选区')}
      style={{ left: `${100 * range.start / duration}%`, right: `${100 * (duration - range.end) / duration}%` }}
      onPointerDown={event => begin(event, 'selection')}>
      <button type="button" className="voice-trim-move" aria-label={tr('Move selection', '移动选区')}
        onKeyDown={event => key(event, 'selection')} />
      {(['start', 'end'] as const).map(edge => <button key={edge} type="button" role="slider"
        className={`voice-trim-handle ${edge}`}
        aria-label={edge === 'start' ? tr('Trim start', '裁剪起点') : tr('Trim end', '裁剪终点')}
        aria-valuenow={range[edge]} aria-valuemin={edge === 'start' ? 0 : range.start + minimum}
        aria-valuemax={edge === 'start' ? range.end - minimum : duration}
        onPointerDown={event => begin(event, edge)} onKeyDown={event => key(event, edge)} />)}
    </div>
  </div>;
}
