import type { HeatmapView } from '../runtime/api.js';
import { int } from './format.js';
import { classifyCells, countKinds, gridShape, type CellKind } from './heatmapCells.js';

const CELL_STYLE: Record<CellKind, string> = {
  unchanged: 'ci-cell ci-cell-unchanged bg-cell-unchanged',
  changed: 'ci-cell ci-cell-changed bg-cell-changed',
  shared: 'ci-cell ci-cell-shared bg-cell-shared',
  diverged: 'ci-cell ci-cell-diverged bg-cell-diverged',
  'diverged-changed': 'ci-cell ci-cell-diverged-changed bg-cell-diverged-changed',
};

/** One cell per 4 KiB chunk (Requirement 6.1), from snapshot manifests (6.3). */
export function Heatmap({ view, chunkSize }: { view: HeatmapView | null; chunkSize: number }) {
  if (!view) return <p className="text-sm text-faint">No snapshot selected.</p>;
  const diverged = view.comparison?.diverged ?? null;
  const cells = classifyCells({ chunkCount: view.chunkCount, changed: view.changed, diverged });
  const counts = countKinds(cells);
  const { columns } = gridShape(view.chunkCount);
  const legend: Array<[CellKind, string, number]> = diverged
    ? [
        ['shared', 'same in both branches', counts.shared],
        ['diverged', 'differs between branches', counts.diverged + counts['diverged-changed']],
        ['changed', `changed in step ${view.step}`, counts.changed + counts['diverged-changed']],
      ]
    : [
        ['changed', `changed in step ${view.step}`, counts.changed],
        ['unchanged', 'unchanged', counts.unchanged],
      ];
  return (
    <div id="heatmap">
      <div
        className="ci-cell-grid grid gap-px rounded-md bg-cell-grid p-1"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        role="img"
        aria-label={`${view.chunkCount} chunks; ${view.changed.length} changed in step ${view.step}${diverged ? `; ${diverged.length} differ between branches` : ''}`}
      >
        {cells.map((kind, i) => (
          <div
            // Keyed by step so changed cells re-mount and flash once per step.
            key={kind === 'changed' || kind === 'diverged-changed' ? `${view.branch}:${view.step}:${i}` : i}
            data-kind={kind}
            className={`aspect-square ${CELL_STYLE[kind]} ${kind === 'diverged-changed' ? 'ring-1 ring-cell-mark' : ''} ${kind === 'changed' || kind === 'diverged-changed' ? 'cell-flash' : ''}`}
            title={`chunk ${i} (offset ${i * chunkSize}): ${kind}`}
          />
        ))}
      </div>
      <ul className="mt-3 flex flex-wrap gap-4 text-xs text-muted">
        {legend.map(([kind, text, count]) => (
          <li key={kind} className="flex items-center gap-1.5">
            <span className={`inline-block h-3 w-3 rounded-sm ${CELL_STYLE[kind]}`} />
            {text}: <span className="font-mono text-body">{int(count)}</span>
          </li>
        ))}
      </ul>
      {view.comparison && (
        <p className="mt-2 text-xs text-faint">
          Branch comparison uses each branch's latest snapshot (strategy 0 at step {view.comparison.leftStep}, strategy 1 at step {view.comparison.rightStep}); the change marker shows {view.branch} step {view.step}.
        </p>
      )}
    </div>
  );
}
