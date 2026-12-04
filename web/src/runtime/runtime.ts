/**
 * Runtime core for one branch: guest instance, Engine, effect log, router.
 * Pure (no DOM, no Worker APIs); the Worker wraps it in runtime.worker.ts.
 *
 * Step model. advance() does, in order:
 *   1. fulfil the effect requested by the previous step, if any: from the
 *      log when seq < log.length (replay, request hash verified), otherwise
 *      from the router (Recorded by default, Live when toggled), then append
 *   2. call guest.step() (measured compute time)
 *   3. capture a snapshot at the safepoint (Requirement 2.1)
 * A snapshot therefore holds the guest *with its pending request in memory*,
 * and its effectLogCursor counts the effects consumed before it.
 *
 * Requirements: 2.1, 3.1, 3.4, 8.3, 8.5, 8.7
 */

import { CHUNK_SIZE, ChunkStore, sha256Hex } from '../engine/chunk.js';
import { DEFAULT_BRANCH, Engine, type CaptureTelemetry, type RestoreTelemetry, type Snapshot } from '../engine/engine.js';
import {
  EffectLog,
  EffectRouter,
  NonDeterminismDetectedError,
  requestHash,
  type LogEntry,
  type Mode,
  type ModeChange,
  type Origin,
} from './effects.js';
import { DEFAULT_STRATEGY, DEFAULT_WORK_FACTOR } from './defaults.js';
import { Guest, GuestError } from './guest.js';
import { parseConfigBlock, parseStateBlock, type GuestConfig, type GuestState } from './state.js';
import { readTerms, TERM_TABLE, TERM_TABLE_BYTES, writeTerm, type TermPatch, type TermSlot } from './termTable.js';

/**
 * blocked: stopped by an error raised before the guest ran (LiveRequired,
 *          NonDeterminismDetected, oversized response). Guest state is
 *          intact; advance() may be retried (e.g. after turning Live on).
 * failed:  the error happened during or after guest.step(); the instance is
 *          not trusted. Only restore() leaves this state.
 * crashed: crash() discarded the live guest instance on purpose; the chunk
 *          store, snapshots and effect log survive. restore() leaves it.
 */
export type RunStatus = 'ready' | 'running' | 'blocked' | 'done' | 'failed' | 'crashed';

export interface PendingEffect {
  prompt: string;
  requestHash: string;
  seq: number;
}

export interface ConsumedEffect {
  seq: number;
  /** 'log' when served from the effect log during replay. */
  source: 'log' | 'executor';
  origin: Origin;
  model: string;
  usage: LogEntry['usage'];
  latencyMs: number;
  response: string;
  /** As reported by the provider, or null ("n/a"). */
  provider: string | null;
  finishReason: string | null;
  cost: number | null;
  reasoningTokens: number | null;
}

export interface StepRecord {
  /** Number of guest step() calls completed, including this one. */
  step: number;
  computeMs: number;
  capture: CaptureTelemetry;
  /** Effect delivered to the guest before this step (null for the first step). */
  consumed: ConsumedEffect | null;
  /** Effect the guest requested at the end of this step (null when done). */
  requested: PendingEffect | null;
  done: boolean;
}

export interface RuntimeErrorInfo {
  name: string;
  message: string;
}

/**
 * One change written into a live instance's memory at a safepoint (the
 * Inspector's live edit). The snapshot of `step` is replaced by one taken
 * right after the write, so the image carries the edit.
 */
export interface LiveEdit {
  /** Branch whose live instance was edited. */
  branch: string;
  step: number;
  slot: number;
  /** The term's name before this edit. */
  term: string;
  field: 'name' | 'score';
  from: string | number;
  to: string | number;
  captureMs: number;
  changedChunks: number;
  /**
   * Indices of the chunks whose hash differs between the snapshot before this edit and the one after it (the manifest diff), so a
   * row that straddles two chunks reports both. Not the chunk where the row is expected to be.
   */
  chunks: number[];
}

export type RuntimeEvent =
  | { type: 'step'; record: StepRecord }
  | { type: 'edit'; edit: LiveEdit }
  | { type: 'mode'; change: ModeChange }
  | { type: 'status'; status: RunStatus; error?: RuntimeErrorInfo }
  | { type: 'restore'; step: number; cursor: number; fresh: boolean; telemetry: RestoreTelemetry }
  | { type: 'crash'; step: number };

