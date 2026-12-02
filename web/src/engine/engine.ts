/**
 * ChronoImage Engine: snapshot capture, restore, fork and telemetry.
 * 
 * Requirements: 2.1, 2.2, 2.3, 2.4, 3.1, 3.2, 3.3, 3.4, 5.1
 */

import { CHUNK_SIZE, ChunkStore, chunkMemory, isZeroChunk } from './chunk.js';

/**
 * Snapshot manifest: chunk hashes + metadata.
 */
export interface Snapshot {
  step: number;
  chunkHashes: string[];  // One hash per 4 KiB chunk
  effectLogCursor: number;  // Position in effect log
}

/**
 * Capture telemetry.
 */
export interface CaptureTelemetry {
  captureTimeMs: number;
  dirtyChunkCount: number;
  newPayloadBytes: number;
  manifestBytes: number;
}

/**
 * Restore telemetry.
 */
export interface RestoreTelemetry {
  restoreTimeMs: number;
  chunksWritten: number;
  bytesWritten: number;
}

/**
 * Engine errors.
 */
export class NotAtSafepointError extends Error {
  constructor() {
    super('Cannot capture: not at safepoint');
    this.name = 'NotAtSafepointError';
  }
}

export class RestoreError extends Error {
  constructor(message: string) {
    super(`Restore failed: ${message}`);
    this.name = 'RestoreError';
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * ChronoImage Engine.
 */
export class Engine {
  private store: ChunkStore;
  private atSafepoint = false;
  private lastSnapshot: Snapshot | null = null;

  constructor(store: ChunkStore) {
    this.store = store;
  }

  /**
   * Mark that the guest is at a safepoint (after a step returns).
   */
  markSafepoint(): void {
    this.atSafepoint = true;
  }

  /**
   * Mark that the guest is executing (not at safepoint).
   */
  markExecuting(): void {
    this.atSafepoint = false;
  }

  /**
   * Capture a snapshot of the guest memory.
   * Requirement 2.1: automatic capture after each step.
   * Requirement 2.2: 4 KiB chunks, SHA-256, dedup.
   * Requirement 2.3: telemetry (time, dirty chunks, payload bytes, manifest bytes).
   * Requirement 2.4: reject if not at safepoint.
   */
  async capture(
    memory: Uint8Array,
    step: number,
    effectLogCursor: number
  ): Promise<{ snapshot: Snapshot; telemetry: CaptureTelemetry }> {
    if (!this.atSafepoint) {
      throw new NotAtSafepointError();
    }

    const startTime = performance.now();
    const chunks = chunkMemory(memory);
    const chunkHashes: string[] = [];
    let dirtyCount = 0;
    let newPayloadBytes = 0;

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const { hash, isNew } = await this.store.put(chunk);
      chunkHashes.push(hash);

      // Check if this chunk differs from last snapshot (if any)
      if (!this.lastSnapshot || this.lastSnapshot.chunkHashes[i] !== hash) {
        dirtyCount++;
      }

      if (isNew && !isZeroChunk(chunk)) {
        newPayloadBytes += chunk.byteLength;
      }
    }

    const snapshot: Snapshot = {
      step,
      chunkHashes,
      effectLogCursor,
    };

    // Manifest size: JSON encoding
    const manifestBytes = JSON.stringify(snapshot).length;

    const captureTimeMs = performance.now() - startTime;
    this.lastSnapshot = snapshot;

    return {
      snapshot,
      telemetry: {
        captureTimeMs,
        dirtyChunkCount: dirtyCount,
        newPayloadBytes,
        manifestBytes,
      },
    };
  }

  /**
   * Restore a snapshot into memory.
   * Requirement 3.1: memory is set here. The guest's own step counter lives in
   *   guest memory, so it is restored with it. The Runtime applies
   *   `snapshot.step` and `snapshot.effectLogCursor` to its own bookkeeping.
   * Requirement 3.3: live diff-write (only changed chunks).
   * Requirement 3.4: no partial state. Every chunk is resolved and validated
   *   before the first byte is written, and the write phase is synchronous
   *   (no await), so a failure leaves `target` untouched.
   */
  async restore(
    snapshot: Snapshot,
    target: Uint8Array,
    fullWrite: boolean = false
  ): Promise<RestoreTelemetry> {
    const startTime = performance.now();

    const expectedSize = snapshot.chunkHashes.length * CHUNK_SIZE;
    if (target.byteLength < expectedSize) {
      throw new RestoreError(
        `Target memory too small: ${target.byteLength} < ${expectedSize}`
      );
    }

    // Phase 1: resolve every chunk. Throws before any write.
    const zeroHash = await this.store.getZeroChunkHash();
    const sources: Array<Uint8Array | null> = new Array(snapshot.chunkHashes.length);
    for (let i = 0; i < snapshot.chunkHashes.length; i++) {
      const hash = snapshot.chunkHashes[i];
      if (hash === zeroHash) {
        sources[i] = null; // zero chunk
        continue;
      }
      const chunk = this.store.get(hash);
      if (!chunk) {
        throw new RestoreError(`Missing chunk at index ${i}, hash ${hash}`);
      }
      if (chunk.byteLength !== CHUNK_SIZE) {
        throw new RestoreError(
          `Chunk at index ${i} has ${chunk.byteLength} bytes, expected ${CHUNK_SIZE}`
        );
      }
      sources[i] = chunk;
    }

    // Phase 2: write. Synchronous, so nothing can interleave with it.
    let chunksWritten = 0;
    let bytesWritten = 0;
    for (let i = 0; i < sources.length; i++) {
      const offset = i * CHUNK_SIZE;
      const targetChunk = target.subarray(offset, offset + CHUNK_SIZE);
      const source = sources[i];

      if (source === null) {
        if (fullWrite || !isZeroChunk(targetChunk)) {
          targetChunk.fill(0);
          chunksWritten++;
          bytesWritten += CHUNK_SIZE;
        }
        continue;
      }

      if (fullWrite || !bytesEqual(targetChunk, source)) {
        targetChunk.set(source);
        chunksWritten++;
        bytesWritten += source.byteLength;
      }
    }

    const restoreTimeMs = performance.now() - startTime;
    return {
      restoreTimeMs,
      chunksWritten,
      bytesWritten,
    };
  }

  /**
   * Fork: create a new snapshot that references the same chunks.
   * Requirement 5.1: branches reference parent snapshot without copying chunks.
   */
  fork(parent: Snapshot, newStep: number, effectLogCursor: number): Snapshot {
    return {
      step: newStep,
      chunkHashes: [...parent.chunkHashes], // shallow copy of hashes
      effectLogCursor,
    };
  }

  /**
   * Reset last snapshot (useful for starting a new run).
   */
  resetLastSnapshot(): void {
    this.lastSnapshot = null;
  }
}
