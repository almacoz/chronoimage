/**
 * Gate 2 in Node (opt-in: npm run gate2). The browser half is
 * scripts/gate2-browser.mjs, which runs the same measureGrid in Chrome.
 */
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  formatTable,
  GATE2_REPETITIONS as REPETITIONS,
  GATE2_WORK_FACTORS,
  measureGrid,
  observedTimerResolutionMs,
  summarize,
} from './compute.js';

describe.runIf(process.env.GATE2 === '1')('Gate 2: per-step compute vs work factor (Node)', () => {
  it('measures every work factor with warm-up and interleaving', async () => {
    const bytes = await readFile(new URL('../../public/agent.wasm', import.meta.url));
    const module = await WebAssembly.compile(new Uint8Array(bytes).slice().buffer);
    const runs = await measureGrid(module, { workFactors: GATE2_WORK_FACTORS, repetitions: REPETITIONS, warmup: 1 });
    const summaries = summarize(runs);
    console.log(`GATE2_NODE=${JSON.stringify({ node: process.version, timerResolutionMs: observedTimerResolutionMs(), runs })}`);
    console.log(`Node ${process.version}, n=${REPETITIONS} per work factor, 1 warm-up pass discarded, interleaved`);
    console.log(formatTable(summaries));
    expect(summaries).toHaveLength(GATE2_WORK_FACTORS.length);
    expect(summaries.every(s => s.n === REPETITIONS)).toBe(true);
  }, 600_000);
});