export interface RunLabel {
  /** Live only if every effect consumed so far came from the live provider. */
  label: Mode;
  liveEffects: number;
  recordedEffects: number;
}

export interface RuntimeOptions {
  module: WebAssembly.Module;
  router: EffectRouter;
  strategy?: number;
  workFactor?: number;
  /** Existing log to replay (journal replay). Defaults to an empty log. */
  log?: EffectLog;
  store?: ChunkStore;
  engine?: Engine;
  branchId?: string;
}

export class RuntimeBusyError extends Error {
  constructor() {
    super('The runtime is already executing a step');
    this.name = 'RuntimeBusy';
  }
}

export interface ForkOrigin {
  parentBranch: string;
  step: number;
}

export class Runtime {
  private readonly module: WebAssembly.Module;
  private readonly router: EffectRouter;
  private readonly store: ChunkStore;
  private readonly engine: Engine;
  private readonly branchId: string;
  private readonly strategyValue: number;
  private readonly workFactorValue: number;
  private readonly stateRegion: { ptr: number; cap: number };
  private readonly configRegion: { ptr: number; cap: number };
  private readonly ioRegion: { ptr: number; cap: number };
  private readonly memoryLength: number;
  private forkOrigin: ForkOrigin | null = null;
  private guest: Guest | null;
  private log: EffectLog;
  private cursor = 0;
  private stepCount = 0;
  private pending: PendingEffect | null = null;
  private currentStatus: RunStatus = 'ready';
  private lastError: RuntimeErrorInfo | null = null;
  private busy = false;
  /** Resolved whenever busy goes back to false (an edit waits for the safepoint). */
  private idleWaiters: Array<() => void> = [];
  private editing: Promise<unknown> | null = null;
  private readonly edits: LiveEdit[] = [];
  private stepStarted = false;
  private pauseRequested = false;
  private readonly snapshots = new Map<number, Snapshot>();
  private readonly records: StepRecord[] = [];
  private readonly consumedOrigins: Origin[] = [];
  private readonly listeners = new Set<(event: RuntimeEvent) => void>();

  private constructor(options: Required<RuntimeOptions>, guest: Guest) {
    this.module = options.module;
    this.router = options.router;
    this.store = options.store;
    this.engine = options.engine;
    this.branchId = options.branchId;
    this.strategyValue = options.strategy;
    this.workFactorValue = options.workFactor;
    this.log = options.log;
    this.guest = guest;
    this.stateRegion = guest.stateRegion();
    this.configRegion = guest.configRegion();
    this.ioRegion = guest.ioRegion();
    this.memoryLength = guest.bytes().byteLength;
    this.router.onModeChange(change => this.emit({ type: 'mode', change }));
  }

  static async create(options: RuntimeOptions): Promise<Runtime> {
    const strategy = options.strategy ?? DEFAULT_STRATEGY;
    const workFactor = options.workFactor ?? DEFAULT_WORK_FACTOR;
    const guest = await Guest.instantiate(options.module);
    guest.configure(strategy, workFactor);
    guest.init();
    const store = options.store ?? new ChunkStore();
    const runtime = new Runtime(
      {
        module: options.module,
        router: options.router,
        strategy,
        workFactor,
        store,
        engine: options.engine ?? new Engine(store),
        log: options.log ?? new EffectLog(),
        branchId: options.branchId ?? DEFAULT_BRANCH,
      },
      guest,
    );
    return runtime;
  }

