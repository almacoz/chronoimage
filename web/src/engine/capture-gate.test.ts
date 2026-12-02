/**
 * Gate 1 measurement (design.md "Capture cost gate").
 *
 * Opt-in: runs only with GATE1=1 (`npm run gate1`), so the regular suite and
 * the on-save hook stay fast. Every number printed here is measured on the
 * real agent.wasm; nothing is estimated.
 */
import { readFile } from 'node:fs/promises';
import { sha256 } from '@noble/hashes/sha2.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { CHUNK_SIZE, ChunkStore, hashChunk } from './chunk.js';
import { Engine } from './engine.js';

const STEP_COUNT = 12;
const WORK_FACTOR = 10;
const EFFECT_STATUS = 0;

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

type GuestExports = {
  memory: WebAssembly.Memory;
  init: () => void;
  step: (inputLength: number) => number;
  ioPtr: () => number;
  ioCap: () => number;
  configPtr: () => number;
  configCap: () => number;
};

let moduleBytes: ArrayBuffer;

async function loadGuest(): Promise<GuestExports> {
  const compiled = await WebAssembly.compile(moduleBytes);
  const instance = await WebAssembly.instantiate(compiled, {});
  const raw = instance.exports as unknown as Record<string, unknown>;
  return {
    memory: raw.memory as WebAssembly.Memory,
    init: raw.init as () => void,
    step: raw.step as (inputLength: number) => number,
    ioPtr: raw.io_ptr as () => number,
    ioCap: raw.io_cap as () => number,
    configPtr: raw.config_ptr as () => number,
    configCap: raw.config_cap as () => number,
  };
}

function configureGuest(guest: GuestExports, strategy: number): void {
  const config = new DataView(guest.memory.buffer, guest.configPtr(), guest.configCap());
  config.setUint32(0, strategy, true);
  config.setUint32(4, WORK_FACTOR, true);
  guest.init();
}

function writeResponse(guest: GuestExports, response: string): number {
  const bytes = new TextEncoder().encode(response);
  const io = new Uint8Array(guest.memory.buffer, guest.ioPtr(), guest.ioCap());
  io.fill(0);
  io.set(bytes);
  return bytes.byteLength;
}

function runStep(guest: GuestExports, index: number): number {
  const inputLength = index === 0 ? 0 : writeResponse(guest, responses[index - 1]);
  const start = performance.now();
  const result = guest.step(inputLength);
  const elapsed = performance.now() - start;
  expect((result >>> 24) & 0xff).toBe(EFFECT_STATUS);
  return elapsed;
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

/** Byte-by-byte comparison of every chunk; returns the dirty chunk indices. */
function compareBytes(current: Uint8Array, previous: Uint8Array): number[] {
  const dirty: number[] = [];
  for (let offset = 0; offset < current.byteLength; offset += CHUNK_SIZE) {
    for (let i = offset; i < offset + CHUNK_SIZE; i++) {
      if (current[i] !== previous[i]) {
        dirty.push(offset / CHUNK_SIZE);
        break;
      }
    }
  }
  return dirty;
}

/** Same comparison through 32-bit word views (byte-exact equivalent). */
function compareWords(current: Uint8Array, previous: Uint8Array): number[] {
  const a = new Uint32Array(current.buffer, current.byteOffset, current.byteLength / 4);
  const b = new Uint32Array(previous.buffer, previous.byteOffset, previous.byteLength / 4);
  const wordsPerChunk = CHUNK_SIZE / 4;
  const dirty: number[] = [];
  for (let offset = 0; offset < a.length; offset += wordsPerChunk) {
    for (let i = offset; i < offset + wordsPerChunk; i++) {
      if (a[i] !== b[i]) {
        dirty.push(offset / wordsPerChunk);
        break;
      }
    }
  }
  return dirty;
}

function time<T>(fn: () => T): [T, number] {
  const start = performance.now();
  const value = fn();
  return [value, performance.now() - start];
}

async function timeAsync<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const start = performance.now();
  const value = await fn();
  return [value, performance.now() - start];
}

