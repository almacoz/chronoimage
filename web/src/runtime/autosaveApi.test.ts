/**
 * Autosave through the real runtime API: real agent.wasm, real fixtures, real
 * images, an in-memory Store. (The IndexedDB store is exercised by check:ui.)
 */
import { readFile } from 'node:fs/promises';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRuntimeApi, type Loaders } from './api.js';
import { MemoryStore, AutosaveQuotaError, type AutosaveRecord } from './autosave.js';
import { DEFAULT_FORK_STEP } from './defaults.js';
import type { FixtureSet } from './effects.js';

let wasm: Uint8Array;
let fixtures: FixtureSet;

beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
});

function loaders(store: MemoryStore | undefined, overrides: Partial<Loaders> = {}): Loaders {
  return { loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null, autosave: store, ...overrides };
}

/**
 * The API has no handle on the controller, so wait for it through its published
 * view: a save is either waiting for the quiet period (scheduled) or running (saving).
 * Two consecutive idle readings, so a save armed between them is not missed.
 */
async function settled(api: ReturnType<typeof createRuntimeApi>): Promise<void> {
  let idle = 0;
  for (let i = 0; i < 400; i++) {
    const { autosave } = await api.getState();
    idle = autosave.saving || autosave.scheduled ? 0 : idle + 1;
    if (idle >= 2) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('autosave did not settle');
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const source = new Blob([bytes.slice().buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(source).arrayBuffer());
}

describe('autosave through the runtime API', () => {
  it('saves the main branch after a step, as an image the app itself accepts, with measured times', async () => {
    const store = new MemoryStore();
    const api = createRuntimeApi(loaders(store));
    await api.boot();
    expect((await api.getState()).autosave.status).toEqual({ kind: 'idle' });
    for (let i = 0; i < 6; i++) {
      await api.advance();
      await settled(api);
    }
    const { autosave } = await api.getState();
    expect(autosave.last).toMatchObject({ step: 6 });
    expect(autosave.last!.exportMs).toBeGreaterThan(0);
    expect(autosave.last!.writeMs).toBeGreaterThanOrEqual(0);
    expect(autosave.hasSlot).toBe(true);
    const record = store.peek() as AutosaveRecord;
    expect(Object.keys(record.meta).sort()).toEqual(['imageBytes', 'moduleSha256', 'recordVersion', 'runLabel', 'savedAt', 'step', 'workFactor']);
    expect(record.meta).toMatchObject({ step: 6, workFactor: 500, runLabel: 'recorded', imageBytes: record.image.byteLength });

    // Another session, same module: the image verifies and resumes at step 6 with the same state.
    const other = createRuntimeApi(loaders(undefined));
    await other.boot();
    await other.importImage(record.image);
    expect(await other.memoryHash('main')).toBe(await api.memoryHash('main'));
  }, 60_000);

  it('a reload: Resume continues from the saved step and the final memory hash equals an uninterrupted run (property over the saved step)', async () => {
    const reference = createRuntimeApi(loaders(undefined));
    await reference.boot();
    await reference.run();
    const referenceHash = await reference.memoryHash('main');

    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 12 }), async savedStep => {
        const store = new MemoryStore();
        const before = createRuntimeApi(loaders(store));
        await before.boot();
        for (let i = 0; i < savedStep; i++) await before.advance();
        await settled(before);

        // "Reload": a new API instance over the same slot.
        const after = createRuntimeApi(loaders(store));
        const booted = await after.boot();
        expect(booted.autosave.status).toMatchObject({ kind: 'pending', meta: { step: savedStep } });
        const resumed = await after.resumeAutosave();
        expect(resumed.autosave.status).toEqual({ kind: 'idle' });
        expect(resumed.autosave.resumed).toMatchObject({ step: savedStep });
        expect(resumed.autosave.resumed!.verifyMs).toBeGreaterThan(0);
        expect(resumed.autosave.resumed!.restoreMs).toBeGreaterThan(0);
        expect(resumed.imported).toMatchObject({ step: savedStep });
        await after.run();
        await settled(after);
        expect(await after.memoryHash('main')).toBe(referenceHash);
      }),
      { numRuns: 5 },
    );
  }, 240_000);

  it('never resumes by itself, and a pending notice stops a new run from overwriting what was saved', async () => {
    const store = new MemoryStore();
    const first = createRuntimeApi(loaders(store));
    await first.boot();
    for (let i = 0; i < 4; i++) await first.advance();
    await settled(first);

    const second = createRuntimeApi(loaders(store));
    const booted = await second.boot();
    expect(booted.branches[0].step).toBe(0); // nothing was resumed
    expect(booted.autosave).toMatchObject({ status: { kind: 'pending' }, pausedBy: 'notice' });
    await second.advance();
    await second.advance();
    await settled(second);
    // Everything written came from the first session (steps 1 to 4; intermediate steps are coalesced), and the slot still holds its last one.
    expect(store.written.length).toBeGreaterThan(0);
    expect(store.written.every(r => r.meta.step <= 4)).toBe(true);
    expect(store.written.at(-1)!.meta.step).toBe(4);
    expect((store.peek() as AutosaveRecord).meta.step).toBe(4);

    const cleared = await second.clearAutosave(); // Discard
    expect(cleared.autosave).toMatchObject({ status: { kind: 'idle' }, hasSlot: false, pausedBy: null });
    await second.advance();
    await settled(second);
    expect((store.peek() as AutosaveRecord).meta.step).toBe(3); // saving resumed with the new run
  }, 120_000);

  it('a corrupt image: the typed error is shown, the run and the slot are untouched, Discard clears it', async () => {
    const store = new MemoryStore();
    const first = createRuntimeApi(loaders(store));
    await first.boot();
    for (let i = 0; i < 3; i++) await first.advance();
    await settled(first);
    const good = store.peek() as AutosaveRecord;
    const bad = new Uint8Array(good.image);
    bad[Math.floor(bad.length / 2)] ^= 0x40;
    store.setRaw({ meta: good.meta, image: bad });

    const writesBefore = store.written.length;
    const second = createRuntimeApi(loaders(store));
    await second.boot();
    await second.advance(); // the user was running something when they chose to resume
    const result = await second.resumeAutosave();
    expect(result.autosave.status).toMatchObject({ kind: 'corrupt', name: 'IntegrityError', meta: { step: 3 } });
    expect(result.autosave.status.kind === 'corrupt' && result.autosave.status.message).toMatch(/hash|damaged/i);
    expect(result.branches[0].step).toBe(1); // untouched: no half-restored state
    expect(result.imported).toBeNull();
    expect(store.written).toHaveLength(writesBefore); // nothing new was written, before or after the failed Resume
    expect(await second.getState().then(s => s.autosave.pausedBy)).toBe('notice');
    const cleared = await second.clearAutosave();
    expect(cleared.autosave).toMatchObject({ status: { kind: 'idle' }, hasSlot: false });
    expect(store.peek()).toBeNull();
  }, 120_000);

  it('an image from another agent module is incompatible: ModuleMismatch is shown and nothing changes', async () => {
    const store = new MemoryStore();
    const first = createRuntimeApi(loaders(store));
    await first.boot();
    await first.advance();
    await settled(first);
    const record = store.peek() as AutosaveRecord;
    store.setRaw({ meta: record.meta, image: record.image });
    // The frozen module plus a custom section (id 0, size 9: name length, "note", 4 bytes): valid, different hash.
    const other = new Uint8Array(wasm.length + 11);
    other.set(wasm);
    other.set([0x00, 9, 4, 0x6e, 0x6f, 0x74, 0x65, 1, 2, 3, 4], wasm.length);
    const second = createRuntimeApi(loaders(store, { loadModule: async () => other }));
    await second.boot();
    const result = await second.resumeAutosave();
    expect(result.autosave.status).toMatchObject({ kind: 'corrupt', name: 'ModuleMismatch' });
    expect(result.branches[0].step).toBe(0);
  }, 60_000);

  it('autosave failures never touch the run: a full store, then an unreadable one', async () => {
    const store = new MemoryStore();
    store.failNextWrite(new AutosaveQuotaError());
    const api = createRuntimeApi(loaders(store));
    await api.boot();
    await api.advance(); // the save of step 1 fails
    await settled(api);
    let state = await api.getState();
    expect(state.branches[0]).toMatchObject({ step: 1, status: 'ready' });
    expect(state.autosave.lastError).toMatchObject({ name: 'AutosaveQuota' });
    expect(state.autosave.hasSlot).toBe(false);
    await api.advance(); // the next trigger tries again and succeeds
    await settled(api);
    state = await api.getState();
    expect(state.autosave.lastError).toBeNull();
    expect(state.autosave.last).toMatchObject({ step: 2 });

    const broken = new MemoryStore();
    broken.failReads(new Error('read blocked'));
    const open = createRuntimeApi(loaders(broken));
    const booted = await open.boot();
    expect(booted.autosave.status).toMatchObject({ kind: 'corrupt' });
    await open.run(); // the run itself is unaffected
    expect((await open.getState()).branches[0].status).toBe('done');
  }, 120_000);

  it('a live edit re-captures the snapshot, and the autosave carries the edit', async () => {
    const store = new MemoryStore();
    const api = createRuntimeApi(loaders(store));
    await api.boot();
    for (let i = 0; i < DEFAULT_FORK_STEP; i++) await api.advance();
    await settled(api);
    const slot = (await api.inspect('main', DEFAULT_FORK_STEP)).terms![0].slot;
    const writesBefore = store.written.length;
    await api.editTerm('main', slot, { name: 'chronoimage' });
    await settled(api);
    expect(store.written.length).toBeGreaterThan(writesBefore);
    const resumed = createRuntimeApi(loaders(store));
    await resumed.boot();
    await resumed.resumeAutosave();
    expect((await resumed.inspect('main', DEFAULT_FORK_STEP)).terms!.find(t => t.slot === slot)!.term).toBe('chronoimage');
  }, 60_000);

  it('only the main branch is saved: running forked branches writes nothing', async () => {
    const store = new MemoryStore();
    const api = createRuntimeApi(loaders(store));
    await api.boot();
    await api.run();
    await settled(api);
    const writes = store.written.length;
    await api.fork(DEFAULT_FORK_STEP, { strategy: 1 });
    await api.runBranches();
    await settled(api);
    expect(store.written.length).toBe(writes);
    expect((store.peek() as AutosaveRecord).meta.step).toBe(13); // the main branch's, not a fork's
  }, 120_000);

  it('nothing is sent anywhere, and the saved image holds no key-like text', async () => {
    let requests = 0;
    const store = new MemoryStore();
    const api = createRuntimeApi(loaders(store, { liveFetch: (async () => { requests++; throw new Error('no network expected'); }) as typeof fetch }));
    await api.boot();
    for (let i = 0; i < 5; i++) await api.advance();
    await settled(api);
    expect(requests).toBe(0);
    const record = store.peek() as AutosaveRecord;
    const text = new TextDecoder('utf-8').decode(await gunzip(record.image)) + JSON.stringify(record.meta);
    expect(text).not.toMatch(/sk-or-|bearer |api[_-]?key/i);
  }, 60_000);

  it('after a manual import the run is the imported one, and autosave continues from its next step', async () => {
    const source = createRuntimeApi(loaders(undefined));
    await source.boot();
    for (let i = 0; i < 5; i++) await source.advance();
    const image = await source.exportImage('main', 5);

    const store = new MemoryStore();
    const api = createRuntimeApi(loaders(store));
    await api.boot();
    await api.importImage(image.bytes);
    await settled(api);
    expect(store.written).toHaveLength(0); // an import is not a step
    await api.advance();
    await settled(api);
    expect(store.written.map(r => r.meta.step)).toEqual([6]);
  }, 60_000);
});
