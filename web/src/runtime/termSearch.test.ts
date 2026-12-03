import { describe, expect, it } from 'vitest';
import { rowByteOffset, searchTerm, type SearchSnapshot } from './termSearch.js';
import type { LiveEdit } from './runtime.js';
import type { TermSlot } from './termTable.js';
// TEST DATA ONLY: invented tables, to check the following of a row, the top 10 and the byte arithmetic.
const t = (slot: number, term: string, score: number, degree: number): TermSlot => ({ slot, term, score, degree });
const filler = (n: number): TermSlot[] => Array.from({ length: n }, (_, i) => t(100 + i, `filler${i}`.replace(/\d/g, c => 'abcdefghij'[Number(c)]), 1, 1000 - i));
const snap = (step: number, terms: TermSlot[], strategy = 0): SearchSnapshot => ({ step, terms, strategy });
describe('searching a word through the snapshots', () => {
  it('reports, per snapshot, whether the row exists and its score, degree and place in the top 10', () => {
    const snaps = [
      snap(1, [t(5, 'felix', 3, 2), ...filler(12)]),
      snap(2, [t(5, 'felix', 9, 5000), ...filler(12)]),     // degree 5000: first in the degree ranking
      snap(3, [t(5, 'felix', 11, 1), ...filler(12)]),       // degree 1: out of the top 10 again
    ];
    const r = searchTerm('felix', snaps, []);
    expect(r.slot).toBe(5);
    expect(r.rows.map(x => [x.step, x.found, x.score, x.degree, x.rank])).toEqual([[1, true, 3, 2, null], [2, true, 9, 5000, 1], [3, true, 11, 1, null]]);
    expect(r.enteredTop10).toBe(2);
    expect(r.leftTop10).toBe(3);
  });
  it('uses the strategy of each snapshot for the place (degree under 0, score under 1)', () => {
    const terms = [t(5, 'felix', 9_000_000, 1), ...filler(12)];
    expect(searchTerm('felix', [snap(1, terms, 0)], []).rows[0].rank).toBeNull();
    expect(searchTerm('felix', [snap(1, terms, 1)], []).rows[0].rank).toBe(1);
  });
  it('a word in no snapshot is reported as absent everywhere, with no row', () => {
    const r = searchTerm('nowhere', [snap(1, [t(5, 'felix', 1, 1)]), snap(2, [t(5, 'felix', 1, 1)])], []);
    expect(r.slot).toBeNull();
    expect(r.rows.every(x => !x.found)).toBe(true);
    expect(r.chunk).toBeNull();
    expect(r.enteredTop10).toBeNull();
  });
  it('follows the row after a rename, not the text, and reports the rename', () => {
    const snaps = [
      snap(1, [t(9, 'father', 5, 8), ...filler(5)]),
      snap(2, [t(9, 'father', 6, 9), ...filler(5)]),
      snap(3, [t(9, 'zebrafish', 6, 9), ...filler(5)]),      // renamed by a live edit at step 3
      snap(4, [t(9, 'zebrafish', 7, 10), ...filler(5)]),
    ];
    const edit = { branch: 'main', step: 3, slot: 9, term: 'father', field: 'name', from: 'father', to: 'zebrafish', captureMs: 1, changedChunks: 1, chunks: [] } as LiveEdit;
    const r = searchTerm('father', snaps, [edit]);
    expect(r.rows.map(x => x.term)).toEqual(['father', 'father', 'zebrafish', 'zebrafish']);
    expect(r.renames).toEqual([{ step: 3, from: 'father', to: 'zebrafish' }]);
    expect(r.sameTextElsewhere).toBe(false);
  });
  it('says when another row holds the same text later, and does not follow it', () => {
    const snaps = [
      snap(1, [t(9, 'father', 5, 8)]),
      snap(2, [t(9, 'zebrafish', 5, 8), t(40, 'father', 1, 1)]), // the renamed row and a new row with the old text
    ];
    const r = searchTerm('father', snaps, []);
    expect(r.slot).toBe(9);
    expect(r.rows[1].term).toBe('zebrafish');
    expect(r.sameTextElsewhere).toBe(true);
  });
  it('the chunk of a row is the 4 KiB chunk of its first byte (offset + slot x 48)', () => {
    expect(rowByteOffset(1372)).toBe(1_538_220 + 1372 * 48);
    expect(rowByteOffset(1372)).toBe(1_604_076);
    expect(searchTerm('felix', [snap(1, [t(1372, 'felix', 1, 1)])], []).chunk).toBe(391);
  });
});
