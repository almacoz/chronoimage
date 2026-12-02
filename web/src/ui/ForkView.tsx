import type { AppState, BranchView, ForkCoverage, ForkEdit, ForkEffect, ForkSummary } from '../runtime/api.js';
import { FORK_WORK_FACTOR_CHOICES } from '../runtime/defaults.js';
import { TOTAL_STEPS } from './constants.js';
import { bytes, int, ms, shortHash } from './format.js';
import { Help } from './Help.js';
import { Button, Notice } from './Panel.js';

const NAME = { 'fork-a': 'Branch A', 'fork-b': 'Branch B' } as const;
const RANKS = ['degree', 'propagated score'];

const sameConfig = (a: ForkEdit, b: ForkEdit) => a.strategy === b.strategy && a.workFactor === b.workFactor;

/** Shown next to a term that is in this branch's top 10 but not in the other's. */
function OnlyHere({ branch }: { branch: 'A' | 'B' }) {
  return <span className="ci-only ml-1 rounded-sm border border-dashed border-warn-500 px-1 text-[10px] text-warn-200">◆ only in {branch}</span>;
}

function ModifiedBadge() {
  return <span className="ci-tone ci-tone-warn ml-2 rounded-sm border border-warn-500/60 bg-warn-950/40 px-1.5 py-0.5 text-[11px] font-semibold text-warn-200" data-modified>Modified</span>;
}

function BranchColumn({ branch, summary, other, forkStep, modified }: {
  branch: BranchView;
  summary: ForkSummary['branches'][number] | null;
  other: ForkSummary['branches'][number] | null;
  forkStep: number;
  modified: boolean;
}) {
  const prompts = new Map(branch.records.filter(r => r.requested).map(r => [r.requested!.seq, r.requested!.prompt]));
  const after = branch.records.filter(r => r.step > forkStep);
  const name = branch.id === 'main' ? 'Main' : NAME[branch.id];
  const key = branch.strategy === 0 ? 'degree' : 'score';
  const otherTerms = other && summary && other.step === summary.step ? new Set(other.state.topTerms.map(t => t.term)) : null;
  return (
    <div className="min-w-0 rounded-lg border border-line bg-inset/40 p-3" data-branch={branch.id}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-strong">
          {name}: strategy {branch.strategy}, work_factor {int(branch.workFactor)}
          {branch.id === 'fork-a' && <span className="ml-2 text-xs font-normal text-faint">unedited control</span>}
          {branch.id === 'fork-b' && modified && <ModifiedBadge />}
        </h3>
        <span className="shrink-0 font-mono text-xs text-muted">{branch.status === 'done' ? 'final answer' : `step ${branch.step}`} · {branch.status} · {branch.run.label}</span>
      </div>
      {branch.error && <Notice tone="error">{branch.error.name}: {branch.error.message}</Notice>}
      {summary && (
        <>
          <div className="mb-1 text-xs text-faint">Top 10 at {branch.status === 'done' ? 'the final answer' : `step ${summary.step}`}, ranked by {RANKS[branch.strategy]}</div>
          <ol className="mb-3 grid grid-cols-1 gap-x-3 font-mono text-xs sm:grid-cols-2">
            {summary.state.topTerms.map((t, i) => {
              const only = otherTerms !== null && !otherTerms.has(t.term);
              return (
                <li key={t.term} className="flex justify-between gap-2 border-b border-line/60 py-0.5" data-only={only ? '' : undefined}>
                  <span className="text-body">{i + 1}. {t.term}{only && <OnlyHere branch={branch.id === 'fork-a' ? 'A' : 'B'} />}</span>
                  <span className="text-faint">{int(key === 'degree' ? t.degree : t.score)}</span>
                </li>
              );
            })}
          </ol>
          <div className="mb-1 text-xs text-faint">Answers after the fork point</div>
          <ol className="space-y-2">
            {summary.answers.map(a => (
              <li key={a.seq} className="rounded-md border border-line p-2">
                <div className="mb-1 font-mono text-[11px] text-faint">effect {a.seq}{a.seq === forkStep - 1 ? ' · asked before the fork' : ''} · {a.origin}</div>
                <p className="font-mono text-[11px] text-faint">{prompts.get(a.seq) ?? ''}</p>
                <p className="mt-1 text-sm text-body">{a.response}</p>
              </li>
            ))}
            {summary.answers.length === 0 && <li className="text-xs text-faint">No answers yet.</li>}
          </ol>
        </>
      )}
      {after.length > 0 && (
        <p className="mt-2 text-xs text-faint">Guest compute after the fork: {ms(after.reduce((s, r) => s + r.computeMs, 0))} over {after.length} steps (measured).</p>
      )}
    </div>
  );
}

