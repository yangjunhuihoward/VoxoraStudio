import { createContext, useContext, useState, type ReactNode } from 'react';
import { Button, Field, Switch, Textarea } from '@fluentui/react-components';
import { DraftChoice, NumberField, SelectField, translateLabel, type Translate } from './ui';
import { AdvancedSettings, HorizontalSettings } from './workspace';
import { useBackend } from './backendDiagnostics';
import { useProject } from './project';
import type { EngineSelection } from './projectClient';

export const operationLabels = {
  stt: ['STT engine', 'STT 引擎'],
  polish: ['LLM engine', 'LLM 引擎'],
  translate: ['Translation engine', '翻译引擎'],
  tts: ['TTS engine', 'TTS 引擎'],
  denoise: ['Noise reduction engine', '降噪引擎'],
  separate: ['Separation engine', '分离引擎'],
  align: ['Alignment engine', '对齐引擎'],
} as const;

type Operation = keyof typeof operationLabels;
type Device = 'auto' | 'cpu' | 'gpu' | 'remote';
export type Feature = 'word-timestamps' | 'speakers' | 'terminology' | 'language-detection' |
  'speed' | 'style' | 'emotion' | 'similarity' | 'pronunciation' | 'duration-fitting' | 'denoise-strength' | 'voice-cloning';
const devices = { auto: ['Auto', '自动'], cpu: ['CPU', 'CPU'], gpu: ['GPU', 'GPU'], remote: ['Remote', '远程'] } as const;
const capabilities = {
  stt: 'stt', polish: 'text_polishing', translate: 'translation', tts: 'tts',
  denoise: 'noise_reduction', separate: 'audio_separation', align: 'audio_alignment',
} as const;
type Parameter = { id: string; label: readonly [string, string] } & (
  { kind: 'switch'; initial: boolean } |
  { kind: 'number'; initial: number; min?: number; max?: number; step?: number } |
  { kind: 'choice'; options: Readonly<Record<string, readonly [string, string]>> }
);

export type EngineRecord = {
  id: string;
  name: string;
  operation: Operation;
  models: readonly {
    id: string;
    version: string;
    available: boolean;
    devices: readonly Exclude<Device, 'auto'>[];
    features: readonly Feature[];
    parameters?: readonly Parameter[];
  }[];
};

type Preference = { engine: string; model: string; device: Device };
type Configuration = {
  registry?: readonly EngineRecord[];
  choices: Record<string, Preference>;
  save: (key: string, value: Preference | undefined) => void;
  openManager: () => void;
};
const EngineContext = createContext<Configuration | null>(null);

export function EngineProvider({ children, registry, openManager }: {
  children: ReactNode; registry?: readonly EngineRecord[]; openManager: () => void;
}) {
  const [choices, setChoices] = useState<Record<string, Preference>>({});
  function save(key: string, value: Preference | undefined) {
    setChoices(previous => {
      const next = { ...previous };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });
  }
  return <EngineContext.Provider value={{ registry, choices, save, openManager }}>{children}</EngineContext.Provider>;
}

function useEngineSelection(scope: string, operation: Operation, requires?: Feature) {
  const context = useContext(EngineContext);
  if (!context) throw new Error('Engine controls must be inside EngineProvider');
  const key = `${scope}:${operation}`;
  const override = context.choices[key];
  const inherited = scope !== 'defaults' ? context.choices[`defaults:${operation}`] : undefined;
  const preferred = override ?? inherited;
  const compatible = (model: EngineRecord['models'][number]) => model.available && (!requires || model.features.includes(requires));
  const engines = (context.registry ?? []).filter(entry => entry.operation === operation && entry.models.some(compatible));
  const engine = engines.find(entry => entry.id === preferred?.engine) ?? engines[0];
  const models = engine?.models.filter(compatible) ?? [];
  const model = models.find(entry => entry.id === preferred?.model) ?? models[0];
  const device: Device = preferred?.device && preferred.device !== 'auto' && model?.devices.includes(preferred.device) ? preferred.device : 'auto';
  return { context, key, override, engines, engine, models, model, device };
}

