import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '../engine/chunk.js';
import { createRuntimeApi } from './api.js';
import {
  EffectLog,
  EffectRouter,
  LiveExecutor,
  RecordedExecutor,
  type FixtureSet,
} from './effects.js';
import { Runtime, type RuntimeEvent, type StepRecord } from './runtime.js';

// TEST DATA ONLY: the fake proxy below stands in for /api/llm. Its texts,
// usage counts and model id are test values, never shown in the app.
const TEST_MODEL = 'test-model';
const EFFECT_STEPS = 12;
const TOTAL_STEPS = EFFECT_STEPS + 1; // 12 effect-returning steps + the final DONE step
const WORK_FACTOR = 1;

let wasmBytes: Uint8Array;
let module: WebAssembly.Module;

interface FakeProxy {
  fetch: typeof fetch;
  calls: string[];
}

/** Answers each prompt with a deterministic test text; `failFrom` makes call n and later return HTTP 503. */
function fakeProxy(options: { failFrom?: number; textFor?: (prompt: string, n: number) => string } = {}): FakeProxy {
  const calls: string[] = [];
  const impl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const { prompt } = JSON.parse(String(init?.body)) as { prompt: string };
    calls.push(prompt);
    const n = calls.length;
    if (options.failFrom !== undefined && n >= options.failFrom) {
      return new Response(JSON.stringify({ error: { code: 'disabled', message: 'test: disabled' } }), { status: 503 });
    }
    const text = options.textFor ? options.textFor(prompt, n) : `test summary for: ${prompt.slice(0, 40)}`;
    return new Response(
      JSON.stringify({ text, model: TEST_MODEL, usage: { inputTokens: prompt.length, outputTokens: text.length } }),
      { status: 200 },
    );
  }) as typeof fetch;
  return { fetch: impl, calls };
}

function liveRouter(proxy: FakeProxy, recorded = RecordedExecutor.empty()): EffectRouter {
  const router = new EffectRouter(recorded, new LiveExecutor({ fetch: proxy.fetch }));
  router.setLive(true);
  return router;
}

async function liveRun(strategy = 0): Promise<{ runtime: Runtime; records: StepRecord[]; proxy: FakeProxy }> {
  const proxy = fakeProxy();
  const runtime = await Runtime.create({ module, router: liveRouter(proxy), strategy, workFactor: WORK_FACTOR });
  const records = await runtime.run();
  return { runtime, records, proxy };
}

/** Build a fixture set from a finished run, the way Task 8 will from real live runs. */
function fixturesFrom(records: StepRecord[], log: EffectLog): FixtureSet {
  const entries = log.toArray().map(entry => {
    const prompt = records.find(r => r.requested?.seq === entry.seq)!.requested!.prompt;
    return {
      seq: entry.seq,
      requestHash: entry.requestHash,
      prompt,
      response: entry.response,
      usage: entry.usage,
      latencyMs: entry.latencyMs,
      model: entry.model,
      capturedAt: entry.capturedAt,
      provider: entry.provider,
      finishReason: entry.finishReason,
      cost: entry.cost,
      reasoningTokens: entry.reasoningTokens,
    };
  });
  return { formatVersion: 1, entries };
}

beforeAll(async () => {
  wasmBytes = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  module = await WebAssembly.compile(wasmBytes.slice().buffer);
});

