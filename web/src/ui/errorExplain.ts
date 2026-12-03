import { int } from './format.js';
import { runtimeText, type Lang } from './i18n.js';
/** The action that gets the user out of an error. The page runs it; this module only names it. */
export type ErrorAction = 'new-run' | 'dismiss';
export interface ErrorExplanation {
  /** What happened and why, in one or two plain sentences. Never the technical name. */
  text: string;
  /** The button that resolves it, or null when there is nothing to press but Close. */
  action: { id: ErrorAction; label: string } | null;
  /** The technical name and message, for the folded detail. */
  detail: string;
}
const COPY = {
  en: {
    startOver: 'Start from zero',
    noSnapshot: (step: number) => `There is no saved copy of step ${step} to go back to.`,
    resumedAt: (start: number) => ` This run begins at step ${start} because it came from an image, and an image does not carry the steps before it.`,
    useStep: (start: number) => ` Pick step ${start} or later, or start from zero.`,
    forkStart: (step: number, start: number, what: string) => `You cannot ${what} at step ${step}: this run begins at step ${start} because it came from an image, and an image does not carry the steps before it. Pick step ${start} or later, or start from zero.`,
    forkWhat: 'fork', checkWhat: 'check a fork',
    crashFirst: 'Crash the run first: the race compares ways of getting back from a crash, and nothing has crashed.',
    runFirst: (step: number) => `Run the agent to step ${step} first: there is no copy of that step yet.`,
    noWork: 'That cannot be done right now.',
    seeDetail: 'The reason is in the technical detail.',
    termExists: (word: string) => `«${word}» is already a word in this memory: pick one the agent has not seen.`,
    termShape: 'A word is 3 to 31 lowercase letters without accents (a–z), as the agent stores them.',
    scoreRange: (max: string) => `The score is a whole number from 0 to ${max}.`,
    searchShape: 'Search for one word, lowercase letters a–z only.',
    runFinished: 'This branch has already finished: there is no step left that would use the edit. Fork at an earlier step and fix the value in branch B.',
    liveEditOff: (reason: string) => `Live editing is not available: ${reason}.`,
    searchOff: (reason: string) => `The memory search is not available: ${reason}.`,
    nothingToChange: 'You changed nothing: type another name or another score.',
    termGone: 'That word is no longer in that row of the memory.',
    integrity: 'The file does not pass its check: a byte changed or something is missing, so it is not a valid copy. Nothing was changed.',
    notImage: 'That is not an image this page can open. Nothing was changed.',
    tooBig: 'That file is too big to be an image. Nothing was read and nothing was changed.',
    version: 'That image was made with another version of the format, which this page cannot read. Nothing was changed.',
    mismatch: 'That image belongs to another agent module than the one on this page, and it does not carry it. Nothing was changed.',
    rejected: 'The module inside that file does not follow the rules an agent module must follow, so it was not run. Nothing was changed.',
    liveDown: 'The live AI could not be reached, so the agent stays on its recorded answers.',
    promptRefused: 'The proxy only forwards the questions the bundled agent asks, so this module cannot use the live AI.',
    changed: 'The agent did not get the same answer as when it was recorded, so the run stopped before using a wrong one.',
    stateReset: 'The agent could not continue from there. Nothing else was changed.',
    generic: 'Something did not work as expected. Nothing was changed.',
  },
  es: {
    startOver: 'Empezar desde cero',
    noSnapshot: (step: number) => `No hay una copia guardada del paso ${step} a la que volver.`,
    resumedAt: (start: number) => ` Esta ejecución empieza en el paso ${start} porque viene de una imagen, y una imagen no trae los pasos anteriores.`,
    useStep: (start: number) => ` Elige el paso ${start} o posterior, o empieza desde cero.`,
    forkStart: (step: number, start: number, what: string) => `No se puede ${what} en el paso ${step}: esta ejecución empieza en el paso ${start} porque viene de una imagen, y una imagen no trae los pasos anteriores. Elige el paso ${start} o posterior, o empieza desde cero.`,
    forkWhat: 'bifurcar', checkWhat: 'comprobar una bifurcación',
    crashFirst: 'Provoca primero el fallo: la carrera compara formas de volver de una caída, y todavía no se cayó nada.',
    runFirst: (step: number) => `Ejecuta primero el agente hasta el paso ${step}: todavía no hay copia de ese paso.`,
    noWork: 'Eso no se puede hacer ahora.',
    seeDetail: 'El motivo está en el detalle técnico.',
    termExists: (word: string) => `«${word}» ya es una palabra de esta memoria: elige una que el agente no haya visto.`,
    termShape: 'Una palabra son de 3 a 31 letras minúsculas sin tildes (a–z), como las guarda el agente.',
    scoreRange: (max: string) => `El score es un número entero de 0 a ${max}.`,
    searchShape: 'Busca una sola palabra, solo letras minúsculas a–z.',
    runFinished: 'Esta rama ya terminó: no queda un paso que use la edición. Bifurca en un paso anterior y corrige el valor en la rama B.',
    liveEditOff: (reason: string) => `La edición en vivo no está disponible: ${reason}.`,
    searchOff: (reason: string) => `La búsqueda en la memoria no está disponible: ${reason}.`,
    nothingToChange: 'No cambiaste nada: escribe otro nombre u otro score.',
    termGone: 'Esa palabra ya no está en esa fila de la memoria.',
    integrity: 'El archivo no pasa su comprobación: cambió algún byte o falta algo, así que no es una copia válida. No se cambió nada.',
    notImage: 'Ese archivo no es una imagen que esta página pueda abrir. No se cambió nada.',
    tooBig: 'Ese archivo es demasiado grande para ser una imagen. No se leyó nada y no se cambió nada.',
    version: 'Esa imagen se hizo con otra versión del formato, que esta página no sabe leer. No se cambió nada.',
    mismatch: 'Esa imagen es de otro módulo del agente distinto del de esta página, y no lo trae. No se cambió nada.',
    rejected: 'El módulo que trae ese archivo no cumple las reglas que debe cumplir un módulo de agente, así que no se ejecutó. No se cambió nada.',
    liveDown: 'No se pudo llegar a la IA en vivo, así que el agente sigue con sus respuestas grabadas.',
    promptRefused: 'El proxy solo reenvía las preguntas que hace el agente incluido, así que este módulo no puede usar la IA en vivo.',
    changed: 'El agente no recibió la misma respuesta que cuando se grabó, así que la ejecución se detuvo antes de usar una equivocada.',
    stateReset: 'El agente no pudo continuar desde ahí. No se cambió nada más.',
    generic: 'Algo no salió como se esperaba. No se cambió nada.',
  },
} as const;
const stepOf = (message: string, re: RegExp): number | null => {
  const m = re.exec(message);
  return m ? Number(m[1]) : null;
};
/**
 * A typed error as the page shows it: what happened and why in plain words, the button that resolves it, and the technical name in a
 * folded detail. The name is never the first thing a person reads. An error that is not on the list still gets a plain sentence, with its
 * name and message in the detail. LiveRequired is not here: a question without a recorded answer has its own dialog (N7-B) and message.
 */
