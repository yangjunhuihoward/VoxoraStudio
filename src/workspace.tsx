import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Slider } from '@fluentui/react-components';
import { ChevronRight16Regular, Pause20Regular, Play20Regular } from '@fluentui/react-icons';
import type WaveSurfer from 'wavesurfer.js';
import { timeInMilliseconds, type Cue } from './timedText';
import { MediaPlayer, Panel, ProcessingNotice, type Translate } from './ui';
import { projectWaveform } from './projectClient';

export function WorkspaceHeader({ title, context }: { title: string; context?: string }) {
  return <div className="page-heading"><h1>{title}</h1>{context && <small>{context}</small>}</div>;
}

export function WorkspaceSplit({ editor, preview }: { editor: ReactNode; preview: ReactNode }) {
  return <PanelGrid layout="media">{editor}{preview}</PanelGrid>;
}

export function PanelGrid({ children, layout = 'equal' }: { children: ReactNode; layout?: 'media' | 'equal' }) {
  return <div className="panel-grid" data-layout={layout}>{children}</div>;
}

export function EditorViewport({ children, label }: { children: ReactNode; label: string }) {
  return <div className="editor-viewport" tabIndex={0} aria-label={label}>{children}</div>;
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="empty-state">{children}</p>;
}

export function HorizontalSettings({ children }: { children: ReactNode }) {
  return <div className="horizontal-settings">{children}</div>;
}

export function FieldPair({ children }: { children: ReactNode }) {
  return <div className="field-pair">{children}</div>;
}

export function AdvancedSettings({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="advanced-settings">
      <summary><ChevronRight16Regular aria-hidden="true" />{title}</summary>
      <div className="module-stack">{children}</div>
    </details>
  );
}

export function ProcessingActions({ children, notice }: { children: ReactNode; notice?: string }) {
  return <div className="processing-actions"><div className="action-row">{children}</div>{notice && <ProcessingNotice>{notice}</ProcessingNotice>}</div>;
}

export function useTransport() {
  const [player, attach] = useState<HTMLMediaElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);

  useEffect(() => {
    const update = () => {
      setDuration(player && Number.isFinite(player.duration) ? player.duration : 0);
      setPosition(player?.currentTime ?? 0);
      setPlaying(Boolean(player && !player.paused && !player.ended));
    };
    const events = ['loadedmetadata', 'durationchange', 'play', 'pause', 'ended', 'timeupdate', 'emptied'];
    events.forEach(event => player?.addEventListener(event, update));
    update();
    return () => events.forEach(event => player?.removeEventListener(event, update));
  }, [player]);

  return {
    attach, player, playing, duration, position,
    toggle: () => {
      if (player?.paused) void player.play().catch(() => {});
      else player?.pause();
    },
    seek: (time: number) => {
      if (player && duration) player.currentTime = Math.min(time, duration);
    },
  };
}

export type Transport = ReturnType<typeof useTransport>;

export function clockTime(seconds: number) {
  const value = Math.floor(Math.max(0, seconds));
  const minutes = String(Math.floor(value / 60) % 60).padStart(2, '0');
  const remainder = String(value % 60).padStart(2, '0');
  return value < 3600 ? `${minutes}:${remainder}` : `${Math.floor(value / 3600)}:${minutes}:${remainder}`;
}

export function MediaPreviewPanel({ title, file, tr, transport, actions, details, track, compact }: {
  title: string;
  file: import('./ui').MediaSource | null;
  tr: Translate;
  transport?: Transport;
  actions?: ReactNode;
  details?: ReactNode;
  track?: { url: string; language: string };
  compact?: boolean;
}) {
  const audio = file ? file.type.startsWith('audio/') : compact;
  return <Panel title={title} className="media-preview-panel">
    <div className="media-preview-stage" data-compact={Boolean(audio)}>
      <MediaPlayer file={file} tr={tr} mediaRef={transport?.attach} track={track} compact={compact} />
    </div>
    {(details || actions) && <div className="media-preview-footer">
      {details}
      {actions && <div className="action-row media-preview-actions">{actions}</div>}
    </div>}
  </Panel>;
}

export function FileInformation({ file, duration, tr }: { file: import('./ui').MediaSource; duration?: number; tr: Translate }) {
  const size = file.size >= 1048576 ? `${(file.size / 1048576).toFixed(1)} MB` : `${Math.ceil(file.size / 1024)} KB`;
  return <dl className="detail-list file-details">
    <dt>{tr('File', '文件')}</dt><dd>{file.name}</dd>
    <dt>{tr('Type', '类型')}</dt><dd>{file.type || tr('Unknown', '未知')}</dd>
    <dt>{tr('Size', '大小')}</dt><dd>{size}</dd>
    {duration ? <><dt>{tr('Duration', '时长')}</dt><dd>{clockTime(duration)}</dd></> : null}
  </dl>;
}

