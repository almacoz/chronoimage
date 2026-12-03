import { explainError } from './errorExplain.js';
import { useCopy, useLang } from './i18n.js';
const en = { detail: 'Technical detail' };
const es: typeof en = { detail: 'Detalle técnico' };
const COPY = { en, es };
/**
 * A refusal next to the field that caused it (the live editor, the word search): the sentence from `explainError`, and the technical name
 * and message folded below it. The same two parts as `ErrorNotice`, without its button and its frame.
 */
export function InlineError({ error, id }: { error: { name: string; message: string }; id: string }) {
  const c = useCopy(COPY);
  const e = explainError(error, useLang());
  return (
    <div className="space-y-1">
      <p className="text-xs text-danger-200" role="alert" id={id}>{e.text}</p>
      <details className="text-xs text-muted">
        <summary className="cursor-pointer">{c.detail}</summary>
        <div className="mt-1 font-mono break-all">{e.detail}</div>
      </details>
    </div>
  );
}
