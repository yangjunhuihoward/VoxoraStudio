import type { Transcript } from './projectClient';

export type TextInput = { language: string; text: string };

export function documentText(transcript?: Transcript) {
  return transcript?.segments.map(segment => segment.text).join('\n') ?? '';
}

export function textDraft(language: string, text: string, original?: Transcript): Transcript {
  const segment = original?.segments[0];
  const updated = { id: segment?.id ?? crypto.randomUUID(), text, start_ms: null, end_ms: null, lineage: segment?.lineage ?? [] };
  if (original && original.language === language) return { ...original, segments: [updated] };
  return { id: crypto.randomUUID(), stage: 'corrected', asset_id: null, language, revision_id: null,
    input_revision_id: null, segments: [{ ...updated, lineage: [] }] };
}

export function transferredSources(incoming: TextInput[], previous: Transcript[]) {
  const corrected = previous.filter(item => item.stage === 'corrected' && !item.asset_id);
  return [...previous.filter(item => !corrected.includes(item)), ...incoming.map(item =>
    textDraft(item.language, item.text, corrected.find(row => row.language === item.language)))];
}

export function sameTextInputs(first: TextInput[], second: TextInput[]) {
  return first.length === second.length && first.every(item =>
    second.some(other => item.language === other.language && item.text === other.text));
}
