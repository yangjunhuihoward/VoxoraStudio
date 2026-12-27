import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, ProgressBar } from '@fluentui/react-components';
import { useBackend } from '../backendDiagnostics';
import { languageIdentity } from '../LanguageSelection';
import { useProject } from '../project';
import { mediaUrl, projectCall, transientProjectError, type EngineSelection, type ProductionOperation, type ProductionRequest,
  type VoiceChoice, type TaskHistory, type TaskRecord, type Workflow } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { formatTime } from '../timedText';
import { Panel, type Translate } from '../ui';
import { AudioWaveform, clockTime, MediaPreviewPanel } from '../workspace';
import { useStudioSelection, voiceSelection } from './WorkflowAI';
import { useCloudMediaConsent, useTextProvider } from './FileProductionComponents';

type Tracked = { task: TaskRecord; history: TaskHistory };
const pending = (task?: TaskRecord) => task?.state === 'queued' || task?.state === 'running';

const transcriptJobs = new Set(['prototype:transcribe', 'prototype:polish', 'prototype:translate']);

function taskOnly(task: TaskRecord): Tracked {
  const params = task.requested_identity?.parameters;
  const source = params?.source_audio_asset ?? params?.source_video_asset;
  return { task, history: { task, inputs: typeof source === 'string' ? [{ asset_id: source, revision_id: null }] : [],
    attempts: [], events: [], runs: [] } };
}

export function useProductionDraft(enabled: boolean, tracked: Tracked[], video = false) {
  const { native } = useProject();
  const [reconciled, setReconciled] = useState<Set<string>>(() => new Set());
  const project = native.active?.info.id;
  const known = new Set(native.active?.draft.transcripts.flatMap(row => [row.revision_id, row.input_revision_id]));
  const unseen = tracked.filter(({ task, history }) => task.state === 'completed' && !reconciled.has(task.id) &&
    (video ? (transcriptJobs.has(task.operation) || task.operation === 'prototype:render_video') &&
      !!history.runs.at(-1)?.outputs.length : transcriptJobs.has(task.operation) && !history.outdated_inputs &&
      (!history.runs.length || history.runs.at(-1)?.outputs.some(ref => ref.revision_id && !known.has(ref.revision_id)))));
  const key = unseen.map(({ task }) => task.id).join('/');
  const recovering = transientProjectError(native.problem);
  useEffect(() => {
    if (!project || !key || !enabled || native.busy || native.dirty || (native.problem !== undefined && !recovering)) return;
    const reload = () => void native.reloadProduction(project).then(loaded => {
      if (loaded) setReconciled(previous => new Set([...previous, ...key.split('/')]));
    });
    if (!recovering) { reload(); return; }
    const timer = setTimeout(reload, 650);
    return () => clearTimeout(timer);
  }, [enabled, key, native, project, recovering]);
  return enabled && !!key && !native.dirty && (native.problem === undefined || recovering);
}

