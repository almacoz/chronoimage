import { int } from './format.js';
import { CELL, COLS, miniGridMarks } from './miniGrid.js';
import { useCopy } from './i18n.js';
const en = {
  title: 'How it works',
  steps: [
    { name: 'Copy', label: '1' },
    { name: 'Keep', label: '2' },
    { name: 'Revive', label: '3' },
  ],
  copy: (pieces: string | null) =>
    `The agent lives in one box of memory (WebAssembly) and keeps nothing outside it. After every step we cut it into ${pieces ?? 'equal'} pieces (chunks) and take a fingerprint (SHA-256) of each one.`,
  keep: 'Just the pieces that changed are saved. Everything fits in one .chrono file: a verifiable copy (not signed).',
  revive: 'A new agent, the pieces pasted back, the fingerprints checked: the same agent, bit for bit.',
  measured: (pieces: string, changed: string, step: number) => `In this run: ${pieces} pieces; ${changed} changed in step ${step} (measured).`,
  drawing: 'Drawing: a box of memory is cut into a grid of pieces, each piece gets a fingerprint, the pieces that changed go into a file, and a new agent is rebuilt from that file.',
  changedKey: 'piece that changed in the last step',
  sameKey: 'piece that did not',
};
const es: typeof en = {
  title: 'Cómo funciona',
  steps: [
    { name: 'Copiar', label: '1' },
    { name: 'Guardar', label: '2' },
    { name: 'Revivir', label: '3' },
  ],
  copy: (pieces: string | null) =>
    `El agente vive en una sola caja de memoria (WebAssembly) y no guarda nada fuera. Después de cada paso la cortamos en ${pieces ?? 'trozos iguales,'} trozos (chunks) y le sacamos una huella (SHA-256) a cada uno.`,
  keep: 'Solo se guardan los trozos que cambiaron. Todo cabe en un archivo .chrono: una copia verificable (no firmada).',
  revive: 'Un agente nuevo, los trozos pegados de vuelta, las huellas comprobadas: el mismo agente, bit a bit.',
  measured: (pieces: string, changed: string, step: number) => `En esta ejecución: ${pieces} trozos; ${changed} cambiaron en el paso ${step} (medido).`,
  drawing: 'Dibujo: una caja de memoria se corta en una cuadrícula de trozos, cada trozo recibe una huella, los trozos que cambiaron van a un archivo y con ese archivo se reconstruye un agente nuevo.',
  changedKey: 'trozo que cambió en el último paso',
  sameKey: 'trozo que no cambió',
};
const COPY = { en, es };
function Grid({ x, y, marks }: { x: number; y: number; marks: boolean[] }) {
  return (
    <g>
      {marks.map((on, i) => (
        <rect
          key={i}
          x={x + (i % COLS) * CELL}
          y={y + Math.floor(i / COLS) * CELL}
          width={CELL - 1}
          height={CELL - 1}
          className={on ? 'fill-cell-changed stroke-title' : 'fill-cell-unchanged stroke-line-strong'}
          strokeWidth={on ? 0.8 : 0.4}
          data-mark={on ? 'changed' : 'same'}
        />
      ))}
    </g>
  );
}
const Arrow = ({ x }: { x: number }) => (
  <g className="stroke-muted" strokeWidth={1.5} fill="none" strokeLinecap="round" strokeLinejoin="round">
    <path d={`M${x} 35 H${x + 16}`} />
    <path d={`M${x + 11} 30 L${x + 16} 35 L${x + 11} 40`} />
  </g>
);
function Box({ x, filled }: { x: number; filled: boolean }) {
  return (
    <g>
      <rect x={x} y={15} width={40} height={40} rx={4} className="fill-panel stroke-line-strong" strokeWidth={1.5} />
      {filled && <rect x={x + 8} y={23} width={24} height={24} rx={2} className="fill-cell-unchanged" />}
    </g>
  );
}
function Prints({ x }: { x: number }) {
  return (
    <g className="fill-meter">
      {[34, 26, 38, 30, 36].map((w, i) => <rect key={i} x={x} y={14 + i * 9} width={w} height={5} rx={2} />)}
    </g>
  );
}
function FileIcon({ x }: { x: number }) {
  return (
    <g className="fill-panel stroke-line-strong" strokeWidth={1.5} strokeLinejoin="round">
      <path d={`M${x} 12 H${x + 26} L${x + 36} 22 V58 H${x} Z`} />
      <path d={`M${x + 26} 12 V22 H${x + 36}`} className="fill-none" />
      {[0, 1, 2].map(i => <rect key={i} x={x + 7} y={30 + i * 8} width={22} height={4} rx={1.5} className="fill-meter stroke-none" />)}
    </g>
  );
}
function Drawing({ kind, marks }: { kind: 'copy' | 'keep' | 'revive'; marks: boolean[] }) {
  const full = marks.map(() => false);
  return (
    <svg viewBox="0 0 270 70" preserveAspectRatio="xMinYMid meet" className="h-16 w-full max-w-xs" aria-hidden="true" focusable="false">
      {kind === 'copy' && (
        <>
          <Box x={6} filled={false} />
          <Arrow x={50} />
          <Grid x={74} y={15} marks={full} />
          <Arrow x={158} />
          <Prints x={184} />
        </>
      )}
      {kind === 'keep' && (
        <>
          <Grid x={10} y={15} marks={marks} />
          <Arrow x={96} />
          <FileIcon x={126} />
        </>
      )}
      {kind === 'revive' && (
        <>
          <FileIcon x={10} />
          <Arrow x={56} />
          <Grid x={84} y={15} marks={marks} />
          <Arrow x={172} />
          <Box x={200} filled />
        </>
      )}
    </svg>
  );
}
/**
 * "How it works" in three plain steps, under the header. The numbers come from the current run (the chunk count of the memory,
 * and the chunks that changed in the main branch's latest step); with no run state yet they are not shown, and the grid is not marked.
 */
