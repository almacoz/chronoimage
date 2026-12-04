import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import type { Remote } from 'comlink';
import type { AppState, BranchId, ForkCoverage, ForkEdit, ForkSummary, HeatmapView, InspectView, RuntimeApi, UninterruptedCheck } from './runtime/api.js';
import { DEFAULT_FORK_STEP } from './runtime/defaults.js';
import { TOP_TERMS } from './runtime/state.js';
import { ImageFormatError, MAX_IMAGE_FILE_BYTES } from './runtime/image.js';
import type { TermSearch } from './runtime/termSearch.js';
import type { RaceResult } from './runtime/race.js';
import { viewRevision } from './ui/viewRevision.js';
import { TOTAL_STEPS } from './ui/constants.js';
import { ForkView } from './ui/ForkView.js';
import { CurrentStep, DemoBar, GuidedDemo, type DemoStep } from './ui/GuidedDemo.js';
import { Help } from './ui/Help.js';
import { bytes, int } from './ui/format.js';
import { applyLang, initialLang, LangContext, type Lang } from './ui/i18n.js';
import { Header } from './ui/Header.js';
import { HowItWorks } from './ui/HowItWorks.js';
import { AutosaveBar } from './ui/AutosavePanel.js';
import { Heatmap } from './ui/Heatmap.js';
import { ImagePanel, type SavedImage } from './ui/ImagePanel.js';
import { Inspector } from './ui/Inspector.js';
import { ErrorNotice } from './ui/ErrorNotice.js';
import { errorKey } from './ui/errorIdentity.js';
import { Narrator } from './ui/Narrator.js';
import { finalAfterRestore, narrate } from './ui/narration.js';
import { EditDialog } from './ui/EditDialog.js';
import { editDialogFor } from './ui/editDialogData.js';
import { ModuleConsent } from './ui/ModuleConsent.js';
import { Notifier } from './ui/Notifier.js';
import { Panel } from './ui/Panel.js';
import { Button } from './ui/Panel.js';
import { RecoveryRace } from './ui/RecoveryRace.js';
import { reveal } from './ui/reveal.js';
import { PanelGrid, PanelVisibility } from './ui/PanelVisibility.js';
import { panelOf, type PanelId } from './ui/simpleView.js';
import { applyView, initialView, type ViewMode } from './ui/viewMode.js';
import { Timeline } from './ui/Timeline.js';
import { Transcript } from './ui/Transcript.js';
import { toUiError, useRuntime } from './ui/useRuntime.js';

