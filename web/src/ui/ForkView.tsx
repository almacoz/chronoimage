import type { AppState, BranchView, ForkSummary } from '../runtime/api.js';
import { DEFAULT_FORK_STEP } from '../runtime/defaults.js';
import { bytes, int, ms } from './format.js';
import { Button, Notice } from './Panel.js';

const NAME = { 'fork-a': 'Branch A', 'fork-b': 'Branch B' } as const;

function BranchColumn({ branch, summary, forkStep }: { branch: BranchView; summary: ForkSummary['branches'][number] | null; forkStep: number }) {
  const prompts = new Map(branch.records.filter(r => r.requested).map(r => [r.requested!.seq, r.requested!.prompt]));
  const after = branch.records.filter(r => r.step > forkStep);
  const name = branch.id === 'main' ? 'Main' : NAME[branch.id];
  const key = branch.strategy === 0 ? 'degree' : 'score';
  return (
    <div className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-950/40 p-3" data-branch={branch.id}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-zinc-100">{name}: strategy {branch.strategy}, ranks by {branch.strategy === 0 ? 'degree' : 'propagated score'}</h3>
        <span className="shrink-0 font-mono text-xs text-zinc-400">{branch.status === 'done' ? 'final answer' : `step ${branch.step}`} · {branch.status} · {branch.run.label}</span>
      </div>
      {branch.error && <Notice tone="error">{branch.error.name}: {branch.error.message}</Notice>}
      {summary && (
        <>
          <div className="mb-1 text-xs text-zinc-500">Top 10 at {branch.status === 'done' ? 'the final answer' : `step ${summary.step}`}</div>
          <ol className="mb-3 grid grid-cols-2 gap-x-3 font-mono text-xs">
            {summary.state.topTerms.map((t, i) => (
              <li key={t.term} className="flex justify-between border-b border-zinc-800/60 py-0.5">
                <span className="text-zinc-200">{i + 1}. {t.term}</span>
                <span className="text-zinc-500">{int(key === 'degree' ? t.degree : t.score)}</span>
              </li>
            ))}
          </ol>
          <div className="mb-1 text-xs text-zinc-500">Answers after the fork point</div>
          <ol className="space-y-2">
            {summary.answers.map(a => (
              <li key={a.seq} className="rounded-md border border-zinc-800 p-2">
                <div className="mb-1 font-mono text-[11px] text-zinc-500">effect {a.seq}{a.seq === forkStep - 1 ? ' · asked before the fork' : ''} · {a.origin}</div>
                <p className="font-mono text-[11px] text-zinc-500">{prompts.get(a.seq) ?? ''}</p>
                <p className="mt-1 text-sm text-zinc-200">{a.response}</p>
              </li>
            ))}
            {summary.answers.length === 0 && <li className="text-xs text-zinc-600">No answers yet.</li>}
          </ol>
        </>
      )}
      {after.length > 0 && (
        <p className="mt-2 text-xs text-zinc-500">Guest compute after the fork: {ms(after.reduce((s, r) => s + r.computeMs, 0))} over {after.length} steps (measured).</p>
      )}
    </div>
  );
}

export function ForkView({ state, summary, busy, strategyB, onFork, onRun }: {
  state: AppState;
  summary: ForkSummary | null;
  busy: boolean;
  strategyB: number;
  onFork: () => void;
  onRun: () => void;
}) {
  const main = state.branches[0];
  const branches = state.branches.slice(1);
  const forkStep = state.forkStep ?? state.fixtures.forkStep ?? DEFAULT_FORK_STEP;
  const canFork = main.snapshotSteps.includes(forkStep) && state.crash === null;
  const pct = summary ? (summary.shared / summary.chunkCount) * 100 : 0;
  return (
    <div className="space-y-4" id="fork">
      <div className="flex flex-wrap items-center gap-3">
        <Button id="fork-button" variant="primary" disabled={busy || !canFork} onClick={onFork}
          title={canFork ? '' : `Run the agent to step ${forkStep} first (and proceed if it crashed)`}>
          Fork at step {forkStep}
        </Button>
        <Button id="run-branches" disabled={busy || branches.length === 0 || branches.every(b => b.status === 'done')} onClick={onRun}>
          Run both branches
        </Button>
        <span className="text-xs text-zinc-500">
          A keeps the snapshot's config; B gets strategy {strategyB} written into its config block (edit it in the Inspector). Neither copies a chunk.
        </span>
      </div>
      {branches.length === 2 && (
        <>
          {summary && (
            <p id="fork-sharing" className="rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2 text-sm text-zinc-200">
              Latest snapshots compared chunk by chunk: shared <strong>{int(summary.shared)}</strong> of {int(summary.chunkCount)} chunks ({pct.toFixed(1)}%); only
              {' '}<strong>{int(summary.diverged)}</strong> chunks ({bytes(summary.diverged * summary.chunkSize)}) differ.
            </p>
          )}
          <Notice>
            Forked at step {forkStep}. After the fork point the branches can diverge, including because the LLM's answers differ; in Recorded mode each gets the answers recorded for it.
            Both read the same text into the same term graph, so most memory stays shared; ranking, questions, answers and the config block differ.
          </Notice>
          <div className="grid gap-4 lg:grid-cols-2">
            {branches.map(b => <BranchColumn key={b.id} branch={b} forkStep={forkStep} summary={summary?.branches.find(s => s.id === b.id) ?? null} />)}
          </div>
        </>
      )}
    </div>
  );
}
