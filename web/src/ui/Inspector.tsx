import type { BranchId, InspectView } from '../runtime/api.js';
import type { TermSearch as TermSearchResult } from '../runtime/termSearch.js';
import type { LiveEdit } from '../runtime/runtime.js';
import type { TermPatch } from '../runtime/termTable.js';
import { bytes, int, ms, NA, usd } from './format.js';
import { Help } from './Help.js';
import { runtimeText, useLang } from './i18n.js';
import { LiveEditor } from './LiveEditor.js';
import { NextQuestion } from './NextQuestion.js';
import { TermSearch } from './TermSearch.js';
import { Stat } from './Panel.js';
import type { UiError } from './useRuntime.js';

const en = {
  empty: 'Run a step and select it on the timeline to inspect its snapshot.',
  rank: { degree: 'degree', score: 'score' },
  stateBlock: 'State block',
  segments: 'segments read',
  vocabulary: 'vocabulary (cumulative)',
  answers: 'answers stored',
  term: 'term',
  topNote: (rank: string, live: boolean, fromTable: boolean) =>
    `Top 10 over everything read so far, ranked by ${rank}${live ? ' as the live instance will rank them' : ''}, ${fromTable ? "read from the agent's term table in the snapshot's chunks" : "read from the snapshot's state block"}.`,
  unavailable: (reason: string) => `Live editing is unavailable: ${reason}.`,
  history: 'This snapshot is history and stays as captured. To edit memory live, select the latest step of a branch that can still run.',
  configBlock: 'Config block',
  strategyIn: 'strategy (in snapshot)',
  strategyValue: (s: number, rank: string) => `${s} · ranks by ${rank}`,
  workFactorIn: 'work_factor (in snapshot)',
  liveConfig: (s: number, wf: string) => `The live instance already runs with strategy ${s}, work_factor ${wf}: the fork wrote it into this branch's memory; the next snapshot will show it.`,
  readOnly: 'Read-only, as captured in this snapshot; edit it in the Fork panel.',
  measured: (done: boolean, step: number) => `${done ? 'Final answer step' : `Step ${step}`}, measured`,
  compute: 'guest compute',
  capture: (mode: string) => `capture (${mode})`,
  changedChunks: 'changed chunks',
  ofChunks: (n: string, total: string) => `${n} of ${total}`,
  changedBytes: 'changed bytes',
  changedBytesHint: (size: number) => `changed chunks × ${size} B`,
  newBytes: 'new stored bytes',
  newBytesHint: 'chunk contents not already in the store',
  manifest: 'manifest',
  manifestHint: 'one SHA-256 per chunk, JSON',
  hashed: 'chunks hashed',
  rounds: 'propagation rounds',
  question: (seq: number) => `Question asked at this step (effect ${seq})`,
  delivered: (done: boolean, seq: number, origin: string, replayed: boolean) =>
    `${done ? 'Final answer' : 'Answer'} delivered before this step (effect ${seq}, ${origin}${replayed ? ', replayed from the log' : ''})`,
  model: 'model',
  provider: 'provider',
  latency: 'latency (recorded)',
  latencyHint: 'provider round trip measured when the answer was obtained live',
  tokens: 'tokens in / out',
  reasoning: 'reasoning tokens',
  cost: 'cost (as reported)',
  fromImage: 'This snapshot came from an image; its step telemetry was not part of it.',
};
const es: typeof en = {
  empty: 'Ejecuta un paso y selecciónalo en la línea de tiempo para inspeccionar su snapshot.',
  rank: { degree: 'grado', score: 'score' },
  stateBlock: 'State block',
  segments: 'segmentos leídos',
  vocabulary: 'vocabulario (acumulado)',
  answers: 'respuestas guardadas',
  term: 'término',
  topNote: (rank: string, live: boolean, fromTable: boolean) =>
    `Top 10 de todo lo leído hasta ahora, ordenado por ${rank}${live ? ' como lo ordenará la instancia viva' : ''}, ${fromTable ? 'leído de la tabla de términos del agente en los chunks del snapshot' : 'leído del state block del snapshot'}.`,
  unavailable: (reason: string) => `La edición en vivo no está disponible: ${reason}.`,
  history: 'Este snapshot es historia y queda tal como se capturó. Para editar la memoria en vivo, selecciona el último paso de una rama que aún pueda ejecutarse.',
  configBlock: 'Config block',
  strategyIn: 'strategy (en el snapshot)',
  strategyValue: (s: number, rank: string) => `${s} · ordena por ${rank}`,
  workFactorIn: 'work_factor (en el snapshot)',
  liveConfig: (s: number, wf: string) => `La instancia viva ya corre con strategy ${s}, work_factor ${wf}: la bifurcación lo escribió en la memoria de esta rama; el próximo snapshot lo mostrará.`,
  readOnly: 'Solo lectura, tal como se capturó en este snapshot; se edita en el panel Fork.',
  measured: (done: boolean, step: number) => `${done ? 'Paso de la respuesta final' : `Paso ${step}`}, medido`,
  compute: 'cómputo del agente',
  capture: (mode: string) => `captura (${mode === 'full' ? 'completa' : 'incremental'})`,
  changedChunks: 'chunks cambiados',
  ofChunks: (n: string, total: string) => `${n} de ${total}`,
  changedBytes: 'bytes cambiados',
  changedBytesHint: (size: number) => `chunks cambiados × ${size} B`,
  newBytes: 'bytes nuevos guardados',
  newBytesHint: 'contenido de chunks que no estaba en el almacén',
  manifest: 'manifiesto',
  manifestHint: 'un SHA-256 por chunk, JSON',
  hashed: 'chunks hasheados',
  rounds: 'rondas de propagación',
  question: (seq: number) => `Pregunta hecha en este paso (efecto ${seq})`,
  delivered: (done: boolean, seq: number, origin: string, replayed: boolean) =>
    `${done ? 'Respuesta final' : 'Respuesta'} entregada antes de este paso (efecto ${seq}, ${origin === 'live' ? 'en vivo' : 'grabada'}${replayed ? ', repetida desde el registro' : ''})`,
  model: 'modelo',
  provider: 'proveedor',
  latency: 'latencia (grabada)',
  latencyHint: 'ida y vuelta al proveedor medida cuando la respuesta se obtuvo en vivo',
  tokens: 'tokens entrada / salida',
  reasoning: 'tokens de razonamiento',
  cost: 'costo (informado)',
  fromImage: 'Este snapshot vino de una imagen; la telemetría de su paso no formaba parte de ella.',
};
const COPY = { en, es };

