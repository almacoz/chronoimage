/**
 * Host-side view of the agent's term table, for live editing in the Inspector
 * (as in Smalltalk-80: change the running image, then let it continue).
 *
 * The guest keeps its vocabulary in `terms.entries: [Option<Term>; 16384]`, an
 * open-addressing table keyed by `hash = hash * 31 + byte` over the lowercase
 * text, with linear probing (guest/src/lib.rs, add_term). Rust chooses the
 * field layout per build, so the offsets below belong to the frozen module
 * only (measured on it, Dec 2, 2026) and are verified at boot against the
 * guest's own state block after one real step (verifyTermLayout).
 */
import { FROZEN_MODULE_SHA256 } from './defaults.js';

export const TERM_TABLE = {
  moduleSha256: FROZEN_MODULE_SHA256,
  /** Byte offset of entries[0] in linear memory. */
  offset: 1_538_220,
  slots: 16_384,
  entrySize: 48,
  /** Option tag (u8, 1 = Some), text [u8; 32], score i32, degree u32, len u8. */
  field: { tag: 0, text: 4, score: 36, degree: 40, len: 44 },
} as const;

export const TERM_TABLE_BYTES = TERM_TABLE.slots * TERM_TABLE.entrySize;

export interface TermSlot {
  /** Slot index: the term's id in the guest (edges refer to it). */
  slot: number;
  term: string;
  score: number;
  degree: number;
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** All occupied slots of a term table region (TERM_TABLE_BYTES long, from entries[0]). */
export function readTerms(table: Uint8Array): TermSlot[] {
  const view = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const out: TermSlot[] = [];
  const { entrySize, field } = TERM_TABLE;
  for (let slot = 0; slot < TERM_TABLE.slots; slot++) {
    const base = slot * entrySize;
    if (table[base + field.tag] !== 1) continue;
    const len = table[base + field.len];
    out.push({
      slot,
      term: decoder.decode(table.subarray(base + field.text, base + field.text + len)),
      score: view.getInt32(base + field.score, true),
      degree: view.getUint32(base + field.degree, true),
    });
  }
  return out;
}

/** The guest's ranking: strategy 0 by degree, 1 by score; ties by slot, ascending. */
export function topTen(terms: TermSlot[], strategy: number): TermSlot[] {
  const key = (t: TermSlot) => (strategy === 0 ? t.degree : t.score);
  return [...terms].sort((a, b) => key(b) - key(a) || a.slot - b.slot).slice(0, 10);
}

/** A term the agent could have produced: 3 to 31 lowercase ASCII letters. */
export const TERM_PATTERN = /^[a-z]{3,31}$/;
export const SCORE_MAX = 2_147_483_647;

export interface TermPatch {
  name?: string;
  score?: number;
}

/**
 * Write a patch into one occupied slot of a table region, in place. The
 * caller validates the values; this only checks the slot is occupied.
 */
export function writeTerm(table: Uint8Array, slot: number, patch: TermPatch): void {
  const { entrySize, field } = TERM_TABLE;
  const base = slot * entrySize;
  if (table[base + field.tag] !== 1) throw new RangeError(`Slot ${slot} is empty`);
  if (patch.name !== undefined) {
    const bytes = encoder.encode(patch.name);
    table.fill(0, base + field.text, base + field.text + 32);
    table.set(bytes, base + field.text);
    table[base + field.len] = bytes.length;
  }
  if (patch.score !== undefined) {
    new DataView(table.buffer, table.byteOffset, table.byteLength).setInt32(base + field.score, patch.score, true);
  }
}
