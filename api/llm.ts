/**
 * LLM proxy: one OpenAI-compatible chat-completions client (OpenRouter by default).
 * The browser sends { prompt }; the key never leaves this function.
 *
 * Environment (read only here; never logged, never returned):
 *   LLM_API_KEY    provider key
 *   LLM_BASE_URL   default https://openrouter.ai/api/v1
 *   LLM_MODEL      model id, required, no default
 *   LLM_DISABLED   kill switch: any value except empty, 0, false, no, off
 *
 * Response contract (consumed by web/src/runtime/effects.ts LiveExecutor):
 *   POST 200 { text, model, provider, finishReason, usage, cost, reasoningTokens }
 *        (see ProxySuccess; every field except text and model may be null)
 *   GET  200 { live: boolean, code: null | 'disabled' | 'not_configured' }
 *        (no upstream call; lets the app disable its Live toggle)
 *   4xx/5xx { error: { code: ProxyErrorCode, message } }
 *
 * The endpoint is public and spends the owner's credit, so a POST is
 * accepted only if: Content-Type is application/json; no cross-origin
 * Origin / Sec-Fetch-Site (no CORS headers are ever sent, so browsers on
 * other sites cannot read replies either); body <= 2 KiB; and the prompt
 * matches PROMPT_PATTERN, the exact template the frozen guest generates.
 * Upstream error bodies are never echoed; replies are scrubbed of the key.
 *
 * Requirements: 8.1, 8.2, 8.6
 */

export const MAX_TOKENS = 128;
/**
 * Sent with every request. OpenRouter's reasoning control: with it,
 * qwen/qwen3.8-flash answered with finish_reason "stop" and 0 reasoning
 * tokens (verified manually by the author, Dec 1, 2026). Change it only here.
 */
export const REASONING = Object.freeze({ enabled: false });
export const MAX_REQUEST_BYTES = 2048;
export const DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
const UPSTREAM_TIMEOUT_MS = 25_000;

/**
 * The only prompts this proxy forwards: the two templates of the frozen
 * guest (guest/src/lib.rs, generate_prompt_from_terms). Terms are what its
 * tokenizer keeps: 3-31 lowercase ASCII letters; 1-10 terms joined by ", ".
 * Plain text only: no digits, uppercase, newlines or other punctuation.
 */
export const PROMPT_PATTERN =
  /^(?:Segment analysis\. Key terms|Thematic focus\. Central concepts): [a-z]{3,31}(?:, [a-z]{3,31}){0,9}\. Describe theme in max 25 words\.$/;
/** The guest's prompt buffer is 512 bytes; nothing longer can be genuine. */
export const MAX_PROMPT_CHARS = 512;

export interface ProxyEnv {
  LLM_API_KEY?: string;
  LLM_BASE_URL?: string;
  LLM_MODEL?: string;
  LLM_DISABLED?: string;
}

export type ProxyErrorCode =
  | 'method_not_allowed'
  | 'unsupported_media_type'
  | 'origin_not_allowed'
  | 'prompt_not_allowed'
  | 'disabled'
  | 'not_configured'
  | 'request_too_large'
  | 'bad_request'
  | 'upstream_unreachable'
  | 'upstream_timeout'
  | 'upstream_credit_limit'
  | 'upstream_rate_limited'
  | 'upstream_error'
  | 'upstream_bad_response'
  | 'missing_content'
  | 'empty_completion'
  | 'truncated_completion'
  | 'missing_model';

/**
 * Every optional field is copied from the provider reply when present and
 * valid, and is null otherwise. Nothing is computed or estimated here.
 */
export interface ProxySuccess {
  text: string;
  /** Model id reported by the provider. */
  model: string;
  /** Upstream provider that served the request (OpenRouter top-level `provider`). */
  provider: string | null;
  /** choices[0].finish_reason as reported ("length" never gets here). */
  finishReason: string | null;
  usage: { inputTokens: number; outputTokens: number } | null;
  /** usage.cost as reported (OpenRouter reports it in USD credits). */
  cost: number | null;
  /** usage.completion_tokens_details.reasoning_tokens as reported. */
  reasoningTokens: number | null;
}

export interface ProxyFailure {
  error: { code: ProxyErrorCode; message: string };
}

