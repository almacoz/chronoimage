import type { ReactNode } from 'react';
import type { AppState } from '../runtime/api.js';
import { WORK_FACTOR_CHOICES } from './constants.js';
import { shortHash } from './format.js';
import { Help } from './Help.js';
import { runtimeText, useLang, type Lang } from './i18n.js';
import { LangToggle } from './LangToggle.js';
import { Notice } from './Panel.js';
import { ThemeToggle } from './ThemeToggle.js';

const en = {
  hook: "Inspect, rewind and hand over an AI agent's whole memory: Smalltalk-80's image, rescued for auditing AI agents.",
  trace: 'A trace shows what an agent said. An image shows what it had in memory when it said it.',
  untouched: 'The AI model is never touched: we capture the memory of the program that uses it.',
  moreDetail: 'More detail',
  tagline: "A WebAssembly agent whose whole memory is snapshotted after every step: Smalltalk's image idea, brought back. Smalltalk saved the whole running system in one file and resumed it later; today's compiled-file tooling gave that up, so a stopped program loses its state.",
  labelTitle: 'Live only if every LLM answer in this run came from the provider; otherwise Recorded.',
  live: 'LIVE',
  recorded: 'RECORDED',
  liveTitle: 'Use the live LLM through /api/llm (spends credit)',
  liveLlm: 'Live LLM',
  workFactor: 'Work factor',
  moduleTitle: (hash: string) => `Guest module SHA-256 ${hash}`,
  module: (short: string) => `module ${short}`,
  fromImage: 'from an image',
  needsLive: 'Needs Live.',
  switched: (reason: string): ReactNode => `Switched to Recorded: ${reason}`,
  liveOff: (reason: string): ReactNode => `Live is off: ${reason}. Recorded mode needs no network.`,
};
const es: typeof en = {
  hook: 'Inspecciona, rebobina y entrega la memoria completa de un agente de IA: la imagen de Smalltalk-80, rescatada para auditar agentes.',
  trace: 'Una traza muestra lo que el agente dijo. Una imagen muestra lo que tenía en memoria cuando lo dijo.',
  untouched: 'No tocamos la IA: capturamos la memoria del programa que la usa.',
  moreDetail: 'Más detalle',
  tagline: 'Un agente WebAssembly cuya memoria completa se guarda en un snapshot después de cada paso: la idea de la imagen de Smalltalk, recuperada. Smalltalk guardaba todo el sistema en ejecución en un solo archivo y lo reanudaba después; las herramientas actuales, basadas en archivos compilados, perdieron eso, y un programa detenido pierde su estado.',
  labelTitle: 'En vivo solo si todas las respuestas del LLM de esta ejecución vinieron del proveedor; si no, Grabado.',
  live: 'EN VIVO',
  recorded: 'GRABADO',
  liveTitle: 'Usar el LLM en vivo a través de /api/llm (gasta crédito)',
  liveLlm: 'LLM en vivo',
  workFactor: 'Work factor',
  moduleTitle: (hash: string) => `SHA-256 del módulo del agente ${hash}`,
  module: (short: string) => `módulo ${short}`,
  fromImage: 'de una imagen',
  needsLive: 'Necesita el modo en vivo.',
  switched: (reason: string): ReactNode => `Cambiado a Grabado: ${reason}`,
  liveOff: (reason: string): ReactNode => `El modo en vivo está apagado: ${reason}. El modo Grabado no necesita red.`,
};
const COPY: Record<Lang, typeof en> = { en, es };

export function Header({ state, disabled, onLive, onWorkFactor, onLang }: {
  state: AppState | null;
  disabled: boolean;
  onLive: (on: boolean) => void;
  onWorkFactor: (value: number) => void;
  onLang: (lang: Lang) => void;
}) {
  const lang = useLang();
  const c = COPY[lang];
  const rt = (message: string) => runtimeText(lang, message);
  const main = state?.branches[0];
  const label = main?.run.label ?? state?.mode ?? 'recorded';
  return (
    <header className="ci-menubar border-b border-line bg-canvas/80 backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-4">
        <div className="max-w-3xl space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-title">ChronoImage</h1>
          <p id="hook" className="text-base text-balance text-strong">{c.hook}</p>
          <p id="hook-trace" className="text-sm text-body">{c.trace}</p>
          <p id="hook-untouched" className="text-xs text-muted">{c.untouched}</p>
          <details id="more-detail" className="text-sm text-muted">
            <summary className="cursor-pointer text-xs text-label">{c.moreDetail}</summary>
            <p className="mt-1">{c.tagline}</p>
          </details>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <span
            id="run-label"
            className={`ci-badge rounded-pill border px-3 py-1 font-mono text-xs font-semibold tracking-widest ${label === 'live' ? 'border-ok-500/60 bg-ok-950/60 text-ok-300' : 'border-warn-500/60 bg-warn-950/50 text-warn-300'}`}
            title={c.labelTitle}
          >
            {label === 'live' ? c.live : c.recorded}
          </span>
          <Help term="mode" />
          <label className="flex items-center gap-2 text-sm text-label" title={state?.liveUnavailableReason ? rt(state.liveUnavailableReason) : c.liveTitle}>
            <input
              id="live-toggle"
              type="checkbox"
              className="h-4 w-4 accent-ok-500"
              checked={state?.mode === 'live'}
              disabled={disabled || !state?.liveAvailable}
              onChange={e => onLive(e.target.checked)}
            />
            {c.liveLlm}
          </label>
          <label className="flex items-center gap-2 text-sm text-label">
            <span>{c.workFactor}<Help term="workFactor" /></span>
            <select
              id="work-factor"
              className="rounded-md border border-line-strong bg-panel px-2 py-1 font-mono text-sm text-strong"
              value={state?.workFactor ?? 500}
              disabled={disabled}
              onChange={e => onWorkFactor(Number(e.target.value))}
            >
              {WORK_FACTOR_CHOICES.map(v => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          {state && <span className="font-mono text-xs text-faint" title={c.moduleTitle(state.moduleHash)}>{c.module(shortHash(state.moduleHash))}{state.module.foreign && <span id="module-foreign"> · {c.fromImage}</span>}<Help term="module" /></span>}
          <LangToggle lang={lang} onChange={onLang} />
          <ThemeToggle />
        </div>
      </div>
      {state && (state.mode === 'recorded' && state.recordedLimitation || state.fallbackReason || state.liveUnavailableReason) && (
        <div className="mx-auto max-w-7xl space-y-2 px-6 pb-4">
          {state.mode === 'recorded' && state.recordedLimitation && (
            <Notice tone="warn" id="needs-live"><strong>{c.needsLive}</strong> {rt(state.recordedLimitation)}</Notice>
          )}
          {state.fallbackReason && (
            <Notice tone="warn" id="fallback">{c.switched(rt(state.fallbackReason))}</Notice>
          )}
          {!state.fallbackReason && state.liveUnavailableReason && (
            <p className="text-xs text-faint" id="live-unavailable">{c.liveOff(rt(state.liveUnavailableReason))}</p>
          )}
        </div>
      )}
    </header>
  );
}