export function useEngineFeatures(scope: string, operation: Operation, requires?: Feature) {
  return useEngineSelection(scope, operation, requires).model?.features ?? [];
}

export function EngineParameters({ tr, scope, operation, requires }: { tr: Translate; scope: string; operation: Operation; requires?: Feature }) {
  const { engine, model } = useEngineSelection(scope, operation, requires);
  if (!model?.parameters?.length) return null;
  return <HorizontalSettings key={`${engine?.id}:${model.id}`}>
    {model.parameters.map(parameter => {
      const label = translateLabel(tr, parameter.label);
      switch (parameter.kind) {
        case 'switch': return <Switch key={parameter.id} label={label} defaultChecked={parameter.initial} />;
        case 'number': return <NumberField key={parameter.id} label={label} initial={parameter.initial} min={parameter.min} max={parameter.max} step={parameter.step} />;
        case 'choice': return <DraftChoice key={parameter.id} label={label} options={parameter.options} tr={tr} />;
      }
    })}
  </HorizontalSettings>;
}

export function EngineConfiguration({ tr, scope, operation, requires, manager = true }: {
  tr: Translate; scope: string; operation: Operation; requires?: Feature; manager?: boolean;
}) {
  const { context, key, override, engines, engine, models, model, device } = useEngineSelection(scope, operation, requires);
  const label = translateLabel(tr, operationLabels[operation]);
  const status = !context.registry ? tr('Registry disconnected', '引擎注册表未连接')
    : !model ? tr('No compatible model available', '没有可用的兼容模型')
      : device === 'remote' ? tr('Available · remote execution', '可用 · 远程执行') : tr('Available', '可用');
  return <div className="engine-configuration" role="group" aria-label={label}>
    <HorizontalSettings>
      <SelectField label={label} value={engine?.id ?? tr('No engine connected', '尚未连接引擎')}
        options={engines.map(item => item.id)} disabled={!engines.length}
        optionLabel={value => engines.find(item => item.id === value)?.name ?? value}
        onChange={id => context.save(key, { engine: id, model: '', device: 'auto' })} />
      <SelectField label={tr('Model version', '模型版本')} value={model?.id ?? tr('Unavailable', '不可用')}
        options={models.map(item => item.id)} disabled={!model}
        optionLabel={value => models.find(item => item.id === value)?.version ?? value}
        onChange={id => engine && context.save(key, { engine: engine.id, model: id, device })} />
      <SelectField label={tr('Processing device', '处理设备')} value={device}
        options={['auto', ...(model?.devices ?? [])]} disabled={!model}
        optionLabel={value => translateLabel(tr, devices[value as Device])}
        onChange={value => engine && model && context.save(key, { engine: engine.id, model: model.id, device: value as Device })} />
    </HorizontalSettings>
    <div className="engine-status">
      <small>{status}</small>
      {manager && <Button appearance="subtle" size="small" onClick={context.openManager}>{tr('AI Manager', 'AI 管理')}</Button>}
      {scope !== 'defaults' && override && <Button appearance="subtle" size="small" onClick={() => context.save(key, undefined)}>
        {tr('Use default', '使用默认设置')}
      </Button>}
    </div>
    {scope !== 'defaults' && <ProjectEnginePreference tr={tr} preferenceKey={key} operation={operation} requires={requires} />}
  </div>;
}