  /**
   * A run that starts from a snapshot it did not take itself (an imported
   * image): fresh instance, full write, pending effect read from memory.
   * Steps before the snapshot are not available; the run continues from it.
   */
  static async fromSnapshot(options: {
    module: WebAssembly.Module;
    router: EffectRouter;
    store: ChunkStore;
    snapshot: Snapshot;
    log: EffectLog;
    strategy: number;
    workFactor: number;
    branchId?: string;
  }): Promise<{ runtime: Runtime; telemetry: RestoreTelemetry; restoreMs: number }> {
    const t0 = performance.now();
    const guest = await Guest.instantiate(options.module);
    const engine = new Engine(options.store);
    const branchId = options.branchId ?? DEFAULT_BRANCH;
    const telemetry = await engine.restore(options.snapshot, guest.bytes(), true, branchId);
    const restoreMs = performance.now() - t0;
    const runtime = new Runtime(
      {
        module: options.module,
        router: options.router,
        strategy: options.strategy,
        workFactor: options.workFactor,
        store: options.store,
        engine,
        log: options.log,
        branchId,
      },
      guest,
    );
    runtime.stepCount = options.snapshot.step;
    runtime.cursor = options.snapshot.effectLogCursor;
    runtime.pending = await runtime.readPending(guest, options.snapshot.effectLogCursor);
    runtime.snapshots.set(options.snapshot.step, options.snapshot);
    for (let seq = 0; seq < runtime.cursor; seq++) {
      const entry = runtime.log.get(seq);
      if (entry) runtime.consumedOrigins.push(entry.origin);
    }
    runtime.currentStatus = runtime.pending ? 'ready' : 'done';
    return { runtime, telemetry, restoreMs };
  }

  /**
   * Fork at the snapshot taken after `step` (Requirement 5.1): a new branch
   * on a fresh guest instance, restored from that snapshot, with its own
   * config block written into guest memory before it resumes. The branch
   * shares the chunk store (no chunk is copied), references the parent's
   * snapshots up to the fork point and owns a copy of the effect-log prefix,
   * so nothing it does can reach the parent or a sibling. `workFactor`
   * defaults to the parent's.
   */
  async fork(step: number, options: { strategy: number; branchId: string; workFactor?: number }): Promise<Runtime> {
    if (this.busy) throw new RuntimeBusyError();
    const snapshot = this.snapshots.get(step);
    if (!snapshot) throw new RangeError(`No snapshot for step ${step}`);
    if (options.branchId === this.branchId) throw new RangeError('A fork needs its own branch id');
    const guest = await Guest.instantiate(this.module);
    const engine = new Engine(this.store);
    await engine.restore(snapshot, guest.bytes(), true, options.branchId);
    const workFactor = options.workFactor ?? this.workFactorValue;
    guest.configure(options.strategy, workFactor);
    const child = new Runtime(
      {
        module: this.module,
        router: this.router,
        strategy: options.strategy,
        workFactor,
        store: this.store,
        engine,
        log: this.log.prefix(snapshot.effectLogCursor),
        branchId: options.branchId,
      },
      guest,
    );
    child.forkOrigin = { parentBranch: this.branchId, step };
    child.stepCount = snapshot.step;
    child.cursor = snapshot.effectLogCursor;
    child.pending = await child.readPending(guest, snapshot.effectLogCursor);
    for (const [s, snap] of this.snapshots) if (s <= step) child.snapshots.set(s, snap);
    for (const record of this.records) if (record.step <= step) child.records.push(record);
    for (const edit of this.edits) if (edit.step <= step) child.edits.push({ ...edit });
    for (let seq = 0; seq < child.cursor; seq++) {
      const entry = child.log.get(seq);
      if (entry) child.consumedOrigins.push(entry.origin);
    }
    child.currentStatus = child.pending ? 'ready' : 'done';
    return child;
  }

  // -------------------------------------------------------------------------
  // Read-only state

  get status(): RunStatus {
    return this.currentStatus;
  }

  get error(): RuntimeErrorInfo | null {
    return this.lastError;
  }

  get step(): number {
    return this.stepCount;
  }

  get effectCursor(): number {
    return this.cursor;
  }

  get mode(): Mode {
    return this.router.mode;
  }

  get pendingEffect(): PendingEffect | null {
    return this.pending ? { ...this.pending } : null;
  }

  get effectLog(): EffectLog {
    return this.log;
  }

  get chunkStore(): ChunkStore {
    return this.store;
  }

  /** Size of the guest's linear memory in bytes (fixed for the module). */
  get memoryByteLength(): number {
    return this.memoryLength;
  }

  get branch(): string {
    return this.branchId;
  }

  get strategy(): number {
    return this.strategyValue;
  }

  get workFactor(): number {
    return this.workFactorValue;
  }

