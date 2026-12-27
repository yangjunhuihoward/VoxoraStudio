import { useState } from 'react';
import { Button } from '@fluentui/react-components';
import { displayLanguage } from '../LanguageSelection';
import { useBackend } from '../backendDiagnostics';
import type { BackendSnapshot, RegistryModel } from '../backendClient';
import { useProject } from '../project';
import type { EngineSelection, VideoTab } from '../projectClient';
import { SelectField, type Translate } from '../ui';
import { KokoroVoice, activeModelSelection, selectionFor, useStudioSelection } from './WorkflowAI';
import { availableSelection, obsoleteTextSelection, compatibleTtsReplacement, retiredTtsRequirement } from '../workflowPreferences';

type TextCapability = 'stt' | 'llm' | 'tts';
type Inventory = NonNullable<BackendSnapshot['data']>;
type Engine = Inventory['engines'][number];

function isRemote(engine?: Engine) {
  return engine?.execution === 'cloud_api' || engine?.execution === 'custom_endpoint';
}

function bestRevision(models: RegistryModel[]) {
  return [...models].sort((a, b) => Number(!!b.active_revision) - Number(!!a.active_revision) || Number(b.ready) - Number(a.ready) ||
    Number(b.installed) - Number(a.installed) || b.revision.localeCompare(a.revision))[0];
}

const deviceChoices = ['auto', 'cpu', 'gpu'] as const;
const windowTimedStt = new Set(['canary-qwen-2.5b']);
export function sttSourceLabel(tr: Translate, value: string, fallback?: string | null) {
  if (value !== 'auto') return displayLanguage(value, tr);
  if (!fallback) return tr('Auto Detect', '自动检测');
  const language = displayLanguage(fallback, tr);
  return tr(`${language} (default)`, `${language}（默认）`);
}

function deviceIssues(engine?: Engine, model?: RegistryModel, snapshot?: Inventory | null) {
  const readiness = !model ? 'model' : !model.ready ? 'runtime' : undefined;
  if (model?.managed_package) {
    return { cpu: readiness ?? (!model.devices?.includes('cpu') ? 'unsupported' : undefined),
      gpu: readiness ?? (!model.devices?.includes('gpu') ? 'cuda' : undefined), auto: readiness };
  }
  const cpu = !engine?.devices?.includes('cpu') ? 'unsupported' : readiness;
  const gpu = engine && windowTimedStt.has(engine.id)
    ? readiness ?? (engine.devices?.includes('gpu') ? undefined : 'cuda')
    : !engine?.devices?.includes('gpu') ? 'unsupported' : readiness ??
    (snapshot?.hardware.runtimes.cuda_compatible_runtime === true ? undefined :
      snapshot?.hardware.runtimes.cuda_compatible_runtime === false ? 'hardware' : 'unverified');
  return { cpu, gpu, auto: cpu && gpu ? 'auto' : undefined };
}

function deviceNotice(tr: Translate, issue?: string) {
  switch (issue) {
    case 'unsupported': return tr('The selected engine does not support this device.', '所选引擎不支持此设备。');
    case 'model': return tr('Choose a model first.', '请先选择模型。');
    case 'runtime': return tr('The model or runtime is not ready.', '模型或运行时尚未就绪。');
    case 'hardware': return tr('No compatible GPU and runtime were detected.', '未检测到兼容的 GPU 和运行时。');
    case 'cuda': return tr('The selected runtime has no usable CUDA device.', '所选运行时没有可用的 CUDA 设备。');
    case 'unverified': return tr('GPU runtime compatibility has not been verified.', '尚未验证 GPU 运行时兼容性。');
    case 'auto': return tr('No compatible processing device is ready.', '没有已就绪的兼容处理设备。');
  }
}

