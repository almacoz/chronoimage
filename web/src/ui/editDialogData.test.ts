import { describe, expect, it } from 'vitest';
import type { LiveEdit } from '../runtime/runtime.js';
import { editDialogFor } from './editDialogData.js';
// TEST DATA ONLY: invented branches and questions, to check which stop gets the dialog and which edit it tells.
const edit = (over: Partial<LiveEdit>): LiveEdit => ({ branch: 'main', step: 6, slot: 1, term: 'father', field: 'name', from: 'father', to: 'zebrafish', captureMs: 1, changedChunks: 1, chunks: [], ...over });
const Q = (words: string) => `Segment analysis. Key terms: ${words}. Describe theme in max 25 words.`;
const stopped = (over: object = {}) => ({
  id: 'main' as const, status: 'blocked' as const, step: 7,
  error: { name: 'LiveRequired', message: 'No recorded response for request abc and no live LLM access' },
  pending: { prompt: Q('zebrafish, man, myself'), requestHash: 'abc123', seq: 6 },
  edits: [edit({})], ...over,
});
describe('which stop gets the edit dialog', () => {
  it('a branch stopped by LiveRequired whose question carries the renamed word: the rename, the step and the question', () => {
    const d = editDialogFor([stopped()], 'recorded')!;
    expect(d.edit).toEqual({ kind: 'name', from: 'father', to: 'zebrafish', step: 6 });
    expect(d.word).toBe('zebrafish');
    expect(d.nextStep).toBe(7);
    expect(d.prompt).toContain('zebrafish');
    expect(d.requestHash).toBe('abc123');
  });
  // P1.5 (closing review): "chose its N words" is the number of words in THIS question, not the agent's usual 10.
  it('the number of words the dialog says is the number in the question that stopped the branch', () => {
    expect(editDialogFor([stopped()], 'recorded')!.wordCount).toBe(3); // zebrafish, man, myself
    const seven = stopped({ pending: { prompt: Q('a1b, b2c, c3d, zebrafish, e5f, f6g, g7h'), requestHash: 'h', seq: 6 } });
    expect(editDialogFor([seven], 'recorded')!.wordCount).toBe(7);
    const one = stopped({ pending: { prompt: Q('zebrafish'), requestHash: 'h', seq: 6 } });
    expect(editDialogFor([one], 'recorded')!.wordCount).toBe(1);
  });
  it('a score edit: the dialog tells the score change of the word that is in the question', () => {
    const d = editDialogFor([stopped({ pending: { prompt: Q('might, man'), requestHash: 'h', seq: 6 }, edits: [edit({ field: 'score', term: 'might', from: 15_061, to: 1_000_000_000 })] })], 'recorded')!;
    expect(d.edit).toEqual({ kind: 'score', term: 'might', from: 15_061, to: 1_000_000_000, step: 6 });
    expect(d.word).toBe('might');
  });
  it('no dialog when the question does not carry any edited word, or the branch is not stopped for LiveRequired, or Live is on', () => {
    expect(editDialogFor([stopped({ pending: { prompt: Q('man, myself'), requestHash: 'h', seq: 6 } })], 'recorded')).toBeNull();
    expect(editDialogFor([stopped({ status: 'ready' })], 'recorded')).toBeNull();
    expect(editDialogFor([stopped({ error: { name: 'GuestError', message: 'x' } })], 'recorded')).toBeNull();
    expect(editDialogFor([stopped({ pending: null })], 'recorded')).toBeNull();
    expect(editDialogFor([stopped({ edits: [] })], 'recorded')).toBeNull();
    expect(editDialogFor([stopped()], 'live')).toBeNull();
  });
  it('with two edits in the question the latest one is told; an old edit whose word is gone from the question is not', () => {
    const edits = [edit({ step: 4, term: 'man', from: 'man', to: 'myself2' }), edit({ step: 6 })];
    expect(editDialogFor([stopped({ edits })], 'recorded')!.edit).toMatchObject({ to: 'zebrafish', step: 6 });
    expect(editDialogFor([stopped({ edits: [edit({ step: 4, to: 'gone', from: 'father' })] })], 'recorded')).toBeNull();
  });
  it('each stop has its own key, so a closed dialog does not reopen for the same stop but does for the next one', () => {
    const a = editDialogFor([stopped()], 'recorded')!.key;
    expect(editDialogFor([stopped()], 'recorded')!.key).toBe(a);
    expect(editDialogFor([stopped({ step: 8, pending: { prompt: Q('zebrafish, man'), requestHash: 'other', seq: 7 } })], 'recorded')!.key).not.toBe(a);
  });
  it('picks the first stopped branch that has an edited word in its question', () => {
    const calm = stopped({ id: 'fork-a' as const, pending: { prompt: Q('man'), requestHash: 'x', seq: 6 } });
    expect(editDialogFor([calm, stopped({ id: 'fork-b' as const })], 'recorded')!.branchId).toBe('fork-b');
  });
});
