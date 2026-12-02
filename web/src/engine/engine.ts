/**
 * ChronoImage Engine: snapshot capture, restore, fork and telemetry.
 * 
 * Requirements: 2.1, 2.2, 2.3, 2.4, 3.1, 3.2, 3.3, 3.4, 5.1
 */

import { CHUNK_SIZE, ChunkStore, bytesEqual, dirtyChunkIndices, isZeroChunk } from './chunk.js';

/** Branch id used when the caller does not name one. */
export const DEFAULT_BRANCH = 'main';

/**
 * Default number of shadow baselines kept (one per live guest instance:
 * the main run plus the two fork branches, plus one spare). This is a cache
 * size, not a correctness parameter: a miss costs one full capture.
 */
export const DEFAULT_MAX_BASELINES = 4;

export interface EngineOptions {
  /** Shadow baselines kept in memory (LRU). 0 disables incremental capture. */
  maxBaselines?: number;
}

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
  /** Chunks whose hash differs from the branch's previous snapshot (all, if none). */
  dirtyChunkCount: number;
  newPayloadBytes: number;
  /** UTF-8 byte length of the JSON manifest. */
  manifestBytes: number;
  /** 'full' when no valid shadow baseline existed for the branch. */
  mode: 'full' | 'incremental';
  /** Chunks passed through SHA-256 in this capture. */
  hashedChunkCount: number;
  /** Synchronous phase: full copy (full) or compare + copy of dirty chunks (incremental). */
  scanTimeMs: number;
  /** SHA-256 + ChunkStore.put of the hashed chunks. */
  hashTimeMs: number;
}

/**
 * Shadow baseline for one branch: an owned copy of the memory captured last
 * on that branch, plus the hash of every chunk of that copy.
 * Invariant: SHA-256(bytes[i*CHUNK_SIZE .. +CHUNK_SIZE]) === hashes[i].
 * Correctness of hash reuse depends only on this invariant, never on what
 * happened to the live memory since.
 */
interface Shadow {
  bytes: Uint8Array;
  hashes: readonly string[];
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

export class CaptureInProgressError extends Error {
  constructor(branchId: string) {
    super(`A capture or restore is already in progress on branch "${branchId}"`);
    this.name = 'CaptureInProgressError';
  }
}

/**
 * ChronoImage Engine.
 */
export class Engine {
  private store: ChunkStore;
  private atSafepoint = false;
  private readonly maxBaselines: number;
  /** Hashes of the last committed snapshot per branch. Small; never evicted. */
  private lastHashes = new Map<string, readonly string[]>();
  /** Evictable shadow copies (Map iteration order = LRU order, oldest first). */
  private shadows = new Map<string, Shadow>();
  /** Branches with a capture or restore in flight. */
  private busy = new Set<string>();

  constructor(store: ChunkStore, options: EngineOptions = {}) {
    this.store = store;
    this.maxBaselines = Math.max(0, options.maxBaselines ?? DEFAULT_MAX_BASELINES);
  }

  /** Number of shadow baselines currently held (for tests and telemetry). */
  baselineCount(): number {
    return this.shadows.size;
  }

  /** Forget everything about a branch (e.g. its instance was discarded). */
  dropBranch(branchId: string): void {
    this.lastHashes.delete(branchId);
    this.shadows.delete(branchId);
  }

  /**
   * Return the branch's shadow if it is usable for `memory`, refreshing its
   * LRU position. A shadow whose shape does not match is discarded.
   */
  private takeShadow(branchId: string, memory: Uint8Array): Shadow | null {
    const shadow = this.shadows.get(branchId);
    if (!shadow) return null;
    const lastHashes = this.lastHashes.get(branchId);
    const chunkCount = Math.ceil(memory.byteLength / CHUNK_SIZE);
    if (
      shadow.bytes.byteLength !== memory.byteLength ||
      shadow.hashes.length !== chunkCount ||
      shadow.hashes !== lastHashes
    ) {
      this.shadows.delete(branchId);
      return null;
    }
    this.shadows.delete(branchId);
    this.shadows.set(branchId, shadow);
    return shadow;
  }