export function useProduction(enabled: boolean, input: Workflow['input'], documentTasks: boolean | 'audio' | 'video' = false) {
  const { native } = useProject();
  const project = enabled && native.available ? native.active?.info.id : undefined;
  const [snapshot, setSnapshot] = useState<{ project: string; tracked: Tracked[]; recent: Tracked[] }>();
  const [refresh, refreshNow] = useState(0);
  const [accepted, setAccepted] = useState<TaskRecord[]>([]);
  const revision = useRef(native.active?.info.revision);
  revision.current = native.active?.info.revision;
  useEffect(() => {
    if (!project) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const histories = new Map<string, { stamp: string; revision: number | undefined; history: TaskHistory }>();
    async function poll(id: string) {
      try {
        const tasks = await projectCall('tasks', { project: id, status: null, offset: 0 });
        if (documentTasks && tasks.length === 50) {
          let offset = tasks.length;
          while (alive) {
            const page = await projectCall('tasks', { project: id, status: null, offset });
            tasks.push(...page);
            if (page.length < 50) break;
            offset += page.length;
          }
        }
        const latest = new Map<string, TaskRecord>();
        const ordered = documentTasks === 'video' ? [...tasks].sort((a, b) => b.created_at.localeCompare(a.created_at)) : tasks;
        for (const task of ordered) {
          if (!task.operation.startsWith('prototype:')) continue;
          if (documentTasks === 'audio' && task.operation !== 'prototype:transcribe') continue;
          if (documentTasks === true && !['prototype:speak', 'prototype:polish', 'prototype:translate'].includes(task.operation)) continue;
          const language = task.operation === 'prototype:transcribe' ? '' :
            task.requested_identity?.parameters.text_input_language ?? task.requested_identity?.parameters.language ??
              task.requested_identity?.parameters.action ?? '';
          const textSpeech = documentTasks === true && task.operation === 'prototype:speak';
          const key = documentTasks ? `${task.operation}:${task.requested_identity?.parameters.source_audio_asset ??
            task.requested_identity?.parameters.source_video_asset ?? ''}:${textSpeech ? languageIdentity(String(language)) : language}` : task.operation;
          if (!latest.has(key)) latest.set(key, task);
          if (documentTasks === 'video' && task.operation === 'prototype:render_video' &&
              task.state === 'completed' && (task.requested_identity?.parameters.video_mode ?? 'polish') === 'polish') {
            latest.set(`render:${task.id}`, task);
          }
          if (documentTasks && ['prototype:speak', 'prototype:render_video', 'prototype:video_tool'].includes(task.operation) &&
              task.state === 'completed' && !latest.has(key + ':audio')) {
            latest.set(key + ':audio', task);
          } else if (textSpeech && task.state === 'completed' && !latest.has(key + ':previous-audio')) {
            latest.set(key + ':previous-audio', task);
          }
        }
        const version = revision.current;
        const tracked = await Promise.all([...new Set(latest.values())].map(async task => {
          if (documentTasks && pending(task)) return taskOnly(task);
          const cached = histories.get(task.id);
          if (cached?.stamp === task.updated_at && cached.revision === version) return { task, history: cached.history };
          try {
            const history = await projectCall('task_history', { task: task.id, offset: 0 });
            histories.set(task.id, { stamp: history.task.updated_at, revision: version, history });
            return { task: history.task, history };
          } catch {
            // A missing history response must not retain the last running state.
            return taskOnly(task);
          }
        }));
        if (alive) {
          setSnapshot({ project: id, tracked, recent: documentTasks === 'video' ? ordered.map(taskOnly) : [] });
          const seen = new Set(tasks.map(task => task.id));
          setAccepted(previous => previous.filter(task => task.project_id === id && !seen.has(task.id)));
        }
      } finally {
        if (alive) timer = setTimeout(() => void poll(id).catch(() => {}), 1200);
      }
    }
    void poll(project).catch(() => {});
    return () => { alive = false; clearTimeout(timer); };
  }, [project, refresh, documentTasks]);
  const polled = snapshot && snapshot.project === project ? snapshot.tracked : [];
  const tracked = [...accepted.filter(task => task.project_id === project && !polled.some(row => row.task.id === task.id))
    .map(taskOnly), ...polled];
  const asset = input !== 'text' && native.selected?.mime.startsWith(input + '/') &&
    native.selected.availability === 'ready' ? native.selected.id : undefined;
  const draft = native.active?.draft;
  const forMedia = (stage: string, language?: string) => draft?.transcripts.find(item =>
    item.stage === stage && item.asset_id === (asset ?? null) && (!language || item.language === language));
  const source = forMedia('source');
  const corrected = forMedia('corrected');
  const polished = forMedia('polished');
  const outputs = (operation: ProductionOperation) => tracked.find(item => item.task.operation === `prototype:${operation}` &&
    (asset ? item.history.inputs.some(ref => ref.asset_id === asset) : !item.history.inputs.some(ref => ref.asset_id)));
  const clip = (item?: Tracked) => item?.task.state === 'completed' && !item.history.outdated_inputs &&
    item.history.inputs.every(ref => !ref.revision_id || draft?.transcripts.some(row => row.revision_id === ref.revision_id)) &&
    !native.dirty ? item.history.runs.at(-1)?.outputs ?? [] : [];
  const rendered = clip(outputs('synchronize'));
  const extract = clip(outputs('extract'))[0]?.asset_id ?? undefined;
  const speech = clip(outputs('speak'))[0]?.asset_id ?? undefined;
  function clearSource(jobs: Tracked[]) {
    const taskIds = new Set(jobs.filter(({ task }) => pending(task) && !task.cancel_requested).map(({ task }) => task.id));
    void Promise.allSettled([...taskIds].map(task => projectCall('cancel_task', { task })));
    native.setSetting('active_asset_id', null);
  }
  return { tracked, recent: snapshot?.project === project ? snapshot?.recent ?? [] : [], project, asset, source, corrected, polished, forMedia, outputs, clip,
    rendered: { audio: rendered[0]?.asset_id ?? speech, extracted: extract, video: rendered[1]?.asset_id ?? undefined },
    remember: (task: TaskRecord) => setAccepted(previous => [...previous.filter(row => row.id !== task.id), task]),
    refresh: () => refreshNow(value => value + 1), clearSource };
}

