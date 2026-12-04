/**
 * The Runtime's RPC surface. Every value crossing it is structured-cloneable.
 * Created inside the Worker (runtime.worker.ts) and exposed through Comlink;
 * kept free of Worker APIs so Node tests can drive it directly.
 *
 * One main run plus, after a fork, two branches (strategy 0 and 1). The
 * chunk store and the effect log survive a crash.
 */

import { CHUNK_SIZE, ChunkStore, sha256Hex } from '../engine/chunk.js';
import { AUTOSAVE_RECORD_VERSION, AutosaveController, type AutosaveSource, type AutosaveStore, type AutosaveView } from './autosave.js';
import type { RestoreTelemetry } from '../engine/engine.js';
import { DEFAULT_FORK_STEP, DEFAULT_STRATEGY, DEFAULT_WORK_FACTOR, FORK_WORK_FACTOR_CHOICES } from './defaults.js';
import {
  EffectRouter,
  LiveExecutor,
  RecordedExecutor,
  type FixtureSet,
  type Mode,
} from './effects.js';
import { Guest } from './guest.js';
import { exportImage, IMAGE_EXTENSION, importImage, ModuleRejectedError, openImage as openImageFile, type ImageTelemetry, type ImportedImage, type OpenedImage } from './image.js';
import { runRace, type RaceResult } from './race.js';
import {
  moduleHash,
  Runtime,
  type ForkOrigin,
  type LiveEdit,
  type PendingEffect,
  type RunLabel,
  type RunStatus,
  type RuntimeErrorInfo,
  type StepRecord,
} from './runtime.js';
import { parseStateBlock, type GuestConfig, type GuestState } from './state.js';
import { readTerms, SCORE_MAX, TERM_PATTERN, TERM_TABLE, TERM_TABLE_BYTES, topTen, type TermPatch, type TermSlot } from './termTable.js';
import { searchTerm, type TermSearch } from './termSearch.js';
import { ForegroundGate } from './gate.js';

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
  /**
   * Where the main branch is autosaved (autosaveIdb.ts in the Worker, MemoryStore
   * in tests). Omitted: no autosave, as in the tests written before it existed.
   */
  autosave?: AutosaveStore;
}

export interface BootOptions {
  workFactor?: number;
}

export type BranchId = 'main' | 'fork-a' | 'fork-b';

/** Session events in order, for the Transcript. Values are measured or as reported. */
export type TranscriptEntry = { seq: number; at: number } & (
  | { kind: 'boot'; workFactor: number; mode: Mode }
  | { kind: 'step'; branch: BranchId; step: number; final: boolean; computeMs: number; captureMs: number; changedChunks: number; changedBytes: number; effect: { seq: number; origin: string; source: string } | null }
  | { kind: 'crash'; step: number }
  | { kind: 'race'; step: number; repetitions: number; medians: Record<string, number>; hashFailures: number }
  | { kind: 'restore'; step: number; restoreMs: number }
  | { kind: 'fork'; step: number; strategies: [number, number]; workFactors: [number, number] }
  | { kind: 'export'; branch: BranchId; step: number; imageBytes: number; timeMs: number }
  | { kind: 'import'; step: number; imageBytes: number; restoreMs: number }
  | { kind: 'module'; action: 'found' | 'confirmed' | 'cancelled'; sha256: string; bytes: number }
  | { kind: 'mode'; mode: Mode; reason: string | null }
  | { kind: 'edit'; branch: BranchId; step: number; term: string; field: 'name' | 'score'; from: string | number; to: string | number; changedChunks: number; captureMs: number; /** Whether the edited row is among the agent's top 10 under the strategy of that branch, after the edit; null when it could not be read. */ inTopTen: boolean | null }
  | { kind: 'error'; name: string; message: string }
);
type TranscriptInput = TranscriptEntry extends infer E ? (E extends TranscriptEntry ? Omit<E, 'seq' | 'at'> : never) : never;
const TRANSCRIPT_LIMIT = 300;
/**
 * How long the page must go without an action before a parked background check
 * resumes. During a Run the UI sends one step per call, so between two calls no
 * action is running for a moment; this keeps the check parked for the whole Run
 * instead of slipping one of its steps between each pair. 250 ms is the autosave's
 * quiet period (autosave.ts), which Gate A1 measured as not slowing a Run.
 */
const BACKGROUND_GRACE_MS = 250;

