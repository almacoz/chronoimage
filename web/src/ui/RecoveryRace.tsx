import { useState } from 'react';
import type { AppState } from '../runtime/api.js';
import type { RaceResult, RaceSummary, RecoveryStrategy } from '../runtime/race.js';
import { DEFAULT_CRASH_STEP, TOTAL_STEPS } from './constants.js';
import { int, ms, NA, range, usd } from './format.js';
import { Help } from './Help.js';
import type { HelpTerm } from './helpText.js';
import { runtimeText, useCopy, useLang } from './i18n.js';
import { Button, Stat } from './Panel.js';
import { raceHeadline } from './raceHeadline.js';

const HELP_TERM: Record<RecoveryStrategy, HelpTerm> = { cold: 'cold', replay: 'replay', restore: 'restore' };

const en = {
  names: {
    cold: { title: 'Start from zero', what: 'Redoes the steps. In real life it asks the AI everything again; here the answers this run already got are served instantly.' },
    replay: { title: 'Replay with the saved answers', what: 'Log replay, the method durable-execution tools use: it does not pay the AI, but it recomputes every step.' },
    restore: { title: 'Paste the copy', what: 'ChronoImage: repeats nothing. A new agent gets the saved pieces (chunks) written back and is checked by their fingerprints.' },
  } as Record<RecoveryStrategy, { title: string; what: string }>,
  raceBlocked: 'Race all three is not available for this run',
  crashAt: 'Crash at step',
  crashTitleRun: 'Run to this step, then discard the live guest instance',
  crashTitle: 'Discard the live guest instance; the recoveries target the state at this step',
  crashRun: (n: number) => `Run to ${n} and crash`,
  crash: (n: number) => `Crash, recover step ${n}`,
  repetitions: 'Repetitions',
  race: 'Race all three',
  racing: (done: number, total: number) => `Racing… ${done}/${total} runs`,
  previewAria: 'The three recoveries',
  stale: (step: number) => `Previous measurement (crash at step ${step}). The run has moved on since; crash again to measure the current state.`,
  intro: (step: number, cursor: number, n: number) =>
    `Recovering the state at step ${step} (${cursor} answers before it). n = ${n} per strategy, one warm-up pass discarded, order rotated each pass. Times measured with performance.now() in this browser's Worker.`,
  conclusion: {
    same: (replay: string, restore: string) => `All three reach the same state (equal fingerprints). Replaying takes ${replay}; pasting the copy takes ${restore}.`,
    notSame: (replay: string, restore: string) => `The three methods do not all reach the same state (see the table). Replaying took ${replay}; pasting the copy took ${restore}.`,
    cold: (wait: string, cost: string | null) => ` Starting from zero would also wait ${wait} for the AI${cost ? ` and cost ${cost}` : ''} (derived from the recorded answers).`,
  },
  head: { strategy: 'strategy', median: 'median', range: 'range', compute: 'guest compute (median)', hash: 'state hash' },
  stopped: (k: number, n: number) => `stopped ${k}/${n}`,
  match: (k: number, n: number) => `${k}/${n} match`,
  edited: (steps: string) =>
    `This run was edited live at step ${steps}. Only its snapshots hold the edit: starting from zero and replaying with the saved answers rebuild the run from the beginning and its log, without it. Where the edit changed a question they stop; otherwise their memory ends up different. Pasting the copy brings the edited state back.`,
  derivedTitle: 'Starting from zero for real would also re-spend (derived from recorded values)',
  wait: 'LLM wait (sum of recorded latency)',
  input: 'input tokens (recorded usage)',
  output: 'output tokens (recorded usage)',
  cost: 'cost (sum of reported cost)',
  answersBefore: (n: number, step: number) => `${n} answers before step ${step}`,
  withoutUsage: (n: number) => `; ${n} without reported usage, so tokens show ${NA}`,
  withoutCost: (n: number) => `; ${n} without reported cost, so cost shows ${NA}`,
  derivedEnd: ' Replaying with the saved answers and pasting the copy re-spend none of it. The measured time of starting from zero above excludes these waits.',
};
const es: typeof en = {
  names: {
    cold: { title: 'Empezar de cero', what: 'Rehace los pasos. En la vida real vuelve a preguntarle todo a la IA; aquí se sirven al instante las respuestas que esta ejecución ya obtuvo.' },
    replay: { title: 'Repetir con las respuestas guardadas', what: 'Repetición del registro, el método de la ejecución durable: no paga la IA, pero recalcula todos los pasos.' },
    restore: { title: 'Pegar la copia', what: 'ChronoImage: no repite nada. Un agente nuevo recibe de vuelta los trozos (chunks) guardados y se comprueba con sus huellas.' },
  },
  raceBlocked: 'Competir las tres no está disponible para esta ejecución',
  crashAt: 'Fallo en el paso',
  crashTitleRun: 'Ejecutar hasta este paso y luego descartar la instancia viva del agente',
  crashTitle: 'Descartar la instancia viva del agente; las recuperaciones apuntan al estado de este paso',
  crashRun: (n: number) => `Ejecutar hasta ${n} y fallar`,
  crash: (n: number) => `Fallar y recuperar el paso ${n}`,
  repetitions: 'Repeticiones',
  race: 'Competir las tres',
  racing: (done: number, total: number) => `Compitiendo… ${done}/${total} ejecuciones`,
  previewAria: 'Las tres recuperaciones',
  stale: (step: number) => `Medición anterior (fallo en el paso ${step}). La ejecución ya siguió; vuelve a provocar el fallo para medir el estado actual.`,
  intro: (step: number, cursor: number, n: number) =>
    `Recuperando el estado del paso ${step} (${cursor} respuestas antes). n = ${n} por estrategia, una pasada de calentamiento descartada, orden rotado en cada pasada. Tiempos medidos con performance.now() en el Worker de este navegador.`,
  conclusion: {
    same: (replay: string, restore: string) => `Las tres llegan al mismo estado (huellas iguales). Repetir tarda ${replay}; pegar la copia tarda ${restore}.`,
    notSame: (replay: string, restore: string) => `Los tres métodos no llegan todos al mismo estado (mira la tabla). Repetir tardó ${replay}; pegar la copia tardó ${restore}.`,
    cold: (wait: string, cost: string | null) => ` Empezar de cero además esperaría ${wait} a la IA${cost ? ` y costaría ${cost}` : ''} (derivado de las respuestas grabadas).`,
  },
  head: { strategy: 'estrategia', median: 'mediana', range: 'rango', compute: 'cómputo del agente (mediana)', hash: 'hash del estado' },
  stopped: (k: number, n: number) => `detenida ${k}/${n}`,
  match: (k: number, n: number) => `${k}/${n} coinciden`,
  edited: (steps: string) =>
    `Esta ejecución se editó en vivo en el paso ${steps}. Solo sus snapshots guardan la edición: empezar de cero y repetir con las respuestas guardadas reconstruyen la ejecución desde el principio y su registro, sin ella. Donde la edición cambió una pregunta se detienen; si no, su memoria termina distinta. Pegar la copia devuelve el estado editado.`,
  derivedTitle: 'Empezar de cero de verdad además volvería a gastar (derivado de valores grabados)',
  wait: 'espera del LLM (suma de latencias grabadas)',
  input: 'tokens de entrada (uso grabado)',
  output: 'tokens de salida (uso grabado)',
  cost: 'costo (suma del costo informado)',
  answersBefore: (n: number, step: number) => `${n} respuestas antes del paso ${step}`,
  withoutUsage: (n: number) => `; ${n} sin uso informado, así que los tokens muestran ${NA}`,
  withoutCost: (n: number) => `; ${n} sin costo informado, así que el costo muestra ${NA}`,
  derivedEnd: ' Repetir con las respuestas guardadas y pegar la copia no vuelven a gastar nada de eso. El tiempo medido de empezar de cero no incluye estas esperas.',
};
const COPY = { en, es };