class ProxyError extends Error {
  readonly status: number;
  readonly code: ProxyErrorCode;
  constructor(status: number, code: ProxyErrorCode, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function isDisabled(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return !['', '0', 'false', 'no', 'off'].includes(normalized);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function baseUrl(env: ProxyEnv): string {
  const raw = (env.LLM_BASE_URL ?? '').trim() || DEFAULT_BASE_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ProxyError(503, 'not_configured', 'LLM_BASE_URL is not a valid URL');
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new ProxyError(503, 'not_configured', 'LLM_BASE_URL must use https');
  }
  return url.href.replace(/\/+$/, '');
}

/** Read at most `limit` bytes of the body; anything longer is rejected without buffering it all. */
async function readBounded(request: Request, limit: number): Promise<Uint8Array> {
  const declared = request.headers.get('content-length');
  if (declared !== null && Number(declared) > limit) {
    throw new ProxyError(413, 'request_too_large', `Request body exceeds ${limit} bytes`);
  }
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new ProxyError(413, 'request_too_large', `Request body exceeds ${limit} bytes`);
    }
    parts.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    body.set(part, offset);
    offset += part.byteLength;
  }
  return body;
}

async function readPrompt(request: Request): Promise<string> {
  const bytes = await readBounded(request, MAX_REQUEST_BYTES);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new ProxyError(400, 'bad_request', 'Body must be UTF-8 JSON');
  }
  const prompt = (parsed as { prompt?: unknown } | null)?.prompt;
  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    throw new ProxyError(400, 'bad_request', 'Body must be { "prompt": non-empty string }');
  }
  if (prompt.length > MAX_PROMPT_CHARS || !PROMPT_PATTERN.test(prompt)) {
    // The prompt is not echoed back.
    throw new ProxyError(400, 'prompt_not_allowed', 'Only prompts generated by the ChronoImage agent are forwarded');
  }
  return prompt;
}

/** Reject browser requests from other sites before reading the body. */
function checkOrigin(request: Request): void {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin' && site !== 'none') {
    throw new ProxyError(403, 'origin_not_allowed', 'Cross-site requests are not accepted');
  }
  const origin = request.headers.get('origin');
  if (origin === null) return; // non-browser clients; the other checks still apply
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new ProxyError(403, 'origin_not_allowed', 'Cross-site requests are not accepted');
  }
  if (originHost !== new URL(request.url).host) {
    throw new ProxyError(403, 'origin_not_allowed', 'Cross-site requests are not accepted');
  }
}

function checkContentType(request: Request): void {
  const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') {
    throw new ProxyError(415, 'unsupported_media_type', 'Content-Type must be application/json');
  }
}

/** Upstream error bodies are never echoed: only the status is reported. */
function mapUpstreamStatus(status: number): ProxyError {
  if (status === 402) {
    return new ProxyError(402, 'upstream_credit_limit', 'Provider credit limit reached (HTTP 402)');
  }
  if (status === 429) {
    return new ProxyError(429, 'upstream_rate_limited', 'Provider rate limit (HTTP 429)');
  }
  if (status === 401 || status === 403) {
    return new ProxyError(502, 'upstream_error', `Provider rejected the request (HTTP ${status}); check LLM_API_KEY`);
  }
  return new ProxyError(502, 'upstream_error', `Provider returned HTTP ${status}`);
}

