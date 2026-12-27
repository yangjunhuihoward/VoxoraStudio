import type { BackendSnapshot, RegistryModel } from '../backendClient';
import type { LocalModelPackage } from '../projectClient';
import { activeJob, modelCategory, type Management } from './AiManagement';
type Engine = NonNullable<BackendSnapshot['data']>['engines'][number];
export type Resource = {
  key: string; id: string; name: string; revision: string; capabilities: string[];
  engine?: Engine; record?: RegistryModel; pkg?: LocalModelPackage; revisions: string[];
};
export const states = {
  ready: ['Ready', '就绪'], disabled: ['Disabled', '已禁用'], unverified: ['Not verified', '未验证'],
  review: ['Review required', '需要审核'], processing: ['Processing', '正在处理'],
  unavailable: ['Unavailable', '不可用'], absent: ['Not installed', '未安装'], removed: ['Removed', '已移除'],
} as const;
export type Status = keyof typeof states;
export function resources(management: Management) {
  const packages = management.status?.packages ?? [];
  const packagesById = new Map(packages.map(item => [item.id, item]));
  const engineById = new Map(management.data?.engines.map(engine => [engine.id, engine]));
  const grouped = new Map<string, RegistryModel[]>();
  for (const record of management.data?.models ?? []) {
    const execution = engineById.get(record.engine_id)?.execution;
    if (execution !== 'local_managed' && execution !== 'local_external') continue;
    const key = record.engine_id + '/' + record.id;
    const list = grouped.get(key) ?? [];
    list.push(record);
    grouped.set(key, list);
  }
  const entries: Resource[] = [];
  const assigned = new Set<string>();
  for (const [key, records] of grouped) {
    const first = records[0];
    // The local package state owns the active revision even while the registry view catches up.
    // Keep one row and avoid attaching the previous revision's metadata to the new package.
    const pkg = packagesById.get(first.id);
    if (!pkg && first.managed_package) continue;
    if (pkg) assigned.add(pkg.id);
    const record = pkg ? records.find(row => row.revision === pkg.active) :
      records.find(row => row.active_revision) ?? records.find(row => row.ready) ?? first;
    entries.push({ key, id: first.id, name: pkg?.name ?? record?.name ?? first.name, revision: pkg?.active ?? record?.revision ?? first.revision,
      capabilities: pkg?.capabilities ?? record?.capabilities ?? first.capabilities, engine: engineById.get(first.engine_id), record, pkg,
      revisions: [...new Set([...records.map(row => row.revision), ...(pkg?.previous ? [pkg.previous] : [])])] });
  }
  for (const pkg of packages) {
    if (assigned.has(pkg.id)) continue;
    entries.push({ key: 'package/' + pkg.id, id: pkg.id, name: pkg.name, revision: pkg.active,
      capabilities: pkg.capabilities ?? [], pkg, revisions: pkg.previous ? [pkg.active, pkg.previous] : [pkg.active] });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

export function modelOperations(item: Resource, management: Management) {
  const runtime = item.engine && management.status?.runtimes[item.engine.id];
  const primary = item.record?.is_default === true;
  const target = primary ? item.engine?.id : item.id;
  const job = target ? management.status?.installations[target] : undefined;
  return {
    runtime, target, job,
    install: !!runtime?.available && primary && runtime.download_supported !== false && !item.pkg?.removed &&
      (item.pkg?.enabled ?? true),
    probe: !!runtime?.available && !item.pkg?.removed && (item.pkg?.enabled ?? true) &&
      (primary || item.record?.installed || item.pkg?.installed),
    path: primary ? runtime?.model : undefined,
  };
}

export function resourceStatus(item: Resource, management: Management): Status {
  const { pkg, record } = item;
  if (pkg ? pkg.removed : record?.package_removed) return 'removed';
  if (activeJob(modelOperations(item, management).job)) return 'processing';
  if (pkg?.ready ?? record?.ready) return 'ready';
  if (pkg && !pkg.enabled) return 'disabled';
  if (modelCategory(item.capabilities) === 'tools') return 'unavailable';
  if (pkg?.installed ?? record?.installed) return 'unverified';
  return 'absent';
}

export function deviceNames(item: Resource) {
  return (item.record?.devices ?? item.pkg?.devices ?? item.engine?.devices ?? []).map(device =>
    device === 'gpu' ? 'CUDA' : device === 'cpu' ? 'CPU' : device).join(' · ');
}
