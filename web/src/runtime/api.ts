/**
 * The Runtime's RPC surface. Every value crossing it is structured-cloneable.
 * Created inside the Worker (runtime.worker.ts) and exposed through Comlink;
 * kept free of Worker APIs so Node tests can drive it directly.
 *
 * One main run plus, after a fork, two branches (strategy 0 and 1). The
 * chunk store and the effect log survive a crash.
 */

import { CHUNK_SIZE } from '../engine/chunk.js';
import type { RestoreTelemetry } from '../engine/engine.js';
import { DEFAULT_FORK_STEP, DEFAULT_STRATEGY, DEFAULT_WORK_FACTOR } from './defaults.js';
import {
  EffectRouter,
  LiveExecutor,
  RecordedExecutor,
  type FixtureSet,
  type Mode,
} from './effects.js';
import { runRace, type RaceResult } from './race.js';
import {
  moduleHash,
  Runtime,
  type ForkOrigin,
  type PendingEffect,
  type RunLabel,
  type RunStatus,
  type RuntimeErrorInfo,
  type StepRecord,
} from './runtime.js';
import type { GuestState } from './state.js';

export interface Loaders {
  /** Bytes of agent.wasm. */
  loadModule(): Promise<Uint8Array>;
  /** Recorded fixtures, or null when none are deployed. */
  loadFixtures(): Promise<FixtureSet | null>;
  /** fetch used by the Live executor; null disables Live. */
  liveFetch: typeof fetch | null;
  liveEndpoint?: string;
  /**
   * Ask the proxy whether Live can work (GET /api/llm). Resolves to null when
   * it can, or to the reason it cannot. Omitted: assume it can.
   */
  probeLive?: () => Promise<string | null>;
}

export interface BootOptions {
  workFactor?: number;
}

export type BranchId = 'main' | 'fork-s0' | 'fork-s1';

export interface BranchView {
  id: BranchId;
  strategy: number;
  status: RunStatus;
  step: number;
  effectCursor: number;
  /** Entries in this branch's effect log (survives a crash). */
  effectLogLength: number;
  run: RunLabel;
  pending: PendingEffect | null;
  error: RuntimeErrorInfo | null;
  forkedFrom: ForkOrigin | null;
  snapshotSteps: number[];
  records: StepRecord[];
}

/**
 * Which parts of the demo path the recorded answers cover at the current
 * work factor, found by actually running it offline (no network).
 */
export interface RecordedCoverage {
  workFactor: number;
  /** First step that needed an unrecorded answer, or null if covered. */
  baseNeedsLiveAtStep: number | null;
  forkStrategy1NeedsLiveAtStep: number | null;
  checkMs: number;
}

export interface FixtureInfo {
  entries: number;
  workFactor: number | null;
  moduleMatches: boolean;
  recordedAt: string | null;
  forkStep: number | null;
}

export interface AppState {
  moduleHash: string;
  chunkCount: number;
  chunkSize: number;
  workFactor: number;
  mode: Mode;
  liveAvailable: boolean;
  /** Why the Live toggle is disabled, or null. */
  liveUnavailableReason: string | null;
  fallbackReason: string | null;
  fixtures: FixtureInfo;
  /**
   * Why Recorded mode cannot serve this configuration, or null. Shown as a
   * clear "needs Live" message (Recorded fixtures only match the frozen
   * module and the recorded work factor).
   */
  recordedLimitation: string | null;
  forkStep: number | null;
  crash: { step: number } | null;
  coverage: RecordedCoverage | null;
  /** Chunk store size: every distinct non-zero chunk kept (surviving storage). */
  store: { chunks: number; bytes: number };
  branches: BranchView[];
}

export interface InspectView {
  branch: BranchId;
  step: number;
  state: GuestState;
  record: StepRecord | null;
}

export interface HeatmapView {
  chunkCount: number;
  /** Chunks whose hash changed in `step` of `branch` (vs the previous snapshot). */
  branch: BranchId;
  step: number;
  changed: number[];
  /** With two branches: chunks that differ between their latest snapshots. */
  comparison: { leftStep: number; rightStep: number; diverged: number[]; shared: number } | null;
}

export type ApiEvent =
  | { type: 'state'; state: AppState }
  | { type: 'progress'; task: 'race'; done: number; total: number };

