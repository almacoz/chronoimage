import type { AppState } from '../runtime/api.js';
import { bytes, int } from './format.js';
import { Button } from './Panel.js';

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
  if (!state.crash) return null;
  const main = state.branches[0];
  return (
    <div id="notifier" role="alertdialog" aria-labelledby="notifier-title" className="ci-panel ci-tone-danger ci-notifier overflow-hidden rounded-lg border border-danger-500/50 bg-danger-950/30">
      <div className="ci-titlebar ci-titlebar-danger flex items-center justify-between bg-danger-900/40 px-4 py-2">
        <h3 id="notifier-title" className="text-sm font-semibold text-danger-100">Agent instance discarded at step {state.crash.step}</h3>
        <span className="font-mono text-xs text-danger-300">notifier</span>
      </div>
      <div className="space-y-3 px-4 py-3 text-sm text-body">
        <p id="crashed">
          The live guest instance and its memory are gone. Surviving storage: chunk store with {int(state.store.chunks)} chunks ({bytes(state.store.bytes)}),
          {' '}{main.snapshotSteps.length} snapshots, effect log with {int(main.effectLogLength)} answers. All of it lives in this tab and is lost on reload.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button id="resume" variant="primary" disabled={busy} onClick={onProceed} title="Restore snapshot into a fresh instance and continue">Proceed: restore snapshot {state.crash.step}</Button>
          <Button id="inspect-crash" disabled={busy} onClick={onInspect}>Inspect snapshot {state.crash.step}</Button>
          <Button id="abandon" disabled={busy} onClick={onAbandon}>Abandon: new run</Button>
        </div>
      </div>
    </div>
  );
}
