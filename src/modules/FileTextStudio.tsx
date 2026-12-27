import { standardVoice } from './WorkflowAI';
import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Textarea } from '@fluentui/react-components';
import { FolderOpen20Regular } from '@fluentui/react-icons';
import { displayLanguage, languageChoices, languageIdentity, modelLanguage, sameTextLanguage } from '../LanguageSelection';
import { useProject } from '../project';
import { projectCall, type ProductionRequest, type Transcript } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { documentText, sameTextInputs, textDraft, transferredSources, type TextInput } from '../fileTextWorkflow';
import { SelectField, type Translate } from '../ui';
import { AdvancedSettings, clockTime } from '../workspace';
import { WorkspaceTabs } from '../WorkspaceTabs';
import { pending, ResultAudio, TaskStatus, taskLanguage, useCloudMediaConsent, useTextProvider } from './FileProductionComponents';
import { TextPanel, TextSource } from './FileTextEditors';
import { FileTextConfiguration, useFileTextModel } from './FileTextModels';
import { useProduction } from './ProductionJobs';
import { useSavedVoices } from './VoiceProfiles';

export const polishingStyles = {
  professional: { label: ['Professional', '专业'], instruction: 'Use a clear, professional style.' },
  conversational: { label: ['Conversational', '口语'], instruction: 'Use a natural, conversational style.' },
  academic: { label: ['Academic', '学术'], instruction: 'Use a precise, formal academic style.' },
  technical: { label: ['Technical', '技术'], instruction: 'Use a concise technical style and keep domain terminology exact.' },
} as const;

export function FileTextStudio({ tr, owns, visible, incoming, onReceive }: {
  tr: Translate; owns: boolean; visible: boolean;
  incoming?: { items: TextInput[] }; onReceive: () => void;
}) {
  const { native } = useProject();
  const [transfer, setTransfer] = useState<{ items: TextInput[] }>();
  const [confirm, setConfirm] = useState(false);
  const [transferError, setTransferError] = useState(false);
  const ready = owns && !!native.active;
  const target = transfer;
  function request(items: TextInput[]) {
    if (items.some(item => !item.text.trim() || item.text.length > 16_384)) { setTransferError(true); return; }
    setTransferError(false); setConfirm(false);
    setTransfer({ items });
  }
  useEffect(() => {
    if (incoming) { request(incoming.items); onReceive(); }
  }, [incoming]);
  function applyTransfer(items: TextInput[]) {
    native.edit(previous => ({ ...previous, source_entry: items[0].text,
      transcripts: transferredSources(items, previous.transcripts), settings: { ...previous.settings,
        source: items[0].language,
        text_audio_selection: items.map(item => item.language),
      } }));
    setTransfer(undefined); setConfirm(false);
  }
  useEffect(() => {
    if (!visible || !ready || !target || native.busy || confirm) return;
    const draft = native.active?.draft;
    const existing = draft?.transcripts.filter(item => !item.asset_id && item.stage === 'corrected')
      .map(item => ({ language: item.language, text: documentText(item) })).filter(item => item.text.trim()) ?? [];
    if (!existing.length && draft?.source_entry.trim()) existing.push({ language: draft.settings.source, text: draft.source_entry });
    if (!existing.length) applyTransfer(target.items);
    else if (sameTextInputs(existing, target.items)) setTransfer(undefined);
    else setConfirm(true);
  }, [visible, ready, target, native.active, native.busy, confirm]);
  return <div className="module-stack">
    <WorkspaceTabs items={[{ id: 'audio', label: tr('Text to Audio', '文本转音频') }]} value="audio"
      label={tr('Text workflows', '文本工作流程')} panel="file-text" onChange={() => {}} />
    <div role="tabpanel" id="file-text-audio" aria-labelledby="file-text-tab-audio" className="module-stack">
      {!ready && <p role="status">{native.problem !== undefined ? projectMessage(tr, native.problem) :
        tr('Opening your text workspace…', '正在打开文本工作区…')}</p>}
      {!ready && native.problem !== undefined && <Button onClick={() => void native.activateWorkspace('file:text')}>
        {tr('Retry opening workspace', '重试打开工作区')}</Button>}
      {transferError && <p role="alert">{tr('Each transferred text must contain 1 to 16,384 characters.', '每项传输文本必须包含 1 到 16,384 个字符。')}</p>}
      {ready && <TextAudioWorkflow tr={tr} visible={visible} />}
    </div>
    <Dialog open={confirm && !!target} onOpenChange={(_, data) => { if (!data.open) { setConfirm(false); setTransfer(undefined); } }}>
      <DialogSurface><DialogBody>
        <DialogTitle>{tr('Replace destination draft?', '替换目标草稿？')}</DialogTitle>
        <DialogContent>{tr('This tab already has source text. Replace it with the selected result? Existing results and exported files are kept.',
          '此标签页已有源文本。是否用所选结果替换？现有结果和已导出的文件将保留。')}</DialogContent>
        <DialogActions>
          <Button onClick={() => { setConfirm(false); setTransfer(undefined); }}>{tr('Keep Existing', '保留现有文本')}</Button>
          <Button appearance="primary" disabled={!!native.busy} onClick={() => { if (target) applyTransfer(target.items); }}>
            {tr('Replace Draft', '替换草稿')}</Button>
        </DialogActions>
      </DialogBody></DialogSurface>
    </Dialog>
  </div>;
}

