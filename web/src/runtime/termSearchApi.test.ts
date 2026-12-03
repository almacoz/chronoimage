/**
 * The memory search through the real runtime API, on the real agent and its recordings (spec 3, Requirement 32).
 * Everything is read from the snapshots: no AI is called (liveFetch is null), so a call would have thrown.
 */
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRuntimeApi, type Loaders } from './api.js';
import type { FixtureSet } from './effects.js';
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
describe('searching the memory over time', () => {
  it('"felix": one row per snapshot, with its place in the top 10 and the chunk where it lives', async () => {
    const api = await runTo(9);
    const r = await api.searchTerm('main', 'felix');
    expect(r.slot).not.toBeNull();
    expect(r.rows.map(x => x.step)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(r.rows.some(x => x.found)).toBe(true);
    const firstFound = r.rows.findIndex(x => x.found);
    expect(r.rows.slice(firstFound).every(x => x.found)).toBe(true); // a word read once stays in the table
    // the place agrees with the Inspector's own top 10 at the last step
    const top = (await api.inspect('main', 9)).terms!.map(t => t.term);
    expect(r.rows.at(-1)!.rank !== null).toBe(top.includes('felix'));
    expect(r.byteOffset).toBe(TERM_TABLE.offset + r.slot! * TERM_TABLE.entrySize);
    expect(r.chunk).toBe(Math.floor(r.byteOffset! / 4096));
    if (r.enteredTop10 !== null) expect(r.rows.find(x => x.step === r.enteredTop10)!.rank).not.toBeNull();
  }, 120_000);
  it('"father" after renaming it: the search follows the row and says it was renamed', async () => {
    const api = await runTo(6);
    const before = await api.searchTerm('main', 'father');
    const slot = before.slot!;
    await api.editTerm('main', slot, { name: 'zebrafish' });
    // One step only: step 7 still uses the question made before the edit; the next one would need an answer that was never recorded.
    await api.advance();
    const after = await api.searchTerm('main', 'father');
    expect(after.slot).toBe(slot);
    expect(after.renames).toEqual([{ step: 6, from: 'father', to: 'zebrafish' }]);
    expect(after.rows.find(x => x.step === 5)!.term).toBe('father');
    expect(after.rows.find(x => x.step === 7)!.term).toBe('zebrafish');
    expect(after.rows.every(x => x.found)).toBe(true);
    // searching the new name finds the same row
    expect((await api.searchTerm('main', 'zebrafish')).slot).toBe(slot);
    expect(after.chunk).toBe(before.chunk);
  }, 120_000);
  it('a word the agent never saw is absent in every snapshot, and a bad word is refused', async () => {
    const api = await runTo(3);
    const r = await api.searchTerm('main', 'qwertyuiop');
    expect(r.slot).toBeNull();
    expect(r.rows.every(x => !x.found)).toBe(true);
    await expect(api.searchTerm('main', 'two words')).rejects.toMatchObject({ name: 'InvalidAction' });
    await expect(api.searchTerm('main', '')).rejects.toMatchObject({ name: 'InvalidAction' });
  }, 60_000);
  it('it changes nothing: the memory hash is the same before and after searching', async () => {
    const api = await runTo(4);
    const before = await api.memoryHash('main');
    await api.searchTerm('main', 'felix');
    expect(await api.memoryHash('main')).toBe(before);
    expect((await api.getState()).branches[0].step).toBe(4);
  }, 60_000);
});
