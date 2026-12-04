import { describe, expect, it } from 'vitest';
import type { MemoryLayout } from '../runtime/api.js';
import { chooseWindow, firstChangedByte, loadCell, questionIn, readableRuns, structuresIn, WINDOW_BYTES } from './cellCard.js';

const CHUNK = 4096;
const ascii = (text: string): number[] => Array.from(text, ch => ch.charCodeAt(0));
/** A chunk of zeros with `pieces` written at their positions. */
function chunk(pieces: Array<[number, string | number[]]>): Uint8Array {
  const bytes = new Uint8Array(CHUNK);
  for (const [at, what] of pieces) bytes.set(typeof what === 'string' ? ascii(what) : what, at);
  return bytes;
}

describe('readable text in a chunk', () => {
  it('lists runs of four or more printable characters with the position of the first character', () => {
    const runs = readableRuns(chunk([[100, 'segment'], [300, 'analysis of terms']]));
    expect(runs).toEqual([{ offset: 100, text: 'segment' }, { offset: 300, text: 'analysis of terms' }]);
  });
  it('accepts a three-letter word such as "man" when the chunk also has longer text', () => {
    const runs = readableRuns(chunk([[10, 'the old man'], [200, 'man'], [400, 'saw']]));
    expect(runs.map(r => r.text)).toEqual(['the old man', 'man', 'saw']);
  });
  it('rejects three printable bytes of binary data when the chunk has no longer text', () => {
    expect(readableRuns(chunk([[50, '9oP'], [90, 'I._'], [130, 'abc']]))).toEqual([]);
  });
  it('rejects a three-character run that is not made of letters, even next to real text', () => {
    const runs = readableRuns(chunk([[10, 'segment'], [100, 's<?'], [200, '1a2'], [300, 'saw']]));
    expect(runs.map(r => r.text)).toEqual(['segment', 'saw']);
  });
  it('gives the position of the trimmed text, not of the spaces before it', () => {
    expect(readableRuns(chunk([[20, '   hello  ']]))).toEqual([{ offset: 23, text: 'hello' }]);
  });
  it('keeps at most 8 runs and shortens each to 160 characters', () => {
    const many = chunk(Array.from({ length: 12 }, (_, i): [number, string] => [i * 200, `word${i}${'x'.repeat(i === 0 ? 300 : 0)}`]));
    const runs = readableRuns(many);
    expect(runs).toHaveLength(8);
    expect(runs[0].text).toHaveLength(161);
    expect(runs[0].text.endsWith('…')).toBe(true);
  });
  it('finds nothing in a chunk of zeros', () => {
    expect(readableRuns(new Uint8Array(CHUNK))).toEqual([]);
  });
});

describe('reading a chunk for the card', () => {
  const reader = (versions: Record<number, Uint8Array | null>) => {
    const asked: number[] = [];
    return { asked, read: async (step: number) => { asked.push(step); return versions[step] ?? null; } };
  };
  it('a chunk with readable text is read once: the previous step is not needed', async () => {
    const r = reader({ 5: chunk([[100, 'segment']]), 4: chunk([]) });
    const loaded = await loadCell(r.read, 5, true, () => true);
    expect(r.asked).toEqual([5]);
    expect(loaded?.runs).toEqual([{ offset: 100, text: 'segment' }]);
    expect(loaded?.change).toBeNull();
  });
  it('a changed chunk without text reads the previous step and reports the first byte that changed', async () => {
    const r = reader({ 5: chunk([[700, [0, 0, 9]]]), 4: chunk([[700, [0, 0, 8]]]) });
    const loaded = await loadCell(r.read, 5, true, () => true);
    expect(r.asked).toEqual([5, 4]);
    expect(loaded?.change).toBe(702);
  });
  it('does not read the previous step when the chunk did not change in this step or there is no earlier step', async () => {
    const r = reader({ 5: chunk([[700, [1]]]), 4: chunk([]) });
    await loadCell(r.read, 5, false, () => true);
    expect(r.asked).toEqual([5]);
  });
  it('when the previous step cannot be read the card says nothing about a change', async () => {
    const r = reader({ 5: chunk([[700, [1]]]) });
    expect((await loadCell(r.read, 5, true, () => true))?.change).toBeNull();
  });
  it('when the chunk cannot be read, the card says so and reads nothing else', async () => {
    const r = reader({});
    expect(await loadCell(r.read, 5, true, () => true)).toEqual({ bytes: null, runs: [], change: null });
    expect(r.asked).toEqual([5]);
  });
  it('drops the answer when another cell was entered meanwhile, before and between the reads', async () => {
    const first = reader({ 5: chunk([[700, [1]]]), 4: chunk([]) });
    expect(await loadCell(first.read, 5, true, () => false)).toBeNull();
    expect(first.asked).toEqual([5]);
    let current = true;
    const versions: Record<number, Uint8Array> = { 5: chunk([[700, [1]]]), 4: chunk([]) };
    const asked: number[] = [];
    const second = await loadCell(async step => { asked.push(step); if (step === 4) current = false; return versions[step]; }, 5, true, () => current);
    expect(second).toBeNull();
    expect(asked).toEqual([5, 4]);
  });
});

