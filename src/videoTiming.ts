import type { Segment } from './projectClient';

export function timedVideoSegments(segments: Segment[], duration?: number) {
  return segments.length > 0 && segments.every((segment, index) =>
    segment.start_ms !== null && segment.end_ms !== null && segment.end_ms > segment.start_ms &&
    Boolean(segment.text.trim()) && (index === 0 || segments[index - 1].start_ms! <= segment.start_ms) &&
    (duration === undefined || segment.end_ms <= Math.round(duration * 1000)));
}

function words(value: string) {
  return [...value.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}\p{M}]+/gu)]
    .map(match => ({ token: match[0].normalize('NFKC').toLowerCase(), start: match.index! }));
}

function assign(wordsBefore: string[], wordsAfter: string[]) {
  const match = wordsAfter.map(() => -1);
  const commonLength = Math.min(wordsBefore.length, wordsAfter.length);
  let first = 0;
  while (first < commonLength && wordsBefore[first] === wordsAfter[first]) {
    match[first] = first;
    first++;
  }
  let endBefore = wordsBefore.length;
  let endAfter = wordsAfter.length;
  while (endBefore > first && endAfter > first && wordsBefore[endBefore - 1] === wordsAfter[endAfter - 1]) {
    match[--endAfter] = --endBefore;
  }
  const oldLength = endBefore - first;
  const newLength = endAfter - first;
  const width = newLength + 1;
  if ((oldLength + 1) * width > 2_000_000) return null;
  const lengths = new Uint16Array((oldLength + 1) * width);
  for (let i = oldLength - 1; i >= 0; i--) for (let j = newLength - 1; j >= 0; j--) {
    const index = i * width + j;
    lengths[index] = wordsBefore[first + i] === wordsAfter[first + j] ? 1 + lengths[index + width + 1] :
      Math.max(lengths[index + width], lengths[index + 1]);
  }
  if (first + wordsAfter.length - endAfter + lengths[0] < Math.ceil(wordsAfter.length * .66)) return null;
  for (let i = 0, j = 0; i < oldLength && j < newLength;) {
    if (wordsBefore[first + i] === wordsAfter[first + j]) match[first + j++] = first + i++;
    else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) i++;
    else j++;
  }
  return match;
}

function slotSegment(slot: Segment, value: string, current: Segment[]): Segment {
  const prior = current.find(part => part.start_ms === slot.start_ms && part.end_ms === slot.end_ms);
  return { ...slot, id: prior?.id ?? crypto.randomUUID(), text: value.trim(),
    lineage: prior?.lineage ?? [slot.id] };
}

export function reassociateVideoText(value: string, anchor: Segment[], current: Segment[], review = false): Segment[] | null {
  if (!timedVideoSegments(anchor) || !value.trim()) return null;
  if (review) {
    const blocks = value.trim().split(/\r?\n[ \t]*\r?\n+/).filter(block => block.trim());
    return blocks.length === anchor.length && blocks.every(block => block.length <= 16384)
      ? anchor.map((slot, i) => slotSegment(slot, blocks[i], current)) : null;
  }
  const before = anchor.flatMap((segment, slot) => words(segment.text).map(word => ({ ...word, slot })));
  const after = words(value);
  if (!after.length) return null;
  const match = assign(before.map(word => word.token), after.map(word => word.token));
  if (!match) return null;
  const owners = match.map(index => index < 0 ? -1 : before[index].slot);
  for (let i = 0; i < owners.length;) {
    if (owners[i] !== -1) { i++; continue; }
    const start = i;
    while (owners[i] === -1) i++;
    const left = owners[start - 1], right = owners[i];
    // Keep small corrections within a known slot or at a nearby boundary.
    // Longer insertions and edits spanning removed slots need an explicit review.
    if (i - start > 4 || (left !== undefined && right !== undefined && right - left > 1)) return null;
    owners.fill(left ?? right, start, i);
  }
  const result: Segment[] = [];
  for (let i = 0; i < after.length;) {
    const first = i, slot = owners[i++];
    while (i < after.length && owners[i] === slot) i++;
    const text = value.slice(first === 0 ? 0 : after[first].start, after[i]?.start ?? value.length);
    if (text.length > 16384 || !anchor[slot]) return null;
    result.push(slotSegment(anchor[slot], text, current));
  }
  return result;
}

export function untimedVideoText(value: string, current: Segment[]): Segment[] {
  return (value.match(/[\s\S]{1,8192}/gu) ?? []).map((text, i) => ({
    id: current[i]?.id ?? crypto.randomUUID(), text, start_ms: null, end_ms: null, lineage: [],
  }));
}

