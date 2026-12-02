import { useEffect, useRef, useState } from 'react';
import type { Remote } from 'comlink';
import type { AppState, BranchId, HeatmapView, InspectView, RuntimeApi } from './runtime/api.js';
import type { RaceResult } from './runtime/race.js';
import { ForkView } from './ui/ForkView.js';
import { Header } from './ui/Header.js';
import { Heatmap } from './ui/Heatmap.js';
import { Inspector } from './ui/Inspector.js';
import { Button, Notice, Panel } from './ui/Panel.js';
import { RecoveryRace } from './ui/RecoveryRace.js';
import { Timeline } from './ui/Timeline.js';
import { useRuntime } from './ui/useRuntime.js';

const BRANCH_LABEL: Record<BranchId, string> = { main: 'Main run', 'fork-s0': 'Branch: strategy 0', 'fork-s1': 'Branch: strategy 1' };
const STOPPED = new Set(['done', 'crashed', 'blocked', 'failed']);
const mainStopped = (s: AppState) => STOPPED.has(s.branches[0].status);
const branchesStopped = (s: AppState) => s.branches.slice(1).every(b => STOPPED.has(b.status));

export default function App() {
  const { state, error, busy, progress, call, query, clearError } = useRuntime();
  const [selectedBranch, setSelectedBranch] = useState<BranchId>('main');
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const [inspect, setInspect] = useState<InspectView | null>(null);
  const [heatmap, setHeatmap] = useState<HeatmapView | null>(null);
  const [race, setRace] = useState<RaceResult | null>(null);
  // The UI drives runs one step per Worker call, so Pause only has to stop
  // issuing calls (a long call inside the Worker would not see a pause
  // message until it finished; measured in Chrome).
  const pauseRequested = useRef(false);
  const runLoop = (label: string, next: (api: Remote<RuntimeApi>) => Promise<AppState>, stopped: (s: AppState) => boolean) =>
    call(label, async api => {
      pauseRequested.current = false;
      // Step first: a blocked run (e.g. LiveRequired) is retried on Run.
      let current = await next(api);
      while (!pauseRequested.current && !stopped(current)) current = await next(api);
      return current;
    });

  const branch = state?.branches.find(b => b.id === selectedBranch) ?? state?.branches[0] ?? null;
  const latestStep = branch?.snapshotSteps.at(-1) ?? null;
  const step = selectedStep !== null && branch?.snapshotSteps.includes(selectedStep) ? selectedStep : latestStep;
  const revision = state ? state.branches.map(b => `${b.id}:${b.step}:${b.status}`).join('|') : '';

  const branchId = branch?.id ?? null;
  useEffect(() => {
    if (branchId === null || step === null) return;
    let alive = true;
    void query(async api => {
      const [i, h] = await Promise.all([api.inspect(branchId, step), api.heatmap(branchId, step)]);
      if (alive) {
        setInspect(i);
        setHeatmap(h);
      }
    });
    return () => {
      alive = false;
    };
  }, [branchId, step, revision, query]);

  const shownInspect = inspect && inspect.branch === branchId && inspect.step === step ? inspect : null;
  const shownHeatmap = heatmap && heatmap.branch === branchId && heatmap.step === step ? heatmap : null;
  const busyAction = busy !== null;
  const main = state?.branches[0];

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-200">
      <Header
        state={state}
        disabled={busyAction}
        onLive={on => void call('Switching mode', api => api.setLive(on))}
        onWorkFactor={value => {
          setRace(null);
          setSelectedBranch('main');
          setSelectedStep(null);
          void call('Starting a new run', api => api.boot({ workFactor: value }));
        }}
      />

      <main className="mx-auto max-w-7xl space-y-6 px-6 py-6">
        {error && (
          <Notice tone="error" id="error">
            <div className="flex items-start justify-between gap-3">
              <span><strong>{error.name}</strong>: {error.message}</span>
              <button type="button" className="text-xs underline" onClick={clearError}>dismiss</button>
            </div>
          </Notice>
        )}
        {!state && !error && <p className="text-zinc-400">{busy ?? 'Starting'}…</p>}

        {state && main && branch && (
          <>
            <Panel
              title="Run"
              subtitle={<>The agent reads <em>Frankenstein</em> in 12 segments into one cumulative term graph and, after each segment, asks an LLM for a one-sentence theme from its current top 10 terms (ranked over everything read so far). A snapshot of its whole {state.chunkCount * state.chunkSize / 1048576} MiB memory is taken after every step.</>}
              actions={
                <>
                  <Button id="run" variant="primary" disabled={busyAction || main.status === 'done' || main.status === 'crashed'} onClick={() => void runLoop('Running', api => api.advance(), mainStopped)}>Run</Button>
                  <Button id="pause" disabled={busy !== 'Running' && busy !== 'Running both branches'} onClick={() => { pauseRequested.current = true; }} title="Stop after the current step">Pause</Button>
                  <Button id="step" disabled={busyAction || main.status === 'done' || main.status === 'crashed'} onClick={() => void call('Stepping', api => api.advance())}>Step</Button>
                  <Button id="new-run" disabled={busyAction} onClick={() => { setRace(null); setSelectedBranch('main'); setSelectedStep(null); void call('Starting a new run', api => api.boot({ workFactor: state.workFactor })); }}>New run</Button>
                </>
              }
            >
              <div className="mb-3 flex flex-wrap items-center gap-2">
                {state.branches.map(b => (
                  <button
                    key={b.id}
                    type="button"
                    data-branch-tab={b.id}
                    onClick={() => { setSelectedBranch(b.id); setSelectedStep(null); }}
                    className={`rounded-md px-3 py-1 text-sm ${b.id === branch.id ? 'bg-zinc-700 text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'}`}
                  >
                    {BRANCH_LABEL[b.id]} <span className="font-mono text-xs text-zinc-500">· {b.status}</span>
                  </button>
                ))}
                <span className="ml-auto font-mono text-xs text-zinc-500" id="status">
                  {busy ? `${busy}…` : `${BRANCH_LABEL[branch.id]}: ${branch.status}, step ${branch.step} of 13`}
                </span>
              </div>
              {branch.error && branch.status !== 'crashed' && (
                <div className="mb-3"><Notice tone="error">{branch.error.name}: {branch.error.message}</Notice></div>
              )}
              <Timeline
                branch={branch}
                chunkSize={state.chunkSize}
                selected={step}
                forkStep={branch.forkedFrom?.step ?? (branch.id === 'main' ? state.forkStep : null)}
                crashStep={branch.id === 'main' ? state.crash?.step ?? null : null}
                onSelect={setSelectedStep}
              />
            </Panel>

            <div className="grid gap-6 xl:grid-cols-[3fr_2fr]">
              <Panel title="Inspector" subtitle={`${BRANCH_LABEL[branch.id]}, snapshot after step ${step ?? '—'}`}>
                <Inspector view={shownInspect} chunkSize={state.chunkSize} chunkCount={state.chunkCount} strategy={branch.strategy} />
              </Panel>
              <Panel title="Memory heatmap" subtitle={`${state.chunkCount} cells, one per ${state.chunkSize / 1024} KiB chunk, from snapshot manifests`}>
                <Heatmap view={shownHeatmap} chunkSize={state.chunkSize} />
              </Panel>
            </div>

            <Panel title="Crash and recover" subtitle="Discard the live instance at step N, then compare three ways to get the state at N back.">
              <RecoveryRace
                state={state}
                busy={busyAction}
                progress={progress}
                race={race}
                onCrash={n => { setRace(null); void call('Crashing', api => api.runToAndCrash(n)); }}
                onRace={reps => void call('Racing', async api => { setRace(await api.race(reps)); })}
                onResume={() => void call('Restoring', api => api.resumeFromSnapshot())}
              />
            </Panel>

            <Panel title="Fork" subtitle="Two strategies from the same moment.">
              <ForkView
                state={state}
                busy={busyAction}
                onFork={() => void call('Forking', async api => { await api.fork(); setSelectedBranch('fork-s1'); setSelectedStep(null); })}
                onRun={() => void runLoop('Running both branches', api => api.advanceBranches(), branchesStopped)}
              />
            </Panel>

            <footer className="space-y-1 pb-8 text-xs text-zinc-500" id="limits">
              <p>Limits: snapshots are taken only at step boundaries; a snapshot restores only into the same agent module ({state.moduleHash.slice(0, 8)}…); the snapshot store and the effect log live in this tab's memory and are lost on reload.</p>
              <p>
                Recorded mode serves real answers captured once from the live provider ({state.fixtures.entries} answers{state.fixtures.recordedAt ? `, recorded ${state.fixtures.recordedAt.slice(0, 10)}` : ''}). Every number on this page is measured in this browser,
                reported by the provider, or labeled as derived from recorded values.
              </p>
            </footer>
          </>
        )}
      </main>
    </div>
  );
}
