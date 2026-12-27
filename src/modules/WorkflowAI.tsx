import { languageIdentity } from '../LanguageSelection';
import { useState } from 'react';
import { Button, Field, Textarea } from '@fluentui/react-components';
import { useBackend } from '../backendDiagnostics';
import { useProject } from '../project';
import type { EngineSelection, Workflow } from '../projectClient';
import { SelectField, translateLabel, type Translate } from '../ui';
import { AdvancedSettings } from '../workspace';
import { profileLabels } from '../workflow';
import { availableSelection, compatibleTtsReplacement, inheritedSelection, isRetiredTts, pendingTtsDefault,
  retiredTtsRequirement, selectionFor, updatePreferences, useWorkflowPreferences, type DefaultScope } from '../workflowPreferences';
import type { BackendSnapshot, RegistryModel } from '../backendClient';

const kokoroVoices = [
  'am_michael', 'am_adam', 'am_echo', 'am_eric', 'am_fenrir', 'am_liam', 'am_onyx', 'am_puck', 'am_santa',
  'af_alloy', 'af_aoede', 'af_bella', 'af_heart', 'af_jessica', 'af_kore', 'af_nicole', 'af_nova', 'af_river', 'af_sarah', 'af_sky',
];

const mandarinVoices = ['zm_yunxi', 'zm_yunjian', 'zm_yunxia', 'zm_yunyang',
  'zf_xiaobei', 'zf_xiaoni', 'zf_xiaoxiao', 'zf_xiaoyi'];

export function standardVoice(selection: EngineSelection | undefined, language: string) {
  if (selection?.engine !== 'kokoro-82m') return selection?.parameters.standard_voice;
  return languageIdentity(language).split('-')[0] === 'zh'
    ? selection.parameters.mandarin_voice ?? 'zm_yunxi' : selection.parameters.standard_voice ?? 'am_michael';
}

export function KokoroVoice({ selection, save, disabled, tr }: {
  selection: EngineSelection; save: (value: EngineSelection) => void; disabled: boolean; tr: Translate;
}) {
  return <><SelectField label={tr('Standard AI Voice', '标准 AI 声音')} disabled={disabled}
    value={String(selection.parameters.standard_voice ?? 'am_michael')} options={kokoroVoices}
    optionLabel={id => {
      const name = id.slice(3, 4).toUpperCase() + id.slice(4);
      return name + ' · ' + (id.startsWith('af_') ? tr('US female', '美式女声') : tr('US male', '美式男声'));
    }}
    onChange={value => save({ ...selection, parameters: { ...selection.parameters, standard_voice: value } })} />
    <SelectField label={tr('Mandarin voice · Chinese output', '普通话声音 · 中文输出')} disabled={disabled}
      value={String(standardVoice(selection, 'zh'))} options={mandarinVoices}
      optionLabel={id => id.slice(3, 4).toUpperCase() + id.slice(4) + ' · ' +
        (id.startsWith('zf_') ? tr('Female', '女声') : tr('Male', '男声')) + ' · ' + id}
      onChange={value => save({ ...selection, parameters: { ...selection.parameters, mandarin_voice: value } })} /></>;
}

export const capabilityLabels = {
  stt: ['Reference transcription', '参考转录'], llm: ['Language model', '语言模型'],
  text_polishing: ['Text polishing', '文本润色'], translation: ['Translation', '翻译'],
  tts: ['Text-to-speech', '文本转语音'], voice_cloning: ['Voice cloning', '声音克隆'],
  transcription_timestamps: ['Timestamped transcription', '时间戳转录'],
  noise_reduction: ['Noise reduction', '降噪'], audio_separation: ['Audio separation', '音频分离'],
  audio_alignment: ['Audio alignment', '音频对齐'], speaker_diarization: ['Speaker diarization', '说话人分离'],
  lip_sync: ['Lip synchronization', '口型同步'],
  function_calling: ['Function calling', '函数调用'], structured_outputs: ['Structured outputs', '结构化输出'],
  openai_director: ['OpenAI Director', 'OpenAI Director'],
  vision: ['Image understanding', '图像理解'],
} as const;
export type Capability = keyof typeof capabilityLabels;
export type AISelections = Partial<Record<Capability, EngineSelection>>;
type Inventory = NonNullable<BackendSnapshot['data']>;

export { selectionFor } from '../workflowPreferences';

function readyRevision(models: RegistryModel[]) {
  return models.filter(item => item.installed && item.ready)
    .sort((a, b) => a.revision.localeCompare(b.revision))[0];
}

