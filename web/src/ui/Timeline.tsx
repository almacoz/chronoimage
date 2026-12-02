import type { BranchView } from '../runtime/api.js';
import { TOTAL_STEPS } from './constants.js';
import { bytes, int, ms } from './format.js';

/** Steps 1..13 of a branch; each captured step is a snapshot and can be selected. */
export function Timeline({ branch, chunkSize, selected, forkStep, crashStep, onSelect }: {
  branch: BranchView;
  chunkSize: number;
  selected: number | null;
  forkStep: number | null;
  crashStep: number | null;
  onSelect: (step: number) => void;
}) {
  const byStep = new Map(branch.records.map(r => [r.step, r]));
  return (
    <div>
      <ol className="grid grid-cols-[repeat(13,minmax(0,1fr))] gap-1.5" aria-label="Snapshots by step">
        {Array.from({ length: TOTAL_STEPS }, (_, i) => i + 1).map(step => {
          const record = byStep.get(step);
          const captured = branch.snapshotSteps.includes(step);
          const isSelected = selected === step;
          return (
            <li key={step}>
              <button
                type="button"
                data-step={step}
                disabled={!captured}
                onClick={() => onSelect(step)}
                className={`relative w-full rounded-md border px-1 py-2 text-left transition-colors disabled:cursor-default ${
                  isSelected ? 'border-violet-400 bg-violet-950/60' : captured ? 'border-zinc-700 bg-zinc-800/70 hover:border-zinc-500' : 'border-zinc-800 bg-zinc-900/40'
                }`}
                title={(step === TOTAL_STEPS ? 'Final answer stored. ' : '') + (record ? `Step ${step}: compute ${ms(record.computeMs)}, capture ${ms(record.capture.captureTimeMs)}, ${record.capture.dirtyChunkCount} chunks changed` : `Step ${step}: not run yet`)}
              >
                <div className="flex items-center justify-between">
                  <span className={`font-mono text-xs ${captured ? 'text-zinc-200' : 'text-zinc-600'}`}>{step === TOTAL_STEPS ? 'final' : step}</span>
                  {forkStep === step && <span className="text-[10px] text-violet-300" title="Fork point">⑂</span>}
                  {crashStep === step && <span className="text-[10px] text-rose-300" title="Crash point">✕</span>}
                </div>
                <div className="mt-1 font-mono text-[10px] leading-tight text-zinc-400">
                  {record ? (
                    record.capture.mode === 'full' && record.step === 1 ? (
                      <>{ms(record.computeMs, 0)}<br />first, full<br />{bytes(record.capture.newPayloadBytes)} new</>
                    ) : (
                      <>{ms(record.computeMs, 0)}<br />{int(record.capture.dirtyChunkCount)} ch<br />{bytes(record.capture.dirtyChunkCount * chunkSize)}</>
                    )
                  ) : <>&nbsp;<br />&nbsp;<br />&nbsp;</>}
                </div>
              </button>
            </li>
          );
        })}
      </ol>
      <p className="mt-2 text-xs text-zinc-500">
        Per step: guest compute time, chunks whose content changed since the previous snapshot, and those chunks × {int(chunkSize)} B. Step 1 has no previous snapshot, so it shows the non-zero bytes it stored. All measured in this browser.
      </p>
    </div>
  );
}
