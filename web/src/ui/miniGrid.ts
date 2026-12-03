/** Size of the how-it-works mini grid. */
export const COLS = 16;
export const ROWS = 8;
export const CELL = 5;
/**
 * The mini grid: 16 x 8 cells, each standing for an equal share of the real chunks. A cell is marked when at least one of
 * its chunks changed in the last step of this run (the same indices the Memory panel paints). Without data nothing is marked.
 */
export function miniGridMarks(chunkCount: number | null, changed: number[] | null): boolean[] {
  const marks = new Array<boolean>(COLS * ROWS).fill(false);
  if (!chunkCount || !changed) return marks;
  const share = chunkCount / marks.length;
  for (const index of changed) marks[Math.min(marks.length - 1, Math.floor(index / share))] = true;
  return marks;
}
