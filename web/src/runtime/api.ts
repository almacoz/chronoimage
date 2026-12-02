/**
 * The Runtime's RPC surface. Every value crossing it is structured-cloneable.
 * Created inside the Worker (runtime.worker.ts) and exposed through Comlink;
 * kept free of Worker APIs so Node tests can drive it directly.
 */

import {
  EffectRouter,
  LiveExecutor,
  RecordedExecutor,
  type FixtureSet,
  type Mode,
} from './effects.js';
import {
  moduleHash,
  Runtime,
  type PendingEffect,
  type RunLabel,
  type RunStatus,
  type RuntimeErrorInfo,
  type RuntimeEvent,
  type StepRecord,
} from './runtime.js';
import type { RestoreTelemetry } from '../engine/engine.js';
import { DEFAULT_STRATEGY, DEFAULT_WORK_FACTOR } from './defaults.js';

export interface Loaders {
  /** Bytes of agent.wasm. */
  loadModule(): Promise<Uint8Array>;
  /** Recorded fixtures, or null when none are deployed. */
  loadFixtures(): Promise<FixtureSet | null>;
  /** fetch used by the Live executor; null disables Live. */
  liveFetch: typeof fetch | null;
  liveEndpoint?: string;
}

export interface BootOptions {
  strategy?: number;
  workFactor?: number;
}

export interface RuntimeSnapshotInfo {
  status: RunStatus;
  step: number;
  effectCursor: number;
  mode: Mode;
  run: RunLabel;
  liveAvailable: boolean;
  fallbackReason: string | null;
  pending: PendingEffect | null;
  error: RuntimeErrorInfo | null;
  snapshotSteps: number[];
  fixtureCount: number;
  moduleHash: string;
  strategy: number;
  workFactor: number;
}

export interface RuntimeApi {
  boot(options?: BootOptions): Promise<RuntimeSnapshotInfo>;
  getState(): Promise<RuntimeSnapshotInfo>;
  advance(): Promise<StepRecord | null>;
  run(): Promise<StepRecord[]>;
  pause(): Promise<void>;
  setLive(on: boolean): Promise<RuntimeSnapshotInfo>;
  restore(step: number, fresh: boolean): Promise<RestoreTelemetry>;
  memoryHash(): Promise<string>;
  stepRecords(): Promise<StepRecord[]>;
  subscribe(listener: (event: RuntimeEvent) => void): Promise<void>;
}

export class NotBootedError extends Error {
  constructor() {
    super('Runtime has not been booted');
    this.name = 'NotBooted';
  }
}

export function createRuntimeApi(loaders: Loaders): RuntimeApi {
  let runtime: Runtime | null = null;
  let router: EffectRouter | null = null;
  let module: WebAssembly.Module | null = null;
  let hash = '';
  let fixtureCount = 0;
  let config = { strategy: DEFAULT_STRATEGY, workFactor: DEFAULT_WORK_FACTOR };
  const listeners = new Set<(event: RuntimeEvent) => void>();

  const require = (): Runtime => {
    if (!runtime) throw new NotBootedError();
    return runtime;
  };

  const info = (): RuntimeSnapshotInfo => {
    const rt = require();
    return {
      status: rt.status,
      step: rt.step,
      effectCursor: rt.effectCursor,
      mode: rt.mode,
      run: rt.runLabel(),
      liveAvailable: router?.liveAvailable ?? false,
      fallbackReason: router?.fallbackReason ?? null,
      pending: rt.pendingEffect,
      error: rt.error,
      snapshotSteps: rt.snapshotSteps(),
      fixtureCount,
      moduleHash: hash,
      strategy: config.strategy,
      workFactor: config.workFactor,
    };
  };

  return {
    async boot(options = {}) {
      if (!module) {
        const bytes = await loaders.loadModule();
        hash = await moduleHash(bytes);
        module = await WebAssembly.compile(bytes.slice().buffer);
      }
      const fixtures = await loaders.loadFixtures();
      const recorded = fixtures ? await RecordedExecutor.fromFixtureSet(fixtures) : RecordedExecutor.empty();
      fixtureCount = recorded.size;
      const live = loaders.liveFetch
        ? new LiveExecutor({ fetch: loaders.liveFetch, endpoint: loaders.liveEndpoint })
        : null;
      router = new EffectRouter(recorded, live);
      config = { strategy: options.strategy ?? DEFAULT_STRATEGY, workFactor: options.workFactor ?? DEFAULT_WORK_FACTOR };
      runtime = await Runtime.create({ module, router, ...config });
      runtime.onEvent(event => {
        for (const listener of listeners) listener(event);
      });
      return info();
    },
    async getState() {
      return info();
    },
    advance() {
      return require().advance();
    },
    run() {
      return require().run();
    },
    async pause() {
      require().pause();
    },
    async setLive(on) {
      require().setLive(on);
      return info();
    },
    restore(step, fresh) {
      return require().restore(step, { fresh });
    },
    memoryHash() {
      return require().memoryHash();
    },
    async stepRecords() {
      return require().stepRecords();
    },
    async subscribe(listener) {
      listeners.add(listener);
    },
  };
}
