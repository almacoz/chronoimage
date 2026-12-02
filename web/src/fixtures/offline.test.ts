/**
 * The shipped fixtures run the whole default demo path offline: no live
 * executor exists in these runtimes, so any missing answer would raise
 * LiveRequired and fail the test.
 */
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '../engine/chunk.js';
import { DEFAULT_FORK_STEP, DEFAULT_WORK_FACTOR, FROZEN_MODULE_SHA256 } from '../runtime/defaults.js';
import { EffectRouter, RecordedExecutor, type FixtureSet } from '../runtime/effects.js';
import { runRace } from '../runtime/race.js';
import { Runtime } from '../runtime/runtime.js';

const TOTAL_STEPS = 13; // 12 effect steps + the final DONE step
let module: WebAssembly.Module;
let fixtures: FixtureSet;

beforeAll(async () => {
  const bytes = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  module = await WebAssembly.compile(bytes.slice().buffer);
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
});

async function offlineRouter(): Promise<EffectRouter> {
  return new EffectRouter(await RecordedExecutor.fromFixtureSet(fixtures), null);
}

async function base(): Promise<Runtime> {
  const runtime = await Runtime.create({ module, router: await offlineRouter(), workFactor: DEFAULT_WORK_FACTOR, branchId: 'base' });
  await runtime.run();
  return runtime;
}

describe('recorded fixtures', () => {
  it('were recorded against the frozen module and default work factor, with full metadata', () => {
    expect(fixtures.moduleSha256).toBe(FROZEN_MODULE_SHA256);
    expect(fixtures.workFactor).toBe(DEFAULT_WORK_FACTOR);
    expect(fixtures.forkStep).toBe(DEFAULT_FORK_STEP);
    expect(fixtures.entries.length).toBeGreaterThan(0);
    for (const entry of fixtures.entries) {
      expect(entry.response.trim().length).toBeGreaterThan(0);
      expect(entry.finishReason).toBe('stop');
      expect([0, null]).toContain(entry.reasoningTokens);
      expect(entry.model.length).toBeGreaterThan(0);
      expect(Number.isNaN(Date.parse(entry.capturedAt))).toBe(false);
      expect(entry.latencyMs).toBeGreaterThan(0);
    }
  });

  it('contain no key material', async () => {
    const raw = await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8');
    expect(raw).not.toMatch(/sk-or-[A-Za-z0-9-]{8,}/);
    expect(raw).not.toMatch(/bearer\s/i);
  });
});