export function useProductionModels(studio: 'file' | 'live', voiceProfile?: VoiceChoice) {
  const { data } = useBackend();
  const sttPreference = useStudioSelection(studio, 'stt').effective;
  const polishing = useStudioSelection(studio, 'text_polishing').effective;
  const translationOverride = useStudioSelection(studio, 'translation').effective;
  const { effective: cloning, missingReplacement: missingCloning } = useStudioSelection(studio, 'voice_cloning');
  const llm = useStudioSelection(studio, 'llm').effective;
  const { effective: tts, missingReplacement: missingTts } = useStudioSelection(studio, 'tts');
  function allows(selection: typeof llm, capability: string) {
    const model = data?.models.find(model => model.engine_id === selection?.engine && model.id === selection?.model &&
      model.revision === selection?.model_revision);
    return model?.capabilities.includes(capability);
  }
  const capability = (selection: typeof llm, key: string) => selection && allows(selection, key)
    ? { ...selection, capability: key } : undefined;
  const configuredVoice = cloning ?? capability(tts, 'voice_cloning');
  const voice = voiceProfile ? (configuredVoice ?? (!tts && !missingTts && !missingCloning ? voiceSelection(data, 'voice_cloning') : undefined)) : undefined;
  return {
    stt: voiceSelection(data, 'stt', sttPreference), polish: polishing ?? capability(llm, 'text_polishing'),
    translation: translationOverride ?? capability(llm, 'translation'), voice,
    unsupportedVoice: Boolean((tts || missingTts || missingCloning) && !voice && voiceProfile),
    ready: (selection: typeof llm) => data?.models.some(model => model.engine_id === selection?.engine &&
      model.id === selection?.model && model.revision === selection?.model_revision && model.ready),
  };
}

