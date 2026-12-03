/**
 * Requirement 18: a run resumed from an image (a dropped file or the autosave)
 * starts at the image's step and has no record of the steps before it. What
 * needs that history must say so, in a typed error, instead of failing with
 * "No prompt recorded for effect 0" (measured Dec 2 before this fix).
 */
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRuntimeApi, type Loaders } from './api.js';
import type { FixtureSet } from './effects.js';
import { runtimeText } from '../ui/i18n.js';

let wasm: Uint8Array;
let fixtures: FixtureSet;

beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
});

const loaders = (): Loaders => ({ loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null });

async function resumedAt(step: number) {
  const source = createRuntimeApi(loaders());
  await source.boot();
  for (let i = 0; i < step; i++) await source.advance();
  const image = await source.exportImage('main', step);
  const api = createRuntimeApi(loaders());
  await api.boot();
  await api.importImage(image.bytes);
  return api;
}

describe('a run resumed from an image', () => {
  it('Race all three is refused with a typed error that names the resumed step, and the state says so up front', async () => {
    const api = await resumedAt(9);
    const crashed = await api.runToAndCrash(9);
    expect(crashed.raceBlocked).toMatch(/^The steps before step 10 are not in this run: it was resumed from an image at step 9/);
    await expect(api.race(1)).rejects.toMatchObject({ name: 'InvalidAction', message: expect.stringContaining('resumed from an image at step 9') });
    // The run is not damaged by the refusal: it can still be restored and finished.
    await api.resumeFromSnapshot();
    const done = await api.run();
    expect(done.branches[0].status).toBe('done');
    expect(done.raceBlocked).toBeNull();
  }, 60_000);

  it('the same message reads in Spanish through the UI translator, with the step numbers kept', async () => {
    const api = await resumedAt(9);
    const { raceBlocked } = await api.runToAndCrash(9);
    const es = runtimeText('es', raceBlocked!);
    expect(es).not.toBe(raceBlocked);
    expect(es).toContain('paso 10');
    expect(es).toContain('paso 9');
  }, 60_000);

  it('forking at a step before the resumed one says where the run starts, not "run to step N"', async () => {
    const api = await resumedAt(9);
    await expect(api.fork(6, { strategy: 1 })).rejects.toMatchObject({
      name: 'InvalidAction',
      message: 'This run starts at step 9 (resumed from an image), so there is no snapshot at step 6 to fork from; use step 9 or later.',
    });
    await expect(api.forkCoverage(6)).rejects.toMatchObject({ message: expect.stringContaining('This run starts at step 9') });
    // At the resumed step it works, as before.
    const forked = await api.fork(9, { strategy: 1 });
    expect(forked.branches.slice(1).map(b => b.step)).toEqual([9, 9]);
  }, 60_000);

  it('a run that has not reached the fork step keeps the original wording', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    await api.advance();
    await expect(api.fork(6, { strategy: 1 })).rejects.toMatchObject({ message: 'Run the agent to step 6 before forking there' });
  }, 60_000);

  it('a normal run (never resumed) is not affected: the race works and nothing is blocked', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    const crashed = await api.runToAndCrash(5);
    expect(crashed.raceBlocked).toBeNull();
    const race = await api.race(1);
    expect(race.summaries.map(s => [s.strategy, s.hashOk, s.hashFailed])).toEqual([['cold', 1, 0], ['replay', 1, 0], ['restore', 1, 0]]);
  }, 120_000);
});
