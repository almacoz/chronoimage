import type { InspectView } from '../runtime/api.js';
import type { LiveEdit } from '../runtime/runtime.js';
import type { TermPatch } from '../runtime/termTable.js';
import { bytes, int, ms, NA, usd } from './format.js';
import { Help } from './Help.js';
import { LiveEditor } from './LiveEditor.js';
import { Stat } from './Panel.js';
import type { UiError } from './useRuntime.js';

/**
 * Smalltalk-style Inspector over one snapshot: the guest's state block and
 * config block as captured, plus that step's telemetry (Requirement 6.4).
 * At a branch's latest step it also edits the live instance (LiveEditor).
 * Branch B's config is edited in the Fork panel.
 */
export function Inspector({ view, chunkSize, chunkCount, recorded, edits, liveEditReason, onEditTerm }: {
  view: InspectView | null;
  chunkSize: number;
  chunkCount: number;
  recorded: boolean;
  edits: LiveEdit[];
  /** Why live editing is unavailable, or null. */
  liveEditReason: string | null;
  onEditTerm: (slot: number, patch: TermPatch) => Promise<UiError | null>;
}) {
  if (!view) return <p className="text-sm text-faint">Run a step and select it on the timeline to inspect its snapshot.</p>;
  const { state, record, config } = view;
  const capture = record?.capture;
  const consumed = record?.consumed ?? null;
  // Right after a fork, B's live memory already has its edited config (not yet in a snapshot).
  const effective = view.liveConfig ?? config;
  const rankLabel = effective.strategy === 0 ? 'degree' : 'score';
  const snapshotRank = config.strategy === 0 ? 'degree' : 'score';
  // Slots are unique; names need not be after a rename (a word seen again gets a new entry).
  const rows: Array<{ term: string; score: number; degree: number; slot?: number }> = view.terms ?? state.topTerms;
  return (
    <div className="space-y-5" id="inspector">
      <div className="grid gap-5 lg:grid-cols-2">
        <div>
          <h3 className="mb-2 text-xs font-semibold text-muted uppercase">State block</h3>
          <div className="mb-3 grid grid-cols-3 gap-3">
            <Stat label="segments read" value={int(state.step)} />
            <Stat label="vocabulary (cumulative)" value={int(state.vocabularySize)} />
            <Stat label="answers stored" value={int(state.summaryCount)} />
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-faint">
                <th className="py-1 font-normal">#</th>
                <th className="py-1 font-normal">term</th>
                <th className={`py-1 text-right font-normal ${rankLabel === 'degree' ? 'ci-key text-accent-300' : ''}`}>degree</th>
                <th className={`py-1 text-right font-normal ${rankLabel === 'score' ? 'ci-key text-accent-300' : ''}`}>score</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {rows.map((t, i) => (
                <tr key={t.slot ?? t.term} className="border-t border-line">
                  <td className="py-0.5 text-faint">{i + 1}</td>
                  <td className="py-0.5 text-strong">{t.term}</td>
                  <td className="py-0.5 text-right text-label">{int(t.degree)}</td>
                  <td className="py-0.5 text-right text-label">{int(t.score)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-faint">
            Top 10 over everything read so far, ranked by {rankLabel}{view.liveConfig ? ' as the live instance will rank them' : ''}, {view.terms ? "read from the agent's term table in the snapshot's chunks" : "read from the snapshot's state block"}.
          </p>
          {view.live && view.terms ? (
            <LiveEditor terms={view.terms} strategy={effective.strategy} recorded={recorded} edits={edits} onApply={onEditTerm} />
          ) : (
            <p className="mt-2 text-xs text-faint" id="live-unavailable-note">
              {liveEditReason
                ? `Live editing is unavailable: ${liveEditReason}.`
                : 'This snapshot is history and stays as captured. To edit memory live, select the latest step of a branch that can still run.'}
            </p>
          )}
        </div>

        <div>
          <h3 className="mb-2 text-xs font-semibold text-muted uppercase">Config block<Help term="config" label="the config block" /></h3>
          <div className="grid grid-cols-2 gap-3 rounded-md border border-line p-3" id="config-block">
            <Stat label="strategy (in snapshot)" value={`${config.strategy} · ranks by ${snapshotRank}`} />
            <Stat label="work_factor (in snapshot)" value={int(config.workFactor)} />
          </div>
          {view.liveConfig && (
            <p className="mt-2 text-xs text-muted" id="config-live">
              The live instance already runs with strategy {view.liveConfig.strategy}, work_factor {int(view.liveConfig.workFactor)}: the fork wrote it into this branch's memory; the next snapshot will show it.
            </p>
          )}
          <p className="mt-2 text-xs text-faint" id="config-read-only">Read-only, as captured in this snapshot; edit it in the Fork panel.</p>
        </div>
      </div>

      {record && capture && (
        <div>
          <h3 className="mb-2 text-xs font-semibold text-muted uppercase">{record.done ? 'Final answer step' : `Step ${record.step}`}, measured</h3>
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-5">
            <Stat label="guest compute" value={ms(record.computeMs, 2)} />
            <Stat label={`capture (${capture.mode})`} value={ms(capture.captureTimeMs, 2)} />
            <Stat label="changed chunks" value={`${int(capture.dirtyChunkCount)} of ${int(chunkCount)}`} />
            <Stat label="changed bytes" value={bytes(capture.dirtyChunkCount * chunkSize)} hint={`changed chunks × ${chunkSize} B`} />
            <Stat label="new stored bytes" value={bytes(capture.newPayloadBytes)} hint="chunk contents not already in the store" />
            <Stat label="manifest" value={bytes(capture.manifestBytes)} hint="one SHA-256 per chunk, JSON" />
            <Stat label="chunks hashed" value={int(capture.hashedChunkCount)} />
            <Stat label="propagation rounds" value={int(state.counters.propagationRounds)} />
          </div>
        </div>
      )}
      {record?.requested && (
        <div>
          <h3 className="mb-1 text-xs font-semibold text-muted uppercase">Question asked at this step (effect {record.requested.seq})</h3>
          <p className="rounded-md bg-inset/70 p-2 font-mono text-xs text-label">{record.requested.prompt}</p>
        </div>
      )}
      {consumed && (
        <div>
          <h3 className="mb-1 text-xs font-semibold text-muted uppercase">
            {record?.done ? 'Final answer' : 'Answer'} delivered before this step (effect {consumed.seq}, {consumed.origin}{consumed.source === 'log' ? ', replayed from the log' : ''})
          </h3>
          <p className="rounded-md bg-inset/70 p-2 text-sm text-body">{consumed.response}</p>
          <div className="mt-2 grid grid-cols-3 gap-3 sm:grid-cols-6">
            <Stat label="model" value={consumed.model} />
            <Stat label="provider" value={consumed.provider ?? NA} />
            <Stat label="latency (recorded)" value={ms(consumed.latencyMs, 0)} hint="provider round trip measured when the answer was obtained live" />
            <Stat label="tokens in / out" value={consumed.usage ? `${int(consumed.usage.inputTokens)} / ${int(consumed.usage.outputTokens)}` : NA} />
            <Stat label="reasoning tokens" value={int(consumed.reasoningTokens)} />
            <Stat label="cost (as reported)" value={usd(consumed.cost)} />
          </div>
        </div>
      )}
      {!record && <p className="text-xs text-faint">This snapshot came from an image; its step telemetry was not part of it.</p>}
    </div>
  );
}
