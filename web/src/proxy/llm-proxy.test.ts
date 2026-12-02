import { readFile } from 'node:fs/promises';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BASE_URL, handleLlm, MAX_REQUEST_BYTES, MAX_TOKENS, REASONING, type ProxyEnv } from '../../../api/llm.ts';
import { EffectRouter, LiveExecutor, LiveUnavailableError, RecordedExecutor } from '../runtime/effects.js';
import { Runtime } from '../runtime/runtime.js';

// TEST DATA ONLY: a mock OpenAI-compatible provider. Nothing here is a real
// key, model id, response or token count.
const KEY = 'test-key-0123456789abcdef';
const ENV: ProxyEnv = { LLM_API_KEY: KEY, LLM_MODEL: 'vendor/test-model' };
const PROVIDER_MODEL = 'vendor/test-model-2026-01-01';
/** A prompt in the guest's own template (the proxy forwards nothing else). */
const PROMPT = 'Segment analysis. Key terms: creator, elizabeth, revenge. Describe theme in max 25 words.';
const BODY = JSON.stringify({ prompt: PROMPT });

interface UpstreamCall {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function provider(reply: (call: UpstreamCall) => Response | Promise<Response>) {
  const calls: UpstreamCall[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    };
    calls.push(call);
    return reply(call);
  }) as typeof fetch;
  return { fetch: impl, calls };
}

