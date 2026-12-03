import { describe, expect, it } from 'vitest';
import { miniGridMarks } from './miniGrid.js';
describe('the how-it-works drawing', () => {
  it('marks nothing without data from a run, so no invented change is drawn', () => {
    expect(miniGridMarks(null, null).some(Boolean)).toBe(false);
    expect(miniGridMarks(2048, null).some(Boolean)).toBe(false);
    expect(miniGridMarks(null, [1, 2, 3]).some(Boolean)).toBe(false);
    expect(miniGridMarks(2048, []).some(Boolean)).toBe(false);
  });
  it('marks the cell that stands for each changed chunk, and only that cell', () => {
    const marks = miniGridMarks(2048, [0, 17, 2047]); // 2048 chunks over 128 cells: 16 chunks per cell
    expect(marks).toHaveLength(128);
    expect(marks.flatMap((on, i) => (on ? [i] : []))).toEqual([0, 1, 127]);
  });
  it('several chunks in one cell mark it once, and the number of marked cells never exceeds the changed chunks', () => {
    const changed = Array.from({ length: 267 }, (_, i) => i * 7); // spread over the memory
    const marked = miniGridMarks(2048, changed).filter(Boolean).length;
    expect(marked).toBeGreaterThan(0);
    expect(marked).toBeLessThanOrEqual(128);
    expect(miniGridMarks(2048, [5, 6, 7]).filter(Boolean).length).toBe(1);
  });
});
