import type { AutosaveMeta, AutosaveView } from '../runtime/autosave.js';
import { bytes, ms } from './format.js';
import { runtimeText, useCopy, useLang } from './i18n.js';
import { Button, Notice } from './Panel.js';

const en = {
  stripLabel: 'Autosave',
  scope: "The main branch's latest step is autosaved in this browser. Earlier snapshots, forks, the Transcript and race results are not.",
  nothingYet: 'nothing saved yet',
  afterResume: 'The next step will be saved automatically.',
  saving: 'saving…',
  saved: (step: number, time: string, size: string) => `saved step ${step} at ${time} · ${size}`,
  times: (exportMs: string, writeMs: string) => ` · export ${exportMs} + write ${writeMs} (measured)`,
  resumed: (step: number, verify: string, restore: string) => `Resumed step ${step}: verified in ${verify}, restored in ${restore} (measured).`,
  problem: (name: string, message: string) => `Last save failed (${name}: ${message}). The run is not affected; it tries again after the next step.`,
  paused: { import: 'paused while an image is imported', restore: 'paused while the run is restored', consent: 'paused until a file\'s module is confirmed or cancelled', notice: 'paused until you choose below' } as Record<string, string>,
  clear: 'Clear saved state',
  clearTitle: 'Delete the autosaved run from this browser',
  unavailable: (reason: string) => `Autosave unavailable: ${reason}. Everything else works; save an image to keep your run.`,
  pendingTitle: 'A saved run was found in this browser',
  pendingLine: (step: number, time: string, size: string, wf: number, label: string) => `Step ${step} · saved ${time} · ${size} · work factor ${wf} · ${label}`,
  replaces: 'Resuming replaces the run currently in memory. Nothing is resumed unless you press Resume.',
  pausedNote: 'Autosave is paused until you choose, so the saved run is not overwritten.',
  waiting: 'This saved run carries its own agent module. Confirm or cancel it in the notice above.',
  resume: 'Resume',
  discard: 'Discard',
  corruptTitle: 'The saved run cannot be resumed',
  corruptBody: (name: string, message: string) => `${name}: ${message}. The run in memory was not changed.`,
  corruptNote: 'Autosave is paused until you discard it.',
  recorded: 'Recorded',
  live: 'Live',
};
const es: typeof en = {
  stripLabel: 'Autoguardado',
  scope: 'El último paso de la rama principal se autoguarda en este navegador. Los snapshots anteriores, las bifurcaciones, el Transcript y los resultados de la carrera no.',
  nothingYet: 'aún no hay nada guardado',
  afterResume: 'El próximo paso se guardará solo.',
  saving: 'guardando…',
  saved: (step: number, time: string, size: string) => `guardado el paso ${step} a las ${time} · ${size}`,
  times: (exportMs: string, writeMs: string) => ` · exportar ${exportMs} + escribir ${writeMs} (medido)`,
  resumed: (step: number, verify: string, restore: string) => `Reanudado el paso ${step}: verificado en ${verify}, restaurado en ${restore} (medido).`,
  problem: (name: string, message: string) => `Falló el último guardado (${name}: ${message}). La ejecución no se ve afectada; vuelve a intentarlo tras el siguiente paso.`,
  paused: { import: 'en pausa mientras se importa una imagen', restore: 'en pausa mientras se restaura la ejecución', consent: 'en pausa hasta confirmar o cancelar el módulo de un archivo', notice: 'en pausa hasta que elijas abajo' },
  clear: 'Borrar el estado guardado',
  clearTitle: 'Borrar de este navegador la ejecución autoguardada',
  unavailable: (reason: string) => `Autoguardado no disponible: ${reason}. Todo lo demás funciona; guarda una imagen para conservar tu ejecución.`,
  pendingTitle: 'Se encontró una ejecución guardada en este navegador',
  pendingLine: (step: number, time: string, size: string, wf: number, label: string) => `Paso ${step} · guardado ${time} · ${size} · work factor ${wf} · ${label}`,
  replaces: 'Reanudar reemplaza la ejecución que hay ahora en memoria. No se reanuda nada si no pulsas Reanudar.',
  pausedNote: 'El autoguardado está en pausa hasta que elijas, para no sobrescribir la ejecución guardada.',
  waiting: 'Esta ejecución guardada trae su propio módulo del agente. Confírmalo o cancélalo en el aviso de arriba.',
  resume: 'Reanudar',
  discard: 'Descartar',
  corruptTitle: 'No se puede reanudar la ejecución guardada',
  corruptBody: (name: string, message: string) => `${name}: ${message}. La ejecución en memoria no cambió.`,
  corruptNote: 'El autoguardado está en pausa hasta que la descartes.',
  recorded: 'Grabado',
  live: 'En vivo',
};
const COPY = { en, es };

