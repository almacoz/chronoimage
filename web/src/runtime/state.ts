/**
 * Parser for the guest state block (layout v2, see guest/README.md).
 * Pure: takes the raw bytes of the block, from live memory or from a snapshot.
 */

export const STATE_LAYOUT_VERSION = 2;
export const STATE_BLOCK_BYTES = 1056;
const TERM_ENTRY_BYTES = 40;
/** How many terms the agent keeps ranked (its "top 10"), read by the page instead of writing the number again. */
export const TOP_TERMS = 10;

export interface TopTerm {
  term: string;
  score: number;
  degree: number;
}

export interface StateCounters {
  tokensProcessed: number;
  newTermsInserted: number;
  tableProbes: number;
  edgesAdded: number;
  propagationRounds: number;
  stopwordDrops: number;
  tableFullDrops: number;
  edgeListFullDrops: number;
  edgeDedupFullDrops: number;
}

export interface GuestState {
  /** Segments processed. */
  step: number;
  vocabularySize: number;
  topTerms: TopTerm[];
  summaryCount: number;
  counters: StateCounters;
}

export function parseStateBlock(bytes: Uint8Array): GuestState {
  if (bytes.byteLength < STATE_BLOCK_BYTES) {
    throw new RangeError(`State block is ${bytes.byteLength} bytes, expected ${STATE_BLOCK_BYTES}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, STATE_BLOCK_BYTES);
  const u32 = (offset: number) => view.getUint32(offset, true);
  const decoder = new TextDecoder();
  const topTerms: TopTerm[] = [];
  for (let i = 0; i < TOP_TERMS; i++) {
    const offset = 8 + i * TERM_ENTRY_BYTES;
    const raw = bytes.subarray(offset, offset + 32);
    let length = 0;
    while (length < 32 && raw[length] !== 0) length++;
    if (length === 0) continue;
    topTerms.push({ term: decoder.decode(raw.subarray(0, length)), score: u32(offset + 32), degree: u32(offset + 36) });
  }
  return {
    step: u32(0),
    vocabularySize: u32(4),
    topTerms,
    summaryCount: u32(408),
    counters: {
      tokensProcessed: u32(412),
      newTermsInserted: u32(416),
      tableProbes: u32(420),
      edgesAdded: u32(424),
      propagationRounds: u32(428),
      stopwordDrops: u32(432),
      tableFullDrops: u32(436),
      edgeListFullDrops: u32(440),
      edgeDedupFullDrops: u32(444),
    },
  };
}

export interface GuestConfig {
  strategy: number;
  workFactor: number;
}

/** Config block: two little-endian u32 (strategy, work_factor). */
export function parseConfigBlock(bytes: Uint8Array): GuestConfig {
  if (bytes.byteLength < 8) throw new RangeError(`Config block is ${bytes.byteLength} bytes, expected 8`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, 8);
  return { strategy: view.getUint32(0, true), workFactor: view.getUint32(4, true) };
}
