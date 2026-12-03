import { describe, expect, it } from 'vitest';
import type { RaceResult, RaceSummary, RecoveryStrategy } from '../runtime/race.js';
import { raceHeadline, sentenceMs, type HeadlineCopy } from './raceHeadline.js';
// TEST DATA ONLY: invented numbers, to check the sentence logic. They are never shown in the app.
const COPY: HeadlineCopy = {
  same: (r, p) => `SAME replay=${r} paste=${p}`,
  notSame: (r, p) => `NOT replay=${r} paste=${p}`,
  cold: (w, c) => ` COLD wait=${w} cost=${c ?? 'none'}`,
};
const summary = (strategy: RecoveryStrategy, medianMs: number, over: Partial<RaceSummary> = {}): RaceSummary => ({
  strategy, n: 5, medianMs, minMs: medianMs, maxMs: medianMs, computeMedianMs: null, captureMedianMs: null, hashOk: 5, hashFailed: 0, stopped: 0, stoppedBy: null, ...over,
});
const race = (over: Partial<RaceResult> = {}, summaries?: RaceSummary[]): RaceResult => ({
  step: 9, cursor: 8, repetitions: 5, warmup: 1, referenceHash: 'x', samples: [],
  summaries: summaries ?? [summary('cold', 300), summary('replay', 250), summary('restore', 2)],
  derivedCold: { effects: 8, llmWaitMs: 11_000, inputTokens: 100, outputTokens: 50, cost: 0.0004, effectsWithoutUsage: 0, effectsWithoutCost: 0 },
  ...over,
} as RaceResult);
describe('the race conclusion', () => {
  it('says the three reach the same state, with the replay and paste medians and the derived wait and cost', () => {
    const text = raceHeadline(race(), COPY)!;
    expect(text).toMatch(/^SAME replay=250 ms paste=2\.0 ms COLD wait=11\.00 s cost=\$/);
  });
  it('does not say they reach the same state when a fingerprint differs or a method stopped', () => {
    expect(raceHeadline(race({}, [summary('cold', 300), summary('replay', 250, { hashFailed: 1, hashOk: 4 }), summary('restore', 2)]), COPY)).toMatch(/^NOT /);
    expect(raceHeadline(race({}, [summary('cold', 300, { stopped: 2 }), summary('replay', 250), summary('restore', 2)]), COPY)).toMatch(/^NOT /);
  });
  it('leaves out what is not available: no cold clause without answers, no cost without a reported cost', () => {
    expect(raceHeadline(race({ derivedCold: { effects: 0, llmWaitMs: 0, inputTokens: null, outputTokens: null, cost: null, effectsWithoutUsage: 0, effectsWithoutCost: 0 } } as Partial<RaceResult>), COPY)).not.toContain('COLD');
    expect(raceHeadline(race({ derivedCold: { effects: 8, llmWaitMs: 11_000, inputTokens: null, outputTokens: null, cost: null, effectsWithoutUsage: 8, effectsWithoutCost: 8 } } as Partial<RaceResult>), COPY)).toMatch(/COLD wait=11\.00 s cost=none$/);
  });
  it('rounds to whole milliseconds from 10 ms up and to one decimal below', () => {
    expect(sentenceMs(310.6)).toBe('311 ms');
    expect(sentenceMs(2.3)).toBe('2.3 ms');
    expect(sentenceMs(2.34)).toBe('2.3 ms');
    expect(sentenceMs(10)).toBe('10 ms');
    expect(sentenceMs(9.96)).toBe('10.0 ms');
    expect(sentenceMs(1200)).toBe('1.20 s');
  });
  it('says nothing when a measured median is missing', () => {
    expect(raceHeadline(race({}, [summary('cold', 300), summary('replay', Number.NaN), summary('restore', 2)]), COPY)).toBeNull();
    expect(raceHeadline(race({}, [summary('cold', 300)]), COPY)).toBeNull();
  });
});