export function activeModelSelection(models: RegistryModel[] | undefined, selection?: EngineSelection) {
  selection = availableSelection(selection);
  const active = models?.find(model => model.active_revision && model.id === selection?.model && model.engine_id === selection.engine);
  return selection && active && selection.model_revision !== active.revision
    ? { ...selection, model_revision: active.revision } : selection;
}

export function voiceSelection(data: Inventory | null, capability: Capability, preferred?: EngineSelection) {
  if (preferred || !data) return activeModelSelection(data?.models, preferred);
  const compatible = data.models.filter(model => !isRetiredTts(model.id) && !isRetiredTts(model.engine_id) && model.capabilities.includes(capability));
  const ready = compatible.filter(model => model.ready && model.installed);
  const families = new Set(ready.map(model => `${model.engine_id}/${model.id}`));
  const model = compatible.some(item => item.is_default) ? ready.find(item => item.is_default) :
    families.size === 1 ? readyRevision(ready) : undefined;
  return selectionFor(data.engines.find(engine => engine.id === model?.engine_id), model, capability);
}
const deviceLabels: Record<string, readonly [string, string]> = {
  auto: ['Auto', '自动'], cpu: ['CPU', 'CPU'], gpu: ['GPU', 'GPU'], remote: ['Remote', '远程'],
};

export function useStudioSelection(scope: DefaultScope, capability: Capability) {
  const preferences = useWorkflowPreferences();
  const { native } = useProject();
  const { data } = useBackend();
  const active = native.active;
  const configured = scope === 'voice' ? preferences.engines.voice?.[capability] : !active?.info.working || active?.info.studio === scope
    ? active?.draft.settings.engines[`${scope}:${capability}`] : undefined;
  const own = availableSelection(configured);
  const requirement = retiredTtsRequirement(configured) ?? (!own ? pendingTtsDefault(preferences, scope, capability) : undefined);
  const preference = requirement ? compatibleTtsReplacement(data, capability, requirement)
    : inheritedSelection(preferences, scope, capability, configured);
  return { own, missingReplacement: !!requirement && !preference,
    effective: requirement ? preference : scope === 'voice' || capability === 'stt' ? voiceSelection(data, capability, preference)
      : activeModelSelection(data?.models, preference) };
}

export function useEngineLanguages(scope: DefaultScope, capability: Capability = 'translation') {
  const { data } = useBackend();
  const { effective } = useStudioSelection(scope, capability);
  const model = data?.models.find(item => item.engine_id === effective?.engine &&
    item.id === effective.model && item.revision === effective.model_revision);
  return model?.languages ?? data?.engines.find(item => item.id === effective?.engine)?.languages ?? undefined;
}