export interface BranchView {
  id: BranchId;
  strategy: number;
  workFactor: number;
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
  /** Live edits in this branch's memory (inherited ones included). */
  edits: LiveEdit[];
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

/** Branch B's config: what the Fork panel lets you edit. */
export interface ForkEdit {
  strategy: number;
  workFactor: number;
}

/**
 * Which configs for branch B, forked at `step`, run fully offline (Recorded
 * mode). Found by running each one from the main run's snapshot with no
 * network; nothing is estimated.
 */
export interface ForkCoverage {
  step: number;
  options: Array<ForkEdit & { needsLiveAtStep: number | null }>;
  checkMs: number;
}

/** What the edit to branch B changed, computed from the two branches' snapshots. */
export interface ForkEffect {
  forkStep: number;
  finalStep: number;
  /** Config edits at the fork, then live edits made in B's memory after it. */
  changes: Array<{ field: 'strategy' | 'work_factor' | 'name' | 'score'; term?: string; step: number; from: string | number; to: string | number }>;
  /** Branch A against the main run at the same step. `aEdited`: A was edited live, so it is no longer a pure control. */
  control: { aHash: string; mainHash: string | null; matches: boolean | null; aEdited: boolean };
  /** Status of each branch when the effect was computed (compared up to finalStep). */
  stopped: { a: RunStatus; b: RunStatus; bError: RuntimeErrorInfo | null };
  /** Per step after the fork: top 10 of each branch, in rank order. */
  steps: Array<{ step: number; topA: string[]; topB: string[]; topDiffers: boolean; answerDiffers: boolean }>;
  topDifferSteps: number;
  /** At the final step: terms only in B's top 10 (entered) and only in A's (left). */
  entered: string[];
  left: string[];
  /** First step whose delivered answer differs, or null. */
  firstAnswerDiffStep: number | null;
  divergedChunks: number;
  divergedBytes: number;
  /** Measured guest compute after the fork, per branch. */
  computeMs: { a: number; b: number };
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
  /** The module the main run executes (moduleHash is its hash). */
  module: ActiveModuleInfo;
  /** A module from a file waiting for the user's confirmation, or null. */
  pendingModule: PendingModule | null;
  /** Autosave of the main branch: status, last save with measured times, what a Resume would do. */
  autosave: AutosaveView;
  /** Whether the Inspector can edit live memory, and why not. */
  liveEdit: { available: boolean; reason: string | null };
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
  /**
   * Why "Race all three" cannot run for the crashed step, or null. A run resumed from an image
   * (a dropped file or the autosave) has no record of the questions before its starting step,
   * which cold restart and journal replay need (Requirement 18).
   */
  raceBlocked: string | null;
  coverage: RecordedCoverage | null;
  /** Set when the main run was resumed from an imported image. */
  imported: { step: number; createdAt: string; imageBytes: number; restoreMs: number } | null;
  /** Chunk store size: every distinct non-zero chunk kept (surviving storage). */
  store: { chunks: number; bytes: number };
  branches: BranchView[];
  transcript: TranscriptEntry[];
}

export interface InspectView {
  branch: BranchId;
  step: number;
  state: GuestState;
  /** Config block as captured in this snapshot. */
  config: GuestConfig;
  record: StepRecord | null;
  /**
   * Top 10 read from the term table itself (slot = term id), ranked as the
   * guest ranks. Equal to the state block's top 10 until a live edit; then it
   * shows the edited values. Null if live editing is unavailable.
   */
  terms: TermSlot[] | null;
  /** True if this is the branch's live instance at its latest step, editable now. */
  live: boolean;
  /**
   * The live instance's config when it differs from the snapshot's: right
   * after a fork, B's edited config is in its memory but not yet in a snapshot
   * (B shares the parent's snapshot of the fork step). Terms are then ranked
   * by the live strategy, as the next step will rank them.
   */
  liveConfig: GuestConfig | null;
}

export interface ForkSummary {
  step: number;
  branches: Array<{ id: BranchId; strategy: number; workFactor: number; step: number; state: GuestState; answers: Array<{ seq: number; response: string; origin: string }> }>;
  chunkCount: number;
  chunkSize: number;
  /** Latest snapshots of the two branches compared chunk by chunk. */
  shared: number;
  diverged: number;
  /** Set once both branches have stopped (finished, or blocked e.g. needing Live). */
  effect: ForkEffect | null;
}

/**
 * Where known structures sit in the agent's memory, for the card of a memory cell (spec 4, Requirement 44). The state block and the
 * config block come from the module's own exports; the term table is reported only when the module's state block confirmed that
 * layout at load (`liveEdit.available`), otherwise it is null and the card says nothing about it.
 */
export interface MemoryLayout {
  state: { offset: number; bytes: number };
  config: { offset: number; bytes: number };
  /**
   * The I/O buffer (the agent's `io_ptr` and `io_cap`). The agent writes its question at the start of it at the end of each step; the host
   * writes the answer there before the next one. `promptBytes` is the length in bytes of the question of the step this view is about (from
   * the step's own record), or null when this session does not hold it (a step before an image, the final step, a fork's first snapshot).
   */
  io: { offset: number; bytes: number; promptBytes: number | null };
  termTable: { offset: number; rowBytes: number; rows: number } | null;
}
/**
 * The answer to "does it end exactly as if it had never crashed?": the whole job run again, offline, from the start, compared by the
 * fingerprint of the final memory with the main run's.
 */
export interface UninterruptedCheck {
  matches: boolean;
  /** The first 12 hex digits of the SHA-256 of the main run's final memory. */
  hash: string;
  /** How long the check ran, without the time it spent parked behind the user's actions. */
  busyMs: number;
}
export interface HeatmapView {
  chunkCount: number;
  /** Known structures of this agent's memory, by byte position. */
  layout: MemoryLayout;
  /** Chunks whose hash changed in `step` of `branch` (vs the previous snapshot). */
  branch: BranchId;
  step: number;
  /** Chunks whose hash changed against the previous step. Empty when there is no previous step (see `previous`). */
  changed: number[];
  /**
   * Whether this session holds the step before `step` to compare with. False for the first snapshot of a session, and
   * for the only snapshot after resuming from an image or the autosave: nothing changed "in" that step as far as
   * this session knows, so `changed` is empty and the page says there is no earlier step.
   */
  previous: boolean;
  /** Chunks that hold data (not all zeros) in this snapshot. Zero chunks are never stored, so this is read from the store. */
  filled: number[];
  /**
   * Chunks a live edit changed in this step's snapshot, from the manifest diff before and after each edit (not from where the edited
   * row is expected to be). Empty when this step was not edited.
   */
  edited: number[];
  /** Memory byte where each field edited live at this step begins (the word's first letter, or the score), when the term table is known. */
  editedBytes?: number[];
  /** With two branches: chunks that differ between their latest snapshots. */
  comparison: { leftStep: number; rightStep: number; diverged: number[]; shared: number } | null;
}

export interface ExportedImage {
  bytes: Uint8Array;
  fileName: string;
  step: number;
  telemetry: ImageTelemetry;
}

/** The module the main run executes: the bundled agent, or one that came inside an image. */
export interface ActiveModuleInfo {
  sha256: string;
  bytes: number;
  /** True when it came from a file the user confirmed, not from this page's agent.wasm. */
  foreign: boolean;
}

/**
 * A module found inside an image that is not the bundled one. It has been inspected
 * (no imports, no start function, one fixed memory, the exports an agent needs) but
 * nothing has been compiled or run: that waits for the user's confirmation.
 */
export interface PendingModule {
  token: number;
  moduleSha256: string;
  moduleBytes: number;
  memoryPages: number;
  step: number;
  createdAt: string;
  imageBytes: number;
  source: 'file' | 'autosave';
}

export type OpenResult =
  | { kind: 'resumed'; result: ImportResult }
  | { kind: 'needs-consent'; pending: PendingModule };

export interface ImportResult {
  state: AppState;
  step: number;
  createdAt: string;
  image: ImageTelemetry;
  /** Fresh instance + full write of the imported snapshot, measured here. */
  restoreMs: number;
}

export type ApiEvent =
  | { type: 'state'; state: AppState }
  /** Autosave started or finished a save: only its view, so a save does not resend the whole state. */
  | { type: 'autosave'; autosave: AutosaveView }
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
  /**
   * Branch A keeps the snapshot's config; branch B gets `edit` written into
   * its config block (default: the other strategy, same work factor).
   */
  fork(step?: number, edit?: Partial<ForkEdit>): Promise<AppState>;
  /** Run every offered config for B offline from the snapshot at `step`. Cached per run. */
  forkCoverage(step: number): Promise<ForkCoverage>;
  /**
   * In the background (it gives way to every action): run the whole job again from the start with the recorded answers only, and compare the
   * fingerprint of the final memory with the main run's. Null when the comparison would not be fair: the main run has not finished, it came
   * from an image, it used a live answer, it has live edits, or the recording does not cover the run.
   */
  verifyUninterrupted(): Promise<UninterruptedCheck | null>;
  forkSummary(): Promise<ForkSummary>;
  runBranches(): Promise<AppState>;
  /** One step on every branch that is not finished, concurrently. */
  advanceBranches(): Promise<AppState>;
  inspect(branch: BranchId, step: number): Promise<InspectView>;
  /**
   * Read-only: where one word is, snapshot by snapshot, on a branch (its score, degree, place in the top 10 and the chunk holding its
   * row). Follows the row, not the text, so a renamed word is still found. Read from the snapshots; no AI call, nothing written.
   */
  searchTerm(branch: BranchId, word: string): Promise<TermSearch>;
  /**
   * Smalltalk-style live edit: write a term's new name and/or score into the
   * branch's running instance at the next safepoint and re-capture the
   * current snapshot. The agent continues from the edited memory.
   */
  editTerm(branch: BranchId, slot: number, patch: TermPatch): Promise<AppState>;
  heatmap(branch: BranchId, step: number): Promise<HeatmapView>;
  /** Read one exact 4 KiB block from a saved snapshot; implicit zero blocks are returned as zero bytes. */
  readChunk(branch: BranchId, step: number, index: number): Promise<Uint8Array>;
  memoryHash(branch: BranchId): Promise<string>;
  exportImage(branch: BranchId, step: number): Promise<ExportedImage>;
  /**
   * Verifies the whole image first; on any failure nothing changes. For the bundled
   * module only: an image of any other module is a ModuleMismatch even if it carries
   * that module (use openImage).
   */
  importImage(bytes: Uint8Array): Promise<ImportResult>;
  /**
   * Like importImage, but an image that carries a module this page has not loaded is
   * not refused: after every integrity check and the static inspection it is held,
   * unrun, as `pendingModule`, and the user decides (confirmForeignModule or
   * cancelForeignModule). Nothing is instantiated before that.
   */
  openImage(bytes: Uint8Array): Promise<OpenResult>;
  /** The user's consent to run the pending module: compile, restore, check the state block, replace the run. */
  confirmForeignModule(token: number): Promise<ImportResult>;
  /** Drop the pending module; nothing changes. */
  cancelForeignModule(): Promise<AppState>;
  /**
   * Resume what the autosave slot holds, only on the user's request. Verification
   * is importImage's; a corrupt or incompatible image leaves the run untouched and
   * becomes `state.autosave.status` (kind 'corrupt'), with Discard on offer.
   */
  resumeAutosave(): Promise<AppState>;
  /** Discard a pending saved state, or "Clear saved state": delete the slot; autosaving resumes. */
  clearAutosave(): Promise<AppState>;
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

const STOPPED = new Set<RunStatus>(['done', 'blocked', 'failed', 'crashed']);

/**
 * Check the term-table layout against the guest itself: one real step on a
 * fresh instance, then the top 10 read from the table must equal the top 10
 * the guest wrote into its state block (terms, scores and degrees), and the
 * occupied slots must equal its vocabulary size.
 */
export async function verifyTermLayout(module: WebAssembly.Module): Promise<AppState['liveEdit']> {
  // No test on the module's hash: the layout is proved against the module's own state block below,
  // so the frozen agent passes and a module from a file is editable only if it has the same layout.
  try {
    const guest = await Guest.instantiate(module);
    guest.configure(DEFAULT_STRATEGY, 1);
    guest.init();
    guest.step(0);
    const memory = guest.bytes();
    const region = guest.stateRegion();
    const state = parseStateBlock(memory.subarray(region.ptr, region.ptr + region.cap));
    const terms = readTerms(memory.subarray(TERM_TABLE.offset, TERM_TABLE.offset + TERM_TABLE_BYTES));
    const top = topTen(terms, DEFAULT_STRATEGY);
    const same = terms.length === state.vocabularySize && top.length === state.topTerms.length
      && top.every((t, i) => t.term === state.topTerms[i].term && t.score === state.topTerms[i].score && t.degree === state.topTerms[i].degree);
    return same ? { available: true, reason: null } : { available: false, reason: 'the term table read from memory does not match the guest\'s own state block' };
  } catch (error) {
    return { available: false, reason: `layout check failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function createRuntimeApi(loaders: Loaders): RuntimeApi {
  // The module the main run executes ("active"): module, hash, moduleBytes, recorded, router and
  // liveEdit move together (activate). The bundled agent is kept in `bundled` and is what "New run"
  // and every image of the bundled module return to; a module from a file is never remembered.
  let module: WebAssembly.Module | null = null;
  let hash = '';
  let moduleBytes: Uint8Array | null = null;
  let foreign = false;
  let fixtureSet: FixtureSet | null = null;
  let recorded: RecordedExecutor | null = null;
  let router: EffectRouter | null = null;
  let liveExecutor: LiveExecutor | null = null;
  interface ModuleSet {
    module: WebAssembly.Module;
    hash: string;
    bytes: Uint8Array;
    recorded: RecordedExecutor;
    router: EffectRouter;
    liveEdit: AppState['liveEdit'];
  }
  let bundled: ModuleSet | null = null;
  /** A module from a file, inspected and waiting for consent. Nothing in it has run. */
  let pendingImport: { token: number; opened: Extract<OpenedImage, { kind: 'foreign' }>; source: PendingModule['source']; release: () => void } | null = null;
  let pendingSeq = 0;
  let main: Runtime | null = null;
  let branches: Runtime[] = [];
  let forkStep: number | null = null;
  let crash: { step: number } | null = null;
  let workFactor = DEFAULT_WORK_FACTOR;
  let coverage: RecordedCoverage | null = null;
  let imported: AppState['imported'] = null;
  let transcript: TranscriptEntry[] = [];
  let transcriptSeq = 0;
  // Offline coverage checks, cached per run. They run in the background and give
  // way to actions at their next step (gate.ts): an action never overlaps a
  // check, and never waits for a whole check either.
  let coverageCache = new Map<number, Promise<ForkCoverage>>();
  let liveEdit: AppState['liveEdit'] = { available: false, reason: 'Not checked yet' };
  const gate = new ForegroundGate(BACKGROUND_GRACE_MS);
  const t0 = performance.now();
  const note = (entry: TranscriptInput) => {
    transcript.push({ ...entry, seq: transcriptSeq++, at: performance.now() - t0 } as TranscriptEntry);
    if (transcript.length > TRANSCRIPT_LIMIT) transcript = transcript.slice(-TRANSCRIPT_LIMIT);
  };
  const listeners = new Set<(event: ApiEvent) => void>();

  // Autosave (spec 2): the main branch's latest snapshot, as a .chrono image through
  // the same exportImage a manual save uses, minus the transcript line a manual save adds.
  const autosaveSource: AutosaveSource = {
    async capture() {
      const rt = main;
      if (!rt) return null;
      const step = rt.snapshotSteps().at(-1);
      const snapshot = step === undefined ? undefined : rt.snapshot(step);
      if (step === undefined || !snapshot) return null;
      const { bytes, telemetry } = await exportImage({
        store: rt.chunkStore, snapshot, log: rt.effectLog, moduleSha256: hash, strategy: rt.strategy, workFactor: rt.workFactor,
        // A run on a module from a file can only be resumed with that module: it travels in the record.
        // The bundled module does not (this page has it; spec 2 design: autosave embeds only foreign modules).
        ...(foreign && moduleBytes ? { module: moduleBytes } : {}),
      });
      return {
        record: {
          meta: {
            recordVersion: AUTOSAVE_RECORD_VERSION, savedAt: new Date().toISOString(), step, workFactor: rt.workFactor,
            runLabel: rt.runLabel().label, moduleSha256: hash, imageBytes: bytes.byteLength,
          },
          image: bytes,
        },
        exportMs: telemetry.timeMs,
      };
    },
  };
  const autosave = new AutosaveController(loaders.autosave ?? null, autosaveSource, () => {
    const view = autosave.view();
    for (const listener of listeners) listener({ type: 'autosave', autosave: view });
  });

  const requireMain = (): Runtime => {
    if (!main) throw new NotBootedError();
    return main;
  };

  /** The reason a race of the crashed step is impossible, or null (see AppState.raceBlocked). */
  const raceBlockedReason = (): string | null => {
    if (!main || !crash) return null;
    const snapshot = main.snapshot(crash.step);
    if (!snapshot) return null;
    const asked = new Set(main.stepRecords().flatMap(r => (r.requested ? [r.requested.seq] : [])));
    for (let seq = 0; seq < snapshot.effectLogCursor; seq++) {
      if (asked.has(seq)) continue;
      return imported
        ? `The steps before step ${imported.step + 1} are not in this run: it was resumed from an image at step ${imported.step}, and an image does not carry the steps before it. Starting from zero and replaying with the saved answers need them; run from the start to race.`
        : `The questions before step ${crash.step} are not available, so starting from zero and replaying with the saved answers cannot be rebuilt; run from the start to race.`;
    }
    return null;
  };

  /** No snapshot at `step`: say whether the run simply has not got there, or started later (resumed). */
  const noSnapshotMessage = (step: number, purpose: 'fork' | 'check'): string =>
    imported && step < imported.step
      ? `This run starts at step ${imported.step} (resumed from an image), so there is no snapshot at step ${step} to ${purpose === 'fork' ? 'fork from' : 'check a fork from'}; use step ${imported.step} or later.`
      : `Run the agent to step ${step} before ${purpose === 'fork' ? 'forking there' : 'checking a fork there'}`;

  const runtimeFor = (id: BranchId): Runtime => {
    if (id === 'main') return requireMain();
    const branch = branches.find(b => b.branch === id);
    if (!branch) throw new InvalidActionError(`No branch ${id}; fork first`);
    return branch;
  };

  const fixtureInfo = (): FixtureInfo => ({
    entries: bundled?.recorded.size ?? 0,
    workFactor: fixtureSet?.workFactor ?? null,
    // A module from a file never uses the recordings, even if its hash happens to equal theirs (its router has none).
    moduleMatches: !foreign && fixtureSet?.moduleSha256 === hash,
    recordedAt: fixtureSet?.recordedAt ?? null,
    forkStep: fixtureSet?.forkStep ?? null,
  });

  const recordedLimitation = (): string | null => {
    if (foreign) return 'Recorded responses are not used for a module loaded from an image. Turn Live on to run it.';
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
    return null;
  };

  const view = (runtime: Runtime, id: BranchId): BranchView => ({
    id,
    strategy: runtime.strategy,
    workFactor: runtime.workFactor,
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
    edits: runtime.liveEdits(),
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

  /**
   * For each offered config of B (and A's own), restore the main run's
   * snapshot at `step` into a private store and run it to the end with no
   * network. Each config gets a fresh copy so nothing reaches the real store.
   */
  const checkForkCoverage = (step: number): Promise<ForkCoverage> => gate.background(async yieldPoint => {
    const t = performance.now();
    let parkedMs = 0;
    // Everything the check reads is taken now, before its first yield: an action
    // that runs while it is parked (a step, a live edit, a new run) cannot change it.
    const rt = requireMain();
    const snapshot = rt.snapshot(step);
    if (!snapshot) throw new InvalidActionError(noSnapshotMessage(step, 'check'));
    const own = rt.configAt(step);
    const log = rt.effectLog.prefix(snapshot.effectLogCursor);
    const chunks = [...new Set(snapshot.chunkHashes)].map(h => rt.chunkStore.get(h)).filter(c => c !== undefined && c !== null);
    const checkModule = module!;
    const offline = new EffectRouter(recorded!, null);
    const configs: ForkEdit[] = [];
    for (const strategy of [0, 1]) {
      for (const wf of [...new Set([...FORK_WORK_FACTOR_CHOICES, own.workFactor])].sort((x, y) => x - y)) configs.push({ strategy, workFactor: wf });
    }
    const options: ForkCoverage['options'] = [];
    for (const config of configs) {
      const store = new ChunkStore();
      await Promise.all(chunks.map(chunk => store.put(chunk)));
      const { runtime: base } = await Runtime.fromSnapshot({
        module: checkModule, router: offline, store, snapshot, log,
        strategy: own.strategy, workFactor: own.workFactor, branchId: 'coverage',
      });
      const branch = await base.fork(step, { ...config, branchId: 'coverage-b' });
      parkedMs += await yieldPoint();
      let needsLiveAtStep: number | null = null;
      try {
        // One step at a time, so an action waits for at most one step of the check.
        for (;;) {
          const record = await branch.advance();
          if (!record || record.done) break;
          parkedMs += await yieldPoint();
        }
      } catch {
        needsLiveAtStep = branch.step + 1;
      }
      options.push({ ...config, needsLiveAtStep });
    }
    // The check's own time, without the time it spent parked behind actions.
    return { step, options, checkMs: performance.now() - t - parkedMs };
  });

  const checkUninterrupted = (): Promise<UninterruptedCheck | null> => gate.background(async yieldPoint => {
    const t = performance.now();
    const rt = main;
    if (!rt || rt.status !== 'done' || imported || foreign || rt.runLabel().liveEffects > 0 || rt.liveEdits().some(e => e.branch === rt.branch)) return null;
    // Everything read from the main run is taken now, before the first yield: an action that runs while the check is parked cannot change it.
    const finalStep = rt.step;
    const mainHash = await rt.snapshotMemoryHash(finalStep);
    const checkModule = module!;
    const offline = new EffectRouter(recorded!, null);
    let parkedMs = 0;
    try {
      const again = await Runtime.create({ module: checkModule, router: offline, strategy: DEFAULT_STRATEGY, workFactor: rt.workFactor, branchId: 'verify' });
      for (;;) {
        const record = await again.advance();
        if (!record || record.done) break;
        parkedMs += await yieldPoint();
      }
      if (again.step !== finalStep) return null;
      const againHash = await again.snapshotMemoryHash(again.step);
      return { matches: againHash === mainHash, hash: mainHash.slice(0, 12), busyMs: performance.now() - t - parkedMs };
    } catch {
      return null; // the recording does not cover this run offline
    }
  });
  /** The byte length of the question the agent wrote at the end of `step` on this branch, or null when this session does not hold it. */
  const promptBytesAt = (rt: Runtime, step: number): number | null => {
    const asked = rt.stepRecords().filter(r => r.step === step).at(-1)?.requested?.prompt ?? (step === rt.step ? rt.pendingEffect?.prompt : undefined);
    return asked === undefined ? null : new TextEncoder().encode(asked).length;
  };
  /** Effect of B's edit, from snapshots and measured step records only. */
  const forkEffect = async (a: Runtime, b: Runtime, step: number): Promise<ForkEffect> => {
    const rt = requireMain();
    const finalStep = Math.min(a.step, b.step);
    const ca = a.configAt(a.step);
    const cb = b.configAt(b.step);
    const changes: ForkEffect['changes'] = [];
    if (ca.strategy !== cb.strategy) changes.push({ field: 'strategy', step, from: ca.strategy, to: cb.strategy });
    if (ca.workFactor !== cb.workFactor) changes.push({ field: 'work_factor', step, from: ca.workFactor, to: cb.workFactor });
    for (const e of b.liveEdits()) if (e.branch === b.branch) changes.push({ field: e.field, term: e.term, step: e.step, from: e.from, to: e.to });
    const aEdited = a.liveEdits().some(e => e.branch === a.branch);
    const aHash = await sha256Hex(a.snapshotMemory(a.step));
    const mainHash = rt.snapshot(a.step) ? await sha256Hex(rt.snapshotMemory(a.step)) : null;
    const answer = (r: Runtime, s: number) => r.stepRecords().filter(x => x.step === s).at(-1)?.consumed?.response ?? null;
    const steps: ForkEffect['steps'] = [];
    for (let s = step + 1; s <= finalStep; s++) {
      const topA = a.stateAt(s).topTerms.map(t => t.term);
      const topB = b.stateAt(s).topTerms.map(t => t.term);
      steps.push({ step: s, topA, topB, topDiffers: topA.join('\n') !== topB.join('\n'), answerDiffers: answer(a, s) !== answer(b, s) });
    }
    const last = steps.at(-1);
    const sa = a.snapshot(a.step)!;
    const sb = b.snapshot(b.step)!;
    let divergedChunks = 0;
    for (let i = 0; i < sa.chunkHashes.length; i++) if (sa.chunkHashes[i] !== sb.chunkHashes[i]) divergedChunks++;
    const compute = (r: Runtime) => r.stepRecords().filter(x => x.step > step).reduce((sum, x) => sum + x.computeMs, 0);
    return {
      forkStep: step,
      finalStep,
      changes,
      control: { aHash, mainHash, matches: mainHash === null ? null : aHash === mainHash, aEdited },
      stopped: { a: a.status, b: b.status, bError: b.error },
      steps,
      topDifferSteps: steps.filter(x => x.topDiffers).length,
      entered: last ? last.topB.filter(t => !last.topA.includes(t)) : [],
      left: last ? last.topA.filter(t => !last.topB.includes(t)) : [],
      firstAnswerDiffStep: steps.find(x => x.answerDiffers)?.step ?? null,
      divergedChunks,
      divergedBytes: divergedChunks * CHUNK_SIZE,
      computeMs: { a: compute(a), b: compute(b) },
    };
  };

  const state = (): AppState => {
    const rt = requireMain();
    return {
      moduleHash: hash,
      module: { sha256: hash, bytes: moduleBytes?.byteLength ?? 0, foreign },
      pendingModule: pendingView(),
      autosave: autosave.view(),
      liveEdit,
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
      raceBlocked: raceBlockedReason(),
      coverage,
      imported,
      store: { chunks: rt.chunkStore.size(), bytes: rt.chunkStore.byteSize() },
      branches: [view(rt, 'main'), ...branches.map(b => view(b, b.branch as BranchId))],
      transcript: transcript.slice(),
    };
  };

  const publish = (): AppState => {
    const snapshot = state();
    for (const listener of listeners) listener({ type: 'state', state: snapshot });
    return snapshot;
  };

  /** Run an action; note a failure in the transcript; publish state afterwards. */
  const act = <T>(action: () => Promise<T>): Promise<T> => gate.foreground(async () => {
    try {
      return await action();
    } catch (error) {
      note({ kind: 'error', name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      if (main) publish();
    }
  });

  const watch = (runtime: Runtime) => {
    const id = runtime.branch as BranchId;
    runtime.onEvent(event => {
      if (event.type === 'step') {
        const r = event.record;
        note({
          kind: 'step', branch: id, step: r.step, final: r.done, computeMs: r.computeMs, captureMs: r.capture.captureTimeMs,
          changedChunks: r.capture.dirtyChunkCount, changedBytes: r.capture.dirtyChunkCount * CHUNK_SIZE,
          effect: r.consumed ? { seq: r.consumed.seq, origin: r.consumed.origin, source: r.consumed.source } : null,
        });
      }
      // Only the main branch is autosaved: a completed step, or a live edit that re-captured it.
      if (id === 'main' && (event.type === 'step' || event.type === 'edit')) autosave.trigger();
      if (event.type === 'mode') note({ kind: 'mode', mode: event.change.mode, reason: event.change.fallbackReason ?? null });
      if (event.type === 'edit') {
        const e = event.edit;
        // The row is among the agent's top 10 when it ranks there under this branch's strategy, which is what the next question is made from.
        const inTopTen = ((): boolean | null => {
          try {
            return topTen(runtime.termsAt(e.step), runtime.configAt(e.step).strategy).some(t => t.slot === e.slot);
          } catch {
            return null;
          }
        })();
        note({ kind: 'edit', branch: id, step: e.step, term: e.term, field: e.field, from: e.from, to: e.to, changedChunks: e.changedChunks, captureMs: e.captureMs, inTopTen });
        if (id === 'main') coverageCache = new Map();
      }
      if (event.type === 'step' || event.type === 'status' || event.type === 'mode' || event.type === 'edit') publish();
    });
  };

  /** Make `set` the module the main run executes. */
  const activate = (set: ModuleSet, isForeign: boolean) => {
    module = set.module;
    hash = set.hash;
    moduleBytes = set.bytes;
    recorded = set.recorded;
    router = set.router;
    liveEdit = set.liveEdit;
    foreign = isForeign;
  };

  const pendingView = (): PendingModule | null =>
    pendingImport
      ? {
          token: pendingImport.token,
          moduleSha256: pendingImport.opened.moduleSha256,
          moduleBytes: pendingImport.opened.module.byteLength,
          memoryPages: pendingImport.opened.facts.memory.initial,
          step: pendingImport.opened.image.header.step,
          createdAt: pendingImport.opened.image.header.createdAt,
          imageBytes: pendingImport.opened.image.telemetry.imageBytes,
          source: pendingImport.source,
        }
      : null;

  /** Forget a module waiting for consent (loading another file, New run, Cancel, Discard, or its own failure). */
  const dropPending = (cancelled: boolean) => {
    if (!pendingImport) return;
    const { opened, release } = pendingImport;
    pendingImport = null;
    release();
    if (cancelled) note({ kind: 'module', action: 'cancelled', sha256: opened.moduleSha256, bytes: opened.module.byteLength });
  };

  const rejected = (error: unknown): never => {
    note({ kind: 'error', name: error instanceof Error ? error.name : 'Error', message: `Image rejected, nothing changed: ${error instanceof Error ? error.message : String(error)}` });
    if (main) publish();
    throw error;
  };

  /** Install an image of the bundled module as the main run. Everything was verified before this is called. */
  const commitLoadedImage = async (image: ImportedImage): Promise<ImportResult> => {
    const set = bundled!;
    const { runtime, restoreMs } = await Runtime.fromSnapshot({
      module: set.module, router: set.router, store: image.store, snapshot: image.snapshot, log: image.log,
      strategy: image.header.strategy, workFactor: image.header.workFactor, branchId: 'main',
    });
    dropPending(true);
    main?.pause();
    for (const b of branches) b.pause();
    activate(set, false);
    main = runtime;
    watch(main);
    branches = [];
    forkStep = null;
    crash = null;
    workFactor = image.header.workFactor;
    coverage = null;
    coverageCache = new Map();
    imported = { step: image.header.step, createdAt: image.header.createdAt, imageBytes: image.telemetry.imageBytes, restoreMs };
    note({ kind: 'import', step: image.header.step, imageBytes: image.telemetry.imageBytes, restoreMs });
    return { state: publish(), step: image.header.step, createdAt: image.header.createdAt, image: image.telemetry, restoreMs };
  };

  /**
   * Verify an image completely, then replace the main run with it. Used by a
   * dropped file and by Resume, so both go through the same checks. Nothing
   * changes if any check fails. Autosave is paused while it runs. For the
   * bundled module only (see openBytes for modules that come in the file).
   */
  const applyImage = async (bytes: Uint8Array): Promise<ImportResult> => {
    if (!module || !router || !bundled) throw new NotBootedError();
    const release = autosave.hold('import');
    try {
      let image: ImportedImage;
      try {
        image = await importImage(bytes, bundled.hash);
      } catch (error) {
        return rejected(error);
      }
      return await commitLoadedImage(image);
    } finally {
      release();
    }
  };

  /**
   * Open an image that may carry its own module. Same module as this page: installed as in
   * applyImage. Another module: held for consent (nothing is compiled or run) and the caller
   * is told. Autosave stays paused while a module waits.
   */
  const openBytes = async (bytes: Uint8Array, source: PendingModule['source']): Promise<{ kind: 'loaded'; result: ImportResult } | { kind: 'staged'; pending: PendingModule }> => {
    if (!module || !router || !bundled) throw new NotBootedError();
    const release = autosave.hold('import');
    try {
      let opened: OpenedImage;
      try {
        opened = await openImageFile(bytes, bundled.hash);
      } catch (error) {
        return rejected(error);
      }
      if (opened.kind === 'loaded') return { kind: 'loaded', result: await commitLoadedImage(opened.image) };
      dropPending(true); // a second file replaces the first
      pendingImport = { token: ++pendingSeq, opened, source, release: autosave.hold('consent') };
      note({ kind: 'module', action: 'found', sha256: opened.moduleSha256, bytes: opened.module.byteLength });
      publish();
      return { kind: 'staged', pending: pendingView()! };
    } finally {
      release();
    }
  };

  /** The routers of a module from a file: nothing recorded applies to it (the fixtures are for the bundled agent), Live as for the bundled one. */
  const foreignRouter = (): EffectRouter => {
    const r = new EffectRouter(RecordedExecutor.empty(), liveExecutor);
    if (liveExecutor && bundled && !bundled.router.liveAvailable) r.markLiveUnavailable(bundled.router.liveUnavailableReason ?? 'Live is unavailable');
    return r;
  };

  /** The user's consent: the first moment the module is compiled and instantiated. Nothing changes unless every step works. */
  const runForeignModule = async (token: number): Promise<ImportResult> => {
    const pending = pendingImport;
    if (!pending || pending.token !== token) throw new InvalidActionError('There is no module waiting for confirmation');
    const { opened } = pending;
    const image = opened.image;
    try {
      let compiled: WebAssembly.Module;
      try {
        compiled = await WebAssembly.compile(opened.module.slice().buffer);
      } catch (error) {
        throw new ModuleRejectedError('compile', `The module does not compile: ${error instanceof Error ? error.message : String(error)}`);
      }
      const set: ModuleSet = { module: compiled, hash: opened.moduleSha256, bytes: opened.module, recorded: RecordedExecutor.empty(), router: foreignRouter(), liveEdit };
      let restored: Awaited<ReturnType<typeof Runtime.fromSnapshot>>;
      try {
        restored = await Runtime.fromSnapshot({
          module: compiled, router: set.router, store: image.store, snapshot: image.snapshot, log: image.log,
          strategy: image.header.strategy, workFactor: image.header.workFactor, branchId: 'main',
        });
      } catch (error) {
        // A module that is not the agent (a missing export, a state layout it does not write) fails here as a GuestError.
        if (error instanceof Error && error.name === 'GuestError') {
          throw new ModuleRejectedError('state', `The module cannot run the saved state: ${error.message}`);
        }
        throw error;
      }
      const { runtime, restoreMs } = restored;
      try {
        runtime.stateAt(image.snapshot.step);
      } catch (error) {
        throw new ModuleRejectedError('state', `The module's state block does not parse after restoring the image: ${error instanceof Error ? error.message : String(error)}`);
      }
      // Only a module that restored and parses may be edited live, and only if its own state block proves the layout.
      set.liveEdit = await verifyTermLayout(compiled);
      dropPending(false);
      main?.pause();
      for (const b of branches) b.pause();
      activate(set, true);
      main = runtime;
      watch(main);
      branches = [];
      forkStep = null;
      crash = null;
      workFactor = image.header.workFactor;
      coverage = null;
      coverageCache = new Map();
      imported = { step: image.header.step, createdAt: image.header.createdAt, imageBytes: image.telemetry.imageBytes, restoreMs };
      note({ kind: 'module', action: 'confirmed', sha256: opened.moduleSha256, bytes: opened.module.byteLength });
      note({ kind: 'import', step: image.header.step, imageBytes: image.telemetry.imageBytes, restoreMs });
      if (pending.source === 'autosave') autosave.completeResume({ step: image.header.step, verifyMs: image.telemetry.timeMs, restoreMs });
      return { state: publish(), step: image.header.step, createdAt: image.header.createdAt, image: image.telemetry, restoreMs };
    } catch (error) {
      if (pending.source === 'autosave') autosave.failResume(error instanceof Error ? error.name : 'Error', error instanceof Error ? error.message : String(error));
      dropPending(false); // the consent is spent; the file has to be opened and confirmed again
      return rejected(error);
    }
  };

