import { useState } from 'react';
import type { AppState } from '../runtime/api.js';
import type { RaceResult, RaceSummary, RecoveryStrategy } from '../runtime/race.js';
import { DEFAULT_CRASH_STEP, TOTAL_STEPS } from './constants.js';
import { int, ms, NA, range, usd } from './format.js';
import { Help } from './Help.js';
import type { HelpTerm } from './helpText.js';
import { Button, Stat } from './Panel.js';

const HELP_TERM: Record<RecoveryStrategy, HelpTerm> = { cold: 'cold', replay: 'replay', restore: 'restore' };
const NAMES: Record<RecoveryStrategy, { title: string; what: string }> = {
  cold: { title: 'Cold restart', what: 'steps 1..N from scratch; answers served from the recording' },
  replay: { title: 'Journal replay', what: 'steps 1..N, every answer from the effect log after its hash check' },
  restore: { title: 'ChronoImage restore', what: 'new instance + write all chunks of snapshot N' },
};

export function RecoveryRace({ state, busy, progress, race, onCrash, onRace }: {
  state: AppState;
  busy: boolean;
  progress: { done: number; total: number } | null;
  race: RaceResult | null;
  onCrash: (step: number) => void;
  onRace: (repetitions: number) => void;
}) {
  const [crashStep, setCrashStep] = useState(DEFAULT_CRASH_STEP);
  const [repetitions, setRepetitions] = useState(5);
  const main = state.branches[0];
  const crashed = state.crash !== null;
  const maxMedian = race ? Math.max(...race.summaries.map(s => s.medianMs)) : 0;
  const editedBefore = race ? main.edits.filter(e => e.step <= race.step) : [];

  return (
    <div className="space-y-4" id="recovery">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm text-label">
          Crash at step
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
          title={main.step < crashStep ? 'Run to this step, then discard the live guest instance' : 'Discard the live guest instance; the recoveries target the state at this step'}>
          {main.step < crashStep ? `Run to ${crashStep} and crash` : `Crash, recover step ${crashStep}`}
        </Button>
        <label className="text-sm text-label">
          Repetitions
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
        <Button id="race" variant="primary" disabled={busy || !crashed} onClick={() => onRace(repetitions)}>Race all three</Button>
      </div>
      {busy && progress && <p className="text-sm text-muted">Racing… {progress.done}/{progress.total} runs</p>}
      {!race && (
        <ul className="space-y-2 rounded-md border border-line bg-inset/30 p-3 text-sm" id="race-preview" aria-label="The three recoveries">
          {(['cold', 'replay', 'restore'] as const).map(k => (
            <li key={k}>
              <span className="text-strong">{NAMES[k].title}</span><Help term={HELP_TERM[k]} label={NAMES[k].title.toLowerCase()} />
              <span className="ml-2 text-xs text-faint">{NAMES[k].what}</span>
            </li>
          ))}
        </ul>
      )}

      {race && (
        <div className="space-y-3" id="race-results">
          <p className="text-xs text-faint">
            Recovering the state at step {race.step} ({race.cursor} answers before it). n = {race.repetitions} per strategy, one warm-up pass discarded,
            order rotated each pass. Times measured with performance.now() in this browser's Worker.
          </p>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-faint">
                <th className="py-1 font-normal">strategy</th>
                <th className="py-1 font-normal">median</th>
                <th className="py-1 font-normal">range</th>
                <th className="py-1 font-normal">guest compute (median)</th>
                <th className="py-1 font-normal">state hash</th>
                <th className="w-1/3 py-1 font-normal" />
              </tr>
            </thead>
            <tbody>
              {race.summaries.map((s: RaceSummary) => (
                <tr key={s.strategy} className="border-t border-line" data-strategy={s.strategy}>
                  <td className="py-2">
                    <div className="text-strong">{NAMES[s.strategy].title}<Help term={HELP_TERM[s.strategy]} label={NAMES[s.strategy].title.toLowerCase()} /></div>
                    <div className="text-xs text-faint">{NAMES[s.strategy].what}</div>
                  </td>
                  <td className="py-2 font-mono text-strong">{ms(s.medianMs, 2)}</td>
                  <td className="py-2 font-mono text-muted">{range(s.minMs, s.maxMs, v => ms(v, 2))}</td>
                  <td className="py-2 font-mono text-muted">{s.computeMedianMs === null ? '—' : ms(s.computeMedianMs, 1)}</td>
                  <td className={`py-2 font-mono ${s.hashFailed ? 'ci-mark-danger text-danger-300' : 'text-ok-300'}`}>
                    {s.stopped ? <>stopped {s.stopped}/{s.n}<div className="text-[11px]">{s.stoppedBy}</div></> : `${s.hashOk}/${s.n} match`}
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
              This run was edited live at step {[...new Set(editedBefore.map(e => e.step))].join(', ')}. Only its snapshots hold the edit: cold restart and journal replay rebuild the run from
              the beginning and its log, without it. Where the edit changed a question they stop; otherwise their memory ends up different. Restore brings the edited state back.
            </p>
          )}
          <div className="rounded-md border border-line bg-inset/50 p-3" id="derived-cold">
            <div className="mb-2 text-xs font-semibold text-muted uppercase">A real cold restart would also re-spend (derived from recorded values)<Help term="derived" label="derived from recorded values" /></div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="LLM wait (sum of recorded latency)" value={ms(race.derivedCold.llmWaitMs, 0)} />
              <Stat label="input tokens (recorded usage)" value={int(race.derivedCold.inputTokens)} />
              <Stat label="output tokens (recorded usage)" value={int(race.derivedCold.outputTokens)} />
              <Stat label="cost (sum of reported cost)" value={usd(race.derivedCold.cost)} />
            </div>
            <p className="mt-2 text-xs text-faint">
              {race.derivedCold.effects} answers before step {race.step}
              {race.derivedCold.effectsWithoutUsage > 0 && `; ${race.derivedCold.effectsWithoutUsage} without reported usage, so tokens show ${NA}`}
              {race.derivedCold.effectsWithoutCost > 0 && `; ${race.derivedCold.effectsWithoutCost} without reported cost, so cost shows ${NA}`}.
              {' '}Journal replay and restore re-spend none of it. The measured cold-restart time above excludes these waits.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
