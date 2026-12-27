import type { Draft, ProjectSettings, Transcript } from './projectClient';

type EditableDraft = Omit<Draft, 'subtitles' | 'dubbing'> & { subtitles: unknown[]; dubbing: unknown[] };

// API snapshots normalize object key order. Array order remains significant for cues and text.
export function sameDraftValue(first: unknown, second: unknown): boolean {
  if (first === second) return true;
  if (first == null || second == null || typeof first !== 'object' || typeof second !== 'object') return false;
  if (Array.isArray(first) || Array.isArray(second)) return Array.isArray(first) && Array.isArray(second) &&
    first.length === second.length && first.every((value, index) => sameDraftValue(value, second[index]));
  const left = first as Record<string, unknown>;
  const right = second as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && sameDraftValue(left[key], right[key]));
}

function mergeFields<T extends object>(base: T, local: T, latest: T): T | undefined {
  const merged = { ...latest };
  for (const key of Object.keys({ ...base, ...local }) as (keyof T)[]) {
    if (sameDraftValue(base[key], local[key])) continue;
    if (!sameDraftValue(base[key], latest[key]) && !sameDraftValue(local[key], latest[key])) return;
    if (Object.hasOwn(local, key)) merged[key] = local[key];
    else delete merged[key];
  }
  return merged;
}

function transcriptSlot(item: Transcript) {
  return JSON.stringify([item.asset_id, item.stage, item.language]);
}

export function mergeProjectDraft<T extends EditableDraft>(base: T, local: T, latest: T): T | undefined {
  const settings = mergeFields<ProjectSettings>(base.settings, local.settings, latest.settings);
  if (!settings) return;
  const previous = new Map(base.transcripts.map(item => [transcriptSlot(item), item]));
  const editing = new Map(local.transcripts.map(item => [transcriptSlot(item), item]));
  const current = new Map(latest.transcripts.map(item => [transcriptSlot(item), item]));
  if (previous.size !== base.transcripts.length || editing.size !== local.transcripts.length ||
      current.size !== latest.transcripts.length) return;
  for (const key of new Set([...previous.keys(), ...editing.keys()])) {
    const before = previous.get(key);
    const edit = editing.get(key);
    const saved = current.get(key);
    if (sameDraftValue(before, edit)) continue;
    if (!sameDraftValue(before, saved) && !sameDraftValue(edit, saved)) return;
    if (edit) current.set(key, edit);
    else current.delete(key);
  }
  const content = { ...latest };
  for (const key of ['subtitles', 'dubbing', 'dubbing_script', 'source_entry', 'voice_script', 'terms'] as const) {
    if (sameDraftValue(base[key], local[key])) continue;
    if (!sameDraftValue(base[key], latest[key]) && !sameDraftValue(local[key], latest[key])) return;
    Object.assign(content, { [key]: local[key] });
  }
  return { ...content, settings, transcripts: [...current.values()] };
}
