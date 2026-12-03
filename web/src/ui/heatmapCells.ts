/**
 * Heatmap cell classification (Requirements 6.1–6.3). The input is Engine
 * data (snapshot manifests compared by the Runtime), never a simulation.
 */

export type CellKind = 'unchanged' | 'changed' | 'shared' | 'diverged' | 'diverged-changed' | 'empty' | 'data' | 'edited';

export interface HeatmapInput {
  chunkCount: number;
  /** Chunks whose hash changed in the selected step. */
  changed: number[];
  /** With two branches: chunks whose hashes differ between their latest snapshots. */
  diverged: number[] | null;
  /**
   * Chunks that hold data (not all zeros). Given, a cell that did not change is 'unchanged' (data) or 'empty' (zeros);
   * omitted, every cell that did not change is 'unchanged'.
   */
  filled?: number[] | null;
  /** False when there is no earlier step to compare with: a cell with data is then 'data', never 'unchanged'. Default true. */
  previous?: boolean;
  /** Chunks a live edit changed in this step (the manifest diff). They are 'edited' whatever else they are. */
  edited?: number[] | null;
}

export function classifyCells(input: HeatmapInput): CellKind[] {
  const changed = new Set(input.changed);
  const diverged = input.diverged ? new Set(input.diverged) : null;
  const filled = input.filled ? new Set(input.filled) : null;
  const previous = input.previous ?? true;
  const edited = input.edited ? new Set(input.edited) : null;
  const cells: CellKind[] = new Array(input.chunkCount);
  for (let i = 0; i < input.chunkCount; i++) {
    if (edited?.has(i)) {
      cells[i] = 'edited';
    } else if (diverged) {
      if (diverged.has(i)) cells[i] = changed.has(i) ? 'diverged-changed' : 'diverged';
      else cells[i] = changed.has(i) ? 'changed' : 'shared';
    } else {
      if (changed.has(i)) cells[i] = 'changed';
      else if (!filled) cells[i] = 'unchanged';
      else if (!filled.has(i)) cells[i] = 'empty';
      else cells[i] = previous ? 'unchanged' : 'data';
    }
  }
  return cells;
}

export function countKinds(cells: CellKind[]): Record<CellKind, number> {
  const counts: Record<CellKind, number> = { unchanged: 0, changed: 0, shared: 0, diverged: 0, 'diverged-changed': 0, empty: 0, data: 0, edited: 0 };
  for (const cell of cells) counts[cell]++;
  return counts;
}

/** Grid shape for the chunk count: 64 columns (64 × 32 at 2048 chunks). */
export function gridShape(chunkCount: number, columns = 64): { columns: number; rows: number } {
  return { columns, rows: Math.ceil(chunkCount / columns) };
}
