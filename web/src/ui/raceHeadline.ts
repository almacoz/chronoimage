import type { RaceResult } from '../runtime/race.js';
import { ms, usd } from './format.js';
/** Whole milliseconds from 10 ms up (311 ms), one decimal below (2.3 ms); seconds as everywhere else. */
export const sentenceMs = (value: number): string => ms(value, value >= 10 ? 0 : 1);
/** The sentences of the one-line conclusion, in the page's language. */
export interface HeadlineCopy {
  same: (replay: string, restore: string) => string;
  notSame: (replay: string, restore: string) => string;
  cold: (wait: string, cost: string | null) => string;
}
/**
 * The one-sentence conclusion above the race table. Every figure is a median measured in this race, or (the wait for the AI
 * and its cost) derived from the recorded answers, and says so. A clause whose figure is not available is left out, never filled.
 */
export function raceHeadline(race: RaceResult, copy: HeadlineCopy): string | null {
  const replay = race.summaries.find(s => s.strategy === 'replay');
  const restore = race.summaries.find(s => s.strategy === 'restore');
  if (!replay || !restore || !Number.isFinite(replay.medianMs) || !Number.isFinite(restore.medianMs)) return null;
  const same = race.summaries.every(s => s.hashFailed === 0 && s.stopped === 0);
  const head = (same ? copy.same : copy.notSame)(sentenceMs(replay.medianMs), sentenceMs(restore.medianMs));
  const d = race.derivedCold;
  if (d.effects === 0 || !Number.isFinite(d.llmWaitMs)) return head;
  const cost = d.cost !== null && Number.isFinite(d.cost) ? usd(d.cost) : null;
  return head + copy.cold(ms(d.llmWaitMs, 0), cost);
}
