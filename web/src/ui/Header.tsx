import type { AppState } from '../runtime/api.js';
import { WORK_FACTOR_CHOICES } from './constants.js';
import { shortHash } from './format.js';
import { Help } from './Help.js';
import { Notice } from './Panel.js';
import { ThemeToggle } from './ThemeToggle.js';

export function Header({ state, disabled, onLive, onWorkFactor }: {
  state: AppState | null;
  disabled: boolean;
  onLive: (on: boolean) => void;
  onWorkFactor: (value: number) => void;
}) {
  const main = state?.branches[0];
  const label = main?.run.label ?? state?.mode ?? 'recorded';
  return (
    <header className="ci-menubar border-b border-line bg-canvas/80 backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-title">ChronoImage</h1>
          <p className="text-sm text-muted">A WebAssembly agent whose whole memory is snapshotted after every step.</p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <span
            id="run-label"
            className={`ci-badge rounded-pill border px-3 py-1 font-mono text-xs font-semibold tracking-widest ${label === 'live' ? 'border-ok-500/60 bg-ok-950/60 text-ok-300' : 'border-warn-500/60 bg-warn-950/50 text-warn-300'}`}
            title="Live only if every LLM answer in this run came from the provider; otherwise Recorded."
          >
            {label === 'live' ? 'LIVE' : 'RECORDED'}
          </span>
          <Help term="mode" label="Recorded versus Live" />
          <label className="flex items-center gap-2 text-sm text-label" title={state?.liveUnavailableReason ?? 'Use the live LLM through /api/llm (spends credit)'}>
            <input
              id="live-toggle"
              type="checkbox"
              className="h-4 w-4 accent-ok-500"
              checked={state?.mode === 'live'}
              disabled={disabled || !state?.liveAvailable}
              onChange={e => onLive(e.target.checked)}
            />
            Live LLM
          </label>
          <label className="flex items-center gap-2 text-sm text-label">
            <span>Work factor<Help term="workFactor" label="the work factor" /></span>
            <select
              id="work-factor"
              className="rounded-md border border-line-strong bg-panel px-2 py-1 font-mono text-sm text-strong"
              value={state?.workFactor ?? 500}
              disabled={disabled}
              onChange={e => onWorkFactor(Number(e.target.value))}
            >
              {WORK_FACTOR_CHOICES.map(v => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          {state && <span className="font-mono text-xs text-faint" title={`Guest module SHA-256 ${state.moduleHash}`}>module {shortHash(state.moduleHash)}<Help term="module" label="the module hash" /></span>}
          <ThemeToggle />
        </div>
      </div>
      {state && (state.mode === 'recorded' && state.recordedLimitation || state.fallbackReason || state.liveUnavailableReason) && (
        <div className="mx-auto max-w-7xl space-y-2 px-6 pb-4">
          {state.mode === 'recorded' && state.recordedLimitation && (
            <Notice tone="warn" id="needs-live"><strong>Needs Live.</strong> {state.recordedLimitation}</Notice>
          )}
          {state.fallbackReason && (
            <Notice tone="warn" id="fallback">Switched to Recorded: {state.fallbackReason}</Notice>
          )}
          {!state.fallbackReason && state.liveUnavailableReason && (
            <p className="text-xs text-faint" id="live-unavailable">Live is off: {state.liveUnavailableReason}. Recorded mode needs no network.</p>
          )}
        </div>
      )}
    </header>
  );
}
