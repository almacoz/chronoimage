import type { LiveEdit } from '../runtime/runtime.js';
import { useCopy } from './i18n.js';
import { describeRequired } from './questionWords.js';
const en = {
  withEdit: (words: string) => `This question uses your edit («${words}»); there is no recorded answer for it, which shows that the agent changed. Turn on Live LLM so the AI answers it.`,
  without: 'There is no recorded answer for this question. Turn on Live LLM so the AI answers it.',
  detail: 'Technical detail',
  hash: 'request fingerprint (SHA-256)',
};
const es: typeof en = {
  withEdit: (words: string) => `Esta pregunta usa tu edición («${words}»); no hay respuesta grabada para ella, lo que muestra que el agente cambió. Activa el LLM en vivo para que la IA la responda.`,
  without: 'No hay respuesta grabada para esta pregunta. Activa el LLM en vivo para que la IA la responda.',
  detail: 'Detalle técnico',
  hash: 'huella de la petición (SHA-256)',
};
const COPY = { en, es };
/**
 * An error as the page shows it. A LiveRequired (a question with no recorded answer) is said in plain words, naming the user's edit
 * when the unanswered question carries one, with the request fingerprint in a folded detail. Any other error is shown as it is.
 */
export function PlainError({ error, pending, edits }: { error: { name: string; message: string }; pending: { prompt: string } | null; edits: LiveEdit[] }) {
  const c = useCopy(COPY);
  const required = describeRequired(error, pending, edits);
  if (!required) return <>{error.name}: {error.message}</>;
  return (
    <span data-plain-error="live-required">
      {required.edited.length > 0 ? c.withEdit(required.edited.join(', ')) : c.without}
      <details className="mt-1 text-xs">
        <summary className="cursor-pointer">{c.detail}</summary>
        <div className="font-mono break-all">{error.name}: {required.hash ? `${c.hash} ${required.hash}` : error.message}</div>
      </details>
    </span>
  );
}