describe('Runtime against the real guest', () => {
  it('runs all steps, captures a snapshot at every safepoint and logs every effect', async () => {
    const { runtime, records, proxy } = await liveRun();

    expect(records).toHaveLength(TOTAL_STEPS);
    expect(runtime.status).toBe('done');
    expect(runtime.snapshotSteps()).toEqual(Array.from({ length: TOTAL_STEPS }, (_, i) => i + 1));
    expect(records[0].capture.mode).toBe('full');
    expect(records.slice(1).every(r => r.capture.mode === 'incremental')).toBe(true);
    expect(records[0].consumed).toBeNull();
    expect(records.at(-1)!.done).toBe(true);
    expect(records.at(-1)!.requested).toBeNull();

    expect(proxy.calls).toHaveLength(EFFECT_STEPS);
    expect(runtime.effectLog.length).toBe(EFFECT_STEPS);
    expect(runtime.effectCursor).toBe(EFFECT_STEPS);
    for (const [seq, entry] of runtime.effectLog.toArray().entries()) {
      expect(entry.seq).toBe(seq);
      expect(entry.requestHash).toBe(await sha256Hex(new TextEncoder().encode(proxy.calls[seq])));
      expect(entry.origin).toBe('live');
    }
    // Snapshot cursor = effects consumed before that safepoint.
    expect(runtime.snapshot(1)!.effectLogCursor).toBe(0);
    expect(runtime.snapshot(TOTAL_STEPS)!.effectLogCursor).toBe(EFFECT_STEPS);
    expect(runtime.runLabel()).toEqual({ label: 'live', liveEffects: EFFECT_STEPS, recordedEffects: 0 });
  });

  it('starts in Recorded; with no recording the effect raises LiveRequired and the guest is untouched', async () => {
    const proxy = fakeProxy();
    const router = new EffectRouter(RecordedExecutor.empty(), new LiveExecutor({ fetch: proxy.fetch }));
    const runtime = await Runtime.create({ module, router, workFactor: WORK_FACTOR });
    expect(runtime.mode).toBe('recorded');

    await runtime.advance(); // step 1 needs no effect
    const before = await runtime.memoryHash();
    await expect(runtime.advance()).rejects.toMatchObject({ name: 'LiveRequired' });
    expect(runtime.status).toBe('blocked');
    expect(runtime.error?.name).toBe('LiveRequired');
    expect(await runtime.memoryHash()).toBe(before);
    expect(runtime.effectCursor).toBe(0);
    expect(proxy.calls).toHaveLength(0);

    // Turning Live on unblocks the same step.
    runtime.setLive(true);
    const record = await runtime.advance();
    expect(record?.consumed?.origin).toBe('live');
    expect(runtime.status).toBe('ready');
  });

  it('a Recorded run from real-format fixtures reproduces the live run exactly', async () => {
    const live = await liveRun();
    // At work factor 1 the guest asks the identical question at two steps
    // (8 and 9 when this was written); fixtures must keep both answers apart.
    const hashes = live.runtime.effectLog.toArray().map(e => e.requestHash);
    expect(new Set(hashes).size).toBeLessThan(hashes.length);
    const fixtures = fixturesFrom(live.records, live.runtime.effectLog);
    const recorded = await RecordedExecutor.fromFixtureSet(fixtures);
    const router = new EffectRouter(recorded, null);
    const runtime = await Runtime.create({ module, router, workFactor: WORK_FACTOR });

    await runtime.run();
    expect(runtime.status).toBe('done');
    expect(await runtime.memoryHash()).toBe(await live.runtime.memoryHash());
    expect(runtime.runLabel()).toEqual({ label: 'recorded', liveEffects: 0, recordedEffects: EFFECT_STEPS });
    // Recorded entries keep the usage and latency of the original live call.
    expect(runtime.effectLog.toArray().map(e => [e.usage, e.latencyMs])).toEqual(
      live.runtime.effectLog.toArray().map(e => [e.usage, e.latencyMs]),
    );
  });

  it('journal replay serves effects from the log, verifies hashes and never calls the provider', async () => {
    const live = await liveRun();
    const proxy = fakeProxy();
    const replay = await Runtime.create({
      module,
      router: liveRouter(proxy),
      workFactor: WORK_FACTOR,
      log: live.runtime.effectLog.prefix(live.runtime.effectLog.length),
    });
    const records = await replay.run();

    expect(proxy.calls).toHaveLength(0);
    expect(records.slice(1).every(r => r.consumed?.source === 'log')).toBe(true);
    expect(await replay.memoryHash()).toBe(await live.runtime.memoryHash());
  });

  it('replay stops with NonDeterminismDetected and never delivers the logged response', async () => {
    const live = await liveRun(0);
    const proxy = fakeProxy();
    // Strategy 1 asks different questions than the strategy-0 log recorded.
    const replay = await Runtime.create({
      module,
      router: liveRouter(proxy),
      strategy: 1,
      workFactor: WORK_FACTOR,
      log: live.runtime.effectLog.prefix(live.runtime.effectLog.length),
    });
    await replay.advance();
    const before = await replay.memoryHash();

    const error = await replay.advance().catch(e => e);
    expect(error).toMatchObject({ name: 'NonDeterminismDetected', seq: 0 });
    expect(replay.status).toBe('blocked');
    expect(await replay.memoryHash()).toBe(before);
    expect(replay.effectCursor).toBe(0);
    expect(proxy.calls).toHaveLength(0);
  });

  it.each([true, false])('restore (fresh=%s) then continue gives the uninterrupted final memory', async fresh => {
    const { runtime, proxy } = await liveRun();
    const finalHash = await runtime.memoryHash();
    const callsBefore = proxy.calls.length;

    for (const step of [1, 5, EFFECT_STEPS]) {
      await runtime.restore(step, { fresh });
      expect(runtime.step).toBe(step);
      expect(runtime.effectCursor).toBe(runtime.snapshot(step)!.effectLogCursor);
      expect(runtime.pendingEffect?.seq).toBe(runtime.effectCursor);
      expect(runtime.status).toBe('ready');

      const records = await runtime.run();
      expect(runtime.status).toBe('done');
      expect(records.every(r => r.consumed === null || r.consumed.source === 'log')).toBe(true);
      expect(await runtime.memoryHash()).toBe(finalHash);
    }
    expect(proxy.calls).toHaveLength(callsBefore);
  });

  it('restoring the final snapshot leaves the run done with nothing pending', async () => {
    const { runtime } = await liveRun();
    await runtime.restore(TOTAL_STEPS, { fresh: true });
    expect(runtime.status).toBe('done');
    expect(runtime.pendingEffect).toBeNull();
    expect(await runtime.advance()).toBeNull();
  });

  it('falls back to Recorded mid-run and labels the run Recorded', async () => {
    const live = await liveRun();
    const recorded = await RecordedExecutor.fromFixtureSet(fixturesFrom(live.records, live.runtime.effectLog));
    const proxy = fakeProxy({ failFrom: 4 }); // calls 1-3 succeed, call 4 returns 503
    const router = liveRouter(proxy, recorded);
    const runtime = await Runtime.create({ module, router, workFactor: WORK_FACTOR });
    const events: RuntimeEvent[] = [];
    runtime.onEvent(event => events.push(event));

    await runtime.run();
    expect(runtime.status).toBe('done');
    expect(runtime.mode).toBe('recorded');
    expect(proxy.calls).toHaveLength(4);
    expect(runtime.runLabel()).toEqual({ label: 'recorded', liveEffects: 3, recordedEffects: EFFECT_STEPS - 3 });
    expect(events).toContainEqual({ type: 'mode', change: { mode: 'recorded', fallbackReason: 'Proxy returned HTTP 503 (disabled): test: disabled' } });
    expect(await runtime.memoryHash()).toBe(await live.runtime.memoryHash());
  });

  it('a response obtained once is never requested again, even if delivering it fails', async () => {
    const proxy = fakeProxy({ textFor: () => 'x'.repeat(70 * 1024) }); // larger than the 64 KiB I/O region
    const runtime = await Runtime.create({ module, router: liveRouter(proxy), workFactor: WORK_FACTOR });
    await runtime.advance();

    await expect(runtime.advance()).rejects.toMatchObject({ name: 'GuestError' });
    expect(runtime.status).toBe('blocked');
    await expect(runtime.advance()).rejects.toMatchObject({ name: 'GuestError' });
    expect(proxy.calls).toHaveLength(1);
    expect(runtime.effectLog.length).toBe(1);
    expect(runtime.effectCursor).toBe(0);
  });

  it('rejects a concurrent advance', async () => {
    const { proxy } = { proxy: fakeProxy() };
    const runtime = await Runtime.create({ module, router: liveRouter(proxy), workFactor: WORK_FACTOR });
    const first = runtime.advance();
    await expect(runtime.advance()).rejects.toMatchObject({ name: 'RuntimeBusy' });
    await first;
  });
});