const stamp = (iso: string) => new Date(iso).toLocaleString();
const clock = (iso: string) => new Date(iso).toLocaleTimeString();

/**

 * What is autosaved, what the last save cost (measured), and "Clear saved state"; in the simple view only once something was saved or resumed, and without
 * the paragraph about its scope (the footer's limits say it). A saved run found at load, or one that cannot be
 * resumed, gets a notice with Resume / Discard instead, and saving waits.
 */
export function AutosaveBar({ autosave, simple = false, waitingForModule, busy, onResume, onClear }: {
  autosave: AutosaveView;
  /** The simple view: the strip appears only once there is something to say (a first save, a resume, a failure), in one line. */
  simple?: boolean;
  /** A saved run's module is waiting for the user's consent (the notice above): Resume would only repeat it. */
  waitingForModule: boolean;
  busy: boolean;
  onResume: () => void;
  onClear: () => void;
}) {
  const c = useCopy(COPY);
  const lang = useLang();
  const { status } = autosave;
  if (status.kind === 'off') return null;

  if (status.kind === 'pending') {
    const m: AutosaveMeta = status.meta;
    return (
      <Notice id="autosave-notice">
        <div className="space-y-2">
          <div className="font-semibold text-strong">{c.pendingTitle}</div>
          <div id="autosave-notice-meta" className="font-mono text-xs">{c.pendingLine(m.step, stamp(m.savedAt), bytes(m.imageBytes), m.workFactor, m.runLabel === 'live' ? c.live : c.recorded)}</div>
          <p className="text-xs">{c.replaces}</p>
          <p className="text-xs">{c.pausedNote}</p>
          {waitingForModule && <p id="autosave-waiting" className="text-xs font-semibold text-strong">{c.waiting}</p>}
          <div className="flex flex-wrap gap-2">
            <Button id="autosave-resume" variant="primary" disabled={busy || waitingForModule} onClick={onResume}>{c.resume}</Button>
            <Button id="autosave-discard" disabled={busy} onClick={onClear}>{c.discard}</Button>
          </div>
        </div>
      </Notice>
    );
  }

  if (status.kind === 'corrupt') {
    return (
      <Notice id="autosave-notice" tone="warn">
        <div className="space-y-2">
          <div className="font-semibold text-strong">{c.corruptTitle}</div>
          <p id="autosave-corrupt" className="text-xs">{c.corruptBody(status.name, runtimeText(lang, status.message))}</p>
          <p className="text-xs">{c.corruptNote}</p>
          <div className="flex flex-wrap gap-2">
            <Button id="autosave-discard" variant="primary" disabled={busy} onClick={onClear}>{c.discard}</Button>
          </div>
        </div>
      </Notice>
    );
  }

  if (status.kind === 'unavailable') {
    return <p id="autosave-unavailable" role="status" className="ci-panel rounded-md border border-line bg-panel px-3 py-2 text-xs text-muted">{c.unavailable(runtimeText(lang, status.reason))}</p>;
  }

  const { last, saving, lastError, resumed, pausedBy } = autosave;
  if (simple && !last && !resumed && !lastError) return null; // nothing saved yet: nothing to say here
  return (
    <div id="autosave-strip" className="ci-panel flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-line bg-panel px-3 py-2 text-xs text-muted">
      <span className="font-semibold text-strong">{c.stripLabel}</span>
      <span id="autosave-status" className="font-mono">
        {saving ? c.saving : last ? `${c.saved(last.step, clock(last.savedAt), bytes(last.imageBytes))}${c.times(ms(last.exportMs), ms(last.writeMs))}` : resumed ? c.afterResume : c.nothingYet}
        {pausedBy && ` · ${c.paused[pausedBy]}`}
      </span>
      {resumed && <span id="autosave-resumed" className="font-mono">{c.resumed(resumed.step, ms(resumed.verifyMs), ms(resumed.restoreMs))}</span>}
      {lastError && <span id="autosave-problem" className="text-warn-300">{c.problem(lastError.name, runtimeText(lang, lastError.message))}</span>}
      {!simple && <span id="autosave-scope" className="basis-full text-faint">{c.scope}</span>}
      <Button id="autosave-clear" disabled={busy || !autosave.hasSlot} onClick={onClear} title={c.clearTitle}>{c.clear}</Button>
    </div>
  );
}
