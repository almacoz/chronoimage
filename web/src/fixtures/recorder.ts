/**
 * Fixture recorder (Task 8). Records the default demo path through the Live
 * path so it can run fully offline in Recorded mode:
 *   base run (strategy 0, all 12 effects), then fork at DEFAULT_FORK_STEP into
 *   strategy 1 and strategy 0 branches.
 * Every new answer is validated before it is kept; the first bad one aborts
 * the whole recording (RecordingAbort) and nothing is returned or written.
 * The finished set is replayed offline before it is returned.
 */
import {
  EffectRouter,
  LiveUnavailableError,
  RecordedExecutor,
  type EffectExecutor,
  type EffectRequest,
  type EffectResult,
  type FixtureEntry,
  type FixtureRun,
  type FixtureSet,
} from '../runtime/effects.js';
import { Runtime } from '../runtime/runtime.js';

export class RecordingAbort extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordingAbort';
  }
}

/** Throws RecordingAbort unless the answer may become a fixture. */
export function checkRecordable(seq: number, result: EffectResult): void {
  const where = `effect seq ${seq}`;
  if (result.origin !== 'live') throw new RecordingAbort(`${where}: answer did not come from the live provider`);
  if (result.response.trim().length === 0) throw new RecordingAbort(`${where}: empty response`);
  if (result.finishReason !== 'stop') {
    throw new RecordingAbort(`${where}: finish_reason is ${JSON.stringify(result.finishReason)}, expected "stop"`);
  }
  if (result.reasoningTokens !== null && result.reasoningTokens !== 0) {
    throw new RecordingAbort(`${where}: provider reports ${result.reasoningTokens} reasoning tokens, expected 0 or none`);
  }
  if (!result.model) throw new RecordingAbort(`${where}: no model id`);
}

/**
 * Serves answers already recorded in this session for the same (seq, hash),
 * otherwise asks the live executor and validates the answer. Never falls
 * back: any live failure aborts the recording.
 */
export class RecordingExecutor implements EffectExecutor {
  readonly entries: FixtureEntry[] = [];
  private readonly byKey = new Map<string, EffectResult>();
  private liveCallsValue = 0;
  private readonly live: EffectExecutor;

  constructor(live: EffectExecutor) {
    this.live = live;
  }

  get liveCalls(): number {
    return this.liveCallsValue;
  }

  async execute(request: EffectRequest): Promise<EffectResult> {
    const key = `${request.seq}:${request.hash}`;
    const known = this.byKey.get(key);
    if (known) return { ...known, usage: known.usage ? { ...known.usage } : null };

    this.liveCallsValue++;
    let result: EffectResult;
    try {
      result = await this.live.execute(request);
    } catch (error) {
      const reason = error instanceof LiveUnavailableError ? error.message : error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      throw new RecordingAbort(`effect seq ${request.seq}: live call failed: ${reason}`);
    }
    checkRecordable(request.seq, result);
    this.byKey.set(key, result);
    this.entries.push({
      seq: request.seq,
      requestHash: request.hash,
      prompt: request.prompt,
      response: result.response,
      usage: result.usage ? { ...result.usage } : null,
      latencyMs: result.latencyMs,
      model: result.model,
      capturedAt: result.capturedAt,
      provider: result.provider,
      finishReason: result.finishReason,
      cost: result.cost,
      reasoningTokens: result.reasoningTokens,
    });
    return result;
  }
}

export interface RecordOptions {
  module: WebAssembly.Module;
  moduleSha256: string;
  workFactor: number;
  forkStep: number;
  live: EffectExecutor;
  now?: () => Date;
}

export interface RecordResult {
  set: FixtureSet;
  finalHashes: Record<string, string>;
}

const BRANCHES = [
  { id: 'fork-s1', strategy: 1 },
  { id: 'fork-s0', strategy: 0 },
] as const;

async function runAll(router: EffectRouter, options: RecordOptions, onRun?: (id: string, runtime: Runtime) => void) {
  const base = await Runtime.create({ module: options.module, router, strategy: 0, workFactor: options.workFactor, branchId: 'base' });
  await base.run();
  if (base.status !== 'done') throw new RecordingAbort(`base run ended in status ${base.status}`);
  onRun?.('base', base);
  const hashes: Record<string, string> = { base: await base.memoryHash() };
  for (const branch of BRANCHES) {
    const runtime = await base.fork(options.forkStep, { strategy: branch.strategy, branchId: branch.id });
    await runtime.run();
    if (runtime.status !== 'done') throw new RecordingAbort(`${branch.id} ended in status ${runtime.status}`);
    onRun?.(branch.id, runtime);
    hashes[branch.id] = await runtime.memoryHash();
  }
  return hashes;
}

export async function recordDefaultPath(options: RecordOptions): Promise<RecordResult> {
  const recorder = new RecordingExecutor(options.live);
  const router = new EffectRouter(RecordedExecutor.empty(), recorder);
  router.setLive(true);

  const runs: FixtureRun[] = [];
  let callsBefore = 0;
  const finalHashes = await runAll(router, options, id => {
    const branch = BRANCHES.find(b => b.id === id);
    runs.push({
      id,
      strategy: branch ? branch.strategy : 0,
      ...(branch ? { forkStep: options.forkStep } : {}),
      liveCalls: recorder.liveCalls - callsBefore,
    });
    callsBefore = recorder.liveCalls;
  });

  const set: FixtureSet = {
    formatVersion: 1,
    moduleSha256: options.moduleSha256,
    workFactor: options.workFactor,
    recordedAt: (options.now ?? (() => new Date()))().toISOString(),
    forkStep: options.forkStep,
    runs,
    entries: recorder.entries.slice().sort((a, b) => a.seq - b.seq || a.requestHash.localeCompare(b.requestHash)),
  };

  // Offline check: the set alone, with no live executor at all, must
  // reproduce every run of the recording byte for byte.
  const offline = new EffectRouter(await RecordedExecutor.fromFixtureSet(set), null);
  const offlineHashes = await runAll(offline, options);
  for (const id of Object.keys(finalHashes)) {
    if (offlineHashes[id] !== finalHashes[id]) {
      throw new RecordingAbort(`offline replay of ${id} does not reproduce the recorded run`);
    }
  }
  return { set, finalHashes };
}
