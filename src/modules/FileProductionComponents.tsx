import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, ProgressBar } from '@fluentui/react-components';
import { Save20Regular } from '@fluentui/react-icons';
import { displayLanguage } from '../LanguageSelection';
import { exportAction, mediaUrl, projectCall, type ProductionStatus, type ReferenceAudio, type TaskRecord } from '../projectClient';
import { projectMessage } from '../projectMessages';
import type { Translate } from '../ui';
import { clockTime } from '../workspace';
import { AudioPlayback } from './AudioPlayback';

export function useTextProvider(enabled: boolean) {
  const [provider, setProvider] = useState<ProductionStatus | 'unavailable'>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try { const status = await projectCall('production_status', {}); if (active) setProvider(status); }
      catch { if (active) setProvider('unavailable'); }
      finally { if (active) timer = setTimeout(() => void refresh(), 1500); }
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [enabled]);
  return provider;
}

export function useCloudMediaConsent(tr: Translate, remote: boolean, provider: ProductionStatus | 'unavailable' | undefined,
  engine: string | undefined, input: unknown, kind: 'stt' | 'tts', disabled: boolean) {
  const [accepted, setAccepted] = useState<string>();
  const connection = engine && provider && provider !== 'unavailable' ? provider.cloud?.[engine] : undefined;
  const signature = JSON.stringify([connection?.generation, input]);
  const approved = Boolean(remote && connection?.configured && accepted === signature);
  const blocker = remote && !approved ? (!connection?.configured ? projectMessage(tr, 'credential_required') :
    tr('Approve this cloud request to continue.', '请确认此云端请求后继续。')) : undefined;
  return { blocker, approved, generation: approved ? connection?.generation : undefined, clear: () => setAccepted(undefined),
    control: remote ? <div className="module-stack">
      <Checkbox checked={approved} disabled={disabled || !connection?.configured}
        label={kind === 'stt' ? tr('Send extracted audio to OpenAI. API charges may apply.', '将提取的音频发送到 OpenAI。可能产生 API 费用。') :
          tr('Send the selected text to OpenAI for speech. API charges may apply.', '将所选文本发送到 OpenAI 生成语音。可能产生 API 费用。')}
        onChange={(_, value) => setAccepted(value.checked ? signature : undefined)} />
      <small>{kind === 'stt' ? tr('Only extracted audio and the selected language are sent.', '仅发送提取的音频和所选语言。') :
        tr('OpenAI uses a built-in AI-generated voice. Voice profiles stay local. Disclose AI-generated speech to your audience.',
          'OpenAI 使用内置 AI 合成声音。声音档案保留在本地。请向受众说明语音由 AI 生成。')}</small>
    </div> : null };
}

export const pending = (task: TaskRecord) => task.state === 'queued' || task.state === 'running';
export const taskLanguage = (task: TaskRecord) => String(task.requested_identity?.parameters.text_input_language ??
  task.requested_identity?.parameters.language ?? 'English');
const caption = (tr: Translate, task: TaskRecord) => ({
  queued: tr('Queued', '排队中'), running: tr('Running', '运行中'), completed: tr('Completed', '已完成'),
  failed: tr('Failed', '失败'), interrupted: tr('Interrupted', '已中断'), cancelled: tr('Cancelled', '已取消'),
})[task.state];