function CapabilityPreference({ tr, scope, defaults, capability, selections, onSelection, compact }: {
  tr: Translate; scope: DefaultScope; defaults: boolean; capability: Capability;
  selections?: AISelections; onSelection?: (capability: Capability, value?: EngineSelection) => void;
  compact?: boolean;
}) {
  const { data } = useBackend();
  const preferences = useWorkflowPreferences();
  const { native } = useProject();
  const { own: session, effective: inherited, missingReplacement: studioMissing } = useStudioSelection(scope, capability);
  const own = availableSelection(selections ? selections[capability] : defaults ? preferences.engines[scope]?.[capability] : session);
  const configured = selections ? own : defaults ? inheritedSelection(preferences, scope, capability) : inherited;
  const legacy = compact && capability === 'tts' ?
    inheritedSelection(preferences, scope, 'voice_cloning', native.active?.draft.settings.engines[`${scope}:voice_cloning`]) : undefined;
  const defaultRequirement = defaults && !selections ? pendingTtsDefault(preferences, scope, capability) : undefined;
  const fallback = defaultRequirement && compatibleTtsReplacement(data, capability, defaultRequirement);
  const missingReplacement = defaults && !selections ? !!defaultRequirement && !fallback : !selections && studioMissing;
  const selection = missingReplacement ? undefined : fallback ?? (compact || selections || capability === 'stt' ? voiceSelection(data, capability, configured ?? legacy)
    : activeModelSelection(data?.models, configured));
  const [engineId, setEngine] = useState<string>();
  const [modelId, setModel] = useState<string>();
  const [parameters, setParameters] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const models = (data?.models ?? []).filter(model => !isRetiredTts(model.id) && !isRetiredTts(model.engine_id) && model.capabilities.includes(capability));
  const engines = (data?.engines ?? []).filter(engine => !isRetiredTts(engine.id) && engine.capabilities.includes(capability));
  const engine = engines.find(item => item.id === (engineId ?? selection?.engine));
  const engineModels = models.filter(item => item.engine_id === engine?.id && (!item.package_removed || item.id === selection?.model));
  const selectedModelId = modelId ?? selection?.model ?? '';
  const revisions = engineModels.filter(item => item.id === selectedModelId);
  const selectedRevision = selection?.engine === engine?.id && selection?.model === selectedModelId
    ? selection?.model_revision ?? '' : '';
  const model = revisions.find(item => item.revision === selectedRevision);
  const devices = ['auto', ...(engine?.execution === 'cloud_api' || engine?.execution === 'custom_endpoint'
    ? ['remote'] : (model?.devices ?? engine?.devices ?? []).filter(device => device === 'cpu' || device === 'gpu'))];
  const title = compact && capability === 'stt' ? 'STT' : compact && capability === 'llm' ? 'LLM'
    : compact && (capability === 'tts' || capability === 'voice_cloning') ? 'TTS' : translateLabel(tr, capabilityLabels[capability]);
  const enabled = defaults || scope === 'voice' || Boolean(native.active && (!native.active.info.working || native.active.info.studio === scope));

  function write(value?: EngineSelection) {
    if (onSelection) {
      onSelection(capability, value);
    } else if (defaults || scope === 'voice') {
      updatePreferences(previous => {
        const choices = { ...previous.engines[scope] };
        if (value) choices[capability] = value;
        else delete choices[capability];
        return { ...previous, engines: { ...previous.engines, [scope]: choices } };
      });
    } else native.setSetting('engines', previous => {
      const choices = { ...previous };
      const key = `${scope}:${capability}`;
      if (value) choices[key] = value;
      else delete choices[key];
      return choices;
    });
  }

  function chooseRevision(value: string) {
    const resolved = selectionFor(engine, revisions.find(item => item.revision === value), capability);
    if (!resolved) return;
    setParameters(undefined);
    write(resolved);
  }

  function applyParameters() {
    if (!selection || parameters === undefined) return;
    try {
      const value: unknown = JSON.parse(parameters);
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 80 ||
          Object.entries(value).some(([key, parameter]) =>
            !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(key) ||
            /(?:key|token|password|secret|credential|authorization|endpoint|url)$/i.test(key.replace(/[^a-z0-9]/gi, '')) ||
            !['string', 'number', 'boolean'].includes(typeof parameter) ||
            (typeof parameter === 'string' && (/\:\/\/|^bearer /i.test(parameter) || parameter.length > 2048)))) throw Error();
      write({ ...selection, parameters: value as EngineSelection['parameters'] });
      setParameters(undefined);
      setInvalid(false);
    } catch { setInvalid(true); }
  }

  return <section className="workflow-capability" aria-label={title}>
    <h3>{title}</h3>
    <div className="workflow-pair">
      <SelectField label={tr('Engine / provider', '引擎／提供商')} value={engineId ?? selection?.engine ?? ''}
        options={engines.map(item => item.id)} disabled={!enabled || !engines.length}
        optionLabel={value => {
          const item = engines.find(option => option.id === value);
          return item ? `${item.name} · ${item.provider_name}` : value || tr('Unconfigured', '未配置');
        }}
        onChange={value => {
          if (value === engine?.id) return;
          const target = engines.find(item => item.id === value);
          const ready = models.filter(item => item.engine_id === value && item.ready && item.installed);
          const automatic = (scope === 'voice' || compact) && new Set(ready.map(item => item.id)).size === 1
            ? selectionFor(target, readyRevision(ready), capability) : undefined;
          setEngine(value);
          setModel(automatic?.model ?? '');
          if (automatic) write(automatic);
        }} />
      <SelectField label={tr('Model', '模型')} value={selectedModelId} options={[...new Set(engineModels.map(item => item.id))]}
        disabled={!enabled || !engineModels.length}
        optionUnavailable={value => engine?.execution === 'cloud_api' && !engineModels.some(item => item.id === value && item.ready)
          ? tr('Verify this resource in AI Manager.', '请在 AI 管理中验证此资源。') : undefined}
        optionLabel={value => {
          const row = engineModels.find(item => item.id === value);
          if (!row) return value || tr('Unconfigured', '未配置');
          return row.evaluation_only ? `${row.name} · ${tr('Evaluation only', '仅供评估')}` : row.name;
        }}
        onChange={value => {
          setModel(value);
          if ((scope === 'voice' || compact) && value !== selectedModelId) {
            const automatic = selectionFor(engine, readyRevision(engineModels.filter(item => item.id === value)), capability);
            if (automatic) write(automatic);
          }
        }} />
      <SelectField label={tr('Model revision', '模型版本')} value={selectedRevision}
        options={revisions.map(item => item.revision)} disabled={!enabled || !revisions.length}
        optionUnavailable={value => engine?.execution === 'cloud_api' && !revisions.some(item => item.revision === value && item.ready)
          ? tr('Verify this resource in AI Manager.', '请在 AI 管理中验证此资源。') : revisions.find(item => item.revision === value)?.package_selectable === false
          ? tr('Enable or activate this revision in AI Manager.', '请在 AI 管理中启用或激活此版本。') : undefined}
        optionLabel={value => value || tr('Choose revision', '选择版本')} onChange={chooseRevision} />
      {model?.engine_id === 'kokoro-82m' && selection && <KokoroVoice selection={selection} save={write} disabled={!enabled} tr={tr} />}
      <SelectField label={tr('Processing device', '处理设备')} value={selection?.device ?? 'auto'} options={devices}
        disabled={!enabled || !model} optionLabel={value => translateLabel(tr, deviceLabels[value])}
        onChange={value => { if (selection) write({ ...selection, device: value as EngineSelection['device'] }); }} />
    </div>
    <div className="action-row">
      <small role={missingReplacement ? 'status' : undefined}>{missingReplacement
        ? tr('The saved TTS model was discontinued. No compatible installed replacement is ready.', '已停用保存的 TTS 模型。没有已就绪的兼容本地替代模型。')
        : model ? model.ready ? tr('Ready', '已就绪')
        : engine?.execution === 'cloud_api' ? tr('Cloud API · configure credentials in AI Manager → Cloud APIs', '云端 API · 请在 AI 管理 → 云端 API 中配置凭据')
          : tr('Registered · runtime or weights not ready', '已注册 · 运行时或权重未就绪')
        : selection ? tr('Saved preference · revision unavailable', '已保存偏好 · 版本不可用')
          : engines.length ? tr('Choose an exact model revision', '请选择确切的模型版本')
            : tr('No compatible registered models', '没有兼容的已注册模型')}</small>
      {own && <Button size="small" appearance="subtle" onClick={() => { write(); setEngine(undefined); setModel(undefined); setParameters(undefined); }}>
        {scope === 'global' ? tr('Clear preference', '清除偏好') : tr('Use inherited defaults', '使用继承的默认配置')}
      </Button>}
    </div>
    {selection && <AdvancedSettings title={tr('Model parameters', '模型参数')}>
      <Field label={tr('Processing parameters (JSON)', '处理参数（JSON）')}><Textarea
        value={parameters ?? JSON.stringify(selection.parameters, null, 2)} maxLength={20_000}
        onChange={(_, data) => setParameters(data.value)} /></Field>
      <Button disabled={parameters === undefined || !enabled} onClick={applyParameters}>{tr('Apply parameters', '应用参数')}</Button>
      {invalid && <p role="alert">{tr('Use named values in JSON. Keep credentials and provider addresses out of parameters.',
        '请在 JSON 中使用命名值。请勿在参数中加入凭据和服务地址。')}</p>}
    </AdvancedSettings>}
  </section>;
}

