import { useState } from 'react';
import { Button, Switch } from '@fluentui/react-components';
import { EngineConfiguration } from '../engineConfiguration';
import { useProject } from '../project';
import { newCue, writeCues, type SubtitleFormat } from '../timedText';
import { downloadFile, DraftChoice, FilePicker, languageCode, LanguageField, NumberField, Panel, SelectField, useObjectUrl, type Translate } from '../ui';
import { AdvancedSettings, CueTrack, HorizontalSettings, MediaPreviewPanel, ProcessingActions, TimelinePanel, useTransport, WorkspaceSplit } from '../workspace';
import { CueImport, TimedEditor } from './TimedEditor';

const formats = ['SRT', 'VTT', 'ASS'] as const;

export function Subtitles({ tr }: { tr: Translate }) {
  const project = useProject();
  const { subtitles: cues, setSubtitles: setCues, bilingualSubtitles: bilingual, setBilingualSubtitles: setBilingual } = project;
  const [localVideo, setVideo] = useState<File | null>(null);
  const video = localVideo ?? (project.media?.type.startsWith('video/') ? project.media : null);
  const [subtitleSource, setSubtitleSource] = useState('imported');
  const [localSource, setLocalSource] = useState('English');
  const [localTarget, setLocalTarget] = useState('Mandarin Chinese');
  const [localFormat, setLocalFormat] = useState<SubtitleFormat>('SRT');
  const settings = project.native.active?.draft.settings;
  const source = settings?.subtitle_source ?? localSource;
  const target = settings?.subtitle_target ?? localTarget;
  const format = settings?.subtitle_format ?? localFormat;
  const setSource = (value: string) => settings ? project.native.setSetting('subtitle_source', value) : setLocalSource(value);
  const setTarget = (value: string) => settings ? project.native.setSetting('subtitle_target', value) : setLocalTarget(value);
  const setFormat = (value: SubtitleFormat) => settings ? project.native.setSetting('subtitle_format', value) : setLocalFormat(value);
  const [preview, setPreview] = useState<Blob | null>(null);
  const [failed, setFailed] = useState(false);
  const previewUrl = useObjectUrl(preview);
  const transport = useTransport();
  const sources = {
    original: tr('Original', '原文'), polished: tr('Polished', '润色'), translated: tr('Translated', '译文'), imported: tr('Imported', '导入'),
  };
  const projectLines = subtitleSource === 'original' ? project.original
    : subtitleSource === 'polished' ? project.polished : subtitleSource === 'translated' ? project.translated : [];

  function serialize(output: SubtitleFormat) {
    const data = writeCues(cues, output, bilingual);
    setFailed(data === null);
    return data;
  }

  function exportSubtitles() {
    const data = serialize(format);
    if (data) downloadFile(`voxora-subtitles.${format.toLowerCase()}`, data, format === 'VTT' ? 'text/vtt' : 'text/plain');
  }

  function loadPreview() {
    const data = serialize('VTT');
    if (data) setPreview(new Blob([data], { type: 'text/vtt' }));
  }

  const error = tr('Each segment needs text and valid start and end times.', '每个片段都需要文本以及有效的开始和结束时间。');
  return <>
    <WorkspaceSplit
      editor={<Panel title={tr('Subtitle editor', '字幕编辑器')}>
        <div className="module-stack">
          <CueImport label={tr('Import SRT or VTT', '导入 SRT 或 VTT')} setCues={setCues} tr={tr} />
          <TimedEditor cues={cues} setCues={setCues} bilingual={bilingual} tr={tr} />
        </div>
      </Panel>}
      preview={<MediaPreviewPanel title={tr('Subtitle preview', '字幕预览')} file={video} transport={transport} tr={tr}
        track={previewUrl ? { url: previewUrl, language: languageCode(source) } : undefined} actions={<>
          <FilePicker label={tr('Choose video', '选择视频')} accept="video/*" fileName={video?.name} onFile={setVideo} />
          <Button disabled={!video || !cues.length} onClick={loadPreview}>{tr('Update subtitle preview', '更新字幕预览')}</Button>
        </>} />}
    />
    <TimelinePanel title={tr('Subtitle timeline', '字幕时间轴')} transport={transport} tr={tr}>
      <CueTrack cues={cues} transport={transport} tr={tr} />
    </TimelinePanel>
    <Panel title={tr('Subtitle processing and export', '字幕处理与导出')}>
      <div className="module-stack">
        <ProcessingActions notice={tr('Automatic generation and translation require AI services. Burning subtitles into video requires media rendering.', '自动生成和翻译需要 AI 服务。烧录字幕需要媒体渲染服务。')}>
          <Button appearance="primary" disabled={!cues.length} onClick={exportSubtitles}>{tr(`Export ${format}`, `导出 ${format}`)}</Button>
          <Button disabled>{tr('Generate subtitles automatically', '自动生成字幕')}</Button>
          <Button disabled>{tr('Translate subtitles', '翻译字幕')}</Button>
        </ProcessingActions>
        <HorizontalSettings>
          <SelectField label={tr('Subtitle source', '字幕来源')} value={subtitleSource} options={Object.keys(sources)} onChange={setSubtitleSource}
            optionLabel={value => sources[value as keyof typeof sources]} />
          <LanguageField label={tr('Subtitle language', '字幕语言')} value={source} onChange={setSource} tr={tr} />
          <LanguageField label={tr('Target language', '目标语言')} value={target} onChange={setTarget} tr={tr} />
          <SelectField label={tr('Subtitle output format', '字幕输出格式')} value={format} options={formats} onChange={value => setFormat(value as SubtitleFormat)} />
        </HorizontalSettings>
        {subtitleSource !== 'imported' && <div className="action-row">
          <Button disabled={!projectLines.some(line => line.trim())}
            onClick={() => {
              if (settings) project.appendTranscript('subtitles',
                subtitleSource === 'original' ? 'source' : subtitleSource === 'translated' ? 'translated' : 'polished',
              );
              else setCues(previous => [...previous, ...projectLines.filter(line => line.trim()).map(text => newCue({ text }))]);
            }}>
            {tr('Append project transcript', '追加项目转录')}
          </Button>
        </div>}
        <div className="action-row">
          <Switch checked={bilingual} label={tr('Bilingual subtitles', '双语字幕')} onChange={(_, data) => setBilingual(data.checked)} />
          <Switch disabled label={tr('Burn subtitles into video', '将字幕烧录到视频')} />
        </div>
        {failed && <p role="alert" className="form-error">{error}</p>}
        <AdvancedSettings title={tr('Subtitle engines and appearance', '字幕引擎与外观')}>
          <EngineConfiguration tr={tr} scope="subtitles" operation="stt" />
          <EngineConfiguration tr={tr} scope="subtitles" operation="translate" />
          <EngineConfiguration tr={tr} scope="subtitles" operation="align" />
          <small>{tr('Layout options are drafts for future rendering.', '版式选项供未来渲染使用。')}</small>
          <HorizontalSettings>
            <NumberField label={tr('Maximum characters per line', '每行最大字符数')} initial={42} min={1} />
            <NumberField label={tr('Maximum lines', '最大行数')} initial={2} min={1} />
            <DraftChoice label={tr('Font family', '字体')} tr={tr} options={{ segoe: ['Segoe UI', 'Segoe UI'], arial: ['Arial', 'Arial'] }} />
            <NumberField label={tr('Font size', '字号')} initial={36} min={8} />
            <DraftChoice label={tr('Font color', '字体颜色')} tr={tr} options={{ white: ['White', '白色'], yellow: ['Yellow', '黄色'], black: ['Black', '黑色'] }} />
            <DraftChoice label={tr('Background or outline', '背景或描边')} tr={tr} options={{ outline: ['Outline', '描边'], background: ['Background', '背景'] }} />
            <DraftChoice label={tr('Subtitle position', '字幕位置')} tr={tr} options={{ bottom: ['Bottom', '底部'], top: ['Top', '顶部'] }} />
          </HorizontalSettings>
        </AdvancedSettings>
      </div>
    </Panel>
  </>;
}
