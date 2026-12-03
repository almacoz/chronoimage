import type { LiveEdit } from '../runtime/runtime.js';
import { explainError, type ErrorAction } from './errorExplain.js';
import { useCopy, useLang } from './i18n.js';
import { Button, Notice } from './Panel.js';
import { PlainError } from './PlainError.js';
const en = { detail: 'Technical detail', dismiss: 'dismiss' };
const es: typeof en = { detail: 'Detalle técnico', dismiss: 'cerrar' };
const COPY = { en, es };
/**
 * An error as a person should meet it: a sentence of what happened and why, the button that resolves it when there is one, and the
 * technical name folded away. A question with no recorded answer (LiveRequired) keeps its own message. The same error is shown once: the
 * page decides where (see `errorKey`), this component only draws it.
 */
export function ErrorNotice({ error, id, pending, edits, onAction, onDismiss }: {
  error: { name: string; message: string };
  id?: string;
  pending?: { prompt: string } | null;
  edits?: LiveEdit[];
  onAction: (action: ErrorAction) => void;
  onDismiss?: () => void;
}) {
  const c = useCopy(COPY);
  const lang = useLang();
  if (error.name === 'LiveRequired') {
    return (
      <Notice tone="error" id={id}>
        <div className="flex items-start justify-between gap-3">
          <span><PlainError error={error} pending={pending ?? null} edits={edits ?? []} /></span>
          {onDismiss && <button type="button" className="text-xs underline" onClick={onDismiss}>{c.dismiss}</button>}
        </div>
      </Notice>
    );
  }
  const e = explainError(error, lang);
  return (
    <Notice tone="error" id={id}>
      <div className="space-y-2" data-error={error.name === 'InvalidAction' ? 'invalid-action' : 'error'}>
        <div className="flex items-start justify-between gap-3">
          <p className="error-text">{e.text}</p>
          {onDismiss && <button type="button" className="shrink-0 text-xs underline" onClick={onDismiss}>{c.dismiss}</button>}
        </div>
        {e.action && <Button id="error-action" variant="primary" onClick={() => onAction(e.action!.id)}>{e.action.label}</Button>}
        <details className="text-xs">
          <summary className="cursor-pointer">{c.detail}</summary>
          <div className="mt-1 font-mono break-all">{e.detail}</div>
        </details>
      </div>
    </Notice>
  );
}
