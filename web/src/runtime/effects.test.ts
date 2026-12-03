import { describe, expect, it } from 'vitest';
import {
  EffectLog,
  EffectRouter,
  IntegrityError,
  LiveExecutor,
  LiveRequiredError,
  LiveUnavailableError,
  PromptNotAllowedError,
  RecordedExecutor,
  requestHash,
  type EffectExecutor,
  type FixtureEntry,
  type LogEntry,
  type ModeChange,
} from './effects.js';

// TEST DATA ONLY: nothing below is a real provider response or a real metric.
const TEST_MODEL = 'test-model';
const TEST_DATE = '2026-12-01T00:00:00.000Z';

async function fixture(prompt: string, response: string, seq = 0): Promise<FixtureEntry> {
  return {
    seq,
    requestHash: await requestHash(prompt),
    prompt,
    response,
    usage: { inputTokens: 11, outputTokens: 7 },
    latencyMs: 123,
    model: TEST_MODEL,
    capturedAt: TEST_DATE,
    provider: 'TestProvider',
    finishReason: 'stop',
    cost: 0.000012,
    reasoningTokens: 0,
  };
}

function entry(seq: number, overrides: Partial<LogEntry> = {}): LogEntry {
  return {
    seq,
    kind: 'llm',
    requestHash: 'a'.repeat(64),
    response: `test response ${seq}`,
    usage: { inputTokens: 1, outputTokens: 1 },
    latencyMs: 1,
    origin: 'recorded',
    model: TEST_MODEL,
    capturedAt: TEST_DATE,
    provider: null,
    finishReason: null,
    cost: null,
    reasoningTokens: null,
    ...overrides,
  };
}

