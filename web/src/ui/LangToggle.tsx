import type { Lang } from './i18n.js';

/** ENG / ESP. English is the default; the choice is kept in the URL and in localStorage. */
export function LangToggle({ lang, onChange }: { lang: Lang; onChange: (lang: Lang) => void }) {
  const option = (value: Lang, label: string, name: string) => (
    <button
      id={`lang-${value}`}
      type="button"
      lang={value}
      aria-pressed={lang === value}
      aria-label={name}
      onClick={() => onChange(value)}
      className={`px-2 py-1 ${lang === value ? 'ci-selected bg-raised-strong text-title' : 'text-label hover:bg-raised-strong'}`}
    >
      {label}
    </button>
  );
  return (
    <div id="lang-toggle" role="group" aria-label={lang === 'es' ? 'Idioma de la interfaz' : 'Interface language'}
      className="ci-button flex overflow-hidden rounded-md border border-line-strong bg-raised font-mono text-xs">
      {option('en', 'ENG', 'English')}
      {option('es', 'ESP', 'Español')}
    </div>
  );
}
