import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox } from '@fluentui/react-components';
import { useBackend } from '../backendDiagnostics';
import { mediaUrl, projectCall, type VoiceReference } from '../projectClient';
import { projectMessage } from '../projectMessages';
import type { Translate } from '../ui';
import { AudioPlayback } from './AudioPlayback';
import { wholeReference, type TrimRange } from './VoiceTrimSelection';

export function VoiceReferenceEditor({ tr, project, current, original, originalAsset, visible, clear, applied, reset, disabled }: {
  tr: Translate; project: string; current: VoiceReference; original?: VoiceReference; originalAsset?: string;
  visible: boolean; clear: () => void; applied: (audio: VoiceReference, restore: boolean) => void;
  reset?: () => void; disabled?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [source, setSource] = useState<VoiceReference>();
  const [selection, setSelection] = useState<{ asset: string; range: TrimRange }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const audio = source ?? current;
  const range = selection?.asset === audio.asset_id ? selection.range : wholeReference(audio.duration);
  const whole = range.start === 0 && range.end === audio.duration;
  const blocked = busy || disabled;
  async function useOriginal() {
    if (!original && !originalAsset) return;
    setBusy(true);
    setError(undefined);
    try {
      setSource(original ?? { ...(await projectCall('voice_audio', { project, asset: originalAsset! })), asset_id: originalAsset! });
      setSelection(undefined);
    } catch (failure) { setError(failure); }
    finally { setBusy(false); }
  }
  async function apply() {
    setBusy(true);
    setError(undefined);
    try {
      const result = whole ? audio : await projectCall('trim_voice_audio', { project, asset: audio.asset_id, payload: range });
      setSource(undefined);
      setSelection(undefined);
      setEditing(false);
      applied(result, Boolean(source && whole));
    } catch (failure) { setError(failure); }
    finally { setBusy(false); }
  }
  function resetSelection() {
    setSelection(undefined);
    setSource(undefined);
    reset?.();
  }
  const seek = tr('Seek reference audio', '定位参考音频');
  return <>
    <AudioPlayback key={audio.asset_id} tr={tr} visible={visible} url={mediaUrl(project, audio.asset_id)} audio={audio}
      className="voice-waveform" hideVolume label={tr('Reference audio', '参考音频')} seekLabel={seek}
      trim={editing ? { range, change: next => !blocked && setSelection({ asset: audio.asset_id, range: next }) } : undefined}
      action={<Button disabled={blocked} onClick={clear}>{tr('Clear Current Audio', '清除当前音频')}</Button>} />
    {editing ? <>
      <output className="voice-trim-times" aria-label={tr('Selection times', '选区时间')}>
        {tr('Start', '起点')} {range.start.toFixed(2)} s · {tr('End', '终点')} {range.end.toFixed(2)} s · {tr('Selected', '选中')} {(range.end - range.start).toFixed(2)} s
      </output>
      <div className="action-row">
        <Button appearance="primary" disabled={blocked || (whole && !source)} onClick={() => void apply()}>
          {tr('Apply Trim', '应用裁剪')}</Button>
        <Button disabled={blocked} onClick={resetSelection}>{tr('Reset', '重置')}</Button>
        {(original || originalAsset) && <Button disabled={blocked || Boolean(source)} onClick={() => void useOriginal()}>
          {tr('Use Original Recording', '使用原始录音')}</Button>}
      </div>
      {source && <small>{tr('Editing the original recording. Apply to use this selection.', '正在编辑原始录音。应用后将使用此选区。')}</small>}
    </> : <div className="voice-trim-action">
      <Button appearance="secondary" disabled={blocked} onClick={() => setEditing(true)}>{tr('Trim Audio', '裁剪音频')}</Button>
    </div>}
    {error !== undefined && <p role="alert">{projectMessage(tr, error)}</p>}
  </>;
}

export function TrimTranscriptReview({ tr, project, asset, reviewed, review, updateText, manualOnly }: {
  tr: Translate; project: string; asset: string; reviewed: boolean; review: (value: boolean) => void;
  updateText: (text: string) => void; manualOnly?: boolean;
}) {
  const { data } = useBackend();
  const [job, setJob] = useState<string>();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  const [suggestion, setSuggestion] = useState<string>();
  const attempted = useRef(false);
  const mounted = useRef(false);
  const available = data?.models.filter(item => item.ready && item.capabilities.includes('stt') &&
    data.engines.some(engine => engine.id === item.engine_id && engine.execution.startsWith('local_') && engine.devices?.includes('cpu'))) ?? [];
  const model = available.find(item => item.is_default) ?? available[0];
  const engine = data?.engines.find(item => item.id === model?.engine_id && item.execution.startsWith('local_'));
  const adapter = engine?.adapter_id;
  const provider = engine?.provider_id;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function transcribe() {
    if (!model || !engine || !adapter || !provider || pending) return;
    setPending(true);
    setProblem(undefined);
    setSuggestion(undefined);
    try {
      const task = await projectCall('production_job', { project, payload: {
        request_id: crypto.randomUUID(), operation: 'transcribe_reference', asset_id: asset, language: 'auto',
        selection: { engine: engine.id, provider, adapter, model: model.id, model_revision: model.revision, capability: 'stt', device: 'cpu', parameters: {} },
      } });
      if (mounted.current) setJob(task.id);
    } catch (error) { if (mounted.current) { setProblem(error); setPending(false); } }
  }
  useEffect(() => {
    if (!manualOnly && !attempted.current && model && engine && adapter && provider) {
      attempted.current = true;
      void transcribe();
    }
  });
  useEffect(() => {
    if (!job) return;
    let active = true;
    let timeout: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const history = await projectCall('task_history', { task: job!, offset: 0 });
        if (!active) return;
        if (history.task.state === 'queued' || history.task.state === 'running') {
          timeout = setTimeout(() => void poll(), 500);
          return;
        }
        if (history.task.state === 'completed' && history.reference_text) setSuggestion(history.reference_text);
        else if (history.task.state !== 'cancelled') setProblem(history.task.error_code ?? 'worker_failed');
      } catch (error) { if (active) setProblem(error); }
      if (active) { setJob(undefined); setPending(false); }
    }
    void poll();
    return () => { active = false; clearTimeout(timeout); };
  }, [job]);
  return <div className="module-stack">
    {pending && <small role="status">{tr('Transcribing the edited audio locally…', '正在本地转录编辑后的音频…')}</small>}
    {pending && job && <div className="action-row"><Button onClick={() => void projectCall('cancel_task', { task: job }).catch(setProblem)}>
      {tr('Cancel transcription', '取消转录')}</Button></div>}
    {suggestion && <div className="module-stack">
      <p>{suggestion}</p>
      <div className="action-row"><Button onClick={() => { updateText(suggestion); review(false); setSuggestion(undefined); }}>
        {tr('Use Suggested Transcript', '使用建议的转录')}</Button></div>
    </div>}
    {!pending && <div className="action-row"><Button disabled={!model || !engine || !adapter || !provider} onClick={() => void transcribe()}>
      {tr('Regenerate Transcript', '重新生成转录')}</Button></div>}
    {(!model || !engine) && <small>{tr('A local transcription model is unavailable. Review and update the text manually.',
      '本地转录模型不可用。请手动核对并更新文本。')}</small>}
    {problem !== undefined && <p role="alert">{projectMessage(tr, problem)}</p>}
    <Checkbox checked={reviewed} onChange={(_, value) => review(value.checked === true)}
      label={tr('I checked that the reference text matches the edited audio.', '我已核对参考文本与编辑后的音频一致。')} />
  </div>;
}
