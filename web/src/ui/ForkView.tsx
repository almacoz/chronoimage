import type { AppState, BranchView, ForkCoverage, ForkEdit, ForkEffect, ForkSummary } from '../runtime/api.js';
import { FORK_WORK_FACTOR_CHOICES } from '../runtime/defaults.js';
import { TOTAL_STEPS } from './constants.js';
import { bytes, int, ms, shortHash } from './format.js';
import type { ReactNode } from 'react';
import { Help } from './Help.js';
import { useCopy } from './i18n.js';
import { Button, Notice } from './Panel.js';
import { PlainError } from './PlainError.js';
import { editDialogFor } from './editDialogData.js';

const mono = (text: string) => <span className="font-mono">{text}</span>;

const en = {
  plainIntro: (step: number) => `Like a saved game: from step ${step} the run is played twice. A is the same as before (the control) and B uses another strategy.`,
  strategy0: 'Strategy 0 ranks the agent\'s words by how many other words they are connected to (their degree) and asks the AI "Segment analysis. Key terms".',
  strategy1: 'Strategy 1 ranks them by score, which grows with how often a word appears and how connected it is, and asks the AI "Thematic focus. Central concepts".',
  name: { 'fork-a': 'Branch A', 'fork-b': 'Branch B', main: 'Main' } as Record<string, string>,
  ranks: ['degree', 'propagated score'],
  onlyIn: (b: string) => `◆ only in ${b}`,
  modified: 'Modified',
  heading: (name: string, s: number, wf: string) => `${name}: strategy ${s}, work_factor ${wf}`,
  control: 'unedited control',
  position: (done: boolean, step: number) => (done ? 'final answer' : `step ${step}`),
  status: (status: string) => status,
  label: (label: string) => label,
  topAt: (done: boolean, step: number, rank: string) => `Top 10 at ${done ? 'the final answer' : `step ${step}`}, ranked by ${rank}`,
  answersAfter: 'Answers after the fork point',
  effectLine: (seq: number, beforeFork: boolean, origin: string) => `effect ${seq}${beforeFork ? ' · asked before the fork' : ''} · ${origin}`,
  noAnswers: 'No answers yet.',
  computeAfter: (t: string, n: number) => `Guest compute after the fork: ${t} over ${n} steps (measured).`,
  change: {
    strategy: (from: string | number, to: string | number) => `strategy ${from} → ${to} at the fork`,
    workFactor: (from: string | number, to: string | number) => `work_factor ${from} → ${to} at the fork`,
    name: (step: number, from: string | number, to: string | number) => `live edit at step ${step}: renamed "${from}" → "${to}"`,
    score: (step: number, term: string, from: string | number, to: string | number) => `live edit at step ${step}: score of "${term}" ${from} → ${to}`,
  },
  effectTitle: 'Effect of your edit',
  effectSub: (step: number) => `computed from both branches' snapshots after step ${step}`,
  stopped: (step: number, error: string | null) => `Branch B stopped at step ${step}${error ? ` (${error})` : ''}; compared up to there.`,
  stoppedAt: (step: number) => `Branch B stopped at step ${step}; compared up to there.`,
  noEffect: (noChanges: boolean) => `No effect: ${noChanges ? "B's config equals A's, and" : 'after this edit'} both branches stayed identical in every step.`,
  controlCheck: 'Check that the copy is exact',
  controlUnknown: (step: number) => `Not checked: the main run has no snapshot at step ${step} yet; run it to the end.`,
  controlYes: (hash: string, aEdited: boolean): ReactNode => <>Yes: branch A ends identical to the main run (same fingerprint, SHA-256 {mono(hash)}).{aEdited && ' Branch A was edited live too.'}</>,
  controlNo: (a: string, m: string, aEdited: boolean): ReactNode => <>No: branch A does not end identical to the main run (A {mono(a)}, main {mono(m)}).{aEdited && ' Branch A was edited live, so it is no longer an unedited control.'}</>,
  yourEdit: 'Your edit',
  editNone: (step: number) => `None: B was forked at step ${step} with A's config.`,
  editList: (list: string) => `Branch B: ${list}.`,
  topLists: 'Top 10 lists',
  differIn: (n: ReactNode, total: string): ReactNode => <>Differ in {n} of {total} steps after the fork (terms or order).</>,
  topAria: 'Top 10 by step',
  final: 'final',
  differs: '≠ differs',
  same: '= same',
  enteredLeft: (entered: ReactNode, left: ReactNode): ReactNode => <>At the final step, only in B (entered): {entered}; only in A (left): {left}.</>,
  none: 'none',
  answers: 'Answers',
  answersSame: 'Every answer delivered after the fork is the same in both branches.',
  answersFirst: (step: number, final: boolean) => `The first answer that differs is the one delivered at ${final ? 'the final step' : `step ${step}`}.`,
  finalMemory: 'Final memory',
  chunksDiffer: (n: ReactNode, total: string, size: string): ReactNode => <>{n} of {total} chunks differ ({size}); the rest is shared.</>,
  guestCompute: 'Guest compute',
  compute: (a: string, b: string, n: string) => `A ${a}, B ${b} over ${n} steps after the fork (measured).`,
  titleRun: (step: number) => `Run the agent to step ${step} first`,
  titleCrash: 'Proceed from the crash first',
  titleChecking: 'Checking which edits run offline',
  titleNeedsLive: (step: number) => `Needs Live from step ${step}`,
  editorTitle: 'Edit and see the effect',
  forkAt: 'Fork at step',
  aKeeps: (s: number, wf: string) => `Branch A keeps strategy ${s}, work_factor ${wf}: the unedited control.`,
  coverageSummary: (ok: number, total: number, step: number) =>
    `Recorded mode: ${ok} of the ${total} configs B can get run on the recorded answers for a fork at step ${step} (each one was run offline); the others say "needs Live".`,
  bConfig: 'Branch B config block',
  strategy: 'strategy',
  needsLiveOption: ' · needs Live',
  sameAsA: 'Same as A: both branches should continue identically (a determinism check).',
  locked: (step: number) => `Run to step ${step} or later to enable editing.`,
  lockedResumed: (step: number, from: number) => `This run starts at step ${from} (resumed from an image), so there is no snapshot at step ${step}. Choose step ${from} or later to enable editing.`,
  checking: 'Checking offline which configs for B can run on the recorded answers…',
  needsLive: 'Needs Live',
  needsLiveIntro: (step: number, t: string) => ` in Recorded mode for a fork at step ${step} (each config was run offline, ${t} in total): `,
  needsLiveItem: (s: number, wf: number, at: number | null) => `strategy ${s} · work_factor ${wf} asks an unrecorded question at step ${at}`,
  forkButton: (step: number) => `Fork at step ${step}`,
  runBoth: 'Run both branches',
  forkNote: "Fork writes B's config into its own copy of memory before it resumes; no chunk is copied.",
  sharing: (shared: ReactNode, total: string, pct: string, diverged: ReactNode, size: string): ReactNode => (
    <>Latest snapshots compared chunk by chunk: shared {shared} of {total} chunks ({pct}%); only {diverged} chunks ({size}) differ. Run both branches to the end to see the effect of the edit.</>
  ),
  forkedNotice: (step: number | null) => `Forked at step ${step}. After the fork point the branches can diverge, including because the LLM's answers differ; in Recorded mode each gets the answers recorded for it.`,
};
const STATUS_ES: Record<string, string> = { ready: 'lista', running: 'corriendo', blocked: 'bloqueada', done: 'terminada', failed: 'fallida', crashed: 'caída' };
const es: typeof en = {
  plainIntro: (step: number) => `Como en una partida guardada: desde el paso ${step} se juega dos veces. A es igual que antes (el control) y B usa otra estrategia.`,
  strategy0: 'La estrategia 0 ordena las palabras del agente por a cuántas otras están conectadas (su grado) y le pregunta a la IA "Segment analysis. Key terms".',
  strategy1: 'La estrategia 1 las ordena por score, que crece con las veces que aparece la palabra y con lo conectada que está, y le pregunta a la IA "Thematic focus. Central concepts".',
  name: { 'fork-a': 'Rama A', 'fork-b': 'Rama B', main: 'Principal' },
  ranks: ['grado', 'score propagado'],
  onlyIn: (b: string) => `◆ solo en ${b}`,
  modified: 'Modificada',
  heading: (name: string, s: number, wf: string) => `${name}: strategy ${s}, work_factor ${wf}`,
  control: 'control sin editar',
  position: (done: boolean, step: number) => (done ? 'respuesta final' : `paso ${step}`),
  status: (status: string) => STATUS_ES[status] ?? status,
  label: (label: string) => (label === 'live' ? 'en vivo' : 'grabado'),
  topAt: (done: boolean, step: number, rank: string) => `Top 10 en ${done ? 'la respuesta final' : `el paso ${step}`}, ordenado por ${rank}`,
  answersAfter: 'Respuestas después del punto de bifurcación',
  effectLine: (seq: number, beforeFork: boolean, origin: string) => `efecto ${seq}${beforeFork ? ' · preguntado antes de la bifurcación' : ''} · ${origin === 'live' ? 'en vivo' : 'grabada'}`,
  noAnswers: 'Aún no hay respuestas.',
  computeAfter: (t: string, n: number) => `Cómputo del agente después de la bifurcación: ${t} en ${n} pasos (medido).`,
  change: {
    strategy: (from: string | number, to: string | number) => `strategy ${from} → ${to} en la bifurcación`,
    workFactor: (from: string | number, to: string | number) => `work_factor ${from} → ${to} en la bifurcación`,
    name: (step: number, from: string | number, to: string | number) => `edición en vivo en el paso ${step}: renombrado "${from}" → "${to}"`,
    score: (step: number, term: string, from: string | number, to: string | number) => `edición en vivo en el paso ${step}: score de "${term}" ${from} → ${to}`,
  },
  effectTitle: 'Efecto de tu edición',
  effectSub: (step: number) => `calculado con los snapshots de ambas ramas después del paso ${step}`,
  stopped: (step: number, error: string | null) => `La rama B se detuvo en el paso ${step}${error ? ` (${error})` : ''}; se compara hasta ahí.`,
  stoppedAt: (step: number) => `La rama B se detuvo en el paso ${step}; se compara hasta ahí.`,
  noEffect: (noChanges: boolean) => `Sin efecto: ${noChanges ? 'la config de B es igual a la de A, y' : 'tras esta edición'} ambas ramas quedaron idénticas en cada paso.`,
  controlCheck: 'Comprobación de que la copia es exacta',
  controlUnknown: (step: number) => `Sin comprobar: la ejecución principal aún no tiene snapshot en el paso ${step}; ejecútala hasta el final.`,
  controlYes: (hash: string, aEdited: boolean): ReactNode => <>Sí: la rama A termina idéntica a la ejecución principal (misma huella, SHA-256 {mono(hash)}).{aEdited && ' La rama A también se editó en vivo.'}</>,
  controlNo: (a: string, m: string, aEdited: boolean): ReactNode => <>No: la rama A no termina idéntica a la ejecución principal (A {mono(a)}, principal {mono(m)}).{aEdited && ' La rama A se editó en vivo, así que ya no es un control sin editar.'}</>,
  yourEdit: 'Tu edición',
  editNone: (step: number) => `Ninguna: B se bifurcó en el paso ${step} con la config de A.`,
  editList: (list: string) => `Rama B: ${list}.`,
  topLists: 'Listas top 10',
  differIn: (n: ReactNode, total: string): ReactNode => <>Difieren en {n} de {total} pasos después de la bifurcación (términos u orden).</>,
  topAria: 'Top 10 por paso',
  final: 'final',
  differs: '≠ difiere',
  same: '= igual',
  enteredLeft: (entered: ReactNode, left: ReactNode): ReactNode => <>En el paso final, solo en B (entraron): {entered}; solo en A (salieron): {left}.</>,
  none: 'ninguno',
  answers: 'Respuestas',
  answersSame: 'Cada respuesta entregada después de la bifurcación es igual en ambas ramas.',
  answersFirst: (step: number, final: boolean) => `La primera respuesta distinta es la entregada en ${final ? 'el paso final' : `el paso ${step}`}.`,
  finalMemory: 'Memoria final',
  chunksDiffer: (n: ReactNode, total: string, size: string): ReactNode => <>{n} de {total} chunks difieren ({size}); el resto se comparte.</>,
  guestCompute: 'Cómputo del agente',
  compute: (a: string, b: string, n: string) => `A ${a}, B ${b} en ${n} pasos después de la bifurcación (medido).`,
  titleRun: (step: number) => `Primero ejecuta el agente hasta el paso ${step}`,
  titleCrash: 'Primero continúa desde el fallo (Proceed)',
  titleChecking: 'Comprobando qué ediciones funcionan sin red',
  titleNeedsLive: (step: number) => `Necesita el modo en vivo desde el paso ${step}`,
  editorTitle: 'Edita y mira el efecto',
  forkAt: 'Bifurcar en el paso',
  aKeeps: (s: number, wf: string) => `La rama A conserva strategy ${s}, work_factor ${wf}: el control sin editar.`,
  coverageSummary: (ok: number, total: number, step: number) =>
    `Modo Grabado: ${ok} de las ${total} configs que puede recibir B corren con las respuestas grabadas para una bifurcación en el paso ${step} (cada una se ejecutó sin red); las demás dicen "necesita en vivo".`,
  bConfig: 'Config block de la rama B',
  strategy: 'strategy',
  needsLiveOption: ' · necesita en vivo',
  sameAsA: 'Igual que A: ambas ramas deberían seguir idénticas (una comprobación de determinismo).',
  locked: (step: number) => `Ejecuta hasta el paso ${step} o más para habilitar la edición.`,
  lockedResumed: (step: number, from: number) => `Esta ejecución empieza en el paso ${from} (se reanudó desde una imagen), así que no hay snapshot en el paso ${step}. Elige el paso ${from} o uno posterior para habilitar la edición.`,
  checking: 'Comprobando sin red qué configs de B pueden correr con las respuestas grabadas…',
  needsLive: 'Necesita el modo en vivo',
  needsLiveIntro: (step: number, t: string) => ` en modo Grabado para una bifurcación en el paso ${step} (cada config se ejecutó sin red, ${t} en total): `,
  needsLiveItem: (s: number, wf: number, at: number | null) => `strategy ${s} · work_factor ${wf} hace una pregunta no grabada en el paso ${at}`,
  forkButton: (step: number) => `Bifurcar en el paso ${step}`,
  runBoth: 'Ejecutar ambas ramas',
  forkNote: 'La bifurcación escribe la config de B en su propia copia de la memoria antes de reanudar; no se copia ningún chunk.',
  sharing: (shared: ReactNode, total: string, pct: string, diverged: ReactNode, size: string): ReactNode => (
    <>Últimos snapshots comparados chunk por chunk: comparten {shared} de {total} chunks ({pct}%); solo {diverged} chunks ({size}) difieren. Ejecuta ambas ramas hasta el final para ver el efecto de la edición.</>
  ),
  forkedNotice: (step: number | null) => `Bifurcado en el paso ${step}. Después del punto de bifurcación las ramas pueden divergir, también porque las respuestas del LLM difieren; en modo Grabado cada una recibe las respuestas grabadas para ella.`,
};
const COPY = { en, es };