/**
 * Smalltalk-style Inspector over one snapshot: the guest's state block and
 * config block as captured, plus that step's telemetry (Requirement 6.4).
 * At a branch's latest step it also edits the live instance (LiveEditor).
 * Branch B's config is edited in the Fork panel.
 */
export function Inspector({ view, chunkSize, chunkCount, recorded, edits, pendingPrompt, liveEditReason, onEditTerm, onSearch }: {
  view: InspectView | null;
  /** Read-only search of one word through every snapshot of the branch; null when the memory cannot be read. */
  onSearch: ((branch: BranchId, word: string) => Promise<TermSearchResult | UiError>) | null;
  /** The branch's pending question (its prompt) at its latest step, or null when it has none. */
  pendingPrompt: string | null;
  chunkSize: number;
  chunkCount: number;
  recorded: boolean;
  edits: LiveEdit[];
  /** Why live editing is unavailable, or null. */
  liveEditReason: string | null;
  onEditTerm: (slot: number, patch: TermPatch) => Promise<UiError | null>;
}) {
  const lang = useLang();
  const c = COPY[lang];
  if (!view) return <p className="text-sm text-faint">{c.empty}</p>;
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
          <h3 className="mb-2 text-xs font-semibold text-muted uppercase">{c.stateBlock}</h3>
          <div className="mb-3 grid grid-cols-3 gap-3">
            <Stat label={c.segments} value={int(state.step)} />
            <Stat label={c.vocabulary} value={int(state.vocabularySize)} />
            <Stat label={c.answers} value={int(state.summaryCount)} />
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-faint">
                <th className="py-1 font-normal">#</th>
                <th className="py-1 font-normal">{c.term}</th>
                <th className={`py-1 text-right font-normal ${rankLabel === 'degree' ? 'ci-key text-accent-300' : ''}`}>{c.rank.degree}</th>
                <th className={`py-1 text-right font-normal ${rankLabel === 'score' ? 'ci-key text-accent-300' : ''}`}>{c.rank.score}</th>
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
          <p className="mt-2 text-xs text-faint">{c.topNote(c.rank[rankLabel], view.liveConfig !== null, view.terms !== null)}</p>
          {view.live && <NextQuestion prompt={pendingPrompt} edits={edits} />}
          {view.live && view.terms ? (
            <LiveEditor terms={view.terms} strategy={effective.strategy} recorded={recorded} edits={edits} onApply={onEditTerm} />
          ) : (
            <p className="mt-2 text-xs text-faint" id="live-unavailable-note">
              {liveEditReason ? c.unavailable(runtimeText(lang, liveEditReason)) : c.history}
            </p>
          )}
          {onSearch && view.terms && <TermSearch branch={view.branch} onSearch={onSearch} />}
        </div>

        <div>
          <h3 className="mb-2 text-xs font-semibold text-muted uppercase">{c.configBlock}<Help term="config" /></h3>
          <div className="grid grid-cols-2 gap-3 rounded-md border border-line p-3" id="config-block">
            <Stat label={c.strategyIn} value={c.strategyValue(config.strategy, c.rank[snapshotRank])} />
            <Stat label={c.workFactorIn} value={int(config.workFactor)} />
          </div>
          {view.liveConfig && (
            <p className="mt-2 text-xs text-muted" id="config-live">{c.liveConfig(view.liveConfig.strategy, int(view.liveConfig.workFactor))}</p>
          )}
          <p className="mt-2 text-xs text-faint" id="config-read-only">{c.readOnly}</p>
        </div>
      </div>

      {record && capture && (
        <div>
          <h3 className="mb-2 text-xs font-semibold text-muted uppercase">{c.measured(record.done, record.step)}</h3>
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-5">
            <Stat label={c.compute} value={ms(record.computeMs, 2)} />
            <Stat label={c.capture(capture.mode)} value={ms(capture.captureTimeMs, 2)} />
            <Stat label={c.changedChunks} value={c.ofChunks(int(capture.dirtyChunkCount), int(chunkCount))} />
            <Stat label={c.changedBytes} value={bytes(capture.dirtyChunkCount * chunkSize)} hint={c.changedBytesHint(chunkSize)} />
            <Stat label={c.newBytes} value={bytes(capture.newPayloadBytes)} hint={c.newBytesHint} />
            <Stat label={c.manifest} value={bytes(capture.manifestBytes)} hint={c.manifestHint} />
            <Stat label={c.hashed} value={int(capture.hashedChunkCount)} />
            <Stat label={c.rounds} value={int(state.counters.propagationRounds)} />
          </div>
        </div>
      )}
      {record?.requested && (
        <div>
          <h3 className="mb-1 text-xs font-semibold text-muted uppercase">{c.question(record.requested.seq)}</h3>
          <p className="rounded-md bg-inset/70 p-2 font-mono text-xs text-label">{record.requested.prompt}</p>
        </div>
      )}
      {consumed && (
        <div>
          <h3 className="mb-1 text-xs font-semibold text-muted uppercase">
            {c.delivered(record?.done ?? false, consumed.seq, consumed.origin, consumed.source === 'log')}
          </h3>
          <p className="rounded-md bg-inset/70 p-2 text-sm text-body">{consumed.response}</p>
          <div className="mt-2 grid grid-cols-3 gap-3 sm:grid-cols-6">
            <Stat label={c.model} value={consumed.model} />
            <Stat label={c.provider} value={consumed.provider ?? NA} />
            <Stat label={c.latency} value={ms(consumed.latencyMs, 0)} hint={c.latencyHint} />
            <Stat label={c.tokens} value={consumed.usage ? `${int(consumed.usage.inputTokens)} / ${int(consumed.usage.outputTokens)}` : NA} />
            <Stat label={c.reasoning} value={int(consumed.reasoningTokens)} />
            <Stat label={c.cost} value={usd(consumed.cost)} />
          </div>
        </div>
      )}
      {!record && <p className="text-xs text-faint">{c.fromImage}</p>}
    </div>
  );
}
