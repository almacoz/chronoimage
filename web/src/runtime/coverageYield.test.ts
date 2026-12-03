/**
 * The offline fork-coverage check starts by itself when the page is idle after
 * step 6. Clicking Step then used to wait for the whole check (about 1.7 s in
 * Chrome, 2 to 3 s here). The click now waits for at most one step of the check,
 * and the check's result is the same as when nothing interrupts it.
 */
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRuntimeApi, type ForkCoverage } from './api.js';
import type { FixtureSet } from './effects.js';

let wasm: Uint8Array;
let fixtures: FixtureSet;

beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
});

async function atStep6() {
  const api = createRuntimeApi({ loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null });
  await api.boot();
  for (let i = 0; i < 6; i++) await api.advance();
  return api;
}

const verdicts = (c: ForkCoverage) => c.options.map(o => ({ strategy: o.strategy, workFactor: o.workFactor, needsLiveAtStep: o.needsLiveAtStep }));

describe('fork coverage check gives way to the user', () => {
  it('a step clicked while the check runs finishes before the check, and the check reports the same verdicts', async () => {
    const quiet = await atStep6();
    const uninterrupted = await quiet.forkCoverage(6);

    const api = await atStep6();
    let coverageDone = false;
    const coverage = api.forkCoverage(6).then(c => {
      coverageDone = true;
      return c;
    });
    // The check starts after 250 ms without an action (BACKGROUND_GRACE_MS) and runs for seconds here:
    // at 600 ms it is surely running.
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(coverageDone).toBe(false);
    const t = performance.now();
    const state = await api.advance();
    const waited = performance.now() - t;
    expect(coverageDone).toBe(false); // before: the step waited for the whole check
    console.log(`step 7 while the check runs: ${waited.toFixed(0)} ms`);
    expect(state.branches.find(b => b.id === 'main')!.step).toBe(7);

    const interrupted = await coverage;
    expect(verdicts(interrupted)).toEqual(verdicts(uninterrupted));
    expect(interrupted.step).toBe(6);
  }, 120_000);

  it('a race started while the check runs still measures every strategy and every state hash matches', async () => {
    const api = await atStep6();
    await api.runToAndCrash(9);
    const coverage = api.forkCoverage(6);
    await new Promise(resolve => setTimeout(resolve, 600));
    const race = await api.race(1);
    for (const summary of race.summaries) expect(summary.hashFailed).toBe(0);
    await coverage;
  }, 120_000);
});
