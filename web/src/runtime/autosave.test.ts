/**
 * AutosaveController against the in-memory Store: no browser, no wasm. What is
 * tested here is the policy (when to save, when to pause, what a failure does);
 * the real image path is covered in autosaveApi.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  AUTOSAVE_RECORD_VERSION,
  AutosaveController,
  AutosaveCorruptError,
  AutosaveQuotaError,
  MemoryStore,
  UnavailableStore,
  validateRecord,
  type AutosaveRecord,
  type AutosaveSource,
} from './autosave.js';

const HASH = 'a'.repeat(64);
/** A short quiet period, so the tests do not wait the real 250 ms each time. */
const QUIET = 20;
/** The cap is far above the quiet period here so the older tests never meet it. */
const make = (store: MemoryStore | null, src: AutosaveSource, maxWait = QUIET * 100) => new AutosaveController(store, src, undefined, QUIET, maxWait);
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function record(step: number, bytes = 16): AutosaveRecord {
  const image = new Uint8Array(bytes).fill(step);
  return {
    meta: { recordVersion: AUTOSAVE_RECORD_VERSION, savedAt: new Date(1_700_000_000_000 + step).toISOString(), step, workFactor: 500, runLabel: 'recorded', moduleSha256: HASH, imageBytes: bytes },
    image,
  };
}

/** A source whose "latest snapshot" is whatever `current.step` says when capture() runs. */
function source() {
  const state = { step: 0, calls: 0, fail: null as Error | null };
  const src: AutosaveSource = {
    async capture() {
      state.calls++;
      if (state.fail) throw state.fail;
      if (state.step === 0) return null;
      return { record: record(state.step), exportMs: 1.5 };
    },
  };
  return { state, src };
}