export function TaskStatus({ tr, task, name, refresh, needsReview }: { needsReview?:boolean; tr: Translate; task: TaskRecord; name?: string; refresh: () => void }) {
  const [error, setError] = useState<unknown>();
  const [cancelling, setCancelling] = useState(false);
  const elapsed = task.started_at ?
    ((task.finished_at ? Date.parse(task.finished_at) : Date.now()) - Date.parse(task.started_at)) / 1000 : 0;
  return <div className="file-text-status" role="status">
    <div className="file-text-header">
      <span>{[name, needsReview ? tr("Needs review","需要审核") : caption(tr, task), task.started_at ? clockTime(elapsed) : undefined].filter(Boolean).join(' · ')}</span>
      {pending(task) && <Button size="small" disabled={cancelling || task.cancel_requested}
        onClick={() => {
          setCancelling(true);
          setError(undefined);
          void projectCall('cancel_task', { task: task.id }).then(refresh, setError).finally(() => setCancelling(false));
        }}>{task.cancel_requested ? tr('Cancelling…', '正在取消…') : tr('Cancel Processing', '取消处理')}</Button>}
    </div>
    {task.state === 'running' && <ProgressBar value={task.progress ?? undefined}
      aria-label={name ?? tr('Processing progress', '处理进度')} />}
    {!needsReview && task.error_code && task.state !== 'cancelled' && <p role="alert">{task.error_code === 'save_conflict'
      ? tr('The project text changed while this job was running. Run the operation again with the latest text.',
        '处理期间项目文本已更改。请使用最新文本重新运行此操作。')
      : projectMessage(tr, task.error_code)}</p>}
    {task.state === 'completed' && task.requested_identity?.engine === 'kokoro-82m' &&
      <small>{tr('Standard AI Voice', '标准 AI 声音')} · {String(task.requested_identity.parameters.standard_voice ?? 'am_michael')}</small>}
    {task.state === 'completed' && task.requested_identity?.device === 'remote' && task.requested_identity.capability === 'tts' &&
      <small>{tr('AI-generated voice', 'AI 合成声音')} · {String(task.requested_identity.parameters.cloud_voice ?? 'alloy')}</small>}
    {task.state === 'cancelled' && task.requested_identity?.device === 'remote' && <small>
      {tr('A request already received by the provider may still incur charges.', '提供商已收到的请求仍可能产生费用。')}</small>}
    {error !== undefined && <p role="alert">{projectMessage(tr, error)}</p>}
  </div>;
}

export function ResultAudio({ tr, project, asset, language, multiple, visible }: {
  tr: Translate; project: string; asset: string; language: string; multiple: boolean; visible: boolean;
}) {
  const { audio, problem: waveError } = useProjectAudio(project, asset, visible);
  const [exportError, setExportError] = useState<unknown>();
  const [saved, setSaved] = useState<string>();
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  async function save() {
    if (lock.current) return;
    lock.current = true;
    setSaving(true);
    setExportError(undefined);
    const suffix = multiple ? '-' + displayLanguage(language, (english) => english)
      .replace(/[^\p{L}\p{N}-]+/gu, '-').replace(/-+$/, '').slice(0, 36) : '';
    try {
      const result = await exportAction({ kind: 'save_audio', project, asset, name: 'Voxora-Speech' + suffix + '.wav',
        chinese: tr('en', 'zh') === 'zh' });
      if (result.file) setSaved(result.file);
    } catch (error) { setExportError(error); }
    finally { lock.current = false; setSaving(false); }
  }
  return <div className="file-text-player module-stack">
    {waveError !== undefined && <small role="status">{tr('Waveform unavailable.', '波形不可用。')} {projectMessage(tr, waveError)}</small>}
    <AudioPlayback tr={tr} visible={visible} url={mediaUrl(project, asset)} audio={audio} compact
      label={tr('Produced audio preview', '生成音频预览')} seekLabel={tr('Seek generated audio', '定位生成音频')}
      action={<Button className="file-text-save-audio" icon={<Save20Regular />} disabled={saving} onClick={() => void save()}>
        {saving ? tr('Saving…', '正在保存…') : tr('Save Audio...', '保存音频…')}</Button>} />
    <small>{audio ? 'WAV · ' + (audio.sample_rate / 1000) + ' kHz · ' +
        (audio.channels === 1 ? tr('Mono', '单声道') : tr('Stereo', '立体声')) : 'WAV'}</small>
    {saved && <p role="status" className="voice-path">{tr('Saved audio to', '音频已保存至')} {saved}</p>}
    {exportError !== undefined && <p role="alert">{projectMessage(tr, exportError)}</p>}
  </div>;
}

export function useProjectAudio(project: string | undefined, asset: string | undefined, visible: boolean): { audio?: ReferenceAudio; problem?: unknown } {
  const [preview, setPreview] = useState<{ project: string; asset: string; audio?: ReferenceAudio; problem?: unknown }>();
  useEffect(() => {
    if (!visible || !project || !asset) return;
    let active = true;
    void projectCall('voice_audio', { project, asset }).then(audio => {
      if (active) setPreview({ project, asset, audio });
    }, problem => { if (active) setPreview({ project, asset, problem }); });
    return () => { active = false; };
  }, [project, asset, visible]);
  return preview && preview.project === project && preview.asset === asset ? preview : {};
}

