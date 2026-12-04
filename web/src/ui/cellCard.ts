/**
 * What the card of a memory cell says about one 4 KiB chunk (spec 4, Requirements 40, 43, 44, 46). Pure and framework-free:
 * it works on the bytes of one chunk and on the positions the runtime reports, and it never types a position of its own.
 */
import type { MemoryLayout } from '../runtime/api.js';

export const WINDOW_BYTES = 32;
/** Bytes shown before the anchor, so the reader sees what comes just before the text or the change. */
export const LEAD_BYTES = 8;
const MAX_RUNS = 8;
const MAX_RUN_CHARS = 160;

export interface TextRun {
  /** Position of the first character inside the chunk. */
  offset: number;
  text: string;
}

const isPrintable = (byte: number): boolean => byte >= 32 && byte <= 126;
const isLetter = (byte: number): boolean => (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122);

/**
 * Readable text in a chunk: runs of printable ASCII. A run counts when it has 4 or more characters, or when it is exactly 3
 * letters (the agent's shortest word, `man`) and the chunk also has a run of 4 or more. Without that second condition, 3
 * printable bytes in a binary chunk (`9oP`, `I._`) would be shown as text: measured on a real snapshot at step 6, 581 of 827
 * three-character runs were not letters, and 64 of the 395 chunks with data (binary) would have shown "text" that way. The card lists at most `limit` runs (8).
 */
export function readableRuns(bytes: Uint8Array, limit: number = MAX_RUNS): TextRun[] {
  const found: Array<{ offset: number; length: number; letters: boolean }> = [];
  let start = -1;
  for (let i = 0; i <= bytes.length; i++) {
    const printable = i < bytes.length && isPrintable(bytes[i]);
    if (printable && start < 0) start = i;
    if (!printable && start >= 0) {
      let from = start;
      let to = i;
      while (from < to && bytes[from] === 32) from++;
      while (to > from && bytes[to - 1] === 32) to--;
      if (to - from >= 3) {
        let letters = true;
        for (let k = from; k < to; k++) if (!isLetter(bytes[k])) letters = false;
        found.push({ offset: from, length: to - from, letters });
      }
      start = -1;
    }
  }
  const hasLong = found.some(run => run.length >= 4);
  const decoder = new TextDecoder();
  return found
    .filter(run => run.length >= 4 || (run.letters && hasLong))
    .slice(0, limit)
    .map(run => {
      const text = decoder.decode(bytes.subarray(run.offset, run.offset + run.length));
      return { offset: run.offset, text: text.length > MAX_RUN_CHARS ? `${text.slice(0, MAX_RUN_CHARS)}…` : text };
    });
}

/** Position of the first byte that differs between two versions of the same chunk, or null when they are equal. */
export function firstChangedByte(bytes: Uint8Array, previous: Uint8Array): number | null {
  const length = Math.min(bytes.length, previous.length);
  for (let i = 0; i < length; i++) if (bytes[i] !== previous[i]) return i;
  return bytes.length === previous.length ? null : length;
}

export interface LoadedCell {
  /** The chunk's bytes in the snapshot shown, or null when they could not be read. */
  bytes: Uint8Array | null;
  runs: TextRun[];
  /** First byte that differs from the previous step's chunk. Read only when the chunk has no readable text and `canCompare` is set. */
  change: number | null;
}

/**
 * Reads what the card needs for one chunk: its bytes and, only when it has no readable text and the step changed it, the previous
 * step's bytes (one more read) to find the first byte that changed. Returns null when `isCurrent` turns false between the reads, so a
 * late answer for an earlier cell is dropped (Requirement 42).
 */
export async function loadCell(
  read: (step: number) => Promise<Uint8Array | null>,
  step: number,
  canCompare: boolean,
  isCurrent: () => boolean,
  focus: number | null = null,
): Promise<LoadedCell | null> {
  const bytes = await read(step);
  if (!isCurrent()) return null;
  if (!bytes) return { bytes: null, runs: [], change: null };
  const runs = focus === null ? readableRuns(bytes) : editedFirst(readableRuns(bytes, Number.POSITIVE_INFINITY), focus);
  let change: number | null = null;
  if (runs.length === 0 && canCompare) {
    const before = await read(step - 1);
    if (!isCurrent()) return null;
    if (before) change = firstChangedByte(bytes, before);
  }
  return { bytes, runs, change };
}

