/**
 * A module that comes inside a file (spec 2, Phase B, Requirements 20 to 22), through the real
 * runtime API. Real agent.wasm, real snapshots, real fixtures. The "foreign" module is the frozen
 * one with a custom section appended: the same code under another SHA-256, which is the only way
 * to get a second working guest without a second Rust build. Hostile or broken modules are built
 * byte by byte (wasmBuilder.ts).
 *
 * Live runs use a fake proxy. TEST DATA ONLY: it replays the answers recorded in the fixtures, in
 * order, so a run finished through it can be compared with an uninterrupted Recorded run. It says
 * nothing about LLM behaviour.
 */
import { readFile } from 'node:fs/promises';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../engine/chunk.js';
import { createRuntimeApi, verifyTermLayout, type AppState, type Loaders } from './api.js';
import { MemoryStore, type AutosaveRecord } from './autosave.js';
import { DEFAULT_WORK_FACTOR } from './defaults.js';
import { EffectRouter, RecordedExecutor, type FixtureSet } from './effects.js';
import { Engine } from '../engine/engine.js';
import { ChunkStore } from '../engine/chunk.js';
import { EffectLog } from './effects.js';
import { Guest } from './guest.js';
import { exportImage, ModuleMismatchError, openImage } from './image.js';
import { ModuleRejectedError } from './moduleInspect.js';
import { Runtime } from './runtime.js';
import { buildModule, loopsForever, replaceFunctionBody, returnsConstant, withCustomSection } from './wasmBuilder.js';
import { inspectModule } from './moduleInspect.js';

type Api = ReturnType<typeof createRuntimeApi>;

let wasm: Uint8Array;
let frozenHash: string;
let fixtures: FixtureSet;
let foreign: Uint8Array;
let foreignHash: string;
/** An image of the foreign module after 7 of 13 steps, its memory hash at that step, and the final hash of an uninterrupted run. */
let image7: Uint8Array;
let hash7: string;
/** The effect position the image stopped at (where a Live replay must start). */
let cursor7: number;
let finalHash: string;
/** An image whose module passes the static inspection but whose guest does not work (every function is an empty stub). */
let stubImage: Uint8Array;
/** An image whose module is the real agent code, but whose saved memory is a fresh instance that never ran init: no state block to parse. */
let blankImage: Uint8Array;
/** An image of the real agent code whose `state_cap` says the state block is 16 bytes: everything restores, and only the state block cannot be read. */
let shortStateImage: Uint8Array;

const loaders = (module: Uint8Array, overrides: Partial<Loaders> = {}): Loaders => ({
  loadModule: async () => module,
  loadFixtures: async () => fixtures,
  liveFetch: null,
  ...overrides,
});

/** Replays the recorded answers in order from `startSeq`; any other prompt is refused the way the real proxy refuses it. */
function replayProxy(startSeq: number): typeof fetch {
  let seq = startSeq;
  return (async (_url: unknown, init?: RequestInit) => {
    const { prompt } = JSON.parse(String(init?.body)) as { prompt: string };
    const entry = fixtures.entries.find(e => e.seq === seq && e.prompt === prompt);
    if (!entry) return new Response(JSON.stringify({ error: { code: 'prompt_not_allowed', message: 'not an agent prompt' } }), { status: 400 });
    seq++;
    return new Response(JSON.stringify({
      text: entry.response, model: entry.model, provider: entry.provider ?? null, finishReason: entry.finishReason ?? null,
      usage: entry.usage ?? null, cost: entry.cost ?? null, reasoningTokens: entry.reasoningTokens ?? null,
    }), { status: 200 });
  }) as typeof fetch;
}
const refusingProxy = (() =>
  new Response(JSON.stringify({ error: { code: 'prompt_not_allowed', message: 'refused' } }), { status: 400 })) as unknown as typeof fetch;

