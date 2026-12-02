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
    expect(countKinds(cells)).toEqual({ unchanged: 0, changed: 1, shared: 2, diverged: 1, 'diverged-changed': 1 });
  });

  it('lays 2048 chunks out as 64 x 32', () => {
    expect(gridShape(2048)).toEqual({ columns: 64, rows: 32 });
  });
});
