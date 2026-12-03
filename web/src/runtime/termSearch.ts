/**
 * Searching one word through every snapshot of a branch (spec 3, Requirement 32). Read-only and pure: the caller reads each
 * snapshot's term table (termsAt) and its strategy; nothing here touches memory or calls the AI.
 *
 * The search follows the ROW (the slot), not the text. The agent's term ids are slot indexes and a live rename keeps the row (its edges
 * and score) while changing the text, so "father" renamed to "zebrafish" is still the same row: the search says so and keeps following it.
 */
import { CHUNK_SIZE } from '../engine/chunk.js';
import type { LiveEdit } from './runtime.js';
import { TERM_TABLE, topTen, type TermSlot } from './termTable.js';
/** One snapshot as the search reads it. */
export interface SearchSnapshot {
  step: number;
  terms: TermSlot[];
  /** The ranking in force at that snapshot: 0 by degree, 1 by score. */
  strategy: number;
}
export interface TermSearchRow {
  step: number;
  /** The followed row exists in this snapshot. */
  found: boolean;
  /** Its text in this snapshot (differs from the searched word after a rename). */
  term: string | null;
  score: number | null;
  degree: number | null;
  /** Place in the top 10 under that snapshot's strategy (1 to 10), or null when outside. */
  rank: number | null;
}
export interface TermSearch {
  word: string;
  /** The row followed (its slot), or null when the word is in no snapshot. */
  slot: number | null;
  /** Where the row lives in memory: byte offset of its first byte, and the 4 KiB chunk holding that byte. */
  byteOffset: number | null;
  chunk: number | null;
  rows: TermSearchRow[];
  /** First step in which the row is in the top 10, and the first step after that in which it is not. */
  enteredTop10: number | null;
  leftTop10: number | null;
  /** The renames of the followed row, from the branch's live edits. */
  renames: Array<{ step: number; from: string; to: string }>;
  /** Another row (another slot) holds the same text in a later snapshot: the search did not follow it. */
  sameTextElsewhere: boolean;
}
export const rowByteOffset = (slot: number): number => TERM_TABLE.offset + slot * TERM_TABLE.entrySize;
export function searchTerm(word: string, snapshots: SearchSnapshot[], edits: LiveEdit[]): TermSearch {
  const ordered = [...snapshots].sort((a, b) => a.step - b.step);
  // The row: the slot that holds the word in the earliest snapshot where it appears; failing that, the slot of a rename that gave it that name.
  let slot: number | null = null;
  for (const snap of ordered) {
    const hit = snap.terms.find(t => t.term === word);
    if (hit) {
      slot = hit.slot;
      break;
    }
  }
  const empty: TermSearch = { word, slot: null, byteOffset: null, chunk: null, rows: ordered.map(s => ({ step: s.step, found: false, term: null, score: null, degree: null, rank: null })), enteredTop10: null, leftTop10: null, renames: [], sameTextElsewhere: false };
  if (slot === null) return empty;
  const followed = slot;
  const rows: TermSearchRow[] = ordered.map(snap => {
    const row = snap.terms.find(t => t.slot === followed);
    if (!row) return { step: snap.step, found: false, term: null, score: null, degree: null, rank: null };
    const place = topTen(snap.terms, snap.strategy).findIndex(t => t.slot === followed);
    return { step: snap.step, found: true, term: row.term, score: row.score, degree: row.degree, rank: place < 0 ? null : place + 1 };
  });
  const entered = rows.find(r => r.rank !== null)?.step ?? null;
  const left = entered === null ? null : rows.find(r => r.step > entered && r.found && r.rank === null)?.step ?? null;
  const renames = edits
    .filter(e => e.slot === followed && e.field === 'name')
    .map(e => ({ step: e.step, from: String(e.from), to: String(e.to) }));
  const sameTextElsewhere = ordered.some(snap => snap.terms.some(t => t.term === word && t.slot !== followed));
  return { word, slot: followed, byteOffset: rowByteOffset(followed), chunk: Math.floor(rowByteOffset(followed) / CHUNK_SIZE), rows, enteredTop10: entered, leftTop10: left, renames, sameTextElsewhere };
}
