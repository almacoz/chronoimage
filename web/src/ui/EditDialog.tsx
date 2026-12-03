import { useEffect, useRef } from 'react';
import { TOP_TERMS } from '../runtime/state.js';
import type { EditDialogData } from './editDialogData.js';
import { int } from './format.js';
import { runtimeText, useCopy, useLang } from './i18n.js';
import { Button } from './Panel.js';
import { parseQuestion } from './questionWords.js';
const en = {
  title: "Your edit changed the agent's question",
  branch: (name: string) => name,
  renamed: (from: string, to: string, step: number) => `You renamed «${from}» → «${to}» in the agent's memory, at step ${step}.`,
  score: (term: string, from: string, to: string, step: number) => `You changed the score of «${term}» from ${from} to ${to} in the agent's memory, at step ${step}.`,
  read: (step: number, words: number, word: string) => `At step ${step}, the agent read its own table, chose its ${words} words and wrote the question for the AI including «${word}»:`,
  stopped: 'You are in Recorded mode and there is no recorded answer for this question, so the agent stopped. That shows the edit changed what the agent thinks.',
  ask: 'Ask the AI live',
  askNote: 'Sends this question to the model provider and spends credit.',
  askWhy: (reason: string) => `Not available: ${reason}`,
  close: 'Close',
  detail: 'Technical detail',
  hash: 'question fingerprint (SHA-256)',
  technical: 'LiveRequired',
};
const es: typeof en = {
  title: 'Tu edición cambió la pregunta del agente',
  branch: (name: string) => name,
  renamed: (from: string, to: string, step: number) => `Renombraste «${from}» → «${to}» en la memoria del agente, en el paso ${step}.`,
  score: (term: string, from: string, to: string, step: number) => `Cambiaste el score de «${term}» de ${from} a ${to} en la memoria del agente, en el paso ${step}.`,
  read: (step: number, words: number, word: string) => `En el paso ${step}, el agente leyó su propia tabla, eligió sus ${words} palabras y escribió la pregunta para la IA incluyendo «${word}»:`,
  stopped: 'Estás en modo Grabado y no hay respuesta grabada para esta pregunta, así que el agente se detuvo. Eso prueba que la edición cambió lo que el agente piensa.',
  ask: 'Preguntarle a la IA en vivo',
  askNote: 'Envía esta pregunta al proveedor del modelo y gasta crédito.',
  askWhy: (reason: string) => `No disponible: ${reason}`,
  close: 'Cerrar',
  detail: 'Detalle técnico',
  hash: 'huella de la pregunta (SHA-256)',
  technical: 'LiveRequired',
};
const COPY = { en, es };
/**
 * The one window that explains a stop caused by the user's own edit. It is a native modal <dialog>: the browser keeps the focus inside it,
 * makes the rest of the page inert and gives it its dialog role, and Escape or the Close button leaves the branch stopped, as before.
 * Every value in it (the words, the steps, the question, the fingerprint) comes from the stopped branch; nothing is typed in.
 */
export function EditDialog({ data, branchName, liveAvailable, liveReason, busy, onAskLive, onClose }: {
  data: EditDialogData;
  /** The branch's name, shown when it is not the main run. */
  branchName: string | null;
  liveAvailable: boolean;
  liveReason: string | null;
  busy: boolean;
  onAskLive: () => void;
  onClose: () => void;
}) {
  const c = useCopy(COPY);
  const lang = useLang();
  const ref = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const q = parseQuestion(data.prompt, [{ ...{ branch: '', slot: 0, captureMs: 0, changedChunks: 0, chunks: [] as number[] }, step: data.edit.step, term: data.word, field: 'name', from: '', to: data.word }]);
  const edit = data.edit;
  return (
    <dialog
      ref={ref}
      id="edit-dialog"
      aria-labelledby="edit-dialog-title"
      aria-describedby="edit-dialog-body"
      onCancel={e => { e.preventDefault(); onClose(); }}
      className="ci-panel m-auto w-[min(42rem,calc(100%-2rem))] rounded-xl border border-line-strong bg-panel p-0 text-body shadow-2xl backdrop:bg-black/60"
    >
      <div className="space-y-3 p-5" id="edit-dialog-body">
        <h2 id="edit-dialog-title" className="text-base font-semibold text-title">{c.title}</h2>
        {branchName && <p className="text-xs text-muted" id="edit-dialog-branch">{branchName}</p>}
        <p id="edit-dialog-edit" className="text-sm">
          {edit.kind === 'name' ? c.renamed(edit.from, edit.to, edit.step) : c.score(edit.term, int(edit.from), int(edit.to), edit.step)}
        </p>
        <p className="text-sm" id="edit-dialog-read">{c.read(data.nextStep, TOP_TERMS, data.word)}</p>
        <p className="rounded-md border border-line bg-inset/30 p-3 font-mono text-sm break-words text-body" id="edit-dialog-question">
          {q.words.length === 0 ? data.prompt : (
            <>
              {q.before}
              {q.words.map((w, i) => (
                <span key={i}>
                  {i > 0 && ', '}
                  {w.edited ? <mark data-edited-word className="ci-mark-edit rounded-sm bg-accent-600 px-1 font-semibold text-on-fill underline decoration-2 underline-offset-2">◆{w.text}</mark> : w.text}
                </span>
              ))}
              {q.after}
            </>
          )}
        </p>
        <p className="text-sm" id="edit-dialog-stopped">{c.stopped}</p>
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Button id="edit-dialog-live" variant="primary" disabled={busy || !liveAvailable} onClick={onAskLive}>{c.ask}</Button>
            <Button id="edit-dialog-close" onClick={onClose}>{c.close}</Button>
          </div>
          <p className="text-xs text-muted" id="edit-dialog-live-note">
            {liveAvailable ? c.askNote : c.askWhy(runtimeText(lang, liveReason ?? 'Live is unavailable'))}
          </p>
        </div>
        <details className="text-xs text-muted" id="edit-dialog-detail">
          <summary className="cursor-pointer">{c.detail}</summary>
          <div className="mt-1 font-mono break-all">{c.technical}: {c.hash} {data.requestHash}</div>
        </details>
      </div>
    </dialog>
  );
}
