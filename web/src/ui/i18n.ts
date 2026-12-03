import { createContext, useContext } from 'react';

/**
 * Interface language. English is the default and the language of everything
 * submitted; Spanish is opt-in (?lang=es or the header control, remembered in
 * localStorage). Only the interface is translated: the agent's terms, its
 * questions, the LLM's answers, hashes, numbers and typed error names are
 * shown as they are.
 *
 * Each component keeps its own copy as `{ en, es }` where `es` has the type of
 * `en`, so a missing translation is a compile error.
 */
export type Lang = 'en' | 'es';

const STORAGE_KEY = 'chronoimage-lang';

export const LangContext = createContext<Lang>('en');

export const useLang = (): Lang => useContext(LangContext);

/** This component's copy in the current language. */
export function useCopy<T>(copy: Record<Lang, T>): T {
  return copy[useLang()];
}

export function initialLang(): Lang {
  const param = new URLSearchParams(location.search).get('lang');
  if (param === 'es' || param === 'en') return param;
  try {
    return localStorage.getItem(STORAGE_KEY) === 'es' ? 'es' : 'en';
  } catch {
    return 'en';
  }
}

/** Keep <html lang>, the URL and the stored choice in step with the language. */
export function applyLang(lang: Lang): void {
  document.documentElement.lang = lang;
  const url = new URL(location.href);
  if (lang === 'es') url.searchParams.set('lang', 'es');
  else url.searchParams.delete('lang');
  history.replaceState(history.state, '', url);
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    /* storage unavailable (private mode): the URL still carries it */
  }
}

/**
 * Messages that come from the Worker in English (why Live is off, what needs
 * Live, why live editing is unavailable). Known ones are translated by
 * pattern; anything else is shown unchanged.
 */
const RUNTIME_ES: Array<[RegExp, string]> = [
  [/^No recorded responses are deployed\. Turn Live on to run the agent\.$/, 'No hay respuestas grabadas en este despliegue. Activa el modo en vivo para ejecutar el agente.'],
  [/^The recorded responses belong to a different agent module\. Turn Live on to run this one\.$/, 'Las respuestas grabadas pertenecen a otro módulo del agente. Activa el modo en vivo para ejecutar este.'],
  [/^Responses were recorded at work factor (\d+)\. At (\d+), any step whose question was not recorded needs Live\.$/, 'Las respuestas se grabaron con work factor $1. Con $2, todo paso cuya pregunta no se grabó necesita el modo en vivo.'],
  [/^Responses were recorded at work factor (\d+)\. At (\d+) the run asks an unrecorded question at step (\d+); from there it needs Live\.$/, 'Las respuestas se grabaron con work factor $1. Con $2 la ejecución hace una pregunta no grabada en el paso $3; desde ahí necesita el modo en vivo.'],
  [/^Responses were recorded at work factor (\d+)\. At (\d+) the main run and crash recovery work offline, but the strategy 1 branch forked at step (\d+) asks an unrecorded question at step (\d+); from there it needs Live\.$/, 'Las respuestas se grabaron con work factor $1. Con $2 la ejecución principal y la recuperación funcionan sin red, pero la rama de estrategia 1 bifurcada en el paso $3 hace una pregunta no grabada en el paso $4; desde ahí necesita el modo en vivo.'],
  [/^Live mode is not configured in this deployment$/, 'El modo en vivo no está configurado en este despliegue'],
  [/^Live proxy unavailable \(HTTP (\d+)\)$/, 'Proxy del modo en vivo no disponible (HTTP $1)'],
  [/^Live proxy not found on this deployment$/, 'No se encontró el proxy del modo en vivo en este despliegue'],
  [/^Live LLM is switched off on this deployment$/, 'El LLM en vivo está apagado en este despliegue'],
  [/^Live LLM is not configured on this deployment$/, 'El LLM en vivo no está configurado en este despliegue'],
  [/^Live proxy reported that Live is unavailable$/, 'El proxy informó que el modo en vivo no está disponible'],
  [/^Live proxy check failed: (.*)$/, 'Falló la comprobación del proxy del modo en vivo: $1'],
  [/^The steps before step (\d+) are not in this run: it was resumed from an image at step (\d+), and an image does not carry the steps before it\. Cold restart and journal replay need them; run from the start to race\.$/, 'Los pasos anteriores al paso $1 no están en esta ejecución: se reanudó desde una imagen en el paso $2, y una imagen no trae los pasos previos. El reinicio en frío y la repetición del registro los necesitan; ejecuta desde el principio para competir.'],
  [/^The questions before step (\d+) are not available, so cold restart and journal replay cannot be rebuilt; run from the start to race\.$/, 'Las preguntas anteriores al paso $1 no están disponibles, así que el reinicio en frío y la repetición del registro no se pueden reconstruir; ejecuta desde el principio para competir.'],
  [/^Live is unavailable$/, 'El modo en vivo no está disponible'],
  [/^the term-table layout is known only for the frozen agent module$/, 'la disposición de la tabla de términos solo se conoce para el módulo congelado del agente'],
  [/^the term table read from memory does not match the guest's own state block$/, 'la tabla de términos leída de la memoria no coincide con el state block del propio agente'],
  [/^layout check failed: (.*)$/, 'falló la comprobación de la disposición: $1'],
];

export function runtimeText(lang: Lang, message: string): string {
  if (lang === 'en') return message;
  for (const [pattern, es] of RUNTIME_ES) if (pattern.test(message)) return message.replace(pattern, es);
  return message;
}
