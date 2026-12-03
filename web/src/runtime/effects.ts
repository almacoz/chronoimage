/**
 * Effects: log, replay verification, Live and Recorded executors, mode router.
 * Requirements: 8.1, 8.3, 8.4, 8.5, 8.6, 8.7
 * Pure: no DOM, no Worker APIs.
 */

import { sha256Hex } from '../engine/chunk.js';

export type Origin = 'live' | 'recorded';
export type Mode = 'live' | 'recorded';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

/** Result of fulfilling one `llm` effect. */
export interface EffectResult {
  response: string;
  /**
   * Provider-reported usage (recorded entries carry the usage of the original
   * live call). null when the provider did not report it; shown as "n/a",
   * never estimated.
   */
  usage: Usage | null;
  /** Provider round trip as measured when the response was obtained live. */
  latencyMs: number;
  origin: Origin;
  /** Model id reported by the provider. */
  model: string;
  /** ISO 8601 time at which the response was obtained from the provider. */
  capturedAt: string;
  /** Upstream provider that answered, as reported; null if not reported. */
  provider: string | null;
  /** finish_reason as reported; null if not reported. */
  finishReason: string | null;
  /** usage.cost as reported (USD credits on OpenRouter); null if not reported. Never computed. */
  cost: number | null;
  /** Reasoning tokens as reported; null if not reported. Never estimated. */
  reasoningTokens: number | null;
}

/** Fields that are copied as reported, or null; shown as "n/a" when null. */
export interface ReportedFields {
  provider: string | null;
  finishReason: string | null;
  cost: number | null;
  reasoningTokens: number | null;
}

export interface LogEntry extends EffectResult {
  seq: number;
  kind: 'llm';
  /** SHA-256 (hex) of the UTF-8 prompt bytes. */
  requestHash: string;
}

/**
 * One recorded real response. Produced from live log entries (Task 8).
 * Keyed by (seq, requestHash): the guest can ask the identical question at
 * two different steps (measured: steps 8 and 9 at work factor 1), and each
 * occurrence has its own recorded answer.
 */
export interface FixtureEntry {
  /** Position of the effect in the run (the log seq it was recorded at). */
  seq: number;
  requestHash: string;
  prompt: string;
  response: string;
  usage: Usage | null;
  latencyMs: number;
  model: string;
  capturedAt: string;
  provider: string | null;
  finishReason: string | null;
  cost: number | null;
  reasoningTokens: number | null;
}

export interface FixtureRun {
  /** 'base', 'fork-s0', 'fork-s1'. */
  id: string;
  strategy: number;
  /** Snapshot step the run was forked from; absent for the base run. */
  forkStep?: number;
  /** Provider calls this run needed (answers shared with an earlier run are reused). */
  liveCalls: number;
}

export interface FixtureSet {
  formatVersion: 1;
  /** Guest module the fixtures were recorded against (prompts depend on it). */
  moduleSha256?: string;
  /** Work factor of the recording (prompts depend on it). */
  workFactor?: number;
  recordedAt?: string;
  forkStep?: number;
  runs?: FixtureRun[];
  entries: FixtureEntry[];
}

export class NonDeterminismDetectedError extends Error {
  readonly seq: number;
  readonly expectedHash: string;
  readonly actualHash: string;
  constructor(seq: number, expectedHash: string, actualHash: string) {
    super(`Replay diverged at effect ${seq}: logged request ${expectedHash}, guest asked for ${actualHash}`);
    this.name = 'NonDeterminismDetected';
    this.seq = seq;
    this.expectedHash = expectedHash;
    this.actualHash = actualHash;
  }
}

export class LiveRequiredError extends Error {
  readonly requestHash: string;
  constructor(requestHash: string) {
    super(`No recorded response for request ${requestHash} and no live LLM access`);
    this.name = 'LiveRequired';
    this.requestHash = requestHash;
  }
}

/**
 * The proxy refused this prompt (code `prompt_not_allowed`): it only forwards the questions
 * the frozen agent asks, so a module from a file that asks anything else cannot use Live.
 * This is about the module's prompt, not about the proxy being down, so it does not switch
 * Live off for the session (the bundled module can still use it) and the run stops with
 * this error instead of falling back to Recorded, which has nothing recorded for it either.
 */
export class PromptNotAllowedError extends Error {
  readonly requestHash: string;
  constructor(requestHash: string) {
    super('The proxy does not forward this module\'s question: it only accepts the questions the bundled agent asks, so this module cannot use Live');
    this.name = 'PromptNotAllowed';
    this.requestHash = requestHash;
  }
}