const en = {
  branch: { main: 'Main run', 'fork-a': 'Branch A', 'fork-b': 'Branch B' } as Record<BranchId, string>,
  status: (s: string) => s,
  busy: (label: string) => label,
  starting: 'Starting',
  demo: {
    run: { title: 'The agent works', detail: (n: number) => `Run it to step ${n}: after every step a copy of its memory (snapshot) is kept. What was it holding at each step?` },
    crash: { title: (n: number) => `Something goes wrong (it falls at step ${n})`, detail: (n: number) => `The live agent is discarded at step ${n}, as in a crash: its copies survive, so what is lost and what is kept?` },
    race: { title: 'Recover it without repeating anything', detail: 'Three ways back to the crash step, each timed five times: start from zero, replay with the saved answers, or paste the copy. How much does recovering cost?' },
    proceed: { title: 'Continue from the copy', detail: 'Paste the copy into a new agent and run to the end. Does it end exactly as if it had never crashed?' },
    review: { title: 'Review its memory', detail: 'Open the Inspector at the crash step: read what the agent held and search a word through time. Since when does it believe this?' },
    fork: {
      title: 'Correct and test what would have happened',
      detail: (step: number) => `Like a saved game, play from step ${step} twice: A as before and B with another strategy. Before running them you can correct a word of B in the Inspector. What would it have done differently?`,
      needsLive: (step: number) => `This edit asks an unrecorded question at step ${step}. Turn Live on or pick another edit in the Fork panel.`,
      ready: (step: number | null) => `Forked at step ${step}: both branches are ready and have not run yet. Correct a word of B in the Inspector if you want, then run them to see the effect.`,
      forkAction: 'Fork',
      runAction: 'Run both',
    },
    save: { title: 'Hand the image to someone else', detail: (n: number) => `Save the run at step ${n} as a .chrono file (a verifiable copy, not signed) and open it in another window: can another person see exactly what you saw?`, detailEdited: (n: number) => `Save branch B at step ${n}, with your edit inside, as a .chrono file (a verifiable copy, not signed), and open it in another window: does your edit travel with it?` },
  },
  editStop: { note: 'This branch is stopped by your edit.', why: 'Why?' },
  shortDemo: {
    from: (step: number) => `This run comes from an image of step ${step}.`,
    fromZero: 'Start the demo from zero',
    noRace: (step: number) => `The race is not offered here: this run begins at step ${step} and an image does not carry the steps before it, which two of the three ways need.`,
    cont: { title: 'Continue from the image', detail: (step: number) => `Run the agent from step ${step} to its final answer. What does it do with what it already knew?` },
    review: { title: 'Review its memory', detail: (step: number) => `Open the Inspector at step ${step}: read what the agent held and search a word across the saved copies. Since when does it believe this?` },
    fork: { title: 'Try another strategy', detail: (step: number, s: number, wf: number) => `Like a saved game, play step ${step} twice: A as before, B with strategy ${s} (work_factor ${wf}). Before running them you can correct a word of B in the Inspector. What would it have done with another strategy?`, needsLive: (step: number) => `This needs Live: from step ${step} the other strategy asks questions that have no recorded answer. Turn Live on to use it.` },
    save: { title: 'Save it again', detail: (step: number) => `Save the run at step ${step} as a new .chrono file (a verifiable copy, not signed). Can another person see exactly what you saw?` },
  },
  drop: 'Drop a .chrono image to resume it',
  dismiss: 'dismiss',
  guided: { title: 'Guided demo', subtitle: 'The story in order. Every button performs the real operation; nothing is replayed from a video.' },
  view: { full: 'View the whole page', simple: 'Simple view' },
  run: {
    title: 'Run',
    subtitle: (help: (term: 'text' | 'snapshot') => ReactNode, mib: number, parts: number, words: number): ReactNode => (
      <>The agent reads <em>Frankenstein</em>{help('text')} in {parts} parts. After each one it asks an AI what it is about, using its {words} most important words from everything read so far. After every step a copy of all its memory ({mib} MiB){help('snapshot')} is saved.</>
    ),
    run: 'Run', pause: 'Pause', pauseTitle: 'Stop after the current step', step: 'Step', newRun: 'New run',
    strategy: (s: number) => ` · strategy ${s}`,
    modified: ' · modified',
    line: (label: string, status: string, done: boolean, step: number, total: number) => `${label}: ${status}, ${done ? 'final answer stored' : `step ${step} of ${total}`}`,
  },
  recover: { title: 'Crash and recover', subtitle: 'Discard the live instance at step N, then compare three ways to get the state at N back.' },
  fork: { title: 'Fork' },
  inspector: { title: 'Inspector', audit: 'What the agent held in memory at a given step, and what you can correct.', subtitle: (branch: string, final: boolean, step: number | null) => `${branch}, snapshot after ${final ? 'the final answer' : `step ${step ?? '—'}`}` },
  memory: {
    title: 'Memory',
    subtitle: (cells: number, kib: number) => `The agent's memory in ${int(cells)} pieces (chunks) of ${kib} KiB. Each cell is one piece.`,
    heatmap: 'Memory heatmap',
    perChunk: ' · one cell per piece (chunk)',
  },
  image: { title: 'Image', subtitle: 'What you hand over: a verifiable copy (not signed) of the memory at one step, to open in any window.' },
  transcript: { title: 'Transcript', subtitle: 'The record of this session, in order and as measured: what was done, when, and what it cost.' },
  limits: (module: string) => `Limits: snapshots are taken only at step boundaries; a snapshot restores only into the same agent module (${module}…), and an image carries its module and asks before running one this page does not have; the snapshot store and the effect log live in this tab's memory; after a reload only the main branch's latest step survives (autosaved in this browser), and forks are not autosaved. Save an image to keep more.`,
  recorded: (n: number, date: string | null) => `Recorded mode serves real answers captured once from the live provider (${n} answers${date ? `, recorded ${date}` : ''}). Every number on this page is measured in this browser, reported by the provider, or labeled as derived from recorded values.`,
  credit: 'After Smalltalk-80 (Xerox PARC, 1980), whose image kept a whole running system in one file that could be saved and resumed; its Inspector, Transcript and notifier name the panels here. ChronoImage revives the image for one WebAssembly agent; it does not revive the language, the live object system or the windowed environment.',
};
const STATUS_ES: Record<string, string> = { ready: 'lista', running: 'corriendo', blocked: 'bloqueada', done: 'terminada', failed: 'fallida', crashed: 'caída' };
const BUSY_ES: Record<string, string> = {
  'Loading the agent': 'Cargando el agente', Running: 'Ejecutando', Crashing: 'Provocando el fallo', Racing: 'Compitiendo', Restoring: 'Restaurando',
  Forking: 'Bifurcando', 'Running both branches': 'Ejecutando ambas ramas', 'Saving the image': 'Guardando la imagen', 'Starting a new run': 'Iniciando una nueva ejecución',
  'Verifying the image': 'Verificando la imagen', 'Resuming the saved run': 'Reanudando la ejecución guardada', 'Clearing the saved state': 'Borrando el estado guardado', 'Switching mode': 'Cambiando de modo', Stepping: 'Avanzando un paso',
};
const es: typeof en = {
  branch: { main: 'Ejecución principal', 'fork-a': 'Rama A', 'fork-b': 'Rama B' },
  status: (s: string) => STATUS_ES[s] ?? s,
  busy: (label: string) => BUSY_ES[label] ?? label,
  starting: 'Iniciando',
  demo: {
    run: { title: 'El agente trabaja', detail: (n: number) => `Ejecútalo hasta el paso ${n}: después de cada paso se guarda una copia de su memoria (snapshot). ¿Qué guardaba en cada paso?` },
    crash: { title: (n: number) => `Algo sale mal (se cae en el paso ${n})`, detail: (n: number) => `El agente vivo se descarta en el paso ${n}, como en un fallo: sus copias sobreviven, ¿qué se pierde y qué se conserva?` },
    race: { title: 'Recuperarlo sin repetir nada', detail: 'Tres caminos de vuelta al paso del fallo, cada uno medido cinco veces: empezar de cero, repetir con las respuestas guardadas o pegar la copia. ¿Cuánto cuesta recuperarlo?' },
    proceed: { title: 'Seguir desde la copia', detail: 'Pega la copia en un agente nuevo y ejecuta hasta el final. ¿Termina igual que si nunca se hubiera caído?' },
    review: { title: 'Revisar su memoria', detail: 'Abre el Inspector en el paso del fallo: lee lo que el agente guardaba y busca una palabra a lo largo del tiempo. ¿Desde cuándo cree esto?' },
    fork: {
      title: 'Corregir y probar qué habría pasado',
      detail: (step: number) => `Como en una partida guardada, juega desde el paso ${step} dos veces: A como antes y B con otra estrategia. Antes de ejecutarlas puedes corregir una palabra de B en el Inspector. ¿Qué habría hecho distinto?`,
      needsLive: (step: number) => `Esta edición hace una pregunta no grabada en el paso ${step}. Activa el modo en vivo o elige otra edición en el panel Fork.`,
      ready: (step: number | null) => `Bifurcado en el paso ${step}: ambas ramas están listas y aún no se ejecutan. Corrige una palabra de B en el Inspector si quieres y ejecútalas para ver el efecto.`,
      forkAction: 'Bifurcar',
      runAction: 'Ejecutar ambas',
    },
    save: { title: 'Entregar la imagen a otra persona', detail: (n: number) => `Guarda la ejecución en el paso ${n} como archivo .chrono (una copia verificable, no firmada) y ábrelo en otra ventana: ¿otra persona puede ver exactamente lo que viste?`, detailEdited: (n: number) => `Guarda la rama B en el paso ${n}, con tu edición dentro, como archivo .chrono (una copia verificable, no firmada), y ábrelo en otra ventana: ¿tu edición viaja con ella?` },
  },
  editStop: { note: 'Esta rama está detenida por tu edición.', why: '¿Por qué?' },
  shortDemo: {
    from: (step: number) => `Esta ejecución viene de una imagen del paso ${step}.`,
    fromZero: 'Empezar la demo desde cero',
    noRace: (step: number) => `La carrera no se ofrece aquí: esta ejecución empieza en el paso ${step} y una imagen no trae los pasos anteriores, que dos de las tres formas necesitan.`,
    cont: { title: 'Seguir desde la imagen', detail: (step: number) => `Ejecuta el agente desde el paso ${step} hasta su respuesta final. ¿Qué hace con lo que ya sabía?` },
    review: { title: 'Revisar su memoria', detail: (step: number) => `Abre el Inspector en el paso ${step}: lee lo que el agente guardaba y busca una palabra entre las copias guardadas. ¿Desde cuándo cree esto?` },
    fork: { title: 'Probar otra estrategia', detail: (step: number, s: number, wf: number) => `Como en una partida guardada, juega el paso ${step} dos veces: A como antes, B con la estrategia ${s} (work_factor ${wf}). Antes de ejecutarlas puedes corregir una palabra de B en el Inspector. ¿Qué habría hecho con otra estrategia?`, needsLive: (step: number) => `Esto necesita el modo en vivo: desde el paso ${step} la otra estrategia hace preguntas sin respuesta grabada. Activa el modo en vivo para usarla.` },
    save: { title: 'Guardarla de nuevo', detail: (step: number) => `Guarda la ejecución en el paso ${step} como un archivo .chrono nuevo (una copia verificable, no firmada). ¿Otra persona puede ver exactamente lo que viste?` },
  },
  drop: 'Suelta una imagen .chrono para reanudarla',
  dismiss: 'cerrar',
  guided: { title: 'Demo guiada', subtitle: 'La historia en orden. Cada botón hace la operación real; nada se reproduce desde un video.' },
  view: { full: 'Ver toda la página', simple: 'Vista simple' },
  run: {
    title: 'Ejecución',
    subtitle: (help: (term: 'text' | 'snapshot') => ReactNode, mib: number, parts: number, words: number): ReactNode => (
      <>El agente lee <em>Frankenstein</em>{help('text')} en {parts} partes. Después de cada una le pregunta a una IA de qué trata, usando sus {words} palabras más importantes de todo lo leído. Tras cada paso se guarda una copia de toda su memoria ({mib} MiB){help('snapshot')}.</>
    ),
    run: 'Ejecutar', pause: 'Pausa', pauseTitle: 'Detener después del paso actual', step: 'Paso', newRun: 'Nueva ejecución',
    strategy: (s: number) => ` · strategy ${s}`,
    modified: ' · modificada',
    line: (label: string, status: string, done: boolean, step: number, total: number) => `${label}: ${status}, ${done ? 'respuesta final guardada' : `paso ${step} de ${total}`}`,
  },
  recover: { title: 'Fallo y recuperación', subtitle: 'Descarta la instancia viva en el paso N y compara tres formas de recuperar el estado de N.' },
  fork: { title: 'Fork' },
  inspector: { title: 'Inspector', audit: 'Lo que el agente tenía en memoria en un paso dado, y lo que puedes corregir.', subtitle: (branch: string, final: boolean, step: number | null) => `${branch}, snapshot después de ${final ? 'la respuesta final' : `el paso ${step ?? '—'}`}` },
  memory: {
    title: 'Memoria',
    subtitle: (cells: number, kib: number) => `La memoria del agente en ${int(cells)} trozos (chunks) de ${kib} KiB. Cada celda es un trozo.`,
    heatmap: 'Mapa de memoria',
    perChunk: ' · una celda por trozo (chunk)',
  },
  image: { title: 'Imagen', subtitle: 'Lo que entregas: una copia verificable (no firmada) de la memoria en un paso, para abrir en cualquier ventana.' },
  transcript: { title: 'Transcript', subtitle: 'El registro de esta sesión, en orden y tal como se midió: qué se hizo, cuándo y cuánto costó.' },
  limits: (module: string) => `Límites: los snapshots se toman solo entre pasos; un snapshot solo se restaura en el mismo módulo del agente (${module}…), y una imagen trae su módulo y pregunta antes de ejecutar uno que esta página no tiene; el almacén de snapshots y el registro de efectos viven en la memoria de esta pestaña; tras recargar solo sobrevive el último paso de la rama principal (autoguardado en este navegador) y las bifurcaciones no se autoguardan. Guarda una imagen para conservar más.`,
  recorded: (n: number, date: string | null) => `El modo Grabado sirve respuestas reales capturadas una vez del proveedor en vivo (${n} respuestas${date ? `, grabadas el ${date}` : ''}). Cada número de esta página se midió en este navegador, lo informó el proveedor o está marcado como derivado de valores grabados.`,
  credit: 'Inspirado en Smalltalk-80 (Xerox PARC, 1980), cuya imagen guardaba un sistema completo en ejecución en un archivo que se podía guardar y reanudar; su Inspector, su Transcript y su notifier dan nombre a los paneles. ChronoImage revive la imagen para un agente WebAssembly; no revive el lenguaje, el sistema de objetos vivos ni el entorno de ventanas.',
};
const COPY: Record<Lang, typeof en> = { en, es };
const STOPPED = new Set(['done', 'crashed', 'blocked', 'failed']);
const mainStopped = (s: AppState) => STOPPED.has(s.branches[0].status);
const branchesStopped = (s: AppState) => s.branches.slice(1).every(b => STOPPED.has(b.status));
const CRASH_STEP_DEMO = 9;

