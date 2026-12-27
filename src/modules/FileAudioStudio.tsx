import { useRef, useState, type ReactNode } from 'react';
import { Button } from '@fluentui/react-components';
import { FolderOpen20Regular } from '@fluentui/react-icons';
import { displayLanguage, languageChoices, modelLanguage } from '../LanguageSelection';
import { useProject } from '../project';
import { mediaUrl, projectCall, type Asset, type Transcript } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { textDraft, type TextInput } from '../fileTextWorkflow';
import { SelectField, type Translate } from '../ui';
import { AdvancedSettings, clockTime } from '../workspace';
import { WorkspaceTabs } from '../WorkspaceTabs';
import { AudioPlayback } from './AudioPlayback';
import { pending, TaskStatus, useProjectAudio, useCloudMediaConsent, useTextProvider } from './FileProductionComponents';
import { ConfirmDocumentUpdate, TextPanel, TextResult } from './FileTextEditors';
import { FileTextConfiguration, sttSourceLabel, useFileTextModel } from './FileTextModels';
import { useProduction, useProductionDraft } from './ProductionJobs';
const document = (item?: Transcript) => item?.segments.map(segment => segment.text).join(' ') ?? '';
const retryable = (state?: string) => state === 'failed' || state === 'cancelled' || state === 'interrupted';
type Transfer = (item: TextInput) => void;

export function FileAudioStudio({ tr, owns, visible, onTransfer }: {
  tr: Translate; owns: boolean; visible: boolean; onTransfer: Transfer;
}) {
  const { native } = useProject();
  return <div className="module-stack">
    <WorkspaceTabs items={[{ id: 'transcribe', label: tr('Audio to Text', '音频转文本') }]} value="transcribe" onChange={() => {}} label={tr('Audio workflows', '音频工作流程')} panel="file-audio" />
    <div className="module-stack" role="tabpanel" id="file-audio-transcribe" aria-labelledby="file-audio-tab-transcribe">
      {owns && native.active ? <AudioWorkflow key={native.active.info.id + ':' + (native.selected?.id ?? '')} tr={tr} visible={visible} onTransfer={onTransfer} /> :
        <p role="status">{native.problem !== undefined ? projectMessage(tr, native.problem) :
          tr('Opening your audio workspace…', '正在打开音频工作区…')}</p>}
      {!owns && native.problem !== undefined && <Button onClick={() => void native.activateWorkspace('file:audio')}>
        {tr('Retry opening workspace', '重试打开工作区')}</Button>}
    </div>
  </div>;
}