  private storeShadow(branchId: string, shadow: Shadow): void {
    if (this.maxBaselines === 0) return;
    this.shadows.delete(branchId);
    this.shadows.set(branchId, shadow);
    while (this.shadows.size > this.maxBaselines) {
      const oldest = this.shadows.keys().next().value as string;
      this.shadows.delete(oldest);
    }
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
   *
   * The snapshot is the memory as it was when capture() was called: the scan
   * phase copies every byte it needs synchronously, before the first await,
   * so later mutation of `memory` cannot leak into this snapshot.
   *
   * Commit order (fixed):
   *   1. scan (sync): compare against the shadow, copy dirty chunks
   *      (full mode: copy all memory)
   *   2. hash + ChunkStore.put the copies (idempotent; a failure here leaves
   *      orphan chunks only, and the next capture retries)
   *   3. build the manifest and record it as the branch's last snapshot
   *      (logical commit)
   *   4. update the shadow from the copies. If this fails, the shadow is
   *      dropped and the next capture on this branch is full.
   * The manifest has the same shape and content in both modes.
   */
  async capture(
    memory: Uint8Array,
    step: number,
    effectLogCursor: number,
    branchId: string = DEFAULT_BRANCH,
  ): Promise<{ snapshot: Snapshot; telemetry: CaptureTelemetry }> {
    if (!this.atSafepoint) {
      throw new NotAtSafepointError();
    }
    if (this.busy.has(branchId)) {
      throw new CaptureInProgressError(branchId);
    }
    this.busy.add(branchId);
    try {
      return await this.captureLocked(memory, step, effectLogCursor, branchId);
    } finally {
      this.busy.delete(branchId);
    }
  }

  private async captureLocked(
    memory: Uint8Array,
    step: number,
    effectLogCursor: number,
    branchId: string,
  ): Promise<{ snapshot: Snapshot; telemetry: CaptureTelemetry }> {
    const startTime = performance.now();
    const chunkCount = Math.ceil(memory.byteLength / CHUNK_SIZE);
    const previousHashes = this.lastHashes.get(branchId) ?? null;
    const shadow = this.maxBaselines > 0 ? this.takeShadow(branchId, memory) : null;

    // 1. Scan (synchronous).
    let indices: number[];
    let copies: Uint8Array[];
    let fullCopy: Uint8Array | null = null;
    if (shadow) {
      indices = dirtyChunkIndices(memory, shadow.bytes);
      copies = indices.map(i => memory.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE));
    } else {
      fullCopy = memory.slice();
      indices = Array.from({ length: chunkCount }, (_, i) => i);
      copies = indices.map(i => fullCopy!.subarray(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE));
    }
    const scanEnd = performance.now();

    // 2. Hash + store.
    const chunkHashes: string[] = shadow ? shadow.hashes.slice() : new Array<string>(chunkCount);
    const results = await Promise.all(copies.map(copy => this.store.put(copy)));
    let newPayloadBytes = 0;
    for (let k = 0; k < indices.length; k++) {
      chunkHashes[indices[k]] = results[k].hash;
      if (results[k].isNew) newPayloadBytes += copies[k].byteLength;
    }
    const hashEnd = performance.now();

    // 3. Manifest (logical commit).
    const snapshot: Snapshot = { step, chunkHashes, effectLogCursor };
    const manifestBytes = new TextEncoder().encode(JSON.stringify(snapshot)).byteLength;
    let dirtyChunkCount = chunkCount;
    if (previousHashes && previousHashes.length === chunkCount) {
      dirtyChunkCount = 0;
      for (let i = 0; i < chunkCount; i++) {
        if (chunkHashes[i] !== previousHashes[i]) dirtyChunkCount++;
      }
    }
    const committedHashes: readonly string[] = chunkHashes.slice();
    this.lastHashes.set(branchId, committedHashes);

    // 4. Shadow update, from the copies (never from live memory).
    try {
      if (shadow) {
        for (let k = 0; k < indices.length; k++) {
          shadow.bytes.set(copies[k], indices[k] * CHUNK_SIZE);
        }
        this.storeShadow(branchId, { bytes: shadow.bytes, hashes: committedHashes });
      } else if (fullCopy) {
        this.storeShadow(branchId, { bytes: fullCopy, hashes: committedHashes });
      }
    } catch {
      this.shadows.delete(branchId);
    }

    const captureTimeMs = performance.now() - startTime;
    return {
      snapshot,
      telemetry: {
        captureTimeMs,
        dirtyChunkCount,
        newPayloadBytes,
        manifestBytes,
        mode: shadow ? 'incremental' : 'full',
        hashedChunkCount: indices.length,
        scanTimeMs: scanEnd - startTime,
        hashTimeMs: hashEnd - scanEnd,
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
    fullWrite: boolean = false,
    branchId?: string,
  ): Promise<RestoreTelemetry> {
    if (branchId === undefined) {
      return this.restoreLocked(snapshot, target, fullWrite, undefined);
    }
    if (this.busy.has(branchId)) {
      throw new CaptureInProgressError(branchId);
    }
    this.busy.add(branchId);
    try {
      return await this.restoreLocked(snapshot, target, fullWrite, branchId);
    } finally {
      this.busy.delete(branchId);
    }
  }

  /**
   * When `branchId` is given, a successful restore also makes the target the
   * branch's baseline: after the write phase the target is byte-identical to
   * the snapshot, so the snapshot's hashes describe it exactly and the next
   * capture on that branch can be incremental. A failed restore changes no
   * branch state.
   */
  private async restoreLocked(
    snapshot: Snapshot,
    target: Uint8Array,
    fullWrite: boolean,
    branchId: string | undefined,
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

    // Phase 3: branch baseline. Still synchronous with the write phase, so the
    // copy is exactly the restored snapshot.
    if (branchId !== undefined) {
      const hashes: readonly string[] = snapshot.chunkHashes.slice();
      this.lastHashes.set(branchId, hashes);
      this.shadows.delete(branchId);
      if (this.maxBaselines > 0 && target.byteLength === expectedSize) {
        try {
          this.storeShadow(branchId, { bytes: target.slice(), hashes });
        } catch {
          this.shadows.delete(branchId);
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
   * Reset per-branch capture state (useful for starting a new run).
   * The next capture on any branch is full. The chunk store is untouched.
   */
  resetLastSnapshot(): void {
    this.lastHashes.clear();
    this.shadows.clear();
  }
}
