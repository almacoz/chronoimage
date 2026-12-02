/**
 * Three-way recovery race (Requirements 4.2, 4.3, 4.4, 4.5), run inside the
 * Worker against a crashed run. Each strategy recovers the state at step N
 * from what survived the crash (chunk store, snapshots, effect log):
 *
 *   cold    – new runtime, steps 1..N from scratch. Answers are served
 *             instantly from the recorded log, so the measured time is the
 *             Runtime's work only; the LLM wait and tokens a real cold
 *             restart would re-spend are DERIVED from recorded values.
 *   replay  – new runtime, steps 1..N, every effect served from the log
 *             after its request-hash check (journal replay).
 *   restore – new instance + full write of snapshot N (ChronoImage).
 *
 * Every sample ends with a SHA-256 of the recovered memory compared with the
 * snapshot taken at step N of the uninterrupted run. Repetitions are
 * interleaved (the order rotates) after one discarded warm-up pass.
 */
import { ChunkStore, sha256Hex } from '../engine/chunk.js';
import { Engine } from '../engine/engine.js';
import { EffectRouter, RecordedExecutor, type FixtureEntry, type LogEntry } from './effects.js';
import { Guest } from './guest.js';
import { Runtime } from './runtime.js';

export type RecoveryStrategy = 'cold' | 'replay' | 'restore';
export const RECOVERY_STRATEGIES: readonly RecoveryStrategy[] = ['cold', 'replay', 'restore'];
export const DEFAULT_RACE_REPETITIONS = 5;

export interface RaceSample {
  strategy: RecoveryStrategy;
  repetition: number;
  totalMs: number;
  /** Sum of guest step() time (cold and replay only). */
  computeMs: number | null;
  /** Sum of per-step snapshot capture time (cold and replay only). */
  captureMs: number | null;
  hashOk: boolean;
  /**
   * Why the recovery could not reach step N, or null. A run edited live
   * cannot be rebuilt from the effect log: its questions after the edit are
   * ones only the edited memory asks (journal replay stops with
   * NonDeterminismDetected; cold restart finds no answer for them).
   */
  stoppedBy: string | null;
}

export interface RaceSummary {
  strategy: RecoveryStrategy;
  n: number;
  medianMs: number;
  minMs: number;
  maxMs: number;
  computeMedianMs: number | null;
  captureMedianMs: number | null;
  hashOk: number;
  hashFailed: number;
  /** Samples that stopped before step N, and the first reason. */
  stopped: number;
  stoppedBy: string | null;
}

/** What a real cold restart would re-spend, from recorded per-effect values. */
export interface DerivedColdCost {
  effects: number;
  /** Sum of recorded provider latency. */
  llmWaitMs: number;
  /** null if any effect has no reported usage. */
  inputTokens: number | null;
  outputTokens: number | null;
  /** Sum of usage.cost as reported; null if any effect has none. */
  cost: number | null;
  effectsWithoutUsage: number;
  effectsWithoutCost: number;
  liveEffects: number;
  recordedEffects: number;
}