export function HowItWorks({ chunkCount, changed, changedStep }: { chunkCount: number | null; changed: number[] | null; changedStep: number | null }) {
  const c = useCopy(COPY);
  const marks = miniGridMarks(chunkCount, changed);
  const pieces = chunkCount === null ? null : int(chunkCount);
  const texts = [c.copy(pieces), c.keep, c.revive];
  const kinds = ['copy', 'keep', 'revive'] as const;
  return (
    <section id="how-it-works" aria-labelledby="how-it-works-title" className="border-b border-line bg-panel">
      <div className="mx-auto max-w-7xl px-6 py-4">
        <h2 id="how-it-works-title" className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">{c.title}</h2>
        <ol className="grid gap-4 md:grid-cols-3">
          {c.steps.map((step, i) => (
            <li key={step.name} data-how-step={kinds[i]} className="space-y-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-strong">
                <span className="flex h-5 w-5 items-center justify-center rounded-pill bg-raised font-mono text-xs">{step.label}</span>
                {step.name}
              </div>
              <Drawing kind={kinds[i]} marks={marks} />
              <p className="text-sm text-body">{texts[i]}</p>
            </li>
          ))}
        </ol>
        {pieces !== null && changed !== null && changedStep !== null && changedStep > 0 && (
          <p id="how-measured" className="mt-3 text-xs text-muted">
            {c.measured(pieces, int(changed.length), changedStep)}
            <span className="ml-3 inline-flex items-center gap-1"><span className="inline-block h-3 w-3 rounded-sm bg-cell-changed ring-1 ring-title" aria-hidden="true" />{c.changedKey}</span>
            <span className="ml-3 inline-flex items-center gap-1"><span className="inline-block h-3 w-3 rounded-sm bg-cell-unchanged ring-1 ring-line-strong" aria-hidden="true" />{c.sameKey}</span>
          </p>
        )}
        <p className="sr-only">{c.drawing}</p>
      </div>
    </section>
  );
}
