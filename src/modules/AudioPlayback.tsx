import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button, Field, Slider } from '@fluentui/react-components';
import { Pause20Regular, Play20Regular } from '@fluentui/react-icons';
import type WaveSurfer from 'wavesurfer.js';
import type { ReferenceAudio } from '../projectClient';
import type { Translate } from '../ui';
import { clockTime, useTransport } from '../workspace';
import { VoiceTrimSelection, type TrimRange } from './VoiceTrimSelection';

const seekStep = 0.01;

export function AudioPlayback({ tr, visible, url, audio, label, seekLabel, className, compact = false, hideVolume = false, action, trim }: {
  tr: Translate; visible: boolean; url: string; audio?: ReferenceAudio; label: string; seekLabel: string; className?: string;
  compact?: boolean; hideVolume?: boolean; action?: ReactNode;
  trim?: { range: TrimRange; change: (range: TrimRange) => void };
}) {
  const host = useRef<HTMLDivElement>(null);
  const { player, attach, playing, position, duration } = useTransport();
  const [volume, setVolume] = useState(1);
  const [drawn, setDrawn] = useState(false);
  const [playbackError, setPlaybackError] = useState(false);
  const [zoom, setZoom] = useState(1);
  const viewport = useRef<HTMLDivElement>(null);
  const previewEnd = useRef<number | undefined>(undefined);
  const hasTrim = Boolean(trim);
  const length = audio?.duration ?? duration;
  useEffect(() => {
    if (!visible) player?.pause();
  }, [player, visible]);
  useEffect(() => { if (player) player.volume = volume; }, [player, volume]);
  useEffect(() => {
    setDrawn(false);
    setPlaybackError(false);
    if (!visible || !player || !host.current || (!audio && !url.startsWith('blob:'))) return;
    let active = true;
    let wave: WaveSurfer | undefined;
    void import('wavesurfer.js').then(({ default: renderer }) => {
      if (!active || !host.current) return;
      wave = renderer.create({
        container: host.current, media: player, url, height: 80, waveColor: '#7593a9', progressColor: '#0067c0',
        cursorWidth: 1, interact: compact, dragToSeek: compact,
        ...(audio ? { peaks: [audio.peaks], duration: audio.duration } : {}),
      });
      wave.on('ready', () => { if (active) setDrawn(true); });
      wave.on('error', () => { if (active) setPlaybackError(true); });
    }).catch(() => { if (active) setPlaybackError(true); });
    return () => { active = false; wave?.destroy(); };
  }, [audio, compact, player, url, visible, hasTrim]);

  useEffect(() => {
    if (!player || !hasTrim) return;
    let frame = 0;
    function poll() {
      if (!player) return;
      if (previewEnd.current !== undefined && player.currentTime >= previewEnd.current) {
        player.pause();
        player.currentTime = previewEnd.current;
        previewEnd.current = undefined;
      }
      if (!player.paused) frame = requestAnimationFrame(poll);
    }
    function begin() { cancelAnimationFrame(frame); poll(); }
    player.addEventListener('playing', begin);
    return () => { player.removeEventListener('playing', begin); cancelAnimationFrame(frame); };
  }, [player, hasTrim]);

  function toggle() {
    previewEnd.current = undefined;
    if (player?.paused) void player.play().catch(() => setPlaybackError(true));
    else player?.pause();
  }

  function preview() {
    if (!player || !trim) return;
    previewEnd.current = trim.range.end;
    player.currentTime = trim.range.start;
    void player.play().catch(() => setPlaybackError(true));
  }

  function changeZoom(value: number) {
    const scroll = viewport.current;
    if (scroll && trim && length) {
      const center = (scroll.scrollLeft + scroll.clientWidth / 2) / Math.max(1, scroll.scrollWidth);
      requestAnimationFrame(() => {
        scroll.scrollLeft = center * scroll.scrollWidth - scroll.clientWidth / 2;
      });
    }
    setZoom(value);
  }

  function keyboardSeek(event: KeyboardEvent<HTMLDivElement>) {
    if (!player || !length) return;
    const positions: Record<string, number> = { Home: 0, End: length, ArrowLeft: position - 1, ArrowRight: position + 1,
      ArrowDown: position - 1, ArrowUp: position + 1 };
    const next = positions[event.key];
    if (next === undefined) return;
    event.preventDefault();
    player.currentTime = Math.min(length, Math.max(0, next));
  }
  const canSeek = compact && drawn && length > 0;
  const waveform = <div className={`waveform-host audio-playback-waveform ${className ?? ''}`} ref={host} data-ready={drawn}
      aria-hidden={canSeek ? undefined : true} role={canSeek ? 'slider' : undefined} tabIndex={canSeek ? 0 : undefined}
      aria-label={canSeek ? seekLabel : undefined} aria-valuemin={canSeek ? 0 : undefined}
      aria-valuemax={canSeek ? length : undefined} aria-valuenow={canSeek ? Math.min(position, length) : undefined}
      aria-valuetext={canSeek ? clockTime(position) + ' / ' + clockTime(length) : undefined}
      onKeyDown={canSeek ? keyboardSeek : undefined} />;
  return <>
    <audio ref={attach} src={url} preload="metadata" aria-label={label} onError={() => setPlaybackError(true)} />
    {trim ? <div className="voice-trim-viewport" ref={viewport}>
      <div className="voice-trim-wave" style={{ width: `${zoom * 100}%` }}>
        {waveform}
        {drawn && length > 0 && <VoiceTrimSelection duration={length} range={trim.range} change={trim.change} tr={tr} />}
      </div>
    </div> : waveform}
    <div className={compact ? 'file-text-playback-row' : 'voice-seek'}>
      <Button icon={playing ? <Pause20Regular /> : <Play20Regular />} onClick={toggle}>
        {playing ? tr('Pause', '暂停') : tr('Play', '播放')}</Button>
      {!compact && <Slider className="playback-seek" min={0} max={length || 1} step={seekStep}
        value={Math.min(position, length)} disabled={!length}
        aria-label={seekLabel} onChange={(_, { value }) => {
          // Keep an explicit End seek inside the media so WebView2 can seek back from it.
          if (player) player.currentTime = value >= length ? Math.max(0, length - seekStep) : value;
        }} />}
      <output>{clockTime(position)} / {clockTime(length)}</output>
      {action}
    </div>
    {trim && <div className="voice-trim-controls">
      <Button disabled={!length} onClick={preview}>{tr('Preview', '预览')}</Button>
      <Field label={tr('Zoom', '缩放')}>
        <Slider min={1} max={8} step={1} value={zoom} onChange={(_, data) => changeZoom(data.value)} />
      </Field>
    </div>}
    {!compact && !hideVolume && <Field label={tr('Volume', '音量')}><Slider min={0} max={100} value={volume * 100}
      onChange={(_, value) => setVolume(value.value / 100)} /></Field>}
    {playbackError && <p role="alert">{tr('The preview could not play this audio.', '预览无法播放此音频。')}</p>}
  </>;
}