export function TimelinePanel({ title, tr, transport, children }: {
  title: string; tr: Translate; transport?: Transport; children: ReactNode;
}) {
  const enabled = Boolean(transport?.duration);
  return <Panel title={title}>
    <div className="timeline-tracks">{children}</div>
    {transport && <div className="timeline-transport">
      <Button
        appearance="subtle"
        icon={transport.playing ? <Pause20Regular /> : <Play20Regular />}
        aria-label={transport.playing ? tr('Pause', '暂停') : tr('Play', '播放')}
        disabled={!enabled}
        onClick={transport.toggle}
      />
      <small className="timestamp">{clockTime(transport.position)} / {clockTime(transport.duration)}</small>
      <Slider
        aria-label={tr('Playback position', '播放位置')}
        min={0} max={transport.duration || 1} step={0.01}
        value={Math.min(transport.position, transport.duration)} disabled={!enabled}
        onChange={(_, data) => transport.seek(data.value)}
      />
    </div>}
  </Panel>;
}

export function TimelineTrack({ label, children, empty, variant }: { label: string; children?: ReactNode; empty?: string; variant?: 'output' | 'background' }) {
  return <div className="timeline-track" data-variant={variant}>
    <span className="track-label">{label}</span>
    <div className="track-lane">{children ?? <small>{empty}</small>}</div>
  </div>;
}

const waveformLimit = 100 * 1024 * 1024;
const projectWaveformLimit = 8 * 1024 * 1024;

export function AudioWaveform({ file, label, tr, empty, variant }: {
  file: import('./ui').MediaSource | null; label: string; tr: Translate; empty?: string; variant?: 'background' | 'output';
}) {
  const host = useRef<HTMLDivElement>(null);
  const [result, setResult] = useState<{ file: NonNullable<typeof file>; ready: boolean }>();
  const withinLimit = Boolean(file && file.size <= (file instanceof Blob ? waveformLimit : projectWaveformLimit));

  useEffect(() => {
    if (!file || !withinLimit || !host.current) return;
    let wave: WaveSurfer | undefined;
    let active = true;
    void import('wavesurfer.js').then(async ({ default: renderer }) => {
      if (!active || !host.current) return;
      wave = renderer.create({
        container: host.current, height: 48, normalize: true, interact: false,
        waveColor: '#7593a9', progressColor: '#7593a9', cursorWidth: 0,
      });
      const blob = file instanceof Blob ? file : await projectWaveform(file.project, file.asset, file.type);
      if (!active) return;
      await wave.loadBlob(blob);
      if (active) setResult({ file, ready: true });
    }).catch(() => {
      if (active) setResult({ file, ready: false });
    });
    return () => {
      active = false;
      wave?.destroy();
    };
  }, [file, withinLimit]);

  const ready = withinLimit && result?.file === file && result?.ready;
  const status = !file
    ? empty ?? tr('Import media to see its waveform.', '导入媒体以查看波形。')
    : !withinLimit
      ? file instanceof Blob ? tr('Waveform unavailable for files over 100 MB. Playback is still available.', '超过 100 MB 的文件无法显示波形，仍可播放。')
        : tr('Waveform unavailable for project files over 8 MiB. Playback is still available.', '超过 8 MiB 的项目文件无法显示波形，仍可播放。')
      : result?.file !== file
        ? tr('Reading waveform…', '正在读取波形…')
        : tr('No decodable audio waveform found.', '未找到可解码的音频波形。');

  return <TimelineTrack label={label} variant={variant}>
    <div className="waveform-host" ref={host} data-ready={Boolean(ready)} aria-hidden="true" />
    {ready ? <span className="sr-only">{tr('Waveform from imported audio', '来自导入音频的波形')}</span> : <small>{status}</small>}
  </TimelineTrack>;
}

export function CueTrack({ cues, transport, tr }: { cues: Cue[]; transport: Transport; tr: Translate }) {
  const clips = cues.flatMap(cue => {
    const start = timeInMilliseconds(cue.start);
    const end = timeInMilliseconds(cue.end);
    return start !== null && end !== null && end > start ? [{ cue, start: start / 1000, end: end / 1000 }] : [];
  });
  const span = clips.reduce((limit, clip) => Math.max(limit, clip.end), transport.duration);
  return <TimelineTrack label={tr('Subtitle track', '字幕轨道')} empty={tr('Add a subtitle with start and end times.', '添加带有开始和结束时间的字幕。')}>
    {clips.length > 0 ? <div className="cue-track">
      {clips.map(({ cue, start, end }) => (
        <button
          key={cue.id}
          type="button"
          title={cue.text}
          aria-label={`${cue.start} · ${cue.text}`}
          disabled={!transport.duration || start > transport.duration}
          style={{ left: `${start / span * 100}%`, width: `${(end - start) / span * 100}%` }}
          onClick={() => transport.seek(start)}
        />
      ))}
    </div> : undefined}
  </TimelineTrack>;
}