/** The live path failed (proxy unreachable, disabled, limited, malformed or unusable reply). */
export class LiveUnavailableError extends Error {
  readonly status: number | null;
  /** Proxy error code (api/llm.ts ProxyErrorCode) when the proxy sent one. */
  readonly code: string | null;
  constructor(reason: string, status: number | null = null, code: string | null = null) {
    super(reason);
    this.name = 'LiveUnavailable';
    this.status = status;
    this.code = code;
  }
}

export class IntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IntegrityError';
  }
}

export function requestHash(prompt: string): Promise<string> {
  return sha256Hex(new TextEncoder().encode(prompt));
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isUsage(value: unknown): value is Usage {
  if (typeof value !== 'object' || value === null) return false;
  const usage = value as Record<string, unknown>;
  return isNonNegativeInteger(usage.inputTokens) && isNonNegativeInteger(usage.outputTokens);
}

function copyUsage(usage: Usage | null): Usage | null {
  return usage ? { ...usage } : null;
}

/**
 * Validate the "as reported, or null" fields. A missing key is accepted as
 * null; a present value of the wrong type is an error (it was not reported
 * in a form we can show, and we never coerce or compute one).
 */
function reportedFields(source: Record<string, unknown>, fail: (message: string) => Error): ReportedFields {
  const pick = (key: string) => (source[key] === undefined ? null : source[key]);
  const provider = pick('provider');
  const finishReason = pick('finishReason');
  const cost = pick('cost');
  const reasoningTokens = pick('reasoningTokens');
  if (provider !== null && (typeof provider !== 'string' || provider.length === 0)) throw fail('invalid provider');
  if (finishReason !== null && (typeof finishReason !== 'string' || finishReason.length === 0)) throw fail('invalid finishReason');
  if (cost !== null && !(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0)) throw fail('invalid cost');
  if (reasoningTokens !== null && !isNonNegativeInteger(reasoningTokens)) throw fail('invalid reasoningTokens');
  return {
    provider: provider as string | null,
    finishReason: finishReason as string | null,
    cost: cost as number | null,
    reasoningTokens: reasoningTokens as number | null,
  };
}

// ---------------------------------------------------------------------------
// Effect log

/**
 * Ordered, append-only record of fulfilled effects. Entries are frozen, so a
 * prefix shared between branches cannot be mutated through either branch.
 */
export class EffectLog {
  private readonly entries: LogEntry[] = [];

  constructor(entries: readonly LogEntry[] = []) {
    for (const entry of entries) this.append(entry);
  }

  get length(): number {
    return this.entries.length;
  }

  get(seq: number): LogEntry | undefined {
    return this.entries[seq];
  }

  append(entry: LogEntry): void {
    if (entry.seq !== this.entries.length) {
      throw new IntegrityError(`Log entry seq ${entry.seq} does not follow ${this.entries.length - 1}`);
    }
    const usage = entry.usage ? Object.freeze({ ...entry.usage }) : null;
    this.entries.push(Object.freeze({ ...entry, usage }));
  }

  /** New log holding entries [0, cursor). Used when a branch takes its own suffix. */
  prefix(cursor: number): EffectLog {
    if (!Number.isInteger(cursor) || cursor < 0 || cursor > this.entries.length) {
      throw new RangeError(`Cursor ${cursor} outside log of length ${this.entries.length}`);
    }
    return new EffectLog(this.entries.slice(0, cursor));
  }

  toArray(): LogEntry[] {
    return this.entries.map(entry => ({ ...entry, usage: copyUsage(entry.usage) }));
  }
}

// ---------------------------------------------------------------------------
// Executors

export interface EffectRequest {
  prompt: string;
  /** SHA-256 of the prompt (see requestHash). */
  hash: string;
  /** Position of this effect in the run's log. */
  seq: number;
}

export interface EffectExecutor {
  execute(request: EffectRequest): Promise<EffectResult>;
}

const fixtureKey = (seq: number, hash: string) => `${seq}:${hash}`;

/** Serves real recorded responses keyed by (seq, request hash). Never synthesizes one. */
export class RecordedExecutor implements EffectExecutor {
  private readonly byHash: Map<string, FixtureEntry>;

  private constructor(byHash: Map<string, FixtureEntry>) {
    this.byHash = byHash;
  }

  static empty(): RecordedExecutor {
    return new RecordedExecutor(new Map());
  }

  /** Validates every entry, including that requestHash is the SHA-256 of prompt. */
  static async fromFixtureSet(set: FixtureSet): Promise<RecordedExecutor> {
    if (set.formatVersion !== 1) throw new IntegrityError(`Unsupported fixture format ${String(set.formatVersion)}`);
    const byHash = new Map<string, FixtureEntry>();
    for (const [index, entry] of set.entries.entries()) {
      const where = `fixture ${index}`;
      if (!isNonNegativeInteger(entry.seq)) throw new IntegrityError(`${where}: invalid seq`);
      if (typeof entry.prompt !== 'string' || typeof entry.response !== 'string') {
        throw new IntegrityError(`${where}: prompt and response must be strings`);
      }
      if (entry.response.trim().length === 0) {
        throw new IntegrityError(`${where}: empty response`);
      }
      if (typeof entry.model !== 'string' || entry.model.length === 0) {
        throw new IntegrityError(`${where}: missing model id`);
      }
      if (typeof entry.capturedAt !== 'string' || Number.isNaN(Date.parse(entry.capturedAt))) {
        throw new IntegrityError(`${where}: missing or invalid capture date`);
      }
      if (entry.usage !== null && !isUsage(entry.usage)) {
        throw new IntegrityError(`${where}: usage must be null or { inputTokens, outputTokens }`);
      }
      if (typeof entry.latencyMs !== 'number' || !(entry.latencyMs >= 0)) {
        throw new IntegrityError(`${where}: invalid latency`);
      }
      const actual = await requestHash(entry.prompt);
      if (actual !== entry.requestHash) {
        throw new IntegrityError(`${where}: requestHash does not match prompt`);
      }
      const key = fixtureKey(entry.seq, entry.requestHash);
      const reported = reportedFields(entry as unknown as Record<string, unknown>, m => new IntegrityError(`${where}: ${m}`));
      const existing = byHash.get(key);
      if (existing && existing.response !== entry.response) {
        throw new IntegrityError(`${where}: two different responses recorded for one request at seq ${entry.seq}`);
      }
      if (!existing) byHash.set(key, { ...entry, ...reported, usage: copyUsage(entry.usage) });
    }
    return new RecordedExecutor(byHash);
  }

  get size(): number {
    return this.byHash.size;
  }

  has(seq: number, hash: string): boolean {
    return this.byHash.has(fixtureKey(seq, hash));
  }

  async execute(request: EffectRequest): Promise<EffectResult> {
    const fixture = this.byHash.get(fixtureKey(request.seq, request.hash));
    if (!fixture) throw new LiveRequiredError(request.hash);
    return {
      response: fixture.response,
      usage: copyUsage(fixture.usage),
      latencyMs: fixture.latencyMs,
      origin: 'recorded',
      model: fixture.model,
      capturedAt: fixture.capturedAt,
      provider: fixture.provider,
      finishReason: fixture.finishReason,
      cost: fixture.cost,
      reasoningTokens: fixture.reasoningTokens,
    };
  }
}

export interface LiveExecutorOptions {
  /** Proxy endpoint; the key stays server-side (Requirement 8.6). */
  endpoint?: string;
  fetch?: typeof fetch;
  /** Abort a live call after this long; the router then falls back to Recorded. */
  timeoutMs?: number;
  now?: () => number;
}

/**
 * Proxy contract (api/llm.ts):
 *   request  POST { prompt: string }
 *   response 200  { text: string, model: string, usage: { inputTokens, outputTokens } | null }
 *   other    { error: { code, message } } with 4xx/5xx; any of these, a network
 *            error or a malformed body means live is unavailable, and the
 *            proxy's message becomes the fallback reason.
 * An empty text is rejected here too, so it can never reach the log.
 */
export class LiveExecutor implements EffectExecutor {
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly now: () => number;

  constructor(options: LiveExecutorOptions = {}) {
    this.endpoint = options.endpoint ?? '/api/llm';
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.now = options.now ?? (() => performance.now());
  }

  async execute(request: EffectRequest): Promise<EffectResult> {
    const start = this.now();
    let reply: Response;
    try {
      reply = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: request.prompt }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new LiveUnavailableError(`Proxy unreachable: ${error instanceof Error ? error.message : String(error)}`);
    }
    let body: unknown;
    try {
      body = await reply.json();
    } catch {
      throw new LiveUnavailableError(`Proxy returned HTTP ${reply.status} with a body that is not JSON`, reply.status);
    }
    if (!reply.ok) {
      const error = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
      const code = typeof error?.code === 'string' ? error.code : null;
      const message = typeof error?.message === 'string' ? error.message : null;
      if (code === 'prompt_not_allowed') throw new PromptNotAllowedError(request.hash);
      const reason = message
        ? `Proxy returned HTTP ${reply.status} (${code ?? 'error'}): ${message}`
        : `Proxy returned HTTP ${reply.status}`;
      throw new LiveUnavailableError(reason, reply.status, code);
    }
    const latencyMs = this.now() - start;

    const data = body as { text?: unknown; model?: unknown; usage?: unknown };
    if (typeof data.text !== 'string' || data.text.trim().length === 0) {
      throw new LiveUnavailableError('Proxy reply has no text', reply.status);
    }
    if (typeof data.model !== 'string' || data.model.length === 0) {
      throw new LiveUnavailableError('Proxy reply does not name the model', reply.status);
    }
    const usage = data.usage === undefined ? null : data.usage;
    if (usage !== null && !isUsage(usage)) {
      throw new LiveUnavailableError('Proxy reply has malformed usage', reply.status);
    }
    const reported = reportedFields(body as Record<string, unknown>, m => new LiveUnavailableError(`Proxy reply has ${m}`, reply.status));
    return {
      ...reported,
      response: data.text,
      usage: copyUsage(usage),
      latencyMs,
      origin: 'live',
      model: data.model,
      capturedAt: new Date().toISOString(),
    };
  }
}