export function explainError(error: { name: string; message: string }, lang: Lang): ErrorExplanation {
  const c = COPY[lang];
  const detail = `${error.name}: ${error.message}`;
  const startOver = { id: 'new-run' as const, label: c.startOver };
  const done = (text: string, action: ErrorExplanation['action'] = null): ErrorExplanation => ({ text, action, detail });
  const { name, message } = error;
  if (name === 'InvalidAction') {
    const fork = /This run starts at step (\d+) \(resumed from an image\), so there is no snapshot at step (\d+) to (fork from|check a fork from);/.exec(message);
    if (fork) return done(c.forkStart(Number(fork[2]), Number(fork[1]), fork[3] === 'fork from' ? c.forkWhat : c.checkWhat), startOver);
    const none = stepOf(message, /^No snapshot for step (\d+)/);
    if (none !== null) return done(c.noSnapshot(none) + (lang === 'en' ? ' If this run came from an image, it begins at a later step; otherwise run the agent that far first.' : ' Si esta ejecución viene de una imagen, empieza en un paso posterior; si no, ejecuta antes el agente hasta ahí.'), startOver);
    if (/^Crash the run first/.test(message)) return done(c.crashFirst);
    const run = stepOf(message, /^Run the agent to step (\d+) before/);
    if (run !== null) return done(c.runFirst(run));
    // Refusals of the editor and the search: the texts the runtime raises (api.ts, runtime.ts), each with what to do about it.
    const noDot = (reason: string) => reason.replace(/\.$/, '');
    const rules: Array<[RegExp, (m: RegExpExecArray) => string]> = [
      [/^"([a-z]+)" is already a term in this memory/, m => c.termExists(m[1])],
      [/^A term is 3 to 31 lowercase letters/, () => c.termShape],
      [/^Score must be an integer from 0 to (\d+)/, m => c.scoreRange(int(Number(m[1])))],
      [/^Search for one word/, () => c.searchShape],
      [/^The run has finished; there is no next step/, () => c.runFinished],
      [/^Live editing is unavailable: (.*)$/s, m => c.liveEditOff(noDot(runtimeText(lang, m[1])))],
      [/^The memory search is unavailable: (.*)$/s, m => c.searchOff(noDot(runtimeText(lang, m[1])))],
      [/^Nothing to change/, () => c.nothingToChange],
      [/^No term in slot/, () => c.termGone],
    ];
    for (const [re, say] of rules) {
      const m = re.exec(message);
      if (m) return done(say(m));
    }
    // Not on the list: the translated runtime text when there is one; otherwise a sentence that says where the reason is (never only "cannot").
    const translated = runtimeText(lang, message);
    if (translated !== message) return done(translated);
    return done(`${c.noWork} ${c.seeDetail}`);
  }
  if (name === 'IntegrityError') return done(c.integrity);
  if (name === 'ImageFormat') return done(/is at most/.test(message) ? c.tooBig : c.notImage);
  if (name === 'VersionMismatch') return done(c.version);
  if (name === 'ModuleMismatch') return done(c.mismatch);
  if (name === 'ModuleRejected') return done(c.rejected);
  if (name === 'LiveUnavailable') return done(c.liveDown);
  if (name === 'PromptNotAllowed') return done(c.promptRefused);
  if (name === 'NonDeterminismDetected') return done(c.changed);
  if (name === 'GuestError' || name === 'RuntimeBusy') return done(c.stateReset);
  return done(c.generic);
}