export function ProfileChoice({ tr, value, onChange }: { tr: Translate; value: Workflow['profile']; onChange: (value: Workflow['profile']) => void }) {
  return <SelectField label={tr('Processing profile', '处理方案')} value={value} options={Object.keys(profileLabels)}
    optionLabel={key => translateLabel(tr, profileLabels[key as Workflow['profile']])}
    onChange={key => onChange(key as Workflow['profile'])} />;
}

export function WorkflowAI({ tr, scope, capabilities, defaults = false, profile, onProfile, selections, onSelection, compact }: {
  tr: Translate; scope: DefaultScope; capabilities: readonly Capability[]; defaults?: boolean;
  profile?: Workflow['profile']; onProfile?: (value: Workflow['profile']) => void;
  selections?: AISelections; onSelection?: (capability: Capability, value?: EngineSelection) => void;
  compact?: boolean;
}) {
  const { native } = useProject();
  const body = <>
    {profile && onProfile && <div className="workflow-pair"><ProfileChoice tr={tr} value={profile} onChange={onProfile} /></div>}
    <div className={compact ? 'workflow-capability-grid primary-ai-grid' :
      defaults && capabilities.length > 1 ? 'workflow-capability-grid' : undefined}>
      {capabilities.map(capability => <CapabilityPreference key={`${scope}:${capability}`} tr={tr}
        capability={capability} scope={scope} defaults={defaults || (compact === true && !native.active)}
        selections={selections} onSelection={onSelection} compact={compact} />)}
    </div>
  </>;
  return defaults ? <div className="module-stack">{body}</div> : <AdvancedSettings title={tr('AI Configuration', 'AI 配置')}>{body}</AdvancedSettings>;
}