function useTextDraft(visible: boolean) {
  const { native } = useProject();
  const access = useProduction(visible, 'text', true);
  const draft = native.active?.draft;
  const settings = draft?.settings;
  const currentLanguage = settings?.source === 'auto' ? 'English' : settings?.source ?? 'English';
  const sources = draft?.transcripts.filter(item => !item.asset_id && item.stage === 'corrected') ?? [];
  const source = sources.find(item => item.language === currentLanguage) ?? sources[0];
  const tracked = access.tracked.filter(row => row.task.operation === 'prototype:speak' && row.history.inputs.every(input => !input.asset_id));
  const running = tracked.some(({ task }) => pending(task));
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<{ language?: string; error: unknown }[]>([]);
  const lock = useRef(false);
  const project = access.project;
  const canSubmit = !!project && !native.busy && !native.dirty && !running && !submitting;
  function writeSource(text: string, language: string) {
    native.edit(previous => {
      const next = textDraft(language, text, source);
      const selection = previous.settings.text_audio_selection;
      return { ...previous, source_entry: text, transcripts: [...previous.transcripts.filter(item => item.id !== source?.id), next],
        settings: { ...previous.settings, source: language, ...(selection ? { text_audio_selection: [language] } : {}) } };
    });
  }
  function editText(item: Transcript, text: string) {
    const updated = textDraft(item.language, text, item);
    native.edit(previous => ({ ...previous,
      ...(item.id === source?.id ? { source_entry: text } : {}),
      transcripts: [...previous.transcripts.filter(row => row.id !== item.id), updated],
    }));
  }
  async function submit(requests: Omit<ProductionRequest, 'request_id' | 'text_workflow'>[]) {
    if (!canSubmit || lock.current || !project || !requests.length) return;
    lock.current = true; setSubmitting(true); setErrors([]);
    const failed: typeof errors = [];
    try {
      for (const payload of requests) {
        try { access.remember(await projectCall('production_job', { project, payload: { ...payload, text_workflow: true, request_id: crypto.randomUUID() } })); }
        catch (error) { failed.push({ language: payload.language, error }); }
      }
      setErrors(failed);
    } finally { lock.current = false; setSubmitting(false); access.refresh(); }
  }
  return { native, draft, settings, source, sources, currentLanguage, tracked, running, submitting, errors, project,
    canSubmit, writeSource, editText, submit, refresh: access.refresh };
}

function TextErrors({ tr, errors }: { tr: Translate; errors: ReturnType<typeof useTextDraft>['errors'] }) {
  return <>{errors.map(({ language, error }, index) => <p key={language ?? index} role="alert">
    {language && displayLanguage(language, tr) + ' · '}{projectMessage(tr, error)}</p>)}</>;
}

