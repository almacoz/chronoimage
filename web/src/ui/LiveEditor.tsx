import { useState } from 'react';
import type { LiveEdit } from '../runtime/runtime.js';
import type { TermPatch, TermSlot } from '../runtime/termTable.js';
import { Help } from './Help.js';
import { Button } from './Panel.js';
import type { UiError } from './useRuntime.js';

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
        Edit the live instance<Help term="liveEdit" label="a live edit" />
      </div>
      <div className="flex flex-wrap items-end gap-3 text-sm text-label">
        <label className="flex flex-col gap-1">
          term
          <select id="live-term" className={field} value={target.slot} onChange={e => pick(Number(e.target.value))}>
            {terms.map(t => <option key={t.slot} value={t.slot}>{t.term}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          name
          <input id="live-name" className={`${field} w-36`} value={nameValue} maxLength={31} spellCheck={false}
            onChange={e => { if (slot === null) pick(target.slot); setName(e.target.value.toLowerCase()); }} />
        </label>
        <label className="flex flex-col gap-1">
          score
          <input id="live-score" className={`${field} w-32`} value={scoreValue} inputMode="numeric"
            onChange={e => { if (slot === null) pick(target.slot); setScore(e.target.value); }} />
        </label>
        <Button id="live-apply" variant="primary" disabled={!changed || applying} onClick={() => void apply()}>
          {applying ? 'Waiting for the safepoint…' : 'Write into memory'}
        </Button>
      </div>
      {error && <p className="text-xs text-danger-200" role="alert" id="live-error">{error.name}: {error.message}</p>}
      <ul className="list-disc space-y-1 pl-4 text-xs text-muted">
        <li>
          {strategy === 0
            ? 'This branch ranks by degree, which the agent recounts from its edges every step: a new score is kept but does not move the term. A new name shows up in the next question.'
            : 'This branch ranks by score, which the agent keeps adding to: a new score moves the term in the next step\'s ranking. A new name shows up in the next question.'}
        </li>
        <li>The question already asked at this step was made before the edit; the next step uses the edited memory. The snapshot of this step is re-captured, so a saved image carries the edit.</li>
        <li>A renamed entry keeps its edges and score. The agent finds terms by hashing their text, so later occurrences of either word go to a separate entry.</li>
        {recorded && <li>In Recorded mode, the first question the edited memory asks has no recorded answer: the run stops there until Live is on.</li>}
      </ul>
      {edits.length > 0 && (
        <div className="text-xs text-faint" id="live-edits">
          In this memory: {edits.map(e => `step ${e.step} "${e.term}" ${e.field} ${e.from} → ${e.to}`).join('; ')}.
        </div>
      )}
    </div>
  );
}
