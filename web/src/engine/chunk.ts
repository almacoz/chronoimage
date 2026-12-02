/**
 * Chunk utilities for ChronoImage Engine.
 * Fixed 4 KiB chunks, SHA-256 hashing, deduplication.
 */

export const CHUNK_SIZE = 4096; // 4 KiB

/**
 * Compute SHA-256 hash of a chunk and return as hex string.
 */
/**
 * SHA-256 via Web Crypto (Gate 1: faster than synchronous JS SHA-256 here).
 * Browsers expose crypto.subtle only in a secure context (https or localhost).
 */
export async function sha256Hex(data: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('SHA-256 needs Web Crypto (crypto.subtle), which is only available in a secure context (https or localhost)');
  }
  const buffer = new ArrayBuffer(data.byteLength);
  new Uint8Array(buffer).set(data);
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

export function hashChunk(data: Uint8Array): Promise<string> {
  return sha256Hex(data);
}

function wordView(bytes: Uint8Array, offset: number, length: number): Uint32Array | null {
  const start = bytes.byteOffset + offset;
  if (start % 4 !== 0 || length % 4 !== 0) return null;
  return new Uint32Array(bytes.buffer, start, length / 4);
}

/**
 * Byte-exact equality of two equal-length arrays.
 * Compares 32-bit words when both are 4-byte aligned (measured in Gate 1:
 * a byte loop over 8 MiB is far slower than a word loop), bytes otherwise.
 */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const wa = wordView(a, 0, a.byteLength);
  const wb = wordView(b, 0, b.byteLength);
  if (wa && wb) {
    for (let i = 0; i < wa.length; i++) {
      if (wa[i] !== wb[i]) return false;
    }
    return true;
  }
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Indices of the CHUNK_SIZE chunks whose bytes differ between two
 * equal-length memories. Byte-exact; word loop when aligned.
 */
export function dirtyChunkIndices(current: Uint8Array, previous: Uint8Array): number[] {
  if (current.byteLength !== previous.byteLength) {
    throw new RangeError(`Length mismatch: ${current.byteLength} vs ${previous.byteLength}`);
  }
  const dirty: number[] = [];
  const wc = wordView(current, 0, current.byteLength);
  const wp = wordView(previous, 0, previous.byteLength);
  if (wc && wp) {
    const wordsPerChunk = CHUNK_SIZE / 4;
    for (let start = 0; start < wc.length; start += wordsPerChunk) {
      const end = Math.min(start + wordsPerChunk, wc.length);
      for (let i = start; i < end; i++) {
        if (wc[i] !== wp[i]) {
          dirty.push(start / wordsPerChunk);
          break;
        }
      }
    }
    return dirty;
  }
  for (let start = 0; start < current.byteLength; start += CHUNK_SIZE) {
    const end = Math.min(start + CHUNK_SIZE, current.byteLength);
    for (let i = start; i < end; i++) {
      if (current[i] !== previous[i]) {
        dirty.push(start / CHUNK_SIZE);
        break;
      }
    }
  }
  return dirty;
}

/**
 * Check if a chunk is all zeros.
 */
export function isZeroChunk(data: Uint8Array): boolean {
  for (let i = 0; i < data.length; i++) {
    if (data[i] !== 0) return false;
  }
  return true;
}

/**
 * Split memory into 4 KiB chunks.
 * Returns array of chunks (views into the memory buffer).
 */
export function chunkMemory(memory: Uint8Array): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < memory.length; offset += CHUNK_SIZE) {
    const end = Math.min(offset + CHUNK_SIZE, memory.length);
    chunks.push(memory.subarray(offset, end));
  }
  return chunks;
}

/**
 * ChunkStore: content-addressed storage with deduplication.
 * Zero chunks are never stored (implicit).
 */
export class ChunkStore {
  private chunks = new Map<string, Uint8Array>();
  // Promise is cached (not the value) so concurrent put() calls share one digest.
  private zeroChunkHash: Promise<string> | null = null;

  constructor() {}

  /**
   * Get the hash for the zero chunk (lazy compute).
   */
  getZeroChunkHash(): Promise<string> {
    if (!this.zeroChunkHash) {
      this.zeroChunkHash = hashChunk(new Uint8Array(CHUNK_SIZE));
    }
    return this.zeroChunkHash;
  }

  /**
   * Store a chunk. Returns (hash, is_new).
   * Zero chunks are not stored (always return existing).
   *
   * `data` is copied synchronously before the first await, so a caller that
   * passes a view into live memory cannot make the stored bytes differ from
   * the hashed bytes.
   */
  async put(data: Uint8Array): Promise<{ hash: string; isNew: boolean }> {
    const owned = new Uint8Array(data);
    const hash = await hashChunk(owned);
    const zeroHash = await this.getZeroChunkHash();

    if (hash === zeroHash) {
      // Zero chunk: never store
      return { hash, isNew: false };
    }

    if (this.chunks.has(hash)) {
      return { hash, isNew: false };
    }

    // Store the copy that was hashed, never the caller's view.
    this.chunks.set(hash, owned);
    return { hash, isNew: true };
  }

  /**
   * Retrieve a chunk by hash.
   * Returns null if not found (including zero chunk).
   */
  get(hash: string): Uint8Array | null {
    return this.chunks.get(hash) || null;
  }

  /**
   * Check if a hash is the zero chunk.
   */
  async isZeroHash(hash: string): Promise<boolean> {
    const zeroHash = await this.getZeroChunkHash();
    return hash === zeroHash;
  }

  /**
   * Get chunk count (excludes zero chunks).
   */
  size(): number {
    return this.chunks.size;
  }

  /**
   * Get total bytes stored (excludes zero chunks).
   */
  byteSize(): number {
    let total = 0;
    for (const chunk of this.chunks.values()) {
      total += chunk.byteLength;
    }
    return total;
  }

  /**
   * Clear all chunks.
   */
  clear(): void {
    this.chunks.clear();
  }
}
