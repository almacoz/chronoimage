import { useEffect, useRef } from 'react';
import { useCopy, useLang } from './i18n.js';
import { narratorHere, type Narration } from './narration.js';
const en = { label: 'What just happened' };
const es: typeof en = { label: 'Qué acaba de pasar' };
const COPY = { en, es };
/**
 * The strip under the demo bar that says, in plain words, what the last action did and gives the way to see it. It is a live region, so a
 * screen reader hears each new sentence once. "Look at it here →" scrolls to the panel and frames it with the demo's red frame.
 */
export function Narrator({ narration, onLook }: { narration: Narration | null; onLook: (panel: string) => void }) {
  const c = useCopy(COPY);
  const lang = useLang();
  const shown = useRef<number | null>(null);
  useEffect(() => {
    shown.current = narration?.seq ?? null;
  }, [narration?.seq]);
  if (!narration) return null;
  return (
    <div id="narrator" data-seq={narration.seq} data-panel={narration.panel} className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-6 py-2 text-sm">
      <span className="text-xs font-semibold tracking-wide text-muted uppercase">{c.label}</span>
      <p id="narrator-text" role="status" aria-live="polite" className="min-w-0 flex-1 text-body">{narration.text}</p>
      <button id="narrator-look" type="button" className="shrink-0 text-accent-300 underline" onClick={() => onLook(narration.panel)}>{narratorHere(lang)}</button>
    </div>
  );
}