const sameConfig = (a: ForkEdit, b: ForkEdit) => a.strategy === b.strategy && a.workFactor === b.workFactor;

/** Shown next to a term that is in this branch's top 10 but not in the other's. */
function OnlyHere({ branch }: { branch: 'A' | 'B' }) {
  const c = useCopy(COPY);
  return <span className="ci-only ml-1 rounded-sm border border-dashed border-warn-500 px-1 text-[10px] text-warn-200">{c.onlyIn(branch)}</span>;
}

function ModifiedBadge() {
  const c = useCopy(COPY);
  return <span className="ci-tone ci-tone-warn ml-2 rounded-sm border border-warn-500/60 bg-warn-950/40 px-1.5 py-0.5 text-[11px] font-semibold text-warn-200" data-modified>{c.modified}</span>;
}

function BranchColumn({ branch, summary, other, forkStep, modified, mode }: {
  mode: AppState['mode'];
  branch: BranchView;
  summary: ForkSummary['branches'][number] | null;
  other: ForkSummary['branches'][number] | null;
  forkStep: number;
  modified: boolean;
}) {
  const c = useCopy(COPY);
  // The stop that the edit dialog already tells (spec 3, N7-B): no second red banner for it.
  const editStop = editDialogFor([branch], mode) !== null;
  const prompts = new Map(branch.records.filter(r => r.requested).map(r => [r.requested!.seq, r.requested!.prompt]));
  const after = branch.records.filter(r => r.step > forkStep);
  const name = c.name[branch.id];
  const key = branch.strategy === 0 ? 'degree' : 'score';
  const otherTerms = other && summary && other.step === summary.step ? new Set(other.state.topTerms.map(t => t.term)) : null;
  return (
    <div className="min-w-0 rounded-lg border border-line bg-inset/40 p-3" data-branch={branch.id}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-strong">
          {c.heading(name, branch.strategy, int(branch.workFactor))}
          {branch.id === 'fork-a' && <span className="ml-2 text-xs font-normal text-faint">{c.control}</span>}
          {branch.id === 'fork-b' && modified && <ModifiedBadge />}
        </h3>
        <span className="shrink-0 font-mono text-xs text-muted">{c.position(branch.status === 'done', branch.step)} · {c.status(branch.status)} · {c.label(branch.run.label)}</span>
      </div>
      {branch.error && !(branch.error.name === 'LiveRequired' && editStop) && <Notice tone="error"><PlainError error={branch.error} pending={branch.pending} edits={branch.edits} /></Notice>}
      {summary && (
        <>
          <div className="mb-1 text-xs text-faint">{c.topAt(branch.status === 'done', summary.step, c.ranks[branch.strategy])}</div>
          <ol className="mb-3 grid grid-cols-1 gap-x-3 font-mono text-xs sm:grid-cols-2">
            {summary.state.topTerms.map((t, i) => {
              const only = otherTerms !== null && !otherTerms.has(t.term);
              return (
                <li key={t.term} className="flex justify-between gap-2 border-b border-line/60 py-0.5" data-only={only ? '' : undefined}>
                  <span className="text-body">{i + 1}. {t.term}{only && <OnlyHere branch={branch.id === 'fork-a' ? 'A' : 'B'} />}</span>
                  <span className="text-faint">{int(key === 'degree' ? t.degree : t.score)}</span>
                </li>
              );
            })}
          </ol>
          <div className="mb-1 text-xs text-faint">{c.answersAfter}</div>
          <ol className="space-y-2">
            {summary.answers.map(a => (
              <li key={a.seq} className="rounded-md border border-line p-2">
                <div className="mb-1 font-mono text-[11px] text-faint">{c.effectLine(a.seq, a.seq === forkStep - 1, a.origin)}</div>
                <p className="font-mono text-[11px] text-faint">{prompts.get(a.seq) ?? ''}</p>
                <p className="mt-1 text-sm text-body">{a.response}</p>
              </li>
            ))}
            {summary.answers.length === 0 && <li className="text-xs text-faint">{c.noAnswers}</li>}
          </ol>
        </>
      )}
      {after.length > 0 && (
        <p className="mt-2 text-xs text-faint">{c.computeAfter(ms(after.reduce((s, r) => s + r.computeMs, 0)), after.length)}</p>
      )}
    </div>
  );
}