export function RecoveryRace({ state, busy, progress, race, onCrash, onRace }: {
  state: AppState;
  busy: boolean;
  progress: { done: number; total: number } | null;
  race: RaceResult | null;
  onCrash: (step: number) => void;
  onRace: (repetitions: number) => void;
}) {
  const c = useCopy(COPY);
  const lang = useLang();
  const NAMES = c.names;
  const [crashStep, setCrashStep] = useState(DEFAULT_CRASH_STEP);
  const [repetitions, setRepetitions] = useState(5);
  const main = state.branches[0];
  const crashed = state.crash !== null;
  const maxMedian = race ? Math.max(...race.summaries.map(s => s.medianMs)) : 0;
  const editedBefore = race ? main.edits.filter(e => e.step <= race.step) : [];
  // The table measured a crash that is no longer the current state (restored, or crashed elsewhere since).
  const stale = race !== null && state.crash?.step !== race.step;
  const headline = race ? raceHeadline(race, c.conclusion) : null;

  return (
    <div className="space-y-4" id="recovery">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm text-label">
          {c.crashAt}
          <select
            id="crash-step"
            className="ml-2 rounded-md border border-line-strong bg-panel px-2 py-1 font-mono text-sm"
            value={crashStep}
            disabled={busy || crashed}
            onChange={e => setCrashStep(Number(e.target.value))}
          >
            {Array.from({ length: TOTAL_STEPS }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <Button id="crash" variant="danger" disabled={busy || crashed} onClick={() => onCrash(crashStep)}
          title={main.step < crashStep ? c.crashTitleRun : c.crashTitle}>
          {main.step < crashStep ? c.crashRun(crashStep) : c.crash(crashStep)}
        </Button>
        <label className="text-sm text-label">
          {c.repetitions}
          <input
            id="race-reps"
            type="number"
            min={1}
            max={20}
            className="ml-2 w-16 rounded-md border border-line-strong bg-panel px-2 py-1 font-mono text-sm"
            value={repetitions}
            disabled={busy}
            onChange={e => setRepetitions(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
          />
        </label>
        <Button id="race" variant="primary" disabled={busy || !crashed || state.raceBlocked !== null} onClick={() => onRace(repetitions)}
          title={state.raceBlocked ? runtimeText(lang, state.raceBlocked) : undefined}>{c.race}</Button>
      </div>
      {crashed && state.raceBlocked && (
        <p id="race-blocked" className="ci-tone ci-tone-info rounded-md border border-info-700/50 bg-info-950/40 px-3 py-2 text-sm text-info-200">
          <strong>{c.raceBlocked}.</strong> {runtimeText(lang, state.raceBlocked)}
        </p>
      )}
      {busy && progress && <p className="text-sm text-muted">{c.racing(progress.done, progress.total)}</p>}
      {!race && (
        <ul className="space-y-2 rounded-md border border-line bg-inset/30 p-3 text-sm" id="race-preview" aria-label={c.previewAria}>
          {(['cold', 'replay', 'restore'] as const).map(k => (
            <li key={k}>
              <span className="text-strong">{NAMES[k].title}</span><Help term={HELP_TERM[k]} />
              <span className="ml-2 text-xs text-faint">{NAMES[k].what}</span>
            </li>
          ))}
        </ul>
      )}

      {race && (
        <div className="space-y-3" id="race-results" data-stale={stale ? '' : undefined}>
          {stale && <p id="race-stale" className="ci-tone ci-tone-info rounded-md border border-info-700/50 bg-info-950/40 px-3 py-2 text-sm text-info-200">{c.stale(race.step)}</p>}
          {headline && <p id="race-conclusion" className="text-base text-strong">{headline}</p>}
          <p className="text-xs text-faint">{c.intro(race.step, race.cursor, race.repetitions)}</p>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-faint">
                <th className="py-1 font-normal">{c.head.strategy}</th>
                <th className="py-1 font-normal">{c.head.median}</th>
                <th className="py-1 font-normal">{c.head.range}</th>
                <th className="py-1 font-normal">{c.head.compute}</th>
                <th className="py-1 font-normal">{c.head.hash}</th>
                <th className="w-1/3 py-1 font-normal" />
              </tr>
            </thead>
            <tbody>
              {race.summaries.map((s: RaceSummary) => (
                <tr key={s.strategy} className="border-t border-line" data-strategy={s.strategy}>
                  <td className="py-2">
                    <div className="text-strong">{NAMES[s.strategy].title}<Help term={HELP_TERM[s.strategy]} /></div>
                    <div className="text-xs text-faint">{NAMES[s.strategy].what}</div>
                  </td>
                  <td className="py-2 font-mono text-strong">{ms(s.medianMs, 2)}</td>
                  <td className="py-2 font-mono text-muted">{range(s.minMs, s.maxMs, v => ms(v, 2))}</td>
                  <td className="py-2 font-mono text-muted">{s.computeMedianMs === null ? '—' : ms(s.computeMedianMs, 1)}</td>
                  <td className={`py-2 font-mono ${s.hashFailed ? 'ci-mark-danger text-danger-300' : 'text-ok-300'}`}>
                    {s.stopped ? <>{c.stopped(s.stopped, s.n)}<div className="text-[11px]">{s.stoppedBy}</div></> : c.match(s.hashOk, s.n)}
                  </td>
                  <td className="py-2">
                    <div className="h-2 rounded-bar bg-raised">
                      <div className={`h-2 rounded-bar ${s.strategy === 'restore' ? 'bg-ok-400' : 'bg-meter'}`} style={{ width: `${maxMedian ? Math.max(0.5, (s.medianMs / maxMedian) * 100) : 0}%` }} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {editedBefore.length > 0 && race.summaries.some(s => s.stopped > 0 || s.hashFailed > 0) && (
            <p className="ci-tone ci-tone-warn rounded-md border border-warn-600/50 bg-warn-950/40 px-3 py-2 text-sm text-warn-200" id="race-edited">
              {c.edited([...new Set(editedBefore.map(e => e.step))].join(', '))}
            </p>
          )}
          <div className="rounded-md border border-line bg-inset/50 p-3" id="derived-cold">
            <div className="mb-2 text-sm font-semibold text-strong">{c.derivedTitle}<Help term="derived" /></div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label={c.wait} value={ms(race.derivedCold.llmWaitMs, 0)} />
              <Stat label={c.input} value={int(race.derivedCold.inputTokens)} />
              <Stat label={c.output} value={int(race.derivedCold.outputTokens)} />
              <Stat label={c.cost} value={usd(race.derivedCold.cost)} />
            </div>
            <p className="mt-2 text-sm text-muted">
              {c.answersBefore(race.derivedCold.effects, race.step)}
              {race.derivedCold.effectsWithoutUsage > 0 && c.withoutUsage(race.derivedCold.effectsWithoutUsage)}
              {race.derivedCold.effectsWithoutCost > 0 && c.withoutCost(race.derivedCold.effectsWithoutCost)}.
              {c.derivedEnd}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