describe('AutosaveController', () => {
  it('saves after a trigger and reports the measured times', async () => {
    const store = new MemoryStore();
    const { state, src } = source();
    const c = make(store, src);
    await c.start();
    state.step = 3;
    c.trigger();
    await c.whenIdle();
    expect(store.written.map(r => r.meta.step)).toEqual([3]);
    const view = c.view();
    expect(view.status).toEqual({ kind: 'idle' });
    expect(view.hasSlot).toBe(true);
    expect(view.last).toMatchObject({ step: 3, exportMs: 1.5 });
    expect(view.last!.writeMs).toBeGreaterThanOrEqual(0);
    expect(view.lastError).toBeNull();
    expect(structuredClone(view)).toEqual(view);
  });

  it('waits for quiet: steps finishing close together make one save, of the latest step', async () => {
    const store = new MemoryStore();
    const { state, src } = source();
    const c = make(store, src);
    await c.start();
    for (const step of [1, 2, 3, 4]) {
      state.step = step;
      c.trigger();
      await sleep(QUIET / 4); // each step restarts the wait
    }
    expect(store.written).toHaveLength(0);
    expect(c.view().scheduled).toBe(true);
    await c.whenIdle();
    expect(store.written.map(r => r.meta.step)).toEqual([4]);
    expect(state.calls).toBe(1);
  });

  it('steps that come faster than the quiet period still get saved: the first unsaved step waits at most the cap', async () => {
    const store = new MemoryStore();
    const { state, src } = source();
    const CAP = QUIET * 3; // 60 ms; steps arrive every 5 ms, far inside the 20 ms quiet period
    const c = make(store, src, CAP);
    await c.start();
    const t0 = performance.now();
    let step = 0;
    while (performance.now() - t0 < CAP * 4) {
      state.step = ++step;
      c.trigger();
      await sleep(5);
    }
    // The stream never went quiet, yet saves happened during it.
    const duringStream = store.written.length;
    expect(duringStream).toBeGreaterThanOrEqual(2);
    expect(duringStream).toBeLessThanOrEqual(5); // a handful, not one per step
    for (const record of store.written) expect(record.meta.step).toBeGreaterThan(1);
    const steps = store.written.map(r => r.meta.step);
    expect(steps).toEqual([...steps].sort((a, b) => a - b)); // each save is of a later step than the one before
    // And the last step is saved once the stream does go quiet.
    await c.whenIdle();
    expect(store.written.at(-1)!.meta.step).toBe(step);
  });

  it('without the cap the same stream is not saved at all while it lasts (the defect the cap fixes)', async () => {
    const store = new MemoryStore();
    const { state, src } = source();
    const c = make(store, src, 1_000_000);
    await c.start();
    const t0 = performance.now();
    let step = 0;
    while (performance.now() - t0 < QUIET * 8) {
      state.step = ++step;
      c.trigger();
      await sleep(5);
    }
    expect(store.written).toHaveLength(0);
    await c.whenIdle();
    expect(store.written.map(r => r.meta.step)).toEqual([step]);
  });

  it('a step that finishes while a save is in flight waits its own quiet period and is saved after it, not alongside it', async () => {
    const store = new MemoryStore();
    const release = store.holdWrites();
    const { state, src } = source();
    const c = make(store, src);
    await c.start();
    state.step = 1;
    c.trigger();
    await sleep(QUIET * 3); // the quiet period passed: the save of step 1 started and waits at the Store
    expect(c.view().saving).toBe(true);
    state.step = 2;
    c.trigger();
    state.step = 3;
    c.trigger();
    await sleep(QUIET * 3);
    expect(c.view().saving).toBe(true);
    expect(state.calls).toBe(1); // no second save started while the first was in flight
    release();
    await c.whenIdle();
    expect(store.written.map(r => r.meta.step)).toEqual([1, 3]);
    expect(state.calls).toBe(2);
  });

  it('a record found at load pauses autosave until the user chooses; Discard deletes it and saving resumes', async () => {
    const store = new MemoryStore();
    store.setRaw(record(9));
    const { state, src } = source();
    const c = make(store, src);
    await c.start();
    expect(c.view().status).toMatchObject({ kind: 'pending', meta: { step: 9 } });
    expect(c.view().pausedBy).toBe('notice');
    state.step = 1;
    c.trigger();
    await c.whenIdle();
    expect(store.written).toHaveLength(0);
    expect(state.calls).toBe(0);
    expect(store.peek()).toMatchObject({ meta: { step: 9 } }); // the old record is untouched

    await c.clear();
    expect(c.view()).toMatchObject({ status: { kind: 'idle' }, pausedBy: null, hasSlot: false });
    expect(store.peek()).toBeNull();
    c.trigger();
    await c.whenIdle();
    expect(store.written.map(r => r.meta.step)).toEqual([1]);
  });

  it('does not save while an import, restore or consent is in progress, and saves again after', async () => {
    const store = new MemoryStore();
    const { state, src } = source();
    const c = make(store, src);
    await c.start();
    state.step = 2;
    for (const kind of ['import', 'restore', 'consent'] as const) {
      const release = c.hold(kind);
      expect(c.view().pausedBy).toBe(kind);
      c.trigger();
      await c.whenIdle();
      release();
    }
    expect(store.written).toHaveLength(0);
    c.trigger();
    await c.whenIdle();
    expect(store.written.map(r => r.meta.step)).toEqual([2]);
  });

  it('quota exceeded: keeps the previous record, reports the reason, never throws, and retries at the next trigger', async () => {
    const store = new MemoryStore();
    const { state, src } = source();
    const c = make(store, src);
    await c.start();
    state.step = 1;
    c.trigger();
    await c.whenIdle();
    store.failNextWrite(new AutosaveQuotaError());
    state.step = 2;
    c.trigger();
    await c.whenIdle();
    expect(c.view().lastError).toMatchObject({ name: 'AutosaveQuota' });
    expect(c.view().status).toEqual({ kind: 'idle' });
    expect(store.peek()).toMatchObject({ meta: { step: 1 } }); // previous record intact
    expect(c.view().last).toMatchObject({ step: 1 });
    state.step = 3;
    c.trigger();
    await c.whenIdle();
    expect(c.view().lastError).toBeNull();
    expect(store.peek()).toMatchObject({ meta: { step: 3 } });
  });

  it('an error while capturing the image is status, not an exception', async () => {
    const store = new MemoryStore();
    const { state, src } = source();
    const c = make(store, src);
    await c.start();
    state.step = 1;
    state.fail = new Error('Chunk is missing from the store');
    c.trigger();
    await c.whenIdle();
    expect(c.view().lastError).toEqual({ name: 'Error', message: 'Chunk is missing from the store' });
    expect(store.written).toHaveLength(0);
  });

  it('a Store that is unavailable disables autosave with the reason and changes nothing else', async () => {
    const { state, src } = source();
    const c = new AutosaveController(new UnavailableStore('IndexedDB is not available in this browser'), src, undefined, QUIET);
    await c.start();
    expect(c.view().status).toEqual({ kind: 'unavailable', reason: 'IndexedDB is not available in this browser' });
    state.step = 1;
    c.trigger();
    await c.whenIdle();
    expect(state.calls).toBe(0);
    await expect(c.clear()).resolves.toBeUndefined();
  });

  it('with no Store at all the controller is inert', async () => {
    const { state, src } = source();
    const c = make(null, src);
    await c.start();
    state.step = 1;
    c.trigger();
    expect(c.view().status).toEqual({ kind: 'off' });
    expect(state.calls).toBe(0);
  });

  it('"Clear saved state" waits for a save that is already writing, so the cleared record does not come back', async () => {
    const store = new MemoryStore();
    const release = store.holdWrites(); // a slow write: the save starts and waits at the Store
    const { state, src } = source();
    const c = make(store, src);
    await c.start();
    state.step = 5;
    c.trigger();
    await sleep(QUIET * 3);
    expect(c.view().saving).toBe(true);

    let cleared = false;
    const clearing = c.clear().then(() => {
      cleared = true;
    });
    await sleep(QUIET * 2);
    expect(cleared).toBe(false); // it is waiting for the write, not racing it
    expect(store.clears).toBe(0);
    state.step = 6;
    c.trigger(); // a step finishing while the slot is being cleared must not schedule a save either
    expect(c.view().scheduled).toBe(false);

    release();
    await clearing;
    expect(store.written.map(r => r.meta.step)).toEqual([5]); // the write landed first
    expect(store.peek()).toBeNull(); // and then the slot was emptied
    expect(c.view()).toMatchObject({ hasSlot: false, last: null, saving: false, scheduled: false, status: { kind: 'idle' } });

    await sleep(QUIET * 4); // nothing writes it back afterwards
    expect(store.peek()).toBeNull();
    expect(store.written).toHaveLength(1);

    // and saving works again from the next finished step
    state.step = 7;
    c.trigger();
    await c.whenIdle();
    expect((store.peek() as AutosaveRecord).meta.step).toBe(7);
  });

  describe('resume', () => {
    it('applies the stored image, reports the measured times, keeps the slot until the next save, and saving continues', async () => {
      const store = new MemoryStore();
      store.setRaw(record(9));
      const { state, src } = source();
      const c = make(store, src);
      await c.start();
      let seen: AutosaveRecord | null = null;
      const outcome = await c.resume(async r => {
        seen = r;
        expect(c.view().pausedBy).toBe('notice'); // the notice is still open while the image is applied
        return { step: r.meta.step, verifyMs: 16.3, restoreMs: 1.7 };
      });
      expect(outcome).toEqual({ ok: true, step: 9 });
      expect(seen!.meta.step).toBe(9);
      expect(c.view()).toMatchObject({ status: { kind: 'idle' }, pausedBy: null, hasSlot: true, resumed: { step: 9, verifyMs: 16.3, restoreMs: 1.7 } });
      state.step = 10;
      c.trigger();
      await c.whenIdle();
      expect(store.written.map(r => r.meta.step)).toEqual([10]);
    });

    it('a corrupt or incompatible image: the typed error becomes status, the slot is untouched, Discard clears it', async () => {
      const store = new MemoryStore();
      store.setRaw(record(9));
      const { state, src } = source();
      const c = make(store, src);
      await c.start();
      const before = JSON.stringify(Array.from((store.peek() as AutosaveRecord).image));
      const outcome = await c.resume(async () => {
        const error = new Error('Compressed data hash does not match');
        error.name = 'IntegrityError';
        throw error;
      });
      expect(outcome).toEqual({ ok: false, name: 'IntegrityError', message: 'Compressed data hash does not match' });
      expect(c.view().status).toMatchObject({ kind: 'corrupt', name: 'IntegrityError', meta: { step: 9 } });
      expect(c.view().pausedBy).toBe('notice');
      expect(JSON.stringify(Array.from((store.peek() as AutosaveRecord).image))).toBe(before);
      state.step = 1;
      c.trigger();
      await c.whenIdle();
      expect(store.written).toHaveLength(0); // still paused: the saved state is not overwritten
      await c.clear();
      expect(c.view()).toMatchObject({ status: { kind: 'idle' }, hasSlot: false });
    });

    it('reads the slot again at the click: another tab may have changed it, or deleted it', async () => {
      const store = new MemoryStore();
      store.setRaw(record(5));
      const { src } = source();
      const c = make(store, src);
      await c.start();
      store.setRaw(record(7)); // another tab saved a newer step
      const outcome = await c.resume(async r => ({ step: r.meta.step, verifyMs: 1, restoreMs: 1 }));
      expect(outcome).toEqual({ ok: true, step: 7 });

      const gone = new MemoryStore();
      gone.setRaw(record(5));
      const c2 = make(gone, src);
      await c2.start();
      await gone.clear();
      const missing = await c2.resume(async () => ({ step: 0, verifyMs: 0, restoreMs: 0 }));
      expect(missing).toMatchObject({ ok: false, name: 'AutosaveMissing' });
      expect(c2.view()).toMatchObject({ status: { kind: 'idle' }, hasSlot: false });
    });

    it('a malformed record is reported as corrupt at load, cannot be resumed, and can be discarded', async () => {
      const store = new MemoryStore();
      store.setRaw({ meta: { recordVersion: 99 }, image: new Uint8Array(3) });
      const { src } = source();
      const c = make(store, src);
      await c.start();
      expect(c.view().status).toMatchObject({ kind: 'corrupt', name: 'AutosaveCorrupt', meta: null });
      const outcome = await c.resume(async () => ({ step: 0, verifyMs: 0, restoreMs: 0 }));
      expect(outcome).toMatchObject({ ok: false, name: 'InvalidAction' });
      await c.clear();
      expect(c.view().status).toEqual({ kind: 'idle' });
    });
  });
});

describe('validateRecord', () => {
  it('accepts a good record and rejects every wrong shape with AutosaveCorrupt', () => {
    expect(validateRecord(record(2)).meta.step).toBe(2);
    const bad: unknown[] = [
      null,
      42,
      {},
      { meta: null, image: new Uint8Array(1) },
      { meta: { ...record(2).meta, recordVersion: 2 }, image: record(2).image },
      { meta: { ...record(2).meta, savedAt: 'not a date' }, image: record(2).image },
      { meta: { ...record(2).meta, step: -1 }, image: record(2).image },
      { meta: { ...record(2).meta, runLabel: 'maybe' }, image: record(2).image },
      { meta: { ...record(2).meta, moduleSha256: 'abc' }, image: record(2).image },
      { meta: { ...record(2).meta, imageBytes: 99 }, image: record(2).image },
      { meta: record(2).meta, image: [1, 2, 3] },
    ];
    for (const value of bad) expect(() => validateRecord(value), JSON.stringify(value)).toThrow(AutosaveCorruptError);
  });
});