async function settled(api: Api): Promise<void> {
  let idle = 0;
  for (let i = 0; i < 400; i++) {
    const { autosave } = await api.getState();
    idle = autosave.saving || autosave.scheduled ? 0 : idle + 1;
    if (idle >= 2) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('autosave did not settle');
}

/** A page that bundles the frozen agent, booted. */
async function page(overrides: Partial<Loaders> = {}): Promise<Api> {
  const api = createRuntimeApi(loaders(wasm, overrides));
  await api.boot();
  return api;
}
async function openForeign(api: Api, bytes: Uint8Array = image7) {
  const opened = await api.openImage(bytes);
  if (opened.kind !== 'needs-consent') throw new Error('expected needs-consent');
  return opened.pending;
}
const transcriptKinds = (state: AppState) => state.transcript.map(t => (t.kind === 'module' ? `module:${t.action}` : t.kind));

beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  frozenHash = await sha256Hex(wasm);
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
  foreign = withCustomSection(wasm);
  foreignHash = await sha256Hex(foreign);

  // The "other page": it bundles the foreign module, runs 7 steps, saves an image, and finishes.
  const exporter = createRuntimeApi(loaders(foreign));
  await exporter.boot();
  for (let i = 0; i < 7; i++) await exporter.advance();
  hash7 = await exporter.memoryHash('main');
  cursor7 = (await exporter.getState()).branches[0].effectCursor;
  image7 = (await exporter.exportImage('main', 7)).bytes;
  await exporter.run();
  finalHash = await exporter.memoryHash('main');

  // A stub module under the real guest's memory: it passes the static checks and cannot run the agent.
  const stub = buildModule();
  const run = await Runtime.create({
    module: await WebAssembly.compile(wasm.slice().buffer),
    router: new EffectRouter(await RecordedExecutor.fromFixtureSet(fixtures), null),
    workFactor: DEFAULT_WORK_FACTOR,
  });
  for (let i = 0; i < 3; i++) await run.advance();
  stubImage = (await exportImage({
    store: run.chunkStore, snapshot: run.snapshot(3)!, log: run.effectLog, moduleSha256: await sha256Hex(stub),
    strategy: 0, workFactor: DEFAULT_WORK_FACTOR, module: stub,
  })).bytes;

  const guest = await Guest.instantiate(await WebAssembly.compile(foreign.slice().buffer));
  const store = new ChunkStore();
  const engine = new Engine(store);
  engine.markSafepoint();
  const { snapshot } = await engine.capture(guest.bytes(), 3, 0);
  blankImage = (await exportImage({
    store, snapshot, log: new EffectLog(), moduleSha256: foreignHash, strategy: 0, workFactor: DEFAULT_WORK_FACTOR, module: foreign,
  })).bytes;

  // The real agent with one function changed. Restoring needs nothing from state_cap, so only the explicit state check can notice.
  const shortState = replaceFunctionBody(wasm, 'state_cap', returnsConstant(16));
  shortStateImage = (await exportImage({
    store: run.chunkStore, snapshot: run.snapshot(3)!, log: run.effectLog, moduleSha256: await sha256Hex(shortState),
    strategy: 0, workFactor: DEFAULT_WORK_FACTOR, module: shortState,
  })).bytes;
}, 120_000);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('opening an image that carries another module', () => {
  it('importImage stays strict: the foreign image is a ModuleMismatch even though it embeds its module, and nothing changes', async () => {
    const api = await page();
    await api.advance();
    await api.advance();
    const before = await api.memoryHash('main');
    await expect(api.importImage(image7)).rejects.toBeInstanceOf(ModuleMismatchError);
    const state = await api.getState();
    expect(state.pendingModule).toBeNull();
    expect(state.module).toMatchObject({ sha256: frozenHash, foreign: false });
    expect(state.branches[0].step).toBe(2);
    expect(await api.memoryHash('main')).toBe(before);
  }, 60_000);

  it('openImage holds the module for consent and compiles or instantiates nothing; the running agent is untouched', async () => {
    const api = await page();
    await api.advance();
    await api.advance();
    const before = await api.memoryHash('main');
    const compile = vi.spyOn(WebAssembly, 'compile');
    const instantiate = vi.spyOn(WebAssembly, 'instantiate');
    const pending = await openForeign(api);
    expect(compile).not.toHaveBeenCalled();
    expect(instantiate).not.toHaveBeenCalled();
    expect(pending).toMatchObject({ moduleSha256: foreignHash, moduleBytes: foreign.byteLength, memoryPages: 128, step: 7, source: 'file' });
    const state = await api.getState();
    expect(state.pendingModule).toEqual(pending);
    expect(state.module).toMatchObject({ sha256: frozenHash, bytes: wasm.byteLength, foreign: false });
    expect(state.branches[0].step).toBe(2);
    expect(await api.memoryHash('main')).toBe(before);
    expect(state.autosave.pausedBy).toBe('consent');
    expect(transcriptKinds(state).at(-1)).toBe('module:found');
  }, 60_000);

  it('Cancel changes nothing and lets autosave work again', async () => {
    const api = await page();
    await api.advance();
    const before = await api.memoryHash('main');
    await openForeign(api);
    const state = await api.cancelForeignModule();
    expect(state.pendingModule).toBeNull();
    expect(state.module).toMatchObject({ sha256: frozenHash, foreign: false });
    expect(state.branches[0].step).toBe(1);
    expect(await api.memoryHash('main')).toBe(before);
    expect(state.autosave.pausedBy).toBeNull();
    expect(transcriptKinds(state).slice(-2)).toEqual(['module:found', 'module:cancelled']);
  }, 60_000);

  it('Confirm runs the image: the module in force is the foreign one, at step 7, with exactly the memory that was saved', async () => {
    const api = await page();
    const pending = await openForeign(api);
    const compile = vi.spyOn(WebAssembly, 'compile');
    const result = await api.confirmForeignModule(pending.token);
    expect(compile).toHaveBeenCalledTimes(1); // the first moment anything is compiled
    expect(result.step).toBe(7);
    expect(result.state.pendingModule).toBeNull();
    expect(result.state.module).toEqual({ sha256: foreignHash, bytes: foreign.byteLength, foreign: true });
    expect(result.state.moduleHash).toBe(foreignHash);
    expect(result.state.branches[0].step).toBe(7);
    expect(await api.memoryHash('main')).toBe(hash7);
    expect(transcriptKinds(result.state).slice(-3)).toEqual(['module:found', 'module:confirmed', 'import']);
    expect((await api.getState()).autosave.pausedBy).toBeNull(); // result.state was published while the import still held autosave
  }, 60_000);

  it('a confirmation for a module that is not the pending one is refused and the pending module stays', async () => {
    const api = await page();
    const pending = await openForeign(api);
    await expect(api.confirmForeignModule(pending.token + 1)).rejects.toMatchObject({ name: 'InvalidAction' });
    expect((await api.getState()).pendingModule).toEqual(pending);
    await expect(createRuntimeApi(loaders(wasm)).confirmForeignModule(1)).rejects.toBeDefined(); // not even booted
  }, 60_000);

  it('a module that passes the inspection but does not run the agent leaves the run intact and spends the consent', async () => {
    const api = await page();
    await api.advance();
    await api.advance();
    const before = await api.memoryHash('main');
    const pending = await openForeign(api, stubImage);
    const error = await api.confirmForeignModule(pending.token).catch(e => e);
    expect(error).toBeInstanceOf(Error);
    const state = await api.getState();
    expect(state.pendingModule).toBeNull(); // opened and confirmed again if the user wants another try
    expect(state.module).toMatchObject({ sha256: frozenHash, foreign: false });
    expect(state.branches[0].step).toBe(2);
    expect(await api.memoryHash('main')).toBe(before);
    expect(state.autosave.pausedBy).toBeNull();
    expect(state.transcript.at(-1)).toMatchObject({ kind: 'error' });
    // and the page still works
    expect((await api.advance()).branches[0].step).toBe(3);
  }, 60_000);

  it('a module that restores fine but whose state block cannot be read is rejected by the explicit state check, not by anything earlier', async () => {
    // The module is a valid agent in every other way: it passes the static inspection, compiles, instantiates, and restores.
    const shortState = replaceFunctionBody(wasm, 'state_cap', returnsConstant(16));
    expect(() => inspectModule(shortState)).not.toThrow();
    expect(WebAssembly.validate(shortState.slice().buffer)).toBe(true);
    const guest = await Guest.instantiate(await WebAssembly.compile(shortState.slice().buffer));
    expect(guest.stateRegion().cap).toBe(16);

    const api = await page();
    await api.advance();
    const before = await api.memoryHash('main');
    const pending = await openForeign(api, shortStateImage);
    const error = await api.confirmForeignModule(pending.token).catch(e => e);
    expect(error).toBeInstanceOf(ModuleRejectedError);
    expect((error as ModuleRejectedError).check).toBe('state');
    expect((error as ModuleRejectedError).message).toContain('state block does not parse after restoring the image');
    const state = await api.getState();
    expect(state.module).toMatchObject({ sha256: frozenHash, foreign: false });
    expect(state.pendingModule).toBeNull();
    expect(state.branches[0].step).toBe(1);
    expect(await api.memoryHash('main')).toBe(before);
  }, 60_000);
  it('the test patcher changes one function and nothing else: a never-returning step still passes the static inspection and validates', () => {
    const hostile = replaceFunctionBody(wasm, 'step', loopsForever);
    expect(WebAssembly.validate(hostile.slice().buffer)).toBe(true);
    expect(inspectModule(hostile).exports).toEqual(inspectModule(wasm).exports);
    expect(inspectModule(hostile).memory).toEqual(inspectModule(wasm).memory);
    expect(hostile.byteLength).toBeLessThan(wasm.byteLength); // the body of step is replaced by 8 bytes
    // the header and the first sections (types, functions, memory, exports) are byte for byte the same
    expect(Array.from(hostile.subarray(0, 64))).toEqual(Array.from(wasm.subarray(0, 64)));
  });
  it('a guest that cannot be built over the saved memory, and a saved memory with no state block to parse, are both ModuleRejected "state"', async () => {
    const api = await page();
    for (const image of [stubImage, blankImage]) {
      const pending = await openForeign(api, image);
      const error = await api.confirmForeignModule(pending.token).catch(e => e);
      expect(error).toBeInstanceOf(ModuleRejectedError);
      expect((error as ModuleRejectedError).check).toBe('state');
      const state = await api.getState();
      expect(state.module).toMatchObject({ sha256: frozenHash, foreign: false });
      expect(state.pendingModule).toBeNull();
    }
  }, 60_000);
});

