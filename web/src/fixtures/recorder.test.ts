import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { handleLlm, type ProxyEnv } from '../../../api/llm.ts';
import { LiveExecutor, type EffectExecutor, type EffectResult } from '../runtime/effects.js';
import { checkRecordable, recordDefaultPath, RecordingAbort } from './recorder.js';

// TEST DATA ONLY: a mock OpenAI-compatible provider behind the real proxy
// handler. No real calls; texts, usage and costs are test values.
const ENV: ProxyEnv = { LLM_API_KEY: 'test-key-recorder-0123456789', LLM_MODEL: 'vendor/test-model' };
const WORK_FACTOR = 1; // the flow does not depend on the work factor; keeps the test fast

let module: WebAssembly.Module;

beforeAll(async () => {
  const bytes = await readFile(new URL('../../public/agent.wasm', import.meta.url));
  module = await WebAssembly.compile(new Uint8Array(bytes).slice().buffer);
});

function mockProvider(shape: (n: number, prompt: string) => Record<string, unknown> = () => ({})) {
  let calls = 0;
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls++;
    const prompt = (JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }).messages[0].content;
    const body = {
      model: 'vendor/test-model-2026',
      provider: 'TestProvider',
      choices: [{ finish_reason: 'stop', message: { content: `test answer ${calls}` } }],
      usage: { prompt_tokens: 30 + calls, completion_tokens: 10, cost: 0.000001 * calls, completion_tokens_details: { reasoning_tokens: 0 } },
      ...shape(calls, prompt),
    };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls: () => calls };
}

function liveThroughProxy(upstream: typeof fetch): LiveExecutor {
  return new LiveExecutor({
    fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
      handleLlm(new Request(new URL(String(input), 'http://localhost'), init), ENV, upstream)) as typeof fetch,
  });
}

const result = (overrides: Partial<EffectResult>): EffectResult => ({
  response: 'ok',
  usage: null,
  latencyMs: 1,
  origin: 'live',
  model: 'm',
  capturedAt: '2026-12-02T00:00:00.000Z',
  provider: null,
  finishReason: 'stop',
  cost: null,
  reasoningTokens: null,
  ...overrides,
});

describe('checkRecordable', () => {
  it('accepts a live, non-empty answer that stopped normally with no reasoning', () => {
    expect(() => checkRecordable(0, result({}))).not.toThrow();
    expect(() => checkRecordable(0, result({ reasoningTokens: 0 }))).not.toThrow();
  });

  it.each([
    ['empty response', { response: '  ' }],
    ['finish_reason length', { finishReason: 'length' }],
    ['finish_reason content_filter', { finishReason: 'content_filter' }],
    ['finish_reason missing', { finishReason: null }],
    ['reasoning tokens used', { reasoningTokens: 12 }],
    ['not live', { origin: 'recorded' as const }],
  ])('rejects %s', (_label, overrides) => {
    expect(() => checkRecordable(3, result(overrides))).toThrow(RecordingAbort);
  });
});

describe('recordDefaultPath (mock provider, real proxy handler, real guest)', () => {
  it('records base + fork branches, reuses shared answers and replays offline', async () => {
    const provider = mockProvider();
    const { set, finalHashes } = await recordDefaultPath({
      module,
      moduleSha256: 'test-module-hash',
      workFactor: WORK_FACTOR,
      forkStep: 6,
      live: liveThroughProxy(provider.fetch),
      now: () => new Date('2026-12-02T00:00:00.000Z'),
    });

    // 12 base answers + 6 strategy-1 answers (seq 6..11). The strategy-1
    // branch's first effect (seq 5) is the prompt the base run already asked
    // before the fork, and the strategy-0 branch asks exactly the base questions.
    expect(provider.calls()).toBe(18);
    expect(set.entries).toHaveLength(18);
    expect(set.runs).toEqual([
      { id: 'base', strategy: 0, liveCalls: 12 },
      { id: 'fork-s1', strategy: 1, forkStep: 6, liveCalls: 6 },
      { id: 'fork-s0', strategy: 0, forkStep: 6, liveCalls: 0 },
    ]);
    expect(set).toMatchObject({ formatVersion: 1, moduleSha256: 'test-module-hash', workFactor: WORK_FACTOR, forkStep: 6, recordedAt: '2026-12-02T00:00:00.000Z' });
    for (const entry of set.entries) {
      expect(entry).toMatchObject({ model: 'vendor/test-model-2026', provider: 'TestProvider', finishReason: 'stop', reasoningTokens: 0 });
      expect(entry.usage).not.toBeNull();
      expect(entry.cost).not.toBeNull();
      expect(entry.latencyMs).toBeGreaterThanOrEqual(0);
      expect(Number.isNaN(Date.parse(entry.capturedAt))).toBe(false);
    }
    expect(finalHashes['fork-s0']).toBe(finalHashes.base);
    expect(finalHashes['fork-s1']).not.toBe(finalHashes.base);
  }, 60_000);

  it.each([
    ['a truncated completion (proxy error)', { choices: [{ finish_reason: 'length', message: { content: '' } }] }],
    ['an empty completion (proxy error)', { choices: [{ finish_reason: 'stop', message: { content: '' } }] }],
    ['a content-filtered completion', { choices: [{ finish_reason: 'content_filter', message: { content: 'x' } }] }],
    ['reasoning tokens', { usage: { prompt_tokens: 1, completion_tokens: 9, completion_tokens_details: { reasoning_tokens: 4 } } }],
  ])('aborts on %s at the third call and returns nothing', async (_label, bad) => {
    const provider = mockProvider(n => (n === 3 ? bad : {}));
    const error = await recordDefaultPath({
      module, moduleSha256: 'x', workFactor: WORK_FACTOR, forkStep: 6, live: liveThroughProxy(provider.fetch),
    }).catch(e => e);
    expect(error).toBeInstanceOf(RecordingAbort);
    expect((error as Error).message).toContain('seq 2');
    expect(provider.calls()).toBe(3);
  }, 60_000);

  it('aborts when the proxy is not configured', async () => {
    const unconfigured: EffectExecutor = new LiveExecutor({
      fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
        handleLlm(new Request(new URL(String(input), 'http://localhost'), init), {}, mockProvider().fetch)) as typeof fetch,
    });
    const error = await recordDefaultPath({ module, moduleSha256: 'x', workFactor: WORK_FACTOR, forkStep: 6, live: unconfigured }).catch(e => e);
    expect(error).toBeInstanceOf(RecordingAbort);
    expect((error as Error).message).toContain('not_configured');
  }, 60_000);
});
