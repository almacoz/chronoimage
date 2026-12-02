/**
 * The Worker's RPC surface, driven directly in Node with the real guest and
 * the shipped fixtures: the full default demo path (run, crash, race,
 * resume, fork, run branches, inspect, heatmap) offline.
 */
import { readFile } from 'node:fs/promises';
import fc from 'fast-check';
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

  it('checks offline coverage for another work factor and says exactly where Live is needed', async () => {
    // Measured on the frozen guest: wf 100-1000 are fully covered; at wf 10
    // the strategy-1 branch asks an unrecorded question at step 8.
    const covered = await createRuntimeApi(loaders()).boot({ workFactor: 250 });
    expect(covered.coverage).toMatchObject({ workFactor: 250, baseNeedsLiveAtStep: null, forkStrategy1NeedsLiveAtStep: null });
    expect(covered.recordedLimitation).toBeNull();
    const partial = await createRuntimeApi(loaders()).boot({ workFactor: 10 });
    expect(partial.coverage).toMatchObject({ workFactor: 10, baseNeedsLiveAtStep: null, forkStrategy1NeedsLiveAtStep: 8 });
    expect(partial.recordedLimitation).toContain('strategy 1 branch forked at step 6 asks an unrecorded question at step 8');
    const atDefault = await createRuntimeApi(loaders()).boot();
    expect(atDefault.coverage).toBeNull();
  }, 60_000);

  it('says Recorded needs Live when no fixtures are deployed, and rejects invalid work factors', async () => {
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
      ['main', 0, 13], ['fork-a', 0, DEFAULT_FORK_STEP], ['fork-b', 1, DEFAULT_FORK_STEP],
    ]);
    state = await api.runBranches();
    expect(state.branches.slice(1).map(b => b.status)).toEqual(['done', 'done']);
    expect(await api.memoryHash('fork-a')).toBe(await api.memoryHash('main'));
    expect(await api.memoryHash('fork-b')).not.toBe(await api.memoryHash('main'));

    // Inspector and heatmap come from snapshots.
    const inspect = await api.inspect('fork-b', 10);
    expect(inspect.state.step).toBe(10);
    expect(inspect.state.topTerms).toHaveLength(10);
    expect(inspect.record?.requested?.prompt.startsWith('Thematic focus.')).toBe(true);
    const heat = await api.heatmap('fork-b', 10);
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

  it('Live starts off; the toggle is disabled when the proxy reports it off or a live call fails', async () => {
    const okFetch = (async () => new Response(JSON.stringify({
      text: 'test answer', model: 'test-model', provider: null, finishReason: 'stop', usage: null, cost: null, reasoningTokens: null,
    }), { status: 200 })) as typeof fetch;

    const healthy = await createRuntimeApi(loaders({ liveFetch: okFetch, probeLive: async () => null })).boot();
    expect(healthy).toMatchObject({ mode: 'recorded', liveAvailable: true, liveUnavailableReason: null });

    const disabledApi = createRuntimeApi(loaders({ liveFetch: okFetch, probeLive: async () => 'Live LLM is switched off on this deployment' }));
    const disabled = await disabledApi.boot();
    expect(disabled).toMatchObject({ mode: 'recorded', liveAvailable: false, liveUnavailableReason: 'Live LLM is switched off on this deployment' });
    expect((await disabledApi.setLive(true)).mode).toBe('recorded');

    const failing = (async () => new Response(JSON.stringify({ error: { code: 'upstream_error', message: 'Provider returned HTTP 500' } }), { status: 502 })) as typeof fetch;
    const flaky = createRuntimeApi(loaders({ liveFetch: failing, probeLive: async () => null }));
    await flaky.boot();
    expect((await flaky.setLive(true)).mode).toBe('live');
    await flaky.advance();
    const after = await flaky.advance(); // live fails, recorded fixture serves it
    expect(after.mode).toBe('recorded');
    expect(after.liveAvailable).toBe(false);
    expect(after.liveUnavailableReason).toContain('HTTP 502');
    expect((await flaky.setLive(true)).mode).toBe('recorded');

    const noProxy = await createRuntimeApi(loaders()).boot();
    expect(noProxy).toMatchObject({ liveAvailable: false, liveUnavailableReason: 'Live mode is not configured in this deployment' });
  });

  it('advanceBranches steps both branches together', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    for (let i = 0; i < DEFAULT_FORK_STEP; i++) await api.advance();
    await api.fork();
    const state = await api.advanceBranches();
    expect(state.branches.slice(1).map(b => b.step)).toEqual([DEFAULT_FORK_STEP + 1, DEFAULT_FORK_STEP + 1]);
  }, 60_000);

  it('fork summary, edited config and the transcript', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    await api.run();

    // Default: branch A keeps the snapshot's strategy (0), branch B gets 1.
    await api.fork();
    await api.runBranches();
    const summary = await api.forkSummary();
    expect(summary.branches.map(b => [b.id, b.strategy, b.step])).toEqual([['fork-a', 0, 13], ['fork-b', 1, 13]]);
    expect(summary.shared + summary.diverged).toBe(summary.chunkCount);
    expect(summary.diverged).toBeGreaterThan(0);
    expect(summary.branches[0].state.topTerms).toHaveLength(10);
    expect(summary.branches[1].answers.map(a => a.seq)).toEqual([5, 6, 7, 8, 9, 10, 11]);
    expect((await api.inspect('fork-b', 13)).config).toEqual({ strategy: 1, workFactor: DEFAULT_WORK_FACTOR });
    expect((await api.inspect('main', 6)).config).toEqual({ strategy: 0, workFactor: DEFAULT_WORK_FACTOR });

    // Editing B's strategy to the snapshot's own value: identical continuations give identical results.
    await api.fork(DEFAULT_FORK_STEP, { strategy: 0 });
    const state = await api.runBranches();
    expect(state.branches.slice(1).map(b => b.strategy)).toEqual([0, 0]);
    expect(await api.memoryHash('fork-a')).toBe(await api.memoryHash('fork-b'));
    expect((await api.forkSummary()).diverged).toBe(0);
    await expect(api.fork(DEFAULT_FORK_STEP, { strategy: 2 })).rejects.toMatchObject({ name: 'InvalidAction' });

    const kinds = state.transcript.map(e => e.kind);
    expect(kinds[0]).toBe('boot');
    expect(kinds.filter(k => k === 'fork')).toHaveLength(2);
    const final = state.transcript.find(e => e.kind === 'step' && e.branch === 'main' && e.final);
    expect(final).toMatchObject({ step: 13 });
    expect(state.transcript.every((e, i, all) => i === 0 || e.seq > all[i - 1].seq)).toBe(true);
  }, 120_000);

  it('edit and see the effect: A reproduces the main run, a strategy edit differs, an identical edit has no effect', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    await api.run();
    const mainHash = await api.memoryHash('main');

    await api.fork(DEFAULT_FORK_STEP, { strategy: 1 });
    await api.runBranches();
    let effect = (await api.forkSummary()).effect!;
    expect(effect.control).toEqual({ aHash: mainHash, mainHash, matches: true, aEdited: false });
    expect(effect.changes).toEqual([{ field: 'strategy', step: DEFAULT_FORK_STEP, from: 0, to: 1 }]);
    expect(effect.steps.map(s => s.step)).toEqual([7, 8, 9, 10, 11, 12, 13]);
    expect(effect.topDifferSteps).toBeGreaterThan(0);
    expect(effect.entered.length).toBe(effect.left.length);
    expect(effect.firstAnswerDiffStep).not.toBeNull();
    expect(effect.divergedChunks).toBeGreaterThan(0);
    expect(effect.divergedBytes).toBe(effect.divergedChunks * 4096);
    expect(effect.computeMs.a).toBeGreaterThan(0);
    expect(effect.computeMs.b).toBeGreaterThan(0);

    await api.fork(DEFAULT_FORK_STEP, { strategy: 0, workFactor: DEFAULT_WORK_FACTOR });
    await api.runBranches();
    effect = (await api.forkSummary()).effect!;
    expect(effect.changes).toEqual([]);
    expect(effect).toMatchObject({ topDifferSteps: 0, entered: [], left: [], firstAnswerDiffStep: null, divergedChunks: 0 });
    expect(effect.control.matches).toBe(true);
  }, 120_000);

  it('property: branch A with an unchanged config ends with the main run\'s final memory hash, from any fork step', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    await api.run();
    const mainHash = await api.memoryHash('main');
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 12 }), async step => {
        await api.fork(step, { strategy: 0 });
        await api.runBranches();
        const { effect } = await api.forkSummary();
        expect(effect!.control).toEqual({ aHash: mainHash, mainHash, matches: true, aEdited: false });
        expect(effect!.divergedChunks).toBe(0);
      }),
      { numRuns: 4 },
    );
  }, 180_000);

  it('offline check of B configs: runs each one with no network and reports where Live is needed', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    await expect(api.forkCoverage(DEFAULT_FORK_STEP)).rejects.toMatchObject({ name: 'InvalidAction' });
    await api.run();
    const storeBefore = (await api.getState()).store;
    const coverage = await api.forkCoverage(DEFAULT_FORK_STEP);
    const at = (strategy: number, workFactor: number) => coverage.options.find(o => o.strategy === strategy && o.workFactor === workFactor)?.needsLiveAtStep;
    expect(coverage.options).toHaveLength(8);
    // The recordings cover the base run (strategy 0) and the strategy 1 branch forked at step 6, both at wf 500.
    expect(at(0, DEFAULT_WORK_FACTOR)).toBeNull();
    expect(at(1, DEFAULT_WORK_FACTOR)).toBeNull();
    for (const o of coverage.options) if (o.needsLiveAtStep !== null) expect(o.needsLiveAtStep).toBeGreaterThan(DEFAULT_FORK_STEP);
    expect(await api.forkCoverage(DEFAULT_FORK_STEP)).toBe(coverage); // cached for this run
    // The check uses private stores: the real chunk store is unchanged.
    expect((await api.getState()).store).toEqual(storeBefore);
  }, 120_000);

  it('refuses to race before a crash and to fork before reaching the fork point', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    await expect(api.race()).rejects.toMatchObject({ name: 'InvalidAction' });
    await expect(api.fork()).rejects.toMatchObject({ name: 'InvalidAction' });
  });
});
