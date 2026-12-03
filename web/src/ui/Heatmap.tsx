import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { BranchId, HeatmapView } from '../runtime/api.js';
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
  previewTitle: (i: number, offset: number) => `Chunk ${i} · byte ${offset}`,
  loading: 'Reading this snapshot…',
  unavailable: 'Could not read this chunk.',
  nonzero: (count: number) => `${count} of 4,096 bytes are non-zero`,
  hex: 'First 32 bytes (hex)',
  ascii: 'Readable ASCII text in this chunk',
  noAscii: 'No readable ASCII text found.',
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
  previewTitle: (i: number, offset: number) => `Chunk ${i} · byte ${offset}`,
  loading: 'Leyendo este snapshot…',
  unavailable: 'No se pudo leer este bloque.',
  nonzero: (count: number) => `${count} de 4.096 bytes tienen un valor distinto de cero`,
  hex: 'Primeros 32 bytes (hex)',
  ascii: 'Texto ASCII legible en este bloque',
  noAscii: 'No se encontró texto ASCII legible.',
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

function printableRuns(bytes: Uint8Array): Array<{ offset: number; text: string }> {
  const runs: Array<{ offset: number; text: string }> = [];
  let start = -1;
  for (let i = 0; i <= bytes.length; i++) {
    const printable = i < bytes.length && bytes[i] >= 32 && bytes[i] <= 126;
    if (printable && start < 0) start = i;
    if (!printable && start >= 0) {
      const text = new TextDecoder().decode(bytes.subarray(start, i)).trim();
      if (text.length >= 4) runs.push({ offset: start, text: text.length > 160 ? `${text.slice(0, 160)}…` : text });
      start = -1;
    }
  }
  return runs.slice(0, 8);
}

/** One cell per 4 KiB chunk (Requirement 6.1), from snapshot manifests (6.3). */
export function Heatmap({ view, chunkSize, onReadChunk }: {
  view: HeatmapView | null;
  chunkSize: number;
  onReadChunk: (branch: BranchId, step: number, index: number) => Promise<Uint8Array | null>;
}) {
  const c = useCopy(COPY);
  const [previewState, setPreviewState] = useState<{ branch: BranchId; step: number; index: number; bytes: Uint8Array | null; loading: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestId = useRef(0);
  const gridRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => () => {
    requestId.current++;
    if (timer.current) clearTimeout(timer.current);
  }, [view?.branch, view?.step]);
  if (!view) return <p className="text-sm text-faint">{c.none}</p>;
  const { columns } = gridShape(view.chunkCount);
  const preview = previewState?.branch === view.branch && previewState.step === view.step ? previewState : null;
  const inspectCell = (index: number) => {
    requestId.current++;
    const currentRequest = requestId.current;
    if (timer.current) clearTimeout(timer.current);
    setPreviewState({ branch: view.branch, step: view.step, index, bytes: null, loading: true });
    timer.current = setTimeout(() => {
      void onReadChunk(view.branch, view.step, index).then(bytes => {
        if (requestId.current !== currentRequest) return;
        setPreviewState({ branch: view.branch, step: view.step, index, bytes, loading: false });
      });
    }, 80);
  };
  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    const focused = gridRef.current?.querySelector<HTMLElement>('[data-cell-index]:focus');
    const current = Number(focused?.dataset.cellIndex ?? 0);
    let next = current;
    if (event.key === 'ArrowLeft') next--;
    else if (event.key === 'ArrowRight') next++;
    else if (event.key === 'ArrowUp') next -= columns;
    else if (event.key === 'ArrowDown') next += columns;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = view.chunkCount - 1;
    else return;
    event.preventDefault();
    next = Math.max(0, Math.min(view.chunkCount - 1, next));
    gridRef.current?.querySelector<HTMLElement>(`[data-cell-index="${next}"]`)?.focus();
  };
  const diverged = view.comparison?.diverged ?? null;
  const cells = classifyCells({ chunkCount: view.chunkCount, changed: view.changed, diverged, filled: view.filled, previous: view.previous, edited: view.edited });
  const counts = countKinds(cells);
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
        ref={gridRef}
        className="ci-cell-grid grid gap-px rounded-md bg-cell-grid p-1"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        role="grid"
        tabIndex={0}
        onKeyDown={moveFocus}
        aria-rowcount={Math.ceil(view.chunkCount / columns)}
        aria-colcount={columns}
        aria-label={!view.previous && !diverged ? c.ariaNoPrevious(view.chunkCount, view.filled.length) : c.aria(view.chunkCount, view.changed.length, view.step, diverged ? diverged.length : null)}
      >
        {Array.from({ length: Math.ceil(view.chunkCount / columns) }, (_, row) => {
          const start = row * columns;
          return (
            <div key={row} role="row" aria-rowindex={row + 1} className="contents">
              {cells.slice(start, start + columns).map((kind, column) => {
                const i = start + column;
                return (
                  <div
                    // Keyed by step so changed cells re-mount and flash once per step.
                    key={kind === 'changed' || kind === 'diverged-changed' ? `${view.branch}:${view.step}:${i}` : i}
                    data-cell-index={i}
                    data-kind={kind}
                    role="gridcell"
                    aria-rowindex={row + 1}
                    aria-colindex={column + 1}
                    tabIndex={-1}
                    aria-label={c.cell(i, i * chunkSize, kind)}
                    aria-describedby={preview?.index === i ? 'memory-cell-preview' : undefined}
                    onMouseEnter={() => inspectCell(i)}
                    onFocus={() => inspectCell(i)}
                    className={`aspect-square ${CELL_STYLE[kind]} ${kind === 'diverged-changed' ? 'ring-1 ring-cell-mark' : ''} ${kind === 'changed' || kind === 'diverged-changed' ? 'cell-flash' : ''}`}
                  />
                );
              })}
            </div>
          );
        })}
      </div>
      {preview && (
        <div id="memory-cell-preview" role="tooltip" aria-live="polite" className="mt-2 space-y-1 rounded-md border border-line bg-inset/40 p-2 text-xs text-muted">
          <div className="font-semibold text-strong">{c.previewTitle(preview.index, preview.index * chunkSize)}</div>
          {preview.loading ? <div>{c.loading}</div> : preview.bytes ? (
            <>
              <div>{c.nonzero(preview.bytes.reduce((n, byte) => n + (byte === 0 ? 0 : 1), 0))}</div>
              <div className="break-all font-mono"><span className="font-sans">{c.hex}: </span>{Array.from(preview.bytes.slice(0, 32), byte => byte.toString(16).padStart(2, '0')).join(' ')}</div>
              <div className="font-sans">{c.ascii}:</div>
              {printableRuns(preview.bytes).length > 0
                ? <ul className="list-disc pl-5 font-mono">{printableRuns(preview.bytes).map(run => <li key={`${run.offset}:${run.text}`}>{run.offset}: {run.text}</li>)}</ul>
                : <div>{c.noAscii}</div>}
            </>
          ) : <div>{c.unavailable}</div>}
        </div>
      )}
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
