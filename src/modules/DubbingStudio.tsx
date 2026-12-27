import { useState, type SetStateAction } from 'react';
import { Button, Field, Switch, Textarea } from '@fluentui/react-components';
import { EngineConfiguration, useEngineFeatures } from '../engineConfiguration';
import { useProject } from '../project';
import { newCue, type Cue } from '../timedText';
import { FilePicker, MediaPlayer, NumberField, Panel, SelectField, translateLabel, type Translate } from '../ui';
import { VoiceSettings } from '../voiceConfiguration';
import {
  AdvancedSettings, AudioWaveform, HorizontalSettings, MediaPreviewPanel,
  ProcessingActions, TimelinePanel, useTransport, WorkspaceSplit,
} from '../workspace';
import { CueImport, TimedEditor } from './TimedEditor';

const synchronization = { timed: ['Script timestamps', '脚本时间戳'], manual: ['Manual offset', '手动偏移'], align: ['Engine alignment', '引擎对齐'] } as const;

export function DubbingStudio({ tr, sharedVoice }: { tr: Translate; sharedVoice?: boolean }) {
  const project = useProject();
  const [localVideo, setVideo] = useState<File | null>(null);
  const video = localVideo ?? (project.media?.type.startsWith('video/') ? project.media : null);
  const [localLanguage, setLocalLanguage] = useState('English');
  const [voice, setVoice] = useState<string>();
  const [localScript, setLocalScript] = useState('');
  const [localCues, setLocalCues] = useState<Cue[]>([]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [background, setBackground] = useState<File | null>(null);
  const [mix, setMix] = useState(false);
  const [syncMode, setSyncMode] = useState('timed');
  const [scriptSource, setScriptSource] = useState('manual');
  const draft = project.native.active?.draft;
  const language = draft?.settings.dubbing_language ?? localLanguage;
  const script = draft?.dubbing_script ?? localScript;
  const cues = draft?.dubbing ?? localCues;
  const setLanguage = (value: string) => draft ? project.native.setSetting('dubbing_language', value) : setLocalLanguage(value);
  const setScript = (value: string) => draft ? project.native.edit(previous => ({ ...previous, dubbing_script: value })) : setLocalScript(value);
  const setCues = (value: SetStateAction<Cue[]>) => draft ? project.setCues('dubbing', value) : setLocalCues(value);
  const scriptSources = {
    manual: tr('Manual or imported script', '手动或导入脚本'),
    polished: tr('Polished project transcript', '项目润色转录'),
    translated: tr('Translated project transcript', '项目翻译转录'),
  };
  const projectLines = scriptSource === 'polished' ? project.polished : scriptSource === 'translated' ? project.translated : [];
  const ttsFeatures = useEngineFeatures('dubbing', 'tts');
  const transport = useTransport();

  function addScript() {
    const text = script.trim();
    if (!text) return;
    setCues(previous => [...previous, newCue({ text })]);
    setScript('');
  }

  function selectCue(id: string, checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  return <>
    <WorkspaceSplit
      editor={<Panel title={tr('Dubbing script', '配音脚本')}>
        <div className="module-stack">
          <Field label={tr('Manual script input', '手动输入脚本')}>
            <Textarea value={script} resize="vertical" onChange={(_, data) => setScript(data.value)} />
          </Field>
          <div className="action-row">
            <Button disabled={!script.trim()} onClick={addScript}>{tr('Add to script editor', '添加到脚本编辑器')}</Button>
            <CueImport label={tr('Import script or subtitles', '导入脚本或字幕')} setCues={setCues} allowPlainText tr={tr} />
            <small>TXT · SRT · VTT</small>
          </div>
          <HorizontalSettings>
            <SelectField label={tr('Script source', '脚本来源')} value={scriptSource} options={Object.keys(scriptSources)} onChange={setScriptSource}
              optionLabel={value => scriptSources[value as keyof typeof scriptSources]} />
            {scriptSource !== 'manual' && <Button disabled={!projectLines.some(line => line.trim())}
              onClick={() => {
                if (draft) project.appendTranscript('dubbing', scriptSource === 'translated' ? 'translated' : 'polished');
                else setCues(previous => [...previous, ...projectLines.filter(line => line.trim()).map(text => newCue({ text }))]);
              }}>
              {tr('Append project script', '追加项目脚本')}
            </Button>}
          </HorizontalSettings>
          <TimedEditor cues={cues} setCues={setCues} selection={selected} onSelect={selectCue} tr={tr} />
        </div>
      </Panel>}
      preview={<MediaPreviewPanel title={tr('Video preview', '视频预览')} file={video} transport={transport} tr={tr}
        actions={<FilePicker label={tr('Choose video', '选择视频')} accept="video/*" fileName={video?.name} onFile={setVideo} />} />}
    />
    <TimelinePanel title={tr('Dubbing timeline', '配音时间轴')} transport={transport} tr={tr}>
      <AudioWaveform label={tr('Original audio', '原始音频')} file={video} tr={tr} />
      <AudioWaveform label={tr('Dubbed audio', '配音音轨')} file={project.generatedAudio.dubbed ?? null} tr={tr}
        variant="output" empty={tr('No dubbed segments.', '尚无配音片段。')} />
      <AudioWaveform label={tr('Background audio', '背景音频')} file={background} tr={tr} variant="background" empty={tr('Choose background audio in advanced settings.', '在高级设置中选择背景音频。')} />
    </TimelinePanel>
    <Panel title={tr('Dubbing settings', '配音设置')}>
      <div className="module-stack">
        <ProcessingActions notice={tr('Generating, synchronizing and previewing a dub require a connected engine.', '生成、同步和预览配音需要连接引擎。')}>
          <Button appearance="primary" disabled>{tr('Generate selected segments', '生成所选片段')}</Button>
          <Button disabled>{tr('Generate all segments', '生成全部片段')}</Button>
          <Button disabled>{tr('Regenerate segments', '重新生成片段')}</Button>
          <Button disabled>{tr('Synchronize audio', '同步音频')}</Button>
          <Button disabled>{tr('Preview dubbing', '预览配音')}</Button>
        </ProcessingActions>
        <VoiceSettings tr={tr} scope="dubbing" languageLabel={tr('Dubbing language', '配音语言')} language={language} onLanguage={setLanguage}
          voice={voice ?? project.voice} onVoice={setVoice} speed={false} showSelection={!sharedVoice} />
        <AdvancedSettings title={tr('Speech, synchronization and mixing', '语音、同步与混音')}>
          <HorizontalSettings>
            <NumberField label={tr('Speech speed (×)', '语速（倍）')} initial={1} min={0.5} max={2} step={0.1} disabled={!ttsFeatures.includes('speed')} />
            <NumberField label={tr('Voice volume (%)', '人声音量（%）')} initial={100} min={0} max={100} />
            <NumberField label={tr('Background volume (%)', '背景音量（%）')} initial={30} min={0} max={100} />
            <NumberField label={tr('Synchronization offset (ms)', '同步偏移（毫秒）')} initial={0} step={10} />
            <SelectField label={tr('Synchronization mode', '同步模式')} value={syncMode} options={Object.keys(synchronization)} onChange={setSyncMode}
              optionLabel={value => translateLabel(tr, synchronization[value as keyof typeof synchronization])} />
            <Switch label={tr('Duration fitting', '时长适配')} disabled={!ttsFeatures.includes('duration-fitting')} />
            <Switch label={tr('Preserve original background audio', '保留原始背景音频')} defaultChecked />
            <Switch label={tr('Mix background audio', '混合背景音频')} checked={mix} onChange={(_, data) => setMix(data.checked)} />
          </HorizontalSettings>
          {syncMode === 'align' && <EngineConfiguration tr={tr} scope="dubbing" operation="align" />}
          {mix && <FilePicker label={tr('Choose background audio', '选择背景音频')} accept="audio/*" fileName={background?.name} onFile={setBackground} />}
          {mix && background && <MediaPlayer file={background} tr={tr} />}
        </AdvancedSettings>
      </div>
    </Panel>
  </>;
}