// ---------------------------------------------------------------------------
// Mode router

export interface ModeChange {
  mode: Mode;
  /** Set when the change is an automatic fallback from Live. */
  fallbackReason?: string;
}

/**
 * Chooses the executor. Starts in Recorded (Requirement 8.3). Live is only
 * used after an explicit setLive(true). Any live failure switches the mode to
 * Recorded until the user turns Live on again, and the request is then served
 * from the recorded fixtures (or fails with LiveRequired).
 */
export class EffectRouter {
  private readonly recorded: RecordedExecutor;
  private readonly live: EffectExecutor | null;
  private currentMode: Mode = 'recorded';
  private lastFallback: string | null = null;
  private unavailable: string | null = null;
  private readonly listeners = new Set<(change: ModeChange) => void>();

  constructor(recorded: RecordedExecutor, live: EffectExecutor | null) {
    this.recorded = recorded;
    this.live = live;
  }

  get mode(): Mode {
    return this.currentMode;
  }

  get fallbackReason(): string | null {
    return this.lastFallback;
  }

  /** False when no live executor exists, the proxy said it is off, or Live already failed this session. */
  get liveAvailable(): boolean {
    return this.live !== null && this.unavailable === null;
  }

  /** Why Live cannot be turned on, or null. */
  get liveUnavailableReason(): string | null {
    if (!this.live) return 'Live mode is not configured in this deployment';
    return this.unavailable;
  }

