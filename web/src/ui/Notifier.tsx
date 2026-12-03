import type { AppState } from '../runtime/api.js';
import { bytes, int } from './format.js';
import { useCopy } from './i18n.js';
import { Button } from './Panel.js';

const en = {
  title: (n: number) => `Agent instance discarded at step ${n}`,
  notifier: 'notifier',
  crashed: (chunks: string, size: string, snapshots: number, answers: string) =>
    `The live guest instance and its memory are gone. Surviving storage: chunk store with ${chunks} chunks (${size}), ${snapshots} snapshots, effect log with ${answers} answers. All of it lives in this tab; after a reload only the main branch's latest step survives (autosaved in this browser).`,
  proceedTitle: 'Restore snapshot into a fresh instance and continue',
  proceed: (n: number) => `Proceed: restore snapshot ${n}`,
  inspect: (n: number) => `Inspect snapshot ${n}`,
  abandon: 'Abandon: new run',
};
const es: typeof en = {
  title: (n: number) => `Instancia del agente descartada en el paso ${n}`,
  notifier: 'notifier',
  crashed: (chunks: string, size: string, snapshots: number, answers: string) =>
    `La instancia viva del agente y su memoria ya no existen. Lo que sobrevive: almacén de chunks con ${chunks} chunks (${size}), ${snapshots} snapshots y registro de efectos con ${answers} respuestas. Todo vive en esta pestaña; tras recargar solo sobrevive el último paso de la rama principal (autoguardado en este navegador).`,
  proceedTitle: 'Restaurar el snapshot en una instancia nueva y continuar',
  proceed: (n: number) => `Proceed: restaurar el snapshot ${n}`,
  inspect: (n: number) => `Inspeccionar el snapshot ${n}`,
  abandon: 'Abandonar: nueva ejecución',
};
const COPY = { en, es };

/**
 * Crash notifier, after the Smalltalk-80 notifier: what happened, what
 * survived, and the ways on (Proceed restores, Inspect opens the snapshot,
 * Abandon starts over). A panel, not a window.
 */
export function Notifier({ state, busy, onProceed, onInspect, onAbandon }: {
  state: AppState;
  busy: boolean;
  onProceed: () => void;
  onInspect: () => void;
  onAbandon: () => void;
}) {
  const c = useCopy(COPY);
  if (!state.crash) return null;
  const main = state.branches[0];
  return (
    <div id="notifier" role="alertdialog" aria-labelledby="notifier-title" className="ci-panel ci-tone-danger ci-notifier overflow-hidden rounded-lg border border-danger-500/50 bg-danger-950/30">
      <div className="ci-titlebar ci-titlebar-danger flex items-center justify-between bg-danger-900/40 px-4 py-2">
        <h3 id="notifier-title" className="text-sm font-semibold text-danger-100">{c.title(state.crash.step)}</h3>
        <span className="font-mono text-xs text-danger-300">{c.notifier}</span>
      </div>
      <div className="space-y-3 px-4 py-3 text-sm text-body">
        <p id="crashed">{c.crashed(int(state.store.chunks), bytes(state.store.bytes), main.snapshotSteps.length, int(main.effectLogLength))}</p>
        <div className="flex flex-wrap gap-2">
          <Button id="resume" variant="primary" disabled={busy} onClick={onProceed} title={c.proceedTitle}>{c.proceed(state.crash.step)}</Button>
          <Button id="inspect-crash" disabled={busy} onClick={onInspect}>{c.inspect(state.crash.step)}</Button>
          <Button id="abandon" disabled={busy} onClick={onAbandon}>{c.abandon}</Button>
        </div>
      </div>
    </div>
  );
}
