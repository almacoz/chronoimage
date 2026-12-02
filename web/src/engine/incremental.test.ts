import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CHUNK_SIZE, ChunkStore, dirtyChunkIndices, hashChunk } from './chunk.js';
import { CaptureInProgressError, Engine, RestoreError, type Snapshot } from './engine.js';

const CHUNKS = 8;

function makeEngine(maxBaselines?: number): { engine: Engine; store: ChunkStore } {
  const store = new ChunkStore();
  const engine = new Engine(store, maxBaselines === undefined ? {} : { maxBaselines });
  engine.markSafepoint();
  return { engine, store };
}

async function referenceHashes(memory: Uint8Array): Promise<string[]> {
  const hashes: string[] = [];
  for (let offset = 0; offset < memory.byteLength; offset += CHUNK_SIZE) {
    hashes.push(await hashChunk(memory.subarray(offset, offset + CHUNK_SIZE)));
  }
  return hashes;
}

describe('dirtyChunkIndices', () => {
  it('matches a byte-by-byte reference for aligned and unaligned views', () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: CHUNK_SIZE * 3, maxLength: CHUNK_SIZE * 3 }),
        fc.array(fc.nat(CHUNK_SIZE * 3 - 1), { maxLength: 6 }),
        fc.integer({ min: 0, max: 3 }),
        (base, flips, shift) => {
          const length = CHUNK_SIZE * 3 - 4;
          const backingA = new Uint8Array(CHUNK_SIZE * 3 + 4);
          const backingB = new Uint8Array(CHUNK_SIZE * 3 + 4);
          backingA.set(base);
          backingB.set(base);
          for (const position of flips) backingB[position] ^= 0xff;
          const a = backingA.subarray(shift, shift + length);
          const b = backingB.subarray(shift, shift + length);

          const expected: number[] = [];
          for (let start = 0; start < length; start += CHUNK_SIZE) {
            const end = Math.min(start + CHUNK_SIZE, length);
            for (let i = start; i < end; i++) {
              if (a[i] !== b[i]) {
                expected.push(start / CHUNK_SIZE);
                break;
              }
            }
          }
          expect(dirtyChunkIndices(a, b)).toEqual(expected);
        },
      ),
    );
  });
});

