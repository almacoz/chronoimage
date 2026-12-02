import type { InspectView } from '../runtime/api.js';
import { bytes, int, ms, NA, usd } from './format.js';
import { Stat } from './Panel.js';

/**
 * Smalltalk-style Inspector over one snapshot: the guest's state block and
 * config block as captured, plus that step's telemetry (Requirement 6.4).
 * On the main run the config block's strategy can be edited for the fork's
 * branch B; the edit is marked as not part of the snapshot.
 */
export function Inspector({ view, chunkSize, chunkCount, editStrategy, onEditStrategy, canEdit }: {
  view: InspectView | null;
  chunkSize: number;
  chunkCount: number;
  /** Pending value for branch B's config block, or null when not editing. */
  editStrategy: number | null;
  onEditStrategy: (value: number) => void;
  canEdit: boolean;
}) {
  if (!view) return <p className="text-sm text-zinc-500">Run a step and select it on the timeline to inspect its snapshot.</p>;
  const { state, record, config } = view;
  const capture = record?.capture;
  const consumed = record?.consumed ?? null;
  const rankLabel = config.strategy === 0 ? 'degree' : 'score';
  const modified = editStrategy !== null && editStrategy !== config.strategy;
  return (
    <div className="space-y-5" id="inspector">
      <div className="grid gap-5 lg:grid-cols-2">
        <div>
          <h3 className="mb-2 text-xs font-semibold text-zinc-400 uppercase">State block</h3>
          <div className="mb-3 grid grid-cols-3 gap-3">
            <Stat label="segments read" value={int(state.step)} />
            <Stat label="vocabulary (cumulative)" value={int(state.vocabularySize)} />
            <Stat label="answers stored" value={int(state.summaryCount)} />
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-zinc-500">
                <th className="py-1 font-normal">#</th>
                <th className="py-1 font-normal">term</th>
                <th className={`py-1 text-right font-normal ${rankLabel === 'degree' ? 'text-violet-300' : ''}`}>degree</th>
                <th className={`py-1 text-right font-normal ${rankLabel === 'score' ? 'text-violet-300' : ''}`}>score</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {state.topTerms.map((t, i) => (
                <tr key={t.term} className="border-t border-zinc-800">
                  <td className="py-0.5 text-zinc-500">{i + 1}</td>
                  <td className="py-0.5 text-zinc-100">{t.term}</td>
                  <td className="py-0.5 text-right text-zinc-300">{int(t.degree)}</td>
                  <td className="py-0.5 text-right text-zinc-300">{int(t.score)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-zinc-500">Top 10 over everything read so far, ranked by {rankLabel}. Read from the snapshot's chunks, not from a live instance.</p>
        </div>

        <div>
          <h3 className="mb-2 text-xs font-semibold text-zinc-400 uppercase">Config block</h3>
          <div className="grid grid-cols-2 gap-3 rounded-md border border-zinc-800 p-3" id="config-block">
            <Stat label="strategy (in snapshot)" value={`${config.strategy} · ranks by ${rankLabel}`} />
            <Stat label="work_factor (in snapshot)" value={int(config.workFactor)} />
            {canEdit && editStrategy !== null && (
              <div className="col-span-2">
                <label className="flex flex-wrap items-center gap-2 text-sm text-zinc-300">
                  Branch B strategy when forking here
                  <select
                    id="edit-strategy"
                    className={`rounded-md border px-2 py-1 font-mono text-sm ${modified ? 'border-amber-500 bg-amber-950/40 text-amber-200' : 'border-zinc-700 bg-zinc-900 text-zinc-100'}`}
                    value={editStrategy}
                    onChange={e => onEditStrategy(Number(e.target.value))}
                  >
                    <option value={0}>0 · degree</option>
                    <option value={1}>1 · propagated score</option>
                  </select>
                </label>
                <p id="config-modified" className={`mt-1 text-xs ${modified ? 'text-amber-300' : 'text-zinc-500'}`}>
                  {modified
                    ? `Modified: not in the snapshot. Fork writes strategy ${editStrategy} into branch B's config block before it resumes; branch A keeps ${config.strategy}.`
                    : `Same as the snapshot: both branches would continue identically (a determinism check).`}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {record && capture && (
        <div>
          <h3 className="mb-2 text-xs font-semibold text-zinc-400 uppercase">{record.done ? 'Final answer step' : `Step ${record.step}`}, measured</h3>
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
          <h3 className="mb-1 text-xs font-semibold text-zinc-400 uppercase">Question asked at this step (effect {record.requested.seq})</h3>
          <p className="rounded-md bg-zinc-950/70 p-2 font-mono text-xs text-zinc-300">{record.requested.prompt}</p>
        </div>
      )}
      {consumed && (
        <div>
          <h3 className="mb-1 text-xs font-semibold text-zinc-400 uppercase">
            {record?.done ? 'Final answer' : 'Answer'} delivered before this step (effect {consumed.seq}, {consumed.origin}{consumed.source === 'log' ? ', replayed from the log' : ''})
          </h3>
          <p className="rounded-md bg-zinc-950/70 p-2 text-sm text-zinc-200">{consumed.response}</p>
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
      {!record && <p className="text-xs text-zinc-500">This snapshot came from an image; its step telemetry was not part of it.</p>}
    </div>
  );
}