function completion(overrides: {
  content?: unknown;
  finishReason?: unknown;
  model?: unknown;
  provider?: unknown;
  usage?: unknown;
  choices?: unknown;
} = {}): Response {
  const body: Record<string, unknown> = {
    id: 'cmpl-test',
    object: 'chat.completion',
    model: 'model' in overrides ? overrides.model : PROVIDER_MODEL,
    provider: 'provider' in overrides ? overrides.provider : 'TestProvider',
    choices: overrides.choices ?? [
      {
        index: 0,
        finish_reason: 'finishReason' in overrides ? overrides.finishReason : 'stop',
        message: { role: 'assistant', content: 'content' in overrides ? overrides.content : 'A test summary.' },
      },
    ],
  };
  if ('usage' in overrides) {
    if (overrides.usage !== undefined) body.usage = overrides.usage;
  } else {
    body.usage = {
      prompt_tokens: 31,
      completion_tokens: 6,
      total_tokens: 37,
      cost: 0.0000075,
      completion_tokens_details: { reasoning_tokens: 0 },
    };
  }
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function post(body: string, headers: Record<string, string> = {}): Request {
  return new Request('http://localhost/api/llm', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
}

interface ProxyReply {
  text?: string;
  model?: string;
  usage?: { inputTokens: number; outputTokens: number } | null;
  error?: { code: string; message: string };
}

async function call(request: Request, env: ProxyEnv, fetchImpl: typeof fetch) {
  const response = await handleLlm(request, env, fetchImpl);
  const text = await response.text();
  const json = JSON.parse(text) as ProxyReply;
  return {
    status: response.status,
    headers: response.headers,
    text,
    json: { ...json, error: json.error ?? { code: '(none)', message: '' } },
  };
}

const ok = () => provider(() => completion());

afterEach(() => {
  vi.restoreAllMocks();
});

describe('LLM proxy: request handling', () => {
  it('forwards one chat-completions request and returns text, provider model and normalized usage', async () => {
    const upstream = ok();
    const res = await call(post(BODY), ENV, upstream.fetch);

    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({
      text: 'A test summary.',
      model: PROVIDER_MODEL, // what the provider says answered, not the env value
      provider: 'TestProvider',
      finishReason: 'stop',
      usage: { inputTokens: 31, outputTokens: 6 },
      cost: 0.0000075,
      reasoningTokens: 0,
    });
    expect(res.headers.get('cache-control')).toBe('no-store');

    expect(upstream.calls).toHaveLength(1);
    const [sent] = upstream.calls;
    expect(sent.url).toBe(`${DEFAULT_BASE_URL}/chat/completions`);
    expect(sent.headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(sent.body).toEqual({
      model: 'vendor/test-model',
      messages: [{ role: 'user', content: PROMPT }],
      max_tokens: MAX_TOKENS,
      reasoning: { enabled: false },
      stream: false,
    });
    expect(MAX_TOKENS).toBe(128);
    expect(REASONING).toEqual({ enabled: false });
    expect(Object.isFrozen(REASONING)).toBe(true);
  });

  it('uses LLM_BASE_URL when set (trailing slash trimmed) and refuses plain http to a remote host', async () => {
    const upstream = ok();
    await call(post(BODY), { ...ENV, LLM_BASE_URL: 'https://llm.example.test/v1/' }, upstream.fetch);
    expect(upstream.calls[0].url).toBe('https://llm.example.test/v1/chat/completions');

    const insecure = ok();
    const res = await call(post(BODY), { ...ENV, LLM_BASE_URL: 'http://llm.example.test/v1' }, insecure.fetch);
    expect(res.status).toBe(503);
    expect(res.json.error.code).toBe('not_configured');
    expect(insecure.calls).toHaveLength(0);
  });

  it('has no default model and needs a key', async () => {
    for (const env of [{ LLM_API_KEY: KEY }, { LLM_MODEL: 'vendor/test-model' }, {}] as ProxyEnv[]) {
      const upstream = ok();
      const res = await call(post(BODY), env, upstream.fetch);
      expect(res.status).toBe(503);
      expect(res.json.error.code).toBe('not_configured');
      expect(upstream.calls).toHaveLength(0);
    }
  });

  it.each(['1', 'true', 'TRUE', 'yes', 'on', 'disabled'])('kill switch LLM_DISABLED=%s blocks before any upstream call', async value => {
    const upstream = ok();
    const res = await call(post(BODY), { ...ENV, LLM_DISABLED: value }, upstream.fetch);
    expect(res.status).toBe(503);
    expect(res.json.error.code).toBe('disabled');
    expect(upstream.calls).toHaveLength(0);
  });

  it.each(['', '0', 'false', 'no', 'off', ' False '])('LLM_DISABLED=%j leaves Live on', async value => {
    const res = await call(post(BODY), { ...ENV, LLM_DISABLED: value }, ok().fetch);
    expect(res.status).toBe(200);
  });

  it('enforces the 2 KiB request cap, by header and by actual bytes', async () => {
    expect(MAX_REQUEST_BYTES).toBe(2048);
    // JSON whitespace pads a valid body to exactly the cap.
    const exact = `{"prompt":${JSON.stringify(PROMPT)}${' '.repeat(MAX_REQUEST_BYTES - BODY.length)}}`;
    expect(new TextEncoder().encode(exact).byteLength).toBe(MAX_REQUEST_BYTES);
    expect((await call(post(exact), ENV, ok().fetch)).status).toBe(200);

    const over = `{"prompt":${JSON.stringify(PROMPT)}${' '.repeat(MAX_REQUEST_BYTES - BODY.length + 1)}}`;
    const upstream = ok();
    const byBytes = await call(post(over), ENV, upstream.fetch);
    expect(byBytes.status).toBe(413);
    expect(byBytes.json.error.code).toBe('request_too_large');

    const byHeader = await call(post(BODY, { 'content-length': String(MAX_REQUEST_BYTES + 1) }), ENV, upstream.fetch);
    expect(byHeader.status).toBe(413);
    expect(upstream.calls).toHaveLength(0);
  });

  it.each([
    ['not JSON', 'prompt=hello'],
    ['no prompt', '{"text":"hello"}'],
    ['empty prompt', '{"prompt":"   "}'],
    ['prompt not a string', '{"prompt":42}'],
    ['JSON null', 'null'],
  ])('rejects a malformed body (%s) with 400', async (_label, body) => {
    const upstream = ok();
    const res = await call(post(body), ENV, upstream.fetch);
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('bad_request');
    expect(upstream.calls).toHaveLength(0);
  });

  it('answers GET with the live status only, and rejects other methods', async () => {
    const upstream = ok();
    const get = (env: ProxyEnv) => call(new Request('http://localhost/api/llm', { method: 'GET' }), env, upstream.fetch);
    expect((await get(ENV)).json).toEqual({ live: true, code: null, error: { code: '(none)', message: '' } });
    expect((await get({ ...ENV, LLM_DISABLED: '1' })).json).toMatchObject({ live: false, code: 'disabled' });
    expect((await get({ LLM_MODEL: 'm' })).json).toMatchObject({ live: false, code: 'not_configured' });
    const status = await get(ENV);
    expect(status.text).not.toContain(KEY);
    expect(status.text).not.toContain('vendor/test-model');
    for (const method of ['PUT', 'DELETE', 'OPTIONS', 'PATCH']) {
      const res = await call(new Request('http://localhost/api/llm', { method }), ENV, upstream.fetch);
      expect(res.status).toBe(405);
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect(upstream.calls).toHaveLength(0);
  });
});

describe('LLM proxy: provider replies', () => {
  it('stores null usage when the provider omits it or sends it incomplete', async () => {
    for (const usage of [undefined, null, { prompt_tokens: 10 }, { prompt_tokens: 'ten', completion_tokens: 3 }]) {
      const res = await call(post(BODY), ENV, provider(() => completion({ usage })).fetch);
      expect(res.status).toBe(200);
      expect(res.json.usage).toBeNull();
    }
  });

  it('copies provider, finish reason, cost and reasoning tokens only as reported', async () => {
    const absent = await call(post(BODY), ENV, provider(() =>
      completion({ provider: undefined, finishReason: null, usage: { prompt_tokens: 3, completion_tokens: 2 } }),
    ).fetch);
    expect(absent.status).toBe(200);
    expect(JSON.parse(absent.text)).toMatchObject({ provider: null, finishReason: null, cost: null, reasoningTokens: null, usage: { inputTokens: 3, outputTokens: 2 } });

    const malformed = await call(post(BODY), ENV, provider(() =>
      completion({
        provider: 42,
        usage: { prompt_tokens: 3, completion_tokens: 2, cost: '0.01', completion_tokens_details: { reasoning_tokens: -1 } },
      }),
    ).fetch);
    expect(JSON.parse(malformed.text)).toMatchObject({ provider: null, cost: null, reasoningTokens: null });

    // Cost and reasoning tokens survive even when token counts are missing.
    const partial = await call(post(BODY), ENV, provider(() =>
      completion({ usage: { cost: 0.0000031, completion_tokens_details: { reasoning_tokens: 0 } } }),
    ).fetch);
    expect(JSON.parse(partial.text)).toMatchObject({ usage: null, cost: 0.0000031, reasoningTokens: 0 });
  });

  it('turns finish_reason "length" into truncated_completion, even with some text', async () => {
    const res = await call(
      post(BODY),
      ENV,
      provider(() =>
        completion({
          content: 'Partial',
          finishReason: 'length',
          usage: { prompt_tokens: 30, completion_tokens: 128, completion_tokens_details: { reasoning_tokens: 128 } },
        }),
      ).fetch,
    );
    expect(res.status).toBe(502);
    expect(res.json.error.code).toBe('truncated_completion');
    expect(res.json.error.message).toContain('max_tokens (128)');
    expect(res.json.error.message).toContain('128 of 128 completion tokens as reasoning');
    expect(res.json.error.message).toContain('The request disables reasoning');
    expect(res.json.error.message).toContain('Choose a model that answers directly');
  });

  it('does not invent a reasoning figure when the provider gives none', async () => {
    const res = await call(post(BODY), ENV, provider(() =>
      completion({ content: '', finishReason: 'length', usage: { prompt_tokens: 3, completion_tokens: 128 } }),
    ).fetch);
    expect(res.json.error.code).toBe('truncated_completion');
    expect(res.json.error.message).not.toContain('as reasoning');
    expect(res.json.error.message).not.toMatch(/reports \d+/);
  });

  it.each([
    ['empty content', { content: '' }, 'empty_completion'],
    ['whitespace content', { content: ' \n ' }, 'empty_completion'],
    ['null content', { content: null }, 'missing_content'],
    ['content parts instead of text', { content: [{ type: 'text', text: 'hi' }] }, 'missing_content'],
    ['no choices', { choices: [] }, 'upstream_bad_response'],
    ['no model', { model: undefined }, 'missing_model'],
  ])('rejects %s', async (_label, overrides, code) => {
    const res = await call(post(BODY), ENV, provider(() => completion(overrides)).fetch);
    expect(res.status).toBe(502);
    expect(res.json.error.code).toBe(code);
    expect(res.json.text).toBeUndefined();
  });

  it.each([
    [402, 402, 'upstream_credit_limit'],
    [429, 429, 'upstream_rate_limited'],
    [401, 502, 'upstream_error'],
    [500, 502, 'upstream_error'],
  ])('maps provider HTTP %i to %i %s', async (upstreamStatus, status, code) => {
    const upstream = provider(() => new Response(JSON.stringify({ error: { message: 'test provider message' } }), { status: upstreamStatus }));
    const res = await call(post(BODY), ENV, upstream.fetch);
    expect(res.status).toBe(status);
    expect(res.json.error.code).toBe(code);
    expect(res.text).not.toContain('test provider message'); // upstream bodies are never echoed
  });

  it('maps network failure and timeout', async () => {
    const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    expect((await call(post(BODY), ENV, down)).json.error.code).toBe('upstream_unreachable');

    const slow = (async () => { throw new DOMException('timed out', 'TimeoutError'); }) as unknown as typeof fetch;
    const res = await call(post(BODY), ENV, slow);
    expect(res.status).toBe(504);
    expect(res.json.error.code).toBe('upstream_timeout');
  });

  it('a non-JSON provider reply is a typed error', async () => {
    const res = await call(post(BODY), ENV, provider(() => new Response('<html>', { status: 200 })).fetch);
    expect(res.status).toBe(502);
    expect(res.json.error.code).toBe('upstream_bad_response');
  });
});

describe('LLM proxy: key custody', () => {
  it('never returns the key, even if the provider echoes it, and never logs anything', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(method =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const echo = (where: 'error' | 'content' | 'model') =>
      provider(call => {
        const auth = call.headers.get('authorization') ?? '';
        if (where === 'error') return new Response(JSON.stringify({ error: { message: `bad key ${auth}` } }), { status: 401 });
        if (where === 'model') return completion({ model: `m-${KEY}` });
        return completion({ content: `leak: ${auth}` });
      });

    for (const where of ['error', 'content', 'model'] as const) {
      const res = await call(post(BODY), ENV, echo(where).fetch);
      expect(res.text).not.toContain(KEY);
      for (const [name, value] of res.headers) expect(`${name}: ${value}`).not.toContain(KEY);
    }
    const configError = await call(post(BODY), { LLM_API_KEY: KEY }, ok().fetch);
    expect(configError.text).not.toContain(KEY);

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it('the proxy source reads the key only from the environment', async () => {
    const source = await readFile(new URL('../../../api/llm.ts', import.meta.url), 'utf8');
    expect(source).toContain('process.env');
    expect(source).not.toMatch(/console\./);
    expect(source).not.toMatch(/sk-[a-z0-9-]{10,}/i);
  });
});

describe('LLM proxy ↔ LiveExecutor contract', () => {
  const through = (env: ProxyEnv, upstreamFetch: typeof fetch): typeof fetch =>
    ((input: RequestInfo | URL, init?: RequestInit) =>
      handleLlm(new Request(new URL(String(input), 'http://localhost'), init), env, upstreamFetch)) as typeof fetch;

  it('a successful proxy reply becomes a live effect with provider model and usage', async () => {
    const live = new LiveExecutor({ fetch: through(ENV, ok().fetch) });
    const result = await live.execute({ prompt: PROMPT, hash: 'h', seq: 0 });
    expect(result).toMatchObject({
      response: 'A test summary.',
      model: PROVIDER_MODEL,
      usage: { inputTokens: 31, outputTokens: 6 },
      origin: 'live',
      provider: 'TestProvider',
      finishReason: 'stop',
      cost: 0.0000075,
      reasoningTokens: 0,
    });
  });

  it('usage omitted by the provider arrives as null', async () => {
    const live = new LiveExecutor({ fetch: through(ENV, provider(() => completion({ usage: undefined })).fetch) });
    expect((await live.execute({ prompt: PROMPT, hash: 'h', seq: 0 })).usage).toBeNull();
  });

  it('a truncated reply falls back with the proxy message and is never logged', async () => {
    const bytes = await readFile(new URL('../../public/agent.wasm', import.meta.url));
    const module = await WebAssembly.compile(new Uint8Array(bytes).slice().buffer);

    const truncating = provider(() => completion({ content: '', finishReason: 'length' }));
    const router = new EffectRouter(RecordedExecutor.empty(), new LiveExecutor({ fetch: through(ENV, truncating.fetch) }));
    router.setLive(true);
    const runtime = await Runtime.create({ module, router, workFactor: 1 });

    await runtime.advance();
    await expect(runtime.advance()).rejects.toMatchObject({ name: 'LiveRequired' });
    expect(truncating.calls).toHaveLength(1);
    expect(runtime.effectLog.length).toBe(0);
    expect(runtime.mode).toBe('recorded');
    expect(router.fallbackReason).toContain('truncated_completion');
    expect(router.fallbackReason).toContain('max_tokens (128)');
  });

  it('LiveUnavailableError carries the proxy code', async () => {
    const live = new LiveExecutor({ fetch: through({ ...ENV, LLM_DISABLED: '1' }, ok().fetch) });
    const error = (await live.execute({ prompt: PROMPT, hash: 'h', seq: 0 }).catch(e => e)) as LiveUnavailableError;
    expect(error).toBeInstanceOf(LiveUnavailableError);
    expect(error.code).toBe('disabled');
    expect(error.status).toBe(503);
  });
});

beforeAll(() => {
  // Guard against the suite accidentally picking up a real key from the shell.
  expect(KEY.startsWith('test-')).toBe(true);
});