export function useFileTextModel(tab: VideoTab | 'transcribe' | 'audio') {
  const { data } = useBackend();
  const llm = useStudioSelection('file', 'llm');
  const tts = useStudioSelection('file', 'tts');
  const stt = useStudioSelection('file', 'stt');
  const legacyLlm = useStudioSelection('file', 'text_polishing').effective;
  const legacyTranslation = useStudioSelection('file', 'translation').effective;
  const legacyVoice = useStudioSelection('file', 'voice_cloning').effective;
  const overrides = useProject().native.active?.draft.settings.engines;
  function group(capability: TextCapability, settings: typeof llm, legacy?: EngineSelection) {
    const operation = tab === 'transcribe' ? 'stt' : tab === 'audio' ? 'tts' : tab === 'polish' ? 'text_polishing' : 'translation';
    const engines = data?.engines.filter(row => row.capabilities.includes(capability) ||
      row.capabilities.includes(operation)) ?? [];
    const models = data?.models.filter(row => engines.some(engine => engine.id === row.engine_id) &&
      (row.capabilities.includes(operation) || (tab === 'audio' && row.capabilities.includes('voice_cloning')))) ?? [];
    const ready = models.filter(row => row.ready && row.installed &&
      !isRemote(engines.find(engine => engine.id === row.engine_id)));
    const single = ready.find(row => row.is_default) ??
      ((!models.some(row => row.is_default) || capability === 'llm') &&
        new Set(ready.map(row => `${row.engine_id}/${row.id}`)).size === 1 ? bestRevision(ready) : undefined);
    const stored = overrides?.[capability === 'stt' ? 'file:stt' : `file:text_${capability}`];
    const own = availableSelection(stored);
    const requirement = retiredTtsRequirement(stored);
    const replacement = requirement && compatibleTtsReplacement(data, capability, requirement);
    const inherited = capability === 'tts' ? legacy ?? settings.effective : settings.effective ?? legacy;
    const missingReplacement = (!!requirement && !replacement) || (!own && !inherited && settings.missingReplacement);
    const configured = obsoleteTextSelection(stored) || (!stored && obsoleteTextSelection(legacy)) ? undefined : requirement ? replacement : own ?? inherited ?? (missingReplacement ? undefined :
      selectionFor(engines.find(engine => engine.id === single?.engine_id), single, capability));
    const selection = activeModelSelection(models, configured);
    const model = models.find(row => row.id === selection?.model && row.engine_id === selection?.engine &&
      row.revision === selection?.model_revision);
    const engine = engines.find(row => row.id === selection?.engine);
    const cloud = isRemote(engine);
    const issues = deviceIssues(engine, model, data);
    const incompatibleDevice = Boolean(selection && engine && !cloud &&
      (selection.device === 'remote' || issues[selection.device]));
    const referenceRequired = !cloud && model?.capabilities.includes('voice_cloning') !== false;
    return { capability, engines, models, selection, model, engine, cloud, referenceRequired, incompatibleDevice, data, own, missingReplacement,
      mediaReady: data?.hardware.runtimes.ffmpeg_on_path === true };
  }
  return tab === 'transcribe' ? group('stt', stt) : tab === 'audio' ? group('tts', tts, legacyVoice) :
    group('llm', llm, tab === 'polish' ? legacyLlm : legacyTranslation);
}