describe('running a module from a file', () => {
  it('never uses the recorded fixtures: the same prompts are recorded, and still Recorded mode stops with LiveRequired', async () => {
    const api = await page();
    const pending = await openForeign(api);
    const { state } = await api.confirmForeignModule(pending.token);
    expect(state.fixtures.moduleMatches).toBe(false);
    expect(state.recordedLimitation).toBe('Recorded responses are not used for a module loaded from an image. Turn Live on to run it.');
    await expect(api.run()).rejects.toMatchObject({ name: 'LiveRequired' });
    const stopped = await api.getState();
    expect(stopped.branches[0].status).toBe('blocked');
    expect(stopped.branches[0].step).toBeGreaterThanOrEqual(7);
    expect(stopped.branches[0].step).toBeLessThan(13);
  }, 60_000);

  it('the recordings are refused even when the module from the file IS the one they were recorded for, and the page says so', async () => {
    // The page bundles the variant; the image is of the frozen agent, whose hash equals the fixtures' moduleSha256.
    const frozenPage = await page();
    for (let i = 0; i < 3; i++) await frozenPage.advance();
    const image = (await frozenPage.exportImage('main', 3)).bytes;
    const api = await page({ loadModule: async () => foreign });
    const pending = await openForeign(api, image);
    expect(pending.moduleSha256).toBe(frozenHash);
    expect(fixtures.moduleSha256).toBe(frozenHash);
    const { state } = await api.confirmForeignModule(pending.token);
    expect(state.fixtures.moduleMatches).toBe(false);
    expect(state.recordedLimitation).toBe('Recorded responses are not used for a module loaded from an image. Turn Live on to run it.');
    await expect(api.run()).rejects.toMatchObject({ name: 'LiveRequired' });
    // "New run" is the bundled (variant) agent again; its own recordings do not match either, and the page says that instead.
    expect((await api.boot()).recordedLimitation).toContain('different agent module');
  }, 60_000);
  it('with Live on it finishes with the same final memory hash as an uninterrupted run of the same module', async () => {
    // Live is a fake proxy that replays the recorded answers from the effect position the image stopped at.
    const api = await page({ liveFetch: replayProxy(cursor7) });
    const pending = await openForeign(api);
    expect((await api.confirmForeignModule(pending.token)).state.branches[0].effectCursor).toBe(cursor7);
    await api.setLive(true);
    const done = await api.run();
    expect(done.branches[0].status).toBe('done');
    // The log still carries the recorded answers the image was saved with; every answer after it came through Live.
    expect(done.branches[0].run.liveEffects).toBeGreaterThan(0);
    expect(await api.memoryHash('main')).toBe(finalHash);
  }, 120_000);

  it('a proxy refusal (prompt_not_allowed) stops the step with its own error and leaves Live on', async () => {
    const api = await page({ liveFetch: refusingProxy });
    const pending = await openForeign(api);
    await api.confirmForeignModule(pending.token);
    await api.setLive(true);
    await expect(api.run()).rejects.toMatchObject({ name: 'PromptNotAllowed' });
    const state = await api.getState();
    expect(state.mode).toBe('live');
    expect(state.liveAvailable).toBe(true);
    expect(state.fallbackReason).toBeNull();
    // "New run" is the bundled agent again, and Live is still there for it.
    const fresh = await api.boot();
    expect(fresh.module).toMatchObject({ sha256: frozenHash, foreign: false });
    expect(fresh.liveAvailable).toBe(true);
  }, 60_000);

  it('"New run" returns to the bundled agent and drops a module that was waiting', async () => {
    const api = await page();
    await openForeign(api);
    const afterWaiting = await api.boot();
    expect(afterWaiting.pendingModule).toBeNull();
    expect(afterWaiting.module.foreign).toBe(false);
    expect(transcriptKinds(afterWaiting)).toContain('module:cancelled');

    const pending = await openForeign(api);
    await api.confirmForeignModule(pending.token);
    expect((await api.getState()).module.foreign).toBe(true);
    const fresh = await api.boot();
    expect(fresh.module).toMatchObject({ sha256: frozenHash, bytes: wasm.byteLength, foreign: false });
    expect(fresh.moduleHash).toBe(frozenHash);
    expect(fresh.branches[0].step).toBe(0);
    expect(fresh.recordedLimitation).toBeNull(); // the fixtures apply to the bundled agent again
  }, 60_000);

  it('live editing is allowed only when the module proves its own term layout', async () => {
    expect(await verifyTermLayout(await WebAssembly.compile(wasm.slice().buffer))).toEqual({ available: true, reason: null });
    // Same code under another hash: proven by its own state block, not by a hash on a list.
    expect(await verifyTermLayout(await WebAssembly.compile(foreign.slice().buffer))).toEqual({ available: true, reason: null });
    const broken = await verifyTermLayout(await WebAssembly.compile(buildModule().slice().buffer));
    expect(broken.available).toBe(false);
    expect(broken.reason).toContain('layout check failed');

    const api = await page();
    const pending = await openForeign(api);
    const { state } = await api.confirmForeignModule(pending.token);
    expect(state.liveEdit).toEqual({ available: true, reason: null });
  }, 60_000);
});

