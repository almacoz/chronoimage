import { useState, type ReactNode } from 'react';
import { useCopy } from './i18n.js';
import { Button } from './Panel.js';

export interface DemoStep {
  id: string;
  title: string;
  detail: ReactNode;
  /** Performs the real operation; omitted for a manual step. */
  run?: () => Promise<void>;
  /** Button text when the step has more than one action (e.g. "Fork", then "Run both"). */
  action?: string;
  /** Why the step's action is not offered right now (it would fail): shown instead of the button. */
  blocked?: string;
  /** The step ends with something the user does outside this page (open the file in another window): shown once the button has run. */
  manual?: boolean;
  done: boolean;
}

const en = {
  doIt: 'Do it',
  manual: 'Manual step: download the .chrono file in the Image panel, open this page in a private window and drop the file there.',
  copyUrl: 'Copy page URL',
  copied: 'URL copied',
  copyFailed: 'Copy failed; copy it from the address bar',
  bar: 'Guided demo',
  next: 'Next:',
  allDone: 'All steps done',
};
const es: typeof en = {
  doIt: 'Hazlo',
  manual: 'Paso manual: descarga el archivo .chrono en el panel Imagen, abre esta página en una ventana privada y suelta ahí el archivo.',
  copyUrl: 'Copiar URL de la página',
  copied: 'URL copiada',
  copyFailed: 'No se pudo copiar; cópiala de la barra de direcciones',
  bar: 'Demo guiada',
  next: 'Siguiente:',
  allDone: 'Todos los pasos hechos',
};
const COPY = { en, es };

function CopyUrl() {
  const c = useCopy(COPY);
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = () => {
    navigator.clipboard.writeText(location.href).then(() => setState('copied'), () => setState('failed'));
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button id="demo-copy-url" onClick={copy}>{c.copyUrl}</Button>
      {state !== 'idle' && <span className="text-xs text-muted" role="status">{state === 'copied' ? c.copied : c.copyFailed}</span>}
    </div>
  );
}

/** Task 19: the story in order, each button doing the real operation. */
export function GuidedDemo({ steps, busy }: { steps: DemoStep[]; busy: boolean }) {
  const c = useCopy(COPY);
  const current = steps.findIndex(s => !s.done);
  return (
    <ol id="guided-demo" className="grid gap-2 md:grid-cols-4 xl:grid-cols-7">
      {steps.map((step, i) => {
        const active = i === current;
        return (
          <li key={step.id} data-demo-step={step.id} className={`rounded-lg border p-3 ${step.done ? 'ci-tone-ok border-ok-700/50 bg-ok-950/20' : active ? 'ci-selected border-accent-500/60 bg-accent-950/30' : 'border-line bg-panel/40'}`}>
            <div className="mb-1 flex items-center gap-2 text-xs font-semibold text-muted">
              <span className={`flex h-5 w-5 items-center justify-center rounded-pill font-mono ${step.done ? 'bg-ok-700 text-on-fill' : active ? 'bg-accent-600 text-on-fill' : 'bg-raised'}`}>{step.done ? '✓' : i + 1}</span>
              {step.title}
            </div>
            <p className="mb-2 text-xs text-muted">{step.detail}</p>
            {step.run && active && step.blocked && <p id={`demo-${step.id}-blocked`} className="text-xs text-warn-300">{step.blocked}</p>}
            {step.run && active && !step.blocked && (
              <Button id={`demo-${step.id}`} variant="primary" disabled={busy} onClick={() => void step.run!()}>{step.action ?? c.doIt}</Button>
            )}
            {step.manual && step.done && (
              <div className="space-y-2" id={`demo-${step.id}-manual`}>
                <p className="text-xs text-body">{c.manual}</p>
                <CopyUrl />
              </div>
            )}
            {!step.run && !step.manual && active && (
              <div className="space-y-2" id={`demo-${step.id}-manual`}>
                <p className="text-xs text-body">{c.manual}</p>
                <CopyUrl />
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The same steps as a slim bar that stays at the top of the viewport, since
 * each "Do it" scrolls to its result and the full Guided demo panel leaves the
 * screen. Its button runs the same action as the panel's.
 */
export function DemoBar({ steps, busy, children }: { steps: DemoStep[]; busy: boolean; children?: ReactNode }) {
  const c = useCopy(COPY);
  const current = steps.findIndex(s => !s.done);
  const next = current >= 0 ? steps[current] : null;
  return (
    <nav id="demo-bar" aria-label={c.bar} className="ci-menubar sticky top-0 z-30 border-b border-line bg-canvas/95 backdrop-blur">
      <div className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-x-3 gap-y-1 px-6 py-2">
        <ol className="flex flex-wrap items-center gap-1.5">
          {steps.map((step, i) => (
            <li
              key={step.id}
              data-bar-step={step.id}
              aria-current={i === current ? 'step' : undefined}
              className={`flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs ${step.done ? 'ci-tone-ok border-ok-700/50 text-ok-300' : i === current ? 'ci-selected border-accent-500/60 bg-accent-950/40 text-title' : 'border-line text-muted'}`}
            >
              <span className="font-mono">{step.done ? '✓' : i + 1}</span>
              <span className="hidden lg:inline">{step.title}</span>
            </li>
          ))}
        </ol>
        <div className="ml-auto flex items-center gap-2 text-xs text-muted">
          {next ? (
            <>
              <span>{c.next} <strong className="text-strong">{next.title}</strong></span>
              {next.run && !next.blocked && <Button id={`demo-bar-${next.id}`} variant="primary" disabled={busy} onClick={() => void next.run!()}>{next.action ?? c.doIt}</Button>}
            </>
          ) : <span>{c.allDone}</span>}
        </div>
      </div>
      {children}
    </nav>
  );
}