interface Breakdown {
  step: number;
  computeMs: number;
  engineCaptureMs: number;
  copyMs: number;
  compareBytesMs: number;
  compareWordsMs: number;
  dirtyChunks: number;
  subtleSequentialMs: number;
  subtleParallelMs: number;
  subtleSingleCallMs: number;
  nobleSequentialMs: number;
  dedupLookupMs: number;
  manifestMs: number;
  manifestBytes: number;
}

async function measureBreakdown(
  memory: Uint8Array,
  previous: Uint8Array,
  store: ChunkStore,
): Promise<Omit<Breakdown, 'step' | 'computeMs' | 'engineCaptureMs'>> {
  const [, copyMs] = time(() => memory.slice());
  const [dirtyBytes, compareBytesMs] = time(() => compareBytes(memory, previous));
  const [dirtyWords, compareWordsMs] = time(() => compareWords(memory, previous));
  expect(dirtyWords).toEqual(dirtyBytes);

  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < memory.byteLength; offset += CHUNK_SIZE) {
    chunks.push(memory.subarray(offset, offset + CHUNK_SIZE));
  }

  const [sequentialHashes, subtleSequentialMs] = await timeAsync(async () => {
    const hashes: string[] = [];
    for (const chunk of chunks) hashes.push(await hashChunk(chunk));
    return hashes;
  });
  const [parallelHashes, subtleParallelMs] = await timeAsync(() =>
    Promise.all(chunks.map(chunk => hashChunk(chunk))),
  );
  const [, subtleSingleCallMs] = await timeAsync(() =>
    crypto.subtle.digest('SHA-256', memory.slice().buffer),
  );
  const [nobleHashes, nobleSequentialMs] = time(() => chunks.map(chunk => toHex(sha256(chunk))));

  // All SHA-256 implementations must agree byte for byte.
  expect(parallelHashes).toEqual(sequentialHashes);
  expect(nobleHashes).toEqual(sequentialHashes);

  const [, dedupLookupMs] = time(() => {
    let found = 0;
    for (const hash of sequentialHashes) if (store.get(hash)) found++;
    return found;
  });

  const [manifestBytes, manifestMs] = time(
    () => new TextEncoder().encode(JSON.stringify({ step: 0, chunkHashes: sequentialHashes, effectLogCursor: 0 })).byteLength,
  );

  return {
    copyMs,
    compareBytesMs,
    compareWordsMs,
    dirtyChunks: dirtyBytes.length,
    subtleSequentialMs,
    subtleParallelMs,
    subtleSingleCallMs,
    nobleSequentialMs,
    dedupLookupMs,
    manifestMs,
    manifestBytes,
  };
}

const fmt = (value: number) => value.toFixed(2).padStart(7);