function ProjectEnginePreference({ tr, preferenceKey, operation, requires }: {
  tr: Translate; preferenceKey: string; operation: Operation; requires?: Feature;
}) {
  const { data } = useBackend();
  const { native } = useProject();
  const [input, setInput] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const saved = native.active?.draft.settings.engines;
  if (!saved) return null;
  const capability = requires === 'voice-cloning' ? 'voice_cloning' : capabilities[operation];
  const preference = saved[preferenceKey];
  const models = (data?.models ?? []).filter(model => model.capabilities.includes(capability) &&
    data?.engines.some(engine => engine.id === model.engine_id && engine.provider_id && engine.adapter_id &&
      engine.capabilities.includes(capability)));
  const selectionKey = (engine: string, model: string, revision: string) => JSON.stringify([engine, model, revision]);
  const value = preference ? selectionKey(preference.engine, preference.model, preference.model_revision) : '';

  function save(next?: EngineSelection) {
    native.setSetting('engines', previous => {
      const selections = { ...previous };
      if (next) selections[preferenceKey] = next;
      else delete selections[preferenceKey];
      return selections;
    });
  }

  function choose(key: string) {
    setInput(undefined);
    setInvalid(false);
    const model = models.find(item => selectionKey(item.engine_id, item.id, item.revision) === key);
    const engine = data?.engines.find(item => item.id === model?.engine_id);
    if (!key) save();
    else if (model && engine?.provider_id && engine.adapter_id) save({
      provider: engine.provider_id, engine: engine.id, adapter: engine.adapter_id, adapter_version: engine.adapter_version,
      adapter_api_version: engine.adapter_api_version, model: model.id, model_revision: model.revision,
      runtime: model.connection?.runtime_instance_id ?? engine.runtime?.id, runtime_version: engine.runtime?.version ?? undefined,
      connection: model.connection?.id, capability, device: 'auto', parameters: {},
    });
  }

  function parameters() {
    if (!preference || input === undefined) return;
    try {
      const result: unknown = JSON.parse(input);
      if (!result || typeof result !== 'object' || Array.isArray(result) || Object.keys(result).length > 80 ||
          Object.entries(result).some(([key, value]) =>
            !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(key) ||
            /(?:api.?key|token|password|secret|credential|authorization|endpoint|url)$/i.test(key) ||
            !['string', 'number', 'boolean'].includes(typeof value) ||
            (typeof value === 'string' && (value.length > 2048 || /:\/\/|^bearer /i.test(value))))) {
        throw new Error('Invalid parameters');
      }
      save({ ...preference, parameters: result as EngineSelection['parameters'] });
      setInput(undefined);
      setInvalid(false);
    } catch {
      setInvalid(true);
    }
  }

  return <AdvancedSettings title={tr('Project engine preference', '项目引擎偏好')}>
    <SelectField label={tr('Registered model revision', '已注册模型版本')} value={value || 'unconfigured'}
      options={['unconfigured', ...new Set([...(value ? [value] : []),
        ...models.map(model => selectionKey(model.engine_id, model.id, model.revision))])]}
      disabled={!preference && !models.length}
      optionLabel={key => {
        if (key === 'unconfigured') return tr('Unconfigured', '未配置');
        const model = models.find(item => selectionKey(item.engine_id, item.id, item.revision) === key);
        return model ? `${model.name} · ${model.revision}`
          : preference ? `${preference.model} · ${preference.model_revision} · ${tr('Unavailable', '不可用')}` : key;
      }}
      onChange={key => choose(key === 'unconfigured' ? '' : key)} />
    <small>{tr('This preference records an exact revision. Execution requires a compatible, ready runtime.', '此偏好记录确切的版本。执行需要兼容且就绪的运行时。')}</small>
    {preference && <>
      <Field label={tr('Processing parameters (JSON)', '处理参数（JSON）')}>
        <Textarea value={input ?? JSON.stringify(preference.parameters, null, 2)} maxLength={20000}
          onChange={(_, change) => setInput(change.value)} resize="vertical" />
      </Field>
      <Button disabled={input === undefined} onClick={parameters}>{tr('Apply parameters', '应用参数')}</Button>
      {invalid && <p role="alert" className="form-error">{tr('Use a JSON object with named processing values and omit credentials or URLs.',
        '请使用包含命名处理值的 JSON 对象，并省略凭据和网址。')}</p>}
    </>}
  </AdvancedSettings>;
}