export default function App() {
  const { state, error, busy, progress, call, query, clearError } = useRuntime();
  const [lang, setLang] = useState<Lang>(initialLang);
  useEffect(() => applyLang(lang), [lang]);
  const c = COPY[lang];
  const [view, setView] = useState<ViewMode>(initialView);
  // The panel the user was last taken to ("Look at it here", or what a demo button revealed): shown in the simple view next to the step's own.
  const [looked, setLooked] = useState<PanelId | null>(null);
  const simple = view === 'simple';
  const chooseView = (next: ViewMode) => {
    applyView(next);
    setLooked(null);
    setView(next);
  };
  // Scroll to a place and frame it; in the simple view first make sure the panel that holds it is shown.
  const look = (id: string, timeoutMs?: number, emphasize?: boolean) => {
    const panel = panelOf(id);
    if (panel) setLooked(panel);
    return reveal(id, timeoutMs, emphasize);
  };
  const [selectedBranch, setSelectedBranch] = useState<BranchId>('main');
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const [inspect, setInspect] = useState<InspectView | null>(null);
  const [heatmap, setHeatmap] = useState<HeatmapView | null>(null);
  const [race, setRace] = useState<RaceResult | null>(null);
  const [forkSummary, setForkSummary] = useState<ForkSummary | null>(null);
  const [exported, setExported] = useState<SavedImage | null>(null);
  const [reviewed, setReviewed] = useState(false);
  // "How it works": the chunks that changed in the main branch's latest step, as measured in this run.
  const [latestChange, setLatestChange] = useState<{ step: number; changed: number[]; chunkCount: number; previous: boolean } | null>(null);
  const mainStep = state?.branches[0]?.step ?? 0;
  const moduleSha = state?.module.sha256;
  useEffect(() => {
    if (mainStep < 1) return;
    let alive = true;
    void query(async api => {
      const h = await api.heatmap('main', mainStep);
      if (alive) setLatestChange({ step: mainStep, changed: h.changed, chunkCount: h.chunkCount, previous: h.previous });
    });
    return () => {
      alive = false;
    };
  }, [mainStep, moduleSha, query]);
  const [forkStepChoice, setForkStepChoice] = useState(DEFAULT_FORK_STEP);
  // Branch B's edit; a null work factor means "same as the main run".
  const [editStrategy, setEditStrategy] = useState(1);
  const [editWorkFactor, setEditWorkFactor] = useState<number | null>(null);
  const [coverage, setCoverage] = useState<{ key: string; value: ForkCoverage } | null>(null);
  const [dragging, setDragging] = useState(false);
  // The UI drives runs one step per Worker call, so Pause only has to stop
  // issuing calls (a long call inside the Worker would not see a pause
  // message until it finished; measured in Chrome).
  const pauseRequested = useRef(false);
  const runLoop = (label: string, next: (api: Remote<RuntimeApi>) => Promise<AppState>, stopped: (s: AppState) => boolean, until?: (s: AppState) => boolean) =>
    call(label, async api => {
      pauseRequested.current = false;
      // Step first: a blocked run (e.g. LiveRequired) is retried on Run.
      let current = await next(api);
      while (!pauseRequested.current && !stopped(current) && !(until?.(current))) current = await next(api);
      return current;
    });

  const mainView = state?.branches[0];
  const edit: ForkEdit = { strategy: editStrategy, workFactor: editWorkFactor ?? mainView?.workFactor ?? 0 };
  const branch = state?.branches.find(b => b.id === selectedBranch) ?? state?.branches[0] ?? null;
  const running = busy === 'Running' || busy === 'Running both branches';
  // With nothing selected, the view follows the branch's current step (its latest snapshot).
  const latestStep = branch?.snapshotSteps.at(-1) ?? null;
  const step = selectedStep !== null && branch?.snapshotSteps.includes(selectedStep) ? selectedStep : latestStep;
  const revision = viewRevision(state);
  const branchId = branch?.id ?? null;
  const forked = (state?.branches.length ?? 0) === 3;

  useEffect(() => {
    if (branchId === null || step === null) return;
    let alive = true;
    void query(async api => {
      const [i, h] = await Promise.all([api.inspect(branchId, step), api.heatmap(branchId, step)]);
      if (alive) {
        setInspect(i);
        setHeatmap(h);
      }
    });
    return () => {
      alive = false;
    };
  }, [branchId, step, revision, query]);

  useEffect(() => {
    if (!forked) return;
    let alive = true;
    void query(async api => {
      const summary = await api.forkSummary();
      if (alive) setForkSummary(summary);
    });
    return () => {
      alive = false;
    };
  }, [forked, revision, query]);

  // Step 4 asks "does it end exactly as if it had never crashed?". When the final step comes after a crash and a restore, the Worker runs the
  // whole job again in the background (it gives way to every action) and the narrator says whether the final memory has the same fingerprint.
  // The last word searched in the Inspector: the narrator says what it found for as long as nothing else has happened (a search leaves no Transcript entry).
  const [searched, setSearched] = useState<{ afterSeq: number; id: number; result: TermSearch } | null>(null);
  const [verified, setVerified] = useState<{ seq: number; check: UninterruptedCheck | null } | null>(null);
  const finalSeq = state ? finalAfterRestore(state.transcript) : null;
  useEffect(() => {
    if (finalSeq === null) return;
    let alive = true;
    void query(api => api.verifyUninterrupted()).then(check => {
      if (alive) setVerified({ seq: finalSeq, check });
    });
    return () => {
      alive = false;
    };
  }, [finalSeq, query]);
  // Demo progress counts from the latest new run or imported image only.
  const sinceRun = (() => {
    const t = state?.transcript ?? [];
    let start = 0;
    t.forEach((e, i) => { if (e.kind === 'boot' || e.kind === 'import') start = i; });
    return t.slice(start);
  })();
  const has = (kind: string) => sinceRun.some(e => e.kind === kind);

  // In Recorded mode, find out (by running them offline) which configs for B
  // can be served from the recorded answers. Only while idle, and the Worker
  // makes measured actions wait for it, so it never overlaps a measurement.
  const coverageKey = `${sinceRun[0]?.seq ?? -1}:${forkStepChoice}`;
  const wantCoverage = state?.mode === 'recorded' && !!mainView?.snapshotSteps.includes(forkStepChoice) && busy === null;
  const haveCoverage = coverage?.key === coverageKey;
  useEffect(() => {
    if (!wantCoverage || haveCoverage) return;
    let alive = true;
    void query(async api => {
      const value = await api.forkCoverage(forkStepChoice);
      if (alive) setCoverage({ key: coverageKey, value });
    });
    return () => {
      alive = false;
    };
  }, [wantCoverage, haveCoverage, coverageKey, forkStepChoice, query]);
  const shownCoverage = haveCoverage ? coverage.value : null;

  const shownInspect = inspect && inspect.branch === branchId && inspect.step === step ? inspect : null;
  const shownHeatmap = heatmap && heatmap.branch === branchId && heatmap.step === step ? heatmap : null;
  const shownFork = forked ? forkSummary : null;
  // What the page says about the last thing done (spec 3, U1), from the Transcript and the state.
  const narration = state ? narrate({ state, race, verified, search: searched }, lang) : null;
  // The branch that has a question waiting without an answer, for the plain LiveRequired message.
  const blockedBranch = state?.branches.find(b => b.status === 'blocked' && b.pending) ?? null;
  // One dialog for a stop caused by the user's own edit. Closing it leaves the branch stopped; it does not open again for the same stop.
  const [closedStop, setClosedStop] = useState<string | null>(null);
  // An error is shown once: the one above, or the branch's own in the Run panel, never both; closing it above also acknowledges the branch's copy.
  const [ackedError, setAckedError] = useState<string | null>(null);
  const stopDialog = state ? editDialogFor(state.branches, state.mode) : null;
  const openDialog = stopDialog && stopDialog.key !== closedStop ? stopDialog : null;
  const busyAction = busy !== null;
  const main = state?.branches[0];

  const resetView = () => {
    setLooked(null);
    setReviewed(false);
    setRace(null);
    setForkSummary(null);
    setSelectedBranch('main');
    setSelectedStep(null);
  };
  const runErrorAction = (action: 'new-run' | 'dismiss') => {
    if (action === 'new-run') void newRun(state?.workFactor);
    setAckedError(null);
  };
  const newRun = (workFactor?: number) => {
    resetView();
    return call('Starting a new run', api => api.boot(workFactor === undefined ? undefined : { workFactor }));
  };
  // Resume what the browser saved. Only on the user's click. The view is reset only if it worked,
  // so a refused image leaves the current session (race table, selection) as it was.
  const resumeSaved = async () => {
    const result = await call('Resuming the saved run', api => api.resumeAutosave());
    if (result && result.autosave.status.kind === 'idle' && result.autosave.resumed) {
      resetView();
      setSelectedStep(result.autosave.resumed.step);
      setForkStepChoice(Math.max(DEFAULT_FORK_STEP, result.autosave.resumed.step));
    }
  };
  const importFile = (file: File) => {
    void call('Verifying the image', async api => {
      // The limit is checked on the File, before any byte is read into memory.
      if (file.size > MAX_IMAGE_FILE_BYTES) {
        throw new ImageFormatError(`The file is ${bytes(file.size)}; an image is at most ${bytes(MAX_IMAGE_FILE_BYTES)}. Nothing was read.`);
      }
      const opened = await api.openImage(new Uint8Array(await file.arrayBuffer()));
      // An image with a module this page has not loaded waits for the consent notice; nothing changes until then.
      if (opened.kind === 'resumed') {
        resetView();
        setSelectedStep(opened.result.step);
        setForkStepChoice(Math.max(DEFAULT_FORK_STEP, opened.result.step));
      }
    });
  };
  const confirmModule = () => {
    const pending = state?.pendingModule;
    if (!pending) return;
    void call('Starting the module from the image', async api => {
      const result = await api.confirmForeignModule(pending.token);
      resetView();
      setSelectedStep(result.step);
      setForkStepChoice(Math.max(DEFAULT_FORK_STEP, result.step));
    });
  };
  const cancelModule = () => void call('Cancelling', api => api.cancelForeignModule());
  const forkWithEdit = (api: Remote<RuntimeApi>) => {
    setForkSummary(null);
    return api.fork(forkStepChoice, edit);
  };
  const afterFork = () => {
    setSelectedBranch('fork-b');
    setSelectedStep(null);
  };

  const editedB = state?.branches.find(b => b.id === 'fork-b' && b.edits.some(e => e.branch === 'fork-b')) ?? null;
  const editedBStep = editedB ? (editedB.snapshotSteps.at(-1) ?? editedB.step) : CRASH_STEP_DEMO;
  const demo: DemoStep[] = state && main ? [
    {
      id: 'run', title: c.demo.run.title, detail: c.demo.run.detail(DEFAULT_FORK_STEP), done: main.step >= DEFAULT_FORK_STEP || has('crash'),
      run: async () => {
        await runLoop('Running', api => api.advance(), mainStopped, s => s.branches[0].step >= DEFAULT_FORK_STEP);
        void look('run-panel');
      },
    },
    {
      id: 'crash', title: c.demo.crash.title(CRASH_STEP_DEMO), detail: c.demo.crash.detail(CRASH_STEP_DEMO), done: has('crash'),
      run: async () => {
        setRace(null);
        await call('Crashing', api => api.runToAndCrash(Math.max(CRASH_STEP_DEMO, main.step)));
        void look('recover-panel');
      },
    },
    {
      id: 'race', title: c.demo.race.title, detail: c.demo.race.detail, done: has('race'),
      run: async () => {
        await call('Racing', async api => { setRace(await api.race(5)); });
        void look('race-results');
      },
    },
    {
      id: 'proceed', title: c.demo.proceed.title, detail: c.demo.proceed.detail, done: has('restore') && state.crash === null && main.status === 'done',
      run: async () => {
        if (state.crash) await call('Restoring', api => api.resumeFromSnapshot());
        await runLoop('Running', api => api.advance(), mainStopped);
        void look('run-panel');
      },
    },
    {
      id: 'review', title: c.demo.review.title, detail: c.demo.review.detail, done: reviewed,
      run: async () => {
        setReviewed(true);
        setSelectedBranch('main');
        setSelectedStep(CRASH_STEP_DEMO);
        void look('inspector-panel');
      },
    },
    {
      id: 'fork', title: c.demo.fork.title,
      detail: forked && !branchesStopped(state)
        ? c.demo.fork.ready(state.forkStep)
        : c.demo.fork.detail(forkStepChoice),
      action: forked && !branchesStopped(state) ? c.demo.fork.runAction : c.demo.fork.forkAction,
      done: forked && branchesStopped(state),
      run: async () => {
        // Two visible actions: fork (branches ready at the fork step), then run both.
        if (forked) {
          await runLoop('Running both branches', api => api.advanceBranches(), branchesStopped);
          void look('fork-effect');
          return;
        }
        const ok = await call('Forking', async api => {
          if (state.mode === 'recorded') {
            const check = await api.forkCoverage(forkStepChoice);
            const at = check.options.find(o => o.strategy === edit.strategy && o.workFactor === edit.workFactor)?.needsLiveAtStep ?? null;
            if (at !== null) throw Object.assign(new Error(c.demo.fork.needsLive(at)), { name: 'NeedsLive' });
          }
          return forkWithEdit(api);
        });
        if (!ok) return;
        afterFork();
        void look('fork-panel');
      },
    },
    {
      // With a live edit in branch B, the image saved is branch B at its latest step, so the edit travels in the file; otherwise main at step 9.
      id: 'save', title: c.demo.save.title, detail: editedB ? c.demo.save.detailEdited(editedBStep) : c.demo.save.detail(CRASH_STEP_DEMO), done: has('export'), manual: true,
      run: async () => {
        const target: BranchId = editedB ? 'fork-b' : 'main';
        const at = editedB ? editedBStep : CRASH_STEP_DEMO;
        setSelectedBranch(target);
        setSelectedStep(at);
        await call('Saving the image', async api => { setExported({ ...(await api.exportImage(target, at)), branch: target }); });
        void look('image-section');
      },
    },
  ] : [];
  // Spec 3, U3: a run that begins from an image has no steps before it, so the demo becomes a short path in which no step offers an action
  // that would fail. "Done" counts what happened since the image was opened (sinceRun starts at the last boot or import).
  const startStep = state?.imported?.step ?? null;
  const forkFrom = startStep === null ? forkStepChoice : Math.max(forkStepChoice, startStep);
  const needsLiveAt = state?.mode === 'recorded' && shownCoverage && shownCoverage.step === forkFrom
    ? shownCoverage.options.find(o => o.strategy === edit.strategy && o.workFactor === edit.workFactor)?.needsLiveAtStep ?? null
    : null;
  const shortDemo: DemoStep[] = state && main && startStep !== null ? [
    {
      id: 'continue', title: c.shortDemo.cont.title, detail: c.shortDemo.cont.detail(startStep), done: main.status === 'done',
      run: async () => {
        await runLoop('Running', api => api.advance(), mainStopped);
        void look('run-panel');
      },
    },
    {
      id: 'review', title: c.shortDemo.review.title, detail: c.shortDemo.review.detail(startStep), done: reviewed,
      run: async () => {
        setReviewed(true);
        setSelectedBranch('main');
        setSelectedStep(startStep);
        void look('inspector-panel');
      },
    },
    {
      id: 'fork', title: c.shortDemo.fork.title,
      detail: c.shortDemo.fork.detail(forkFrom, edit.strategy, edit.workFactor),
      action: forked && !branchesStopped(state) ? c.demo.fork.runAction : c.demo.fork.forkAction,
      done: forked && branchesStopped(state),
      blocked: !forked && needsLiveAt !== null ? c.shortDemo.fork.needsLive(needsLiveAt) : undefined,
      run: async () => {
        if (forked) {
          await runLoop('Running both branches', api => api.advanceBranches(), branchesStopped);
          void look('fork-effect');
          return;
        }
        const ok = await call('Forking', async api => forkWithEdit(api));
        if (!ok) return;
        afterFork();
        void look('fork-panel');
      },
    },
    {
      id: 'save', title: c.shortDemo.save.title, detail: c.shortDemo.save.detail(main.step), done: has('export'), manual: true,
      run: async () => {
        setSelectedBranch('main');
        setSelectedStep(main.step);
        await call('Saving the image', async api => { setExported({ ...(await api.exportImage('main', main.step)), branch: 'main' }); });
        void look('image-section');
      },
    },
  ] : [];
  const demoSteps = startStep !== null ? shortDemo : demo;


  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) importFile(file);
  };

  return (
    <LangContext.Provider value={lang}>
    <PanelVisibility simple={simple} steps={demoSteps} looked={looked}>
    <div
      className="ci-canvas min-h-screen bg-canvas text-body"
      data-view={view}
      onDragOver={e => { e.preventDefault(); setDragging(true); }}
      onDragLeave={e => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={onDrop}
    >
      <Header
        state={state}
        disabled={busyAction}
        onLive={on => void call('Switching mode', api => api.setLive(on))}
        onWorkFactor={value => { setEditWorkFactor(null); void newRun(value); }}
        onLang={setLang}
      />
      <HowItWorks chunkCount={state?.chunkCount ?? null} changed={latestChange && latestChange.step === mainStep && latestChange.previous ? latestChange.changed : null} changedStep={latestChange && latestChange.step === mainStep && latestChange.previous ? latestChange.step : null} />
      {state && main && (
        <DemoBar steps={demoSteps} busy={busyAction}>
          <Narrator narration={narration} onLook={panel => void look(panel)} />
        </DemoBar>
      )}
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-accent-950/70 text-lg text-accent-100">{c.drop}</div>
      )}

      <main className="mx-auto max-w-[1500px] space-y-6 px-6 py-6">
        {openDialog && state && (
          <EditDialog
            key={openDialog.key}
            data={openDialog}
            branchName={openDialog.branchId === 'main' ? null : c.branch[openDialog.branchId]}
            liveAvailable={state.liveAvailable}
            liveReason={state.liveUnavailableReason}
            busy={busyAction}
            onClose={() => setClosedStop(openDialog.key)}
            onAskLive={() => {
              const id = openDialog.branchId;
              setClosedStop(openDialog.key);
              void call('Asking the AI', async api => {
                await api.setLive(true);
                await (id === 'main' ? api.advance() : api.advanceBranches());
              });
            }}
          />
        )}
        {error && !(error.name === 'LiveRequired' && stopDialog) && (
          <ErrorNotice
            id="error"
            error={error}
            pending={blockedBranch?.pending ?? null}
            edits={blockedBranch?.edits ?? []}
            onAction={runErrorAction}
            onDismiss={() => { setAckedError(errorKey(error)); clearError(); }}
          />
        )}
        {!state && !error && <p className="text-muted">{busy ? c.busy(busy) : c.starting}…</p>}

        {state && main && branch && (
          <>
            {state.pendingModule && (
              <ModuleConsent pending={state.pendingModule} busy={busyAction} onConfirm={confirmModule} onCancel={cancelModule} />
            )}
            <AutosaveBar
              autosave={state.autosave}
              simple={simple}
              waitingForModule={state.pendingModule?.source === 'autosave'}
              busy={busyAction}
              onResume={() => void resumeSaved()}
              onClear={() => void call('Clearing the saved state', api => api.clearAutosave())}
            />
            <Panel
              title={c.guided.title}
              subtitle={c.guided.subtitle}
              actions={<Button id="view-toggle" onClick={() => chooseView(simple ? 'full' : 'simple')}>{simple ? c.view.full : c.view.simple}</Button>}
            >
              {startStep !== null && (
                <div id="demo-from-image" className="mb-3 space-y-1 rounded-md border border-line bg-inset/30 p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-semibold text-strong">{c.shortDemo.from(startStep)}</span>
                    <Button id="demo-from-zero" disabled={busyAction} onClick={() => void newRun(state?.workFactor)}>{c.shortDemo.fromZero}</Button>
                  </div>
                  <p id="demo-no-race" className="text-xs text-muted">{c.shortDemo.noRace(startStep)}</p>
                </div>
              )}
              {simple ? <CurrentStep steps={demoSteps} busy={busyAction} onWholePage={() => chooseView('full')} /> : <GuidedDemo steps={demoSteps} busy={busyAction} />}
            </Panel>

            <PanelGrid ids={['run-panel', 'recover-panel']} className="">
                <Panel
                  id="run-panel"
                 
                  title={c.run.title}
                  subtitle={c.run.subtitle(term => <Help term={term} />, state.chunkCount * state.chunkSize / 1048576, TOTAL_STEPS - 1, TOP_TERMS)}
                  actions={
                    <>
                      <Button id="run" variant="primary" disabled={busyAction || main.status === 'done' || main.status === 'crashed'} onClick={() => void runLoop('Running', api => api.advance(), mainStopped)}>{c.run.run}</Button>
                      <Button id="pause" disabled={!running} onClick={() => { pauseRequested.current = true; }} title={c.run.pauseTitle}>{c.run.pause}</Button>
                      <Button id="step" disabled={busyAction || main.status === 'done' || main.status === 'crashed'} onClick={() => void call('Stepping', api => api.advance())}>{c.run.step}</Button>
                      <Button id="new-run" disabled={busyAction} onClick={() => void newRun(state.workFactor)}>{c.run.newRun}</Button>
                    </>
                  }
                >
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    {state.branches.map(b => (
                      <button
                        key={b.id}
                        type="button"
                        data-branch-tab={b.id}
                        onClick={() => { setSelectedBranch(b.id); setSelectedStep(null); }}
                        className={`rounded-md px-3 py-1 text-sm ${b.id === branch.id ? 'ci-selected bg-raised-strong text-title' : 'text-muted hover:text-body'}`}
                      >
                        {c.branch[b.id]}{b.id !== 'main' && c.run.strategy(b.strategy)}{b.id === 'fork-b' && (b.strategy !== state.branches[1]?.strategy || b.workFactor !== state.branches[1]?.workFactor || b.edits.some(e => e.branch === b.id)) && c.run.modified} <span className="font-mono text-xs">· {c.status(b.status)}</span>
                      </button>
                    ))}
                    <span className="ml-auto font-mono text-xs text-faint" id="status">
                      {busy ? `${c.busy(busy)}…` : c.run.line(c.branch[branch.id], c.status(branch.status), branch.status === 'done', branch.step, TOTAL_STEPS)}
                    </span>
                  </div>
                  {stopDialog && !openDialog && stopDialog.branchId === branch.id && (
                    <p id="edit-stop-note" className="mb-3 text-sm text-muted">
                      {c.editStop.note}{' '}
                      <button type="button" id="edit-stop-why" className="text-accent-300 underline" onClick={() => setClosedStop(null)}>{c.editStop.why}</button>
                    </p>
                  )}
                  {branch.error && branch.status !== 'crashed' && stopDialog?.branchId !== branch.id && errorKey(branch.error) !== errorKey(error) && errorKey(branch.error) !== ackedError && (
                    <div className="mb-3"><ErrorNotice error={branch.error} pending={branch.pending} edits={branch.edits} onAction={runErrorAction} /></div>
                  )}
                  <Timeline
                    branch={branch}
                    chunkSize={state.chunkSize}
                    selected={step}
                    forkStep={branch.forkedFrom?.step ?? (branch.id === 'main' ? state.forkStep : null)}
                    crashStep={branch.id === 'main' ? state.crash?.step ?? null : null}
                    importedStep={branch.id === 'main' ? state.imported?.step ?? null : null}
                    onSelect={setSelectedStep}
                  />
                </Panel>

                <Panel id="recover-panel" title={c.recover.title} subtitle={c.recover.subtitle}>
                  <div className="space-y-4">
                    <Notifier
                      state={state}
                      busy={busyAction}
                      onProceed={() => void call('Restoring', api => api.resumeFromSnapshot())}
                      onInspect={() => { setSelectedBranch('main'); setSelectedStep(state.crash!.step); void look('inspector-panel', 5000, false); }}
                      onAbandon={() => void newRun(state.workFactor)}
                    />
                    <RecoveryRace
                      state={state}
                      busy={busyAction}
                      progress={progress}
                      race={race}
                      onCrash={n => { setRace(null); void call('Crashing', api => api.runToAndCrash(n)); }}
                      onRace={reps => void call('Racing', async api => { setRace(await api.race(reps)); })}
                    />
                  </div>
                </Panel>
            </PanelGrid>

            <Panel id="fork-panel" title={c.fork.title}>
              <ForkView
                state={state}
                summary={shownFork}
                busy={busyAction}
                forkStep={forkStepChoice}
                onForkStep={setForkStepChoice}
                edit={edit}
                onEdit={next => { setEditStrategy(next.strategy); setEditWorkFactor(next.workFactor); }}
                coverage={shownCoverage}
                onFork={() => void call('Forking', forkWithEdit).then(ok => { if (ok) afterFork(); })}
                onRun={() => void runLoop('Running both branches', api => api.advanceBranches(), branchesStopped).then(() => look('fork-effect', 5000, false))}
              />
            </Panel>

            <PanelGrid ids={['inspector-panel', 'memory-panel', 'image-section', 'transcript-panel']} className="items-start">
                <Panel collapsible id="inspector-panel" title={c.inspector.title} subtitle={`${c.inspector.audit} ${c.inspector.subtitle(c.branch[branch.id], step === TOTAL_STEPS, step)}`}>
                  <Inspector
                    view={shownInspect}
                    chunkSize={state.chunkSize}
                    chunkCount={state.chunkCount}
                    recorded={state.mode === 'recorded'}
                    edits={branch.edits}
                    pendingPrompt={branch.pending?.prompt ?? null}
                    liveEditReason={state.liveEdit.available ? null : state.liveEdit.reason}
                    // Not a busy-gated call: the edit may be made while the run is going;
                    // the Worker writes it at the next safepoint.
                    onSearch={async (id, word) => {
                      const result = await query(async api => {
                        try {
                          return await api.searchTerm(id, word);
                        } catch (error) {
                          return toUiError(error);
                        }
                      });
                      if (result && 'rows' in result) {
                        const afterSeq = state.transcript.filter(e => e.kind !== 'error').at(-1)?.seq ?? -1;
                        setSearched(previous => ({ afterSeq, id: (previous?.id ?? 0) + 1, result }));
                      }
                      return result ?? { name: 'Error', message: 'The search could not run' };
                    }}
                    onEditTerm={async (slot, patch) => {
                      const id = branch.id;
                      const result = await query(async api => {
                        try {
                          await api.editTerm(id, slot, patch);
                          return null;
                        } catch (error) {
                          return toUiError(error);
                        }
                      });
                      return result;
                    }}
                  />
                </Panel>
                <Panel collapsible id="memory-panel" title={c.memory.title} subtitle={c.memory.subtitle(state.chunkCount, state.chunkSize / 1024)}>
                  <p className="mb-2 text-xs text-faint">{c.memory.heatmap}<Help term="heatmap" />{c.memory.perChunk}<Help term="chunk" /></p>
                  <Heatmap
                    view={shownHeatmap}
                    chunkSize={state.chunkSize}
                    onReadChunk={(id, atStep, index) => query(api => api.readChunk(id, atStep, index))}
                  />
                </Panel>
                <Panel collapsible id="image-section" title={c.image.title} subtitle={c.image.subtitle}>
                  <ImagePanel
                    state={state}
                    branch={branch.id}
                    step={step}
                    busy={busyAction}
                    exported={exported}
                    onExport={() => {
                      const id = branch.id;
                      if (step !== null) void call('Saving the image', async api => { setExported({ ...(await api.exportImage(id, step)), branch: id }); });
                    }}
                    onImport={importFile}
                  />
                </Panel>
                <Panel collapsible id="transcript-panel" title={c.transcript.title} subtitle={c.transcript.subtitle}>
                  <Transcript entries={state.transcript} />
                </Panel>
            </PanelGrid>

            <footer className="ci-footer space-y-1 border-t border-line pt-4 pb-8 text-xs text-faint" id="limits">
              <p>{c.limits(state.moduleHash.slice(0, 8))}</p>
              <p>{c.recorded(state.fixtures.entries, state.fixtures.recordedAt ? state.fixtures.recordedAt.slice(0, 10) : null)}</p>
              <p id="credit">{c.credit}</p>
            </footer>
          </>
        )}
      </main>
    </div>
    </PanelVisibility>
    </LangContext.Provider>
  );
}
