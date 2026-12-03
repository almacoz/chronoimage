/**
 * Autosave of the main branch (spec 2, Requirements 13-16). Pure: no DOM, no
 * Worker APIs, no IndexedDB. Where the bytes go is the AutosaveStore's business
 * (autosaveIdb.ts in the browser, MemoryStore in tests); what is saved is the
 * source's (api.ts hands over the main branch's latest snapshot as a .chrono
 * image, through the same exportImage a manual save uses).
 *
 * A save never blocks or fails a step: every error is caught and becomes
 * status (Requirement 15.5).
 */

export const AUTOSAVE_RECORD_VERSION = 1;

/**
 * A save starts once no step has finished for this long ("the app is idle").
 * Chosen by Gate A1 (design.md): saving right after every step, overlapping the
 * next one, made a 13-step Run 67.6 ms (12.3 %) slower in Chrome (median 619 ms
 * against 551 ms, n = 12), because building the image runs on the Worker's own
 * thread. 250 ms is the starting value the design named; it is kept only if the
 * second measurement supports it.
 */
export const AUTOSAVE_QUIET_MS = 250;

/**
 * The quiet-period wait restarts at every step, so a run whose steps come faster
 * than AUTOSAVE_QUIET_MS never saves until it stops (the author's review, Dec 3).
 * This caps how long the first unsaved step may wait. 1 s is the starting value
 * the author named; its cost is measured in Gate A1 (docs/kiro-usage.md) and the
 * decision rule was fixed before measuring: if the overhead of a Run with autosave
 * is more than about 2 %, report it and decide together, no change to the rule.
 *
 * Measured Dec 3 (Chrome, n = 12, interleaved): as shipped the cap does not act in a
 * 13-step Run (about 540 ms at work factor 500, 940 ms at 1000) and the overhead was
 * +2.0 % and -0.6 %. With the cap forced to 300 ms it acts once per Run and cost
 * +34.0 ms (+6.2 %), about one save (export 33.6 ms). In a long continuous run that
 * is one save per cap, 34.5 ms / 1000 ms, about 3.4 % (derived, not measured).
 *
 * Decided by the author (Dec 3): it stays at 1000 ms. The 3.4 % would apply only to a
 * long continuous run whose steps come faster than the cap, and this app's Run has 13
 * steps that finish before the cap acts. The decision rule above was not changed after
 * measuring.
 */
export const AUTOSAVE_MAX_WAIT_MS = 1000;

export interface AutosaveMeta {
  recordVersion: typeof AUTOSAVE_RECORD_VERSION;
  /** ISO time of the save. */
  savedAt: string;
  step: number;
  workFactor: number;
  runLabel: 'live' | 'recorded';
  moduleSha256: string;
  imageBytes: number;
}

export interface AutosaveRecord {
  meta: AutosaveMeta;
  /** The bytes of a .chrono image, exactly as exportImage produced them. */
  image: Uint8Array;
}

export interface AutosaveStore {
  /** The one record, or null. Throws AutosaveCorruptError if what is stored is not a valid record. */
  read(): Promise<AutosaveRecord | null>;
  /** Replaces the whole record in one transaction: a failed write leaves the previous record intact. */
  write(record: AutosaveRecord): Promise<void>;
  clear(): Promise<void>;
}

export class AutosaveUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'AutosaveUnavailable';
  }
}
export class AutosaveQuotaError extends Error {
  constructor(reason = 'The browser has no room left for the saved state') {
    super(reason);
    this.name = 'AutosaveQuota';
  }
}
export class AutosaveCorruptError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'AutosaveCorrupt';
  }
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isHash = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

