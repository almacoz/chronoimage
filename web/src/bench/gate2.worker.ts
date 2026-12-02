/// <reference lib="webworker" />
// Gate 2 in the browser: the same measurement code as Node, inside a module
// Worker (where the Runtime runs the guest). Started by scripts/gate2-browser.mjs.
import { DEFAULT_WORK_FACTOR } from '../runtime/defaults.js';
import {
  formatRestoreTable,
  formatTable,
  GATE2_REPETITIONS,
  GATE2_WORK_FACTORS,
  measureGrid,
  measureRestore,
  observedTimerResolutionMs,
  summarize,
} from './compute.js';

self.onmessage = async ({ data }: MessageEvent<{ task: 'compute' | 'restore' }>) => {
  try {
    const reply = await fetch(`${import.meta.env.BASE_URL}agent.wasm`);
    const module = await WebAssembly.compile(await reply.arrayBuffer());
    const env = {
      userAgent: navigator.userAgent,
      hardwareConcurrency: navigator.hardwareConcurrency,
      crossOriginIsolated: self.crossOriginIsolated,
      timerResolutionMs: observedTimerResolutionMs(),
    };
    if (data.task === 'restore') {
      const samples = await measureRestore(module, { workFactor: DEFAULT_WORK_FACTOR, repetitions: GATE2_REPETITIONS, warmup: 1 });
      self.postMessage({
        type: 'done',
        env,
        header: `fresh-instance restore, work_factor=${DEFAULT_WORK_FACTOR}, n=${GATE2_REPETITIONS} per snapshot, 1 warm-up pass discarded, interleaved`,
        table: formatRestoreTable(samples),
        samples,
      });
      return;
    }
    const runs = await measureGrid(module, {
      workFactors: GATE2_WORK_FACTORS,
      repetitions: GATE2_REPETITIONS,
      warmup: 1,
      onProgress: (done, total) => self.postMessage({ type: 'progress', done, total }),
    });
    const summaries = summarize(runs);
    self.postMessage({
      type: 'done',
      env,
      header: `per-step compute, n=${summaries[0].n} per work factor, 1 warm-up pass discarded, interleaved`,
      table: formatTable(summaries),
      summaries,
      runs,
    });
  } catch (error) {
    self.postMessage({ type: 'error', message: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
  }
};
