import type { BranchView } from '../runtime/api.js';
import { TOTAL_STEPS } from './constants.js';
import { bytes, int, ms } from './format.js';
import { useCopy } from './i18n.js';

const en = {
  aria: 'Snapshots by step',
  finalStored: 'Final answer stored. ',
  stepTitle: (n: number, compute: string, capture: string, chunks: number) => `Step ${n}: compute ${compute}, capture ${capture}, ${chunks} chunks changed`,
  notRun: (n: number) => `Step ${n}: not run yet`,
  final: 'final',
  forkPoint: 'Fork point',
  crashPoint: 'Crash point',
  firstFull: 'first, full',
  newBytes: (size: string) => `${size} new`,
  ch: 'ch',
  legend: (chunk: string) => `Per step: guest compute time, chunks whose content changed since the previous snapshot, and those chunks × ${chunk} B. Step 1 has no previous snapshot, so it shows the non-zero bytes it stored. All measured in this browser.`,
  currentLegend: ' ● marks the current step of this branch.',
  current: 'Current step of this branch',
  notInImage: (last: number) => (last === 1 ? 'Step 1 is not in the image' : `Steps 1–${last} are not in the image`),
  fromImage: 'from the image',
};
const es: typeof en = {
  aria: 'Snapshots por paso',
  finalStored: 'Respuesta final guardada. ',
  stepTitle: (n: number, compute: string, capture: string, chunks: number) => `Paso ${n}: cómputo ${compute}, captura ${capture}, ${chunks} chunks cambiados`,
  notRun: (n: number) => `Paso ${n}: aún no se ejecuta`,
  final: 'final',
  forkPoint: 'Punto de bifurcación',
  crashPoint: 'Punto del fallo',
  firstFull: 'primero, completo',
  newBytes: (size: string) => `${size} nuevos`,
  ch: 'ch',
  legend: (chunk: string) => `Por paso: tiempo de cómputo del agente, chunks cuyo contenido cambió desde el snapshot anterior, y esos chunks × ${chunk} B. El paso 1 no tiene snapshot anterior, así que muestra los bytes no nulos que guardó. Todo medido en este navegador.`,
  currentLegend: ' ● marca el paso actual de esta rama.',
  current: 'Paso actual de esta rama',
  notInImage: (last: number) => (last === 1 ? 'El paso 1 no está en la imagen' : `Los pasos 1–${last} no están en la imagen`),
  fromImage: 'de la imagen',
};
const COPY = { en, es };

/** Steps 1..13 of a branch; each captured step is a snapshot and can be selected. */
export function Timeline({ branch, chunkSize, selected, forkStep, crashStep, importedStep, onSelect }: {
  branch: BranchView;
  chunkSize: number;
  selected: number | null;
  forkStep: number | null;
  crashStep: number | null;
  /** Step of the imported image this run resumed from; the steps before it are not in the image. */
  importedStep: number | null;
  onSelect: (step: number) => void;
}) {
  const c = useCopy(COPY);
  const byStep = new Map(branch.records.map(r => [r.step, r]));
  // The branch's current step: its latest snapshot (the selection is shown separately).
  const current = branch.snapshotSteps.at(-1) ?? null;
  const missing = importedStep !== null && importedStep > 1 ? importedStep - 1 : 0;
  return (
    <div>
      <ol className="grid grid-cols-[repeat(13,minmax(0,1fr))] gap-1.5" aria-label={c.aria}>
        {missing > 0 && (
          <li id="timeline-not-in-image" style={{ gridColumn: `span ${missing}` }}
            className="flex items-center justify-center rounded-md border border-dashed border-line px-2 py-2 text-center text-xs text-faint">
            {c.notInImage(missing)}
          </li>
        )}
        {Array.from({ length: TOTAL_STEPS }, (_, i) => i + 1).filter(step => step > missing).map(step => {
          const record = byStep.get(step);
          const captured = branch.snapshotSteps.includes(step);
          const isSelected = selected === step;
          return (
            <li key={step}>
              <button
                type="button"
                data-step={step}
                aria-current={current === step ? 'step' : undefined}
                disabled={!captured}
                onClick={() => onSelect(step)}
                className={`relative w-full rounded-md border px-1 py-2 text-left transition-colors disabled:cursor-default ${
                  isSelected ? 'ci-selected border-accent-400 bg-accent-950/60' : captured ? 'border-line-strong bg-raised/70 hover:border-line-hover' : 'border-line bg-panel/40'
                }`}
                title={(step === TOTAL_STEPS ? c.finalStored : '') + (record ? c.stepTitle(step, ms(record.computeMs), ms(record.capture.captureTimeMs), record.capture.dirtyChunkCount) : c.notRun(step))}
              >
                <div className="flex items-center justify-between">
                  <span className={`font-mono text-xs ${captured ? 'text-body' : 'text-ghost'}`}>{step === TOTAL_STEPS ? c.final : step}</span>
                  {forkStep === step && <span className="text-[10px] text-accent-300" title={c.forkPoint}>⑂</span>}
                  {crashStep === step && <span className="text-[10px] text-danger-300" title={c.crashPoint}>✕</span>}
                  {current === step && <span className="text-[10px] text-ok-300" title={c.current} data-current>●</span>}
                </div>
                <div className="mt-1 font-mono text-[10px] leading-tight text-muted">
                  {record ? (
                    record.capture.mode === 'full' && record.step === 1 ? (
                      <>{ms(record.computeMs, 0)}<br />{c.firstFull}<br />{c.newBytes(bytes(record.capture.newPayloadBytes))}</>
                    ) : (
                      <>{ms(record.computeMs, 0)}<br />{int(record.capture.dirtyChunkCount)} {c.ch}<br />{bytes(record.capture.dirtyChunkCount * chunkSize)}</>
                    )
                  ) : captured && importedStep === step ? <>{c.fromImage}<br />&nbsp;<br />&nbsp;</> : <>&nbsp;<br />&nbsp;<br />&nbsp;</>}
                </div>
              </button>
            </li>
          );
        })}
      </ol>
      <p className="mt-2 text-xs text-faint">{c.legend(int(chunkSize))}{c.currentLegend}</p>
    </div>
  );
}