/** Check the shape of whatever a Store holds; the image itself is verified later, by importImage. */
export function validateRecord(value: unknown): AutosaveRecord {
  if (typeof value !== 'object' || value === null) throw new AutosaveCorruptError('The saved state is not a record');
  const { meta, image } = value as { meta?: unknown; image?: unknown };
  if (typeof meta !== 'object' || meta === null) throw new AutosaveCorruptError('The saved state has no metadata');
  const m = meta as Record<string, unknown>;
  if (m.recordVersion !== AUTOSAVE_RECORD_VERSION) throw new AutosaveCorruptError(`Saved-state record version ${String(m.recordVersion)}; this app reads ${AUTOSAVE_RECORD_VERSION}`);
  if (typeof m.savedAt !== 'string' || Number.isNaN(Date.parse(m.savedAt))) throw new AutosaveCorruptError('The saved state has no valid save time');
  if (!isCount(m.step) || !isCount(m.workFactor) || !isCount(m.imageBytes)) throw new AutosaveCorruptError('The saved state has invalid numbers');
  if (m.runLabel !== 'live' && m.runLabel !== 'recorded') throw new AutosaveCorruptError('The saved state has no run label');
  if (!isHash(m.moduleSha256)) throw new AutosaveCorruptError('The saved state has no module hash');
  if (!(image instanceof Uint8Array)) throw new AutosaveCorruptError('The saved state has no image bytes');
  if (image.byteLength !== m.imageBytes) throw new AutosaveCorruptError('The saved image size does not match its record');
  return { meta: m as unknown as AutosaveMeta, image };
}

// ---------------------------------------------------------------------------
// Test double

/** In-memory Store with failure injection, so the unit tests need no browser. */
export class MemoryStore implements AutosaveStore {
  private raw: unknown = null;
  private nextWriteError: Error | null = null;
  private readError: Error | null = null;
  private gate: Promise<void> | null = null;
  /** Successful writes, oldest first. */
  readonly written: AutosaveRecord[] = [];
  clears = 0;

  async read(): Promise<AutosaveRecord | null> {
    if (this.readError) throw this.readError;
    if (this.raw === null) return null;
    return validateRecord(structuredClone(this.raw));
  }

  async write(record: AutosaveRecord): Promise<void> {
    if (this.gate) await this.gate;
    if (this.nextWriteError) {
      const error = this.nextWriteError;
      this.nextWriteError = null;
      throw error;
    }
    this.raw = structuredClone(record);
    this.written.push(structuredClone(record));
  }

  async clear(): Promise<void> {
    this.clears++;
    this.raw = null;
  }

  /** Put any value in the slot, valid or not. */
  setRaw(value: unknown): void {
    this.raw = value;
  }
  peek(): unknown {
    return this.raw;
  }
  failNextWrite(error: Error): void {
    this.nextWriteError = error;
  }
  failReads(error: Error | null): void {
    this.readError = error;
  }
  /** Writes wait until the returned function is called (to keep a save in flight). */
  holdWrites(): () => void {
    let release!: () => void;
    this.gate = new Promise<void>(resolve => {
      release = () => {
        this.gate = null;
        resolve();
      };
    });
    return release;
  }
}

/** A Store for a browser that has no IndexedDB, or refuses to open it: reads report why. */
export class UnavailableStore implements AutosaveStore {
  private readonly reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
  async read(): Promise<AutosaveRecord | null> {
    throw new AutosaveUnavailableError(this.reason);
  }
  async write(): Promise<void> {
    throw new AutosaveUnavailableError(this.reason);
  }
  async clear(): Promise<void> {
    throw new AutosaveUnavailableError(this.reason);
  }
}

// ---------------------------------------------------------------------------
// Controller

export interface AutosaveSource {
  /** The main branch's latest snapshot as an image record, or null if there is nothing to save. */
  capture(): Promise<{ record: AutosaveRecord; exportMs: number } | null>;
}

export interface AutosaveLast {
  savedAt: string;
  step: number;
  imageBytes: number;
  /** Build + compress the image, measured. */
  exportMs: number;
  /** The Store's write, measured. */
  writeMs: number;
}

export type AutosaveStatus =
  | { kind: 'off' }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'idle' }
  | { kind: 'pending'; meta: AutosaveMeta }
  | { kind: 'corrupt'; name: string; message: string; meta: AutosaveMeta | null };

export type AutosaveHold = 'import' | 'restore' | 'consent';

/** Plain data for the UI (structured-cloneable). */
export interface AutosaveView {
  status: AutosaveStatus;
  /** Why saving is paused right now: an unresolved notice, or an operation in progress. */
  pausedBy: 'notice' | AutosaveHold | null;
  saving: boolean;
  /** A save is waiting for the app to be quiet (see AUTOSAVE_QUIET_MS). */
  scheduled: boolean;
  /** True when the slot holds a record (what "Clear saved state" would delete). */
  hasSlot: boolean;
  last: AutosaveLast | null;
  lastError: { name: string; message: string } | null;
  /** After a Resume: the measured verification and restore times. */
  resumed: { step: number; verifyMs: number; restoreMs: number } | null;
}