interface ChatCompletion {
  model?: unknown;
  provider?: unknown;
  choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } }>;
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    cost?: unknown;
    completion_tokens_details?: { reasoning_tokens?: unknown };
  };
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function reportedCost(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function interpret(completion: ChatCompletion): ProxySuccess {
  const choice = Array.isArray(completion.choices) ? completion.choices[0] : undefined;
  if (!choice) throw new ProxyError(502, 'upstream_bad_response', 'Provider reply has no choices');

  const usage = completion.usage;
  const normalized =
    usage && isCount(usage.prompt_tokens) && isCount(usage.completion_tokens)
      ? { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens }
      : null;

  if (choice.finish_reason === 'length') {
    const reasoning = usage?.completion_tokens_details?.reasoning_tokens;
    const spent = isCount(reasoning) && normalized
      ? ` The provider reports ${reasoning} of ${normalized.outputTokens} completion tokens as reasoning.`
      : '';
    throw new ProxyError(
      502,
      'truncated_completion',
      `The model stopped at max_tokens (${MAX_TOKENS}) before finishing (finish_reason "length").${spent} ` +
        'The request disables reasoning (REASONING in api/llm.ts); a model that ignores that, or answers at length, ' +
        'can spend the whole budget. Choose a model that answers directly.',
    );
  }

  const content = choice.message?.content;
  if (typeof content !== 'string') {
    throw new ProxyError(502, 'missing_content', 'Provider reply has no text content');
  }
  if (content.trim().length === 0) {
    throw new ProxyError(502, 'empty_completion', 'Provider returned an empty completion');
  }
  if (typeof completion.model !== 'string' || completion.model.length === 0) {
    throw new ProxyError(502, 'missing_model', 'Provider reply does not say which model answered');
  }
  const reasoning = usage?.completion_tokens_details?.reasoning_tokens;
  return {
    text: content,
    model: completion.model,
    provider: nonEmptyString(completion.provider),
    finishReason: nonEmptyString(choice.finish_reason),
    usage: normalized,
    cost: reportedCost(usage?.cost),
    reasoningTokens: isCount(reasoning) ? reasoning : null,
  };
}

async function complete(env: ProxyEnv, prompt: string, fetchImpl: typeof fetch): Promise<ProxySuccess> {
  const key = env.LLM_API_KEY?.trim();
  const model = env.LLM_MODEL?.trim();
  if (!key || !model) {
    throw new ProxyError(503, 'not_configured', 'Live LLM is not configured on this deployment');
  }
  const url = `${baseUrl(env)}/chat/completions`;

  let reply: Response;
  try {
    reply = await fetchImpl(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: MAX_TOKENS,
        reasoning: REASONING,
        stream: false,
      }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new ProxyError(504, 'upstream_timeout', `Provider did not answer within ${UPSTREAM_TIMEOUT_MS} ms`);
    }
    throw new ProxyError(502, 'upstream_unreachable', 'Provider unreachable');
  }

  let body: unknown = null;
  try {
    body = await reply.json();
  } catch {
    body = null;
  }
  if (!reply.ok) throw mapUpstreamStatus(reply.status);
  if (body === null || typeof body !== 'object') {
    throw new ProxyError(502, 'upstream_bad_response', 'Provider reply is not JSON');
  }
  return interpret(body as ChatCompletion);
}

/** Remove every occurrence of the key from an outgoing body, whatever produced it. */
function redact(text: string, key: string | undefined): string {
  const secret = key?.trim();
  if (!secret || secret.length < 8) return text;
  return text.split(secret).join('[redacted]');
}

export interface ProxyStatus {
  live: boolean;
  code: null | 'disabled' | 'not_configured';
}

function liveStatus(env: ProxyEnv): ProxyStatus {
  if (isDisabled(env.LLM_DISABLED)) return { live: false, code: 'disabled' };
  if (!env.LLM_API_KEY?.trim() || !env.LLM_MODEL?.trim()) return { live: false, code: 'not_configured' };
  return { live: true, code: null };
}

function respond(status: number, payload: ProxySuccess | ProxyFailure | ProxyStatus, env: ProxyEnv): Response {
  return new Response(redact(JSON.stringify(payload), env.LLM_API_KEY), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** Pure handler: everything external (env, upstream fetch) is passed in. */
export async function handleLlm(request: Request, env: ProxyEnv, fetchImpl: typeof fetch = fetch): Promise<Response> {
  try {
    if (request.method === 'GET') {
      return respond(200, liveStatus(env), env);
    }
    if (request.method !== 'POST') {
      throw new ProxyError(405, 'method_not_allowed', 'Use POST');
    }
    if (isDisabled(env.LLM_DISABLED)) {
      throw new ProxyError(503, 'disabled', 'Live LLM is switched off on this deployment (LLM_DISABLED)');
    }
    checkOrigin(request);
    checkContentType(request);
    const prompt = await readPrompt(request);
    return respond(200, await complete(env, prompt, fetchImpl), env);
  } catch (error) {
    if (error instanceof ProxyError) {
      return respond(error.status, { error: { code: error.code, message: error.message } }, env);
    }
    return respond(500, { error: { code: 'upstream_error', message: 'Unexpected proxy error' } }, env);
  }
}

/** Vercel Function entries (Web handlers). Other methods get Vercel's 405. */
export function POST(request: Request): Promise<Response> {
  return handleLlm(request, process.env as ProxyEnv);
}

export function GET(request: Request): Promise<Response> {
  return handleLlm(request, process.env as ProxyEnv);
}
