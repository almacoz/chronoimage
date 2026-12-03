/**
 * Which live edits change the agent's next question (spec 3, Requirement 31.4). The Inspector tells the user, so this
 * pins the rule against the real agent and the real recordings: a score edit under strategy 0 leaves every question
 * as recorded; a name edit changes the question; under strategy 1 a score edit does too.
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
async function mainAt6() {
  const api = createRuntimeApi(loaders());
  await api.boot();
  for (let i = 0; i < 6; i++) await api.advance();
  return api;
}
describe('which edits change the next question', () => {
  it('strategy 0: a new score on a top-10 word changes nothing the agent asks, so the run finishes on recorded answers', async () => {
    const api = await mainAt6();
    const top = (await api.inspect('main', 6)).terms!;
    expect((await api.inspect('main', 6)).config.strategy).toBe(0);
    await api.editTerm('main', top[9].slot, { score: 1_000_000_000 });
    const done = await api.run();
    expect(done.branches[0].status).toBe('done');
    expect(done.branches[0].step).toBe(13);
  }, 120_000);
  it('strategy 0: a new name on a top-10 word changes the next question, which has no recorded answer: the run stops one step later', async () => {
    const api = await mainAt6();
    const top = (await api.inspect('main', 6)).terms!;
    await api.editTerm('main', top[0].slot, { name: 'zebrafish' });
    await expect(api.run()).rejects.toMatchObject({ name: 'LiveRequired' });
    const state = await api.getState();
    expect(state.branches[0].status).toBe('blocked');
    expect(state.branches[0].step).toBe(7); // step 7 used the question already asked; the one it asks next carries the edit
    expect(state.branches[0].pending!.prompt).toContain('zebrafish');
  }, 120_000);
  async function strategy1Branch() {
    const api = await mainAt6();
    await api.fork(6, { strategy: 1, workFactor: 500 });
    return api;
  }
  it('strategy 1 without an edit still runs offline (so what stops the next run is the edit)', async () => {
    const api = await strategy1Branch();
    for (let i = 0; i < 8; i++) await api.advanceBranches();
    const b = (await api.getState()).branches.find(x => x.id === 'fork-b')!;
    expect(b.strategy).toBe(1);
    expect(b.status).toBe('done');
  }, 120_000);
  it('strategy 1: a new score on the top word changes the ranking, so the next question has no recorded answer', async () => {
    const api = await strategy1Branch();
    const top = (await api.inspect('fork-b', 6)).terms!;
    await api.editTerm('fork-b', top[9].slot, { score: 1_000_000_000 });
    for (let i = 0; i < 8; i++) await api.advanceBranches().catch(() => undefined);
    const b = (await api.getState()).branches.find(x => x.id === 'fork-b')!;
    expect(b.status).toBe('blocked');
    expect(b.error?.name).toBe('LiveRequired');
    expect(b.step).toBe(7);
  }, 120_000);
});
