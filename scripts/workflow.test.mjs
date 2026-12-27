import assert from 'node:assert/strict';
import test from 'node:test';
import { applicableTabs, initialWorkflow, updateOption } from '../src/workflow.ts';
import { documentText, sameTextInputs, textDraft, transferredSources } from '../src/fileTextWorkflow.ts';
import { reassociateVideoText, timedVideoSegments, untimedVideoText } from '../src/videoTiming.ts';

const sourceSlots = [
  { id: 'one', text: 'Check the routng table for duplicate routes.', start_ms: 200, end_ms: 2400, lineage: [] },
  { id: 'two', text: 'Then review the routing protocol and verify the next hop.', start_ms: 2800, end_ms: 6100, lineage: [] },
];

test('ordered overlapping video cues retain both original timing anchors', () => {
  const overlapping = [sourceSlots[0], { ...sourceSlots[1], start_ms: 2200 }];
  assert.ok(timedVideoSegments(overlapping, 6.1));
  assert.equal(timedVideoSegments([...overlapping].reverse(), 6.1), false);
  const edited = reassociateVideoText('First line.\n\nSecond line.', overlapping, [], true);
  assert.deepEqual(edited.map(({ start_ms, end_ms }) => [start_ms, end_ms]), [[200, 2400], [2200, 6100]]);
});

test('video timing survives terminology corrections, paragraph changes, and small insertions and deletions', () => {
  const edited = 'Check the routing table. For duplicate routes! Then review the protocol, and carefully verify the next hop.';
  const result = reassociateVideoText(edited, sourceSlots, []);
  assert.deepEqual(result.map(({ start_ms, end_ms, lineage }) => [start_ms, end_ms, lineage]),
    [[200, 2400, ['one']], [2800, 6100, ['two']]]);
  assert.equal(result.map(part => part.text).join(' '), edited);
  assert.ok(timedVideoSegments(result, 6.1));
  assert.equal(timedVideoSegments(result, 6), false);
  assert.equal(timedVideoSegments([...result].reverse()), false);
  assert.equal(reassociateVideoText(sourceSlots[1].text, sourceSlots, [])[0].start_ms, 2800);
});

test('externally prepared video text needs explicit paragraph review when anchors cannot be inferred', () => {
  const edited = 'Vérifiez la table.\n\nConfirmez le prochain saut.\n第二行。';
  assert.equal(reassociateVideoText(edited, sourceSlots, []), null);
  assert.equal(reassociateVideoText('Un seul paragraphe.', sourceSlots, [], true), null);
  assert.equal(untimedVideoText(edited, []).map(part => part.text).join(''), edited);
  const reviewed = reassociateVideoText(edited, sourceSlots, [], true);
  assert.deepEqual(reviewed.map(part => part.text), ['Vérifiez la table.', 'Confirmez le prochain saut.\n第二行。']);
  assert.equal(reassociateVideoText(edited, sourceSlots, reviewed, true)[1].id, reviewed[1].id);
});

test('text transfer preserves language and original results while replacing only destination inputs', () => {
  const french = textDraft('French', 'Previous French input.');
  const english = textDraft('English', 'Previous English input.');
  const result = { ...textDraft('German', 'Prior German result.'), stage: 'translated' };
  const source = [{ language: 'German', text: 'Bearbeitet.' }, { language: 'French', text: 'Modifié.' }];
  const next = transferredSources(source, [english, french, result]);
  assert.equal(next[0], result);
  assert.equal(next[2].id, french.id);
  assert.deepEqual(next.slice(1).map(item => ({ language: item.language, text: documentText(item) })), source);
  assert.equal(documentText(french), 'Previous French input.');
  assert.ok(sameTextInputs(source, [...source].reverse()));
  assert.equal(sameTextInputs(source, [{ ...source[0], text: 'Outdated.' }, source[1]]), false);
});

test('operation choices expose only relevant production tabs', () => {
  const empty = { text: false, media: false, cues: false };
  const start = initialWorkflow();
  assert.deepEqual(applicableTabs(start, empty), { input: true, review: false, voice: false, subtitles: false, export: false });
  assert.deepEqual(applicableTabs(updateOption(start, 'extract', true), { ...empty, media: true }),
    { input: true, review: false, voice: false, subtitles: false, export: true });
  assert.deepEqual(applicableTabs(updateOption(start, 'captions', true), empty),
    { input: true, review: false, voice: false, subtitles: true, export: false });
  assert.equal(applicableTabs({ ...start, input: 'text', options: ['polishText', 'translate'] }, empty).review, false);
});

test('polishing and localization coexist while text voice alternatives are exclusive', () => {
  const live = updateOption(updateOption(initialWorkflow(), 'polish', true), 'localize', true);
  assert.deepEqual(live.options, ['polish', 'localize']);
  const base = { ...initialWorkflow(), input: 'text' };
  const text = updateOption(updateOption(updateOption(base, 'translate', true), 'ownVoice', true), 'standardVoice', true);
  assert.deepEqual(text.options, ['translate', 'standardVoice']);
  assert.equal(applicableTabs(text, { text: true, media: false, cues: false }).voice, true);
});
