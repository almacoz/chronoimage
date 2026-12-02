import { readFile } from 'node:fs/promises';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { CHUNK_SIZE, ChunkStore } from './chunk.js';
import { Engine, type Snapshot } from './engine.js';

const STEP_COUNT = 12;
const WORK_FACTOR = 1;
const EFFECT_STATUS = 0;
const DONE_STATUS = 1;

const responses = [
  'An explorer embarks on a perilous Arctic voyage driven by ambition and curiosity.',
  'The narrator recounts his obsessive pursuit of knowledge and the fateful consequences.',
  'Victor Frankenstein creates a living being from assembled corpses, driven by scientific ambition.',
  'The creator is horrified by his creation and abandons it in terror and disgust.',
  'Isolation transforms both creator and creature, breeding despair and resentment.',
  'The creature demands a companion, pleading for relief from its unbearable loneliness.',
  'Victor faces a terrible choice between compassion and fear of further consequences.',
  'The creature vows revenge after Victor destroys the unfinished companion.',
  'Tragedy strikes as the creature murders those Victor loves, one by one.',
  'Victor loses everything dear to him as the price of his unholy creation.',
  'Victor pursues the creature across the ice in a final, desperate confrontation.',
  'Both creator and creature meet their ends in the frozen Arctic waste.',
];

interface GuestExports {
  memory: WebAssembly.Memory;
  init: () => void;
  step: (inputLength: number) => number;
  ioPtr: () => number;
  ioCap: () => number;
  configPtr: () => number;
  configCap: () => number;
}

interface Guest {
  exports: GuestExports;
}

let moduleBytes: ArrayBuffer;

async function loadGuest(): Promise<Guest> {
  const bytes = await WebAssembly.compile(moduleBytes);
  const instance = await WebAssembly.instantiate(bytes, {});
  const raw = instance.exports as unknown as Record<string, unknown>;

  return {
    exports: {
      memory: raw.memory as WebAssembly.Memory,
      init: raw.init as () => void,
      step: raw.step as (inputLength: number) => number,
      ioPtr: raw.io_ptr as () => number,
      ioCap: raw.io_cap as () => number,
      configPtr: raw.config_ptr as () => number,
      configCap: raw.config_cap as () => number,
    },
  };
}

function setConfig(guest: Guest, strategy: number): void {
  const { memory, configPtr, configCap } = guest.exports;
  const config = new DataView(memory.buffer, configPtr(), configCap());
  config.setUint32(0, strategy, true);
  config.setUint32(4, WORK_FACTOR, true);
}

function configureGuest(guest: Guest, strategy: number): void {
  setConfig(guest, strategy);
  guest.exports.init();
}

function responseBytes(response: string): Uint8Array {
  return new TextEncoder().encode(response);
}

function provideResponse(guest: Guest, response: string): number {
  const bytes = responseBytes(response);
  const { memory, ioPtr, ioCap } = guest.exports;
  const io = new Uint8Array(memory.buffer, ioPtr(), ioCap());
  io.fill(0);
  io.set(bytes);
  return bytes.byteLength;
}

function status(result: number): number {
  return (result >>> 24) & 0xff;
}

function runEffectStep(guest: Guest, index: number): string {
  const inputLength = index === 0 ? 0 : provideResponse(guest, responses[index - 1]);
  const result = guest.exports.step(inputLength);
  expect(status(result)).toBe(EFFECT_STATUS);
  const promptLength = result & 0x00ff_ffff;
  const { memory, ioPtr, ioCap } = guest.exports;
  const io = new Uint8Array(memory.buffer, ioPtr(), ioCap());
  return new TextDecoder().decode(io.subarray(0, promptLength));
}

function runFinalStep(guest: Guest): void {
  const inputLength = provideResponse(guest, responses[responses.length - 1]);
  expect(status(guest.exports.step(inputLength))).toBe(DONE_STATUS);
}

async function continueToEnd(guest: Guest, firstStep: number): Promise<void> {
  for (let index = firstStep; index < STEP_COUNT; index++) {
    runEffectStep(guest, index);
  }
  runFinalStep(guest);
}

