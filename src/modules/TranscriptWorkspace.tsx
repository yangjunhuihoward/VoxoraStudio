import { useState } from 'react';
import { Button, Switch, Textarea } from '@fluentui/react-components';
import { EngineConfiguration, EngineParameters, useEngineFeatures } from '../engineConfiguration';
import { useProject } from '../project';
import { DraftChoice, FilePicker, languageLabel, LanguageField, Panel, type Translate } from '../ui';
import { TranscriptVoiceActions, VoiceParameters, VoiceSettings } from '../voiceConfiguration';
import { PersistentTranscript } from './PersistentTranscript';
import { ProjectMediaActions } from './LibraryWorkspaces';
import {
  AdvancedSettings, AudioWaveform, EditorViewport, HorizontalSettings, MediaPreviewPanel,
  ProcessingActions, TimelinePanel, useTransport, WorkspaceSplit,
} from '../workspace';

const styles = {
  natural: ['Natural', '自然'], professional: ['Professional', '专业'], conversational: ['Conversational', '口语化'],
  technical: ['Technical', '技术'], academic: ['Academic', '学术'], presentation: ['Presentation', '演讲'],
  concise: ['Concise', '简洁'],
} as const;

export type TranscriptPage = 'transcription' | 'polishing' | 'localization';

function TranscriptSettings({ page, tr }: { page: TranscriptPage; tr: Translate }) {
  const project = useProject();
  const [outputLanguage, setOutputLanguage] = useState(page === 'localization' ? 'target' : 'English');
  const [voice, setVoice] = useState<string>();
  const operation = page === 'transcription' ? 'stt' : page === 'localization' ? 'translate' : 'polish';
  const features = useEngineFeatures(page, operation);
  const ttsFeatures = useEngineFeatures(page, 'tts', 'voice-cloning');
  const localization = page === 'localization';
  const transcription = page === 'transcription';
  const textTitle = transcription ? tr('Transcription settings', '转录设置')
    : localization ? tr('Translation settings', '翻译设置') : tr('Text polishing settings', '文本润色设置');
  const processLabel = transcription ? tr('Transcribe media', '转录媒体')
    : localization ? tr('Translate Script', '翻译脚本') : tr('Polish Transcript', '润色转录文本');
  return <Panel title={tr('Processing settings', '处理设置')}>
    <div className="module-stack">
      <div className="workflow-stage" key={page}>
        <h3>{textTitle}</h3>
        {!transcription ? <ProcessingActions><Button appearance="primary" disabled>{processLabel}</Button></ProcessingActions> : null}
        <HorizontalSettings>
          {(transcription || localization) && <LanguageField label={tr('Source language', '源语言')} value={project.source} onChange={project.setSource} tr={tr}
            special={{ value: 'auto', label: tr('Auto Detect', '自动检测') }} />}
          {localization && <LanguageField label={tr('Target language', '目标语言')} value={project.target} onChange={project.setTarget} tr={tr} />}
          {localization && <DraftChoice label={tr('Translation style', '翻译风格')} tr={tr} options={{ natural: styles.natural, faithful: ['Faithful', '忠实'], conversational: styles.conversational }} />}
          {!transcription && !localization && <>
            <DraftChoice label={tr('Polishing style', '润色风格')} options={styles} tr={tr} />
            <DraftChoice label={tr('Polishing strength', '润色强度')} tr={tr} options={{ balanced: ['Balanced', '适中'], light: ['Light', '轻度'], strong: ['Strong', '深度'] }} />
            <DraftChoice label={tr('English variant', '英语变体')} tr={tr} options={{ us: ['US English', '美式英语'], uk: ['UK English', '英式英语'], international: ['International English', '国际英语'] }} />
          </>}
        </HorizontalSettings>
        <EngineConfiguration tr={tr} scope={page} operation={operation} />
        {!transcription && <Switch label={tr(`Use project terminology (${project.terms.length})`, `使用项目术语库（${project.terms.length}）`)} disabled={!features.includes('terminology') || !project.terms.length} />}
        {transcription && <>
          <ProcessingActions><Button appearance="primary" disabled>{processLabel}</Button></ProcessingActions>
          <AdvancedSettings title={tr('Advanced transcription settings', '高级转录设置')}>
            <HorizontalSettings>
              <Switch label={tr('Word-level timestamps', '词级时间戳')} disabled={!features.includes('word-timestamps')} />
              <Switch label={tr('Speaker detection', '说话人检测')} disabled={!features.includes('speakers')} />
              <Switch label={tr('Custom terminology', '自定义术语')} disabled={!features.includes('terminology')} />
              <Switch label={tr('Language detection', '语言检测')} disabled={!features.includes('language-detection')} />
            </HorizontalSettings>
            <small>{tr('Options depend on the selected transcription model.', '可用选项取决于所选转录模型。')}</small>
            <EngineParameters tr={tr} scope={page} operation="stt" />
          </AdvancedSettings>
        </>}
      </div>
      {!transcription && <div className="workflow-stage" key={`${page}-voice`}>
        <h3>{localization ? tr('Multilingual voice generation', '多语言语音生成') : tr('Polished voice generation', '润色语音生成')}</h3>
        <TranscriptVoiceActions tr={tr} localized={localization} />
        <VoiceSettings tr={tr} scope={page} language={outputLanguage} onLanguage={setOutputLanguage}
          outputDefault={localization ? { value: 'target', label: tr('Follow target', '跟随目标语言') + ` (${languageLabel(project.target, tr)})` } : undefined}
          voice={voice ?? project.voice} onVoice={setVoice}
          extras={localization ? <Switch label={tr('Duration fitting', '时长适配')} disabled={!ttsFeatures.includes('duration-fitting')} /> : undefined} />
        <VoiceParameters tr={tr} scope={page} />
      </div>}
    </div>
  </Panel>;
}

