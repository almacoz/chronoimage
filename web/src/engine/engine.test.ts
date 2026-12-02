import { describe, it, expect, beforeEach } from 'vitest';
import { Engine, NotAtSafepointError, RestoreError } from './engine.js';
import { ChunkStore, CHUNK_SIZE } from './chunk.js';

describe('Engine', () => {
  let store: ChunkStore;
  let engine: Engine;

  beforeEach(() => {
    store = new ChunkStore();
    engine = new Engine(store);
  });

  describe('capture', () => {
    it('rejects capture when not at safepoint', async () => {
      const memory = new Uint8Array(CHUNK_SIZE);
      await expect(engine.capture(memory, 0, 0)).rejects.toThrow(NotAtSafepointError);
    });

    it('captures a snapshot when at safepoint', async () => {
      engine.markSafepoint();
      const memory = new Uint8Array(CHUNK_SIZE);
      memory[0] = 42;

      const { snapshot, telemetry } = await engine.capture(memory, 1, 0);

      expect(snapshot.step).toBe(1);
      expect(snapshot.chunkHashes).toHaveLength(1);
      expect(snapshot.effectLogCursor).toBe(0);
      expect(telemetry.captureTimeMs).toBeGreaterThan(0);
      expect(telemetry.dirtyChunkCount).toBe(1);
      expect(telemetry.newPayloadBytes).toBe(CHUNK_SIZE);
      expect(telemetry.manifestBytes).toBeGreaterThan(0);
    });

    it('deduplicates identical chunks', async () => {
      engine.markSafepoint();
      const memory = new Uint8Array(CHUNK_SIZE * 2);
      memory[0] = 42;
      memory[CHUNK_SIZE] = 42;

      const { telemetry: telemetry1 } = await engine.capture(memory, 1, 0);
      expect(telemetry1.newPayloadBytes).toBe(CHUNK_SIZE); // Only one unique chunk stored

      // Second capture with same data
      const { telemetry: telemetry2 } = await engine.capture(memory, 2, 0);
      expect(telemetry2.newPayloadBytes).toBe(0); // All chunks already in store
      expect(telemetry2.dirtyChunkCount).toBe(0); // No changes from last snapshot
    });

    it('detects dirty chunks between snapshots', async () => {
      engine.markSafepoint();
      const memory = new Uint8Array(CHUNK_SIZE * 2);
      memory[0] = 1;

      await engine.capture(memory, 1, 0);

      // Change second chunk only
      memory[CHUNK_SIZE] = 2;

      const { telemetry } = await engine.capture(memory, 2, 0);
      expect(telemetry.dirtyChunkCount).toBe(1); // Only second chunk dirty
    });

    it('handles zero chunks without storing them', async () => {
      engine.markSafepoint();
      const memory = new Uint8Array(CHUNK_SIZE); // All zeros

      const { telemetry } = await engine.capture(memory, 1, 0);
      expect(telemetry.newPayloadBytes).toBe(0); // Zero chunk not stored
      expect(store.size()).toBe(0); // No chunks in store
    });
  });

  describe('restore', () => {
    it('restores a snapshot into memory (full write)', async () => {
      engine.markSafepoint();
      const memory = new Uint8Array(CHUNK_SIZE);
      memory[0] = 42;
      memory[100] = 99;

      const { snapshot } = await engine.capture(memory, 1, 0);

      // Clear memory and restore
      const target = new Uint8Array(CHUNK_SIZE);
      const telemetry = await engine.restore(snapshot, target, true);

      expect(target[0]).toBe(42);
      expect(target[100]).toBe(99);
      expect(telemetry.chunksWritten).toBe(1);
      expect(telemetry.bytesWritten).toBe(CHUNK_SIZE);
      expect(telemetry.restoreTimeMs).toBeGreaterThan(0);
    });

    it('restores only changed chunks (diff write)', async () => {
      engine.markSafepoint();
      const memory = new Uint8Array(CHUNK_SIZE * 2);
      memory[0] = 1;
      memory[CHUNK_SIZE] = 2;

      const { snapshot } = await engine.capture(memory, 1, 0);

      // Target already has first chunk correct
      const target = new Uint8Array(CHUNK_SIZE * 2);
      target[0] = 1;

      const telemetry = await engine.restore(snapshot, target, false);

      expect(target[0]).toBe(1);
      expect(target[CHUNK_SIZE]).toBe(2);
      expect(telemetry.chunksWritten).toBe(1); // Only second chunk written
    });

    it('throws RestoreError if target memory is too small', async () => {
      engine.markSafepoint();
      const memory = new Uint8Array(CHUNK_SIZE * 2);
      const { snapshot } = await engine.capture(memory, 1, 0);

      const target = new Uint8Array(CHUNK_SIZE); // Too small
      await expect(engine.restore(snapshot, target, true)).rejects.toThrow(RestoreError);
    });

    it('leaves target untouched when a later chunk is missing (no partial restore)', async () => {
      engine.markSafepoint();
      const memory = new Uint8Array(CHUNK_SIZE * 3);
      memory[0] = 1;
      memory[CHUNK_SIZE] = 2;
      memory[CHUNK_SIZE * 2] = 3;
      const { snapshot } = await engine.capture(memory, 1, 0);

      // Corrupt the manifest: last chunk points at a hash that is not in the store.
      const broken = { ...snapshot, chunkHashes: [...snapshot.chunkHashes] };
      broken.chunkHashes[2] = 'f'.repeat(64);

      const target = new Uint8Array(CHUNK_SIZE * 3).fill(99);
      const before = target.slice();

      for (const fullWrite of [true, false]) {
        await expect(engine.restore(broken, target, fullWrite)).rejects.toThrow(RestoreError);
        expect(target).toEqual(before);
      }
    });

    it('leaves target untouched when a stored chunk has the wrong size', async () => {
      engine.markSafepoint();
      const memory = new Uint8Array(CHUNK_SIZE * 2);
      memory[0] = 1;
      const { snapshot } = await engine.capture(memory, 1, 0);

      const { hash: shortHash } = await store.put(new Uint8Array([1, 2, 3]));
      const broken = { ...snapshot, chunkHashes: [snapshot.chunkHashes[0], shortHash] };

      const target = new Uint8Array(CHUNK_SIZE * 2).fill(7);
      const before = target.slice();
      await expect(engine.restore(broken, target, true)).rejects.toThrow(RestoreError);
      expect(target).toEqual(before);
    });

    it('restores zero chunks', async () => {
      engine.markSafepoint();
      const memory = new Uint8Array(CHUNK_SIZE * 2);
      memory[0] = 1; // First chunk non-zero
      // Second chunk all zeros

      const { snapshot } = await engine.capture(memory, 1, 0);

      const target = new Uint8Array(CHUNK_SIZE * 2);
      target.fill(99); // Fill with non-zero

      await engine.restore(snapshot, target, true);

      expect(target[0]).toBe(1);
      expect(target[CHUNK_SIZE]).toBe(0); // Zero chunk restored
      expect(target[CHUNK_SIZE + 1]).toBe(0);
    });
  });

  describe('fork', () => {
    it('creates a new snapshot referencing parent chunks', async () => {
      engine.markSafepoint();
      const memory = new Uint8Array(CHUNK_SIZE);
      memory[0] = 42;

      const { snapshot: parent } = await engine.capture(memory, 1, 0);
      const child = engine.fork(parent, 1, 0);

      expect(child.step).toBe(1);
      expect(child.chunkHashes).toEqual(parent.chunkHashes);
      expect(child.chunkHashes).not.toBe(parent.chunkHashes); // Shallow copy
      expect(child.effectLogCursor).toBe(0);
    });

    it('child and parent reference same chunks in store', async () => {
      engine.markSafepoint();
      const memory = new Uint8Array(CHUNK_SIZE);
      memory[0] = 42;

      const { snapshot: parent } = await engine.capture(memory, 1, 0);
      const child = engine.fork(parent, 1, 0);

      // Restore both: should read same chunks
      const parentTarget = new Uint8Array(CHUNK_SIZE);
      const childTarget = new Uint8Array(CHUNK_SIZE);

      await engine.restore(parent, parentTarget, true);
      await engine.restore(child, childTarget, true);

      expect(childTarget[0]).toBe(42);
      expect(childTarget).toEqual(parentTarget);
    });
  });

  describe('safepoint tracking', () => {
    it('starts not at safepoint', async () => {
      const memory = new Uint8Array(CHUNK_SIZE);
      await expect(engine.capture(memory, 0, 0)).rejects.toThrow(NotAtSafepointError);
    });

    it('markSafepoint allows capture', async () => {
      engine.markSafepoint();
      const memory = new Uint8Array(CHUNK_SIZE);
      await expect(engine.capture(memory, 0, 0)).resolves.toBeDefined();
    });

    it('markExecuting disallows capture', async () => {
      engine.markSafepoint();
      engine.markExecuting();
      const memory = new Uint8Array(CHUNK_SIZE);
      await expect(engine.capture(memory, 0, 0)).rejects.toThrow(NotAtSafepointError);
    });
  });
});
