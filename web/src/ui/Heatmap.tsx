import type { HeatmapView } from '../runtime/api.js';
import { int } from './format.js';
import { classifyCells, countKinds, gridShape, type CellKind } from './heatmapCells.js';
import { useCopy } from './i18n.js';

const en = {
  none: 'No snapshot selected.',
  shared: 'same in both branches',
  diverged: 'differs between branches',
  changed: (step: number) => `changed in step ${step}`,
  unchanged: 'same as the previous step',
  empty: 'empty (zeros)',
  data: 'with data',
  edited: 'changed by your edit',
  noPrevious: 'First copy of this session: there is no earlier step to compare. Cells with data are painted; the rest are empty (zeros).',
  aria: (count: number, changed: number, step: number, diverged: number | null) =>
    `${count} chunks; ${changed} changed in step ${step}${diverged !== null ? `; ${diverged} differ between branches` : ''}`,
  ariaNoPrevious: (count: number, filled: number) => `${count} chunks; ${filled} with data, the rest empty; no earlier step to compare`,
  cell: (i: number, offset: number, kind: string) => `chunk ${i} (offset ${offset}): ${kind}`,
  comparison: (left: number, right: number, branch: string, step: number) =>
    `Branch comparison uses each branch's latest snapshot (A at step ${left}, B at step ${right}); the change marker shows ${branch} step ${step}.`,
};
const es: typeof en = {
  none: 'Ningún snapshot seleccionado.',
  shared: 'igual en ambas ramas',
  diverged: 'difiere entre ramas',
  changed: (step: number) => `cambió en el paso ${step}`,
  unchanged: 'igual que el paso anterior',
  empty: 'vacío (ceros)',
  data: 'con datos',
  edited: 'cambiado por tu edición',
  noPrevious: 'Primera copia de esta sesión: no hay paso anterior para comparar. Se pintan las celdas con datos; el resto está vacío (ceros).',
  aria: (count: number, changed: number, step: number, diverged: number | null) =>
    `${count} chunks; ${changed} cambiaron en el paso ${step}${diverged !== null ? `; ${diverged} difieren entre ramas` : ''}`,
  ariaNoPrevious: (count: number, filled: number) => `${count} chunks; ${filled} con datos, el resto vacío; no hay paso anterior para comparar`,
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
  empty: 'ci-cell ci-cell-empty bg-cell-empty',
  data: 'ci-cell ci-cell-unchanged bg-cell-unchanged',
  edited: 'ci-cell ci-cell-edited bg-cell-edited',
};

/** One cell per 4 KiB chunk (Requirement 6.1), from snapshot manifests (6.3). */
export function Heatmap({ view, chunkSize }: { view: HeatmapView | null; chunkSize: number }) {
  const c = useCopy(COPY);
  if (!view) return <p className="text-sm text-faint">{c.none}</p>;
  const diverged = view.comparison?.diverged ?? null;
  const cells = classifyCells({ chunkCount: view.chunkCount, changed: view.changed, diverged, filled: view.filled, previous: view.previous, edited: view.edited });
  const counts = countKinds(cells);
  const { columns } = gridShape(view.chunkCount);
  const legend: Array<[CellKind, string, number]> = diverged
    ? [
        ['shared', c.shared, counts.shared],
        ['diverged', c.diverged, counts.diverged + counts['diverged-changed']],
        ['changed', c.changed(view.step), counts.changed + counts['diverged-changed']],
      ]
    : view.previous
      ? [
          ['changed', c.changed(view.step), counts.changed],
          ['unchanged', c.unchanged, counts.unchanged],
          ['empty', c.empty, counts.empty],
        ]
      : [
          ['data', c.data, counts.data],
          ['empty', c.empty, counts.empty],
        ];
  if (counts.edited > 0) legend.push(['edited', c.edited, counts.edited]);
  return (
    <div id="heatmap">
      <div
        className="ci-cell-grid grid gap-px rounded-md bg-cell-grid p-1"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        role="img"
        aria-label={!view.previous && !diverged ? c.ariaNoPrevious(view.chunkCount, view.filled.length) : c.aria(view.chunkCount, view.changed.length, view.step, diverged ? diverged.length : null)}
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
      {!view.previous && !diverged && <p id="heatmap-no-previous" className="mt-2 text-xs text-faint">{c.noPrevious}</p>}
      {view.comparison && (
        <p className="mt-2 text-xs text-faint">
          {c.comparison(view.comparison.leftStep, view.comparison.rightStep, view.branch, view.step)}
        </p>
      )}
    </div>
  );
}
