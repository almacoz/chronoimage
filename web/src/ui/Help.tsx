import { useId, useRef, useState } from 'react';
import { HELP, HELP_LABEL, type HelpTerm } from './helpText.js';
import { useLang } from './i18n.js';

/**
 * A "?" button with a short tooltip. Opens on hover, focus or click, closes on
 * Escape, blur or leaving; the text is the button's accessible description.
 */
export function Help({ term }: { term: HelpTerm }) {
  const lang = useLang();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [alignRight, setAlignRight] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  const show = () => {
    const rect = button.current?.getBoundingClientRect();
    setAlignRight(rect ? rect.left > window.innerWidth / 2 : false);
    setOpen(true);
  };
  return (
    <span className="relative inline-flex align-middle" onMouseEnter={show} onMouseLeave={() => setOpen(false)}>
      <button
        ref={button}
        type="button"
        data-help={term}
        aria-label={lang === 'es' ? `¿Qué es ${HELP_LABEL.es[term]}?` : `What is ${HELP_LABEL.en[term]}?`}
        aria-describedby={id}
        className="ci-help ml-1 inline-flex h-4 w-4 items-center justify-center rounded-pill border border-line-strong text-[10px] leading-none font-semibold text-muted normal-case hover:text-strong focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent-400"
        onClick={show}
        onFocus={show}
        onBlur={() => setOpen(false)}
        onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}
      >
        ?
      </button>
      <span
        role="tooltip"
        id={id}
        className={`ci-tooltip absolute top-full z-40 mt-1.5 w-64 rounded-md border border-line-strong bg-raised px-2.5 py-1.5 text-left font-sans text-xs leading-snug font-normal tracking-normal text-body normal-case shadow-lg ${alignRight ? 'right-0' : 'left-0'} ${open ? '' : 'hidden'}`}
      >
        {HELP[lang][term]}
      </span>
    </span>
  );
}
