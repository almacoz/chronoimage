import { useState } from 'react';
import type { AppState } from '../runtime/api.js';
import type { RaceResult, RaceSummary, RecoveryStrategy } from '../runtime/race.js';
import { DEFAULT_CRASH_STEP, TOTAL_STEPS } from './constants.js';
import { bytes, int, ms, NA, range, usd } from './format.js';
import { Button, Notice, Stat } from './Panel.js';

const NAMES: Record<RecoveryStrategy, { title: string; what: string }> = {
  cold: { title: 'Cold restart', what: 'steps 1..N from scratch; answers served from the recording' },
  replay: { title: 'Journal replay', what: 'steps 1..N, every answer from the effect log after its hash check' },
  restore: { title: 'ChronoImage restore', what: 'new instance + write all chunks of snapshot N' },
};

export function RecoveryRace({ state, busy, progress, race, onCrash, onRace, onResume }: {
  state: AppState;
  busy: boolean;
  progress: { done: number; total: number } | null;
  race: RaceResult | null;
  onCrash: (step: number) => void;
  onRace: (repetitions: number) => void;
  onResume: () => void;
}) {
  const [crashStep, setCrashStep] = useState(DEFAULT_CRASH_STEP);
  const [repetitions, setRepetitions] = useState(5);
  const main = state.branches[0];
  const crashed = state.crash !== null;
  const maxMedian = race ? Math.max(...race.summaries.map(s => s.medianMs)) : 0;

  return (
    <div className="space-y-4" id="recovery">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm text-zinc-300">
          Crash at step
          <select
            id="crash-step"
            className="ml-2 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-sm"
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
        <label className="text-sm text-zinc-300">
          Repetitions
          <input
            id="race-reps"
            type="number"
            min={1}
            max={20}
            className="ml-2 w-16 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-sm"
            value={repetitions}
            disabled={busy}
            onChange={e => setRepetitions(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
          />
        </label>
        <Button id="race" variant="primary" disabled={busy || !crashed} onClick={() => onRace(repetitions)}>Race all three</Button>
        <Button id="resume" disabled={busy || !crashed} onClick={onResume}>Resume from snapshot</Button>
      </div>

      {crashed && (
        <Notice tone="error" id="crashed">
          The guest instance was discarded at step {state.crash!.step}. Surviving storage: chunk store with {int(state.store.chunks)} chunks ({bytes(state.store.bytes)}),
          {' '}{main.snapshotSteps.length} snapshots, effect log with {int(main.effectLogLength)} entries. All of it is in-memory and is lost on page reload.
        </Notice>
      )}
      {busy && progress && <p className="text-sm text-zinc-400">Racing… {progress.done}/{progress.total} runs</p>}

      {race && (
        <div className="space-y-3" id="race-results">
          <p className="text-xs text-zinc-500">
            Recovering the state at step {race.step} ({race.cursor} answers before it). n = {race.repetitions} per strategy, one warm-up pass discarded,
            order rotated each pass. Times measured with performance.now() in this browser's Worker.
          </p>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-zinc-500">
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
                <tr key={s.strategy} className="border-t border-zinc-800" data-strategy={s.strategy}>
                  <td className="py-2">
                    <div className="text-zinc-100">{NAMES[s.strategy].title}</div>
                    <div className="text-xs text-zinc-500">{NAMES[s.strategy].what}</div>
                  </td>
                  <td className="py-2 font-mono text-zinc-100">{ms(s.medianMs, 2)}</td>
                  <td className="py-2 font-mono text-zinc-400">{range(s.minMs, s.maxMs, v => ms(v, 2))}</td>
                  <td className="py-2 font-mono text-zinc-400">{s.computeMedianMs === null ? '—' : ms(s.computeMedianMs, 1)}</td>
                  <td className={`py-2 font-mono ${s.hashFailed ? 'text-rose-300' : 'text-emerald-300'}`}>{s.hashOk}/{s.n} match</td>
                  <td className="py-2">
                    <div className="h-2 rounded bg-zinc-800">
                      <div className={`h-2 rounded ${s.strategy === 'restore' ? 'bg-emerald-400' : 'bg-zinc-400'}`} style={{ width: `${maxMedian ? Math.max(0.5, (s.medianMs / maxMedian) * 100) : 0}%` }} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="rounded-md border border-zinc-800 bg-zinc-950/50 p-3" id="derived-cold">
            <div className="mb-2 text-xs font-semibold text-zinc-400 uppercase">A real cold restart would also re-spend (derived from recorded values)</div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="LLM wait (sum of recorded latency)" value={ms(race.derivedCold.llmWaitMs, 0)} />
              <Stat label="input tokens (recorded usage)" value={int(race.derivedCold.inputTokens)} />
              <Stat label="output tokens (recorded usage)" value={int(race.derivedCold.outputTokens)} />
              <Stat label="cost (sum of reported cost)" value={usd(race.derivedCold.cost)} />
            </div>
            <p className="mt-2 text-xs text-zinc-500">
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