/** What `apply` reports: the resume is done, or it must wait for the user (consent to run a module from the file). */
export type ApplyResult = { step: number; verifyMs: number; restoreMs: number } | { deferred: true };

export type ResumeOutcome =
  | { ok: true; step: number }
  | { ok: true; deferred: true }
  | { ok: false; name: string; message: string };

const describe = (error: unknown) => ({
  name: error instanceof Error ? error.name : 'Error',
  message: error instanceof Error ? error.message : String(error),
});

export class AutosaveController {
  private readonly store: AutosaveStore | null;
  private readonly source: AutosaveSource;
  private readonly onChange: () => void;
  private status: AutosaveStatus;
  private readonly holds: AutosaveHold[] = [];
  private savePromise: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly quietMs: number;
  private readonly maxWaitMs: number;
  /** When the oldest unsaved step finished (performance.now), or null if nothing is unsaved. */
  private dirtySince: number | null = null;
  /** Something newer than the last save exists. */
  private dirty = false;
  /** "Clear saved state" is running: nothing may be scheduled or written until it is done. */
  private clearing = false;
  private hasSlot = false;
  private last: AutosaveLast | null = null;
  private lastError: AutosaveView['lastError'] = null;
  private resumed: AutosaveView['resumed'] = null;

  constructor(
    store: AutosaveStore | null,
    source: AutosaveSource,
    onChange: () => void = () => undefined,
    quietMs: number = AUTOSAVE_QUIET_MS,
    maxWaitMs: number = AUTOSAVE_MAX_WAIT_MS,
  ) {
    this.quietMs = quietMs;
    this.maxWaitMs = maxWaitMs;
    this.store = store;
    this.source = source;
    this.onChange = onChange;
    this.status = store ? { kind: 'idle' } : { kind: 'off' };
  }

  /** Read the slot once at load. A record found pauses autosave until the user chooses. */
  async start(): Promise<void> {
    if (!this.store) return;
    try {
      const record = await this.store.read();
      if (record) {
        this.status = { kind: 'pending', meta: record.meta };
        this.hasSlot = true;
      }
    } catch (error) {
      if (error instanceof AutosaveUnavailableError) this.status = { kind: 'unavailable', reason: error.message };
      else {
        const e = describe(error);
        this.status = { kind: 'corrupt', name: e.name, message: e.message, meta: null };
        this.hasSlot = true;
      }
    }
    this.onChange();
  }

  /**
   * A main-branch step finished, or a live edit re-captured the current snapshot.
   * The save waits until nothing has finished for `quietMs`; every trigger restarts
   * that wait, and a save already in flight is never joined by a second one: when
   * it ends, a newer trigger waits its own quiet period (Requirement 13.4).
   */
  trigger(): void {
    if (!this.canSave()) return;
    if (!this.dirty) this.dirtySince = performance.now();
    this.dirty = true;
    if (!this.savePromise) this.arm();
  }

