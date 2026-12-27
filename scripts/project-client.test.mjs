import assert from 'node:assert/strict';
import test from 'node:test';
import { mediaUrl, projectCall, projectWaveform, protectNativeDraft, selectProjectMedia } from '../src/projectClient.ts';
import { formatTime, newCue, readCues, timeInMilliseconds, writeCues } from '../src/timedText.ts';
import { mergeProjectDraft } from '../src/projectDraftMerge.ts';

const project = '4efdc105-c046-44bd-a691-c20cebfa80d3';
const asset = '7a2aef50-2482-42cf-90b2-2fe4033e4872';

test('project draft rebase preserves independent processing results and newer transcript heads', () => {
  const source = { id: 'raw', asset_id: asset, stage: 'source', language: 'English', revision_id: 'one', segments: [] };
  const corrected = { ...source, id: 'review', stage: 'corrected', revision_id: 'review-one', document_text: 'Initial' };
  const polished = { ...source, id: 'polished', stage: 'polished', revision_id: 'polished-one', document_text: 'Worker result' };
  const translated = { ...source, id: 'translated', stage: 'translated', language: 'French', revision_id: 'translated-one' };
  const base = { settings: { source: 'English', active_asset_id: asset }, transcripts: [source, corrected],
    subtitles: [], dubbing: [], dubbing_script: '', source_entry: '', voice_script: '', terms: [] };
  const edit = { ...corrected, document_text: 'Keep my draft' };
  const newerSource = { ...source, id: 'raw-new', revision_id: 'two' };
  const local = { ...base, transcripts: [source, edit], settings: { ...base.settings, source: 'auto' } };
  const server = { ...base, transcripts: [newerSource, corrected, polished, translated],
    settings: { active_asset_id: asset, source: 'English', polishing_style: 'professional' } };
  const combined = mergeProjectDraft(base, local, server);
  assert.deepEqual(combined.transcripts, [newerSource, edit, polished, translated]);
  assert.deepEqual(combined.settings, { ...server.settings, source: 'auto' });

  assert.equal(mergeProjectDraft(base, local, { ...server, transcripts: [newerSource, polished, translated] }), undefined);
  const competing = { ...corrected, revision_id: 'review-two', document_text: 'Newer saved edit' };
  assert.equal(mergeProjectDraft(base, local, { ...server, transcripts: [newerSource, competing] }), undefined);
  const duplicateSlot = { ...edit, id: 'review-other' };
  assert.equal(mergeProjectDraft({ ...base, transcripts: [source] }, local,
    { ...server, transcripts: [newerSource, duplicateSlot] }), undefined);
  assert.equal(mergeProjectDraft(base, local, { ...server, settings: { ...server.settings, source: 'French' } }), undefined);

  const duringSave = { ...local, transcripts: [source, { ...edit, document_text: 'More typing while saving' }] };
  const stillPending = mergeProjectDraft(local, duringSave, combined);
  assert.deepEqual(stillPending.transcripts, [newerSource, duringSave.transcripts[1], polished, translated]);
});

test('standalone browser has no project transport', async () => {
  globalThis.window = {};
  await assert.rejects(projectCall('projects', { query: '', sort: 'recent', recent: false, offset: 0 }),
    error => error === 'backend_unavailable');
  await assert.rejects(selectProjectMedia(project, 'managed'), error => error === 'backend_unavailable');
  await protectNativeDraft(false);
});

test('desktop dispatches project, scoped picker, playback, and dirty-close actions', async () => {
  const calls = [];
  globalThis.window = {
    __TAURI_INTERNALS__: { invoke: async (command, payload) => {
      calls.push([command, payload]);
      return command === 'project_waveform' ? new Uint8Array([1, 2]).buffer : [];
    } },
  };
  await projectCall('open', { project });
  await selectProjectMedia(project, 'relink', asset);
  await protectNativeDraft(true);
  const waveform = await projectWaveform(project, asset, 'audio/wav');
  assert.deepEqual([...new Uint8Array(await waveform.arrayBuffer())], [1, 2]);
  assert.deepEqual(calls, [
    ['project_operation', { operation: { kind: 'open', project } }],
    ['project_pick_media', { action: { kind: 'relink', project, asset, confirmed: true } }],
    ['project_protect_draft', { protect: true, close: false }],
    ['project_waveform', { project, asset }],
  ]);
  const url = new URL(mediaUrl(project, asset));
  assert.equal(url.origin, 'https://voxora-media.localhost');
  assert.equal(url.pathname, `/${project}/${asset}`);
});

test('native media selection returns the existing asset explicitly', async () => {
  const selection = { asset, records: [{ id: asset }] };
  globalThis.window = {
    __TAURI_INTERNALS__: { invoke: async (command, payload) => {
      assert.equal(command, 'project_pick_media');
      assert.deepEqual(payload, { action: { kind: 'linked', project, media_type: 'video', select: true } });
      return selection;
    } },
  };
  assert.deepEqual(await selectProjectMedia(project, 'linked', undefined, 'video'), selection);
});

test('subtitle formats retain millisecond timing and stable cue identities through edits', () => {
  const [cue] = readCues('1\n00:00:01,234 --> 00:00:03,987\nFixture\n', false);
  const edited = { ...cue, translation: '示例' };
  assert.match(edited.id, /^[a-f0-9-]{36}$/);
  assert.notEqual(newCue().id, edited.id);
  assert.equal(timeInMilliseconds(edited.start), 1234);
  assert.equal(timeInMilliseconds(edited.end), 3987);
  assert.equal(formatTime(3987, 'SRT'), '00:00:03,987');
  assert.match(writeCues([edited], 'VTT', true), /00:00:01.234 --> 00:00:03.987\nFixture\n示例/);
  assert.match(writeCues([edited], 'ASS', true), /0:00:01.23,0:00:03.98/);
  assert.equal(writeCues([{ ...edited, start: edited.end }], 'SRT', false), null);
});

test('waveform accepts the bounded postMessage byte array', async () => {
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async () => [82, 73, 70, 70] } };
  assert.equal(await (await projectWaveform(project, asset, 'audio/wav')).text(), 'RIFF');
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async () => [256] } };
  await assert.rejects(projectWaveform(project, asset, 'audio/wav'), error => error === 'media_io');
});