export function FileTextConfiguration({ group, tr, disabled = false }: {
  group: ReturnType<typeof useFileTextModel>; tr: Translate; disabled?: boolean;
}) {
  const { native } = useProject();
  const { capability, engines, models, selection, model, own } = group;
  const [pendingEngine, setPendingEngine] = useState<string>();
  const engine = engines.find(item => item.id === (pendingEngine ?? selection?.engine));
  const providerLabel = (id: string) => {
    const entry = engines.find(row => row.id === id);
    if (!entry) return tr('Choose an engine', '选择引擎');
    const distinctEngines = engines.filter(row => row.provider_name === entry.provider_name).length;
    return distinctEngines > 1 && entry.provider_name !== entry.name
      ? `${entry.provider_name} · ${entry.name}` : entry.provider_name || entry.name;
  };
  const remote = isRemote(engine);
  const selectableModels = models.filter(item => (!item.package_removed || item.id === selection?.model) &&
    (item.ready || item.id === selection?.model || !isRemote(engines.find(row => row.id === item.engine_id))));
  const availableModels = selectableModels.filter(item => item.engine_id === engine?.id);
  const title = capability === 'stt' ? tr('Speech-to-Text (STT)', '语音转文本（STT）') :
    capability === 'llm' ? tr('Large Language Model (LLM)', '大型语言模型（LLM）')
    : tr('Text-to-Speech (TTS)', '文本转语音（TTS）');
  const save = (next?: EngineSelection) => native.setSetting('engines', previous => {
    const edited = { ...previous };
    const key = capability === 'stt' ? 'file:stt' : `file:text_${capability}`;
    if (next) edited[key] = next;
    else delete edited[key];
    return edited;
  });
  function choose(row?: RegistryModel, selectedEngine = engine) {
    const next = selectionFor(selectedEngine, row, capability);
    if (next) {
      const sameModel = selection?.engine === next.engine && selection.model === next.model;
      save({ ...next, device: isRemote(selectedEngine) ? 'remote' : sameModel ? selection.device : 'auto',
        parameters: sameModel ? selection.parameters : {} });
      setPendingEngine(undefined);
    }
  }
  const currentModel = engine?.id === model?.engine_id ? model : undefined;
  const modelKey = (row: RegistryModel) => capability !== 'llm' ? `${row.engine_id}:${row.id}` : row.id;
  const modelChoices = capability !== 'llm' ? selectableModels : availableModels;
  const issues = deviceIssues(engine, currentModel, group.data);
  return <section className="file-text-model module-stack" aria-label={title}>
    <div><h3>{title}</h3><small>{capability === 'stt' ? tr('Audio Transcription', '音频转录') : capability === 'llm' ? tr('Text Polishing and Translation', '文本润色和翻译')
      : remote ? tr('Speech generation with built-in voices', '使用内置声音生成语音')
        : engine?.id === 'kokoro-82m' ? tr('Standard AI Voice · US English / Mandarin', '标准 AI 声音 · 美式英语 / 普通话')
        : tr('Voice Cloning', '声音克隆')}</small></div>
    <div className="file-text-pair">
      <SelectField label={tr('Engine / Provider', '引擎／提供商')} value={engine?.id ?? ''}
        options={engines.filter(row => selectableModels.some(item => item.engine_id === row.id)).map(row => row.id)}
        disabled={disabled || !native.active || !models.length}
        optionLabel={providerLabel}
        onChange={id => {
          if (engine?.id === id) return;
          const rows = selectableModels.filter(row => row.engine_id === id);
          setPendingEngine(id);
          choose(rows.find(row => row.is_default) ?? bestRevision(rows), engines.find(row => row.id === id));
        }} />
      <SelectField label={tr('Model', '模型')} value={currentModel ? modelKey(currentModel) : ''}
        options={[...new Set(modelChoices.map(modelKey))]} disabled={disabled || !native.active || !modelChoices.length}
        optionUnavailable={id => {
          const row = bestRevision(modelChoices.filter(item => modelKey(item) === id));
          if (row && !row.ready && isRemote(engines.find(entry => entry.id === row.engine_id)))
            return tr('Verify model access in AI Manager → Cloud APIs.', '请在 AI 管理 → 云端 API 中验证模型访问权限。');
          return row && ((row.managed_package && !row.ready) || row.package_selectable === false)
            ? tr('Enable or verify this package in AI Manager.', '请在 AI 管理中启用或验证此包。') : undefined;
        }}
        optionLabel={id => {
          const row = bestRevision(modelChoices.filter(item => modelKey(item) === id));
          if (!row) return tr('Choose a model', '选择模型');
          return row.evaluation_only ? `${row.name} · ${tr('Evaluation only', '仅供评估')}` : row.name;
        }}
        onChange={id => {
          const row = bestRevision(modelChoices.filter(item => modelKey(item) === id));
          choose(row, engines.find(item => item.id === row?.engine_id));
        }} />
      {engine && !remote && <SelectField
        label={tr('Processing Device', '处理设备')} value={currentModel ? selection?.device ?? 'auto' : 'auto'}
        options={deviceChoices} disabled={disabled || !native.active}
        optionLabel={id => id === 'auto' ? tr('Auto', '自动') : id === 'gpu' && currentModel?.managed_package ? 'CUDA' : id.toUpperCase()}
        optionUnavailable={id => deviceNotice(tr, issues[id as typeof deviceChoices[number]])}
        onChange={id => { if (selection) save({ ...selection, device: id as EngineSelection['device'] }); }} />}
    </div>
    {currentModel?.engine_id === 'kokoro-82m' && selection &&
      <KokoroVoice selection={selection} save={save} disabled={disabled || !native.active} tr={tr} />}
    {remote && selection && currentModel?.cloud_voices?.length ? <SelectField label={tr('Built-in voice', '内置声音')}
      value={String(selection.parameters.cloud_voice ?? 'alloy')} options={currentModel.cloud_voices} disabled={disabled || !native.active}
      onChange={value => save({ ...selection, parameters: { ...selection.parameters, cloud_voice: value } })} /> : null}
    {remote && <small>{tr('Cloud processing', '云端处理')}</small>}
    {currentModel && windowTimedStt.has(currentModel.id) && <small>{tr(
      'Subtitle cues use the time ranges of the audio sent for transcription. Word timestamps are unavailable.',
      '字幕时间使用送去转录的音频范围。此模型不提供逐词时间戳。')}</small>}
    {capability === 'tts' && currentModel && !remote && <small role="status">
      {currentModel.ready ? tr('Installed and verified', '已安装并验证')
        : currentModel.installed ? tr('Installed, verification required', '已安装，待验证')
          : tr('Model files missing or incomplete', '模型文件缺失或不完整')}
      {engine?.devices?.includes('cpu') && !engine.devices?.includes('gpu') &&
        ` · ${tr('CPU runtime', 'CPU 运行时')}`}
    </small>}
    {currentModel?.evaluation_only && <small>{tr('Evaluation only pending commercial license clarification.',
      '在商业许可明确之前仅供评估。')}</small>}
    {group.missingReplacement && <small role="status">{tr(
      'The saved TTS model was discontinued. No compatible installed replacement is ready.',
      '已停用保存的 TTS 模型。没有已就绪的兼容本地替代模型。')}</small>}
    {own && <Button size="small" className="justify-self-start" appearance="subtle" disabled={disabled} onClick={() => {
      save(); setPendingEngine(undefined);
    }}>{tr('Use AI Defaults', '使用 AI 默认设置')}</Button>}
  </section>;
}