  /** Disable Live for this session (proxy reported off, or a live call failed). */
  markLiveUnavailable(reason: string): void {
    this.unavailable = reason;
    if (this.currentMode === 'live') this.switchTo('recorded', reason);
    else for (const listener of this.listeners) listener({ mode: this.currentMode });
  }

  onModeChange(listener: (change: ModeChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setLive(on: boolean): void {
    if (on && !this.liveAvailable) {
      this.switchTo('recorded', this.liveUnavailableReason ?? 'Live is unavailable');
      return;
    }
    this.lastFallback = null;
    this.switchTo(on ? 'live' : 'recorded');
  }

  async execute(request: EffectRequest): Promise<EffectResult> {
    if (this.currentMode === 'live' && this.live) {
      try {
        return await this.live.execute(request);
      } catch (error) {
        if (!(error instanceof LiveUnavailableError)) throw error;
        this.unavailable = error.message;
        this.switchTo('recorded', error.message);
      }
    }
    return this.recorded.execute(request);
  }

  private switchTo(mode: Mode, fallbackReason?: string): void {
    const changed = mode !== this.currentMode || fallbackReason !== undefined;
    this.currentMode = mode;
    if (fallbackReason !== undefined) this.lastFallback = fallbackReason;
    if (!changed) return;
    const change: ModeChange = fallbackReason === undefined ? { mode } : { mode, fallbackReason };
    for (const listener of this.listeners) listener(change);
  }
}
