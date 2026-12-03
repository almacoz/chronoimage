import { describe, expect, it } from 'vitest';
import type { LiveEdit } from '../runtime/runtime.js';
import { describeRequired, editedNames, parseQuestion } from './questionWords.js';
// TEST DATA ONLY: invented edits and questions, to check the splitting and marking.
const edit = (over: Partial<LiveEdit>): LiveEdit => ({ branch: 'main', step: 6, slot: 1, term: 'father', field: 'name', from: 'father', to: 'zebrafish', captureMs: 1, changedChunks: 1, chunks: [], ...over });
const QUESTION = 'Segment analysis. Key terms: zebrafish, man, myself. Describe theme in max 25 words.';
describe('the next question with the user\'s edits marked', () => {
  it('marks the new name of a renamed term, and the term of a score edit', () => {
    expect(editedNames([edit({}), edit({ field: 'score', term: 'man', from: 1, to: 9 })])).toEqual(new Set(['zebrafish', 'man']));
  });
  it('splits the fixed text from the word list and marks only the edited words', () => {
    const q = parseQuestion(QUESTION, [edit({})]);
    expect(q.before).toBe('Segment analysis. Key terms: ');
    expect(q.after).toBe('. Describe theme in max 25 words.');
    expect(q.words).toEqual([{ text: 'zebrafish', edited: true }, { text: 'man', edited: false }, { text: 'myself', edited: false }]);
  });
  it('a question that does not look like the agent\'s is returned whole and unmarked', () => {
    expect(parseQuestion('something else', [edit({})])).toEqual({ before: 'something else', after: '', words: [] });
  });
  it('without edits nothing is marked', () => {
    expect(parseQuestion(QUESTION, []).words.some(w => w.edited)).toBe(false);
  });
  it('describes a LiveRequired error with the edited words and the hash, and nothing for other errors', () => {
    const hash = 'a6648779efd261a0123456789abcdef0123456789abcdef0123456789abcdef0';
    const error = { name: 'LiveRequired', message: `No recorded response for request ${hash} and no live LLM access` };
    expect(describeRequired(error, { prompt: QUESTION }, [edit({})])).toEqual({ edited: ['zebrafish'], hash });
    expect(describeRequired(error, { prompt: QUESTION }, [])).toEqual({ edited: [], hash });
    expect(describeRequired(error, null, [edit({})])).toEqual({ edited: [], hash });
    expect(describeRequired({ name: 'GuestError', message: 'x' }, { prompt: QUESTION }, [edit({})])).toBeNull();
  });
});
