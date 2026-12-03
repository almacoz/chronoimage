import type { AppState } from '../runtime/api.js';

/**
 * What the Inspector, the memory map and the fork summary are read again on: one
 * entry per branch. A live edit rewrites the current snapshot without moving the
 * step or changing the status, so the number of edits in each branch's memory is
 * part of it; without it the Inspector kept showing the values from before the
 * edit, although the agent's memory had them (found Dec 3 by the author).
 */
export function viewRevision(state: Pick<AppState, 'branches'> | null): string {
  return state ? state.branches.map(b => `${b.id}:${b.step}:${b.status}:${b.edits.length}`).join('|') : '';
}
