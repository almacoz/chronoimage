/**
 * Chunk utilities for ChronoImage Engine.
 * Fixed 4 KiB chunks, SHA-256 hashing, deduplication.
 */

export const CHUNK_SIZE = 4096; // 4 KiB

/**
 * Compute SHA-256 hash of a chunk and return as hex string.
 */
export async function hashChunk(data: Uint8Array): Promise<string> {
  const buffer = new ArrayBuffer(data.byteLength);
  new Uint8Array(buffer).set(data);
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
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
  private zeroChunkHash: string | null = null;

  constructor() {}

  /**
   * Get the hash for the zero chunk (lazy compute).
   */
  async getZeroChunkHash(): Promise<string> {
    if (!this.zeroChunkHash) {
      const zeroChunk = new Uint8Array(CHUNK_SIZE);
      this.zeroChunkHash = await hashChunk(zeroChunk);
    }
    return this.zeroChunkHash;
  }

  /**
   * Store a chunk. Returns (hash, is_new).
   * Zero chunks are not stored (always return existing).
   */
  async put(data: Uint8Array): Promise<{ hash: string; isNew: boolean }> {
    const hash = await hashChunk(data);
    const zeroHash = await this.getZeroChunkHash();

    if (hash === zeroHash) {
      // Zero chunk: never store
      return { hash, isNew: false };
    }

    if (this.chunks.has(hash)) {
      return { hash, isNew: false };
    }

    // Clone the chunk to avoid holding a view into a larger buffer
    this.chunks.set(hash, new Uint8Array(data));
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
