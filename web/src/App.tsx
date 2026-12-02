import { useEffect, useRef, useState, type DragEvent } from 'react';
import type { Remote } from 'comlink';
import type { AppState, BranchId, ExportedImage, ForkCoverage, ForkEdit, ForkSummary, HeatmapView, InspectView, RuntimeApi } from './runtime/api.js';
import { DEFAULT_FORK_STEP } from './runtime/defaults.js';
import type { RaceResult } from './runtime/race.js';
import { TOTAL_STEPS } from './ui/constants.js';
import { ForkView } from './ui/ForkView.js';
import { GuidedDemo, type DemoStep } from './ui/GuidedDemo.js';
import { Help } from './ui/Help.js';
import { Header } from './ui/Header.js';
import { Heatmap } from './ui/Heatmap.js';
import { ImagePanel } from './ui/ImagePanel.js';
import { Inspector } from './ui/Inspector.js';
import { Notifier } from './ui/Notifier.js';
import { Notice, Panel } from './ui/Panel.js';
import { Button } from './ui/Panel.js';
import { RecoveryRace } from './ui/RecoveryRace.js';
import { reveal } from './ui/reveal.js';
import { Timeline } from './ui/Timeline.js';
import { Transcript } from './ui/Transcript.js';
import { toUiError, useRuntime } from './ui/useRuntime.js';

const BRANCH_LABEL: Record<BranchId, string> = { main: 'Main run', 'fork-a': 'Branch A', 'fork-b': 'Branch B' };
const STOPPED = new Set(['done', 'crashed', 'blocked', 'failed']);
const mainStopped = (s: AppState) => STOPPED.has(s.branches[0].status);
const branchesStopped = (s: AppState) => s.branches.slice(1).every(b => STOPPED.has(b.status));
const CRASH_STEP_DEMO = 9;