/** The run that holds the edited byte goes first, so an edited word deep in a chunk is not cut by the limit of 8. */
export function editedFirst(runs: TextRun[], focus: number, limit: number = MAX_RUNS): TextRun[] {
  const hit = runs.findIndex(run => focus >= run.offset && focus < run.offset + run.text.length);
  if (hit < 0) return runs.slice(0, limit);
  return [runs[hit], ...runs.slice(0, hit), ...runs.slice(hit + 1)].slice(0, limit);
}

export type WindowReason = 'edit' | 'text' | 'change' | 'start';
export interface CellWindow {
  /** Position of the first shown byte inside the chunk. */
  start: number;
  length: number;
  reason: WindowReason;
}

/** The 32 bytes the card shows: around the first readable text, else around the first changed byte, else the first 32. */
export function chooseWindow(chunkLength: number, firstText: number | null, firstChange: number | null, edited: number | null = null): CellWindow {
  const length = Math.min(WINDOW_BYTES, chunkLength);
  const around = (anchor: number): number => Math.max(0, Math.min(anchor - LEAD_BYTES, chunkLength - length));
  if (edited !== null) return { start: around(edited), length, reason: 'edit' };
  if (firstText !== null) return { start: around(firstText), length, reason: 'text' };
  if (firstChange !== null) return { start: around(firstChange), length, reason: 'change' };
  return { start: 0, length, reason: 'start' };
}

export type StructureKind = 'terms' | 'state' | 'config' | 'io';
export interface Structure {
  kind: StructureKind;
  /** First and last byte of the structure that fall inside this chunk, as positions inside the chunk (both included). */
  from: number;
  to: number;
  /** The structure begins in an earlier chunk / ends in a later one. */
  startsBefore: boolean;
  endsAfter: boolean;
  /**
   * Term table only: the first and last row (slot) that have at least one byte in this chunk, and whether the first row begins in
   * the previous chunk / the last row ends in the next one (a row that crosses a border counts for both).
   */
  rows?: { first: number; last: number; firstStartsBefore: boolean; lastEndsAfter: boolean };
}

/**
 * Known structures that overlap chunk `index`, from the positions the runtime reports. A row of the term table that crosses a
 * chunk border counts for both chunks. An empty list means nothing is known about the chunk; the card must not guess.
 */
export function structuresIn(index: number, chunkSize: number, layout: MemoryLayout): Structure[] {
  const chunkStart = index * chunkSize;
  const chunkEnd = chunkStart + chunkSize; // exclusive
  const out: Structure[] = [];
  const overlap = (kind: StructureKind, offset: number, bytes: number): Structure | null => {
    const end = offset + bytes; // exclusive
    const from = Math.max(chunkStart, offset);
    const to = Math.min(chunkEnd, end);
    if (bytes <= 0 || from >= to) return null;
    return { kind, from: from - chunkStart, to: to - 1 - chunkStart, startsBefore: offset < chunkStart, endsAfter: end > chunkEnd };
  };
  if (layout.termTable) {
    const { offset, rowBytes, rows } = layout.termTable;
    const hit = overlap('terms', offset, rowBytes * rows);
    if (hit) {
      const first = Math.floor((chunkStart + hit.from - offset) / rowBytes);
      const last = Math.floor((chunkStart + hit.to - offset) / rowBytes);
      out.push({
        ...hit,
        rows: { first, last, firstStartsBefore: offset + first * rowBytes < chunkStart, lastEndsAfter: offset + (last + 1) * rowBytes > chunkEnd },
      });
    }
  }
  const state = overlap('state', layout.state.offset, layout.state.bytes);
  if (state) out.push(state);
  const config = overlap('config', layout.config.offset, layout.config.bytes);
  if (config) out.push(config);
  const io = overlap('io', layout.io.offset, layout.io.bytes);
  if (io) out.push(io);
  // In the order they lie in the chunk (the config block, then the buffer that follows it; the end of the buffer, then the table).
  return out.sort((a, b) => a.from - b.from);
}

/**
 * The question the agent wrote at the end of the step this chunk belongs to, when this chunk holds the start of the I/O buffer: its first
 * `promptBytes` bytes, decoded. The rest of the buffer (the previous answer, left over) is not the question. Null when the chunk does not
 * hold the start of the buffer or the step has no question on record. A question that crosses the end of the chunk is cut there.
 */
export function questionIn(index: number, chunkSize: number, layout: MemoryLayout, bytes: Uint8Array): string | null {
  const { offset, promptBytes } = layout.io;
  const start = offset - index * chunkSize;
  if (start < 0 || start >= chunkSize || promptBytes === null || promptBytes <= 0) return null;
  return new TextDecoder().decode(bytes.subarray(start, Math.min(start + promptBytes, bytes.length, chunkSize)));
}