export function ProductionJobs({ tr, studio, workflow, access, voiceProfile }: {
  tr: Translate; studio: 'file' | 'live'; workflow: Workflow; access: ReturnType<typeof useProduction>;
  voiceProfile?: VoiceChoice;
}) {
  const { native } = useProject();
  const { data } = useBackend();
  const models = useProductionModels(studio, voiceProfile);
  const [problem, setProblem] = useState<unknown>();
  const [submitting, setSubmitting] = useState<ProductionOperation>();
  const [cloud, setCloud] = useState<string>();
  const { project, asset, source, corrected, polished, outputs, clip, rendered } = access;
  const language = native.active?.draft.settings.dubbing_language ?? 'English';
  const base = corrected ?? source;
  const narration = access.forMedia('translated', language) ?? polished ?? base;
  const video = workflow.input === 'video';
  const text = workflow.input === 'text';
  const speechOp = video ? 'synthesize' : 'speak';
  const voiceRun = outputs(speechOp)?.history.runs.at(-1);
  const identity = voiceRun?.actual_identity;
  const generated = identity?.parameters.voice_profile === voiceProfile?.id &&
    identity?.model_revision === models.voice?.model_revision && identity?.parameters.language === language
    ? clip(outputs(speechOp)) : [];
  const readyAudio = data?.hardware.runtimes.ffmpeg_on_path === true;
  const locked = !!submitting || !!native.busy || native.dirty;
  const remote = (model?: EngineSelection) => model?.engine === 'openai-responses';
  const usesCloud = remote(models.stt) || remote(models.polish) || remote(models.translation);
  const provider = useTextProvider(usesCloud && native.available);
  const connection = provider && provider !== 'unavailable' ? provider.cloud?.['openai-responses'] : undefined;
  const sttConsent = useCloudMediaConsent(tr, remote(models.stt), provider, models.stt?.engine,
    [models.stt, asset, native.active?.draft.settings.source], 'stt', locked);
  const textConsent = JSON.stringify([connection?.generation, models.polish, models.translation, base?.revision_id,
    polished?.revision_id, workflow.targets, native.active?.draft.terms]);
  const approved = !!connection?.configured && cloud === textConsent;
  const audioAsset = rendered.audio ?? rendered.extracted;
  const audio = useMemo(() => project && audioAsset ? { name: 'WAV', type: 'audio/wav', size: 0,
    url: mediaUrl(project, audioAsset), project, asset: audioAsset } : null, [audioAsset, project]);
  const videoAsset = rendered.video;
  const videoOutput = useMemo(() => project && videoAsset ? { name: 'MP4', type: 'video/mp4', size: 0,
    url: mediaUrl(project, videoAsset), project, asset: videoAsset } : null, [videoAsset, project]);

  const known = new Set(native.active?.saved.transcripts.flatMap(item => [item.revision_id, item.input_revision_id]));
  const newText = (['transcribe', 'polish', 'translate'] as const).some(operation => {
    const current = outputs(operation);
    const result = current?.history.runs.at(-1)?.outputs[0]?.revision_id;
    return result && current?.task.state === 'completed' && !current.history.outdated_inputs && !known.has(result);
  });
  const refreshed = useState(new Set<string>())[0];
  useEffect(() => {
    if (!project || !newText || locked) return;
    const key = access.tracked.map(row => row.task.updated_at).join('/');
    if (refreshed.has(key)) return;
    refreshed.add(key);
    void native.reloadProduction(project);
  }, [project, newText, locked, access.tracked, native, refreshed]);

  async function start(operation: ProductionOperation, extra: Partial<ProductionRequest> = {}) {
    if (locked || !project) return;
    setSubmitting(operation);
    setProblem(undefined);
    try {
      await projectCall('production_job', { project, payload: {
        request_id: crypto.randomUUID(), operation, asset_id: asset, ...extra,
      } });
      access.refresh();
    } catch (error) { setProblem(error); }
    finally { setSubmitting(undefined); }
  }

  if (!project || (!text && !asset)) return null;
  const titles: Record<ProductionOperation, string> = {
    video_tool: tr('Process video','处理视频'),
    render_video: tr('Generate Video', '生成视频'), preview_video: tr('Prepare Playback', '准备播放'),
    transcribe: tr('Generate transcription', '生成转录'), polish: tr('Polish English', '润色英语'),
    translate: tr('Translate reviewed text', '翻译已审阅文本'), synthesize: tr('Generate cloned speech', '生成克隆语音'),
    synchronize: tr('Synchronize and render MP4', '同步并渲染 MP4'), speak: tr('Generate audio', '生成音频'),
    extract: tr('Extract audio', '提取音频'),
    supporting_vision: tr('Process video or image', '处理视频或图像'),
  };
  const states = { queued: tr('Queued', '排队中'), running: tr('Running', '运行中'), completed: tr('Completed', '已完成'),
    failed: tr('Failed', '失败'), interrupted: tr('Interrupted', '已中断'), cancelled: tr('Cancelled', '已取消') };
  const blocked = (operation: ProductionOperation) => locked || pending(outputs(operation)?.task) || false;
  const wantPolish = !text && workflow.options.includes('polish');
  const wantTranslation = !text && workflow.options.some(option => ['localize', 'localizeAudio'].includes(option));
  const canSpeak = !!voiceProfile?.reference_ready && !!narration?.revision_id &&
    narration.segments.some(segment => segment.text.trim()) && models.ready(models.voice);

  function generateCues() {
    const revision = narration?.revision_id;
    if (!revision) return;
    native.edit(draft => ({
      ...draft, settings: { ...draft.settings, subtitle_source: narration.language, subtitle_input_revision_id: revision },
      subtitles: narration.segments.flatMap(segment => segment.start_ms === null || segment.end_ms === null || !segment.text.trim() ? [] : [{
        id: crypto.randomUUID(), text: segment.text, translation: '', start: formatTime(segment.start_ms, 'VTT'),
        end: formatTime(segment.end_ms, 'VTT'), input_revision_id: revision, input_segment_id: segment.id,
      }]),
    }));
  }

  return <Panel title={tr('Processing', '处理')}>
    <div className="module-stack">
      <div className="action-row">
        {!text && <Button appearance="primary" disabled={!readyAudio || !models.ready(models.stt) || !!source || !!sttConsent.blocker || blocked('transcribe')}
          onClick={() => { void start('transcribe', { selection: models.stt, language: native.active?.draft.settings.source,
            approved: sttConsent.approved, cloud_generation: sttConsent.generation }); sttConsent.clear(); }}>
          {titles.transcribe}</Button>}
        {video && workflow.options.includes('extract') && readyAudio && <Button disabled={blocked('extract')}
          onClick={() => void start('extract')}>{titles.extract}</Button>}
        {((text && narration) || voiceProfile) && <Button appearance={text ? 'primary' : 'secondary'}
          disabled={!readyAudio || !canSpeak || blocked(speechOp)}
          onClick={() => void start(speechOp, { selection: models.voice, revision_id: narration?.revision_id ?? undefined,
            voice_id: voiceProfile?.id, language })}>
          {generated.length ? tr('Regenerate audio', '重新生成音频') : titles[speechOp]}</Button>}
        {video && generated.length > 0 && <Button disabled={blocked('synchronize')}
          onClick={() => void start('synchronize', { revision_id: narration?.revision_id ?? undefined,
            upstream_task: outputs('synthesize')?.task.id })}>{titles.synchronize}</Button>}
        {!text && workflow.options.includes('captions') && <Button
          disabled={!narration?.segments.some(segment => segment.start_ms !== null) || !!native.active?.draft.subtitles.length || locked}
          onClick={generateCues}>{tr('Generate subtitle cues from timed text', '从带时间戳的文本生成字幕')}</Button>}
      </div>
      {!text && sttConsent.control}
      {!text && !models.ready(models.stt) && <small>{tr('Choose a ready STT model to transcribe.', '选择已就绪的语音识别模型以转录。')}</small>}
      {voiceProfile && !canSpeak && voiceProfile.reference_ready && !models.unsupportedVoice && <small>{tr('Voice generation needs text, a ready TTS model, and a saved voice with reference text.',
        '生成语音需要文本、已就绪的语音合成模型以及含参考文本的已保存声音。')}</small>}
      {voiceProfile && !voiceProfile.reference_ready && <p role="alert">{projectMessage(tr, 'voice_reference_required')}</p>}
      {models.unsupportedVoice && <p role="alert">{tr('The selected TTS model does not support voice cloning.',
        '所选语音合成模型不支持声音克隆。')}</p>}
      {(wantPolish || wantTranslation) && <div className="module-stack">
        {(remote(models.polish) || remote(models.translation)) && <Checkbox checked={approved} disabled={!connection?.configured}
          onChange={(_, value) => setCloud(value.checked ? textConsent : undefined)}
          label={tr('Send text and glossary to OpenAI for this request. API charges may apply.', '本次请求将发送文本和术语表至 OpenAI。可能产生 API 费用。')} />}
        <div className="action-row">
          {wantPolish && <Button disabled={remote(models.polish) && !approved || !models.ready(models.polish) || !base?.revision_id || blocked('polish')}
            onClick={() => { setCloud(undefined); void start('polish', { selection: models.polish,
              revision_id: base?.revision_id ?? undefined, approved: remote(models.polish) && approved,
              cloud_generation: remote(models.polish) ? connection?.generation : undefined }); }}>{titles.polish}</Button>}
          {wantTranslation && workflow.targets.map(target => <Button key={target}
            disabled={remote(models.translation) && !approved || !models.ready(models.translation) || !(polished ?? base)?.revision_id || blocked('translate')}
            onClick={() => { setCloud(undefined); void start('translate', { selection: models.translation,
              revision_id: (polished ?? base)?.revision_id ?? undefined, language: target, approved: remote(models.translation) && approved,
              cloud_generation: remote(models.translation) ? connection?.generation : undefined }); }}>
            {titles.translate} · {target}</Button>)}
        </div>
      </div>}
      {(Object.keys(titles) as ProductionOperation[]).map(operation => {
        const task = outputs(operation)?.task;
        if (!task) return null;
        const elapsed = task.started_at ? Math.max(0,
          (task.finished_at ? Date.parse(task.finished_at) : Date.now()) - Date.parse(task.started_at)) / 1000 : 0;
        return <div className="action-row production-progress" key={task.id} role="status">
          <span>{titles[operation]} · {states[task.state]}{task.started_at && ` · ${clockTime(elapsed)}`}
            {task.error_code && ` · ${projectMessage(tr, task.error_code)}`}</span>
          {task.state === 'running' && <ProgressBar value={task.progress ?? undefined} aria-label={titles[operation]} />}
          {pending(task) && <Button size="small" disabled={task.cancel_requested} onClick={() => {
            void projectCall('cancel_task', { task: task.id }).then(access.refresh, setProblem);
          }}>{tr('Cancel processing', '取消处理')}</Button>}
        </div>;
      })}
      {problem !== undefined && <p role="alert">{projectMessage(tr, problem)}</p>}
      {video && !rendered.video && generated.map((item, index) => item.asset_id && <audio key={item.asset_id}
        controls preload="none" aria-label={`${tr('Generated speech segment', '生成语音片段')} ${index + 1}`}
        src={mediaUrl(project, item.asset_id)} />)}
      {audio && <><audio controls aria-label={tr('Produced audio preview', '生成音频预览')} src={audio.url} />
        <AudioWaveform file={audio} label={tr('Produced audio waveform', '生成音频波形')} tr={tr} /></>}
      {videoOutput && <MediaPreviewPanel tr={tr} title={tr('Rendered MP4 preview', '渲染后的 MP4 预览')} file={videoOutput} />}
    </div>
  </Panel>;
}