/** Every value here is computed from the two branches' snapshots and step records. */
function EffectPanel({ effect, chunkCount }: { effect: ForkEffect; chunkCount: number }) {
  const remaining = effect.steps.length;
  const noEffect = effect.topDifferSteps === 0 && effect.firstAnswerDiffStep === null && effect.divergedChunks === 0;
  const field = (f: ForkEffect['changes'][number]) =>
    f.field === 'strategy' ? `strategy ${f.from} → ${f.to} at the fork`
    : f.field === 'work_factor' ? `work_factor ${f.from} → ${f.to} at the fork`
    : f.field === 'name' ? `live edit at step ${f.step}: renamed "${f.from}" → "${f.to}"`
    : `live edit at step ${f.step}: score of "${f.term}" ${f.from} → ${f.to}`;
  const bStopped = effect.stopped.b !== 'done';
  return (
    <section id="fork-effect" className="ci-panel scroll-mt-4 rounded-lg border border-accent-500/40 bg-inset/50 p-4" aria-labelledby="fork-effect-title">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="fork-effect-title" className="text-sm font-semibold tracking-wide text-strong uppercase">Effect of your edit</h3>
        <span className="text-xs text-faint">computed from both branches' snapshots after step {effect.forkStep}</span>
      </div>
      {bStopped && (
        <p id="fork-stopped" className="ci-tone ci-tone-warn mb-3 rounded-md border border-warn-600/50 bg-warn-950/40 px-3 py-2 text-sm text-warn-200">
          Branch B stopped at step {effect.finalStep}{effect.stopped.bError ? ` (${effect.stopped.bError.name}: ${effect.stopped.bError.message})` : ''}; compared up to there.
          {effect.stopped.bError?.name === 'LiveRequired' && ' Its edited memory asks a question nobody recorded: turn Live on to see the rest.'}
        </p>
      )}
      {noEffect && (
        <p id="fork-no-effect" className="ci-tone ci-tone-ok mb-3 rounded-md border border-ok-700/50 bg-ok-950/30 px-3 py-2 text-sm text-ok-300">
          No effect: {effect.changes.length === 0 ? "B's config equals A's, and" : 'after this edit'} both branches stayed identical in every step.
        </p>
      )}
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[max-content_minmax(0,1fr)]">
        <dt className="text-faint">Control check</dt>
        <dd id="fork-control" data-matches={effect.control.matches === null ? 'unknown' : String(effect.control.matches)} className="text-body">
          {effect.control.matches === null
            ? `Not checked: the main run has no snapshot at step ${effect.finalStep} yet; run it to the end.`
            : effect.control.matches
              ? <>Yes. Branch A's final memory equals the main run's (SHA-256 <span className="font-mono">{shortHash(effect.control.aHash, 12)}</span> on both).{effect.control.aEdited && ' Branch A was edited live too.'}</>
              : <>No. Branch A's final memory differs from the main run's (A <span className="font-mono">{shortHash(effect.control.aHash, 12)}</span>, main <span className="font-mono">{shortHash(effect.control.mainHash!, 12)}</span>).{effect.control.aEdited && ' Branch A was edited live, so it is no longer an unedited control.'}</>}
        </dd>

        <dt className="text-faint">Your edit</dt>
        <dd id="fork-edit" className="text-body">
          {effect.changes.length === 0 ? `None: B was forked at step ${effect.forkStep} with A's config.` : `Branch B: ${effect.changes.map(field).join('; ')}.`}
        </dd>

        <dt className="text-faint">Top 10 lists</dt>
        <dd id="fork-top" data-differ={effect.topDifferSteps} className="text-body">
          Differ in <strong>{int(effect.topDifferSteps)}</strong> of {int(remaining)} steps after the fork (terms or order).
          <ol className="mt-1.5 flex flex-wrap gap-1 font-mono text-[11px]" aria-label="Top 10 by step">
            {effect.steps.map(s => (
              <li key={s.step} className={`rounded-sm border px-1.5 py-0.5 ${s.topDiffers ? 'border-dashed border-warn-500 text-warn-200' : 'border-line text-faint'}`}>
                {s.step === TOTAL_STEPS ? 'final' : s.step} {s.topDiffers ? '≠ differs' : '= same'}
              </li>
            ))}
          </ol>
          {(effect.entered.length > 0 || effect.left.length > 0) && (
            <p className="mt-1.5 text-xs text-muted">
              At the final step, only in B (entered): <span className="font-mono text-body">{effect.entered.join(', ') || 'none'}</span>; only in A (left): <span className="font-mono text-body">{effect.left.join(', ') || 'none'}</span>.
            </p>
          )}
        </dd>

        <dt className="text-faint">Answers</dt>
        <dd id="fork-answers" className="text-body">
          {effect.firstAnswerDiffStep === null
            ? 'Every answer delivered after the fork is the same in both branches.'
            : `The first answer that differs is the one delivered at ${effect.firstAnswerDiffStep === TOTAL_STEPS ? 'the final step' : `step ${effect.firstAnswerDiffStep}`}.`}
        </dd>

        <dt className="text-faint">Final memory</dt>
        <dd id="fork-chunks" data-chunks={effect.divergedChunks} className="text-body">
          <strong>{int(effect.divergedChunks)}</strong> of {int(chunkCount)} chunks differ ({bytes(effect.divergedBytes)}); the rest is shared.
        </dd>

        <dt className="text-faint">Guest compute</dt>
        <dd id="fork-compute" className="text-body">
          A {ms(effect.computeMs.a)}, B {ms(effect.computeMs.b)} over {int(remaining)} steps after the fork (measured).
        </dd>
      </dl>
    </section>
  );
}