describe('Runtime API (Worker surface)', () => {
  it('boots in Recorded mode, reports module hash and fixture count, streams cloneable events', async () => {
    const proxy = fakeProxy();
    const api = createRuntimeApi({
      loadModule: async () => wasmBytes,
      loadFixtures: async () => null,
      liveFetch: proxy.fetch,
    });
    await expect(api.getState()).rejects.toMatchObject({ name: 'NotBooted' });

    const events: RuntimeEvent[] = [];
    await api.subscribe(event => events.push(structuredClone(event)));
    const state = await api.boot({ workFactor: WORK_FACTOR });
    expect(state.mode).toBe('recorded');
    expect(state.run.label).toBe('recorded');
    expect(state.fixtureCount).toBe(0);
    expect(state.liveAvailable).toBe(true);
    expect(state.moduleHash).toBe(await sha256Hex(wasmBytes));
    expect(structuredClone(state)).toEqual(state);

    await api.advance();
    await expect(api.advance()).rejects.toMatchObject({ name: 'LiveRequired' });
    expect((await api.getState()).status).toBe('blocked');

    await api.setLive(true);
    await api.run();
    const final = await api.getState();
    expect(final.status).toBe('done');
    expect(final.run.label).toBe('live');
    expect(events.filter(e => e.type === 'step')).toHaveLength(TOTAL_STEPS);
    expect(structuredClone(await api.stepRecords())).toHaveLength(TOTAL_STEPS);
  });
});