describe('autosave with a module from a file', () => {
  /** A page that confirmed the foreign module, took one step, and saved. Returns the saved record. */
  async function foreignRecord(): Promise<AutosaveRecord> {
    const store = new MemoryStore();
    const api = await page({ autosave: store, liveFetch: replayProxy(cursor7) });
    const pending = await openForeign(api);
    await api.confirmForeignModule(pending.token);
    await api.setLive(true);
    await api.advance(); // a completed step is what triggers a save
    await settled(api);
    const record = store.written.at(-1);
    if (!record) throw new Error('nothing was autosaved');
    return record;
  }

  it('saves the module with the run, and the saved record carries that module', async () => {
    const record = await foreignRecord();
    expect(record.meta.moduleSha256).toBe(foreignHash);
    const opened = await openImage(record.image, frozenHash);
    expect(opened.kind).toBe('foreign');
    if (opened.kind === 'foreign') expect(opened.module).toEqual(foreign);
  }, 60_000);

  it('a run of the bundled agent is saved without the module (the page already has it)', async () => {
    const store = new MemoryStore();
    const api = await page({ autosave: store });
    await api.advance();
    await settled(api);
    const record = store.written.at(-1)!;
    expect(record.meta.moduleSha256).toBe(frozenHash);
    const opened = await openImage(record.image, frozenHash);
    expect(opened.kind).toBe('loaded');
    if (opened.kind === 'loaded') expect(opened.image.embeddedModule).toBeNull();
  }, 60_000);

  it('Resume of a foreign run waits for consent, changes nothing until then, and finishes when the user confirms', async () => {
    const record = await foreignRecord();
    const store = new MemoryStore();
    await store.write(record);
    const api = await page({ autosave: store });
    const before = await api.memoryHash('main');

    const waiting = await api.resumeAutosave();
    expect(waiting.pendingModule).toMatchObject({ moduleSha256: foreignHash, source: 'autosave' });
    expect(waiting.module.foreign).toBe(false);
    expect(waiting.autosave.resumed).toBeNull();
    expect(waiting.autosave.pausedBy).not.toBeNull(); // the pending-save notice and the consent both hold it
    expect(await api.memoryHash('main')).toBe(before);

    const done = await api.confirmForeignModule(waiting.pendingModule!.token);
    expect(done.state.module).toMatchObject({ sha256: foreignHash, foreign: true });
    expect(done.state.autosave.resumed).toMatchObject({ step: record.meta.step });
    expect(done.state.autosave.status.kind).not.toBe('pending');
  }, 60_000);

  it('Discard of a saved foreign run that is waiting for consent drops the consent too', async () => {
    const record = await foreignRecord();
    const store = new MemoryStore();
    await store.write(record);
    const api = await page({ autosave: store });
    const waiting = await api.resumeAutosave();
    expect(waiting.pendingModule).not.toBeNull();
    const cleared = await api.clearAutosave();
    expect(cleared.pendingModule).toBeNull();
    expect(cleared.autosave.hasSlot).toBe(false);
    expect(cleared.module.foreign).toBe(false);
  }, 60_000);

  it('a failed confirmation of a saved foreign run is shown as a failed Resume, not left pending', async () => {
    const stubRecord = await foreignRecord();
    const store = new MemoryStore();
    await store.write({ ...stubRecord, image: stubImage, meta: { ...stubRecord.meta, imageBytes: stubImage.byteLength, moduleSha256: await sha256Hex(buildModule()) } });
    const api = await page({ autosave: store });
    const waiting = await api.resumeAutosave();
    await expect(api.confirmForeignModule(waiting.pendingModule!.token)).rejects.toBeInstanceOf(ModuleRejectedError);
    const state = await api.getState();
    expect(state.pendingModule).toBeNull();
    expect(state.module.foreign).toBe(false);
    expect(state.autosave.status.kind).toBe('corrupt');
  }, 60_000);
});
