import type { BranchId, TranscriptEntry } from '../runtime/api.js';
import { bytes, ms } from './format.js';

const BRANCH: Record<BranchId, string> = { main: 'main', 'fork-a': 'A', 'fork-b': 'B' };

export function describeEntry(entry: TranscriptEntry): { text: string; tone: 'plain' | 'event' | 'error' } {
  switch (entry.kind) {
    case 'boot':
      return { text: `new run · work factor ${entry.workFactor} · ${entry.mode}`, tone: 'event' };
    case 'step': {
      const effect = entry.effect ? ` · answer ${entry.effect.seq} ${entry.effect.source === 'log' ? 'replayed' : entry.effect.origin}` : '';
      const label = entry.final ? 'final answer' : `step ${entry.step}`;
      return {
        text: `${BRANCH[entry.branch]} ${label} · compute ${ms(entry.computeMs)} · capture ${ms(entry.captureMs)} · ${entry.changedChunks} chunks (${bytes(entry.changedBytes)}) changed${effect}`,
        tone: 'plain',
      };
    }
    case 'crash':
      return { text: `crash: live instance discarded at step ${entry.step}`, tone: 'error' };
    case 'race': {
      const m = entry.medians;
      return {
        text: `race to step ${entry.step} (n=${entry.repetitions}): cold ${ms(m.cold)}, replay ${ms(m.replay)}, restore ${ms(m.restore, 2)} · ${entry.hashFailures} hash mismatches`,
        tone: 'event',
      };
    }
    case 'restore':
      return { text: `restored snapshot ${entry.step} into a fresh instance in ${ms(entry.restoreMs, 2)}`, tone: 'event' };
    case 'fork':
      return { text: `fork at step ${entry.step}: A strategy ${entry.strategies[0]}, work factor ${entry.workFactors[0]}; B strategy ${entry.strategies[1]}, work factor ${entry.workFactors[1]}`, tone: 'event' };
    case 'export':
      return { text: `saved image of ${BRANCH[entry.branch]} step ${entry.step}: ${bytes(entry.imageBytes)} in ${ms(entry.timeMs)}`, tone: 'event' };
    case 'import':
      return { text: `resumed from image at step ${entry.step}: ${bytes(entry.imageBytes)}, verified and restored in ${ms(entry.restoreMs, 2)}`, tone: 'event' };
    case 'mode':
      return { text: `mode ${entry.mode}${entry.reason ? `: ${entry.reason}` : ''}`, tone: entry.reason ? 'error' : 'event' };
    case 'edit':
      return {
        text: `live edit on ${BRANCH[entry.branch]} at step ${entry.step}: "${entry.term}" ${entry.field} ${entry.from} → ${entry.to} · re-captured in ${ms(entry.captureMs)}, ${entry.changedChunks} chunk${entry.changedChunks === 1 ? '' : 's'} changed`,
        tone: 'event',
      };
    case 'error':
      return { text: `${entry.name}: ${entry.message}`, tone: 'error' };
  }
}

