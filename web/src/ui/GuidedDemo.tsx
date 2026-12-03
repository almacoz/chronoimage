import type { ReactNode } from 'react';
import { useLang } from './i18n.js';
import { Button } from './Panel.js';

export interface DemoStep {
  id: string;
  title: string;
  detail: ReactNode;
  /** Performs the real operation; omitted for a manual step. */
  run?: () => Promise<void>;
  done: boolean;
}

/** Task 19: the story in order, each button doing the real operation. */
export function GuidedDemo({ steps, busy }: { steps: DemoStep[]; busy: boolean }) {
  const doIt = useLang() === 'es' ? 'Hazlo' : 'Do it';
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
            {step.run && active && (
              <Button id={`demo-${step.id}`} variant="primary" disabled={busy} onClick={() => void step.run!()}>{doIt}</Button>
            )}
          </li>
        );
      })}
    </ol>
  );
}