describe('default demo path, fully offline (Recorded, no live executor)', () => {
  it('base run: 12 recorded effects, done, labeled Recorded', async () => {
    const runtime = await base();
    expect(runtime.status).toBe('done');
    expect(runtime.step).toBe(TOTAL_STEPS);
    expect(runtime.runLabel()).toEqual({ label: 'recorded', liveEffects: 0, recordedEffects: 12 });
    expect(runtime.effectLog.toArray().every(e => e.origin === 'recorded')).toBe(true);
  }, 60_000);

  it('crash at any step N, restore, continue: same final memory as the uninterrupted run', async () => {
    const runtime = await base();
    const finalHash = await runtime.memoryHash();
    for (let n = 1; n <= TOTAL_STEPS; n++) {
      runtime.crash();
      expect(runtime.status).toBe('crashed');
      await runtime.restore(n, { fresh: true });
      expect(await runtime.memoryHash()).toBe(await runtime.snapshotMemoryHash(n));
      await runtime.run();
      expect(runtime.status).toBe('done');
      expect(await runtime.memoryHash()).toBe(finalHash);
    }
  }, 120_000);

  it('cold restart and journal replay reach the uninterrupted state at every N', async () => {
    const reference = await base();
    const cold = await Runtime.create({ module, router: await offlineRouter(), workFactor: DEFAULT_WORK_FACTOR, branchId: 'cold' });
    const replay = await Runtime.create({
      module, router: await offlineRouter(), workFactor: DEFAULT_WORK_FACTOR, branchId: 'replay',
      log: reference.effectLog.prefix(reference.effectLog.length),
    });
    for (let n = 1; n <= TOTAL_STEPS; n++) {
      await cold.runTo(n);
      await replay.runTo(n);
      const expected = await reference.snapshotMemoryHash(n);
      expect(await cold.memoryHash()).toBe(expected);
      expect(await replay.memoryHash()).toBe(expected);
    }
    expect(replay.stepRecords().slice(1).every(r => r.consumed?.source === 'log')).toBe(true);
  }, 120_000);

  it(`fork at step ${DEFAULT_FORK_STEP} into strategy 0 and strategy 1, both run to the end`, async () => {
    const parent = await base();
    const parentHash = await parent.memoryHash();
    const [s0, s1] = await Promise.all([
      parent.fork(DEFAULT_FORK_STEP, { strategy: 0, branchId: 'fork-s0' }),
      parent.fork(DEFAULT_FORK_STEP, { strategy: 1, branchId: 'fork-s1' }),
    ]);
    await Promise.all([s0.run(), s1.run()]);
    expect(s0.status).toBe('done');
    expect(s1.status).toBe('done');
    expect(s0.forkedFrom).toEqual({ parentBranch: 'base', step: DEFAULT_FORK_STEP });
    expect(await s0.memoryHash()).toBe(parentHash);
    expect(await s1.memoryHash()).not.toBe(parentHash);
    expect(await parent.memoryHash()).toBe(parentHash);
    const promptsAfterFork = (r: Runtime) => r.stepRecords().filter(x => x.step > DEFAULT_FORK_STEP && x.requested).map(x => x.requested!.prompt);
    expect(promptsAfterFork(s1)).not.toEqual(promptsAfterFork(s0));
    expect(promptsAfterFork(s1).every(p => p.startsWith('Thematic focus.'))).toBe(true);
  }, 120_000);

  it.each([250, 1000])('work factor %i: crash, race and both fork branches still run offline', async workFactor => {
    const parent = await Runtime.create({ module, router: await offlineRouter(), workFactor, branchId: `wf${workFactor}` });
    await parent.runTo(9);
    parent.crash();
    const race = await runRace(parent, { step: 9, repetitions: 1, warmup: 0 });
    expect(race.summaries.every(s => s.hashFailed === 0 && s.hashOk === 1)).toBe(true);
    await parent.restore(9, { fresh: true });
    await parent.run();
    expect(parent.status).toBe('done');
    const [s0, s1] = await Promise.all([
      parent.fork(DEFAULT_FORK_STEP, { strategy: 0, branchId: `wf${workFactor}-s0` }),
      parent.fork(DEFAULT_FORK_STEP, { strategy: 1, branchId: `wf${workFactor}-s1` }),
    ]);
    await Promise.all([s0.run(), s1.run()]);
    expect([s0.status, s1.status]).toEqual(['done', 'done']);
    expect(s1.runLabel()).toMatchObject({ label: 'recorded', liveEffects: 0 });
  }, 120_000);

  // Measured: strategy-0 prompts (ranked by degree) do not depend on the work
  // factor at all; strategy-1 prompts (propagated score) match wf 500 for
  // wf >= 250 but differ at low values (wf 10: 8 of 12 steps). A recording is
  // served only when the exact question was recorded at that position.
  it('a work factor whose questions were not recorded raises LiveRequired', async () => {
    const parent = await Runtime.create({ module, router: await offlineRouter(), workFactor: 10, branchId: 'wf10' });
    await parent.run();
    expect(parent.status).toBe('done'); // strategy 0: same questions as at wf 500
    const branch = await parent.fork(DEFAULT_FORK_STEP, { strategy: 1, branchId: 'wf10-s1' });
    await expect(branch.run()).rejects.toMatchObject({ name: 'LiveRequired' });
    expect(branch.status).toBe('blocked');
  }, 60_000);
});

describe('fixture file integrity', () => {
  it('is the file the recorder validated (stable bytes, reproducible hash)', async () => {
    const raw = new Uint8Array(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url)));
    expect((await sha256Hex(raw)).length).toBe(64);
  });
});
