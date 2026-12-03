import { useState } from 'react';
import type { BranchId } from '../runtime/api.js';
import type { TermSearch as Result } from '../runtime/termSearch.js';
import { int } from './format.js';
import { explainError } from './errorExplain.js';
import { useCopy, useLang } from './i18n.js';
import { Button } from './Panel.js';
import type { UiError } from './useRuntime.js';
const en = {
  title: 'Search the memory over time',
  hint: 'Where a word is at every step: its score, its degree, its place in the top 10 and the piece (chunk) holding its row. Read-only: it only reads the saved copies, with no AI call.',
  label: 'word',
  search: 'Search',
  absent: (word: string) => `"${word}" is not in the memory at any step of this branch.`,
  head: { step: 'step', term: 'as written', score: 'score', degree: 'degree', place: 'top 10' },
  notThere: 'not yet in memory',
  place: (rank: number) => `#${rank}`,
  outside: 'outside',
  entered: (step: number) => `◆ entered the top 10 at step ${step}`,
  left: (step: number) => `◆ left the top 10 at step ${step}`,
  neverTop: 'It was never in the top 10.',
  row: (slot: number, offset: string, chunk: number) => `Its row is slot ${slot}, byte ${offset}, in chunk ${chunk}.`,
  renamed: (list: string) => `Followed by its row, not by its text: it was renamed (${list}), and the search keeps following the same row.`,
  other: 'Another row now holds the same text; the search did not follow it.',
  stepMark: '◆',
};
const es: typeof en = {
  title: 'Buscar en la memoria a lo largo del tiempo',
  hint: 'Dónde está una palabra en cada paso: su score, su grado, su puesto en el top 10 y el trozo (chunk) donde vive su fila. Solo lectura: solo lee las copias guardadas, sin llamar a la IA.',
  label: 'palabra',
  search: 'Buscar',
  absent: (word: string) => `"${word}" no está en la memoria en ningún paso de esta rama.`,
  head: { step: 'paso', term: 'como está escrita', score: 'score', degree: 'grado', place: 'top 10' },
  notThere: 'aún no está en memoria',
  place: (rank: number) => `#${rank}`,
  outside: 'fuera',
  entered: (step: number) => `◆ entró al top 10 en el paso ${step}`,
  left: (step: number) => `◆ salió del top 10 en el paso ${step}`,
  neverTop: 'Nunca estuvo en el top 10.',
  row: (slot: number, offset: string, chunk: number) => `Su fila es el slot ${slot}, byte ${offset}, en el chunk ${chunk}.`,
  renamed: (list: string) => `Se siguió por su fila, no por su texto: fue renombrada (${list}) y la búsqueda sigue la misma fila.`,
  other: 'Otra fila tiene ahora el mismo texto; la búsqueda no la siguió.',
  stepMark: '◆',
};
const COPY = { en, es };
/**
 * A read-only search of one word through every snapshot of a branch. It never writes: it asks the Worker, which reads the saved copies.
 * The step where the word entered the top 10 and the step where it left are marked with a symbol and an underline, not only a color.
 */
export function TermSearch({ branch, onSearch }: { branch: BranchId; onSearch: (branch: BranchId, word: string) => Promise<Result | UiError> }) {
  const c = useCopy(COPY);
  const lang = useLang();
  const [word, setWord] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setError(null);
    const out = await onSearch(branch, word);
    setBusy(false);
    if ('rows' in out) setResult(out);
    else {
      setResult(null);
      setError(out);
    }
  };
  const field = 'rounded-md border border-line-strong bg-panel px-2 py-1 font-mono text-sm text-strong';
  return (
    <div className="mt-4 space-y-2 rounded-md border border-line bg-inset/30 p-3" id="term-search-panel">
      <div className="text-sm font-semibold text-strong">{c.title}</div>
      <p className="text-xs text-muted">{c.hint}</p>
      <div className="flex flex-wrap items-end gap-3 text-sm text-label">
        <label className="flex flex-col gap-1">
          {c.label}
          <input id="term-search" className={`${field} w-44`} value={word} maxLength={31} spellCheck={false}
            onChange={e => setWord(e.target.value.toLowerCase())}
            onKeyDown={e => { if (e.key === 'Enter' && word.trim() && !busy) void run(); }} />
        </label>
        <Button id="term-search-go" disabled={busy || word.trim() === ''} onClick={() => void run()}>{c.search}</Button>
      </div>
      {error && <p className="text-xs text-danger-200" role="alert" id="term-search-error" title={`${error.name}: ${error.message}`}>{explainError(error, lang).text}</p>}
      {result && result.slot === null && <p id="term-search-absent" data-word={result.word} className="text-sm text-body">{c.absent(result.word)}</p>}
      {result && result.slot !== null && (
        <div id="term-search-result" data-word={result.word} data-slot={result.slot} data-chunk={result.chunk} className="space-y-2">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-faint">
                <th className="py-1 font-normal">{c.head.step}</th>
                <th className="py-1 font-normal">{c.head.term}</th>
                <th className="py-1 text-right font-normal">{c.head.score}</th>
                <th className="py-1 text-right font-normal">{c.head.degree}</th>
                <th className="py-1 text-right font-normal">{c.head.place}</th>
                <th className="py-1 font-normal" />
              </tr>
            </thead>
            <tbody className="font-mono">
              {result.rows.map(r => (
                <tr key={r.step} className="border-t border-line" data-step={r.step} data-rank={r.rank ?? ''} data-found={r.found}>
                  <td className="py-0.5 text-faint">{r.step}</td>
                  <td className="py-0.5 text-strong">{r.found ? r.term : <span className="text-faint">{c.notThere}</span>}</td>
                  <td className="py-0.5 text-right text-label">{r.found ? int(r.score) : '—'}</td>
                  <td className="py-0.5 text-right text-label">{r.found ? int(r.degree) : '—'}</td>
                  <td className="py-0.5 text-right text-label">{r.found ? (r.rank === null ? c.outside : c.place(r.rank)) : '—'}</td>
                  <td className="py-0.5 pl-3 text-xs text-strong underline decoration-2 underline-offset-2">
                    {r.step === result.enteredTop10 && <span data-mark="entered">{c.entered(r.step)}</span>}
                    {r.step === result.leftTop10 && <span data-mark="left">{c.left(r.step)}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {result.enteredTop10 === null && <p className="text-xs text-muted">{c.neverTop}</p>}
          <p className="text-xs text-muted" id="term-search-row">{c.row(result.slot, int(result.byteOffset ?? 0), result.chunk ?? 0)}</p>
          {result.renames.length > 0 && (
            <p className="text-xs text-strong" id="term-search-renamed">{c.renamed(result.renames.map(r => `${r.from} → ${r.to}, step ${r.step}`).join('; '))}</p>
          )}
          {result.sameTextElsewhere && <p className="text-xs text-muted">{c.other}</p>}
        </div>
      )}
    </div>
  );
}
