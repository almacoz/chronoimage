import { useState } from 'react';
import type { LiveEdit } from '../runtime/runtime.js';
import type { TermPatch, TermSlot } from '../runtime/termTable.js';
import { Help } from './Help.js';
import { explainError } from './errorExplain.js';
import { useCopy, useLang } from './i18n.js';
import { Button } from './Panel.js';
import type { UiError } from './useRuntime.js';

const en = {
  title: 'Edit the live instance',
  term: 'term',
  name: 'name',
  score: 'score',
  waiting: 'Waiting for the safepoint…',
  write: 'Write into memory',
  byDegree: 'Which edits change its next question: this branch ranks by degree (strategy 0), which the agent recounts from its edges every step. A new score is kept but does not move the word, so the agent keeps asking recorded questions. A new name for a word in the top 10 does change the question.',
  byScore: 'Which edits change its next question: this branch ranks by score (strategy 1), which the agent keeps adding to. A new score moves the word in the ranking, and so changes the question; so does a new name for a word in the top 10.',
  pending: 'The question already asked at this step was made before the edit; the next step uses the edited memory. The snapshot of this step is re-captured, so a saved image carries the edit.',
  rename: 'A renamed entry keeps its edges and score. The agent finds terms by hashing their text, so later occurrences of either word go to a separate entry.',
  recorded: 'In Recorded mode, the first question that uses an edit has no recorded answer: the run stops there until Live is on.',
  inMemory: (list: string) => `In this memory: ${list}.`,
  edit: (step: number, term: string, field: string, from: string | number, to: string | number) => `step ${step} "${term}" ${field} ${from} → ${to}`,
};
const es: typeof en = {
  title: 'Editar la instancia viva',
  term: 'término',
  name: 'nombre',
  score: 'score',
  waiting: 'Esperando el punto seguro…',
  write: 'Escribir en la memoria',
  byDegree: 'Qué ediciones cambian su siguiente pregunta: esta rama ordena por grado (estrategia 0), que el agente vuelve a contar desde sus aristas en cada paso. Un score nuevo se guarda pero no mueve la palabra, así que el agente sigue haciendo preguntas grabadas. Un nombre nuevo para una palabra del top 10 sí cambia la pregunta.',
  byScore: 'Qué ediciones cambian su siguiente pregunta: esta rama ordena por score (estrategia 1), al que el agente sigue sumando. Un score nuevo mueve la palabra en el orden, y por eso cambia la pregunta; también un nombre nuevo para una palabra del top 10.',
  pending: 'La pregunta ya hecha en este paso se formó antes de la edición; el siguiente paso usa la memoria editada. El snapshot de este paso se vuelve a capturar, así que una imagen guardada lleva la edición.',
  rename: 'Una entrada renombrada conserva sus aristas y su score. El agente encuentra los términos por el hash de su texto, así que las siguientes apariciones de cualquiera de las dos palabras van a otra entrada.',
  recorded: 'En modo Grabado, la primera pregunta que use una edición no tiene respuesta grabada: la ejecución se detiene ahí hasta activar el modo en vivo.',
  inMemory: (list: string) => `En esta memoria: ${list}.`,
  edit: (step: number, term: string, field: string, from: string | number, to: string | number) => `paso ${step} "${term}" ${field === 'name' ? 'nombre' : field} ${from} → ${to}`,
};
const COPY = { en, es };

/**
 * The Inspector's live edit, after Smalltalk-80: change a value in the running
 * agent's memory and let it continue, with no restart and no rebuild. The
 * write happens at the next safepoint (between steps), also while running.
 */
export function LiveEditor({ terms, strategy, recorded, edits, onApply }: {
  terms: TermSlot[];
  strategy: number;
  recorded: boolean;
  /** Edits already in this branch's memory. */
  edits: LiveEdit[];
  onApply: (slot: number, patch: TermPatch) => Promise<UiError | null>;
}) {
  const c = useCopy(COPY);
  const lang = useLang();
  const [slot, setSlot] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [score, setScore] = useState('');
  const [error, setError] = useState<UiError | null>(null);
  const [applying, setApplying] = useState(false);
  const target = terms.find(t => t.slot === slot) ?? terms[0] ?? null;
  if (!target) return null;
  const pick = (next: number) => {
    const term = terms.find(t => t.slot === next);
    setSlot(next);
    setName(term?.term ?? '');
    setScore(term ? String(term.score) : '');
    setError(null);
  };
  const nameValue = slot === null ? target.term : name;
  const scoreValue = slot === null ? String(target.score) : score;
  const patch: TermPatch = {};
  if (nameValue.trim() !== target.term) patch.name = nameValue.trim();
  if (scoreValue.trim() !== String(target.score)) patch.score = Number(scoreValue.trim());
  const changed = patch.name !== undefined || patch.score !== undefined;
  const apply = async () => {
    setApplying(true);
    const result = await onApply(target.slot, patch);
    setApplying(false);
    setError(result);
    if (!result) setSlot(null);
  };
  const field = 'rounded-md border border-line-strong bg-panel px-2 py-1 font-mono text-sm text-strong';
  return (
    <div className="ci-tone ci-tone-info mt-3 space-y-2 rounded-md border border-info-700/50 bg-info-950/30 p-3" id="live-editor">
      <div className="text-sm font-semibold text-strong">
        {c.title}<Help term="liveEdit" />
      </div>
      <div className="flex flex-wrap items-end gap-3 text-sm text-label">
        <label className="flex flex-col gap-1">
          {c.term}
          <select id="live-term" className={field} value={target.slot} onChange={e => pick(Number(e.target.value))}>
            {terms.map(t => <option key={t.slot} value={t.slot}>{t.term}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          {c.name}
          <input id="live-name" className={`${field} w-36`} value={nameValue} maxLength={31} spellCheck={false}
            onChange={e => { if (slot === null) pick(target.slot); setName(e.target.value.toLowerCase()); }} />
        </label>
        <label className="flex flex-col gap-1">
          {c.score}
          <input id="live-score" className={`${field} w-32`} value={scoreValue} inputMode="numeric"
            onChange={e => { if (slot === null) pick(target.slot); setScore(e.target.value); }} />
        </label>
        <Button id="live-apply" variant="primary" disabled={!changed || applying} onClick={() => void apply()}>
          {applying ? c.waiting : c.write}
        </Button>
      </div>
      {error && <p className="text-xs text-danger-200" role="alert" id="live-error" title={`${error.name}: ${error.message}`}>{explainError(error, lang).text}</p>}
      <ul className="list-disc space-y-1 pl-4 text-xs text-muted">
        <li>
          {strategy === 0 ? c.byDegree : c.byScore}
        </li>
        <li>{c.pending}</li>
        <li>{c.rename}</li>
        {recorded && <li>{c.recorded}</li>}
      </ul>
      {edits.length > 0 && (
        <div className="text-xs text-faint" id="live-edits">
          {c.inMemory(edits.map(e => c.edit(e.step, e.term, e.field, e.from, e.to)).join('; '))}
        </div>
      )}
    </div>
  );
}