/** Every value here is computed from the two branches' snapshots and step records. */
function EffectPanel({ effect, chunkCount, branchB }: { effect: ForkEffect; chunkCount: number; branchB: BranchView | undefined }) {
  const c = useCopy(COPY);
  const remaining = effect.steps.length;
  const noEffect = effect.topDifferSteps === 0 && effect.firstAnswerDiffStep === null && effect.divergedChunks === 0;
  const field = (f: ForkEffect['changes'][number]) =>
    f.field === 'strategy' ? c.change.strategy(f.from, f.to)
    : f.field === 'work_factor' ? c.change.workFactor(f.from, f.to)
    : f.field === 'name' ? c.change.name(f.step, f.from, f.to)
    : c.change.score(f.step, f.term ?? '', f.from, f.to);
  const bStopped = effect.stopped.b !== 'done';
  return (
    <section id="fork-effect" className="ci-panel rounded-lg border border-accent-500/40 bg-inset/50 p-4" aria-labelledby="fork-effect-title">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="fork-effect-title" className="text-sm font-semibold tracking-wide text-strong uppercase">{c.effectTitle}</h3>
        <span className="text-xs text-faint">{c.effectSub(effect.forkStep)}</span>
      </div>
      <p id="fork-control" data-matches={effect.control.matches === null ? 'unknown' : String(effect.control.matches)} className={`ci-tone mb-3 rounded-md border px-3 py-2 text-sm ${effect.control.matches === false ? 'ci-tone-danger border-danger-600/60 bg-danger-950/40 text-danger-200' : 'ci-tone-ok border-ok-700/50 bg-ok-950/30 text-ok-300'}`}>
        <strong>{c.controlCheck}: </strong>
        {effect.control.matches === null
          ? c.controlUnknown(effect.finalStep)
          : effect.control.matches
            ? c.controlYes(shortHash(effect.control.aHash, 12), effect.control.aEdited)
            : c.controlNo(shortHash(effect.control.aHash, 12), shortHash(effect.control.mainHash!, 12), effect.control.aEdited)}
      </p>
      {bStopped && (
        <p id="fork-stopped" className="ci-tone ci-tone-warn mb-3 rounded-md border border-warn-600/50 bg-warn-950/40 px-3 py-2 text-sm text-warn-200">
          {effect.stopped.bError?.name === 'LiveRequired'
            ? <>{c.stoppedAt(effect.finalStep)} <PlainError error={effect.stopped.bError} pending={branchB?.pending ?? null} edits={branchB?.edits ?? []} /></>
            : c.stopped(effect.finalStep, effect.stopped.bError ? `${effect.stopped.bError.name}: ${effect.stopped.bError.message}` : null)}
        </p>
      )}
      {noEffect && (
        <p id="fork-no-effect" className="ci-tone ci-tone-ok mb-3 rounded-md border border-ok-700/50 bg-ok-950/30 px-3 py-2 text-sm text-ok-300">
          {c.noEffect(effect.changes.length === 0)}
        </p>
      )}
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[max-content_minmax(0,1fr)]">

        <dt className="text-faint">{c.yourEdit}</dt>
        <dd id="fork-edit" className="text-body">
          {effect.changes.length === 0 ? c.editNone(effect.forkStep) : c.editList(effect.changes.map(field).join('; '))}
        </dd>

        <dt className="text-faint">{c.topLists}</dt>
        <dd id="fork-top" data-differ={effect.topDifferSteps} className="text-body">
          {c.differIn(<strong>{int(effect.topDifferSteps)}</strong>, int(remaining))}
          <ol className="mt-1.5 flex flex-wrap gap-1 font-mono text-[11px]" aria-label={c.topAria}>
            {effect.steps.map(s => (
              <li key={s.step} className={`rounded-sm border px-1.5 py-0.5 ${s.topDiffers ? 'border-dashed border-warn-500 text-warn-200' : 'border-line text-faint'}`}>
                {s.step === TOTAL_STEPS ? c.final : s.step} {s.topDiffers ? c.differs : c.same}
              </li>
            ))}
          </ol>
          {(effect.entered.length > 0 || effect.left.length > 0) && (
            <p className="mt-1.5 text-xs text-muted">
              {c.enteredLeft(<span className="font-mono text-body">{effect.entered.join(', ') || c.none}</span>, <span className="font-mono text-body">{effect.left.join(', ') || c.none}</span>)}
            </p>
          )}
        </dd>

        <dt className="text-faint">{c.answers}</dt>
        <dd id="fork-answers" className="text-body">
          {effect.firstAnswerDiffStep === null ? c.answersSame : c.answersFirst(effect.firstAnswerDiffStep, effect.firstAnswerDiffStep === TOTAL_STEPS)}
        </dd>

        <dt className="text-faint">{c.finalMemory}</dt>
        <dd id="fork-chunks" data-chunks={effect.divergedChunks} className="text-body">
          {c.chunksDiffer(<strong>{int(effect.divergedChunks)}</strong>, int(chunkCount), bytes(effect.divergedBytes))}
        </dd>

        <dt className="text-faint">{c.guestCompute}</dt>
        <dd id="fork-compute" className="text-body">
          {c.compute(ms(effect.computeMs.a), ms(effect.computeMs.b), int(remaining))}
        </dd>
      </dl>
    </section>
  );
}