  private cancelScheduled(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.dirty = false;
    this.dirtySince = null;
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    // Wait for quiet, but never longer than maxWaitMs after the oldest unsaved step.
    const untilCap = this.dirtySince === null ? this.quietMs : Math.max(0, this.dirtySince + this.maxWaitMs - performance.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.canSave() && !this.savePromise && this.dirty) this.savePromise = this.runSave();
      this.onChange();
    }, Math.min(this.quietMs, untilCap));
    this.onChange();
  }

  /** Pause saving while an import, a restore or a consent notice is in progress. Call the result to release. */
  hold(kind: AutosaveHold): () => void {
    this.holds.push(kind);
    this.cancelScheduled(); // a save that was waiting for quiet must not run during the operation
    this.onChange();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds.splice(this.holds.indexOf(kind), 1);
      this.onChange();
    };
  }

  /**
   * Resume what the slot holds. `apply` verifies and installs the image (api.ts
   * runs importImage there) and returns its measured times; if it throws, the
   * typed error becomes status, the run is untouched (importImage verifies
   * everything before it changes anything) and Discard stays on offer.
   */
  async resume(apply: (record: AutosaveRecord) => Promise<ApplyResult>): Promise<ResumeOutcome> {
    if (!this.store || this.status.kind !== 'pending') return { ok: false, name: 'InvalidAction', message: 'There is no saved state waiting to be resumed' };
    const release = this.hold('import');
    try {
      let record: AutosaveRecord | null;
      try {
        record = await this.store.read(); // read again: another tab may have changed the slot
      } catch (error) {
        const e = describe(error);
        this.status = { kind: 'corrupt', name: e.name, message: e.message, meta: null };
        return { ok: false, ...e };
      }
      if (!record) {
        this.status = { kind: 'idle' };
        this.hasSlot = false;
        return { ok: false, name: 'AutosaveMissing', message: 'The saved state is no longer in this browser' };
      }
      try {
        const info = await apply(record);
        // Deferred: the image carries a module the user has yet to confirm. The saved state stays
        // "pending" (and saving paused) until completeResume or failResume, or until it is discarded.
        if ('deferred' in info) return { ok: true, deferred: true };
        this.status = { kind: 'idle' };
        this.resumed = info;
        this.lastError = null;
        return { ok: true, step: info.step };
      } catch (error) {
        const e = describe(error);
        this.status = { kind: 'corrupt', name: e.name, message: e.message, meta: record.meta };
        return { ok: false, ...e };
      }
    } finally {
      release();
    }
  }

  /** A deferred resume was confirmed and applied: the same end state as a resume that needed no consent. */
  completeResume(info: { step: number; verifyMs: number; restoreMs: number }): void {
    if (this.status.kind !== 'pending') return;
    this.status = { kind: 'idle' };
    this.resumed = info;
    this.lastError = null;
    this.onChange();
  }

  /** A deferred resume failed after consent (the module did not start): the typed error is shown, Discard on offer. */
  failResume(name: string, message: string): void {
    if (this.status.kind !== 'pending') return;
    this.status = { kind: 'corrupt', name, message, meta: this.status.meta };
    this.onChange();
  }

  /**
   * Discard and "Clear saved state": delete the slot; autosaving resumes. A save that is
   * already writing finishes first and is then deleted: clearing underneath it would let
   * its write put the record back (found Dec 3 by the author's review). While this runs,
   * triggers are ignored, so the end of that save cannot schedule another one either.
   */
  async clear(): Promise<void> {
    if (!this.store) return;
    this.clearing = true;
    this.cancelScheduled();
    try {
      while (this.savePromise) await this.savePromise;
      await this.store.clear();
      this.hasSlot = false;
      this.last = null;
      this.lastError = null;
      if (this.status.kind === 'pending' || this.status.kind === 'corrupt') this.status = { kind: 'idle' };
    } catch (error) {
      this.lastError = describe(error);
    } finally {
      this.clearing = false;
    }
    this.onChange();
  }

  /** Resolves when no save is waiting or in flight (for tests). */
  async whenIdle(): Promise<void> {
    while (this.timer || this.savePromise) {
      if (this.savePromise) await this.savePromise;
      else await new Promise<void>(resolve => setTimeout(resolve, Math.max(1, this.quietMs / 4)));
    }
  }

  view(): AutosaveView {
    const noticeOpen = this.status.kind === 'pending' || this.status.kind === 'corrupt';
    return {
      status: this.status,
      pausedBy: noticeOpen ? 'notice' : (this.holds[0] ?? null),
      saving: this.savePromise !== null,
      scheduled: this.timer !== null,
      hasSlot: this.hasSlot,
      last: this.last,
      lastError: this.lastError,
      resumed: this.resumed,
    };
  }

  private canSave(): boolean {
    return this.store !== null && this.status.kind === 'idle' && this.holds.length === 0 && !this.clearing;
  }

  private async runSave(): Promise<void> {
    this.dirty = false;
    this.dirtySince = null;
    this.onChange();
    try {
      await this.saveOnce();
    } finally {
      this.savePromise = null;
      // Something finished while this save ran: it waits its own quiet period (and its own cap).
      if (this.dirty && this.canSave()) this.arm();
      else this.onChange();
    }
  }

  private async saveOnce(): Promise<void> {
    try {
      const captured = await this.source.capture();
      if (!captured) return;
      const t0 = performance.now();
      await this.store!.write(captured.record);
      const { meta } = captured.record;
      this.last = { savedAt: meta.savedAt, step: meta.step, imageBytes: meta.imageBytes, exportMs: captured.exportMs, writeMs: performance.now() - t0 };
      this.hasSlot = true;
      this.lastError = null;
    } catch (error) {
      this.lastError = describe(error);
    }
  }
}