function SourceAudio({ tr, project, asset, available, visible, locked, onClear, children }: {
  tr: Translate; project: string; asset?: Asset; available: boolean; visible: boolean; locked: boolean;
  onClear?: () => void; children: ReactNode;
}) {
  const { native } = useProject();
  const playable = asset?.availability === 'ready';
  const { audio, problem } = useProjectAudio(project, playable ? asset.id : undefined, visible);
  const sources = native.active?.media.filter(item => item.mime.startsWith('audio/') &&
    !/^(?:voice|speech|narration|extracted|polished)-[a-f\d]{8}[-.]/.test(item.name)) ?? [];
  const extension = asset?.name.split('.').at(-1)?.toUpperCase();
  return <TextPanel title={tr('Source Audio', '源音频')} action={<Button icon={<FolderOpen20Regular />} appearance="primary"
    disabled={!available || locked || !!native.busy} onClick={() => void native.mediaAction('managed', undefined, 'audio')}>
    {tr('Import Audio...', '导入音频…')}</Button>}>
    {asset && <div className="file-text-header"><strong className="voice-path">{asset.name}</strong>
      <Button appearance="subtle" disabled={!onClear} onClick={onClear}>
        {tr('Clear Audio', '清除音频')}</Button></div>}
    {sources.length > (asset ? 1 : 0) && <SelectField label={tr('Previous inputs', '先前的输入')} value={asset?.id ?? ''}
      options={sources.map(item => item.id)} optionLabel={id => sources.find(item => item.id === id)?.name ?? tr('Choose imported audio', '选择已导入音频')}
      disabled={locked} onChange={id => native.setSetting('active_asset_id', id)} />}
    {playable && <AudioPlayback key={asset.id} tr={tr} visible={visible} url={mediaUrl(project, asset.id)} compact audio={audio}
      label={tr('Source audio playback', '源音频播放')} seekLabel={tr('Seek source audio', '定位源音频')} />}
    {asset && <small>{[extension, audio?.codec?.toUpperCase(), audio?.duration ? clockTime(audio.duration) : undefined,
      audio && (audio.sample_rate / 1000) + ' kHz', audio && tr(`${audio.channels} channels`, `${audio.channels} 声道`),
      new Intl.NumberFormat(tr('en', 'zh-CN'), { style: 'unit', unit: 'megabyte', maximumFractionDigits: 2 }).format(asset.size / 10 ** 6),
    ].filter(Boolean).join(' · ')}</small>}
    {problem !== undefined && <p role="alert">{tr('Waveform unavailable.', '波形不可用。')} {projectMessage(tr, problem)}</p>}
    {asset && !playable && <div className="file-text-header"><p role="alert">{tr('The selected source audio is unavailable.', '所选源音频不可用。')}</p>
      <Button disabled={locked || !!native.busy} onClick={() => void native.mediaAction('relink', asset)}>{tr('Relink Source', '重新链接源文件')}</Button></div>}
    {native.problem !== undefined && <p role="alert">{projectMessage(tr, native.problem)}</p>}
    <div className="file-text-pair audio-language-pair">{children}</div>
  </TextPanel>;
}