const transcriptPages: readonly TranscriptPage[] = ['transcription', 'polishing', 'localization'];

export function TranscriptWorkspace({ tr, page, visited }: { tr: Translate; page: TranscriptPage; visited: ReadonlySet<string> }) {
  const project = useProject();
  const [selected, setSelected] = useState(0);
  const transport = useTransport();
  const stage = page === 'transcription' ? 'corrected' : page === 'localization' ? 'translated' : 'polished';
  const outputLabel = stage === 'translated' ? tr('Translated script', '译文脚本')
    : stage === 'corrected' ? tr('Transcript draft', '转录草稿') : tr('Polished Transcript', '润色后的转录文本');

  return <>
    <WorkspaceSplit
      editor={<Panel title={tr('Transcript editor', '文本编辑器')}>
        <EditorViewport label={tr('Transcript segments', '转录片段')}>
          {!project.native.demo ? <PersistentTranscript key={stage} tr={tr} stage={stage} label={outputLabel} /> : <>
          <div className="editor-columns column-headings">
            <span>{tr('Original transcript', '原始文本')}</span><span>{outputLabel}</span>
          </div>
          {project.original.map((line, index) => (
            <div key={line} className={`editor-columns segment${selected === index ? ' selected' : ''}`} onClick={() => setSelected(index)}>
              <div><small className="timestamp">00:{String(index * 20).padStart(2, '0')}</small><p>{line}</p></div>
              <div className="transcript-output">
                <span className="stacked-output-label" aria-hidden="true">{outputLabel}</span>
                <Textarea aria-label={tr(`Output segment ${index + 1}`, `输出片段 ${index + 1}`)}
                  resize="vertical" value={project[stage][index]} onFocus={() => setSelected(index)}
                  onChange={(_, data) => project.editTranscript(stage, index, data.value)} />
              </div>
            </div>
          ))}
          </>}
        </EditorViewport>
        <small className="editor-note">{tr('Sample transcript · edits are included in project configuration export.', '示例转录 · 编辑内容包含在项目配置导出中。')}</small>
      </Panel>}
      preview={<MediaPreviewPanel title={tr('Source preview', '源媒体预览')} file={project.media} transport={transport} tr={tr}
        actions={project.native.demo ? <FilePicker label={tr('Choose media', '选择媒体')} fileName={project.media?.name}
          accept="audio/*,video/*" onFile={project.importMedia} /> : <ProjectMediaActions tr={tr} />} />}
    />
    <TimelinePanel title={tr('Audio timeline', '音频时间轴')} transport={transport} tr={tr}>
      <AudioWaveform label={tr('Original audio', '原始音频')} file={project.media} tr={tr} />
      {stage !== 'corrected' && <AudioWaveform label={tr('Generated audio', '生成音频')} file={project.generatedAudio[stage] ?? null}
        tr={tr} variant="output" empty={tr('No generated audio.', '尚无生成音频。')} />}
    </TimelinePanel>
    {transcriptPages.filter(workflow => visited.has(workflow)).map(workflow => <div key={workflow} hidden={workflow !== page}>
      <TranscriptSettings page={workflow} tr={tr} />
    </div>)}
  </>;
}
