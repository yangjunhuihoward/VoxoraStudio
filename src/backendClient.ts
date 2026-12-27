export type BackendState = 'browser' | 'starting' | 'connected' | 'disconnected' | 'error';
const executionTypes = ['local_managed', 'local_external', 'cloud_api', 'custom_endpoint'] as const;
export type ExecutionType = typeof executionTypes[number];
export type LicenseClassification = 'permitted' | 'conditional' | 'evaluation_only' | 'review_required';
type GPU = { name: string; vendor_id: number; dedicated_bytes: number; shared_bytes: number };
type RegistryEntry = { id: string; name: string; capabilities: string[]; installed: boolean;
  connection_status: 'unverified' | 'unconfigured'; languages?: string[] | null };
type Engine = RegistryEntry & { execution: ExecutionType; provider_name: string; adapter_version: string;
  provider_id?: string; adapter_id?: string; adapter_api_version?: number;
  devices?: string[] | null;
  runtime?: { id: string; version: string | null } | null };
export type RegistryModel = RegistryEntry & { engine_id: string; revision: string; source: 'byom' | 'catalog'; ready: boolean;
  is_default?: boolean; evaluation_only?: boolean; default_source_language?: string | null;
  cloud_voices?: string[];
  managed_package?: boolean; devices?: string[] | null;
  license_classification?: LicenseClassification;
  package_selectable?: boolean | null; package_removed?: boolean; active_revision?: boolean;
  connection?: { id: string; runtime_instance_id: string | null } | null;
  artifacts?: { size_bytes?: number | null }[];
  licenses: { kind: string; license: { commercial_use: string; identifier?: string | null } }[] };
type BackendData = {
  system: { os: string; os_version: string; architecture: string; python: string };
  hardware: { cpu: string | null; physical_cores: number | null; logical_cores: number | null;
    ram_total_bytes: number; ram_available_bytes: number; gpus: GPU[] | null; nvidia_driver: string | null;
    runtimes: Record<string, boolean | null> };
  storage: { root: string; locations: Record<string, string>; total_bytes: number; free_bytes: number };
  categories: string[]; engines: Engine[]; models: RegistryModel[];
};
export type BackendSnapshot = { state: BackendState; data: BackendData | null; detail?: string };

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === 'string';
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const nullableString = (value: unknown) => value === null || string(value);
const nullableCount = (value: unknown) => value === null || count(value);
const array = (value: unknown, check: (item: unknown) => boolean) => Array.isArray(value) && value.every(check);
const capability = (value: unknown) => string(value) && /^[a-z][a-z0-9_]*$/.test(value);
const stringFields = (value: Record<string, unknown>, keys: string[]) => keys.every(key => string(value[key]));
const registryEntry = (value: unknown): value is RegistryEntry & Record<string, unknown> => object(value) &&
  stringFields(value, ['id', 'name']) && array(value.capabilities, capability) && typeof value.installed === 'boolean' &&
  (value.languages == null || array(value.languages, string)) &&
  (value.connection_status === 'unverified' || value.connection_status === 'unconfigured');
const license = (value: unknown) => object(value) && string(value.kind) && object(value.license) &&
  ['permitted', 'restricted', 'non_commercial_only', 'unknown', 'separately_licensed'].some(status => status === (value.license as Record<string, unknown>).commercial_use);

function validData(value: unknown): value is BackendData {
  if (!object(value)) return false;
  const { system, hardware, storage, categories, engines, models } = value;
  if (!Array.isArray(categories) || !categories.length || !categories.every(capability) ||
      new Set(categories).size !== categories.length) return false;
  const fromTaxonomy = (item: RegistryEntry) => item.capabilities.every(id => categories.includes(id));
  return object(system) && stringFields(system, ['os', 'os_version', 'architecture', 'python']) &&
    object(hardware) && nullableString(hardware.cpu) && nullableCount(hardware.physical_cores) &&
    nullableCount(hardware.logical_cores) && count(hardware.ram_total_bytes) && count(hardware.ram_available_bytes) &&
    nullableString(hardware.nvidia_driver) && object(hardware.runtimes) &&
    Object.values(hardware.runtimes).every(item => item === null || typeof item === 'boolean') &&
    (hardware.gpus === null || array(hardware.gpus, gpu => object(gpu) && string(gpu.name) &&
      count(gpu.vendor_id) && count(gpu.dedicated_bytes) && count(gpu.shared_bytes))) &&
    object(storage) && string(storage.root) && object(storage.locations) &&
    ['settings', 'projects', 'logs', 'processing', 'models', 'runtimes', 'cache'].every(key => string((storage.locations as Record<string, unknown>)[key])) &&
    count(storage.total_bytes) && count(storage.free_bytes) &&
    array(engines, item => registryEntry(item) && stringFields(item, ['provider_name', 'adapter_version']) &&
      (item.provider_id === undefined || string(item.provider_id)) && (item.adapter_id === undefined || string(item.adapter_id)) &&
      (item.adapter_api_version === undefined || count(item.adapter_api_version)) &&
      (item.runtime == null || (object(item.runtime) && string(item.runtime.id) && nullableString(item.runtime.version))) &&
      fromTaxonomy(item) && executionTypes.some(execution => item.execution === execution)) &&
    array(models, item => registryEntry(item) && stringFields(item, ['engine_id', 'revision']) &&
      (item.is_default === undefined || typeof item.is_default === 'boolean') &&
      (item.evaluation_only === undefined || typeof item.evaluation_only === 'boolean') &&
      (item.license_classification === undefined || ['permitted', 'conditional', 'evaluation_only', 'review_required'].some(status => status === item.license_classification)) &&
      (item.managed_package === undefined || typeof item.managed_package === 'boolean') &&
      (item.package_selectable == null || typeof item.package_selectable === 'boolean') &&
      (item.package_removed === undefined || typeof item.package_removed === 'boolean') &&
      (item.active_revision === undefined || typeof item.active_revision === 'boolean') &&
      (item.cloud_voices === undefined || array(item.cloud_voices, string)) &&
      (item.devices == null || array(item.devices, string)) &&
      (item.default_source_language == null || string(item.default_source_language)) &&
      (item.artifacts === undefined || array(item.artifacts, artifact =>
        object(artifact) && (artifact.size_bytes == null || count(artifact.size_bytes)))) &&
      (item.connection == null || (object(item.connection) && string(item.connection.id) && nullableString(item.connection.runtime_instance_id))) &&
      fromTaxonomy(item) && (item.source === 'byom' || item.source === 'catalog') &&
      typeof item.ready === 'boolean' && (!item.ready || item.installed || (engines as Engine[]).some(engine =>
        engine.id === item.engine_id && engine.execution === 'cloud_api')) && array(item.licenses, license));
}

export function decodeSnapshot(value: unknown): BackendSnapshot {
  if (object(value)) {
    const { state, data, detail } = value;
    if (state === 'connected' && validData(data)) return { state, data };
    if ((state === 'starting' || state === 'disconnected' || state === 'error') && data === null) {
      return { state, data, detail: string(detail) ? detail : undefined };
    }
  }
  return { state: 'error', data: null, detail: 'invalid_response' };
}

type Invoke = (command: 'backend_snapshot') => Promise<unknown>;

export async function fetchBackendSnapshot(invoke?: Invoke): Promise<BackendSnapshot> {
  if (!invoke) return { state: 'browser', data: null };
  try {
    return decodeSnapshot(await invoke('backend_snapshot'));
  } catch {
    return { state: 'disconnected', data: null, detail: 'bridge_unavailable' };
  }
}