function AudioWorkflow({ tr, visible, onTransfer }: { tr: Translate; visible: boolean; onTransfer: Transfer }) {
  const { native } = useProject();
  const access = useProduction(visible, 'audio', 'audio');
  const stt = useFileTextModel('transcribe');
  const provider = useTextProvider(stt.cloud && native.available && visible);
  const [confirmation, setConfirmation] = useState<{ message: string; run: () => void }>();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>();
  const locked = useRef(false);
  const project = native.active!.info.id;
  const draft = native.active!.draft;
  const settings = draft.settings;
  const sourceLanguage = settings.audio_source_language ?? 'auto';
  const asset = native.selected?.mime.startsWith('audio/') ? native.selected : undefined;
  const source = asset && draft.transcripts.find(item => item.asset_id === asset.id && item.stage === 'source');
  const edited = asset && draft.transcripts.find(item => item.asset_id === asset.id && item.stage === 'corrected');
  const reviewed = edited ?? source;
  const language = reviewed?.language ?? (sourceLanguage === 'auto' ? 'English' : sourceLanguage);
  const text = document(reviewed);
  const tracked = access.tracked.filter(({ history }) => asset && history.inputs.some(input => input.asset_id === asset.id));
  const transcription = tracked.find(({ task }) => task.operation === 'prototype:transcribe')?.task;
  const active = tracked.some(({ task }) => pending(task));
  const loadingTranscript = useProductionDraft(visible && !active && !submitting, tracked);
  const busy = active || submitting || loadingTranscript || (!!native.busy && native.busy !== 'saving');
  const canSubmit = !!asset && native.available && !busy && !native.busy && !native.dirty;
  const supportedStt = stt.model?.languages ?? stt.engine?.languages;
  const sttConsent = useCloudMediaConsent(tr, stt.cloud, provider, stt.engine?.id, [stt.selection, asset?.id, sourceLanguage], 'stt', busy);
  function editTranscript(value: string) {
    if (!asset) return;
    native.edit(previous => {
      const next = edited ? textDraft(edited.language, value, edited) : { ...textDraft(language, value),
        asset_id: asset.id, input_revision_id: source?.revision_id ?? null };
      return { ...previous, transcripts: [...previous.transcripts.filter(item => item.id !== edited?.id &&
        !(item.stage === 'corrected' && item.asset_id === asset.id && item.language === next.language)), next] };
    });
  }
  const sttLanguage = sourceLanguage === 'auto' ? stt.model?.default_source_language ?? 'auto' : modelLanguage(supportedStt ?? undefined, sourceLanguage);
  function sttBlocker() {
    if (!asset || asset.availability !== 'ready') return tr('Import accessible audio to transcribe.', '请导入可访问的音频进行转录。');
    if (sttConsent.blocker) return sttConsent.blocker;
    if (!stt.model?.ready || stt.incompatibleDevice) return tr('Choose a ready STT model and compatible device.', '请选择已就绪的语音转录模型和兼容设备。');
    if (!sttLanguage) return tr('Choose a language supported by the STT model.', '请选择语音转录模型支持的语言。');
    if (!stt.mediaReady) return projectMessage(tr, 'media_tools_missing');
    if (!canSubmit || loadingTranscript) return tr('Wait for the current operation or save to finish.', '请等待当前操作或保存完成。');
  }
  const whyStt = sttBlocker();
  return <div className="file-text-workspace">
    <ConfirmDocumentUpdate tr={tr} action={confirmation} close={() => setConfirmation(undefined)} />
    <SourceAudio tr={tr} project={project} asset={asset} available={native.available} visible={visible} locked={busy}
      onClear={submitting || native.busy ? undefined : () => access.clearSource(tracked)}>
      <SelectField label={tr('Source Language', '源语言')} value={sourceLanguage}
        options={['auto', ...(supportedStt?.length ? languageChoices(supportedStt, sourceLanguage === 'auto' ? [] : [sourceLanguage]) : [])]}
        disabled={busy} optionLabel={value => sttSourceLabel(tr, value, stt.model?.default_source_language)}
        onChange={value => native.setSetting('audio_source_language', value)} />
    </SourceAudio>
    <TextPanel title={tr('Transcribed Text', '转录文本')} action={<Button appearance="primary" disabled={!!whyStt} onClick={() => {
      if (whyStt || !stt.selection || !sttLanguage) return;
      const selection = stt.selection;
      const run = async () => {
        if (!canSubmit || !asset || locked.current) return;
        locked.current = true;
        setSubmitting(true);
        setError(undefined);
        try {
          access.remember(await projectCall('production_job', { project, payload: {
            operation: 'transcribe', audio_workflow: true, asset_id: asset.id, request_id: crypto.randomUUID(),
            selection, language: sttLanguage, approved: sttConsent.approved, cloud_generation: sttConsent.generation,
            replace_transcript: !!(source || edited),
          } }));
        } catch (problem) { setError(problem); }
        finally {
          locked.current = false;
          setSubmitting(false);
          sttConsent.clear();
          access.refresh();
        }
      };
      if (source || edited) setConfirmation({ message: tr('Transcribe again? Your edited text stays intact.', '重新转录？已编辑的文本会保留。'), run });
      else run();
    }}>{retryable(transcription?.state) ? tr('Retry Transcription', '重试转录') : tr('Transcribe Audio', '转录音频')}</Button>}>
      {sttConsent.control}
      {whyStt && <small role="status">{whyStt}</small>}
      {transcription && <TaskStatus tr={tr} task={transcription} refresh={access.refresh} />}
      {error !== undefined && <p role="alert">{projectMessage(tr, error)}</p>}
      {asset && <TextResult tr={tr} label={displayLanguage(language, tr)} language={language} value={text} onChange={editTranscript}
        project={project} desktop={native.desktop} disabled={busy} counts>
        <Button disabled={!text.trim()} onClick={() => onTransfer({ language, text })}>{tr('Send to Audio', '发送到音频')}</Button>
      </TextResult>}
    </TextPanel>
    <AdvancedSettings title={tr('AI Configuration', 'AI 配置')}>
      <FileTextConfiguration tr={tr} group={stt} disabled={busy || !!native.busy || loadingTranscript} />
    </AdvancedSettings>
  </div>;
}
