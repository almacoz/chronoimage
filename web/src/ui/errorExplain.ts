import type { Lang } from './i18n.js';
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
    return done(c.noWork);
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
