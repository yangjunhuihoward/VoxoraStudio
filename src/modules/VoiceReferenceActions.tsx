import { useEffect, useState } from 'react';
import { Button, Field, Input, ProgressBar } from '@fluentui/react-components';
import { useBackend } from '../backendDiagnostics';
import { mediaUrl, projectCall, type EngineSelection, type TaskHistory } from '../projectClient';
import { projectMessage } from '../projectMessages';
import type { Translate } from '../ui';

export function VoiceReferenceActions({ tr, project, asset, authorized, profile, language, reference, clone,
  stt, applyText }: {
  tr: Translate; project?: string; asset?: string; authorized: boolean; profile?: string; language: string;
  reference: string; clone?: EngineSelection; stt?: EngineSelection; applyText: (text: string) => void;
}) {
  const { data } = useBackend();
  const [sample, setSample] = useState('This is a test of my saved voice.');
  const [task, setTask] = useState<{ id: string; operation: 'transcribe_reference' | 'test_voice' }>();
  const [history, setHistory] = useState<TaskHistory & { task: { state: string; progress: number | null; error_code: string | null } }>();
  const [problem, setProblem] = useState<unknown>();
  const [submitting, setSubmitting] = useState(false);
  const id = task?.id;
  useEffect(() => {
    if (!project || !asset) return;
    let active = true;
    async function resume(projectId: string) {
      const tasks = await projectCall('tasks', { project: projectId, status: null, offset: 0 });
      for (const row of tasks) {
        const operation = row.operation === 'prototype:test_voice' ? 'test_voice'
          : row.operation === 'prototype:transcribe_reference' ? 'transcribe_reference' : undefined;
        if (!operation || !active) continue;
        const history = await projectCall('task_history', { task: row.id, offset: 0 });
        if (!active) return;
        if (!history.inputs.some(input => input.asset_id === asset)) continue;
        const voiceId = history.runs.at(-1)?.actual_identity?.parameters.voice_profile ??
          row.requested_identity?.parameters.voice_profile;
        if (profile && voiceId && voiceId !== profile) continue;
        setTask(current => current ?? { id: row.id, operation });
        return;
      }
    }
    void resume(project).catch(() => {});
    return () => { active = false; };
  }, [project, asset, profile]);
  useEffect(() => {
    if (!id) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await projectCall('task_history', { task: id!, offset: 0 });
        if (!active) return;
        setHistory(result);
        if (result.task.state === 'queued' || result.task.state === 'running') timer = setTimeout(() => void poll(), 750);
      } catch (error) {
        if (active) { setProblem(error); setTask(undefined); }
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [id]);

  const ready = (selection?: EngineSelection) => data?.models.some(model =>
    model.engine_id === selection?.engine && model.id === selection?.model &&
    model.revision === selection?.model_revision && model.ready);
  const mediaReady = data?.hardware.runtimes.ffmpeg_on_path !== false;
  const phase = history?.task.state;
  const pending = submitting || Boolean(task && (!phase || phase === 'queued' || phase === 'running'));
  const speech = task?.operation === 'test_voice' && phase === 'completed' ? history?.runs.at(-1)?.outputs[0]?.asset_id : null;

  async function run(operation: 'transcribe_reference' | 'test_voice', selection?: EngineSelection) {
    if (!project || !asset || !selection || pending) return;
    setProblem(undefined);
    setTask(undefined);
    setHistory(undefined);
    setSubmitting(true);
    try {
      const job = await projectCall('production_job', { project, payload: {
        request_id: crypto.randomUUID(), operation, asset_id: asset, voice_id: profile, selection, language,
        ...(operation === 'test_voice' ? { reference_text: reference, sample_text: sample, approved: authorized } : {}),
      } });
      setTask({ id: job.id, operation });
    } catch (error) { setProblem(error); }
    finally { setSubmitting(false); }
  }

  return <>
    <Field label={tr('Test sentence', '测试语句')}><Input value={sample} maxLength={2048}
      onChange={(_, value) => setSample(value.value)} /></Field>
    <div className="action-row">
      <Button disabled={!project || !asset || !ready(stt) || !mediaReady || pending}
        onClick={() => void run('transcribe_reference', stt)}>{tr('Transcribe reference', '转录参考')}</Button>
      <Button disabled={!project || !asset || !authorized || !reference.trim() || !sample.trim() || !ready(clone) || !mediaReady || pending}
        onClick={() => void run('test_voice', clone)}>{tr('Test generated speech', '测试生成语音')}</Button>
      {id && pending && <Button onClick={() => void projectCall('cancel_task', { task: id }).catch(setProblem)}>
        {tr('Cancel processing', '取消处理')}</Button>}
    </div>
    {pending && <ProgressBar value={history?.task.progress ?? undefined} aria-label={tr('Processing voice reference', '正在处理声音参考')} />}
    {phase === 'completed' && task?.operation === 'transcribe_reference' && history?.reference_text &&
      <div className="module-stack">
        <p>{history.reference_text}</p>
        <Button onClick={() => applyText(history.reference_text!)}>{tr('Use transcribed text', '使用转录文本')}</Button>
      </div>}
    {speech && project && <audio controls src={mediaUrl(project, speech)} aria-label={tr('Generated voice test', '生成语音测试')} />}
    {(problem !== undefined || history?.task.error_code) &&
      <p role="alert">{projectMessage(tr, problem ?? history?.task.error_code)}</p>}
  </>;
}
