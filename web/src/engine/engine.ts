/**
 * ChronoImage Engine: snapshot capture, restore, fork and telemetry.
 * 
 * Requirements: 2.1, 2.2, 2.3, 2.4, 3.1, 3.2, 3.3, 3.4, 5.1
 */

import { CHUNK_SIZE, ChunkStore, chunkMemory, hashChunk, isZeroChunk } from './chunk.js';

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
   * Requirement 3.1: set memory, step, effect-log cursor.
   * Requirement 3.3: live diff-write (only changed chunks).
   * Requirement 3.4: on failure, discard instance (caller's responsibility).
   */
  async restore(
    snapshot: Snapshot,
    target: Uint8Array,
    fullWrite: boolean = false
  ): Promise<RestoreTelemetry> {
    const startTime = performance.now();
    let chunksWritten = 0;
    let bytesWritten = 0;

    const expectedSize = snapshot.chunkHashes.length * CHUNK_SIZE;
    if (target.byteLength < expectedSize) {
      throw new RestoreError(
        `Target memory too small: ${target.byteLength} < ${expectedSize}`
      );
    }

    for (let i = 0; i < snapshot.chunkHashes.length; i++) {
      const hash = snapshot.chunkHashes[i];
      const offset = i * CHUNK_SIZE;
      const targetChunk = target.subarray(offset, offset + CHUNK_SIZE);

      // Check if this chunk is the zero chunk
      const isZero = await this.store.isZeroHash(hash);
      if (isZero) {
        // Zero chunk: write zeros if fullWrite or if current chunk differs
        if (fullWrite || !isZeroChunk(targetChunk)) {
          targetChunk.fill(0);
          chunksWritten++;
          bytesWritten += CHUNK_SIZE;
        }
        continue;
      }

      // Non-zero chunk: retrieve from store
      const chunk = this.store.get(hash);
      if (!chunk) {
        throw new RestoreError(`Missing chunk at index ${i}, hash ${hash}`);
      }

      // Write if fullWrite or if chunk differs
      if (fullWrite) {
        targetChunk.set(chunk);
        chunksWritten++;
        bytesWritten += chunk.byteLength;
      } else {
        // Diff check: compare current with snapshot chunk
        let differs = false;
        for (let j = 0; j < chunk.byteLength; j++) {
          if (targetChunk[j] !== chunk[j]) {
            differs = true;
            break;
          }
        }
        if (differs) {
          targetChunk.set(chunk);
          chunksWritten++;
          bytesWritten += chunk.byteLength;
        }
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
