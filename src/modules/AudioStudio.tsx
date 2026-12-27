import { useEffect, useState } from 'react';
import { Button, Switch } from '@fluentui/react-components';
import { EngineConfiguration, useEngineFeatures } from '../engineConfiguration';
import { useProject } from '../project';
import { ProjectMediaActions } from './LibraryWorkspaces';
import { FilePicker, NumberField, Panel, SelectField, type Translate } from '../ui';
import {
  AdvancedSettings, AudioWaveform, FileInformation, HorizontalSettings,
  MediaPreviewPanel, PanelGrid, ProcessingActions, TimelinePanel, useTransport,
} from '../workspace';

const speeds = ['0.5x', '0.75x', '1.0x', '1.25x', '1.5x', '2.0x'];

export function AudioStudio({ tr }: { tr: Translate }) {
  const { media: file, importMedia, generatedAudio, native } = useProject();
  const [speed, setSpeed] = useState('1.0x');
  const [output, setOutput] = useState({ speed: '1.0x', sampleRate: '48 kHz', channels: 'source', format: 'WAV' });
  const transport = useTransport();
  const features = useEngineFeatures('audio', 'denoise');

  useEffect(() => {
    if (!transport.player) return;
    const rate = Number.parseFloat(speed);
    transport.player.defaultPlaybackRate = rate;
    transport.player.playbackRate = rate;
  }, [transport.player, speed]);

  return <>
    <PanelGrid layout="media">
      <Panel title={tr('Source media', '源媒体')}>
        <div className="module-stack">
          {file && <FileInformation file={file} duration={transport.duration} tr={tr} />}
          <HorizontalSettings><SelectField label={tr('Preview speed', '预览速度')} value={speed} options={speeds} onChange={setSpeed} /></HorizontalSettings>
        </div>
      </Panel>
      <MediaPreviewPanel title={tr('Playback preview', '播放预览')} file={file} transport={transport} tr={tr} compact
        actions={native.demo ? <FilePicker label={tr('Choose audio or video', '选择音频或视频')} accept="audio/*,video/*"
          onFile={importMedia} /> : <ProjectMediaActions tr={tr} />} />
    </PanelGrid>
    <TimelinePanel title={tr('Audio waveform', '音频波形')} transport={transport} tr={tr}>
      <AudioWaveform label={tr('Original audio', '原始音频')} file={file} tr={tr} />
      <AudioWaveform label={tr('Processed audio', '处理后的音频')} file={generatedAudio.processed ?? null} tr={tr}
        variant="output" empty={tr('No processed audio.', '尚无处理后的音频。')} />
    </TimelinePanel>
    <Panel title={tr('Audio processing', '音频处理')}>
      <div className="module-stack">
        <ProcessingActions notice={tr('Standard extraction, conversion and export require the FFmpeg media service. AI operations require compatible models.', '常规提取、转换和导出需要 FFmpeg 媒体服务。AI 操作需要兼容模型。')}>
          <Button disabled>{tr('Extract Audio', '提取音频')}</Button>
          <Button appearance="primary" disabled>{tr('Process Audio', '处理音频')}</Button>
          <Button disabled>{tr('Export Audio', '导出音频')}</Button>
        </ProcessingActions>
        <div className="workflow-stage">
          <h3>{tr('Standard media processing', '常规媒体处理')}</h3>
          <div className="action-row">
            <Switch label={tr('Volume normalization', '音量归一化')} disabled />
            <Switch label={tr('Detect silence', '检测静音')} disabled />
            <Switch label={tr('Silence removal', '移除静音')} disabled />
          </div>
          <small>{tr('For video, removing silence requires an explicit synchronized edit plan. The source timeline stays intact.', '视频移除静音时需要明确的同步编辑方案。源时间轴保持不变。')}</small>
        </div>
        <div className="workflow-stage">
          <h3>{tr('AI audio processing', 'AI 音频处理')}</h3>
          <div className="action-row">
            <Switch label={tr('Noise reduction', '降噪')} disabled />
            <Switch label={tr('Vocal and background separation', '人声与背景音分离')} disabled />
          </div>
        </div>
        <AdvancedSettings title={tr('Advanced audio settings', '高级音频设置')}>
          <EngineConfiguration tr={tr} scope="audio" operation="denoise" />
          <EngineConfiguration tr={tr} scope="audio" operation="separate" />
          <HorizontalSettings>
            <NumberField label={tr('Noise reduction strength (%)', '降噪强度（%）')} initial={50} min={0} max={100} disabled={!features.includes('denoise-strength')} />
            <NumberField label={tr('Volume gain (dB)', '增益（dB）')} initial={0} />
            <NumberField label={tr('Target loudness (LUFS)', '目标响度（LUFS）')} initial={-16} />
            <NumberField label={tr('Silence threshold (dB)', '静音阈值（dB）')} initial={-40} />
            <NumberField label={tr('Minimum silence duration (ms)', '最短静音时长（毫秒）')} initial={500} min={0} step={50} />
            <SelectField label={tr('Output speed', '输出速度')} value={output.speed} options={speeds} onChange={speed => setOutput({ ...output, speed })} />
            <SelectField label={tr('Sample rate', '采样率')} value={output.sampleRate} options={['44.1 kHz', '48 kHz', '96 kHz']} onChange={sampleRate => setOutput({ ...output, sampleRate })} />
            <SelectField label={tr('Audio channels', '音频声道')} value={output.channels} options={['source', 'mono', 'stereo']} onChange={channels => setOutput({ ...output, channels })}
              optionLabel={value => value === 'source' ? tr('Match source', '与源音频一致') : value === 'mono' ? tr('Mono', '单声道') : tr('Stereo', '立体声')} />
            <SelectField label={tr('Output format', '输出格式')} value={output.format} options={['WAV', 'FLAC', 'MP3']} onChange={format => setOutput({ ...output, format })} />
          </HorizontalSettings>
        </AdvancedSettings>
      </div>
    </Panel>
  </>;
}