describe('where the 32 bytes start', () => {
  it('first change: the first byte that differs, or null when equal', () => {
    const a = chunk([[500, [1, 2, 3]]]);
    const b = chunk([[500, [1, 9, 3]]]);
    expect(firstChangedByte(b, a)).toBe(501);
    expect(firstChangedByte(a, a.slice())).toBeNull();
  });
  it('around the first readable text: 8 bytes of lead, then the text', () => {
    expect(chooseWindow(CHUNK, 100, 7)).toEqual({ start: 92, length: WINDOW_BYTES, reason: 'text' });
  });
  it('keeps the window inside the chunk at both ends', () => {
    expect(chooseWindow(CHUNK, 3, null)).toEqual({ start: 0, length: 32, reason: 'text' });
    expect(chooseWindow(CHUNK, 4090, null)).toEqual({ start: CHUNK - 32, length: 32, reason: 'text' });
  });
  it('without readable text it goes to the first changed byte, and without that to the start', () => {
    expect(chooseWindow(CHUNK, null, 700)).toEqual({ start: 692, length: 32, reason: 'change' });
    expect(chooseWindow(CHUNK, null, null)).toEqual({ start: 0, length: 32, reason: 'start' });
  });
  it('a chunk shorter than 32 bytes is shown whole', () => {
    expect(chooseWindow(10, null, null)).toEqual({ start: 0, length: 10, reason: 'start' });
  });
});

// The positions of the real agent (read from its exports and TERM_TABLE at run time in memoryMap.test.ts); typed here only to test the arithmetic.
const layout: MemoryLayout = {
  state: { offset: 3_114_256, bytes: 1056 },
  config: { offset: 1_472_676, bytes: 8 },
  io: { offset: 1_472_684, bytes: 65_536, promptBytes: 118 },
  termTable: { offset: 1_538_220, rowBytes: 48, rows: 16_384 },
};
describe('what lives in a chunk', () => {
  it('the term table starts inside chunk 375 at byte 2220 and its first row is row 0', () => {
    const terms = structuresIn(375, CHUNK, layout).find(x => x.kind === 'terms');
    expect(terms).toMatchObject({ kind: 'terms', from: 2220, to: 4095, startsBefore: false, endsAfter: true, rows: { first: 0, last: 39, firstStartsBefore: false, lastEndsAfter: true } });
  });
  it('a row that crosses the border counts for both chunks (row 39 spans chunks 375 and 376)', () => {
    const left = structuresIn(375, CHUNK, layout).find(x => x.kind === 'terms')!;
    const right = structuresIn(376, CHUNK, layout)[0];
    expect(left.rows).toMatchObject({ last: 39, lastEndsAfter: true });
    expect(right.rows).toMatchObject({ first: 39, firstStartsBefore: true });
    expect(right).toMatchObject({ startsBefore: true, endsAfter: true, from: 0, to: 4095 });
  });
  it('the last chunk of the table ends at its last row, 16383', () => {
    const [terms] = structuresIn(567, CHUNK, layout);
    expect(terms).toMatchObject({ kind: 'terms', from: 0, to: 2219, startsBefore: true, endsAfter: false, rows: { last: 16_383, lastEndsAfter: false } });
    expect(structuresIn(568, CHUNK, layout)).toEqual([]);
    expect(structuresIn(374, CHUNK, layout).map(x => x.kind)).toEqual(['io']); // before the table: the I/O buffer
  });
  it('the rows of consecutive chunks cover the table with no gap', () => {
    let next = 0;
    for (let i = 375; i <= 567; i++) {
      const rows = structuresIn(i, CHUNK, layout).find(x => x.kind === 'terms')!.rows!;
      expect(rows.first === next || rows.first === next - 1).toBe(true);
      next = rows.last + 1;
    }
    expect(next).toBe(16_384);
  });
  it('names the config block and the state block where the agent exports them', () => {
    expect(structuresIn(359, CHUNK, layout).find(x => x.kind === 'config')).toEqual({ kind: 'config', from: 1_472_676 - 359 * CHUNK, to: 1_472_683 - 359 * CHUNK, startsBefore: false, endsAfter: false });
    const state = structuresIn(760, CHUNK, layout);
    expect(state).toHaveLength(1);
    expect(state[0]).toMatchObject({ kind: 'state', startsBefore: false, endsAfter: false });
    expect(state[0].to - state[0].from + 1).toBe(1056);
  });
  it('a structure that ends exactly at a border, or starts exactly on one, does not touch the next or the previous chunk', () => {
    const edge: MemoryLayout = { state: { offset: CHUNK - 1056, bytes: 1056 }, config: { offset: 2 * CHUNK, bytes: 8 }, io: { offset: 5 * CHUNK, bytes: 100, promptBytes: null }, termTable: null };
    expect(structuresIn(0, CHUNK, edge)).toEqual([{ kind: 'state', from: CHUNK - 1056, to: CHUNK - 1, startsBefore: false, endsAfter: false }]);
    expect(structuresIn(1, CHUNK, edge)).toEqual([]);
    expect(structuresIn(2, CHUNK, edge)).toEqual([{ kind: 'config', from: 0, to: 7, startsBefore: false, endsAfter: false }]);
  });
  it('the I/O buffer starts in chunk 359 right after the config block, so that chunk names both, in the order they lie', () => {
    const both = structuresIn(359, CHUNK, layout);
    expect(both.map(x => x.kind)).toEqual(['config', 'io']);
    expect(both[0]).toMatchObject({ from: 2212, to: 2219 });
    expect(both[1]).toMatchObject({ kind: 'io', from: 2220, to: 4095, startsBefore: false, endsAfter: true });
  });
  it('the buffer fills the chunks 360 to 374 and ends in 375 at byte 2219, exactly where the term table begins: that chunk names both', () => {
    for (let i = 360; i <= 374; i++) expect(structuresIn(i, CHUNK, layout).map(x => x.kind), `chunk ${i}`).toEqual(['io']);
    const both = structuresIn(375, CHUNK, layout);
    expect(both.map(x => x.kind)).toEqual(['io', 'terms']);
    expect(both[0]).toMatchObject({ from: 0, to: 2219, startsBefore: true, endsAfter: false });
    expect(both[1]).toMatchObject({ from: 2220, to: 4095, startsBefore: false, endsAfter: true });
    expect(structuresIn(376, CHUNK, layout).map(x => x.kind)).toEqual(['terms']);
    expect(structuresIn(358, CHUNK, layout)).toEqual([]);
  });
  it('a chunk with nothing known has no structures, and without a verified term table it says nothing about the table', () => {
    expect(structuresIn(10, CHUNK, layout)).toEqual([]);
    expect(structuresIn(400, CHUNK, { ...layout, termTable: null })).toEqual([]);
  });
});

