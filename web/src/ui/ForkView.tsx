import type { AppState, BranchView } from '../runtime/api.js';
import { DEFAULT_FORK_STEP } from '../runtime/defaults.js';
import { ms } from './format.js';
import { Button, Notice } from './Panel.js';

interface Exchange {
  seq: number;
  prompt: string | null;
  response: string | null;
  origin: string | null;
}

/** Question and answer per effect, from the step records of one branch. */
function exchanges(branch: BranchView, fromSeq: number): Exchange[] {
  const bySeq = new Map<number, Exchange>();
  const get = (seq: number) => bySeq.get(seq) ?? bySeq.set(seq, { seq, prompt: null, response: null, origin: null }).get(seq)!;
  for (const record of branch.records) {
    if (record.requested && record.requested.seq >= fromSeq) get(record.requested.seq).prompt = record.requested.prompt;
    if (record.consumed && record.consumed.seq >= fromSeq) {
      const e = get(record.consumed.seq);
      e.response = record.consumed.response;
      e.origin = record.consumed.origin;
    }
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function BranchColumn({ branch, forkStep }: { branch: BranchView; forkStep: number }) {
  const fromSeq = forkStep - 1; // the question pending at the fork point
  const after = branch.records.filter(r => r.step > forkStep);
  return (
    <div className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-950/40 p-3" data-branch={branch.id}>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-zinc-100">Strategy {branch.strategy}: ranks by {branch.strategy === 0 ? 'degree' : 'propagated score'}</h3>
        <span className="font-mono text-xs text-zinc-400">step {branch.step} · {branch.status} · {branch.run.label}</span>
      </div>
      {branch.error && <Notice tone="error">{branch.error.name}: {branch.error.message}</Notice>}
      <ol className="space-y-2">
        {exchanges(branch, fromSeq).map(e => (
          <li key={e.seq} className="rounded-md border border-zinc-800 p-2">
            <div className="mb-1 font-mono text-[11px] text-zinc-500">effect {e.seq}{e.seq === fromSeq ? ' · asked before the fork' : ''}{e.origin ? ` · ${e.origin}` : ''}</div>
            <p className="font-mono text-xs text-zinc-400">{e.prompt ?? '—'}</p>
            <p className="mt-1 text-sm text-zinc-200">{e.response ?? <span className="text-zinc-600">not answered yet</span>}</p>
          </li>
        ))}
      </ol>
      {after.length > 0 && (
        <p className="mt-2 text-xs text-zinc-500">Guest compute after the fork: {ms(after.reduce((s, r) => s + r.computeMs, 0))} over {after.length} steps (measured).</p>
      )}
    </div>
  );
}

export function ForkView({ state, busy, onFork, onRun }: {
  state: AppState;
  busy: boolean;
  onFork: () => void;
  onRun: () => void;
}) {
  const main = state.branches[0];
  const branches = state.branches.slice(1);
  const forkStep = state.forkStep ?? state.fixtures.forkStep ?? DEFAULT_FORK_STEP;
  const canFork = main.snapshotSteps.includes(forkStep) && state.crash === null;
  return (
    <div className="space-y-4" id="fork">
      <div className="flex flex-wrap items-center gap-3">
        <Button id="fork-button" variant="primary" disabled={busy || !canFork} onClick={onFork}
          title={canFork ? '' : `Run the agent to step ${forkStep} first (and resume if it crashed)`}>
          Fork at step {forkStep}
        </Button>
        <Button id="run-branches" disabled={busy || branches.length === 0 || branches.every(b => b.status === 'done')} onClick={onRun}>
          Run both branches
        </Button>
        <span className="text-xs text-zinc-500">Both branches reference snapshot {forkStep} without copying its chunks; each gets its own guest instance and writes its own strategy into the config block.</span>
      </div>
      {branches.length === 2 && (
        <>
          <Notice>
            Forked at step {forkStep}. After the fork point the branches can diverge, including because the LLM's answers differ; in Recorded mode they get the answers recorded for each branch.
          </Notice>
          <div className="grid gap-4 lg:grid-cols-2">
            {branches.map(b => <BranchColumn key={b.id} branch={b} forkStep={forkStep} />)}
          </div>
        </>
      )}
    </div>
  );
}
