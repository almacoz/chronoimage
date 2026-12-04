import type { AppState, BranchView, UninterruptedCheck } from '../runtime/api.js';
import type { RaceResult } from '../runtime/race.js';
import type { TermSearch } from '../runtime/termSearch.js';
import { bytes, int } from './format.js';
import type { Lang } from './i18n.js';
import { TOP_TERMS } from '../runtime/state.js';
import { HEADLINE_COPY, raceHeadline, sentenceMs } from './raceHeadline.js';
type Entry = AppState['transcript'][number];
export interface Narration {
  /** The two plain sentences (the second may be empty), with the key figure of the action, measured. */
  text: string;
  /** The panel "Look at it here" scrolls to and frames. */
  panel: string;
  /** Identifies the action narrated, so the page can tell a new one from the same one shown again. */
  seq: number;
}
export interface NarratorInput {
  state: AppState;
  race: RaceResult | null;
  /**
   * The answer of the background check "does it end exactly as if it had never crashed?", with the Transcript entry (`seq`) of the final
   * step it was made for. Null while it is pending; a result for another run is not used; a check that could not be made says nothing.
   */
  verified?: { seq: number; check: UninterruptedCheck | null } | null;
  /**
   * The last word searched through the saved copies (read-only, so it leaves no Transcript entry): `afterSeq` is the last Transcript entry when it
   * was searched, and the search is narrated only while that is still the last one. `id` tells one search from the next.
   */
  search?: { afterSeq: number; id: number; result: TermSearch } | null;
}
const COPY = {
  en: {
    boot: (wf: number) => `You started a new run of the agent (work factor ${wf}). Nothing has run yet.`,
    bootNext: 'Press Run, or take one step at a time.',
    stepMid: (step: number, compute: string, capture: string, changed: string) => `The agent took step ${step} in ${compute}, and a copy of its memory was saved in ${capture}: ${changed} pieces changed.`,
    stepFinal: (step: number) => `The agent finished: its final answer arrived at step ${step}.`,
    stepAfter: (copies: number) => `You now have ${copies} saved copies of its memory, one per step.`,
    proceedDone: (step: number, ms: string, more: number) => `You pasted the copy of step ${step} in ${ms} and the agent went on to the end (${more === 1 ? '1 more step' : `${more} more steps`}) without repeating any.`,
    sameAsUninterrupted: (hash: string) => `It ended identical to a run without a crash: same fingerprint (${hash}…).`,
    differsFromUninterrupted: 'It did not end the same as a run without a crash: the fingerprint of its final memory differs.',
    crash: (step: number, copies: number) => `The agent fell at step ${step}. Its live memory was lost; its ${copies} copies were not.`,
    crashNext: 'Now compare three ways to get back.',
    restore: (step: number, ms: string) => `You pasted the copy of step ${step} into a new agent in ${ms}. No step was repeated.`,
    fork: (step: number, a: number, b: number) => `You forked at step ${step}: A keeps strategy ${a} (the control) and B tries strategy ${b}.`,
    forkNext: 'Run both to see what changes.',
    exportLine: (step: number, size: string, ms: string) => `You saved a copy of step ${step}: ${size}, written in ${ms}. It is a .chrono file, a verifiable copy (not signed).`,
    exportNext: 'Open it in another window to hand it over.',
    importLine: (step: number, ms: string) => `You opened an image: a new agent came back at step ${step} in ${ms}, with every piece of memory checked by its fingerprint.`,
    importNext: (step: number) => step > 1 ? `Steps 1–${step - 1} are not in the image, only the copy of step ${step}.` : 'It carries only that first copy.',
    editName: (from: string, to: string, chunks: number) => `You changed «${from}» to «${to}». ${chunks} ${chunks === 1 ? 'piece was' : 'pieces were'} rewritten (in red in Memory).`,
    editScore: (term: string, from: string, to: string, chunks: number) => `You changed the score of «${term}» from ${from} to ${to}. ${chunks} ${chunks === 1 ? 'piece was' : 'pieces were'} rewritten (in red in Memory).`,
    editUse: (to: string) => `At the next step the agent will use «${to}» in its question.`,
    editNotTop: (to: string, top: number) => `«${to}» is not among its ${top} main words, so the next question does not change.`,
    editMaybeTop: (to: string, top: number) => `If «${to}» is among its ${top} main words, the agent will use it in its next question.`,
    editNextScore0: 'This branch ranks by degree, so a score does not move the word: the agent keeps asking recorded questions.',
    editNextScore1: 'This branch ranks by score, so the next question can change.',
    module: 'The file carries its own agent module. Nothing has run: you decide whether to run it.',
    moduleDone: (action: 'confirmed' | 'cancelled') => action === 'confirmed' ? 'You accepted the module from the file; it is now the module of this run.' : 'You declined the module from the file; nothing changed.',
    live: 'Live LLM is on: the next questions go to the model provider and spend credit.',
    recorded: 'Back to Recorded: the agent answers from saved answers, with no network.',
    searchMoved: (word: string, entered: number, left: number, chunk: number) => `«${word}» entered the top 10 at step ${entered} and left it at step ${left}; its row lives in chunk ${chunk}.`,
    searchStays: (word: string, entered: number, last: number, chunk: number) => `«${word}» entered the top 10 at step ${entered} and is still in it at step ${last}; its row lives in chunk ${chunk}.`,
    searchNever: (word: string, copies: number, chunk: number) => `«${word}» was never in the top 10 in the ${copies} saved copies; its row lives in chunk ${chunk}.`,
    searchNone: (word: string, copies: number) => `«${word}» is in none of the ${copies} saved copies.`,
    here: 'Look at it here →',
  },
  es: {
    boot: (wf: number) => `Empezaste una ejecución nueva del agente (work factor ${wf}). Todavía no ha corrido nada.`,
    bootNext: 'Pulsa Ejecutar, o avanza paso a paso.',
    stepMid: (step: number, compute: string, capture: string, changed: string) => `El agente dio el paso ${step} en ${compute}, y se guardó una copia de su memoria en ${capture}: cambiaron ${changed} trozos.`,
    stepFinal: (step: number) => `El agente terminó: su respuesta final llegó en el paso ${step}.`,
    stepAfter: (copies: number) => `Ahora tienes ${copies} copias guardadas de su memoria, una por paso.`,
    proceedDone: (step: number, ms: string, more: number) => `Pegaste la copia del paso ${step} en ${ms} y el agente siguió hasta el final (${more === 1 ? '1 paso más' : `${more} pasos más`}) sin repetir ninguno.`,
    sameAsUninterrupted: (hash: string) => `Terminó idéntico a una ejecución sin caída: misma huella (${hash}…).`,
    differsFromUninterrupted: 'No terminó igual que una ejecución sin caída: la huella de su memoria final es distinta.',
    crash: (step: number, copies: number) => `El agente se cayó en el paso ${step}. Su memoria viva se perdió; sus ${copies} copias no.`,
    crashNext: 'Ahora compara tres formas de volver.',
    restore: (step: number, ms: string) => `Pegaste la copia del paso ${step} en un agente nuevo en ${ms}. No se repitió ningún paso.`,
    fork: (step: number, a: number, b: number) => `Bifurcaste en el paso ${step}: A conserva la estrategia ${a} (el control) y B prueba la estrategia ${b}.`,
    forkNext: 'Ejecuta ambas para ver qué cambia.',
    exportLine: (step: number, size: string, ms: string) => `Guardaste una copia del paso ${step}: ${size}, escrita en ${ms}. Es un archivo .chrono, una copia verificable (no firmada).`,
    exportNext: 'Ábrelo en otra ventana para entregarlo.',
    importLine: (step: number, ms: string) => `Abriste una imagen: un agente nuevo volvió al paso ${step} en ${ms}, con cada trozo de memoria comprobado por su huella.`,
    importNext: (step: number) => step > 1 ? `Los pasos 1–${step - 1} no vienen en la imagen, solo la copia del paso ${step}.` : 'Solo trae esa primera copia.',
    editName: (from: string, to: string, chunks: number) => `Cambiaste «${from}» por «${to}». Se reescribió${chunks === 1 ? '' : 'ron'} ${chunks} ${chunks === 1 ? 'trozo' : 'trozos'} (en rojo en Memoria).`,
    editScore: (term: string, from: string, to: string, chunks: number) => `Cambiaste el score de «${term}» de ${from} a ${to}. Se reescribió${chunks === 1 ? '' : 'ron'} ${chunks} ${chunks === 1 ? 'trozo' : 'trozos'} (en rojo en Memoria).`,
    editUse: (to: string) => `En el próximo paso el agente usará «${to}» en su pregunta.`,
    editNotTop: (to: string, top: number) => `«${to}» no está entre sus ${top} palabras principales, así que la próxima pregunta no cambia.`,
    editMaybeTop: (to: string, top: number) => `Si «${to}» está entre sus ${top} palabras principales, el agente la usará en su próxima pregunta.`,
    editNextScore0: 'Esta rama ordena por grado, así que un score no mueve la palabra: el agente sigue haciendo preguntas grabadas.',
    editNextScore1: 'Esta rama ordena por score, así que la próxima pregunta puede cambiar.',
    module: 'El archivo trae su propio módulo del agente. No se ha ejecutado nada: tú decides si correrlo.',
    moduleDone: (action: 'confirmed' | 'cancelled') => action === 'confirmed' ? 'Aceptaste el módulo del archivo; ahora es el módulo de esta ejecución.' : 'Rechazaste el módulo del archivo; nada cambió.',
    live: 'El LLM en vivo está activado: las próximas preguntas van al proveedor del modelo y gastan crédito.',
    recorded: 'De vuelta a Grabado: el agente responde con respuestas guardadas, sin red.',
    searchMoved: (word: string, entered: number, left: number, chunk: number) => `«${word}» entró al top 10 en el paso ${entered} y salió en el paso ${left}; su fila vive en el chunk ${chunk}.`,
    searchStays: (word: string, entered: number, last: number, chunk: number) => `«${word}» entró al top 10 en el paso ${entered} y sigue en él en el paso ${last}; su fila vive en el chunk ${chunk}.`,
    searchNever: (word: string, copies: number, chunk: number) => `«${word}» nunca estuvo en el top 10 en las ${copies} copias guardadas; su fila vive en el chunk ${chunk}.`,
    searchNone: (word: string, copies: number) => `«${word}» no está en ninguna de las ${copies} copias guardadas.`,
    here: 'Míralo aquí →',
  },
} as const;
export const narratorHere = (lang: Lang): string => COPY[lang].here;
/**
 * What the page says right after the last thing done, in two plain sentences with that action's measured figure. It reads the Transcript's
 * last action (the order of actions is the order of the Transcript) and the engine's state; a figure that is not available is left out,
 * never filled. Errors are not narrated here: they have their own message (spec 3, U2).
 */