  get forkedFrom(): ForkOrigin | null {
    return this.forkOrigin ? { ...this.forkOrigin } : null;
  }

  get wasmModule(): WebAssembly.Module {
    return this.module;
  }

  /** Bytes of the whole memory as captured in the snapshot after `step`. */
  snapshotMemory(step: number): Uint8Array {
    const snapshot = this.snapshots.get(step);
    if (!snapshot) throw new RangeError(`No snapshot for step ${step}`);
    return this.readSnapshotRange(snapshot, 0, snapshot.chunkHashes.length * CHUNK_SIZE);
  }

  /** SHA-256 of the memory captured after `step` (the uninterrupted run's state). */
  snapshotMemoryHash(step: number): Promise<string> {
    return sha256Hex(this.snapshotMemory(step));
  }

  /** Where the agent's state block and config block sit in linear memory: the module's own exports, not numbers typed here. */
  blockRegions(): { state: { ptr: number; cap: number }; config: { ptr: number; cap: number }; io: { ptr: number; cap: number } } {
    return { state: { ...this.stateRegion }, config: { ...this.configRegion }, io: { ...this.ioRegion } };
  }
  /** Guest state block as captured in the snapshot after `step` (Requirement 6.4). */
  stateAt(step: number): GuestState {
    const snapshot = this.snapshots.get(step);
    if (!snapshot) throw new RangeError(`No snapshot for step ${step}`);
    return parseStateBlock(this.readSnapshotRange(snapshot, this.stateRegion.ptr, this.stateRegion.cap));
  }

  /** Config block (strategy, work factor) as captured in the snapshot after `step`. */
  configAt(step: number): GuestConfig {
    const snapshot = this.snapshots.get(step);
    if (!snapshot) throw new RangeError(`No snapshot for step ${step}`);
    return parseConfigBlock(this.readSnapshotRange(snapshot, this.configRegion.ptr, this.configRegion.cap));
  }

  /** Chunk indices whose hash differs from the previous snapshot (all chunks for the first). */
  changedChunks(step: number): number[] {
    const current = this.snapshots.get(step);
    if (!current) throw new RangeError(`No snapshot for step ${step}`);
    const previous = this.snapshots.get(step - 1);
    const changed: number[] = [];
    for (let i = 0; i < current.chunkHashes.length; i++) {
      if (!previous || previous.chunkHashes[i] !== current.chunkHashes[i]) changed.push(i);
    }
    return changed;
  }

  private readSnapshotRange(snapshot: Snapshot, offset: number, length: number): Uint8Array {
    const out = new Uint8Array(length);
    const first = Math.floor(offset / CHUNK_SIZE);
    const last = Math.floor((offset + length - 1) / CHUNK_SIZE);
    for (let index = first; index <= last; index++) {
      const chunk = this.store.get(snapshot.chunkHashes[index]);
      if (!chunk) continue; // zero chunk (never stored) or absent: zeros
      const chunkStart = index * CHUNK_SIZE;
      const from = Math.max(offset, chunkStart);
      const to = Math.min(offset + length, chunkStart + CHUNK_SIZE);
      out.set(chunk.subarray(from - chunkStart, to - chunkStart), from - offset);
    }
    return out;
  }

  stepRecords(): StepRecord[] {
    return this.records.slice();
  }

  snapshot(step: number): Snapshot | undefined {
    return this.snapshots.get(step);
  }

  snapshotSteps(): number[] {
    return [...this.snapshots.keys()].sort((a, b) => a - b);
  }

  runLabel(): RunLabel {
    const liveEffects = this.consumedOrigins.filter(origin => origin === 'live').length;
    const recordedEffects = this.consumedOrigins.length - liveEffects;
    let label: Mode;
    if (this.consumedOrigins.length === 0) label = this.router.mode;
    else label = recordedEffects === 0 ? 'live' : 'recorded';
    return { label, liveEffects, recordedEffects };
  }

  /** SHA-256 of the guest's whole linear memory, for state-hash checks. */
  memoryHash(): Promise<string> {
    return sha256Hex(this.requireGuest().bytes());
  }

  /** Parsed state block of the live guest. */
  liveState(): GuestState {
    return this.requireGuest().state();
  }

