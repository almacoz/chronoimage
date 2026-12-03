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
  [/^Recorded responses are not used for a module loaded from an image\. Turn Live on to run it\.$/, 'Las respuestas grabadas no se usan con un módulo cargado desde una imagen. Activa el modo en vivo para ejecutarlo.'],
  [/^Live mode is not configured in this deployment$/, 'El modo en vivo no está configurado en este despliegue'],
  [/^Live proxy unavailable \(HTTP (\d+)\)$/, 'Proxy del modo en vivo no disponible (HTTP $1)'],
  [/^Live proxy not found on this deployment$/, 'No se encontró el proxy del modo en vivo en este despliegue'],
  [/^Live LLM is switched off on this deployment$/, 'El LLM en vivo está apagado en este despliegue'],
  [/^Live LLM is not configured on this deployment$/, 'El LLM en vivo no está configurado en este despliegue'],
  [/^Live proxy reported that Live is unavailable$/, 'El proxy informó que el modo en vivo no está disponible'],
  [/^Live proxy check failed: (.*)$/, 'Falló la comprobación del proxy del modo en vivo: $1'],
  [/^The steps before step (\d+) are not in this run: it was resumed from an image at step (\d+), and an image does not carry the steps before it\. Starting from zero and replaying with the saved answers need them; run from the start to race\.$/, 'Los pasos anteriores al paso $1 no están en esta ejecución: se reanudó desde una imagen en el paso $2, y una imagen no trae los pasos previos. Empezar de cero y repetir con las respuestas guardadas los necesitan; ejecuta desde el principio para competir.'],
  [/^The questions before step (\d+) are not available, so starting from zero and replaying with the saved answers cannot be rebuilt; run from the start to race\.$/, 'Las preguntas anteriores al paso $1 no están disponibles, así que empezar de cero y repetir con las respuestas guardadas no se pueden reconstruir; ejecuta desde el principio para competir.'],
  [/^Live is unavailable$/, 'El modo en vivo no está disponible'],
  [/^the term table read from memory does not match the guest's own state block$/, 'la tabla de términos leída de la memoria no coincide con el state block del propio agente'],
  [/^layout check failed: (.*)$/, 'falló la comprobación de la disposición: $1'],
  // A module that came inside an image (ModuleRejected) and a file that is too big (ImageFormat).
  [/^The file is (.+); an image is at most (.+)\. Nothing was read\.$/, 'El archivo pesa $1; una imagen pesa como máximo $2. No se leyó nada.'],
  [/^The module is (\d+) bytes; the limit is (\d+) \(1 MiB\)$/, 'El módulo pesa $1 bytes; el límite es $2 (1 MiB)'],
  [/^This is not a WebAssembly module \(version 1\)$/, 'Esto no es un módulo WebAssembly (versión 1)'],
  [/^The module ends in the middle of a section$/, 'El módulo termina en mitad de una sección'],
  [/^The module has a malformed number$/, 'El módulo tiene un número mal formado'],
  [/^The module has a name that runs past its section$/, 'El módulo tiene un nombre que se sale de su sección'],
  [/^The module has an entry that runs past its section$/, 'El módulo tiene una entrada que se sale de su sección'],
  [/^A section runs past the end of the module$/, 'Una sección se sale del final del módulo'],
  [/^Section (\d+) is repeated or out of order$/, 'La sección $1 está repetida o fuera de orden'],
  [/^The module imports (\d+) items? from the host; an agent module must import nothing \(it could then reach whatever the host gives it\)$/, 'El módulo importa $1 elemento(s) del anfitrión; un módulo de agente no debe importar nada (podría alcanzar lo que el anfitrión le dé)'],
  [/^The module has a start function, which would run code the moment it is instantiated, before anyone confirmed anything$/, 'El módulo tiene una función de inicio, que ejecutaría código al instanciarse, antes de que nadie confirmara nada'],
  [/^The module declares (\d+) memories; an agent module has exactly one$/, 'El módulo declara $1 memorias; un módulo de agente tiene exactamente una'],
  [/^The module declares no memory of its own; an agent module has exactly one$/, 'El módulo no declara memoria propia; un módulo de agente tiene exactamente una'],
  [/^The module's memory is (shared|64-bit|growable without a maximum|of an unsupported kind); it must be a plain memory with a maximum$/, 'La memoria del módulo no es válida ($1); debe ser una memoria simple con máximo'],
  [/^The module's memory can grow \(initial (\d+) pages, maximum (\d+|none)\); it must be fixed, with initial equal to maximum$/, 'La memoria del módulo puede crecer (inicial $1 páginas, máximo $2); debe ser fija, con inicial igual al máximo'],
  [/^The module's memory is (\d+) pages \((\d+) MiB\); the limit is (\d+) pages \(8 MiB\)$/, 'La memoria del módulo es de $1 páginas ($2 MiB); el límite es $3 páginas (8 MiB)'],
  [/^The module exports "(.*)" with an unknown kind$/, 'El módulo exporta "$1" con un tipo desconocido'],
  [/^The module does not export what an agent needs \((.*)\)$/, 'El módulo no exporta lo que necesita un agente ($1)'],
  [/^The image holds (\d+) chunks \((\d+) bytes\) but the module's memory is (\d+) bytes$/, 'La imagen tiene $1 chunks ($2 bytes) pero la memoria del módulo es de $3 bytes'],
  [/^The module does not compile: (.*)$/, 'El módulo no compila: $1'],
  [/^The module cannot run the saved state: (.*)$/, 'El módulo no puede ejecutar el estado guardado: $1'],
  [/^The module's state block does not parse after restoring the image: (.*)$/, 'El bloque de estado del módulo no se interpreta tras restaurar la imagen: $1'],
  [/^There is no module waiting for confirmation$/, 'No hay ningún módulo esperando confirmación'],
  [/^Image rejected, nothing changed: (.*)$/, 'Imagen rechazada, nada cambió: $1'],
  [/^The proxy does not forward this module's question: it only accepts the questions the bundled agent asks, so this module cannot use Live$/, 'El proxy no reenvía la pregunta de este módulo: solo acepta las preguntas del agente incluido, así que este módulo no puede usar el modo en vivo'],
];

export function runtimeText(lang: Lang, message: string): string {
  if (lang === 'en') return message;
  for (const [pattern, es] of RUNTIME_ES) if (pattern.test(message)) return message.replace(pattern, es);
  return message;
}