describe('the question stored in the I/O buffer', () => {
  const question = 'Segment analysis. Key terms: found, father, zebrafish. Describe theme in max 25 words.';
  const prompt = new TextEncoder().encode(question);
  const withQuestion = (): Uint8Array => chunk([[2220, Array.from(prompt)], [2220 + prompt.length, ascii('and a leftover of the previous answer')]]);
  const io = (promptBytes: number | null): MemoryLayout => ({ ...layout, io: { offset: 1_472_684, bytes: 65_536, promptBytes } });
  it('is the first bytes of the buffer, as long as the step says the question is, and not the leftover after it', () => {
    expect(questionIn(359, CHUNK, io(prompt.length), withQuestion())).toBe(question);
  });
  it('a chunk that does not hold the start of the buffer has no question, whatever its text', () => {
    expect(questionIn(360, CHUNK, io(prompt.length), withQuestion())).toBeNull();
    expect(questionIn(358, CHUNK, io(prompt.length), withQuestion())).toBeNull();
  });
  it('when the step has no question on record there is nothing to show', () => {
    expect(questionIn(359, CHUNK, io(null), withQuestion())).toBeNull();
    expect(questionIn(359, CHUNK, io(0), withQuestion())).toBeNull();
  });
  it('a question that runs past the end of the chunk is cut at the chunk, never read from the next one', () => {
    const near: MemoryLayout = { ...layout, io: { offset: CHUNK * 359 + 4090, bytes: 65_536, promptBytes: 40 } };
    const bytes = chunk([[4090, ascii('abcdef')]]);
    expect(questionIn(359, CHUNK, near, bytes)).toBe('abcdef');
  });
  it('multi-byte characters are decoded, not cut into pieces', () => {
    const text = 'tíldes y ñandú';
    const bytes = chunk([[2220, Array.from(new TextEncoder().encode(text))]]);
    expect(questionIn(359, CHUNK, io(new TextEncoder().encode(text).length), bytes)).toBe(text);
  });
});