export default function App() {
  const { state, error, busy, progress, call, query, clearError } = useRuntime();
  const [selectedBranch, setSelectedBranch] = useState<BranchId>('main');
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const [inspect, setInspect] = useState<InspectView | null>(null);
  const [heatmap, setHeatmap] = useState<HeatmapView | null>(null);
  const [race, setRace] = useState<RaceResult | null>(null);
  const [forkSummary, setForkSummary] = useState<ForkSummary | null>(null);
  const [exported, setExported] = useState<ExportedImage | null>(null);
  const [forkStepChoice, setForkStepChoice] = useState(DEFAULT_FORK_STEP);
  // Branch B's edit; a null work factor means "same as the main run".
  const [editStrategy, setEditStrategy] = useState(1);
  const [editWorkFactor, setEditWorkFactor] = useState<number | null>(null);
  const [coverage, setCoverage] = useState<{ key: string; value: ForkCoverage } | null>(null);
  const [dragging, setDragging] = useState(false);
  // The UI drives runs one step per Worker call, so Pause only has to stop
  // issuing calls (a long call inside the Worker would not see a pause
  // message until it finished; measured in Chrome).
  const pauseRequested = useRef(false);
  const runLoop = (label: string, next: (api: Remote<RuntimeApi>) => Promise<AppState>, stopped: (s: AppState) => boolean, until?: (s: AppState) => boolean) =>
    call(label, async api => {
      pauseRequested.current = false;
      // Step first: a blocked run (e.g. LiveRequired) is retried on Run.
      let current = await next(api);
      while (!pauseRequested.current && !stopped(current) && !(until?.(current))) current = await next(api);
      return current;
    });

  const mainView = state?.branches[0];
  const edit: ForkEdit = { strategy: editStrategy, workFactor: editWorkFactor ?? mainView?.workFactor ?? 0 };
  const branch = state?.branches.find(b => b.id === selectedBranch) ?? state?.branches[0] ?? null;
  const running = busy === 'Running' || busy === 'Running both branches';
  const latestStep = branch?.snapshotSteps.at(-1) ?? null;
  const defaultStep = branch?.snapshotSteps.includes(DEFAULT_FORK_STEP) && !running ? DEFAULT_FORK_STEP : latestStep;
  const step = selectedStep !== null && branch?.snapshotSteps.includes(selectedStep) ? selectedStep : defaultStep;
  const revision = state ? state.branches.map(b => `${b.id}:${b.step}:${b.status}`).join('|') : '';
  const branchId = branch?.id ?? null;
  const forked = (state?.branches.length ?? 0) === 3;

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

  useEffect(() => {
    if (!forked) return;
    let alive = true;
    void query(async api => {
      const summary = await api.forkSummary();
      if (alive) setForkSummary(summary);
    });
    return () => {
      alive = false;
    };
  }, [forked, revision, query]);

  // Demo progress counts from the latest new run or imported image only.
  const sinceRun = (() => {
    const t = state?.transcript ?? [];
    let start = 0;
    t.forEach((e, i) => { if (e.kind === 'boot' || e.kind === 'import') start = i; });
    return t.slice(start);
  })();
  const has = (kind: string) => sinceRun.some(e => e.kind === kind);

  // In Recorded mode, find out (by running them offline) which configs for B
  // can be served from the recorded answers. Only while idle, and the Worker
  // makes measured actions wait for it, so it never overlaps a measurement.
  const coverageKey = `${sinceRun[0]?.seq ?? -1}:${forkStepChoice}`;
  const wantCoverage = state?.mode === 'recorded' && !!mainView?.snapshotSteps.includes(forkStepChoice) && busy === null;
  const haveCoverage = coverage?.key === coverageKey;
  useEffect(() => {
    if (!wantCoverage || haveCoverage) return;
    let alive = true;
    void query(async api => {
      const value = await api.forkCoverage(forkStepChoice);
      if (alive) setCoverage({ key: coverageKey, value });
    });
    return () => {
      alive = false;
    };
  }, [wantCoverage, haveCoverage, coverageKey, forkStepChoice, query]);
  const shownCoverage = haveCoverage ? coverage.value : null;

  const shownInspect = inspect && inspect.branch === branchId && inspect.step === step ? inspect : null;
  const shownHeatmap = heatmap && heatmap.branch === branchId && heatmap.step === step ? heatmap : null;
  const shownFork = forked ? forkSummary : null;
  const busyAction = busy !== null;
  const main = state?.branches[0];

  const resetView = () => {
    setRace(null);
    setForkSummary(null);
    setSelectedBranch('main');
    setSelectedStep(null);
  };
  const newRun = (workFactor?: number) => {
    resetView();
    return call('Starting a new run', api => api.boot(workFactor === undefined ? undefined : { workFactor }));
  };
  const importFile = (file: File) => {
    resetView();
    void call('Verifying the image', async api => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await api.importImage(bytes);
      setSelectedStep(result.step);
    });
  };
  const forkWithEdit = (api: Remote<RuntimeApi>) => {
    setForkSummary(null);
    return api.fork(forkStepChoice, edit);
  };
  const afterFork = () => {
    setSelectedBranch('fork-b');
    setSelectedStep(null);
  };

  const demo: DemoStep[] = state && main ? [
    {
      id: 'run', title: 'Run', detail: `Run to step ${DEFAULT_FORK_STEP}; a snapshot is taken after every step.`, done: main.step >= DEFAULT_FORK_STEP || has('crash'),
      run: async () => {
        await runLoop('Running', api => api.advance(), mainStopped, s => s.branches[0].step >= DEFAULT_FORK_STEP);
        void reveal('run-panel');
      },
    },
    {
      id: 'crash', title: 'Crash', detail: `Run to step ${CRASH_STEP_DEMO}, then discard the live instance.`, done: has('crash'),
      run: async () => {
        setRace(null);
        await call('Crashing', api => api.runToAndCrash(Math.max(CRASH_STEP_DEMO, main.step)));
        void reveal('recover-panel');
      },
    },
    {
      id: 'race', title: 'Race', detail: 'Cold restart, journal replay and restore, 5 times each.', done: has('race'),
      run: async () => {
        await call('Racing', async api => { setRace(await api.race(5)); });
        void reveal('race-results');
      },
    },
    {
      id: 'proceed', title: 'Proceed', detail: 'Restore the snapshot and run to the final answer.', done: has('restore') && state.crash === null && main.status === 'done',
      run: async () => {
        if (state.crash) await call('Restoring', api => api.resumeFromSnapshot());
        await runLoop('Running', api => api.advance(), mainStopped);
        void reveal('run-panel');
      },
    },
    {
      id: 'fork', title: 'Edit and fork',
      detail: `Fork at step ${forkStepChoice}; B gets ${edit.strategy !== main.strategy || edit.workFactor !== main.workFactor ? 'your edit' : "A's config"} (strategy ${edit.strategy}, work_factor ${edit.workFactor}). Run both, see the effect.`,
      done: forked && branchesStopped(state),
      run: async () => {
        const ok = await call('Forking', async api => {
          if (state.mode === 'recorded') {
            const check = await api.forkCoverage(forkStepChoice);
            const at = check.options.find(o => o.strategy === edit.strategy && o.workFactor === edit.workFactor)?.needsLiveAtStep ?? null;
            if (at !== null) throw Object.assign(new Error(`This edit asks an unrecorded question at step ${at}. Turn Live on or pick another edit in the Fork panel.`), { name: 'NeedsLive' });
          }
          return forkWithEdit(api);
        });
        if (!ok) return;
        afterFork();
        await runLoop('Running both branches', api => api.advanceBranches(), branchesStopped);
        void reveal('fork-effect');
      },
    },
    {
      id: 'save', title: 'Save image', detail: `Save the main run at step ${CRASH_STEP_DEMO} as a .chrono file.`, done: has('export'),
      run: async () => {
        await call('Saving the image', async api => { setExported(await api.exportImage('main', CRASH_STEP_DEMO)); });
        void reveal('image-section');
      },
    },
    {
      id: 'move', title: 'Move it', detail: 'Download it, open a private window here, drop the file: the agent resumes at that step.', done: has('import'),
    },
  ] : [];

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) importFile(file);
  };

  return (
    <div
      className="ci-canvas min-h-screen bg-canvas text-body"
      onDragOver={e => { e.preventDefault(); setDragging(true); }}
      onDragLeave={e => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={onDrop}
    >
      <Header
        state={state}
        disabled={busyAction}
        onLive={on => void call('Switching mode', api => api.setLive(on))}
        onWorkFactor={value => { setEditWorkFactor(null); void newRun(value); }}
      />
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-accent-950/70 text-lg text-accent-100">Drop a .chrono image to resume it</div>
      )}

      <main className="mx-auto max-w-[1500px] space-y-6 px-6 py-6">
        {error && (
          <Notice tone="error" id="error">
            <div className="flex items-start justify-between gap-3">
              <span><strong>{error.name}</strong>: {error.message}</span>
              <button type="button" className="text-xs underline" onClick={clearError}>dismiss</button>
            </div>
          </Notice>
        )}
        {!state && !error && <p className="text-muted">{busy ?? 'Starting'}…</p>}

        {state && main && branch && (
          <>
            <Panel title="Guided demo" subtitle="The story in order. Every button performs the real operation; nothing is replayed from a video.">
              <GuidedDemo steps={demo} busy={busyAction} />
            </Panel>

            <div className="grid gap-6 xl:grid-cols-2">
                <Panel
                  id="run-panel"
                  title="Run"
                  subtitle={<>The agent reads <em>Frankenstein</em><Help term="text" label="the text the agent reads" /> in 12 segments into one cumulative term graph and, after each segment, asks an LLM for a one-sentence theme from its current top 10 terms (ranked over everything read so far). A snapshot<Help term="snapshot" label="a snapshot" /> of its whole {state.chunkCount * state.chunkSize / 1048576} MiB memory is taken after every step.</>}
                  actions={
                    <>
                      <Button id="run" variant="primary" disabled={busyAction || main.status === 'done' || main.status === 'crashed'} onClick={() => void runLoop('Running', api => api.advance(), mainStopped)}>Run</Button>
                      <Button id="pause" disabled={!running} onClick={() => { pauseRequested.current = true; }} title="Stop after the current step">Pause</Button>
                      <Button id="step" disabled={busyAction || main.status === 'done' || main.status === 'crashed'} onClick={() => void call('Stepping', api => api.advance())}>Step</Button>
                      <Button id="new-run" disabled={busyAction} onClick={() => void newRun(state.workFactor)}>New run</Button>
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
                        className={`rounded-md px-3 py-1 text-sm ${b.id === branch.id ? 'ci-selected bg-raised-strong text-title' : 'text-muted hover:text-body'}`}
                      >
                        {BRANCH_LABEL[b.id]}{b.id !== 'main' && ` · strategy ${b.strategy}`}{b.id === 'fork-b' && (b.strategy !== state.branches[1]?.strategy || b.workFactor !== state.branches[1]?.workFactor) && ' · modified'} <span className="font-mono text-xs">· {b.status}</span>
                      </button>
                    ))}
                    <span className="ml-auto font-mono text-xs text-faint" id="status">
                      {busy ? `${busy}…` : `${BRANCH_LABEL[branch.id]}: ${branch.status}, ${branch.status === 'done' ? 'final answer stored' : `step ${branch.step} of ${TOTAL_STEPS}`}`}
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

                <Panel id="recover-panel" title="Crash and recover" subtitle="Discard the live instance at step N, then compare three ways to get the state at N back.">
                  <div className="space-y-4">
                    <Notifier
                      state={state}
                      busy={busyAction}
                      onProceed={() => void call('Restoring', api => api.resumeFromSnapshot())}
                      onInspect={() => { setSelectedBranch('main'); setSelectedStep(state.crash!.step); void reveal('inspector-panel'); }}
                      onAbandon={() => void newRun(state.workFactor)}
                    />
                    <RecoveryRace
                      state={state}
                      busy={busyAction}
                      progress={progress}
                      race={race}
                      onCrash={n => { setRace(null); void call('Crashing', api => api.runToAndCrash(n)); }}
                      onRace={reps => void call('Racing', async api => { setRace(await api.race(reps)); })}
                    />
                  </div>
                </Panel>
            </div>

            <Panel id="fork-panel" title="Fork" subtitle="Two branches from the same snapshot: A unchanged, B with your edit to its config block.">
              <ForkView
                state={state}
                summary={shownFork}
                busy={busyAction}
                forkStep={forkStepChoice}
                onForkStep={setForkStepChoice}
                edit={edit}
                onEdit={next => { setEditStrategy(next.strategy); setEditWorkFactor(next.workFactor); }}
                coverage={shownCoverage}
                onFork={() => void call('Forking', forkWithEdit).then(ok => { if (ok) afterFork(); })}
                onRun={() => void runLoop('Running both branches', api => api.advanceBranches(), branchesStopped).then(() => reveal('fork-effect'))}
              />
            </Panel>

            <div className="grid items-start gap-6 xl:grid-cols-2">
                <Panel collapsible id="inspector-panel" title="Inspector" subtitle={`${BRANCH_LABEL[branch.id]}, snapshot after ${step === TOTAL_STEPS ? 'the final answer' : `step ${step ?? '—'}`}`}>
                  <Inspector
                    view={shownInspect}
                    chunkSize={state.chunkSize}
                    chunkCount={state.chunkCount}
                    recorded={state.mode === 'recorded'}
                    edits={branch.edits}
                    liveEditReason={state.liveEdit.available ? null : state.liveEdit.reason}
                    // Not a busy-gated call: the edit may be made while the run is going;
                    // the Worker writes it at the next safepoint.
                    onEditTerm={async (slot, patch) => {
                      const id = branch.id;
                      const result = await query(async api => {
                        try {
                          await api.editTerm(id, slot, patch);
                          return null;
                        } catch (error) {
                          return toUiError(error);
                        }
                      });
                      return result;
                    }}
                  />
                </Panel>
                <Panel collapsible id="memory-panel" title="Memory" subtitle={`${state.chunkCount} cells, one per ${state.chunkSize / 1024} KiB chunk, from snapshot manifests`}>
                  <p className="mb-2 text-xs text-faint">Memory heatmap<Help term="heatmap" label="the memory heatmap" /> · one cell per chunk<Help term="chunk" label="a chunk" /></p>
                  <Heatmap view={shownHeatmap} chunkSize={state.chunkSize} />
                </Panel>
                <Panel collapsible id="image-section" title="Image" subtitle="Save a snapshot as a portable file, or resume from one in any window.">
                  <ImagePanel
                    state={state}
                    branch={branch.id}
                    step={step}
                    busy={busyAction}
                    exported={exported}
                    onExport={() => void call('Saving the image', async api => { if (step !== null) setExported(await api.exportImage(branch.id, step)); })}
                    onImport={importFile}
                  />
                </Panel>
                <Panel collapsible id="transcript-panel" title="Transcript" subtitle="What happened in this session, in order, as measured.">
                  <Transcript entries={state.transcript} />
                </Panel>
            </div>

            <footer className="ci-footer space-y-1 border-t border-line pt-4 pb-8 text-xs text-faint" id="limits">
              <p>Limits: snapshots are taken only at step boundaries; a snapshot or image restores only into the same agent module ({state.moduleHash.slice(0, 8)}…); the snapshot store and the effect log live in this tab's memory and are lost on reload unless saved as an image.</p>
              <p>
                Recorded mode serves real answers captured once from the live provider ({state.fixtures.entries} answers{state.fixtures.recordedAt ? `, recorded ${state.fixtures.recordedAt.slice(0, 10)}` : ''}). Every number on this page is measured in this browser,
                reported by the provider, or labeled as derived from recorded values.
              </p>
              <p id="credit">
                After Smalltalk-80 (Xerox PARC, 1980), whose image kept a whole running system in one file that could be saved and resumed; its Inspector, Transcript and notifier name the panels here.
                ChronoImage revives the image for one WebAssembly agent; it does not revive the language, the live object system or the windowed environment.
              </p>
            </footer>
          </>
        )}
      </main>
    </div>
  );
}
