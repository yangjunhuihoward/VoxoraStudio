import { useSyncExternalStore } from 'react';
import type { EngineSelection, Workflow } from './projectClient';
import type { BackendSnapshot, RegistryModel } from './backendClient';
import type { LocalModelPreferences } from './localModelTable';

export type DefaultScope = 'global' | 'live' | 'file' | 'voice' | 'lab-a' | 'lab-b';
type Inventory = NonNullable<BackendSnapshot['data']>;
type Replacement = { languages: readonly string[]; device: EngineSelection['device'] };
type Defaults = {
  engines: Partial<Record<DefaultScope, Record<string, EngineSelection>>>;
  profiles: Partial<Record<DefaultScope, Workflow['profile']>>;
  device?: string; priority?: string; language?: 'en' | 'zh-CN';
  pendingTtsDefaults?: Partial<Record<DefaultScope, Record<string, Replacement>>>;
  localModels?: LocalModelPreferences;
  cloudModels?: LocalModelPreferences;
};
const key = 'voxora-studio.workflow-preferences';
let state: Defaults = { engines: {}, profiles: {} };
try {
  const stored = localStorage.getItem(key);
  if (stored) {
    const value = JSON.parse(stored);
    if (value && typeof value === 'object' && value.engines && value.profiles) state = value;
  }
} catch {}
const subscriptions = new Set<() => void>();
const subscribe = (listener: () => void) => {
  subscriptions.add(listener);
  return () => { subscriptions.delete(listener); };
};
const read = () => state;
export function useWorkflowPreferences() {
  return useSyncExternalStore(subscribe, read);
}
export function updatePreferences(update: (previous: Defaults) => Defaults) {
  state = update(state);
  try { localStorage.setItem(key, JSON.stringify(state)); } catch {}
  for (const listener of subscriptions) listener();
}
const retiredLanguages = new Map<string, readonly string[]>([
  ['indextts2', ['en', 'zh']],
  ['indextts25', ['en', 'zh', 'ja', 'es', 'ar']],
]);

export function isRetiredTts(id?: string) {
  return id !== undefined && retiredLanguages.has(id);
}

export function retiredTtsRequirement(selection?: EngineSelection): Replacement | undefined {
  if (!selection) return;
  const languages = retiredLanguages.get(selection.model) ?? retiredLanguages.get(selection.engine);
  if (languages) return { languages, device: selection.device };
}

export function obsoleteTextSelection(selection?: EngineSelection) {
  return selection?.engine === 'ollama-local';
}

export function availableSelection(selection?: EngineSelection) {
  return obsoleteTextSelection(selection) || retiredTtsRequirement(selection) ? undefined : selection;
}

export function inheritedSelection(defaults: Defaults, scope: DefaultScope, operation: string, session?: EngineSelection) {
  if (obsoleteTextSelection(session ?? defaults.engines[scope]?.[operation])) return undefined;
  return availableSelection(session) ?? availableSelection(defaults.engines[scope]?.[operation]) ??
    availableSelection(defaults.engines.global?.[operation]);
}

export function pendingTtsDefault(defaults: Defaults, scope: DefaultScope, operation: string) {
  const own = defaults.engines[scope]?.[operation];
  return retiredTtsRequirement(own) ?? (!own
    ? defaults.pendingTtsDefaults?.[scope]?.[operation] ?? retiredTtsRequirement(defaults.engines.global?.[operation]) ??
      defaults.pendingTtsDefaults?.global?.[operation] : undefined);
}

export function selectionFor(engine: Inventory['engines'][number] | undefined, model: RegistryModel | undefined, capability: string) {
  if (!engine?.provider_id || !engine.adapter_id || !model || isRetiredTts(engine.id) || isRetiredTts(model.id)) return;
  return {
    provider: engine.provider_id, engine: engine.id, adapter: engine.adapter_id,
    adapter_version: engine.adapter_version, adapter_api_version: engine.adapter_api_version,
    model: model.id, model_revision: model.revision, capability, device: 'auto', parameters: {},
    runtime: model.connection?.runtime_instance_id ?? engine.runtime?.id,
    runtime_version: engine.runtime?.version ?? undefined, connection: model.connection?.id,
  } satisfies EngineSelection;
}

export function compatibleTtsReplacement(data: Inventory | null, capability: string, requirement: Replacement) {
  if (!data || (capability !== 'tts' && capability !== 'voice_cloning')) return;
  const ready = data.models.filter(model => model.installed && model.ready && model.package_selectable !== false &&
    model.active_revision !== false && model.capabilities.includes(capability) &&
    requirement.languages.every(language => model.languages?.includes(language)));
  ready.sort((a, b) => Number(!!b.is_default) - Number(!!a.is_default) ||
    a.id.localeCompare(b.id) || a.revision.localeCompare(b.revision));
  for (const model of ready) {
    const engine = data.engines.find(item => item.id === model.engine_id);
    if (engine?.execution !== 'local_managed' && engine?.execution !== 'local_external') continue;
    const devices = model.devices ?? engine.devices;
    const supported = requirement.device === 'auto'
      ? devices?.some(device => device === 'cpu' || device === 'gpu')
      : requirement.device !== 'remote' && devices?.includes(requirement.device);
    if (!supported) continue;
    const selection = selectionFor(engine, model, capability);
    if (selection) return { ...selection, device: requirement.device };
  }
}

export function migrateRetiredTtsDefaults(data: Inventory) {
  const engines = { ...state.engines };
  const pending = { ...state.pendingTtsDefaults };
  let changed = false;
  for (const scope of Object.keys({ ...engines, ...pending }) as DefaultScope[]) {
    const selections = { ...engines[scope] };
    const requirements = { ...pending[scope] };
    for (const capability of Object.keys({ ...selections, ...requirements })) {
      const current = selections[capability];
      const retired = retiredTtsRequirement(current);
      const requirement = retired ?? requirements[capability];
      if (!requirement) continue;
      const replacement = current && !retired ? current : compatibleTtsReplacement(data, capability, requirement);
      if (replacement) {
        selections[capability] = replacement;
        delete requirements[capability];
        changed = true;
      } else if (retired) {
        delete selections[capability];
        requirements[capability] = retired;
        changed = true;
      }
    }
    engines[scope] = selections;
    if (Object.keys(requirements).length) pending[scope] = requirements;
    else delete pending[scope];
  }
  if (changed) updatePreferences(previous => ({ ...previous, engines, pendingTtsDefaults: pending }));
}
