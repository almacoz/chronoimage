import type { InspectView } from '../runtime/api.js';
import { bytes, int, ms, NA, usd } from './format.js';
import { Stat } from './Panel.js';

/** State block of a selected snapshot (Requirement 6.4) plus that step's telemetry. */
export function Inspector({ view, chunkSize, chunkCount, strategy }: { view: InspectView | null; chunkSize: number; chunkCount: number; strategy: number }) {
  if (!view) return <p className="text-sm text-zinc-500">Run a step and select it on the timeline to inspect its snapshot.</p>;
  const { state, record } = view;
  const capture = record?.capture;
  const consumed = record?.consumed ?? null;
  const rankLabel = strategy === 0 ? 'degree' : 'score';
  return (
    <div className="grid gap-5 lg:grid-cols-2" id="inspector">
      <div>
        <h3 className="mb-2 text-xs font-semibold text-zinc-400 uppercase">Guest state block, snapshot after step {view.step}</h3>
        <div className="mb-3 grid grid-cols-3 gap-3">
          <Stat label="segments processed" value={int(state.step)} />
          <Stat label="vocabulary" value={int(state.vocabularySize)} />
          <Stat label="summaries stored" value={int(state.summaryCount)} />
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
        <p className="mt-2 text-xs text-zinc-500">Strategy {strategy} ranks by {rankLabel}. Read from the snapshot's chunks, not from the live instance.</p>
      </div>

      <div className="space-y-4">
        {record && capture && (
          <div>
            <h3 className="mb-2 text-xs font-semibold text-zinc-400 uppercase">Step {record.step}, measured</h3>
            <div className="grid grid-cols-3 gap-3">
              <Stat label="guest compute" value={ms(record.computeMs, 2)} />
              <Stat label="capture" value={ms(capture.captureTimeMs, 2)} hint={`${capture.mode} capture`} />
              <Stat label="capture mode" value={capture.mode} />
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
              Answer delivered before this step (effect {consumed.seq}, {consumed.origin}{consumed.source === 'log' ? ', replayed from the log' : ''})
            </h3>
            <p className="rounded-md bg-zinc-950/70 p-2 text-sm text-zinc-200">{consumed.response}</p>
            <div className="mt-2 grid grid-cols-3 gap-3">
              <Stat label="model" value={consumed.model} />
              <Stat label="provider" value={consumed.provider ?? NA} />
              <Stat label="latency (recorded)" value={ms(consumed.latencyMs, 0)} hint="provider round trip measured when the answer was obtained live" />
              <Stat label="tokens in / out" value={consumed.usage ? `${int(consumed.usage.inputTokens)} / ${int(consumed.usage.outputTokens)}` : NA} />
              <Stat label="reasoning tokens" value={int(consumed.reasoningTokens)} />
              <Stat label="cost (as reported)" value={usd(consumed.cost)} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