async function hashMemory(memory: WebAssembly.Memory): Promise<string> {
  const buffer = new ArrayBuffer(memory.buffer.byteLength);
  new Uint8Array(buffer).set(new Uint8Array(memory.buffer));
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function captureAt(
  guest: Guest,
  engine: Engine,
  checkpoint: number,
  effectLogCursor = 0,
): Promise<Snapshot> {
  for (let index = 0; index <= checkpoint; index++) {
    runEffectStep(guest, index);
  }
  engine.markSafepoint();
  const result = await engine.capture(
    new Uint8Array(guest.exports.memory.buffer),
    checkpoint + 1,
    effectLogCursor,
  );
  return result.snapshot;
}

describe('real WASM engine properties', () => {
  beforeAll(async () => {
    const bytes = await readFile(new URL('../../public/agent.wasm', import.meta.url));
    moduleBytes = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(moduleBytes).set(bytes);
  });

  it('Property 1: restore equivalence across arbitrary checkpoints', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: STEP_COUNT - 1 }), async checkpoint => {
        const original = await loadGuest();
        configureGuest(original, 0);

        const engine = new Engine(new ChunkStore());
        const snapshot = await captureAt(original, engine, checkpoint);
        await continueToEnd(original, checkpoint + 1);
        const uninterruptedHash = await hashMemory(original.exports.memory);

        const restored = await loadGuest();
        configureGuest(restored, 0);
        await engine.restore(
          snapshot,
          new Uint8Array(restored.exports.memory.buffer),
          true,
        );
        await continueToEnd(restored, checkpoint + 1);
        const restoredHash = await hashMemory(restored.exports.memory);

        expect(restoredHash).toBe(uninterruptedHash);
      }),
      { numRuns: 3, endOnFailure: true },
    );
  }, 30_000);

  it('Property 2: fork branches isolate real guest instances', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: STEP_COUNT - 2 }), async checkpoint => {
        const parent = await loadGuest();
        configureGuest(parent, 0);

        const engine = new Engine(new ChunkStore());
        const parentSnapshot = await captureAt(parent, engine, checkpoint);
        const parentBeforeFork = await hashMemory(parent.exports.memory);
        const branchZeroSnapshot = engine.fork(
          parentSnapshot,
          parentSnapshot.step,
          parentSnapshot.effectLogCursor,
        );
        const branchOneSnapshot = engine.fork(
          parentSnapshot,
          parentSnapshot.step,
          parentSnapshot.effectLogCursor,
        );

        const branchZero = await loadGuest();
        const branchOne = await loadGuest();
        configureGuest(branchZero, 0);
        configureGuest(branchOne, 1);
        await engine.restore(branchZeroSnapshot, new Uint8Array(branchZero.exports.memory.buffer), true);
        await engine.restore(branchOneSnapshot, new Uint8Array(branchOne.exports.memory.buffer), true);
        // Config is part of the snapshot, so set each branch's strategy after restore.
        setConfig(branchZero, 0);
        setConfig(branchOne, 1);

        const branchOneBeforeRun = await hashMemory(branchOne.exports.memory);
        const promptZero = runEffectStep(branchZero, checkpoint + 1);
        const branchOneWhileZeroRuns = await hashMemory(branchOne.exports.memory);

        expect(promptZero).toContain('Segment analysis.');
        expect(branchOneWhileZeroRuns).toBe(branchOneBeforeRun);
        expect(await hashMemory(parent.exports.memory)).toBe(parentBeforeFork);

        const promptOne = runEffectStep(branchOne, checkpoint + 1);
        expect(promptOne).toContain('Thematic focus.');
        expect(promptOne).not.toBe(promptZero);

        await continueToEnd(branchZero, checkpoint + 2);
        await continueToEnd(branchOne, checkpoint + 2);
        expect(await hashMemory(parent.exports.memory)).toBe(parentBeforeFork);
      }),
      { numRuns: 2, endOnFailure: true },
    );
  }, 30_000);

  it('incremental capture equals full capture on every real safepoint, including after restore', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: STEP_COUNT - 2 }),
        fc.constantFrom(0, 1),
        async (cut, strategy) => {
          const guest = await loadGuest();
          configureGuest(guest, strategy);
          const memory = new Uint8Array(guest.exports.memory.buffer);
          const incremental = new Engine(new ChunkStore());
          const full = new Engine(new ChunkStore(), { maxBaselines: 0 });
          incremental.markSafepoint();
          full.markSafepoint();

          let cutSnapshot: Snapshot | null = null;
          for (let index = 0; index < STEP_COUNT; index++) {
            runEffectStep(guest, index);
            const a = await incremental.capture(memory, index + 1, index + 1);
            const b = await full.capture(memory, index + 1, index + 1);
            expect(a.telemetry.mode).toBe(index === 0 ? 'full' : 'incremental');
            expect(a.snapshot).toEqual(b.snapshot);
            expect(a.telemetry.dirtyChunkCount).toBe(b.telemetry.dirtyChunkCount);
            if (index === cut) cutSnapshot = a.snapshot;
          }

          // Restore the cut into a fresh guest on a new branch and keep going:
          // the first capture after restore is incremental and still exact.
          const resumed = await loadGuest();
          configureGuest(resumed, strategy);
          const resumedMemory = new Uint8Array(resumed.exports.memory.buffer);
          await incremental.restore(cutSnapshot!, resumedMemory, true, 'resumed');
          await full.restore(cutSnapshot!, resumedMemory.slice(), true);
          for (let index = cut + 1; index < STEP_COUNT; index++) {
            runEffectStep(resumed, index);
            const a = await incremental.capture(resumedMemory, index + 1, index + 1, 'resumed');
            const b = await full.capture(resumedMemory, index + 1, index + 1, 'resumed');
            expect(a.telemetry.mode).toBe('incremental');
            expect(a.snapshot).toEqual(b.snapshot);
          }
          runFinalStep(resumed);
          runFinalStep(guest);
          expect(await hashMemory(resumed.exports.memory)).toBe(await hashMemory(guest.exports.memory));
        },
      ),
      { numRuns: 3, endOnFailure: true },
    );
  }, 60_000);

  it('uses the real fixed-size guest memory for every property case', async () => {
    const guest = await loadGuest();
    configureGuest(guest, 0);
    expect(guest.exports.memory.buffer.byteLength).toBe(8 * 1024 * 1024);
    expect(guest.exports.memory.buffer.byteLength % CHUNK_SIZE).toBe(0);
  });
});