function TextAudioWorkflow({ tr, visible }: { tr: Translate; visible: boolean }) {
  const state = useTextDraft(visible);
  const { native, draft, settings, source, sources, currentLanguage: language, running, submitting } = state;
  const model = useFileTextModel('audio');
  const provider = useTextProvider(model.cloud && native.available && visible);
  const { voices, browse, problem, loaded, refresh } = useSavedVoices(true);
  const workflow = settings?.workflows?.file;
  const voiceId = workflow?.voice;
  const voice = voices.find(item => item.id === voiceId || !!voiceId && item.aliases?.includes(voiceId));
  const storageKey = state.project && `voxora-studio.dismissed-speech.${state.project}`;
  const [dismissed, setDismissed] = useState<{ key?: string; assets: string[] }>({ assets: [] });
  useEffect(() => {
    let assets: string[] = [];
    try { if (storageKey) assets = (localStorage.getItem(storageKey) ?? '').split(',').filter(Boolean); } catch {}
    setDismissed({ key: storageKey, assets });
  }, [storageKey]);
  function clearPrevious(asset: string) {
    const assets = [...new Set([...(dismissed.key === storageKey ? dismissed.assets : []), asset])];
    setDismissed({ key: storageKey, assets });
    try { if (storageKey) localStorage.setItem(storageKey, assets.join(',')); } catch {}
  }
  useEffect(() => {
    if (visible && native.available && !native.busy && loaded && problem === undefined && voiceId && !voice) setVoice(null);
  }, [visible, native.available, native.busy, loaded, voiceId, voice, problem]);
  function setVoice(id: string | null) {
    native.setSetting('workflows', previous => ({ ...previous, file: { options: [], targets: [], review: true,
      concurrent: false, profile: 'balanced', ...previous?.file, input: 'text', voice: id } }));
  }
  const supported = model.model?.languages ?? model.engine?.languages;
  const multi = sources.length > 1;
  const compatible = (item: string) => modelLanguage(supported ?? undefined, item);
  const selected = sources.filter(item => !multi || !settings?.text_audio_selection || settings.text_audio_selection.includes(item.language));
  const locked = running || submitting;
  const consent = useCloudMediaConsent(tr, model.cloud, provider, model.engine?.id,
    [model.selection, selected.map(row => [row.revision_id, row.language])], 'tts', locked);
  const cloudVoice = String(model.selection?.parameters.cloud_voice ?? 'alloy');
  function select(item: string, check: boolean) {
    native.setSetting('text_audio_selection', previous => {
      const languages = previous ?? sources.map(row => row.language);
      return check ? [...new Set([...languages, item])] : languages.filter(value => item !== value);
    });
  }
  function remove(item: Transcript) {
    native.edit(previous => {
      const remaining = sources.filter(row => row.id !== item.id);
      const primary = remaining.find(row => row.language === language) ?? remaining[0];
      return { ...previous, source_entry: documentText(primary), transcripts: previous.transcripts.filter(row => row.id !== item.id),
        settings: { ...previous.settings, source: primary?.language ?? language,
          text_audio_selection: remaining.length > 1 ? (previous.settings.text_audio_selection ?? remaining.map(row => row.language))
            .filter(value => value !== item.language) : null } };
    });
  }
  function validation() {
    if (running || submitting) return tr('Audio generation is in progress.', '正在生成音频。');
    if (!native.available) return tr('Connect the desktop backend to generate audio.', '请连接桌面后端以生成音频。');
    if (!selected.length || selected.some(item => !documentText(item).trim())) return tr('Select at least one input with source text.', '请至少选择一项含有源文本的输入。');
    if (model.cloud && selected.some(item => documentText(item).length > 4096)) return projectMessage(tr, 'cloud_text_too_large');
    if (model.referenceRequired && !voice?.reference_ready) return tr('Choose a voice profile to generate audio.', '请选择声音档案以生成音频。');
    if (consent.blocker) return consent.blocker;
    if (!model.model?.ready) return tr('Choose a ready TTS model that supports voice cloning.', '请选择支持声音克隆且已就绪的语音合成模型。');
    if (model.incompatibleDevice) return tr('Choose a compatible TTS processing device.', '请选择兼容的语音合成处理设备。');
    if (!model.mediaReady) return projectMessage(tr, 'media_tools_missing');
    if (selected.some(item => !compatible(item.language))) return tr('Deselect inputs in languages unsupported by the selected TTS model.',
      '请取消选择当前语音合成模型不支持的语言。');
    if (!state.canSubmit || selected.some(item => !item.revision_id)) return tr('Waiting for the source text to be saved.', '正在等待保存源文本。');
  }
  const blocker = validation();
  const voicePicker = !model.referenceRequired ? null : <div className="file-text-voice">
    <SelectField label={tr('Voice Profile', '声音档案')} value={voice?.id ?? ''} options={['', ...voices.map(item => item.id)]}
      onOpen={() => void refresh()} disabled={locked} optionLabel={value => voices.find(item => item.id === value)?.name ??
        tr('Choose a voice profile', '选择声音档案')} onChange={value => setVoice(value || null)} />
    <Button icon={<FolderOpen20Regular />} disabled={locked || !native.available} onClick={() => void browse().then(id => { if (id) setVoice(id); })}>
      {tr('Browse Voice Profile...', '浏览声音档案…')}</Button>
  </div>;
  const languages = [...new Map([...sources.map(item => item.language), ...state.tracked.map(({ task }) => taskLanguage(task))]
    .map(item => [languageIdentity(item), item])).values()];
  function matchesInput(row: typeof state.tracked[number], item: Transcript) {
    const selection = model.selection;
    const identity = row.task.requested_identity;
    if (!item.revision_id || !selection || (model.referenceRequired && !voice) || !identity) return false;
    const device = model.cloud ? 'remote' : selection.device === 'auto' ? model.engine?.devices?.includes('gpu') ? 'gpu' : 'cpu' : selection.device;
    return !row.history.outdated_inputs && (model.cloud ? identity.parameters.cloud_voice === cloudVoice :
      model.referenceRequired ? identity.parameters.voice_profile === voice?.id :
        identity.parameters.standard_voice === standardVoice(model.selection, item.language)) && identity.engine === selection.engine &&
      identity.model_revision === selection.model_revision && identity.device === device &&
      row.history.inputs.some(input => input.revision_id === item.revision_id);
  }
  function generate() {
    const selection = model.selection;
    if (blocker || (model.referenceRequired && !voice) || !selection) return;
    const remaining = selected.filter(item => {
      const latest = state.tracked.find(({ task }) => sameTextLanguage(taskLanguage(task), item.language));
      return !latest || latest.task.state !== 'completed' || !matchesInput(latest, item);
    });
    const requests = (remaining.length ? remaining : selected).flatMap(item => {
      const mapped = compatible(item.language);
      if (!item.revision_id || !mapped) return [];
      return [{ operation: 'speak' as const, revision_id: item.revision_id, language: mapped, voice_id: model.referenceRequired ? voice?.id : undefined,
        approved: consent.approved, cloud_generation: consent.generation,
        selection: { ...selection, capability: model.referenceRequired ? 'voice_cloning' : 'tts', parameters: { ...selection.parameters,
          text_input_language: item.language, ...(model.cloud ? { cloud_voice: cloudVoice } :
            model.referenceRequired && voice ? { voice_profile_name: voice.name } : {}) } } }];
    });
    void state.submit(requests);
    consent.clear();
  }
  const retry = state.errors.length > 0 || state.tracked.some(({ task }) => ['failed', 'cancelled', 'interrupted'].includes(task.state));
  function audioResult(row: typeof state.tracked[number], lang: string, previous: boolean) {
    const run = row.history.runs.at(-1);
    const asset = run?.outputs.find(output => output.asset_id)?.asset_id;
    if (!asset || !state.project || previous && dismissed.key === storageKey && dismissed.assets.includes(asset)) return null;
    const identity = run?.actual_identity ?? row.task.requested_identity;
    const profile = identity?.parameters.voice_profile;
    const profileName = identity?.parameters.standard_voice ? String(identity.parameters.standard_voice) : identity?.device === 'remote' ? tr('AI-generated voice', 'AI 合成声音') + ' · ' + String(identity.parameters.cloud_voice ?? 'alloy') : identity?.parameters.voice_profile_name ?? voices.find(item => item.id === profile ||
      typeof profile === 'string' && item.aliases?.includes(profile))?.name ?? tr('Unknown voice profile', '未知声音档案');
    const modelName = model.models.find(item => item.id === identity?.model && item.revision === identity.model_revision)?.name ?? identity?.model;
    const end = row.task.finished_at;
    const elapsed = row.task.started_at && end ? clockTime((Date.parse(end) - Date.parse(row.task.started_at)) / 1000) : undefined;
    const label = previous ? tr('Previous audio result', '以前生成的音频') : tr('Current audio result', '当前生成的音频');
    return <section key={asset} className="module-stack" aria-label={label}>
      <div className="file-text-header"><strong>{label}</strong>
        {previous && <Button size="small" onClick={() => clearPrevious(asset)}>{tr('Clear Previous Audio', '清除以前生成的音频')}</Button>}</div>
      <small>{[displayLanguage(String(identity?.parameters.language ?? lang), tr), modelName, profileName,
        end && new Date(end).toLocaleString(), elapsed && `${tr('Generation time', '生成耗时')} ${elapsed}`].filter(Boolean).join(' · ')}</small>
      <ResultAudio tr={tr} project={state.project} asset={asset} language={lang} multiple={languages.length > 1} visible={visible} />
    </section>;
  }
  return <div className="file-text-workspace">
    {multi ? <TextPanel title={tr('Source Texts', '源文本')}>
      {voicePicker}
      {sources.map(item => <section key={item.id} className="file-text-result module-stack">
        <div className="file-text-header">
          <Checkbox checked={selected.includes(item)} disabled={locked} label={displayLanguage(item.language, tr)}
            onChange={(_, value) => select(item.language, value.checked === true)} />
          <Button appearance="subtle" size="small" disabled={locked} onClick={() => remove(item)}>{tr('Remove Input', '移除输入')}</Button>
        </div>
        <Textarea value={documentText(item)} aria-label={displayLanguage(item.language, tr)} maxLength={16_384} rows={4}
          resize="vertical" disabled={locked} onChange={(_, value) => state.editText(item, value.value)} />
        {!compatible(item.language) && <small role="status">{tr('This language is unsupported by the selected TTS model.', '所选语音合成模型不支持此语言。')}</small>}
      </section>)}
    </TextPanel> : <TextSource tr={tr} text={source ? documentText(source) : draft?.source_entry ?? ''} language={language}
      languages={supported} desktop={native.desktop} disabled={locked} change={state.writeSource}>{voicePicker}</TextSource>}
    <TextPanel title={tr('Generated Audio', '生成的音频')} action={<Button appearance="primary" disabled={!!blocker} onClick={generate}>
      {retry && !locked ? tr('Retry Audio', '重试生成音频') : tr('Generate Audio', '生成音频')}</Button>}>
      {consent.control}
      {blocker && <small role="status">{blocker}</small>}
      {problem !== undefined && <p role="alert">{projectMessage(tr, problem)}</p>}
      <TextErrors tr={tr} errors={state.errors} />
      {languages.map(lang => {
        const rows = state.tracked.filter(({ task }) => sameTextLanguage(taskLanguage(task), lang));
        const current = rows[0];
        const item = sources.find(source => sameTextLanguage(source.language, lang));
        const active = current?.task.state === 'completed' && item && !native.dirty && matchesInput(current, item) ? current : undefined;
        const previous = rows.find(row => row !== active && row.task.state === 'completed' &&
          row.history.runs.at(-1)?.outputs.some(output => output.asset_id));
        if (!current && !multi) return null;
        return <section key={languageIdentity(lang)} className="file-text-result module-stack">
          <h3>{displayLanguage(lang, tr)}</h3>
          {current ? <TaskStatus tr={tr} task={current.task} refresh={state.refresh} /> : <small>{tr('Awaiting generation', '等待生成')}</small>}
          {active && audioResult(active, lang, false)}
          {previous && audioResult(previous, lang, true)}
        </section>;
      })}
    </TextPanel>
    <AdvancedSettings title={tr('AI Configuration', 'AI 配置')}><FileTextConfiguration tr={tr} group={model} /></AdvancedSettings>
  </div>;
}