export function narrate(input: NarratorInput, lang: Lang): Narration | null {
  const { state, race } = input;
  const c = COPY[lang];
  const last = [...state.transcript].reverse().find((e: Entry) => e.kind !== 'error');
  if (!last) return null;
  const searched = input.search && input.search.afterSeq === last.seq ? input.search : null;
  if (searched) {
    const r = searched.result;
    const text = r.slot === null ? c.searchNone(r.word, r.rows.length)
      : r.enteredTop10 === null ? c.searchNever(r.word, r.rows.length, r.chunk ?? 0)
      : r.leftTop10 === null ? c.searchStays(r.word, r.enteredTop10, r.rows.at(-1)?.step ?? r.enteredTop10, r.chunk ?? 0)
      : c.searchMoved(r.word, r.enteredTop10, r.leftTop10, r.chunk ?? 0);
    return { seq: last.seq + searched.id / 1000, panel: 'inspector-panel', text };
  }
  const main = state.branches[0];
  const two = (a: string, b: string) => (b ? `${a} ${b}` : a);
  switch (last.kind) {
    case 'boot':
      return { seq: last.seq, panel: 'run-panel', text: two(c.boot(last.workFactor), c.bootNext) };
    case 'step': {
      if (last.final) {
        // Step 4 of the demo asks "does it end exactly as if it had never crashed?": after a restore the final step answers it.
        const restored = last.branch === 'main' ? lastRestoreSinceCrash(state.transcript, last.seq) : null;
        if (restored) {
          const check = input.verified && input.verified.seq === last.seq ? input.verified.check : null;
          const second = check ? (check.matches ? c.sameAsUninterrupted(check.hash) : c.differsFromUninterrupted) : '';
          return { seq: last.seq, panel: 'run-panel', text: two(c.proceedDone(restored.step, sentenceMs(restored.restoreMs), last.step - restored.step), second) };
        }
        return { seq: last.seq, panel: 'run-panel', text: two(c.stepFinal(last.step), c.stepAfter(branchOf(state, last.branch)?.snapshotSteps.length ?? 0)) };
      }
      const copies = branchOf(state, last.branch)?.snapshotSteps.length ?? 0;
      return { seq: last.seq, panel: 'run-panel', text: two(c.stepMid(last.step, sentenceMs(last.computeMs), sentenceMs(last.captureMs), int(last.changedChunks)), copies > 0 ? c.stepAfter(copies) : '') };
    }
    case 'crash':
      return { seq: last.seq, panel: 'recover-panel', text: two(c.crash(last.step, main.snapshotSteps.filter(s => s <= last.step).length), c.crashNext) };
    case 'race': {
      const headline = race && race.step === last.step ? raceHeadline(race, HEADLINE_COPY[lang]) : null;
      return headline ? { seq: last.seq, panel: 'race-results', text: headline } : null;
    }
    case 'restore':
      return { seq: last.seq, panel: 'run-panel', text: c.restore(last.step, sentenceMs(last.restoreMs)) };
    case 'fork':
      return { seq: last.seq, panel: 'fork-panel', text: two(c.fork(last.step, last.strategies[0], last.strategies[1]), c.forkNext) };
    case 'export':
      return { seq: last.seq, panel: 'image-section', text: two(c.exportLine(last.step, bytes(last.imageBytes), sentenceMs(last.timeMs)), c.exportNext) };
    case 'import':
      return { seq: last.seq, panel: 'run-panel', text: two(c.importLine(last.step, sentenceMs(last.restoreMs)), c.importNext(last.step)) };
    case 'edit': {
      const edit = branchOf(state, last.branch)?.edits.filter(e => e.step === last.step && e.field === last.field && e.term === last.term).at(-1);
      const chunks = edit?.chunks.length;
      if (chunks === undefined) return null;
      const strategy = branchOf(state, last.branch)?.strategy ?? 0;
      const first = last.field === 'name' ? c.editName(String(last.from), String(last.to), chunks) : c.editScore(last.term, int(Number(last.from)), int(Number(last.to)), chunks);
      const to = String(last.to);
      const next = last.field === 'name'
        ? (last.inTopTen === true ? c.editUse(to) : last.inTopTen === false ? c.editNotTop(to, TOP_TERMS) : c.editMaybeTop(to, TOP_TERMS))
        : strategy === 0 ? c.editNextScore0 : c.editNextScore1;
      return { seq: last.seq, panel: 'memory-panel', text: two(first, next) };
    }
    case 'module':
      return { seq: last.seq, panel: 'module-consent', text: last.action === 'found' ? c.module : c.moduleDone(last.action) };
    case 'mode':
      return { seq: last.seq, panel: 'run-panel', text: last.mode === 'live' ? c.live : c.recorded };
  }
}
/**
 * The restore that brought the main run back from its crash, when the Transcript before `beforeSeq` reads crash, then restore, with no new
 * run and no image opened since the crash; otherwise null. Two crashes: the nearest restore counts, and a crash after it cancels it.
 */
export function lastRestoreSinceCrash(transcript: AppState['transcript'], beforeSeq: number): { step: number; restoreMs: number } | null {
  const earlier = transcript.filter(e => e.seq < beforeSeq);
  for (let i = earlier.length - 1; i >= 0; i--) {
    const e = earlier[i];
    if (e.kind === 'boot' || e.kind === 'import' || e.kind === 'crash') return null;
    if (e.kind === 'restore') {
      for (let j = i - 1; j >= 0; j--) {
        const kind = earlier[j].kind;
        if (kind === 'crash') return { step: e.step, restoreMs: e.restoreMs };
        if (kind === 'boot' || kind === 'import') return null;
      }
      return null;
    }
  }
  return null;
}
/** The Transcript entry of a main run's final step that came after a crash and a restore (the one the narrator answers step 4 for), or null. */
export function finalAfterRestore(transcript: AppState['transcript']): number | null {
  const last = [...transcript].reverse().find(e => e.kind !== 'error');
  return last && last.kind === 'step' && last.final && last.branch === 'main' && lastRestoreSinceCrash(transcript, last.seq) ? last.seq : null;
}
function branchOf(state: AppState, id: string): BranchView | undefined {
  return state.branches.find(b => b.id === id);
}
