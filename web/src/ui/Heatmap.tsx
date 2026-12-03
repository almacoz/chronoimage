import type { HeatmapView } from '../runtime/api.js';
import { int } from './format.js';
import { classifyCells, countKinds, gridShape, type CellKind } from './heatmapCells.js';
import { useCopy } from './i18n.js';

const en = {
  none: 'No snapshot selected.',
  shared: 'same in both branches',
  diverged: 'differs between branches',
  changed: (step: number) => `changed in step ${step}`,
  unchanged: 'unchanged',
  aria: (count: number, changed: number, step: number, diverged: number | null) =>
    `${count} chunks; ${changed} changed in step ${step}${diverged !== null ? `; ${diverged} differ between branches` : ''}`,
  cell: (i: number, offset: number, kind: string) => `chunk ${i} (offset ${offset}): ${kind}`,
  comparison: (left: number, right: number, branch: string, step: number) =>
    `Branch comparison uses each branch's latest snapshot (A at step ${left}, B at step ${right}); the change marker shows ${branch} step ${step}.`,
};
const es: typeof en = {
  none: 'Ningún snapshot seleccionado.',
  shared: 'igual en ambas ramas',
  diverged: 'difiere entre ramas',
  changed: (step: number) => `cambió en el paso ${step}`,
  unchanged: 'sin cambios',
  aria: (count: number, changed: number, step: number, diverged: number | null) =>
    `${count} chunks; ${changed} cambiaron en el paso ${step}${diverged !== null ? `; ${diverged} difieren entre ramas` : ''}`,
  cell: (i: number, offset: number, kind: string) => `chunk ${i} (offset ${offset}): ${kind}`,
  comparison: (left: number, right: number, branch: string, step: number) =>
    `La comparación entre ramas usa el último snapshot de cada una (paso ${left} en A, paso ${right} en B); la marca de cambio muestra ${branch} en el paso ${step}.`,
};
const COPY = { en, es };

const CELL_STYLE: Record<CellKind, string> = {
  unchanged: 'ci-cell ci-cell-unchanged bg-cell-unchanged',
  changed: 'ci-cell ci-cell-changed bg-cell-changed',
  shared: 'ci-cell ci-cell-shared bg-cell-shared',
  diverged: 'ci-cell ci-cell-diverged bg-cell-diverged',
  'diverged-changed': 'ci-cell ci-cell-diverged-changed bg-cell-diverged-changed',
};

/** One cell per 4 KiB chunk (Requirement 6.1), from snapshot manifests (6.3). */
export function Heatmap({ view, chunkSize }: { view: HeatmapView | null; chunkSize: number }) {
  const c = useCopy(COPY);
  if (!view) return <p className="text-sm text-faint">{c.none}</p>;
  const diverged = view.comparison?.diverged ?? null;
  const cells = classifyCells({ chunkCount: view.chunkCount, changed: view.changed, diverged });
  const counts = countKinds(cells);
  const { columns } = gridShape(view.chunkCount);
  const legend: Array<[CellKind, string, number]> = diverged
    ? [
        ['shared', c.shared, counts.shared],
        ['diverged', c.diverged, counts.diverged + counts['diverged-changed']],
        ['changed', c.changed(view.step), counts.changed + counts['diverged-changed']],
      ]
    : [
        ['changed', c.changed(view.step), counts.changed],
        ['unchanged', c.unchanged, counts.unchanged],
      ];
  return (
    <div id="heatmap">
      <div
        className="ci-cell-grid grid gap-px rounded-md bg-cell-grid p-1"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        role="img"
        aria-label={c.aria(view.chunkCount, view.changed.length, view.step, diverged ? diverged.length : null)}
      >
        {cells.map((kind, i) => (
          <div
            // Keyed by step so changed cells re-mount and flash once per step.
            key={kind === 'changed' || kind === 'diverged-changed' ? `${view.branch}:${view.step}:${i}` : i}
            data-kind={kind}
            className={`aspect-square ${CELL_STYLE[kind]} ${kind === 'diverged-changed' ? 'ring-1 ring-cell-mark' : ''} ${kind === 'changed' || kind === 'diverged-changed' ? 'cell-flash' : ''}`}
            title={c.cell(i, i * chunkSize, kind)}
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
          {c.comparison(view.comparison.leftStep, view.comparison.rightStep, view.branch, view.step)}
        </p>
      )}
    </div>
  );
}
