/**
 * P1.3 (closing review): "does it end exactly as if it had never crashed?" is answered by running the whole job again, offline and in the
 * background, and comparing the fingerprint of the final memory. The check is only made when it is a fair comparison: a finished main run
 * that came from nothing but recorded answers and no edits.
 */
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRuntimeApi, type Loaders } from './api.js';
import type { FixtureSet } from './effects.js';
let wasm: Uint8Array;
let fixtures: FixtureSet;
beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
});
const loaders = (): Loaders => ({ loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null });
async function booted() {
  const api = createRuntimeApi(loaders());
  await api.boot();
  return api;
}
// Not covered here: (1) a main run that used a live answer, because these tests have no live provider; (2) a re-run that ends in a different memory (matches false). The executor copies the recorded entries when it loads them, so
// the recording cannot be changed after the main run; the sentence for that case is tested in narration.test.ts with a given result.
describe('verifyUninterrupted', () => {
  it('run, crash at 9, restore, final: the final memory has the same fingerprint as an uninterrupted run', async () => {
    const api = await booted();
    await api.runToAndCrash(9);
    await api.resumeFromSnapshot();
    for (let i = 9; i < 13; i++) await api.advance();
    const check = await api.verifyUninterrupted();
    expect(check).not.toBeNull();
    expect(check!.matches).toBe(true);
    // the fingerprint is the start of the SHA-256 of the main run's own final memory
    expect(check!.hash).toBe((await api.memoryHash('main')).slice(0, 12));
    expect(check!.hash).toMatch(/^[0-9a-f]{12}$/);
    expect(check!.busyMs).toBeGreaterThan(0);
  }, 90_000);
  it('the fingerprint it reports is the main run\'s own final memory, not a placeholder', async () => {
    const api = await booted();
    for (let i = 0; i < 13; i++) await api.advance();
    const check = await api.verifyUninterrupted();
    expect(check!.matches).toBe(true);
    expect(check!.hash).toBe((await api.memoryHash('main')).slice(0, 12));
    // a different run (other work factor) ends in a different memory, so a fingerprint taken from it would not be this one
    const other = createRuntimeApi(loaders());
    await other.boot({ workFactor: 1000 });
    for (let i = 0; i < 13; i++) await other.advance();
    const otherCheck = await other.verifyUninterrupted();
    expect(otherCheck!.matches).toBe(true);
    expect(otherCheck!.hash).not.toBe(check!.hash);
  }, 120_000);
  it('says nothing when it would not be a fair comparison', async () => {
    // not finished
    const unfinished = await booted();
    for (let i = 0; i < 6; i++) await unfinished.advance();
    expect(await unfinished.verifyUninterrupted()).toBeNull();
    // an edit in main: a score under strategy 0 lets the run finish offline, but it is no longer the run the recording describes
    const edited = await booted();
    for (let i = 0; i < 6; i++) await edited.advance();
    const slot = (await edited.searchTerm('main', 'father')).slot!;
    await edited.editTerm('main', slot, { score: 5 });
    for (let i = 6; i < 13; i++) await edited.advance();
    expect((await edited.getState()).branches[0].status).toBe('done');
    expect(await edited.verifyUninterrupted()).toBeNull();
    // a run that came from an image
    const source = await booted();
    for (let i = 0; i < 9; i++) await source.advance();
    const image = (await source.exportImage('main', 9)).bytes;
    const resumed = await booted();
    await resumed.importImage(image);
    for (let i = 9; i < 13; i++) await resumed.advance();
    expect((await resumed.getState()).branches[0].status).toBe('done');
    expect(await resumed.verifyUninterrupted()).toBeNull();
  }, 120_000);
});
