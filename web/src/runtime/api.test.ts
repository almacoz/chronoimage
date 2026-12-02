/**
 * The Worker's RPC surface, driven directly in Node with the real guest and
 * the shipped fixtures: the full default demo path (run, crash, race,
 * resume, fork, run branches, inspect, heatmap) offline.
 */
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '../engine/chunk.js';
import { createRuntimeApi, type ApiEvent, type Loaders } from './api.js';
import { DEFAULT_FORK_STEP, DEFAULT_WORK_FACTOR } from './defaults.js';
import type { FixtureSet } from './effects.js';

let wasm: Uint8Array;
let fixtures: FixtureSet;

beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
});

function loaders(overrides: Partial<Loaders> = {}): Loaders {
  return { loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null, ...overrides };
}

describe('Runtime API', () => {
  it('rejects calls before boot', async () => {
    const api = createRuntimeApi(loaders());
    await expect(api.getState()).rejects.toMatchObject({ name: 'NotBooted' });
  });

  it('boots in Recorded mode with matching fixtures and no limitation at the default work factor', async () => {
    const api = createRuntimeApi(loaders());
    const state = await api.boot();
    expect(state.mode).toBe('recorded');
    expect(state.workFactor).toBe(DEFAULT_WORK_FACTOR);
    expect(state.moduleHash).toBe(await sha256Hex(wasm));
    expect(state.fixtures).toMatchObject({ entries: fixtures.entries.length, workFactor: DEFAULT_WORK_FACTOR, moduleMatches: true, forkStep: DEFAULT_FORK_STEP });
    expect(state.recordedLimitation).toBeNull();
    expect(state.chunkCount).toBe(2048);
    expect(state.branches.map(b => b.id)).toEqual(['main']);
    expect(structuredClone(state)).toEqual(state);
  });

  it('says Recorded needs Live for another work factor, or when no fixtures are deployed', async () => {
    const other = await createRuntimeApi(loaders()).boot({ workFactor: 100 });
    expect(other.recordedLimitation).toContain('recorded at work factor 500');
    const none = await createRuntimeApi(loaders({ loadFixtures: async () => null })).boot();
    expect(none.recordedLimitation).toContain('No recorded responses');
    await expect(createRuntimeApi(loaders()).boot({ workFactor: 0 })).rejects.toMatchObject({ name: 'InvalidAction' });
  });

  it('runs the whole default demo path offline', async () => {
    const api = createRuntimeApi(loaders());
    const events: ApiEvent[] = [];
    await api.subscribe(event => events.push(structuredClone(event)));
    await api.boot();

    // Run to step 9, crash there.
    let state = await api.runToAndCrash(9);
    const main = () => state.branches[0];
    expect(main().status).toBe('crashed');
    expect(state.crash).toEqual({ step: 9 });
    expect(state.store.chunks).toBeGreaterThan(0);

    // Race: 2 repetitions to keep the test fast (UI default is 5).
    const race = await api.race(2);
    expect(race.step).toBe(9);
    expect(race.summaries.map(s => [s.strategy, s.n, s.hashOk, s.hashFailed])).toEqual([
      ['cold', 2, 2, 0], ['replay', 2, 2, 0], ['restore', 2, 2, 0],
    ]);
    expect(race.derivedCold.effects).toBe(8);
    expect(race.derivedCold.llmWaitMs).toBeGreaterThan(0);
    expect(race.derivedCold.recordedEffects).toBe(8);
    expect(events.some(e => e.type === 'progress' && e.done === e.total)).toBe(true);

    // Resume from the snapshot and finish.
    const resumed = await api.resumeFromSnapshot();
    expect(resumed.state.branches[0].status).toBe('ready');
    expect(resumed.state.crash).toBeNull();
    state = await api.run();
    expect(main().status).toBe('done');
    expect(main().run.label).toBe('recorded');

    // Fork at the default point into strategy 0 and 1, run both.
    state = await api.fork();
    expect(state.branches.map(b => [b.id, b.strategy, b.step])).toEqual([
      ['main', 0, 13], ['fork-s0', 0, DEFAULT_FORK_STEP], ['fork-s1', 1, DEFAULT_FORK_STEP],
    ]);
    state = await api.runBranches();
    expect(state.branches.slice(1).map(b => b.status)).toEqual(['done', 'done']);
    expect(await api.memoryHash('fork-s0')).toBe(await api.memoryHash('main'));
    expect(await api.memoryHash('fork-s1')).not.toBe(await api.memoryHash('main'));

    // Inspector and heatmap come from snapshots.
    const inspect = await api.inspect('fork-s1', 10);
    expect(inspect.state.step).toBe(10);
    expect(inspect.state.topTerms).toHaveLength(10);
    expect(inspect.record?.requested?.prompt.startsWith('Thematic focus.')).toBe(true);
    const heat = await api.heatmap('fork-s1', 10);
    expect(heat.chunkCount).toBe(2048);
    expect(heat.changed.length).toBe(inspect.record!.capture.dirtyChunkCount);
    expect(heat.comparison).not.toBeNull();
    expect(heat.comparison!.diverged.length).toBeGreaterThan(0);
    expect(heat.comparison!.shared + heat.comparison!.diverged.length).toBe(2048);
    expect(structuredClone(state)).toEqual(state);
  }, 180_000);

  it('retries a blocked step: Recorded with no fixtures blocks, turning Live on unblocks it', async () => {
    // TEST DATA ONLY: a fake proxy reply.
    const liveFetch = (async () => new Response(JSON.stringify({
      text: 'test answer', model: 'test-model', provider: null, finishReason: 'stop', usage: null, cost: null, reasoningTokens: null,
    }), { status: 200 })) as typeof fetch;
    const api = createRuntimeApi(loaders({ loadFixtures: async () => null, liveFetch }));
    await api.boot();
    await api.advance();
    await expect(api.advance()).rejects.toMatchObject({ name: 'LiveRequired' });
    expect((await api.getState()).branches[0].status).toBe('blocked');
    await api.setLive(true);
    const state = await api.advance();
    expect(state.branches[0].status).toBe('ready');
    expect(state.branches[0].step).toBe(2);
    expect(state.branches[0].run.label).toBe('live');
  });

  it('advanceBranches steps both branches together', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    for (let i = 0; i < DEFAULT_FORK_STEP; i++) await api.advance();
    await api.fork();
    const state = await api.advanceBranches();
    expect(state.branches.slice(1).map(b => b.step)).toEqual([DEFAULT_FORK_STEP + 1, DEFAULT_FORK_STEP + 1]);
  }, 60_000);

  it('refuses to race before a crash and to fork before reaching the fork point', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    await expect(api.race()).rejects.toMatchObject({ name: 'InvalidAction' });
    await expect(api.fork()).rejects.toMatchObject({ name: 'InvalidAction' });
  });
});