export interface RaceResult {
  step: number;
  cursor: number;
  repetitions: number;
  warmup: number;
  referenceHash: string;
  summaries: RaceSummary[];
  samples: RaceSample[];
  derivedCold: DerivedColdCost;
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function summarizeRace(samples: RaceSample[]): RaceSummary[] {
  return RECOVERY_STRATEGIES.map(strategy => {
    const group = samples.filter(s => s.strategy === strategy);
    const totals = group.map(s => s.totalMs);
    const compute = group.map(s => s.computeMs).filter((x): x is number => x !== null);
    const capture = group.map(s => s.captureMs).filter((x): x is number => x !== null);
    return {
      strategy,
      n: group.length,
      medianMs: median(totals),
      minMs: Math.min(...totals),
      maxMs: Math.max(...totals),
      computeMedianMs: compute.length ? median(compute) : null,
      captureMedianMs: capture.length ? median(capture) : null,
      hashOk: group.filter(s => s.hashOk).length,
      hashFailed: group.filter(s => !s.hashOk).length,
      stopped: group.filter(s => s.stoppedBy !== null).length,
      stoppedBy: group.find(s => s.stoppedBy !== null)?.stoppedBy ?? null,
    };
  });
}

/** Derived from the recorded values of the effects a cold restart would repeat. */
export function deriveColdCost(list: ReadonlyArray<Pick<LogEntry, 'usage' | 'cost' | 'latencyMs' | 'origin'>>): DerivedColdCost {
  const withoutUsage = list.filter(e => e.usage === null).length;
  const withoutCost = list.filter(e => e.cost === null).length;
  return {
    effects: list.length,
    llmWaitMs: list.reduce((sum, e) => sum + e.latencyMs, 0),
    inputTokens: withoutUsage ? null : list.reduce((sum, e) => sum + (e.usage?.inputTokens ?? 0), 0),
    outputTokens: withoutUsage ? null : list.reduce((sum, e) => sum + (e.usage?.outputTokens ?? 0), 0),
    cost: withoutCost ? null : list.reduce((sum, e) => sum + (e.cost ?? 0), 0),
    effectsWithoutUsage: withoutUsage,
    effectsWithoutCost: withoutCost,
    liveEffects: list.filter(e => e.origin === 'live').length,
    recordedEffects: list.filter(e => e.origin === 'recorded').length,
  };
}

/** Answers the run already received, keyed like fixtures, for the cold restart. */
function answersFrom(source: Runtime, cursor: number): FixtureEntry[] {
  const prompts = new Map<number, string>();
  for (const record of source.stepRecords()) {
    if (record.requested) prompts.set(record.requested.seq, record.requested.prompt);
  }
  return source.effectLog.toArray().slice(0, cursor).map(entry => {
    const prompt = prompts.get(entry.seq);
    if (prompt === undefined) throw new Error(`No prompt recorded for effect ${entry.seq}`);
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
}

export async function runRace(
  source: Runtime,
  options: { step: number; repetitions?: number; warmup?: number; onProgress?: (done: number, total: number) => void },
): Promise<RaceResult> {
  const { step, repetitions = DEFAULT_RACE_REPETITIONS, warmup = 1, onProgress } = options;
  if (!Number.isInteger(repetitions) || repetitions < 1) throw new RangeError('repetitions must be a positive integer');
  const snapshot = source.snapshot(step);
  if (!snapshot) throw new RangeError(`No snapshot for step ${step}`);
  const cursor = snapshot.effectLogCursor;
  if (source.effectLog.length < cursor) throw new RangeError(`Effect log has ${source.effectLog.length} entries, step ${step} needs ${cursor}`);

  const referenceHash = await source.snapshotMemoryHash(step);
  const answers = answersFrom(source, cursor);
  const coldExecutor = await RecordedExecutor.fromFixtureSet({ formatVersion: 1, entries: answers });
  const module = source.wasmModule;
  const { strategy, workFactor } = source;

  const once = async (kind: RecoveryStrategy, branchId: string): Promise<Omit<RaceSample, 'repetition'>> => {
    if (kind === 'restore') {
      const t0 = performance.now();
      const guest = await Guest.instantiate(module);
      await new Engine(source.chunkStore).restore(snapshot, guest.bytes(), true, branchId);
      const totalMs = performance.now() - t0;
      return { strategy: kind, totalMs, computeMs: null, captureMs: null, hashOk: (await sha256Hex(guest.bytes())) === referenceHash, stoppedBy: null };
    }
    const router = kind === 'cold' ? new EffectRouter(coldExecutor, null) : new EffectRouter(RecordedExecutor.empty(), null);
    const log = kind === 'replay' ? source.effectLog.prefix(cursor) : undefined;
    const t0 = performance.now();
    const runtime = await Runtime.create({ module, router, strategy, workFactor, log, store: new ChunkStore(), branchId });
    let stoppedBy: string | null = null;
    try {
      await runtime.runTo(step);
    } catch (error) {
      stoppedBy = `${error instanceof Error ? error.name : 'Error'} at step ${runtime.step + 1}`;
    }
    const totalMs = performance.now() - t0;
    if (stoppedBy === null && runtime.step !== step) throw new Error(`${kind} stopped at step ${runtime.step}, expected ${step}`);
    const records = runtime.stepRecords();
    return {
      strategy: kind,
      totalMs,
      computeMs: records.reduce((sum, r) => sum + r.computeMs, 0),
      captureMs: records.reduce((sum, r) => sum + r.capture.captureTimeMs, 0),
      hashOk: stoppedBy === null && (await runtime.memoryHash()) === referenceHash,
      stoppedBy,
    };
  };

  const samples: RaceSample[] = [];
  const total = (warmup + repetitions) * RECOVERY_STRATEGIES.length;
  let done = 0;
  for (let pass = 0; pass < warmup + repetitions; pass++) {
    const shift = pass % RECOVERY_STRATEGIES.length;
    const order = [...RECOVERY_STRATEGIES.slice(shift), ...RECOVERY_STRATEGIES.slice(0, shift)];
    for (const kind of order) {
      const sample = await once(kind, `race-${kind}-${pass}`);
      if (pass >= warmup) samples.push({ ...sample, repetition: pass - warmup });
      onProgress?.(++done, total);
    }
  }

  return {
    step,
    cursor,
    repetitions,
    warmup,
    referenceHash,
    summaries: summarizeRace(samples),
    samples,
    derivedCold: deriveColdCost(source.effectLog.toArray().slice(0, cursor)),
  };
}