describe('incremental capture', () => {
  it('first capture is full, later captures hash only changed chunks', async () => {
    const { engine } = makeEngine();
    const memory = new Uint8Array(CHUNK_SIZE * CHUNKS);
    memory[5] = 1;

    const first = await engine.capture(memory, 1, 0);
    expect(first.telemetry.mode).toBe('full');
    expect(first.telemetry.hashedChunkCount).toBe(CHUNKS);
    expect(first.telemetry.dirtyChunkCount).toBe(CHUNKS);

    const unchanged = await engine.capture(memory, 2, 0);
    expect(unchanged.telemetry.mode).toBe('incremental');
    expect(unchanged.telemetry.hashedChunkCount).toBe(0);
    expect(unchanged.telemetry.dirtyChunkCount).toBe(0);
    expect(unchanged.snapshot.chunkHashes).toEqual(first.snapshot.chunkHashes);

    memory[CHUNK_SIZE * 3 + 17] = 9;
    const oneByte = await engine.capture(memory, 3, 0);
    expect(oneByte.telemetry.mode).toBe('incremental');
    expect(oneByte.telemetry.hashedChunkCount).toBe(1);
    expect(oneByte.telemetry.dirtyChunkCount).toBe(1);
    expect(oneByte.snapshot.chunkHashes).toEqual(await referenceHashes(memory));
  });

  it('a chunk changed and reverted gets its original hash back', async () => {
    const { engine } = makeEngine();
    const memory = new Uint8Array(CHUNK_SIZE * CHUNKS);
    memory[0] = 1;
    const original = await engine.capture(memory, 1, 0);

    memory[CHUNK_SIZE] = 2;
    await engine.capture(memory, 2, 0);
    memory[CHUNK_SIZE] = 0;
    const reverted = await engine.capture(memory, 3, 0);

    expect(reverted.snapshot.chunkHashes).toEqual(original.snapshot.chunkHashes);
    expect(reverted.telemetry.dirtyChunkCount).toBe(1);
  });

  it('manifest shape and size are identical in full and incremental mode', async () => {
    const memory = new Uint8Array(CHUNK_SIZE * CHUNKS);
    memory[100] = 3;
    const incremental = makeEngine();
    await incremental.engine.capture(memory, 1, 0);
    memory[CHUNK_SIZE * 2] = 4;
    const inc = await incremental.engine.capture(memory, 2, 7);

    const full = makeEngine(0);
    const ref = await full.engine.capture(memory, 2, 7);

    expect(inc.telemetry.mode).toBe('incremental');
    expect(ref.telemetry.mode).toBe('full');
    expect(inc.snapshot).toEqual(ref.snapshot);
    expect(Object.keys(inc.snapshot).sort()).toEqual(['chunkHashes', 'effectLogCursor', 'step']);
    expect(inc.telemetry.manifestBytes).toBe(ref.telemetry.manifestBytes);
  });

  it('snapshot is the memory at call time, even if memory mutates before it resolves', async () => {
    const { engine, store } = makeEngine();
    const memory = new Uint8Array(CHUNK_SIZE * CHUNKS);
    memory[0] = 1;
    await engine.capture(memory, 1, 0);

    memory[CHUNK_SIZE] = 2;
    const atCall = memory.slice();
    const pending = engine.capture(memory, 2, 0);
    memory.fill(0xee); // mutate before the async hashing finishes
    const { snapshot } = await pending;

    expect(snapshot.chunkHashes).toEqual(await referenceHashes(atCall));
    expect(store.get(snapshot.chunkHashes[1])).toEqual(atCall.subarray(CHUNK_SIZE, CHUNK_SIZE * 2));

    // The shadow must hold the call-time bytes too: the next capture sees every chunk as dirty.
    const next = await engine.capture(memory, 3, 0);
    expect(next.telemetry.mode).toBe('incremental');
    expect(next.telemetry.hashedChunkCount).toBe(CHUNKS);
    expect(next.snapshot.chunkHashes).toEqual(await referenceHashes(memory));
  });

  it('a failed capture commits nothing and the next capture is still correct', async () => {
    const store = new ChunkStore();
    const engine = new Engine(store);
    engine.markSafepoint();
    const memory = new Uint8Array(CHUNK_SIZE * CHUNKS);
    memory[0] = 1;
    const first = await engine.capture(memory, 1, 0);

    memory[CHUNK_SIZE * 4] = 5;
    const realPut = store.put.bind(store);
    store.put = async () => {
      throw new Error('simulated store failure');
    };
    await expect(engine.capture(memory, 2, 0)).rejects.toThrow('simulated store failure');
    store.put = realPut;

    const retry = await engine.capture(memory, 2, 0);
    expect(retry.telemetry.mode).toBe('incremental');
    expect(retry.telemetry.dirtyChunkCount).toBe(1); // still relative to `first`
    expect(retry.snapshot.chunkHashes).toEqual(await referenceHashes(memory));
    expect(retry.snapshot.chunkHashes[0]).toBe(first.snapshot.chunkHashes[0]);
  });

  it('rejects a concurrent capture on the same branch, allows other branches', async () => {
    const { engine } = makeEngine();
    const a = new Uint8Array(CHUNK_SIZE * CHUNKS);
    const b = new Uint8Array(CHUNK_SIZE * CHUNKS);
    const pending = engine.capture(a, 1, 0, 'a');
    await expect(engine.capture(a, 1, 0, 'a')).rejects.toThrow(CaptureInProgressError);
    await expect(engine.capture(b, 1, 0, 'b')).resolves.toBeDefined();
    await pending;
    await expect(engine.capture(a, 2, 0, 'a')).resolves.toBeDefined();
  });

  it('keeps baselines per branch, so branches never reuse each other’s hashes', async () => {
    const { engine } = makeEngine();
    const a = new Uint8Array(CHUNK_SIZE * CHUNKS);
    const b = new Uint8Array(CHUNK_SIZE * CHUNKS);
    a[0] = 1;
    b[0] = 2;
    await engine.capture(a, 1, 0, 'a');
    await engine.capture(b, 1, 0, 'b');

    a[CHUNK_SIZE] = 3;
    const nextA = await engine.capture(a, 2, 0, 'a');
    expect(nextA.telemetry.dirtyChunkCount).toBe(1);
    expect(nextA.snapshot.chunkHashes).toEqual(await referenceHashes(a));

    const nextB = await engine.capture(b, 2, 0, 'b');
    expect(nextB.telemetry.dirtyChunkCount).toBe(0);
    expect(nextB.snapshot.chunkHashes).toEqual(await referenceHashes(b));
  });

  it('evicts the least recently used shadow; a miss falls back to a full capture', async () => {
    const { engine } = makeEngine(2);
    const memories = ['a', 'b', 'c'].map((_, i) => {
      const m = new Uint8Array(CHUNK_SIZE * CHUNKS);
      m[0] = i + 1;
      return m;
    });
    await engine.capture(memories[0], 1, 0, 'a');
    await engine.capture(memories[1], 1, 0, 'b');
    await engine.capture(memories[2], 1, 0, 'c');
    expect(engine.baselineCount()).toBe(2);

    memories[0][CHUNK_SIZE * 2] = 7;
    const evicted = await engine.capture(memories[0], 2, 0, 'a');
    expect(evicted.telemetry.mode).toBe('full');
    expect(evicted.telemetry.hashedChunkCount).toBe(CHUNKS);
    // Dirty count still comes from the kept hashes, so the heatmap stays right.
    expect(evicted.telemetry.dirtyChunkCount).toBe(1);
    expect(evicted.snapshot.chunkHashes).toEqual(await referenceHashes(memories[0]));
    expect(engine.baselineCount()).toBe(2);
  });

  it('maxBaselines: 0 always captures in full mode', async () => {
    const { engine } = makeEngine(0);
    const memory = new Uint8Array(CHUNK_SIZE * CHUNKS);
    await engine.capture(memory, 1, 0);
    const second = await engine.capture(memory, 2, 0);
    expect(second.telemetry.mode).toBe('full');
    expect(second.telemetry.dirtyChunkCount).toBe(0);
    expect(engine.baselineCount()).toBe(0);
  });

  it('restore with a branch id makes the next capture incremental and relative to the restored snapshot', async () => {
    const { engine } = makeEngine();
    const memory = new Uint8Array(CHUNK_SIZE * CHUNKS);
    memory[0] = 1;
    const s1 = await engine.capture(memory, 1, 0, 'source');

    const target = new Uint8Array(CHUNK_SIZE * CHUNKS).fill(3);
    await engine.restore(s1.snapshot, target, true, 'restored');
    target[CHUNK_SIZE * 5] = 8;
    const next = await engine.capture(target, 2, 0, 'restored');

    expect(next.telemetry.mode).toBe('incremental');
    expect(next.telemetry.hashedChunkCount).toBe(1);
    expect(next.telemetry.dirtyChunkCount).toBe(1);
    expect(next.snapshot.chunkHashes).toEqual(await referenceHashes(target));
  });

  it('a failed restore leaves the branch baseline unchanged', async () => {
    const { engine } = makeEngine();
    const memory = new Uint8Array(CHUNK_SIZE * CHUNKS);
    memory[0] = 1;
    const good = await engine.capture(memory, 1, 0, 'x');

    const broken: Snapshot = { ...good.snapshot, chunkHashes: [...good.snapshot.chunkHashes] };
    broken.chunkHashes[CHUNKS - 1] = 'f'.repeat(64);
    await expect(engine.restore(broken, memory, false, 'x')).rejects.toThrow(RestoreError);

    const after = await engine.capture(memory, 2, 0, 'x');
    expect(after.telemetry.mode).toBe('incremental');
    expect(after.telemetry.dirtyChunkCount).toBe(0);
    expect(after.snapshot.chunkHashes).toEqual(good.snapshot.chunkHashes);
  });
});

