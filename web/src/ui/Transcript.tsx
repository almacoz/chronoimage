import { useEffect, useRef } from 'react';
import type { TranscriptEntry } from '../runtime/api.js';
import { useLang } from './i18n.js';
import { describeEntry } from './transcriptText.js';

/** Session log in the spirit of the Smalltalk Transcript: what happened, in order, as measured. */
export function Transcript({ entries }: { entries: TranscriptEntry[] }) {
  const lang = useLang();
  const end = useRef<HTMLLIElement | null>(null);
  const last = entries.at(-1)?.seq;
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [last]);
  return (
    <ol id="transcript" className="max-h-72 space-y-0.5 overflow-y-auto rounded-md bg-inset/70 p-2 font-mono text-[11px] leading-relaxed">
      {entries.length === 0 && <li className="text-faint">{lang === 'es' ? 'Nada todavía.' : 'Nothing yet.'}</li>}
      {entries.map(entry => {
        const { text, tone } = describeEntry(entry, lang);
        return (
          <li key={entry.seq} className={tone === 'error' ? 'ci-mark-danger text-danger-300' : tone === 'event' ? 'ci-mark-event text-accent-200' : 'text-muted'}>
            <span className="text-faint">{(entry.at / 1000).toFixed(1).padStart(6)}s </span>{text}
          </li>
        );
      })}
      <li ref={end} aria-hidden="true" />
    </ol>
  );
}
