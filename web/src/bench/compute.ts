/**
 * Gate 2 measurement: per-step guest compute and per-step capture, for a set
 * of work factors. Pure (no DOM), so Node and a browser Worker run the same
 * code. Every number comes from performance.now() or Engine telemetry.
 */
import { ChunkStore, sha256Hex } from '../engine/chunk.js';
import { Engine } from '../engine/engine.js';
import { Guest } from '../runtime/guest.js';

// TEST DATA: fixed effect responses so runs are comparable. Not LLM output.
export const BENCH_RESPONSES = [
  'An explorer embarks on a perilous Arctic voyage driven by ambition and curiosity.',
  'The narrator recounts his obsessive pursuit of knowledge and the fateful consequences.',
  'Victor Frankenstein creates a living being from assembled corpses, driven by scientific ambition.',
  'The creator is horrified by his creation and abandons it in terror and disgust.',
  'Isolation transforms both creator and creature, breeding despair and resentment.',
  'The creature demands a companion, pleading for relief from its unbearable loneliness.',
  'Victor faces a terrible choice between compassion and fear of further consequences.',
  'The creature vows revenge after Victor destroys the unfinished companion.',
  'Tragedy strikes as the creature murders those Victor loves, one by one.',
  'Victor loses everything dear to him as the price of his unholy creation.',
  'Victor pursues the creature across the ice in a final, desperate confrontation.',
  'Both creator and creature meet their ends in the frozen Arctic waste.',
];

const EFFECT_STEPS = 12;

/** Gate 2 grid, shared by the Node and browser harnesses. */
export const GATE2_WORK_FACTORS = [1, 10, 50, 100, 250, 500, 1000];
export const GATE2_REPETITIONS = 5;

export interface StepSample {
  step: number;
  computeMs: number;
  captureMs: number;
  captureMode: 'full' | 'incremental';
  dirtyChunks: number;
  hashedChunks: number;
}

export interface RunSample {
  workFactor: number;
  repetition: number;
  steps: StepSample[];
  totalComputeMs: number;
}

export interface GridOptions {
  workFactors: number[];
  repetitions: number;
  /** Full passes over all work factors discarded before measuring. */
  warmup?: number;
  strategy?: number;
  onProgress?: (done: number, total: number) => void;
}

/** One 12-step run on a fresh guest, capturing after every step. */
export async function measureRun(module: WebAssembly.Module, workFactor: number, strategy = 0): Promise<StepSample[]> {
  const guest = await Guest.instantiate(module);
  guest.configure(strategy, workFactor);
  guest.init();
  const engine = new Engine(new ChunkStore());
  const samples: StepSample[] = [];
  for (let index = 0; index < EFFECT_STEPS; index++) {
    const inputLength = index === 0 ? 0 : guest.writeResponse(BENCH_RESPONSES[index - 1]);
    engine.markExecuting();
    const start = performance.now();
    const result = guest.step(inputLength);
    const computeMs = performance.now() - start;
    if (result.status !== 'effect') throw new Error(`step ${index + 1}: expected an effect, got ${result.status}`);
    engine.markSafepoint();
    const { telemetry } = await engine.capture(guest.bytes(), index + 1, index);
    samples.push({
      step: index + 1,
      computeMs,
      captureMs: telemetry.captureTimeMs,
      captureMode: telemetry.mode,
      dirtyChunks: telemetry.dirtyChunkCount,
      hashedChunks: telemetry.hashedChunkCount,
    });
  }
  return samples;
}

/**
 * Interleaved grid: each repetition visits every work factor, in an order
 * rotated per repetition so no value always runs first or last.
 */