  onEvent(listener: (event: RuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // -------------------------------------------------------------------------
  // Control

  setLive(on: boolean): void {
    this.router.setLive(on);
  }

  /** Ask a running run() to stop after the current step. */
  pause(): void {
    this.pauseRequested = true;
  }

  /**
   * Discard the live guest instance (Requirement 4.1). The chunk store,
   * snapshots and effect log survive; restore() brings the run back.
   */
  crash(): void {
    if (this.busy) throw new RuntimeBusyError();
    this.guest = null;
    this.pending = null;
    this.lastError = null;
    this.setStatus('crashed');
    this.emit({ type: 'crash', step: this.stepCount });
  }

  /** Advance until `step` steps have run (or the run ends). */
  async runTo(step: number): Promise<StepRecord[]> {
    const produced: StepRecord[] = [];
    while (this.stepCount < step && this.currentStatus !== 'done') {
      const record = await this.advance();
      if (!record) break;
      produced.push(record);
    }
    return produced;
  }

  /** Execute one step. Returns null if the run is already done. */
  async advance(): Promise<StepRecord | null> {
    if (this.editing) await this.editing.catch(() => undefined);
    if (this.busy) throw new RuntimeBusyError();
    if (this.currentStatus === 'done') return null;
    if (this.currentStatus === 'crashed') throw new GuestError('The guest instance was discarded (crash); restore a snapshot first');
    if (this.currentStatus === 'failed') {
      throw new GuestError(`Runtime is failed: ${this.lastError?.message ?? 'unknown error'}`);
    }
    this.busy = true;
    this.stepStarted = false;
    try {
      return await this.advanceLocked();
    } catch (error) {
      this.fail(error, this.stepStarted ? 'failed' : 'blocked');
      throw error;
    } finally {
      this.release();
    }
  }

  /** Run until done, paused, or an error. Returns the records produced. */
  async run(): Promise<StepRecord[]> {
    this.pauseRequested = false;
    const produced: StepRecord[] = [];
    if (this.currentStatus === 'done') return produced;
    this.setStatus('running');
    while (!this.pauseRequested) {
      const record = await this.advance();
      if (!record) break;
      produced.push(record);
      if (record.done) break;
    }
    if (this.currentStatus === 'running') this.setStatus('ready');
    return produced;
  }

  /**
   * Restore the snapshot taken after `step`.
   * fresh: true  → instantiate a new guest, write every chunk, swap it in only
   *                on success (a failure discards the new instance).
   * fresh: false → diff-write into the current guest (atomic in the Engine).
   * The effect log is kept: effects from the cursor on are replayed from it,
   * with request-hash verification.
   */
  async restore(step: number, options: { fresh: boolean }): Promise<RestoreTelemetry> {
    if (this.busy) throw new RuntimeBusyError();
    const snapshot = this.snapshots.get(step);
    if (!snapshot) throw new RangeError(`No snapshot for step ${step}`);
    this.busy = true;
    try {
      if (!options.fresh && !this.guest) throw new GuestError('No live instance to diff-write into; use a fresh restore');
      const target = options.fresh || !this.guest ? await Guest.instantiate(this.module) : this.guest;
      // Engine.restore is atomic: on failure the target is untouched.
      const telemetry = await this.engine.restore(snapshot, target.bytes(), options.fresh, this.branchId);
      // The config block is part of memory, so the snapshot's own config is
      // now in effect; no rewrite needed.
      let pending: PendingEffect | null;
      try {
        pending = await this.readPending(target, snapshot.effectLogCursor);
      } catch (error) {
        // Memory was written but the snapshot cannot be resumed. A fresh
        // target is simply dropped; the live instance is no longer trusted.
        if (!options.fresh) this.fail(error, 'failed');
        throw error;
      }

      // Commit: nothing above changed runtime state.
      this.guest = target;
      this.stepCount = snapshot.step;
      this.cursor = snapshot.effectLogCursor;
      this.pending = pending;
      this.consumedOrigins.length = 0;
      for (let seq = 0; seq < this.cursor; seq++) {
        const entry = this.log.get(seq);
        if (entry) this.consumedOrigins.push(entry.origin);
      }
      this.lastError = null;
      this.setStatus(pending ? 'ready' : 'done');
      this.emit({ type: 'restore', step: snapshot.step, cursor: this.cursor, fresh: options.fresh, telemetry });
      return telemetry;
    } finally {
      this.release();
    }
  }

  // -------------------------------------------------------------------------
  // Live editing (Smalltalk-style: change the running image, then continue)

  /** Occupied term-table slots of the snapshot after `step`. */
  termsAt(step: number): TermSlot[] {
    const snapshot = this.snapshots.get(step);
    if (!snapshot) throw new RangeError(`No snapshot for step ${step}`);
    return readTerms(this.readSnapshotRange(snapshot, TERM_TABLE.offset, TERM_TABLE_BYTES));
  }

  /** Live edits made on this branch or inherited from its parent up to the fork point. */
  liveEdits(): LiveEdit[] {
    return this.edits.map(e => ({ ...e }));
  }

  /**
   * Write `patch` into the term at `slot` of the live instance, at the next
   * safepoint: if a step is running, this waits for it to finish, and no step
   * starts until the edit is captured. The snapshot of the current step is
   * replaced by one taken right after the write; the pending question (asked
   * before the edit) is unchanged, and the next step continues from the
   * edited memory. Values are validated by the caller.
   */
  async editTerm(slot: number, patch: TermPatch): Promise<LiveEdit[]> {
    while (this.busy) await new Promise<void>(resolve => this.idleWaiters.push(resolve));
    if (this.currentStatus === 'done') throw new GuestError('The run has finished; there is no next step to use the edit');
    if (this.currentStatus === 'crashed' || this.currentStatus === 'failed') throw new GuestError(`The run is ${this.currentStatus}; restore a snapshot first`);
    const guest = this.requireGuest();
    this.busy = true;
    const work = (async () => {
      const memory = guest.bytes();
      const table = memory.subarray(TERM_TABLE.offset, TERM_TABLE.offset + TERM_TABLE_BYTES);
      const before = readTerms(table).find(t => t.slot === slot);
      if (!before) throw new RangeError(`Slot ${slot} is empty`);
      const previous = this.snapshots.get(this.stepCount);
      writeTerm(table, slot, patch);
      // Not busy and the guest is not executing: by definition a safepoint
      // (a restored branch has not stepped yet, so the Engine was not told).
      this.engine.markSafepoint();
      const { snapshot, telemetry } = await this.engine.capture(memory, this.stepCount, this.cursor, this.branchId);
      this.snapshots.set(this.stepCount, snapshot);
      const made: LiveEdit[] = [];
      // The manifest diff: which chunks the edit really changed, compared hash by hash with the snapshot it replaces.
      const chunks: number[] = [];
      if (previous) for (let i = 0; i < snapshot.chunkHashes.length; i++) if (snapshot.chunkHashes[i] !== previous.chunkHashes[i]) chunks.push(i);
      const base = { branch: this.branchId, step: this.stepCount, slot, term: before.term, captureMs: telemetry.captureTimeMs, changedChunks: telemetry.dirtyChunkCount, chunks };
      if (patch.name !== undefined && patch.name !== before.term) made.push({ ...base, field: 'name', from: before.term, to: patch.name });
      if (patch.score !== undefined && patch.score !== before.score) made.push({ ...base, field: 'score', from: before.score, to: patch.score });
      this.edits.push(...made);
      for (const edit of made) this.emit({ type: 'edit', edit });
      return made;
    })();
    this.editing = work;
    try {
      return await work;
    } finally {
      this.editing = null;
      this.release();
    }
  }

  // -------------------------------------------------------------------------
  // Internals

  private release(): void {
    this.busy = false;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private requireGuest(): Guest {
    if (!this.guest) throw new GuestError('The guest instance was discarded (crash)');
    return this.guest;
  }

  private async advanceLocked(): Promise<StepRecord> {
    const guest = this.requireGuest();
    let consumed: ConsumedEffect | null = null;
    let inputLength = 0;
    if (this.pending) {
      consumed = await this.fulfil(this.pending);
      inputLength = guest.writeResponse(consumed.response);
    } else if (this.stepCount > 0) {
      throw new GuestError('Guest has no pending effect but the run is not done');
    }
    const nextCursor = consumed ? this.cursor + 1 : this.cursor;

    this.stepStarted = true;
    this.engine.markExecuting();
    const start = performance.now();
    const result = guest.step(inputLength);
    const computeMs = performance.now() - start;
    this.engine.markSafepoint();
    if (result.status === 'fail') throw new GuestError(`Guest step failed with status ${result.code}`);

    const step = this.stepCount + 1;
    const { snapshot, telemetry } = await this.engine.capture(guest.bytes(), step, nextCursor, this.branchId);

    const requested = result.status === 'effect' ? await this.pendingFrom(result.length, nextCursor, guest) : null;

    // Commit. The cursor only moves once the guest has consumed the effect
    // and the safepoint is captured.
    this.cursor = nextCursor;
    if (consumed) this.consumedOrigins.push(consumed.origin);
    this.stepCount = step;
    this.snapshots.set(step, snapshot);
    this.pending = requested;
    const record: StepRecord = {
      step,
      computeMs,
      capture: telemetry,
      consumed,
      requested: requested ? { ...requested } : null,
      done: result.status === 'done',
    };
    this.records.push(record);
    this.lastError = null;
    if (record.done) this.setStatus('done');
    else if (this.currentStatus === 'blocked') this.setStatus('ready');
    this.emit({ type: 'step', record });
    return record;
  }

  /**
   * Resolve the pending effect without moving the cursor.
   * A response obtained from an executor is appended to the log at once, so
   * a later failure never makes the runtime ask the provider twice for the
   * same effect: a retry or a restore finds it in the log and replays it,
   * after the request-hash check.
   */
  private async fulfil(pending: PendingEffect): Promise<ConsumedEffect> {
    const seq = this.cursor;
    const logged = this.log.get(seq);
    if (logged) {
      if (logged.requestHash !== pending.requestHash) {
        throw new NonDeterminismDetectedError(seq, logged.requestHash, pending.requestHash);
      }
      return { ...this.consumedFrom(logged), source: 'log' };
    }

    const result = await this.router.execute({ prompt: pending.prompt, hash: pending.requestHash, seq });
    const entry: LogEntry = { seq, kind: 'llm', requestHash: pending.requestHash, ...result };
    this.log.append(entry);
    return { ...this.consumedFrom(entry), source: 'executor' };
  }

  private consumedFrom(entry: LogEntry): Omit<ConsumedEffect, 'source'> {
    return {
      seq: entry.seq,
      origin: entry.origin,
      model: entry.model,
      usage: entry.usage ? { ...entry.usage } : null,
      latencyMs: entry.latencyMs,
      response: entry.response,
      provider: entry.provider,
      finishReason: entry.finishReason,
      cost: entry.cost,
      reasoningTokens: entry.reasoningTokens,
    };
  }

  private async pendingFrom(length: number, seq: number, guest: Guest): Promise<PendingEffect> {
    const prompt = guest.readPrompt(length);
    return { prompt, requestHash: await requestHash(prompt), seq };
  }

  private async readPending(guest: Guest, cursor: number): Promise<PendingEffect | null> {
    const last = guest.lastResult();
    if (!last) throw new GuestError('Restored guest has no step result in memory');
    if (last.status === 'fail') throw new GuestError(`Restored guest is in failed state ${last.code}`);
    if (last.status === 'done') return null;
    return this.pendingFrom(last.length, cursor, guest);
  }

  private fail(error: unknown, status: 'blocked' | 'failed'): void {
    this.lastError = {
      name: error instanceof Error ? error.name : 'Error',
      message: error instanceof Error ? error.message : String(error),
    };
    this.setStatus(status);
  }

  private setStatus(status: RunStatus): void {
    const isError = status === 'failed' || status === 'blocked';
    if (status === this.currentStatus && !isError) return;
    this.currentStatus = status;
    const event: RuntimeEvent = isError && this.lastError
      ? { type: 'status', status, error: { ...this.lastError } }
      : { type: 'status', status };
    this.emit(event);
  }

  private emit(event: RuntimeEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

/** SHA-256 (hex) of the module bytes; images are only restorable into the same module. */
export function moduleHash(bytes: Uint8Array): Promise<string> {
  return sha256Hex(bytes);
}
