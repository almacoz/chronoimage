import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { BranchId, HeatmapView } from '../runtime/api.js';
import { chooseWindow, loadCell, questionIn, structuresIn, type Structure, type TextRun, type WindowReason } from './cellCard.js';
import { int } from './format.js';
import { classifyCells, countKinds, gridShape, type CellKind } from './heatmapCells.js';
import { useCopy } from './i18n.js';
// Numbers in this component reach the copy already written with the page's one number format (`int`: English separator, in both languages).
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
  aria: (count: string, changed: string, step: number, diverged: string | null) =>
    `${count} chunks; ${changed} changed in step ${step}${diverged !== null ? `; ${diverged} differ between branches` : ''}`,
  ariaNoPrevious: (count: string, filled: string) => `${count} chunks; ${filled} with data, the rest empty; no earlier step to compare`,
  cell: (i: string, offset: string, kind: string) => `Chunk ${i}, byte ${offset}: ${kind}`,
  previewTitle: (i: string, offset: string) => `Chunk ${i} · byte ${offset}`,
  loading: 'Reading this snapshot…',
  unavailable: 'Could not read this chunk.',
  nonzero: (count: string, size: string) => `${count} of ${size} bytes are non-zero`,
  window: (length: string, from: string, to: string, memFrom: string, memTo: string, why: string) =>
    `${length} bytes in hex: bytes ${from} to ${to} of this chunk (memory bytes ${memFrom} to ${memTo})${why}:`,
  why: { edit: ', around your edit', text: ', around the first readable text', change: ', around the first byte that changed in this step', start: '' } satisfies Record<WindowReason, string>,
  ascii: 'Readable ASCII text in this chunk',
  noAscii: 'No readable ASCII text found.',
  runAt: (offset: string, text: string) => `${offset}: ${text}`,
  terms: (first: string, last: string) => `A table of words (the term table) lives here: rows (slots) ${first} to ${last}.`,
  rowStarts: (row: string) => `Row ${row} starts in the previous chunk.`,
  rowEnds: (row: string) => `Row ${row} continues in the next chunk.`,
  state: (from: string, to: string) => `The agent's state block lives here (its step, vocabulary size, ranked terms and counters): bytes ${from} to ${to} of this chunk.`,
  config: (from: string, to: string) => `The agent's config block lives here (its strategy and work factor): bytes ${from} to ${to} of this chunk.`,
  io: (from: string, to: string) => `The agent's input/output buffer lives here: the question the agent sends to the AI and its answer: bytes ${from} to ${to} of this chunk.`,
  question: 'The question the agent wrote at the end of this step:',
  startsBefore: ' It starts in the previous chunk.',
  endsAfter: ' It continues in the next chunk.',
  noStructure: 'No known structure.',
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
  aria: (count: string, changed: string, step: number, diverged: string | null) =>
    `${count} trozos (chunks); ${changed} cambiaron en el paso ${step}${diverged !== null ? `; ${diverged} difieren entre ramas` : ''}`,
  ariaNoPrevious: (count: string, filled: string) => `${count} trozos (chunks); ${filled} con datos, el resto vacío; no hay paso anterior para comparar`,
  cell: (i: string, offset: string, kind: string) => `Trozo (chunk) ${i}, byte ${offset}: ${kind}`,
  previewTitle: (i: string, offset: string) => `Trozo (chunk) ${i} · byte ${offset}`,
  loading: 'Leyendo este snapshot…',
  unavailable: 'No se pudo leer este trozo (chunk).',
  nonzero: (count: string, size: string) => `${count} de ${size} bytes tienen un valor distinto de cero`,
  window: (length: string, from: string, to: string, memFrom: string, memTo: string, why: string) =>
    `${length} bytes en hex: bytes ${from} a ${to} de este trozo (bytes ${memFrom} a ${memTo} de la memoria)${why}:`,
  why: { edit: ', alrededor de tu edición', text: ', alrededor del primer texto legible', change: ', alrededor del primer byte que cambió en este paso', start: '' },
  ascii: 'Texto ASCII legible en este trozo',
  noAscii: 'No se encontró texto ASCII legible.',
  runAt: (offset: string, text: string) => `${offset}: ${text}`,
  terms: (first: string, last: string) => `Aquí vive una tabla de palabras (la tabla de términos): filas (slots) ${first} a ${last}.`,
  rowStarts: (row: string) => `La fila ${row} empieza en el trozo anterior.`,
  rowEnds: (row: string) => `La fila ${row} sigue en el trozo siguiente.`,
  state: (from: string, to: string) => `Aquí vive el bloque de estado (state block) del agente (su paso, el tamaño del vocabulario, los términos del ranking y sus contadores): bytes ${from} a ${to} de este trozo.`,
  config: (from: string, to: string) => `Aquí vive el bloque de configuración (config block) del agente (su estrategia y su work factor): bytes ${from} a ${to} de este trozo.`,
  io: (from: string, to: string) => `Aquí vive el búfer de entrada y salida (I/O buffer) del agente: la pregunta que el agente envía a la IA y su respuesta: bytes ${from} a ${to} de este trozo.`,
  question: 'La pregunta que el agente escribió al terminar este paso:',
  startsBefore: ' Empieza en el trozo anterior.',
  endsAfter: ' Sigue en el trozo siguiente.',
  noStructure: 'Sin estructura conocida.',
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
/** A cell whose chunk differs from the previous step's, so the previous step's bytes can show where. */
const CHANGED_KINDS: ReadonlySet<CellKind> = new Set(['changed', 'diverged-changed', 'edited']);
interface Preview {
  branch: BranchId;
  step: number;
  index: number;
  loading: boolean;
  bytes: Uint8Array | null;
  runs: TextRun[];
  /** First byte that changed against the previous step, read only when the chunk has no readable text. */
  change: number | null;
  /** Position inside the chunk of a field edited live at this step, or null. */
  focus?: number | null;
}
/** One cell per 4 KiB chunk (Requirement 6.1), from snapshot manifests (6.3). */
export function Heatmap({ view, chunkSize, onReadChunk }: {
  view: HeatmapView | null;
  chunkSize: number;
  onReadChunk: (branch: BranchId, step: number, index: number) => Promise<Uint8Array | null>;
}) {
  const c = useCopy(COPY);
  const fmt = (value: number): string => int(value);
  const [previewState, setPreviewState] = useState<Preview | null>(null);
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
  const diverged = view.comparison?.diverged ?? null;
  const cells = classifyCells({ chunkCount: view.chunkCount, changed: view.changed, diverged, filled: view.filled, previous: view.previous, edited: view.edited });
  const inspectCell = (index: number) => {
    requestId.current++;
    const currentRequest = requestId.current;
    if (timer.current) clearTimeout(timer.current);
    const hitByte = (view.editedBytes ?? []).find(byte => Math.floor(byte / chunkSize) === index);
    const focus = hitByte === undefined ? null : hitByte - index * chunkSize;
    setPreviewState({ branch: view.branch, step: view.step, index, loading: true, bytes: null, runs: [], change: null, focus });
    timer.current = setTimeout(() => {
      // Without readable text the 32 bytes go where the chunk changed in this step, which needs the previous step's bytes.
      const canCompare = view.previous && CHANGED_KINDS.has(cells[index]);
      void loadCell(atStep => onReadChunk(view.branch, atStep, index), view.step, canCompare, () => requestId.current === currentRequest, focus).then(loaded => {
        if (loaded) setPreviewState({ branch: view.branch, step: view.step, index, loading: false, ...loaded, focus });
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
  const counts = countKinds(cells);
  const kindText = (kind: CellKind): string => {
    switch (kind) {
      case 'changed': return c.changed(view.step);
      case 'diverged-changed': return `${c.diverged}; ${c.changed(view.step)}`;
      case 'unchanged': return c.unchanged;
      case 'shared': return c.shared;
      case 'diverged': return c.diverged;
      case 'empty': return c.empty;
      case 'data': return c.data;
      case 'edited': return c.edited;
    }
  };
  const structureText = (structure: Structure): string => {
    const where = (suffix: string) => `${suffix}${structure.startsBefore ? c.startsBefore : ''}${structure.endsAfter ? c.endsAfter : ''}`;
    if (structure.kind === 'terms' && structure.rows) {
      const { first, last, firstStartsBefore, lastEndsAfter } = structure.rows;
      return `${c.terms(fmt(first), fmt(last))}${firstStartsBefore ? ` ${c.rowStarts(fmt(first))}` : ''}${lastEndsAfter ? ` ${c.rowEnds(fmt(last))}` : ''}`;
    }
    const [from, to] = [fmt(structure.from), fmt(structure.to)];
    return structure.kind === 'state' ? where(c.state(from, to)) : structure.kind === 'io' ? where(c.io(from, to)) : where(c.config(from, to));
  };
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
  const card = preview && !preview.loading && preview.bytes
    ? (() => {
        const bytes = preview.bytes;
        const span = chooseWindow(bytes.length, preview.runs[0]?.offset ?? null, preview.change, preview.focus ?? null);
        const base = preview.index * chunkSize;
        const last = span.start + span.length - 1;
        const shown = bytes.subarray(span.start, span.start + span.length);
        return {
          nonzero: c.nonzero(fmt(bytes.reduce((n, byte) => n + (byte === 0 ? 0 : 1), 0)), fmt(bytes.length)),
          structures: structuresIn(preview.index, chunkSize, view.layout).map(structureText),
          question: questionIn(preview.index, chunkSize, view.layout, bytes),
          windowLabel: c.window(fmt(span.length), fmt(span.start), fmt(last), fmt(base + span.start), fmt(base + last), c.why[span.reason]),
          hex: Array.from(shown, byte => byte.toString(16).padStart(2, '0')).join(' '),
        };
      })()
    : null;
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
        aria-label={!view.previous && !diverged ? c.ariaNoPrevious(fmt(view.chunkCount), fmt(view.filled.length)) : c.aria(fmt(view.chunkCount), fmt(view.changed.length), view.step, diverged ? fmt(diverged.length) : null)}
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
                    aria-label={c.cell(fmt(i), fmt(i * chunkSize), kindText(kind))}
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
          <div className="font-semibold text-strong">{c.previewTitle(fmt(preview.index), fmt(preview.index * chunkSize))}</div>
          {preview.loading ? <div>{c.loading}</div> : card ? (
            <>
              <div>{card.nonzero}</div>
              {card.structures.length > 0
                ? card.structures.map(text => <div key={text} data-card-structure>{text}</div>)
                : <div data-card-structure>{c.noStructure}</div>}
              {card.question && (
                <div id="memory-cell-question"><span>{c.question}</span> <span className="font-mono break-words text-body">{card.question}</span></div>
              )}
              <div className="break-all font-mono"><span className="font-sans">{card.windowLabel} </span>{card.hex}</div>
              <div className="font-sans">{c.ascii}:</div>
              {preview.runs.length > 0
                ? <ul className="list-disc pl-5 font-mono">{preview.runs.map(run => <li key={`${run.offset}:${run.text}`}>{preview.focus != null && preview.focus >= run.offset && preview.focus < run.offset + run.text.length ? '◆ ' : ''}{c.runAt(fmt(run.offset), run.text)}</li>)}</ul>
                : <div>{c.noAscii}</div>}
            </>
          ) : <div>{c.unavailable}</div>}
        </div>
      )}
      <ul className="mt-3 flex flex-wrap gap-4 text-xs text-muted">
        {legend.map(([kind, text, count]) => (
          <li key={kind} className="flex items-center gap-1.5">
            <span className={`inline-block h-3 w-3 rounded-sm ${CELL_STYLE[kind]}`} />
            {text}: <span className="font-mono text-body">{fmt(count)}</span>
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