export function ForkView({ state, summary, busy, forkStep, onForkStep, edit, onEdit, coverage, onFork, onRun }: {
  state: AppState;
  summary: ForkSummary | null;
  busy: boolean;
  forkStep: number;
  onForkStep: (step: number) => void;
  edit: ForkEdit;
  onEdit: (edit: ForkEdit) => void;
  /** Offline check for `forkStep` (Recorded mode), or null while not known. */
  coverage: ForkCoverage | null;
  onFork: () => void;
  onRun: () => void;
}) {
  const c = useCopy(COPY);
  const main = state.branches[0];
  const branches = state.branches.slice(1);
  const own: ForkEdit = { strategy: main.strategy, workFactor: main.workFactor };
  const modified = !sameConfig(edit, own);
  const recorded = state.mode === 'recorded';
  const reached = main.snapshotSteps.includes(forkStep);
  // Visible before any run, but disabled: the edit applies to a snapshot that must exist.
  const noRun = main.snapshotSteps.length === 0;
  const locked = busy || !reached;
  const needsLive = (c: ForkEdit) => coverage?.options.find(o => sameConfig(o, c))?.needsLiveAtStep ?? null;
  const blocked = recorded && reached && coverage !== null ? needsLive(edit) ?? needsLive(own) : null;
  const checking = recorded && reached && coverage === null;
  const canFork = reached && state.crash === null && !checking && blocked === null;
  const forkedB = branches[1];
  const forkedModified = forkedB
    ? forkedB.strategy !== branches[0].strategy || forkedB.workFactor !== branches[0].workFactor || forkedB.edits.some(e => e.branch === forkedB.id)
    : false;
  const workFactors = [...new Set([...FORK_WORK_FACTOR_CHOICES, own.workFactor])].sort((x, y) => x - y);
  const uncovered = recorded && coverage ? coverage.options.filter(o => o.needsLiveAtStep !== null) : [];
  const pct = summary ? (summary.shared / summary.chunkCount) * 100 : 0;
  const select = 'rounded-md border px-2 py-1 font-mono text-sm disabled:cursor-not-allowed disabled:opacity-50';
  const title = !reached
    ? c.titleRun(forkStep)
    : state.crash ? c.titleCrash
    : checking ? c.titleChecking
    : blocked !== null ? c.titleNeedsLive(blocked) : '';
  return (
    <div className="space-y-4" id="fork">
      <div className="space-y-1 text-sm text-body" id="fork-plain">
        <p>{c.plainIntro(forkStep)}</p>
        <p className="text-xs text-muted">{c.strategy0}</p>
        <p className="text-xs text-muted">{c.strategy1}</p>
      </div>
      <div className="space-y-3 rounded-lg border border-line bg-inset/30 p-3" id="fork-editor">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-label">
          <span className="font-semibold text-strong">{c.editorTitle}<Help term="fork" /></span>
          <label className="flex items-center gap-2">
            {c.forkAt}
            <select id="fork-step" className={`${select} border-line-strong bg-panel text-strong`} value={forkStep} disabled={busy || noRun} onChange={e => onForkStep(Number(e.target.value))}>
              {Array.from({ length: TOTAL_STEPS - 1 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <span className="text-xs text-faint">{c.aKeeps(own.strategy, int(own.workFactor))}</span>
        </div>
        {recorded && coverage && reached && (
          <p className="text-xs text-muted" id="coverage-summary">
            {c.coverageSummary(coverage.options.filter(o => o.needsLiveAtStep === null).length, coverage.options.length, coverage.step)}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-label">
          <span>{c.bConfig}<Help term="config" /></span>
          <label className="flex items-center gap-2">
            {c.strategy}
            <select
              id="edit-strategy"
              className={`${select} ${edit.strategy !== own.strategy ? 'ci-tone-warn border-warn-500 bg-warn-950/40 text-warn-200' : 'border-line-strong bg-panel text-strong'}`}
              value={edit.strategy}
              disabled={locked}
              onChange={e => onEdit({ ...edit, strategy: Number(e.target.value) })}
            >
              {[0, 1].map(s => {
                const at = recorded && coverage ? needsLive({ strategy: s, workFactor: edit.workFactor }) : null;
                return <option key={s} value={s} disabled={at !== null}>{s} · {c.ranks[s]}{at !== null ? c.needsLiveOption : ''}</option>;
              })}
            </select>
          </label>
          <label className="flex items-center gap-2">
            work_factor<Help term="workFactor" />
            <select
              id="edit-work-factor"
              className={`${select} ${edit.workFactor !== own.workFactor ? 'ci-tone-warn border-warn-500 bg-warn-950/40 text-warn-200' : 'border-line-strong bg-panel text-strong'}`}
              value={edit.workFactor}
              disabled={locked}
              onChange={e => onEdit({ ...edit, workFactor: Number(e.target.value) })}
            >
              {workFactors.map(wf => {
                const at = recorded && coverage ? needsLive({ strategy: edit.strategy, workFactor: wf }) : null;
                return <option key={wf} value={wf} disabled={at !== null}>{wf}{at !== null ? c.needsLiveOption : ''}</option>;
              })}
            </select>
          </label>
          {modified ? <ModifiedBadge /> : <span className="text-xs text-faint" id="edit-same">{c.sameAsA}</span>}
        </div>
        {!reached && <p className="text-sm text-muted" id="fork-locked">{state.imported && forkStep < state.imported.step ? c.lockedResumed(forkStep, state.imported.step) : c.locked(forkStep)}</p>}
        {checking && <p className="text-xs text-muted" id="coverage-checking">{c.checking}</p>}
        {uncovered.length > 0 && coverage && (
          <div className="text-xs text-faint" id="needs-live-edits">
            <span className="font-semibold text-muted">{c.needsLive}</span>{c.needsLiveIntro(coverage.step, ms(coverage.checkMs, 0))}
            {uncovered.map(o => c.needsLiveItem(o.strategy, o.workFactor, o.needsLiveAtStep)).join('; ')}.
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button id="fork-button" variant="primary" disabled={busy || !canFork} onClick={onFork} title={title}>
            {c.forkButton(forkStep)}
          </Button>
          <Button id="run-branches" disabled={busy || branches.length === 0 || branches.every(b => b.status === 'done')} onClick={onRun}>
            {c.runBoth}
          </Button>
          <span className="text-xs text-faint">{c.forkNote}</span>
        </div>
      </div>
      {branches.length === 2 && (
        <>
          {summary?.effect && <EffectPanel effect={summary.effect} chunkCount={summary.chunkCount} branchB={branches[1]} />}
          {summary && !summary.effect && (
            <p id="fork-sharing" className="rounded-md border border-line bg-inset/50 px-3 py-2 text-sm text-body">
              {c.sharing(<strong>{int(summary.shared)}</strong>, int(summary.chunkCount), pct.toFixed(1), <strong>{int(summary.diverged)}</strong>, bytes(summary.diverged * summary.chunkSize))}
            </p>
          )}
          <Notice>
            {c.forkedNotice(state.forkStep)}
          </Notice>
          <div className="grid gap-4 lg:grid-cols-2">
            {branches.map((b, i) => (
              <BranchColumn
                key={b.id}
                branch={b}
                forkStep={state.forkStep ?? forkStep}
                modified={forkedModified}
                mode={state.mode}
                summary={summary?.branches.find(s => s.id === b.id) ?? null}
                other={summary?.branches.find(s => s.id === branches[1 - i].id) ?? null}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
