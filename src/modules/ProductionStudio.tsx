import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, Field, Textarea } from '@fluentui/react-components';
import { FolderOpen20Regular } from '@fluentui/react-icons';
import { createSegment, useProject } from '../project';
import { projectCall, type Segment, type Workflow } from '../projectClient';
import type { LiveTransfer } from './LiveStudio';
import type { TextInput } from '../fileTextWorkflow';
import { projectMessage } from '../projectMessages';
import { audioWorkspaceTitle, type WorkspaceSlot } from '../projectPersistence';
import { StudioLanguages } from '../LanguageSelection';
import { WorkspaceTabs } from '../WorkspaceTabs';
import { FilePicker, Panel, SelectField, translateLabel, type Translate } from '../ui';
import { AdvancedSettings, AudioWaveform, FileInformation, MediaPreviewPanel, useTransport, WorkspaceSplit } from '../workspace';
import { initialWorkflow, options, updateOption, type InputKind, type OptionId, type WorkflowStudio } from '../workflow';
import { useWorkflowPreferences } from '../workflowPreferences';
import { AudioStudio } from './AudioStudio';
import { DubbingStudio } from './DubbingStudio';
import { ExportWorkspace } from './ExportWorkspace';
import { FileTextStudio } from './FileTextStudio';
import {fileDocument} from '../fileDocuments';
import { FileAudioStudio } from './FileAudioStudio';
import { LocalVideoStudio, VideoTabs, type VideoPage } from './LocalVideoStudio';
import { ProductionJobs, useProduction } from './ProductionJobs';
import { RecordingPanel } from './RecordingPanel';
import { Subtitles } from './Subtitles';
import { Terminology } from './Terminology';
import { TranscriptWorkspace, type TranscriptPage } from './TranscriptWorkspace';
import { SaveVoiceForm, useSavedVoices } from './VoiceProfiles';
import { ProfileChoice, useEngineLanguages, useStudioSelection, WorkflowAI, type Capability } from './WorkflowAI';

const stages = {
  transcription: ['Transcript', '转录'],
  polishing: ['Polished text', '润色文本'], localization: ['Translated text', '翻译文本'],
} as const;
const fileTabs = [
  { id: 'text', label: ['Text', '文本'] }, { id: 'audio', label: ['Audio', '音频'] }, { id: 'video', label: ['Video', '视频'] },
] as const;
const liveTabs = [
  { id: 'screen', label: ['Screen Recording', '屏幕录制'] }, { id: 'camera', label: ['Camera Recording', '摄像头录制'] },
  { id: 'microphone', label: ['Audio Recording', '音频录制'] },
] as const;
type StudioTab = typeof fileTabs[number]['id'] | typeof liveTabs[number]['id'];
const studioFeatures: Record<InputKind, readonly OptionId[]> = {
  video: ['polish', 'localize', 'captions', 'extract'], audio: ['polish', 'localizeAudio', 'captions'],
  text: [],
};

function updateTimedText(segments: Segment[], text: string) {
  if (!segments.length) return [createSegment(text)];
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length === segments.length) return segments.map((segment, index) => ({ ...segment, text: lines[index] }));
  const words = text.trim().split(/\s+/).filter(Boolean);
  const weights = segments.map(item => Math.max(1, item.text.trim().split(/\s+/).length));
  const total = weights.reduce((sum, count) => sum + count, 0);
  let prior = 0;
  let cumulative = 0;
  return segments.map((segment, index) => {
    cumulative += weights[index];
    const end = Math.round(words.length * cumulative / total);
    const value = words.slice(prior, end).join(' ');
    prior = end;
    return { ...segment, text: value };
  });
}

function FullDocument({ tr, text, onChange, label }: {
  tr: Translate; text: string; onChange: (value: string) => void; label: string;
}) {
  const [draft, setDraft] = useState<string>();
  return <Field label={label} hint={tr('Timing is preserved when editing the document.', '编辑文档时会保留时间信息。')}>
    <Textarea aria-label={label} resize="vertical" rows={8} value={draft ?? text}
      onChange={(_, value) => setDraft(value.value)}
      onBlur={() => {
        if (draft !== undefined && draft !== text) onChange(draft);
        setDraft(undefined);
      }} />
  </Field>;
}