describe.runIf(process.env.GATE1 === '1')('Gate 1: capture cost on the real guest', () => {
  beforeAll(async () => {
    const bytes = await readFile(new URL('../../public/agent.wasm', import.meta.url));
    moduleBytes = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(moduleBytes).set(bytes);
  });

  it('phase 0: breakdown of the full 8 MiB capture at every safepoint', async () => {
    const guest = await loadGuest();
    configureGuest(guest, 0);
    const memory = new Uint8Array(guest.memory.buffer);
    expect(memory.byteLength).toBe(8 * 1024 * 1024);

    const store = new ChunkStore();
    // maxBaselines: 0 keeps this column on the full-capture path.
    const engine = new Engine(store, { maxBaselines: 0 });

    // Warm-up on a throwaway copy so step 1 is not dominated by JIT tiering.
    // The warm-up results are discarded.
    await measureBreakdown(memory.slice(), new Uint8Array(memory.byteLength), new ChunkStore());

    let previous = memory.slice();
    const rows: Breakdown[] = [];
    for (let index = 0; index < STEP_COUNT; index++) {
      const computeMs = runStep(guest, index);
      engine.markSafepoint();
      const { telemetry } = await engine.capture(memory, index + 1, index + 1);
      const breakdown = await measureBreakdown(memory, previous, store);
      rows.push({ step: index + 1, computeMs, engineCaptureMs: telemetry.captureTimeMs, ...breakdown });
      previous = memory.slice();
    }

    console.log(`GATE1_PHASE0=${JSON.stringify({ node: process.version, rows })}`);
    console.log(
      'step compute engCap   copy cmpByte cmpWord dirty subSeq subPar sub1call nobleSeq  dedup manifest',
    );
    for (const r of rows) {
      console.log(
        `${String(r.step).padStart(4)} ${fmt(r.computeMs)}${fmt(r.engineCaptureMs)}${fmt(r.copyMs)}` +
          `${fmt(r.compareBytesMs)}${fmt(r.compareWordsMs)} ${String(r.dirtyChunks).padStart(5)}` +
          `${fmt(r.subtleSequentialMs)}${fmt(r.subtleParallelMs)}${fmt(r.subtleSingleCallMs)}` +
          `${fmt(r.nobleSequentialMs)}${fmt(r.dedupLookupMs)}${fmt(r.manifestMs)}`,
      );
    }
    expect(rows).toHaveLength(STEP_COUNT);
  }, 120_000);

  it('phase 1: full vs incremental capture, interleaved, both strategies, plus post-restore', async () => {
    interface Row {
      strategy: number;
      step: number;
      computeMs: number;
      fullMs: number;
      incMs: number;
      incMode: string;
      incScanMs: number;
      incHashMs: number;
      hashedChunks: number;
      dirtyChunks: number;
    }
    const rows: Row[] = [];
    const postRestore: Array<{ strategy: number; step: number; restoreMs: number; incMs: number; mode: string; hashedChunks: number }> = [];

    // Warm-up run, discarded.
    {
      const guest = await loadGuest();
      configureGuest(guest, 0);
      const memory = new Uint8Array(guest.memory.buffer);
      const inc = new Engine(new ChunkStore());
      const full = new Engine(new ChunkStore(), { maxBaselines: 0 });
      inc.markSafepoint();
      full.markSafepoint();
      for (let index = 0; index < 3; index++) {
        runStep(guest, index);
        await inc.capture(memory, index + 1, 0);
        await full.capture(memory, index + 1, 0);
      }
    }

    for (const strategy of [0, 1]) {
      const guest = await loadGuest();
      configureGuest(guest, strategy);
      const memory = new Uint8Array(guest.memory.buffer);
      const inc = new Engine(new ChunkStore());
      const full = new Engine(new ChunkStore(), { maxBaselines: 0 });
      inc.markSafepoint();
      full.markSafepoint();

      const snapshots = [];
      for (let index = 0; index < STEP_COUNT; index++) {
        const computeMs = runStep(guest, index);
        // Interleave: alternate which engine runs first on each step.
        let a;
        let b;
        if (index % 2 === 0) {
          a = await inc.capture(memory, index + 1, index + 1);
          b = await full.capture(memory, index + 1, index + 1);
        } else {
          b = await full.capture(memory, index + 1, index + 1);
          a = await inc.capture(memory, index + 1, index + 1);
        }
        expect(a.snapshot).toEqual(b.snapshot);
        snapshots.push(a.snapshot);
        rows.push({
          strategy,
          step: index + 1,
          computeMs,
          fullMs: b.telemetry.captureTimeMs,
          incMs: a.telemetry.captureTimeMs,
          incMode: a.telemetry.mode,
          incScanMs: a.telemetry.scanTimeMs,
          incHashMs: a.telemetry.hashTimeMs,
          hashedChunks: a.telemetry.hashedChunkCount,
          dirtyChunks: a.telemetry.dirtyChunkCount,
        });
      }

      // Post-restore: restore step 6 into a fresh guest on its own branch,
      // run one more step, capture.
      const cut = 5;
      const resumed = await loadGuest();
      configureGuest(resumed, strategy);
      const resumedMemory = new Uint8Array(resumed.memory.buffer);
      const restore = await inc.restore(snapshots[cut], resumedMemory, true, 'resumed');
      runStep(resumed, cut + 1);
      const after = await inc.capture(resumedMemory, cut + 2, cut + 2, 'resumed');
      expect(after.snapshot).toEqual(snapshots[cut + 1]);
      postRestore.push({
        strategy,
        step: cut + 2,
        restoreMs: restore.restoreTimeMs,
        incMs: after.telemetry.captureTimeMs,
        mode: after.telemetry.mode,
        hashedChunks: after.telemetry.hashedChunkCount,
      });
    }

    console.log(`GATE1_PHASE1=${JSON.stringify({ node: process.version, rows, postRestore })}`);
    console.log('strat step compute  fullCap   incCap mode         scan    hash hashed dirty');
    for (const r of rows) {
      console.log(
        `${String(r.strategy).padStart(5)} ${String(r.step).padStart(4)} ${fmt(r.computeMs)} ${fmt(r.fullMs)}  ${fmt(r.incMs)} ` +
          `${r.incMode.padEnd(11)} ${fmt(r.incScanMs)} ${fmt(r.incHashMs)} ${String(r.hashedChunks).padStart(6)} ${String(r.dirtyChunks).padStart(5)}`,
      );
    }
    for (const p of postRestore) {
      console.log(
        `post-restore strategy=${p.strategy} step=${p.step} restoreMs=${p.restoreMs.toFixed(2)} ` +
          `captureMs=${p.incMs.toFixed(2)} mode=${p.mode} hashed=${p.hashedChunks}`,
      );
    }
    expect(rows).toHaveLength(STEP_COUNT * 2);
  }, 180_000);

  it('phase 1b: worst case, every chunk dirty (synthetic 8 MiB)', async () => {
    const size = 8 * 1024 * 1024;
    const chunkCount = size / CHUNK_SIZE;
    const rounds = 10;
    const samples: Array<{ round: number; fullMs: number; incMs: number; incScanMs: number; hashed: number }> = [];

    const memory = new Uint8Array(size);
    for (let i = 0; i < size; i += 4096) memory[i] = 1;
    const inc = new Engine(new ChunkStore());
    const full = new Engine(new ChunkStore(), { maxBaselines: 0 });
    inc.markSafepoint();
    full.markSafepoint();
    await inc.capture(memory, 0, 0);
    await full.capture(memory, 0, 0);

    for (let round = 1; round <= rounds; round++) {
      // Touch the LAST byte of every chunk with a value never used before, so
      // the comparison has to read every word before finding the difference.
      for (let i = 0; i < size; i += CHUNK_SIZE) memory[i + CHUNK_SIZE - 1] = round;
      let a;
      let b;
      if (round % 2 === 0) {
        a = await inc.capture(memory, round, 0);
        b = await full.capture(memory, round, 0);
      } else {
        b = await full.capture(memory, round, 0);
        a = await inc.capture(memory, round, 0);
      }
      expect(a.telemetry.mode).toBe('incremental');
      expect(a.telemetry.hashedChunkCount).toBe(chunkCount);
      expect(a.snapshot).toEqual(b.snapshot);
      samples.push({
        round,
        fullMs: b.telemetry.captureTimeMs,
        incMs: a.telemetry.captureTimeMs,
        incScanMs: a.telemetry.scanTimeMs,
        hashed: a.telemetry.hashedChunkCount,
      });
    }
    console.log(`GATE1_WORST=${JSON.stringify({ node: process.version, samples })}`);
    for (const s of samples) {
      console.log(`worst round=${s.round} fullMs=${s.fullMs.toFixed(2)} incMs=${s.incMs.toFixed(2)} incScanMs=${s.incScanMs.toFixed(2)} hashed=${s.hashed}`);
    }
  }, 180_000);
});