export interface RuntimeApi {
  boot(options?: BootOptions): Promise<AppState>;
  getState(): Promise<AppState>;
  advance(): Promise<AppState>;
  run(): Promise<AppState>;
  pause(): Promise<AppState>;
  setLive(on: boolean): Promise<AppState>;
  runToAndCrash(step: number): Promise<AppState>;
  race(repetitions?: number): Promise<RaceResult>;
  resumeFromSnapshot(): Promise<{ state: AppState; telemetry: RestoreTelemetry }>;
  fork(step?: number): Promise<AppState>;
  runBranches(): Promise<AppState>;
  /** One step on every branch that is not finished, concurrently. */
  advanceBranches(): Promise<AppState>;
  inspect(branch: BranchId, step: number): Promise<InspectView>;
  heatmap(branch: BranchId, step: number): Promise<HeatmapView>;
  memoryHash(branch: BranchId): Promise<string>;
  subscribe(listener: (event: ApiEvent) => void): Promise<void>;
}

export class NotBootedError extends Error {
  constructor() {
    super('Runtime has not been booted');
    this.name = 'NotBooted';
  }
}

export class InvalidActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidAction';
  }
}

export function createRuntimeApi(loaders: Loaders): RuntimeApi {
  let module: WebAssembly.Module | null = null;
  let hash = '';
  let fixtureSet: FixtureSet | null = null;
  let recorded: RecordedExecutor | null = null;
  let router: EffectRouter | null = null;
  let main: Runtime | null = null;
  let branches: Runtime[] = [];
  let forkStep: number | null = null;
  let crash: { step: number } | null = null;
  let workFactor = DEFAULT_WORK_FACTOR;
  let coverage: RecordedCoverage | null = null;
  const listeners = new Set<(event: ApiEvent) => void>();

  const requireMain = (): Runtime => {
    if (!main) throw new NotBootedError();
    return main;
  };

  const runtimeFor = (id: BranchId): Runtime => {
    if (id === 'main') return requireMain();
    const branch = branches.find(b => b.branch === id);
    if (!branch) throw new InvalidActionError(`No branch ${id}; fork first`);
    return branch;
  };

  const fixtureInfo = (): FixtureInfo => ({
    entries: recorded?.size ?? 0,
    workFactor: fixtureSet?.workFactor ?? null,
    moduleMatches: fixtureSet?.moduleSha256 === hash,
    recordedAt: fixtureSet?.recordedAt ?? null,
    forkStep: fixtureSet?.forkStep ?? null,
  });

  const recordedLimitation = (): string | null => {
    const info = fixtureInfo();
    if (info.entries === 0) return 'No recorded responses are deployed. Turn Live on to run the agent.';
    if (!info.moduleMatches) return 'The recorded responses belong to a different agent module. Turn Live on to run this one.';
    if (info.workFactor !== workFactor) {
      if (!coverage || coverage.workFactor !== workFactor) {
        return `Responses were recorded at work factor ${info.workFactor}. At ${workFactor}, any step whose question was not recorded needs Live.`;
      }
      if (coverage.baseNeedsLiveAtStep !== null) {
        return `Responses were recorded at work factor ${info.workFactor}. At ${workFactor} the run asks an unrecorded question at step ${coverage.baseNeedsLiveAtStep}; from there it needs Live.`;
      }
      if (coverage.forkStrategy1NeedsLiveAtStep !== null) {
        return `Responses were recorded at work factor ${info.workFactor}. At ${workFactor} the main run and crash recovery work offline, but the strategy 1 branch forked at step ${info.forkStep} asks an unrecorded question at step ${coverage.forkStrategy1NeedsLiveAtStep}; from there it needs Live.`;
      }
    }
    if (forkStep !== null && info.forkStep !== null && forkStep !== info.forkStep) {
      return `Responses were recorded for a fork at step ${info.forkStep}. The strategy 1 branch forked at step ${forkStep} needs Live.`;
    }
    return null;
  };

  const view = (runtime: Runtime, id: BranchId): BranchView => ({
    id,
    strategy: runtime.strategy,
    status: runtime.status,
    step: runtime.step,
    effectCursor: runtime.effectCursor,
    effectLogLength: runtime.effectLog.length,
    run: runtime.runLabel(),
    pending: runtime.pendingEffect,
    error: runtime.error,
    forkedFrom: runtime.forkedFrom,
    snapshotSteps: runtime.snapshotSteps(),
    records: runtime.stepRecords(),
  });

  /** Run the demo path offline at the current work factor and see where it stops. */
  const checkCoverage = async (): Promise<RecordedCoverage> => {
    const t0 = performance.now();
    const offline = new EffectRouter(recorded!, null);
    const base = await Runtime.create({ module: module!, router: offline, strategy: DEFAULT_STRATEGY, workFactor, branchId: 'coverage' });
    let baseNeedsLiveAtStep: number | null = null;
    let forkStrategy1NeedsLiveAtStep: number | null = null;
    try {
      await base.run();
    } catch {
      baseNeedsLiveAtStep = base.step + 1;
    }
    const fork = fixtureSet?.forkStep ?? DEFAULT_FORK_STEP;
    if (baseNeedsLiveAtStep === null && base.snapshot(fork)) {
      const branch = await base.fork(fork, { strategy: 1, branchId: 'coverage-s1' });
      try {
        await branch.run();
      } catch {
        forkStrategy1NeedsLiveAtStep = branch.step + 1;
      }
    }
    return { workFactor, baseNeedsLiveAtStep, forkStrategy1NeedsLiveAtStep, checkMs: performance.now() - t0 };
  };

  const state = (): AppState => {
    const rt = requireMain();
    return {
      moduleHash: hash,
      chunkCount: Math.ceil(rt.memoryByteLength / CHUNK_SIZE),
      chunkSize: CHUNK_SIZE,
      workFactor,
      mode: router!.mode,
      liveAvailable: router!.liveAvailable,
      liveUnavailableReason: router!.liveAvailable ? null : router!.liveUnavailableReason,
      fallbackReason: router!.fallbackReason,
      fixtures: fixtureInfo(),
      recordedLimitation: recordedLimitation(),
      forkStep,
      crash,
      coverage,
      store: { chunks: rt.chunkStore.size(), bytes: rt.chunkStore.byteSize() },
      branches: [view(rt, 'main'), ...branches.map(b => view(b, b.branch as BranchId))],
    };
  };

  const publish = (): AppState => {
    const snapshot = state();
    for (const listener of listeners) listener({ type: 'state', state: snapshot });
    return snapshot;
  };

  /** Run an action; publish state afterwards even if it throws. */
  const act = async <T>(action: () => Promise<T>): Promise<T> => {
    try {
      return await action();
    } finally {
      if (main) publish();
    }
  };

  const watch = (runtime: Runtime) => {
    runtime.onEvent(event => {
      if (event.type === 'step' || event.type === 'status' || event.type === 'mode') publish();
    });
  };

  return {
    async boot(options = {}) {
      if (!module) {
        const bytes = await loaders.loadModule();
        hash = await moduleHash(bytes);
        module = await WebAssembly.compile(bytes.slice().buffer);
        fixtureSet = await loaders.loadFixtures();
        recorded = fixtureSet ? await RecordedExecutor.fromFixtureSet(fixtureSet) : RecordedExecutor.empty();
        const live = loaders.liveFetch ? new LiveExecutor({ fetch: loaders.liveFetch, endpoint: loaders.liveEndpoint }) : null;
        router = new EffectRouter(recorded, live);
        if (live && loaders.probeLive) {
          let reason: string | null;
          try {
            reason = await loaders.probeLive();
          } catch (error) {
            reason = `Live proxy check failed: ${error instanceof Error ? error.message : String(error)}`;
          }
          if (reason) router.markLiveUnavailable(reason);
        }
      }
      const requested = options.workFactor ?? DEFAULT_WORK_FACTOR;
      if (!Number.isInteger(requested) || requested < 1 || requested > 100_000) {
        throw new InvalidActionError('Work factor must be an integer between 1 and 100000');
      }
      workFactor = requested;
      main?.pause();
      for (const b of branches) b.pause();
      main = await Runtime.create({ module, router: router!, strategy: DEFAULT_STRATEGY, workFactor, branchId: 'main' });
      watch(main);
      branches = [];
      forkStep = null;
      crash = null;
      const info = fixtureInfo();
      coverage = info.entries > 0 && info.moduleMatches && info.workFactor !== workFactor ? await checkCoverage() : null;
      return publish();
    },
    async getState() {
      return state();
    },
    advance() {
      return act(async () => {
        await requireMain().advance();
        return state();
      });
    },
    run() {
      return act(async () => {
        await requireMain().run();
        return state();
      });
    },
    async pause() {
      requireMain().pause();
      for (const b of branches) b.pause();
      return publish();
    },
    async setLive(on) {
      requireMain().setLive(on);
      return publish();
    },
    runToAndCrash(step) {
      return act(async () => {
        const rt = requireMain();
        if (!Number.isInteger(step) || step < 1) throw new InvalidActionError('Crash step must be a positive integer');
        if (rt.status === 'crashed') throw new InvalidActionError('Already crashed; resume first');
        if (rt.step < step) await rt.runTo(step);
        if (rt.step < step) throw new InvalidActionError(`The run stopped at step ${rt.step} before reaching ${step}`);
        if (!rt.snapshot(step)) throw new InvalidActionError(`No snapshot for step ${step}`);
        rt.crash();
        crash = { step };
        return state();
      });
    },
    async race(repetitions) {
      const rt = requireMain();
      if (!crash) throw new InvalidActionError('Crash the run first');
      return runRace(rt, {
        step: crash.step,
        repetitions,
        onProgress: (done, total) => {
          for (const listener of listeners) listener({ type: 'progress', task: 'race', done, total });
        },
      });
    },
    resumeFromSnapshot() {
      return act(async () => {
        const rt = requireMain();
        if (!crash) throw new InvalidActionError('Nothing to resume: the run has not crashed');
        const telemetry = await rt.restore(crash.step, { fresh: true });
        crash = null;
        return { state: state(), telemetry };
      });
    },
    fork(step = DEFAULT_FORK_STEP) {
      return act(async () => {
        const rt = requireMain();
        if (!rt.snapshot(step)) throw new InvalidActionError(`Run the agent to step ${step} before forking there`);
        for (const b of branches) b.pause();
        const [s0, s1] = await Promise.all([
          rt.fork(step, { strategy: 0, branchId: 'fork-s0' }),
          rt.fork(step, { strategy: 1, branchId: 'fork-s1' }),
        ]);
        branches = [s0, s1];
        branches.forEach(watch);
        forkStep = step;
        return state();
      });
    },
    runBranches() {
      return act(async () => {
        if (branches.length === 0) throw new InvalidActionError('Fork first');
        // Concurrent: each branch yields at every effect and capture, so the
        // two interleave (Requirement 5.2).
        const results = await Promise.allSettled(branches.map(b => b.run()));
        const failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (failure) throw failure.reason;
        return state();
      });
    },
    advanceBranches() {
      return act(async () => {
        if (branches.length === 0) throw new InvalidActionError('Fork first');
        const active = branches.filter(b => b.status === 'ready' || b.status === 'running' || b.status === 'blocked');
        const results = await Promise.allSettled(active.map(b => b.advance()));
        const failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (failure) throw failure.reason;
        return state();
      });
    },
    async inspect(branch, step) {
      const rt = runtimeFor(branch);
      return { branch, step, state: rt.stateAt(step), record: rt.stepRecords().filter(r => r.step === step).at(-1) ?? null };
    },
    async heatmap(branch, step) {
      const rt = runtimeFor(branch);
      const snapshot = rt.snapshot(step);
      if (!snapshot) throw new InvalidActionError(`No snapshot for step ${step} on ${branch}`);
      let comparison: HeatmapView['comparison'] = null;
      if (branches.length === 2) {
        const [left, right] = branches;
        const leftStep = left.step;
        const rightStep = right.step;
        const a = left.snapshot(leftStep);
        const b = right.snapshot(rightStep);
        if (a && b) {
          const diverged: number[] = [];
          for (let i = 0; i < a.chunkHashes.length; i++) if (a.chunkHashes[i] !== b.chunkHashes[i]) diverged.push(i);
          comparison = { leftStep, rightStep, diverged, shared: a.chunkHashes.length - diverged.length };
        }
      }
      return { chunkCount: snapshot.chunkHashes.length, branch, step, changed: rt.changedChunks(step), comparison };
    },
    async memoryHash(branch) {
      return runtimeFor(branch).memoryHash();
    },
    async subscribe(listener) {
      listeners.add(listener);
    },
  };
}