export function ProductionStudio({ studio, tr, onDownload, visible, incomingRecording, onRecordingTransferred }: {
  studio: WorkflowStudio; tr: Translate; onDownload: () => void; visible: boolean;
  incomingRecording?: LiveTransfer; onRecordingTransferred?: () => void;
}) {
  const project = useProject();
  const { native } = project;
  const preferences = useWorkflowPreferences();
  const [tab, setTab] = useState<StudioTab>(studio === 'live' ? 'screen' : 'video');
  const [incomingText, setIncomingText] = useState<{ items: TextInput[] }>();
  const [stage, setStage] = useState<TranscriptPage>('transcription');
  const [problem, setProblem] = useState('');
  const [transferError, setTransferError] = useState<{ error: unknown }>();
  const [approvedRecording, setApprovedRecording] = useState<string>();
  const transferInProgress = useRef(false);
  const newWorkflow = () => ({ ...initialWorkflow(), profile: preferences.profiles[studio] ?? 'balanced' });
  const [local, setLocal] = useState(newWorkflow);
  const [localSource, setLocalSource] = useState('English');
  const [localOutput, setLocalOutput] = useState('English');
  const fileAudio = studio === 'file' && tab === 'audio';
  const [page,setPage] = useState<VideoPage>('text');
  const [tabsReady, setTabsReady] = useState(!native.desktop);
  useEffect(()=>{
    if(!native.available || tabsReady || studio!=='file')return;
    let active = true;
    void fileDocument<{tab:StudioTab;page:VideoPage}>('media-tabs').then(saved=>{
      if(!active||!saved||incomingRecording)return;
      if(['text','audio','video'].includes(saved.tab))setTab(saved.tab);
      if(['text','convert','detach','voiceover'].includes(saved.page))setPage(saved.page);
    }).catch(()=>{}).finally(()=>{if(active)setTabsReady(true)});
    return ()=>{active=false};
  },[native.available,studio,tabsReady,incomingRecording]);
  useEffect(()=>{
    if(native.desktop && tabsReady && studio==='file')void fileDocument('media-tabs',{tab,page}).catch(()=>{});
  },[native.desktop,tabsReady,studio,tab,page]);
  const fileVideo = studio === 'file' && tab === 'video';
  const slot = tab === 'text' ? 'file:text' : fileAudio ? 'file:audio' :
    fileVideo ? (page==='text' ? 'file:video' : 'file:'+page) as WorkspaceSlot : `${studio}:${tab}` as WorkspaceSlot;
  const owns = native.workspace === slot;
  const input: InputKind = tab === 'text' ? 'text' : tab === 'audio' || tab === 'microphone' ? 'audio' : 'video';
  const settings = owns ? native.active?.draft.settings : undefined;
  const sourceLanguage = settings?.source ?? localSource;
  const outputLanguage = settings?.dubbing_language ?? localOutput;
  const workflow = { ...(settings?.workflows?.[studio] ?? local), input };
  const selected = owns ? native.selected : undefined;
  const confirmRecording = incomingRecording && owns && input === incomingRecording.mediaType &&
    selected && approvedRecording !== incomingRecording.capture;
  const media = owns && project.media?.type.startsWith(input + '/') ? project.media : null;
  const { voices, browse: browseVoice, problem: voiceProblem } = useSavedVoices();
  const transport = useTransport();
  const languages = useEngineLanguages(studio, 'llm');
  const { effective: tts } = useStudioSelection(studio, 'tts');
  const selectedProfile = voices.find(item => item.id === workflow.voice);
  const voiceOptions = Object.fromEntries([['', tr('Choose a saved voice', '选择已保存的声音')],
    ...voices.map(voice => [voice.id, voice.reference_ready ? voice.name :
      tr(`${voice.name} (reference text missing)`, `${voice.name}（缺少参考文本）`)])]);
  if (workflow.voice && !selectedProfile) voiceOptions[workflow.voice] = tr('Voice profile unavailable', '声音档案不可用');
  const production = useProduction(visible && owns && input !== 'text' && !fileAudio && !fileVideo, input);

  useEffect(() => {
    if (!visible || native.busy || native.problem || (studio==='file' && !tabsReady)) return;
    if (!owns) void native.activateWorkspace(slot);
    else if (input === 'text' && !native.active) void native.beginWorking(studio, 'Text session');
    else if (fileAudio && !native.active) void native.beginWorking(studio, audioWorkspaceTitle);
    else if (fileVideo && !native.active && native.desktop) void native.beginWorking(studio, page==='text'?'Video transcription session':'Video '+page+' session');
  }, [tabsReady,visible, owns, slot, input, fileAudio, fileVideo, native.available, native.busy, native.captureActive, native.problem]);

  useEffect(() => {
    if (!incomingRecording) return;
    setTransferError(undefined);
    if(incomingRecording.mediaType==='video') setPage('text');
    setTab(incomingRecording.mediaType);
  }, [incomingRecording]);

  useEffect(() => {
    if (!visible || !incomingRecording || transferError || confirmRecording || transferInProgress.current || !owns ||
        native.problem || native.busy || native.dirty || input !== incomingRecording.mediaType) return;
    if (!native.active) return;
    transferInProgress.current = true;
    void (async () => {
      try {
        const id = native.active?.info.id ?? await native.beginWorking('file', 'Production session');
        if (!id) throw 'backend_unavailable';
        const result = await projectCall('transfer_capture', { project: id, source: incomingRecording.project,
          capture: incomingRecording.capture, media_type: incomingRecording.mediaType });
        native.attachMedia(id, result.media, result.id);
        onRecordingTransferred?.();
      } catch (error) { setTransferError({ error }); }
      finally { transferInProgress.current = false; }
    })();
  }, [visible, incomingRecording, transferError, confirmRecording, owns, native, input, onRecordingTransferred]);

  function change(update: (value: Workflow) => Workflow) {
    const next = update(workflow);
    setLocal(next);
    if (owns && native.active) native.setSetting('workflows', previous => ({ ...previous, [studio]: next }));
  }

  async function startSession() {
    const id = await native.beginWorking(studio, 'Production session');
    if (id) native.editCurrent(id, previous => ({ ...previous, settings: {
      ...previous.settings, source: sourceLanguage, dubbing_language: outputLanguage,
      workflows: { ...previous.settings.workflows, [studio]: workflow },
    } }));
    return id;
  }

  async function importMedia(ownership: 'managed' | 'linked') {
    if (input === 'text') return;
    const id = await startSession();
    if (id) await native.mediaAction(ownership, undefined, input);
  }

  const kind = stage === 'transcription' ? 'corrected' : stage === 'polishing' ? 'polished' : 'translated';
  const inherited = production.forMedia(kind, kind === 'translated' ? project.target : undefined) ??
    (kind === 'translated' ? undefined : production.corrected ?? production.source);
  const doc = inherited?.segments.map(segment => segment.text).join('\n') ?? '';
  function writeReview(value: string) {
    const language = kind === 'translated' ? project.target : inherited?.language ?? project.source;
    const current = production.forMedia(kind, language);
    const parent = kind === 'translated' ? production.polished ?? production.corrected ?? production.source
      : kind === 'polished' ? production.corrected ?? production.source : production.source;
    const initial = current?.segments ?? parent?.segments.map(segment => ({ ...segment, lineage: [segment.id] })) ?? [];
    const segments = updateTimedText(initial, value);
    if (segments.some(segment => segment.text.length > 16384)) {
      setProblem(tr('One part of this document exceeds 16,384 characters.', '文档的一部分超过了 16,384 个字符。'));
      return;
    }
    setProblem('');
    native.edit(previous => ({ ...previous, transcripts: [...previous.transcripts.filter(item =>
      item.stage !== kind || item.language !== language), current ? { ...current, segments } : {
        id: crypto.randomUUID(), stage: kind, language, asset_id: production.asset ?? null,
        input_revision_id: parent?.revision_id ?? null, revision_id: null, segments,
      }] }));
  }
  const exportText = (production.polished ?? production.corrected ?? production.source)?.segments
    .map(segment => segment.text).join('\n') ?? (input === 'text' ? native.active?.draft.source_entry : '') ?? '';
  const capabilities: Capability[] = [...(input === 'text' ? [] : ['stt'] as const),
    ...(workflow.options.some(option => ['polish', 'localize', 'localizeAudio'].includes(option))
      ? ['llm'] as const : []), 'tts'];
  const tabs = (studio === 'file' ? fileTabs : liveTabs).map(item => ({
    id: item.id, label: translateLabel(tr, item.label), disabled: native.captureActive && item.id !== tab,
  }));
  const sourceChoices = owns ? native.active?.media.filter(asset => asset.mime.startsWith(input + '/') &&
    asset.availability === 'ready' && !/^(?:voice|speech|narration|extracted|polished)-[a-f\d]{8}[-.]/.test(asset.name)) ?? [] : [];

  return <section className="module-stack production-workspace">
    {confirmRecording && <div role="alert" className="action-row">
      <span>{tr('Use this recording as the current source? Your previous source and edits will be kept.',
        '将此录制用作当前来源吗？此前的来源和编辑都会保留。')}</span>
      <Button onClick={onRecordingTransferred}>{tr('Keep Current Source', '保留当前来源')}</Button>
      <Button appearance="primary" onClick={() => setApprovedRecording(incomingRecording.capture)}>
        {tr('Use Recording', '使用录制')}</Button>
    </div>}
    {incomingRecording && transferError && <div role="alert" className="action-row">
      <span>{projectMessage(tr, transferError.error)}</span>
      <Button onClick={() => setTransferError(undefined)}>{tr('Retry transfer', '重试传输')}</Button>
    </div>}
    {fileVideo && <div className="lv-nav"><WorkspaceTabs items={tabs} value={tab} onChange={value=>{if(value!==tab){setTab(value);setStage('transcription');setLocal(newWorkflow());setLocalSource('English');setLocalOutput('English');setProblem('')}}} label={tr('Media Studio','媒体工作室')} panel="file-panel"/>
      <VideoTabs tr={tr} tab={page} setTab={setPage}/></div>}
    {!fileVideo && <WorkspaceTabs items={tabs} value={tab} onChange={value => {
      if (value === tab) return;
      setTab(value); setStage('transcription'); setLocal(newWorkflow()); setLocalSource('English'); setLocalOutput('English'); setProblem('');
    }} label={studio === 'file' ? tr('Media Studio', '媒体工作室') : tr('Live Studio', '录制工作室')} panel={`${studio}-panel`} />}
    <div className="module-stack" id={`${studio}-panel-${tab}`} role="tabpanel" aria-labelledby={`${studio}-panel-tab-${tab}`}>
      {input !== 'text' && !fileAudio && !fileVideo && !owns && <p role="status">{native.captureActive
        ? tr('Finish the active recording to start another workflow.', '请先完成正在进行的录制。')
        : native.desktop && !native.available ? tr('Waiting for the desktop service…', '正在等待桌面服务…')
          : tr('Opening your workspace…', '正在打开工作区…')}</p>}
      {input !== 'text' && !fileAudio && !fileVideo && !owns && native.problem !== undefined && <Button onClick={() => void native.activateWorkspace(slot)}>
        {tr('Retry opening workspace', '重试打开工作区')}</Button>}
      {input === 'text' ? <FileTextStudio tr={tr} visible={visible} owns={owns}
        incoming={incomingText} onReceive={() => setIncomingText(undefined)} /> : fileAudio ?
        <FileAudioStudio tr={tr} visible={visible} owns={owns}
          onTransfer={item => { setIncomingText({ items: [item] }); setTab('text'); }} /> :
        fileVideo ? <LocalVideoStudio tab={page} tr={tr} visible={visible} owns={owns} /> : owns && (
      <div className="module-stack" key={slot}>
        {studio === 'live' ? <RecordingPanel tr={tr} studio={studio} visible={visible}
          fixedMode={tab as 'screen' | 'camera' | 'microphone'}
          onSession={id => native.editCurrent(id, previous => ({ ...previous, settings: {
            ...previous.settings, source: sourceLanguage, dubbing_language: outputLanguage,
            workflows: { ...previous.settings.workflows, [studio]: workflow },
          } }))} />
        : <WorkspaceSplit editor={<Panel title={tr('Source files', '源文件')}><div className="module-stack">
          <div className="action-row">{native.desktop
            ? <><Button appearance="primary" disabled={!native.available || !!native.busy} onClick={() => void importMedia('managed')}>
              {input === 'video' ? tr('Import video', '导入视频') : tr('Import audio', '导入音频')}</Button>
              <Button appearance="subtle" disabled={!native.available || !!native.busy} onClick={() => void importMedia('linked')}>
                {tr('Link existing file', '链接现有文件')}</Button></>
            : <FilePicker label={tr('Choose local file', '选择本地文件')} accept={`${input}/*`} onFile={async file => {
              const id = await startSession();
              if (id) native.setLocalFile(id, file);
            }} />}
          </div>
          {sourceChoices.length > 1 && <SelectField label={tr('Previous inputs', '先前的输入')} value={selected?.id ?? ''}
            options={sourceChoices.map(item => item.id)} optionLabel={id => sourceChoices.find(item => item.id === id)?.name ?? ''}
            onChange={id => native.setSetting('active_asset_id', id)} />}
          {selected && selected.availability !== 'ready' && <Button onClick={() => void native.mediaAction('relink', selected)}>
            {tr('Relink source', '重新链接源文件')}</Button>}
          {input === 'audio' && <AudioWaveform tr={tr} file={media} label={tr('Source waveform', '源音频波形')} />}
        </div></Panel>} preview={<MediaPreviewPanel title={tr('Source preview', '源文件预览')} file={media}
          tr={tr} transport={transport} details={media && <FileInformation file={media} tr={tr} duration={transport.duration} />} />} />}

        <Panel title={tr('Language and voice', '语言与声音')}>
          <div className="module-stack">
            <StudioLanguages tr={tr} source={sourceLanguage} onSource={value => settings ? project.setSource(value) : setLocalSource(value)}
              voice={workflow.voice ?? ''} voices={voiceOptions} onVoice={voice => change(previous => ({ ...previous, voice: voice || null }))}
              selected={workflow.targets} onTargets={targets => change(previous => ({ ...previous, targets }))}
              supported={languages} autoDetect />
            <div className="action-row"><Button icon={<FolderOpen20Regular />} disabled={!native.available || !owns}
              onClick={() => void browseVoice().then(voice => { if (voice) change(previous => ({ ...previous, voice })); })}>
              {tr('Browse Voice Profile', '浏览声音档案')}</Button></div>
            {voiceProblem !== undefined && <p role="alert">{projectMessage(tr, voiceProblem)}</p>}
            {workflow.voice && !selectedProfile && <p role="status">
              {tr('This voice profile may have moved. Browse to its profile.json to reconnect it.',
                '此声音档案可能已移动。请浏览到它的 profile.json 以重新连接。')}</p>}
            <SelectField label={tr('Output language', '输出语言')} value={outputLanguage}
              options={[...new Set(['English', outputLanguage, ...workflow.targets])]}
              onChange={value => settings ? native.setSetting('dubbing_language', value) : setLocalOutput(value)} />
          </div>
        </Panel>
        <Panel title={tr('Processing options', '处理选项')}>
          <div className="workflow-option-grid">{studioFeatures[input].map(option => <Checkbox key={option}
            label={translateLabel(tr, options[option])} checked={workflow.options.includes(option)}
            onChange={(_, value) => change(previous => updateOption(previous, option, value.checked === true))} />)}</div>
        </Panel>
        {(production.source || production.polished || production.corrected ||
          production.forMedia('translated', project.target)) && <Panel title={tr('Review document', '审阅文档')}>
          <div className="module-stack">
            <div className="action-row">
              {(Object.keys(stages) as TranscriptPage[]).map(id => <Button key={id} aria-pressed={stage === id}
                appearance={stage === id ? 'primary' : 'secondary'} onClick={() => setStage(id)}>
                {translateLabel(tr, stages[id])}</Button>)}
            </div>
            {stage === 'localization' && <SelectField label={tr('Text version', '文本版本')} value={project.target}
              options={[...new Set([project.target, ...workflow.targets])]} onChange={project.setTarget} />}
            <FullDocument key={`${stage}:${project.target}:${inherited?.revision_id}`} tr={tr}
              label={translateLabel(tr, stages[stage])} text={doc}
              onChange={writeReview} />
            {problem && <p role="alert">{problem}</p>}
            <AdvancedSettings title={tr('Timing and segment tools', '时间和分段工具')}>
              <TranscriptWorkspace tr={tr} page={stage} visited={new Set([stage])} />
            </AdvancedSettings>
            <AdvancedSettings title={tr('Terminology', '术语')}><Terminology tr={tr} /></AdvancedSettings>
          </div>
        </Panel>}
        <ProductionJobs tr={tr} studio={studio} workflow={workflow} access={production} voiceProfile={selectedProfile} />
        {(workflow.options.includes('captions') || !!project.subtitles.length) &&
          <AdvancedSettings title={tr('Subtitle editor', '字幕编辑器')}><Subtitles tr={tr} /></AdvancedSettings>}
        {studio === 'live' && tab === 'microphone' && media && <AdvancedSettings title={tr('Reuse as a voice reference', '用作声音参考')}>
          <SaveVoiceForm tr={tr} /></AdvancedSettings>}
        {(media || !!native.active?.draft.source_entry || !!production.source || !!production.rendered.audio) &&
          <ExportWorkspace tr={tr} onDownload={onDownload} targets={workflow.targets} rendered={production.rendered} input={input}
            documentText={exportText} translations={Object.fromEntries(workflow.targets.map(language => [language,
              production.forMedia('translated', language)?.segments.map(segment => segment.text).join('\n')]))} />}
        <WorkflowAI tr={tr} scope={studio} capabilities={capabilities} compact />
        <AdvancedSettings title={tr('Advanced processing', '高级处理')}>
          <ProfileChoice tr={tr} value={workflow.profile} onChange={profile => change(previous => ({ ...previous, profile }))} />
          {input === 'audio' && <AudioStudio tr={tr} />}
          {input === 'video' && media && <AdvancedSettings title={tr('Dubbing script and alignment', '配音脚本及对齐')}>
            <DubbingStudio tr={tr} sharedVoice />
          </AdvancedSettings>}
          <small>{studio === 'live' ? tr('Recording and processing run separately. Concurrent AI processing is unavailable in this build.',
            '录制与处理独立运行。当前版本不支持并行 AI 处理。') : tr('Standard AI voices require a compatible voice runtime.',
            '标准 AI 声音需要兼容的运行时。')}</small>
          {!tts && <small>{tr('Select a TTS model with voice cloning support, or use the ready default when available.',
            '请选择支持声音克隆的语音合成模型，或使用已就绪的默认模型。')}</small>}
          <WorkflowAI tr={tr} scope={studio} capabilities={['text_polishing', 'translation', 'voice_cloning']} />
        </AdvancedSettings>
      </div>)}
    </div>
  </section>;
}
