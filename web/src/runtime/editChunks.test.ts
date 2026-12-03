/**
 * Which 4 KiB chunks a live edit changed (spec 3, N7-C). The indices come from comparing the manifest of the snapshot before the edit
 * with the one after it, not from where the row should be: a term-table row is 48 bytes and can straddle the border of two chunks, and
 * then the edit can change both. Measured on the real agent at step 6: of 4,771 occupied rows, 62 cross a border (slot 380 "brawling" has
 * 20 bytes in chunk 379 and 28 in the next).
 */
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { CHUNK_SIZE } from '../engine/chunk.js';
import { createRuntimeApi, type Loaders } from './api.js';
import type { FixtureSet } from './effects.js';
import { rowByteOffset } from './termSearch.js';
import { TERM_TABLE } from './termTable.js';
let wasm: Uint8Array;
let fixtures: FixtureSet;
beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
});
const loaders = (): Loaders => ({ loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null });
async function runTo(step: number) {
  const api = createRuntimeApi(loaders());
  await api.boot();
  for (let i = 0; i < step; i++) await api.advance();
  return api;
}
const straddles = (slot: number) => {
  const start = rowByteOffset(slot);
  return Math.floor(start / CHUNK_SIZE) !== Math.floor((start + TERM_TABLE.entrySize - 1) / CHUNK_SIZE);
};
describe('chunks changed by a live edit', () => {
  it('nothing is reported before an edit; after one, the chunks that differ between the manifest before and after it', async () => {
    const api = await runTo(6);
    expect((await api.heatmap('main', 6)).edited).toEqual([]);
    const top = (await api.inspect('main', 6)).terms!;
    await api.editTerm('main', top[2].slot, { name: 'zebrafish' });
    const after = await api.heatmap('main', 6);
    expect(after.edited.length).toBeGreaterThan(0);
    expect(after.edited).toContain(Math.floor(rowByteOffset(top[2].slot) / CHUNK_SIZE)); // the name is written inside the row
    // it is part of what the memory map shows for that step, and a step without an edit has none
    expect((await api.heatmap('main', 5)).edited).toEqual([]);
  }, 60_000);
  it('a row that straddles two chunks: the edit changes both, and both are reported (a computed position would name one)', async () => {
    const api = await runTo(6);
    // a measured straddler: slot 380 ("brawling") at step 6, 20 bytes in chunk 379 and 28 in the next
    const slot = 380;
    expect(straddles(slot)).toBe(true);
    expect((await api.searchTerm('main', 'brawling')).slot).toBe(slot); // it really is that row in this run
    const first = Math.floor(rowByteOffset(slot) / CHUNK_SIZE);
    const second = first + 1;
    // new text (bytes 4..35) and a new score (36..39) land on both sides of the border
    await api.editTerm('main', slot, { name: 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', score: 123_456_789 });
    const view = await api.heatmap('main', 6);
    expect(view.edited).toContain(first);
    expect(view.edited).toContain(second);
    // the position of the row alone (where it starts) would have named only the first one
    expect([Math.floor(rowByteOffset(slot) / CHUNK_SIZE)]).not.toEqual(view.edited);
  }, 60_000);
  it('a score-only edit changes only the chunk that holds the score bytes', async () => {
    const api = await runTo(6);
    const top = (await api.inspect('main', 6)).terms!;
    const slot = top[9].slot;
    const scoreByte = rowByteOffset(slot) + TERM_TABLE.field.score;
    await api.editTerm('main', slot, { score: 999_999_937 });
    const view = await api.heatmap('main', 6);
    expect(view.edited).toEqual([Math.floor(scoreByte / CHUNK_SIZE)]);
  }, 60_000);
});