interface FakeCall {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(handler: (call: FakeCall) => Response | Promise<Response>): { fetch: typeof fetch; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { fetch: impl, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('requestHash', () => {
  it('is the SHA-256 of the UTF-8 prompt bytes', async () => {
    // SHA-256("abc"), FIPS 180-2 test vector.
    expect(await requestHash('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('EffectLog', () => {
  it('only accepts consecutive sequence numbers', () => {
    const log = new EffectLog();
    log.append(entry(0));
    expect(() => log.append(entry(2))).toThrow(IntegrityError);
    log.append(entry(1));
    expect(log.length).toBe(2);
  });

  it('entries cannot be mutated through the log', () => {
    const log = new EffectLog([entry(0)]);
    const stored = log.get(0)!;
    expect(Object.isFrozen(stored)).toBe(true);
    expect(Object.isFrozen(stored.usage)).toBe(true);
    const copy = log.toArray()[0];
    copy.response = 'changed';
    expect(log.get(0)!.response).toBe('test response 0');
  });

  it('prefix() gives an independent log with entries [0, cursor)', () => {
    const log = new EffectLog([entry(0), entry(1), entry(2)]);
    const branch = log.prefix(2);
    expect(branch.length).toBe(2);
    branch.append(entry(2, { response: 'branch suffix' }));
    expect(log.get(2)!.response).toBe('test response 2');
    expect(branch.get(2)!.response).toBe('branch suffix');
    expect(() => log.prefix(4)).toThrow(RangeError);
  });
});

describe('RecordedExecutor', () => {
  it('serves a recorded response with its recorded usage, latency, model and date', async () => {
    const f = await fixture('prompt one', 'recorded answer');
    const recorded = await RecordedExecutor.fromFixtureSet({ formatVersion: 1, entries: [f] });
    const result = await recorded.execute({ prompt: 'prompt one', hash: f.requestHash, seq: 0 });
    expect(result).toEqual({
      response: 'recorded answer',
      usage: { inputTokens: 11, outputTokens: 7 },
      latencyMs: 123,
      origin: 'recorded',
      model: TEST_MODEL,
      capturedAt: TEST_DATE,
      provider: 'TestProvider',
      finishReason: 'stop',
      cost: 0.000012,
      reasoningTokens: 0,
    });
  });

  it('treats missing reported fields as null and rejects wrongly typed ones', async () => {
    const base = await fixture('p', 'r');
    const withoutReported: Record<string, unknown> = { ...base };
    for (const key of ['provider', 'finishReason', 'cost', 'reasoningTokens']) delete withoutReported[key];
    const recorded = await RecordedExecutor.fromFixtureSet({ formatVersion: 1, entries: [withoutReported as unknown as FixtureEntry] });
    expect(await recorded.execute({ prompt: 'p', hash: base.requestHash, seq: 0 })).toMatchObject({
      provider: null, finishReason: null, cost: null, reasoningTokens: null,
    });
    for (const bad of [{ cost: '0.1' }, { cost: -1 }, { reasoningTokens: 1.5 }, { provider: 42 }, { finishReason: '' }]) {
      await expect(
        RecordedExecutor.fromFixtureSet({ formatVersion: 1, entries: [{ ...base, ...bad } as unknown as FixtureEntry] }),
      ).rejects.toBeInstanceOf(IntegrityError);
    }
  });

  it('raises LiveRequired on a miss instead of inventing a response', async () => {
    const recorded = RecordedExecutor.empty();
    const hash = await requestHash('unknown');
    await expect(recorded.execute({ prompt: 'unknown', hash: hash, seq: 0 })).rejects.toBeInstanceOf(LiveRequiredError);
  });

  it('rejects fixtures whose hash does not match the prompt', async () => {
    const f = await fixture('prompt one', 'answer');
    await expect(
      RecordedExecutor.fromFixtureSet({ formatVersion: 1, entries: [{ ...f, prompt: 'prompt two' }] }),
    ).rejects.toBeInstanceOf(IntegrityError);
  });

  it('rejects fixtures without model id or capture date', async () => {
    const f = await fixture('p', 'r');
    await expect(RecordedExecutor.fromFixtureSet({ formatVersion: 1, entries: [{ ...f, model: '' }] })).rejects.toBeInstanceOf(IntegrityError);
    await expect(RecordedExecutor.fromFixtureSet({ formatVersion: 1, entries: [{ ...f, capturedAt: 'yesterday' }] })).rejects.toBeInstanceOf(IntegrityError);
  });

  it('accepts usage null and serves it as null', async () => {
    const f = { ...(await fixture('p', 'r')), usage: null };
    const recorded = await RecordedExecutor.fromFixtureSet({ formatVersion: 1, entries: [f] });
    expect((await recorded.execute({ prompt: 'p', hash: f.requestHash, seq: 0 })).usage).toBeNull();
  });

  it('rejects an empty recorded response', async () => {
    const f = await fixture('p', '   ');
    await expect(RecordedExecutor.fromFixtureSet({ formatVersion: 1, entries: [f] })).rejects.toBeInstanceOf(IntegrityError);
  });

  it('rejects two different responses for one request at the same position', async () => {
    const a = await fixture('p', 'first');
    const b = await fixture('p', 'second');
    await expect(RecordedExecutor.fromFixtureSet({ formatVersion: 1, entries: [a, b] })).rejects.toBeInstanceOf(IntegrityError);
  });

  it('serves the answer recorded at each position when the same question repeats', async () => {
    const a = await fixture('same question', 'answer at 8', 8);
    const b = await fixture('same question', 'answer at 9', 9);
    const recorded = await RecordedExecutor.fromFixtureSet({ formatVersion: 1, entries: [a, b] });
    expect((await recorded.execute({ prompt: 'same question', hash: a.requestHash, seq: 8 })).response).toBe('answer at 8');
    expect((await recorded.execute({ prompt: 'same question', hash: a.requestHash, seq: 9 })).response).toBe('answer at 9');
    await expect(recorded.execute({ prompt: 'same question', hash: a.requestHash, seq: 10 })).rejects.toBeInstanceOf(LiveRequiredError);
  });
});

describe('LiveExecutor', () => {
  it('posts only the prompt and returns provider usage unchanged', async () => {
    const proxy = fakeFetch(() =>
      json({ text: 'live answer', model: 'provider-model', usage: { inputTokens: 42, outputTokens: 9 } }),
    );
    let clock = 1000;
    const live = new LiveExecutor({ fetch: proxy.fetch, now: () => (clock += 250) });
    const result = await live.execute({ prompt: 'the prompt', hash: 'h', seq: 0 });

    expect(proxy.calls).toHaveLength(1);
    expect(proxy.calls[0].url).toBe('/api/llm');
    expect(JSON.parse(String(proxy.calls[0].init?.body))).toEqual({ prompt: 'the prompt' });
    const headers = new Headers(proxy.calls[0].init?.headers);
    expect([...headers.keys()]).toEqual(['content-type']);

    expect(result.origin).toBe('live');
    expect(result.response).toBe('live answer');
    expect(result.model).toBe('provider-model');
    expect(result.usage).toEqual({ inputTokens: 42, outputTokens: 9 });
    expect(result.latencyMs).toBe(250);
    expect(Number.isNaN(Date.parse(result.capturedAt))).toBe(false);
  });

  it.each([
    ['kill switch', 503],
    ['rate limited', 429],
    ['request too large', 413],
    ['server error', 500],
  ])('treats %s (HTTP %i) as live unavailable', async (_label, status) => {
    const live = new LiveExecutor({ fetch: fakeFetch(() => json({ error: 'x' }, status)).fetch });
    const error = await live.execute({ prompt: 'p', hash: 'h', seq: 0 }).catch(e => e);
    expect(error).toBeInstanceOf(LiveUnavailableError);
    expect((error as LiveUnavailableError).status).toBe(status);
  });

  it('passes provider, finish reason, cost and reasoning tokens through as reported', async () => {
    const reply = { text: 't', model: 'm', usage: null, provider: 'TestProvider', finishReason: 'stop', cost: 0.0000042, reasoningTokens: 0 };
    const result = await new LiveExecutor({ fetch: fakeFetch(() => json(reply)).fetch }).execute({ prompt: 'p', hash: 'h', seq: 0 });
    expect(result).toMatchObject({ provider: 'TestProvider', finishReason: 'stop', cost: 0.0000042, reasoningTokens: 0 });

    const bare = await new LiveExecutor({ fetch: fakeFetch(() => json({ text: 't', model: 'm' })).fetch }).execute({ prompt: 'p', hash: 'h', seq: 0 });
    expect(bare).toMatchObject({ usage: null, provider: null, finishReason: null, cost: null, reasoningTokens: null });
  });

  it('keeps usage null when the provider did not report it (never estimated)', async () => {
    const live = new LiveExecutor({ fetch: fakeFetch(() => json({ text: 't', model: 'm', usage: null })).fetch });
    const result = await live.execute({ prompt: 'p', hash: 'h', seq: 0 });
    expect(result.usage).toBeNull();
  });

  it('rejects an empty text even if the proxy sent 200, so it never reaches the log', async () => {
    const live = new LiveExecutor({ fetch: fakeFetch(() => json({ text: '  ', model: 'm', usage: null })).fetch });
    await expect(live.execute({ prompt: 'p', hash: 'h', seq: 0 })).rejects.toBeInstanceOf(LiveUnavailableError);
  });

  it('surfaces the proxy error code and message', async () => {
    const proxy = fakeFetch(() =>
      json({ error: { code: 'truncated_completion', message: 'The model stopped at max_tokens (128)' } }, 502),
    );
    const error = (await new LiveExecutor({ fetch: proxy.fetch }).execute({ prompt: 'p', hash: 'h', seq: 0 }).catch(e => e)) as LiveUnavailableError;
    expect(error).toBeInstanceOf(LiveUnavailableError);
    expect(error.code).toBe('truncated_completion');
    expect(error.status).toBe(502);
    expect(error.message).toBe('Proxy returned HTTP 502 (truncated_completion): The model stopped at max_tokens (128)');
  });

  it('turns the proxy refusal prompt_not_allowed into its own error, not LiveUnavailable', async () => {
    const proxy = fakeFetch(() => json({ error: { code: 'prompt_not_allowed', message: 'Only prompts generated by the ChronoImage agent are forwarded' } }, 400));
    const error = await new LiveExecutor({ fetch: proxy.fetch }).execute({ prompt: 'p', hash: 'abc', seq: 0 }).catch(e => e);
    expect(error).toBeInstanceOf(PromptNotAllowedError);
    expect(error).not.toBeInstanceOf(LiveUnavailableError);
    expect(error.name).toBe('PromptNotAllowed');
    expect((error as PromptNotAllowedError).requestHash).toBe('abc');
  });
  it('treats network errors and malformed replies as live unavailable', async () => {
    const offline = new LiveExecutor({ fetch: fakeFetch(() => { throw new TypeError('Failed to fetch'); }).fetch });
    await expect(offline.execute({ prompt: 'p', hash: 'h', seq: 0 })).rejects.toBeInstanceOf(LiveUnavailableError);

    const badUsage = new LiveExecutor({ fetch: fakeFetch(() => json({ text: 't', model: 'm', usage: { inputTokens: 'x' } })).fetch });
    await expect(badUsage.execute({ prompt: 'p', hash: 'h', seq: 0 })).rejects.toBeInstanceOf(LiveUnavailableError);

    const badCost = new LiveExecutor({ fetch: fakeFetch(() => json({ text: 't', model: 'm', usage: null, cost: 'cheap' })).fetch });
    await expect(badCost.execute({ prompt: 'p', hash: 'h', seq: 0 })).rejects.toBeInstanceOf(LiveUnavailableError);

    const notJson = new LiveExecutor({ fetch: fakeFetch(() => new Response('<html>', { status: 200 })).fetch });
    await expect(notJson.execute({ prompt: 'p', hash: 'h', seq: 0 })).rejects.toBeInstanceOf(LiveUnavailableError);
  });
});

describe('EffectRouter', () => {
  async function setup(liveImpl: EffectExecutor | null) {
    const f = await fixture('known prompt', 'recorded answer');
    const recorded = await RecordedExecutor.fromFixtureSet({ formatVersion: 1, entries: [f] });
    const router = new EffectRouter(recorded, liveImpl);
    const changes: ModeChange[] = [];
    router.onModeChange(change => changes.push(change));
    return { router, changes, hash: f.requestHash };
  }

  it('starts in Recorded and does not call Live until toggled', async () => {
    const proxy = fakeFetch(() => json({ text: 'live', model: 'm', usage: { inputTokens: 1, outputTokens: 1 } }));
    const { router, hash } = await setup(new LiveExecutor({ fetch: proxy.fetch }));
    expect(router.mode).toBe('recorded');
    const result = await router.execute({ prompt: 'known prompt', hash: hash, seq: 0 });
    expect(result.origin).toBe('recorded');
    expect(proxy.calls).toHaveLength(0);

    router.setLive(true);
    expect(router.mode).toBe('live');
    expect((await router.execute({ prompt: 'known prompt', hash: hash, seq: 0 })).origin).toBe('live');
    expect(proxy.calls).toHaveLength(1);
  });

  it('falls back to Recorded when Live fails, and stays there', async () => {
    const proxy = fakeFetch(() => json({ error: 'disabled' }, 503));
    const { router, changes, hash } = await setup(new LiveExecutor({ fetch: proxy.fetch }));
    router.setLive(true);

    const result = await router.execute({ prompt: 'known prompt', hash: hash, seq: 0 });
    expect(result.origin).toBe('recorded');
    expect(router.mode).toBe('recorded');
    expect(router.fallbackReason).toContain('503');
    expect(changes.at(-1)).toEqual({ mode: 'recorded', fallbackReason: 'Proxy returned HTTP 503' });

    await router.execute({ prompt: 'known prompt', hash: hash, seq: 0 });
    expect(proxy.calls).toHaveLength(1); // no retry of Live until the user toggles it again
  });

  it('raises LiveRequired when Live fails and no recording exists', async () => {
    const proxy = fakeFetch(() => json({ error: 'limited' }, 429));
    const { router } = await setup(new LiveExecutor({ fetch: proxy.fetch }));
    router.setLive(true);
    const hash = await requestHash('unrecorded');
    await expect(router.execute({ prompt: 'unrecorded', hash: hash, seq: 0 })).rejects.toBeInstanceOf(LiveRequiredError);
    expect(router.mode).toBe('recorded');
  });

  it('does not hide non-availability errors behind a fallback', async () => {
    const broken: EffectExecutor = { execute: async () => { throw new RangeError('bug'); } };
    const { router, hash } = await setup(broken);
    router.setLive(true);
    await expect(router.execute({ prompt: 'known prompt', hash: hash, seq: 0 })).rejects.toBeInstanceOf(RangeError);
    expect(router.mode).toBe('live');
  });

  it('a refused prompt stops that step but does not switch Live off or fall back to a recording', async () => {
    const proxy = fakeFetch(() => json({ error: { code: 'prompt_not_allowed', message: 'refused' } }, 400));
    const { router, changes, hash } = await setup(new LiveExecutor({ fetch: proxy.fetch }));
    router.setLive(true);
    // The prompt IS recorded, so a fallback would have served it. It must not.
    await expect(router.execute({ prompt: 'known prompt', hash, seq: 0 })).rejects.toBeInstanceOf(PromptNotAllowedError);
    expect(router.mode).toBe('live');
    expect(router.fallbackReason).toBeNull();
    expect(changes.map(c => c.mode)).toEqual(['live']); // only the user's own toggle; nothing switched it back
  });
  it('cannot switch to Live when no live executor is configured', async () => {
    const { router, changes } = await setup(null);
    router.setLive(true);
    expect(router.mode).toBe('recorded');
    expect(router.liveAvailable).toBe(false);
    expect(changes.at(-1)?.fallbackReason).toBeDefined();
  });
});