/**
 * Differential property: for any sequence of writes, captures and restores,
 * the incremental engine produces exactly the snapshots and telemetry counts
 * of an engine that always captures in full mode.
 */
describe('incremental capture is equivalent to full capture (property)', () => {
  type Op =
    | { kind: 'write'; offset: number; bytes: number[] }
    | { kind: 'capture' }
    | { kind: 'restore'; pick: number; fullWrite: boolean };

  const opArb: fc.Arbitrary<Op> = fc.oneof(
    fc.record({
      kind: fc.constant('write' as const),
      offset: fc.nat(CHUNK_SIZE * CHUNKS - 1),
      bytes: fc.array(fc.integer({ min: 0, max: 255 }), { minLength: 1, maxLength: 32 }),
    }),
    fc.constant({ kind: 'capture' as const }),
    fc.record({ kind: fc.constant('restore' as const), pick: fc.nat(), fullWrite: fc.boolean() }),
  );

  it('same chunkHashes, dirty counts and new payload bytes', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 25 }), async ops => {
        const inc = makeEngine();
        const ref = makeEngine(0);
        const memInc = new Uint8Array(CHUNK_SIZE * CHUNKS);
        const memRef = new Uint8Array(CHUNK_SIZE * CHUNKS);
        const snapsInc: Snapshot[] = [];
        const snapsRef: Snapshot[] = [];

        for (const op of ops) {
          if (op.kind === 'write') {
            const bytes = op.bytes.slice(0, memInc.byteLength - op.offset);
            memInc.set(bytes, op.offset);
            memRef.set(bytes, op.offset);
          } else if (op.kind === 'capture') {
            const a = await inc.engine.capture(memInc, snapsInc.length, 0);
            const b = await ref.engine.capture(memRef, snapsRef.length, 0);
            expect(a.snapshot).toEqual(b.snapshot);
            expect(a.telemetry.dirtyChunkCount).toBe(b.telemetry.dirtyChunkCount);
            expect(a.telemetry.newPayloadBytes).toBe(b.telemetry.newPayloadBytes);
            expect(a.telemetry.manifestBytes).toBe(b.telemetry.manifestBytes);
            expect(a.snapshot.chunkHashes).toEqual(await referenceHashes(memInc));
            snapsInc.push(a.snapshot);
            snapsRef.push(b.snapshot);
          } else if (snapsInc.length > 0) {
            const k = op.pick % snapsInc.length;
            await inc.engine.restore(snapsInc[k], memInc, op.fullWrite, 'main');
            await ref.engine.restore(snapsRef[k], memRef, op.fullWrite, 'main');
            expect(memInc).toEqual(memRef);
          }
        }
      }),
      { numRuns: 60 },
    );
  });
});