export async function measureGrid(module: WebAssembly.Module, options: GridOptions): Promise<RunSample[]> {
  const { workFactors, repetitions, warmup = 1, strategy = 0, onProgress } = options;
  const total = (warmup + repetitions) * workFactors.length;
  let done = 0;
  const runs: RunSample[] = [];
  for (let pass = 0; pass < warmup + repetitions; pass++) {
    const shift = pass % workFactors.length;
    const order = [...workFactors.slice(shift), ...workFactors.slice(0, shift)];
    for (const workFactor of order) {
      const steps = await measureRun(module, workFactor, strategy);
      if (pass >= warmup) {
        runs.push({
          workFactor,
          repetition: pass - warmup,
          steps,
          totalComputeMs: steps.reduce((sum, s) => sum + s.computeMs, 0),
        });
      }
      onProgress?.(++done, total);
    }
  }
  return runs;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

export interface WorkFactorSummary {
  workFactor: number;
  n: number;
  /** Median compute per step (steps 1..12). */
  stepMedianMs: number[];
  totalMedianMs: number;
  totalMinMs: number;
  totalMaxMs: number;
  /** Median of per-step compute over steps 2..12 and all runs. */
  computeStepMedianMs: number;
  /** Capture right after a step: step 1 is full, steps 2..12 incremental. */
  firstCaptureMedianMs: number;
  incrementalCaptureMedianMs: number;
  incrementalCaptureMinMs: number;
  incrementalCaptureMaxMs: number;
  dirtyChunksMin: number;
  dirtyChunksMax: number;
}

export function summarize(runs: RunSample[]): WorkFactorSummary[] {
  const byFactor = new Map<number, RunSample[]>();
  for (const run of runs) byFactor.set(run.workFactor, [...(byFactor.get(run.workFactor) ?? []), run]);
  return [...byFactor.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([workFactor, group]) => {
      const totals = group.map(r => r.totalComputeMs);
      const later = group.flatMap(r => r.steps.slice(1));
      const incremental = later.map(s => s.captureMs);
      const dirty = later.map(s => s.dirtyChunks);
      return {
        workFactor,
        n: group.length,
        stepMedianMs: Array.from({ length: EFFECT_STEPS }, (_, i) => median(group.map(r => r.steps[i].computeMs))),
        totalMedianMs: median(totals),
        totalMinMs: Math.min(...totals),
        totalMaxMs: Math.max(...totals),
        computeStepMedianMs: median(later.map(s => s.computeMs)),
        firstCaptureMedianMs: median(group.map(r => r.steps[0].captureMs)),
        incrementalCaptureMedianMs: median(incremental),
        incrementalCaptureMinMs: Math.min(...incremental),
        incrementalCaptureMaxMs: Math.max(...incremental),
        dirtyChunksMin: Math.min(...dirty),
        dirtyChunksMax: Math.max(...dirty),
      };
    });
}

export interface RestoreSample {
  step: number;
  repetition: number;
  /** Guest.instantiate on the already compiled module. */
  instantiateMs: number;
  /** Engine.restore: resolve chunks, write all 2048, set the branch baseline (as the Runtime does). */
  writeMs: number;
  totalMs: number;
  chunksWritten: number;
  hashMatches: boolean;
}

/**
 * Fresh-instance restore of every snapshot of one 12-step run: instantiate a
 * new guest, then full-write the snapshot. Repetitions are interleaved over
 * the snapshot steps, after one discarded warm-up pass. The restored memory
 * hash is checked against the hash taken right after that step in the run.
 */
export async function measureRestore(
  module: WebAssembly.Module,
  options: { workFactor: number; repetitions: number; warmup?: number; strategy?: number },
): Promise<RestoreSample[]> {
  const { workFactor, repetitions, warmup = 1, strategy = 0 } = options;
  const store = new ChunkStore();
  const engine = new Engine(store);
  const guest = await Guest.instantiate(module);
  guest.configure(strategy, workFactor);
  guest.init();
  const snapshots = [];
  const referenceHashes: string[] = [];
  for (let index = 0; index < EFFECT_STEPS; index++) {
    const inputLength = index === 0 ? 0 : guest.writeResponse(BENCH_RESPONSES[index - 1]);
    engine.markExecuting();
    guest.step(inputLength);
    engine.markSafepoint();
    snapshots.push((await engine.capture(guest.bytes(), index + 1, index)).snapshot);
    referenceHashes.push(await sha256Hex(guest.bytes()));
  }

  const samples: RestoreSample[] = [];
  for (let pass = 0; pass < warmup + repetitions; pass++) {
    const shift = pass % EFFECT_STEPS;
    for (let k = 0; k < EFFECT_STEPS; k++) {
      const index = (k + shift) % EFFECT_STEPS;
      const target = new Engine(store);
      const t0 = performance.now();
      const fresh = await Guest.instantiate(module);
      const t1 = performance.now();
      const telemetry = await target.restore(snapshots[index], fresh.bytes(), true, 'restored');
      const t2 = performance.now();
      const hashMatches = (await sha256Hex(fresh.bytes())) === referenceHashes[index];
      if (pass >= warmup) {
        samples.push({
          step: index + 1,
          repetition: pass - warmup,
          instantiateMs: t1 - t0,
          writeMs: t2 - t1,
          totalMs: t2 - t0,
          chunksWritten: telemetry.chunksWritten,
          hashMatches,
        });
      }
    }
  }
  return samples;
}

export function formatRestoreTable(samples: RestoreSample[]): string {
  const f = (x: number) => x.toFixed(2);
  const stat = (xs: number[]) => `${f(median(xs)).padStart(6)} [${f(Math.min(...xs))}-${f(Math.max(...xs))}]`;
  const steps = [...new Set(samples.map(s => s.step))].sort((a, b) => a - b);
  const lines = ['step |  n | instantiate p50 [min-max] | write p50 [min-max]   | total p50 [min-max]   | chunks | hash'];
  for (const step of steps) {
    const group = samples.filter(s => s.step === step);
    lines.push(
      `${String(step).padStart(4)} | ${String(group.length).padStart(2)} | ${stat(group.map(s => s.instantiateMs)).padEnd(25)} |` +
        ` ${stat(group.map(s => s.writeMs)).padEnd(21)} | ${stat(group.map(s => s.totalMs)).padEnd(21)} |` +
        ` ${String(group[0].chunksWritten).padStart(6)} | ${group.every(s => s.hashMatches) ? 'ok' : 'MISMATCH'}`,
    );
  }
  lines.push(
    ` all | ${String(samples.length).padStart(2)} | ${stat(samples.map(s => s.instantiateMs)).padEnd(25)} |` +
      ` ${stat(samples.map(s => s.writeMs)).padEnd(21)} | ${stat(samples.map(s => s.totalMs)).padEnd(21)} |` +
      `        | ${samples.every(s => s.hashMatches) ? 'ok' : 'MISMATCH'}`,
  );
  return lines.join('\n');
}

/** Smallest positive difference between consecutive performance.now() reads. */
export function observedTimerResolutionMs(samples = 20_000): number {
  let smallest = Infinity;
  let previous = performance.now();
  for (let i = 0; i < samples; i++) {
    const now = performance.now();
    const delta = now - previous;
    if (delta > 0 && delta < smallest) smallest = delta;
    previous = now;
  }
  return smallest;
}

export function formatTable(summaries: WorkFactorSummary[]): string {
  const f = (x: number) => x.toFixed(1);
  const header =
    '  wf |' + Array.from({ length: EFFECT_STEPS }, (_, i) => String(i + 1).padStart(6)).join('') +
    ' | total p50 [min-max]      | step p50 | capture 1st | capture p50 [min-max] | dirty';
  const rows = summaries.map(s =>
    `${String(s.workFactor).padStart(4)} |` +
    s.stepMedianMs.map(x => f(x).padStart(6)).join('') +
    ` | ${f(s.totalMedianMs).padStart(7)} [${f(s.totalMinMs)}-${f(s.totalMaxMs)}]`.padEnd(26) +
    ` | ${f(s.computeStepMedianMs).padStart(8)} | ${f(s.firstCaptureMedianMs).padStart(11)} |` +
    ` ${f(s.incrementalCaptureMedianMs).padStart(5)} [${f(s.incrementalCaptureMinMs)}-${f(s.incrementalCaptureMaxMs)}]`.padEnd(22) +
    ` | ${s.dirtyChunksMin}-${s.dirtyChunksMax}`,
  );
  return [header, ...rows].join('\n');
}