  return {
    async boot(options = {}) {
      if (!module) {
        const bytes = await loaders.loadModule();
        hash = await moduleHash(bytes);
        module = await WebAssembly.compile(bytes.slice().buffer);
        fixtureSet = await loaders.loadFixtures();
        recorded = fixtureSet ? await RecordedExecutor.fromFixtureSet(fixtureSet) : RecordedExecutor.empty();
        liveExecutor = loaders.liveFetch ? new LiveExecutor({ fetch: loaders.liveFetch, endpoint: loaders.liveEndpoint }) : null;
        const live = liveExecutor;
        router = new EffectRouter(recorded, live);
        liveEdit = await verifyTermLayout(module);
        moduleBytes = bytes;
        bundled = { module, hash, bytes, recorded, router, liveEdit };
        await autosave.start();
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
      dropPending(true);
      main?.pause();
      for (const b of branches) b.pause();
      activate(bundled!, false); // "New run" is always the bundled agent
      main = await Runtime.create({ module: module!, router: router!, strategy: DEFAULT_STRATEGY, workFactor, branchId: 'main' });
      watch(main);
      branches = [];
      forkStep = null;
      crash = null;
      imported = null;
      coverageCache = new Map();
      const info = fixtureInfo();
      coverage = info.entries > 0 && info.moduleMatches && info.workFactor !== workFactor ? await checkCoverage() : null;
      note({ kind: 'boot', workFactor, mode: router!.mode });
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
        note({ kind: 'crash', step });
        return state();
      });
    },
    race(repetitions) {
      // A race measures times: it waits for a running check to park, as every action does.
      return gate.foreground(async () => {
        const rt = requireMain();
        if (!crash) throw new InvalidActionError('Crash the run first');
        const blocked = raceBlockedReason();
        if (blocked) throw new InvalidActionError(blocked);
        const result = await runRace(rt, {
          step: crash.step,
          repetitions,
          onProgress: (done, total) => {
            for (const listener of listeners) listener({ type: 'progress', task: 'race', done, total });
          },
        });
        note({
          kind: 'race', step: result.step, repetitions: result.repetitions,
          medians: Object.fromEntries(result.summaries.map(s => [s.strategy, s.medianMs])),
          hashFailures: result.summaries.reduce((n, s) => n + s.hashFailed, 0),
        });
        publish();
        return result;
      });
    },
    resumeFromSnapshot() {
      return act(async () => {
        const rt = requireMain();
        if (!crash) throw new InvalidActionError('Nothing to resume: the run has not crashed');
        const release = autosave.hold('restore');
        try {
          const t = performance.now();
          const telemetry = await rt.restore(crash.step, { fresh: true });
          note({ kind: 'restore', step: rt.step, restoreMs: performance.now() - t });
          crash = null;
          return { state: state(), telemetry };
        } finally {
          release();
        }
      });
    },
    fork(step = DEFAULT_FORK_STEP, edit = {}) {
      return act(async () => {
        const rt = requireMain();
        if (!rt.snapshot(step)) throw new InvalidActionError(noSnapshotMessage(step, 'fork'));
        const a = rt.configAt(step);
        const b: ForkEdit = { strategy: edit.strategy ?? (a.strategy === 0 ? 1 : 0), workFactor: edit.workFactor ?? a.workFactor };
        if (b.strategy !== 0 && b.strategy !== 1) throw new InvalidActionError('Strategy must be 0 or 1');
        if (!Number.isInteger(b.workFactor) || b.workFactor < 1 || b.workFactor > 100_000) {
          throw new InvalidActionError('Work factor must be an integer between 1 and 100000');
        }
        for (const branch of branches) branch.pause();
        const [forkA, forkB] = await Promise.all([
          rt.fork(step, { strategy: a.strategy, workFactor: a.workFactor, branchId: 'fork-a' }),
          rt.fork(step, { ...b, branchId: 'fork-b' }),
        ]);
        branches = [forkA, forkB];
        branches.forEach(watch);
        forkStep = step;
        note({ kind: 'fork', step, strategies: [a.strategy, b.strategy], workFactors: [a.workFactor, b.workFactor] });
        return state();
      });
    },
    forkCoverage(step) {
      let cached = coverageCache.get(step);
      if (!cached) {
        cached = checkForkCoverage(step);
        coverageCache.set(step, cached);
        cached.catch(() => coverageCache.delete(step));
      }
      return cached;
    },
    verifyUninterrupted() {
      return checkUninterrupted();
    },
    async forkSummary() {
      if (branches.length !== 2 || forkStep === null) throw new InvalidActionError('Fork first');
      const [left, right] = branches;
      const a = left.snapshot(left.step)!;
      const b = right.snapshot(right.step)!;
      let diverged = 0;
      for (let i = 0; i < a.chunkHashes.length; i++) if (a.chunkHashes[i] !== b.chunkHashes[i]) diverged++;
      return {
        step: forkStep,
        chunkCount: a.chunkHashes.length,
        chunkSize: CHUNK_SIZE,
        shared: a.chunkHashes.length - diverged,
        diverged,
        effect: STOPPED.has(left.status) && STOPPED.has(right.status) ? await forkEffect(left, right, forkStep) : null,
        branches: branches.map(rt => ({
          id: rt.branch as BranchId,
          strategy: rt.strategy,
          workFactor: rt.workFactor,
          step: rt.step,
          state: rt.stateAt(rt.step),
          answers: rt.effectLog.toArray().filter(e => e.seq >= rt.snapshot(forkStep!)!.effectLogCursor).map(e => ({ seq: e.seq, response: e.response, origin: e.origin })),
        })),
      };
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
        // A blocked branch (e.g. needing Live) does not hold the other back; it
        // is retried only when no branch can step (Run again, e.g. after Live on).
        const ready = branches.filter(b => b.status === 'ready' || b.status === 'running');
        const active = ready.length > 0 ? ready : branches.filter(b => b.status === 'blocked');
        const results = await Promise.allSettled(active.map(b => b.advance()));
        const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (failures.length === results.length && failures.length > 0) throw failures[0].reason;
        for (const f of failures) {
          const error = f.reason instanceof Error ? f.reason : new Error(String(f.reason));
          note({ kind: 'error', name: error.name, message: error.message });
        }
        return state();
      });
    },
    async searchTerm(branch, word) {
      const rt = runtimeFor(branch);
      if (!liveEdit.available) throw new InvalidActionError(`The memory search is unavailable: ${liveEdit.reason}`);
      const wanted = word.trim().toLowerCase();
      if (!/^[a-z]{1,31}$/.test(wanted)) throw new InvalidActionError('Search for one word of 1 to 31 lowercase letters');
      const snapshots = rt.snapshotSteps().map(step => ({ step, terms: rt.termsAt(step), strategy: rt.configAt(step).strategy }));
      return searchTerm(wanted, snapshots, rt.liveEdits());
    },
    async inspect(branch, step) {
      const rt = runtimeFor(branch);
      const config = rt.configAt(step);
      const live = liveEdit.available && step === rt.step && (rt.status === 'ready' || rt.status === 'blocked' || rt.status === 'running');
      const running = { strategy: rt.strategy, workFactor: rt.workFactor };
      const liveConfig = live && (running.strategy !== config.strategy || running.workFactor !== config.workFactor) ? running : null;
      return {
        branch, step, state: rt.stateAt(step), config, record: rt.stepRecords().filter(r => r.step === step).at(-1) ?? null,
        terms: liveEdit.available ? topTen(rt.termsAt(step), (liveConfig ?? config).strategy) : null,
        live,
        liveConfig,
      };
    },
    async editTerm(branch, slot, patch) {
      const rt = runtimeFor(branch);
      if (!liveEdit.available) throw new InvalidActionError(`Live editing is unavailable: ${liveEdit.reason}`);
      if (patch.name === undefined && patch.score === undefined) throw new InvalidActionError('Nothing to change');
      const terms = rt.termsAt(rt.step);
      const target = terms.find(t => t.slot === slot);
      if (!target) throw new InvalidActionError(`No term in slot ${slot} at step ${rt.step}`);
      if (patch.name !== undefined) {
        if (!TERM_PATTERN.test(patch.name)) throw new InvalidActionError('A term is 3 to 31 lowercase letters a-z, as the agent stores them');
        if (patch.name !== target.term && terms.some(t => t.term === patch.name)) {
          throw new InvalidActionError(`"${patch.name}" is already a term in this memory; pick a word the agent has not seen`);
        }
      }
      if (patch.score !== undefined && (!Number.isInteger(patch.score) || patch.score < 0 || patch.score > SCORE_MAX)) {
        throw new InvalidActionError(`Score must be an integer from 0 to ${SCORE_MAX}`);
      }
      try {
        await rt.editTerm(slot, patch);
      } catch (error) {
        if (error instanceof Error && error.name === 'GuestError') throw new InvalidActionError(error.message);
        throw error;
      }
      return publish();
    },
    async readChunk(branch, step, index) {
      const rt = runtimeFor(branch);
      const snapshot = rt.snapshot(step);
      if (!snapshot) throw new InvalidActionError(`No snapshot for step ${step} on ${branch}`);
      if (!Number.isInteger(index) || index < 0 || index >= snapshot.chunkHashes.length) {
        throw new InvalidActionError(`Chunk index ${index} is outside this snapshot`);
      }
      const bytes = rt.chunkStore.get(snapshot.chunkHashes[index]);
      // All-zero chunks are implicit in the store; return the exact snapshot bytes either way.
      return bytes ? bytes.slice() : new Uint8Array(CHUNK_SIZE);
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
      const previous = rt.snapshot(step - 1) !== undefined;
      const filled: number[] = [];
      for (let i = 0; i < snapshot.chunkHashes.length; i++) if (rt.chunkStore.get(snapshot.chunkHashes[i])) filled.push(i);
      // Without an earlier step there is nothing to compare: rt.changedChunks would answer "every chunk" for the first one.
      const edited = [...new Set(rt.liveEdits().filter(e => e.step === step).flatMap(e => e.chunks))].sort((x, y) => x - y);
      const blocks = rt.blockRegions();
      const layout: MemoryLayout = {
        state: { offset: blocks.state.ptr, bytes: blocks.state.cap },
        config: { offset: blocks.config.ptr, bytes: blocks.config.cap },
        io: { offset: blocks.io.ptr, bytes: blocks.io.cap, promptBytes: promptBytesAt(rt, step) },
        termTable: liveEdit.available ? { offset: TERM_TABLE.offset, rowBytes: TERM_TABLE.entrySize, rows: TERM_TABLE.slots } : null,
      };
      const editedBytes = liveEdit.available
        ? [...new Set(rt.liveEdits().filter(e => e.step === step).map(e => TERM_TABLE.offset + e.slot * TERM_TABLE.entrySize + (e.field === 'name' ? TERM_TABLE.field.text : TERM_TABLE.field.score)))].sort((x, y) => x - y)
        : [];
      return { chunkCount: snapshot.chunkHashes.length, layout, branch, step, changed: previous ? rt.changedChunks(step) : [], previous, filled, edited, editedBytes, comparison };
    },
    async memoryHash(branch) {
      return runtimeFor(branch).memoryHash();
    },
    async exportImage(branch, step) {
      const rt = runtimeFor(branch);
      const snapshot = rt.snapshot(step);
      if (!snapshot) throw new InvalidActionError(`No snapshot for step ${step} on ${branch}`);
      const { bytes, telemetry } = await exportImage({
        store: rt.chunkStore, snapshot, log: rt.effectLog, moduleSha256: hash, strategy: rt.strategy, workFactor: rt.workFactor,
        module: moduleBytes ?? undefined, // a saved image carries its module (format version 2)
      });
      note({ kind: 'export', branch, step, imageBytes: telemetry.imageBytes, timeMs: telemetry.timeMs });
      publish();
      return { bytes, telemetry, step, fileName: `chronoimage-${branch}-step${step}${IMAGE_EXTENSION}` };
    },
    async importImage(bytes) {
      return applyImage(bytes);
    },
    async openImage(bytes) {
      const opened = await openBytes(bytes, 'file');
      return opened.kind === 'loaded' ? { kind: 'resumed', result: opened.result } : { kind: 'needs-consent', pending: opened.pending };
    },
    async confirmForeignModule(token) {
      const release = autosave.hold('import');
      try {
        return await runForeignModule(token);
      } finally {
        release();
      }
    },
    async cancelForeignModule() {
      dropPending(true);
      return main ? publish() : state();
    },
    async resumeAutosave() {
      if (!module || !router) throw new NotBootedError();
      if (autosave.view().status.kind !== 'pending') throw new InvalidActionError('There is no saved state waiting to be resumed');
      await autosave.resume(async record => {
        const opened = await openBytes(record.image, 'autosave');
        if (opened.kind === 'staged') return { deferred: true };
        return { step: opened.result.step, verifyMs: opened.result.image.timeMs, restoreMs: opened.result.restoreMs };
      });
      return publish();
    },
    async clearAutosave() {
      if (pendingImport?.source === 'autosave') dropPending(true); // its saved state is being discarded
      await autosave.clear();
      return main ? publish() : state();
    },
    async subscribe(listener) {
      listeners.add(listener);
    },
  };
}
