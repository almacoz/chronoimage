import { describe, expect, it } from 'vitest';
import { classifyCells, countKinds, gridShape } from './heatmapCells.js';

describe('heatmap classification', () => {
  it('marks changed chunks of the selected step', () => {
    const cells = classifyCells({ chunkCount: 6, changed: [1, 4], diverged: null });
    expect(cells).toEqual(['unchanged', 'changed', 'unchanged', 'unchanged', 'changed', 'unchanged']);
  });

  it('with branches, separates shared from diverged and keeps the change marker', () => {
    const cells = classifyCells({ chunkCount: 5, changed: [0, 2], diverged: [2, 3] });
    expect(cells).toEqual(['changed', 'shared', 'diverged-changed', 'diverged', 'shared']);
    expect(countKinds(cells)).toEqual({ unchanged: 0, changed: 1, shared: 2, diverged: 1, 'diverged-changed': 1, empty: 0, data: 0, edited: 0 });
  });

  it('lays 2048 chunks out as 64 x 32', () => {
    expect(gridShape(2048)).toEqual({ columns: 64, rows: 32 });
  });
  it('with data and an earlier step: changed, same as the previous step, empty (three states)', () => {
    const cells = classifyCells({ chunkCount: 5, changed: [1], diverged: null, filled: [0, 1, 2], previous: true });
    expect(cells).toEqual(['unchanged', 'changed', 'unchanged', 'empty', 'empty']);
    expect(countKinds(cells)).toMatchObject({ changed: 1, unchanged: 2, empty: 2, data: 0 });
  });
  it('without an earlier step no cell is called changed or unchanged: it has data, or it is empty', () => {
    const cells = classifyCells({ chunkCount: 5, changed: [], diverged: null, filled: [0, 1, 2], previous: false });
    expect(cells).toEqual(['data', 'data', 'data', 'empty', 'empty']);
    expect(cells.includes('changed')).toBe(false);
    expect(cells.includes('unchanged')).toBe(false);
  });
  it('the branch comparison keeps its own kinds', () => {
    const cells = classifyCells({ chunkCount: 3, changed: [0], diverged: [0, 1], filled: [0, 1, 2], previous: true });
    expect(cells).toEqual(['diverged-changed', 'diverged', 'shared']);
  });
  it('a chunk changed by a live edit is "edited" whatever else it is, and only that chunk', () => {
    const plain = classifyCells({ chunkCount: 5, changed: [1], diverged: null, filled: [0, 1, 2], previous: true, edited: [1, 3] });
    expect(plain).toEqual(['unchanged', 'edited', 'unchanged', 'edited', 'empty']); // 1 was also changed; 3 was empty before the edit
    expect(countKinds(plain)).toMatchObject({ edited: 2, changed: 0, unchanged: 2, empty: 1 });
    const branches = classifyCells({ chunkCount: 3, changed: [], diverged: [0, 1], filled: [0, 1, 2], previous: true, edited: [0] });
    expect(branches).toEqual(['edited', 'diverged', 'shared']);
    const noPrevious = classifyCells({ chunkCount: 3, changed: [], diverged: null, filled: [0, 1], previous: false, edited: [1] });
    expect(noPrevious).toEqual(['data', 'edited', 'empty']);
  });
  it('without edits nothing is "edited"', () => {
    expect(classifyCells({ chunkCount: 3, changed: [0], diverged: null, filled: [0], previous: true, edited: [] }).includes('edited')).toBe(false);
    expect(classifyCells({ chunkCount: 3, changed: [0], diverged: null }).includes('edited')).toBe(false);
  });
});