export function ForkView({ state, summary, busy, forkStep, onForkStep, edit, onEdit, coverage, onFork, onRun }: {
  state: AppState;
  summary: ForkSummary | null;
  busy: boolean;
  forkStep: number;
  onForkStep: (step: number) => void;
  edit: ForkEdit;
  onEdit: (edit: ForkEdit) => void;
  /** Offline check for `forkStep` (Recorded mode), or null while not known. */
  coverage: ForkCoverage | null;
  onFork: () => void;
  onRun: () => void;
}) {
  const main = state.branches[0];
  const branches = state.branches.slice(1);
  const own: ForkEdit = { strategy: main.strategy, workFactor: main.workFactor };
  const modified = !sameConfig(edit, own);
  const recorded = state.mode === 'recorded';
  const reached = main.snapshotSteps.includes(forkStep);
  // Visible before any run, but disabled: the edit applies to a snapshot that must exist.
  const noRun = main.snapshotSteps.length === 0;
  const locked = busy || !reached;
  const needsLive = (c: ForkEdit) => coverage?.options.find(o => sameConfig(o, c))?.needsLiveAtStep ?? null;
  const blocked = recorded && reached && coverage !== null ? needsLive(edit) ?? needsLive(own) : null;
  const checking = recorded && reached && coverage === null;
  const canFork = reached && state.crash === null && !checking && blocked === null;
  const forkedB = branches[1];
  const forkedModified = forkedB ? forkedB.strategy !== branches[0].strategy || forkedB.workFactor !== branches[0].workFactor : false;
  const workFactors = [...new Set([...FORK_WORK_FACTOR_CHOICES, own.workFactor])].sort((x, y) => x - y);
  const uncovered = recorded && coverage ? coverage.options.filter(o => o.needsLiveAtStep !== null) : [];
  const pct = summary ? (summary.shared / summary.chunkCount) * 100 : 0;
  const select = 'rounded-md border px-2 py-1 font-mono text-sm disabled:cursor-not-allowed disabled:opacity-50';
  const title = !reached
    ? `Run the agent to step ${forkStep} first`
    : state.crash ? 'Proceed from the crash first'
    : checking ? 'Checking which edits run offline'
    : blocked !== null ? `Needs Live from step ${blocked}` : '';
  return (
    <div className="space-y-4" id="fork">
      <div className="space-y-3 rounded-lg border border-line bg-inset/30 p-3" id="fork-editor">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-label">
          <span className="font-semibold text-strong">Edit and see the effect<Help term="fork" label="a fork" /></span>
          <label className="flex items-center gap-2">
            Fork at step
            <select id="fork-step" className={`${select} border-line-strong bg-panel text-strong`} value={forkStep} disabled={busy || noRun} onChange={e => onForkStep(Number(e.target.value))}>
              {Array.from({ length: TOTAL_STEPS - 1 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <span className="text-xs text-faint">Branch A keeps strategy {own.strategy}, work_factor {int(own.workFactor)}: the unedited control.</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-label">
          <span>Branch B config block<Help term="config" label="the config block" /></span>
          <label className="flex items-center gap-2">
            strategy
            <select
              id="edit-strategy"
              className={`${select} ${edit.strategy !== own.strategy ? 'ci-tone-warn border-warn-500 bg-warn-950/40 text-warn-200' : 'border-line-strong bg-panel text-strong'}`}
              value={edit.strategy}
              disabled={locked}
              onChange={e => onEdit({ ...edit, strategy: Number(e.target.value) })}
            >
              {[0, 1].map(s => {
                const at = recorded && coverage ? needsLive({ strategy: s, workFactor: edit.workFactor }) : null;
                return <option key={s} value={s} disabled={at !== null}>{s} · {RANKS[s]}{at !== null ? ' · needs Live' : ''}</option>;
              })}
            </select>
          </label>
          <label className="flex items-center gap-2">
            work_factor<Help term="workFactor" label="the work factor" />
            <select
              id="edit-work-factor"
              className={`${select} ${edit.workFactor !== own.workFactor ? 'ci-tone-warn border-warn-500 bg-warn-950/40 text-warn-200' : 'border-line-strong bg-panel text-strong'}`}
              value={edit.workFactor}
              disabled={locked}
              onChange={e => onEdit({ ...edit, workFactor: Number(e.target.value) })}
            >
              {workFactors.map(wf => {
                const at = recorded && coverage ? needsLive({ strategy: edit.strategy, workFactor: wf }) : null;
                return <option key={wf} value={wf} disabled={at !== null}>{wf}{at !== null ? ' · needs Live' : ''}</option>;
              })}
            </select>
          </label>
          {modified ? <ModifiedBadge /> : <span className="text-xs text-faint" id="edit-same">Same as A: both branches should continue identically (a determinism check).</span>}
        </div>
        {!reached && <p className="text-sm text-muted" id="fork-locked">Run to step {forkStep} or later to enable editing.</p>}
        {checking && <p className="text-xs text-muted" id="coverage-checking">Checking offline which configs for B can run on the recorded answers…</p>}
        {uncovered.length > 0 && coverage && (
          <div className="text-xs text-faint" id="needs-live-edits">
            <span className="font-semibold text-muted">Needs Live</span> in Recorded mode for a fork at step {coverage.step} (each config was run offline, {ms(coverage.checkMs, 0)} in total):{' '}
            {uncovered.map(o => `strategy ${o.strategy} · work_factor ${o.workFactor} asks an unrecorded question at step ${o.needsLiveAtStep}`).join('; ')}.
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button id="fork-button" variant="primary" disabled={busy || !canFork} onClick={onFork} title={title}>
            Fork at step {forkStep}
          </Button>
          <Button id="run-branches" disabled={busy || branches.length === 0 || branches.every(b => b.status === 'done')} onClick={onRun}>
            Run both branches
          </Button>
          <span className="text-xs text-faint">Fork writes B's config into its own copy of memory before it resumes; no chunk is copied.</span>
        </div>
      </div>
      {branches.length === 2 && (
        <>
          {summary?.effect && <EffectPanel effect={summary.effect} chunkCount={summary.chunkCount} />}
          {summary && !summary.effect && (
            <p id="fork-sharing" className="rounded-md border border-line bg-inset/50 px-3 py-2 text-sm text-body">
              Latest snapshots compared chunk by chunk: shared <strong>{int(summary.shared)}</strong> of {int(summary.chunkCount)} chunks ({pct.toFixed(1)}%); only
              {' '}<strong>{int(summary.diverged)}</strong> chunks ({bytes(summary.diverged * summary.chunkSize)}) differ. Run both branches to the end to see the effect of the edit.
            </p>
          )}
          <Notice>
            Forked at step {state.forkStep}. After the fork point the branches can diverge, including because the LLM's answers differ; in Recorded mode each gets the answers recorded for it.
          </Notice>
          <div className="grid gap-4 lg:grid-cols-2">
            {branches.map((b, i) => (
              <BranchColumn
                key={b.id}
                branch={b}
                forkStep={state.forkStep ?? forkStep}
                modified={forkedModified}
                summary={summary?.branches.find(s => s.id === b.id) ?? null}
                other={summary?.branches.find(s => s.id === branches[1 - i].id) ?? null}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
