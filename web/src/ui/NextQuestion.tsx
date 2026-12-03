import type { LiveEdit } from '../runtime/runtime.js';
import { useCopy } from './i18n.js';
import { parseQuestion } from './questionWords.js';
const en = {
  title: 'Next question to the AI',
  none: 'The agent has no question waiting: it has finished.',
  mine: (words: string) => `It uses your edit (${words}).`,
  notYet: 'None of your edits is in this question yet. The question already asked was made before the edit; press Step and it is asked again from the edited memory.',
  plain: 'This is the question the agent will send to the AI at the next step.',
};
const es: typeof en = {
  title: 'Siguiente pregunta a la IA',
  none: 'El agente no tiene una pregunta esperando: terminó.',
  mine: (words: string) => `Usa tu edición (${words}).`,
  notYet: 'Ninguna de tus ediciones está todavía en esta pregunta. La pregunta ya hecha se formó antes de la edición; pulsa Paso y se vuelve a hacer desde la memoria editada.',
  plain: 'Esta es la pregunta que el agente enviará a la IA en el siguiente paso.',
};
const COPY = { en, es };
/**
 * The branch's pending question (its prompt), with the words that come from the user's live edits highlighted. It is read from the
 * branch as it is, so it changes by itself when a step is taken. Marked words carry a symbol and an underline, not only a color.
 */
export function NextQuestion({ prompt, edits }: { prompt: string | null; edits: LiveEdit[] }) {
  const c = useCopy(COPY);
  if (prompt === null) return <p id="next-question" className="mt-3 text-xs text-faint">{c.none}</p>;
  const q = parseQuestion(prompt, edits);
  const mine = q.words.filter(w => w.edited).map(w => w.text);
  return (
    <div id="next-question" className="mt-3 space-y-1 rounded-md border border-line bg-inset/30 p-3" data-edited={mine.length}>
      <div className="text-xs font-semibold text-muted uppercase">{c.title}</div>
      <p className="font-mono text-sm break-words text-body" id="next-question-text">
        {q.words.length === 0 ? prompt : (
          <>
            {q.before}
            {q.words.map((w, i) => (
              <span key={i}>
                {i > 0 && ', '}
                {w.edited ? <mark data-edited-word className="ci-mark-edit rounded-sm bg-accent-900/60 px-0.5 font-semibold text-strong underline decoration-2 underline-offset-2">◆{w.text}</mark> : w.text}
              </span>
            ))}
            {q.after}
          </>
        )}
      </p>
      {edits.length > 0 && <p className="text-xs text-muted" id="next-question-note">{mine.length > 0 ? c.mine(mine.join(', ')) : c.notYet}</p>}
      {edits.length === 0 && <p className="text-xs text-faint">{c.plain}</p>}
    </div>
  );
}
