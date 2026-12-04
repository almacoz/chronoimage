import type { BranchId, BranchView } from '../runtime/api.js';
import type { Mode } from '../runtime/effects.js';
import type { LiveEdit } from '../runtime/runtime.js';
import { parseQuestion } from './questionWords.js';
/** What the edit dialog says, taken from the stopped branch: the edit that put a word in the unanswered question, and the question. */
export interface EditDialogData {
  branchId: BranchId;
  /** Identifies this stop (branch, step and question), so a dialog the user closed does not open again for the same stop. */
  key: string;
  edit:
    | { kind: 'name'; from: string; to: string; step: number }
    | { kind: 'score'; term: string; from: number; to: number; step: number };
  /** The word of the edit as it appears in the question. */
  word: string;
  /** The step at which the agent wrote the question: the step the branch is stopped at. */
  nextStep: number;
  /** How many words the question carries: what the agent chose this time (not the usual number). */
  wordCount: number;
  prompt: string;
  requestHash: string;
}
type StoppedBranch = Pick<BranchView, 'id' | 'status' | 'step' | 'error' | 'pending' | 'edits'>;
/**
 * The dialog shows when a branch is stopped by LiveRequired in Recorded mode and the question it is waiting to ask carries a word that came
 * from one of the user's live edits. When several edits put words in it, the latest one is the one told. Otherwise there is no dialog and
 * the stop is shown the ordinary way (a plain message).
 */
export function editDialogFor(branches: StoppedBranch[], mode: Mode): EditDialogData | null {
  if (mode !== 'recorded') return null;
  for (const b of branches) {
    if (b.status !== 'blocked' || b.error?.name !== 'LiveRequired' || !b.pending) continue;
    const questionWords = parseQuestion(b.pending.prompt, []).words;
    const inQuestion = new Set(questionWords.map(w => w.text));
    const edit = [...b.edits].reverse().find((e: LiveEdit) => inQuestion.has(e.field === 'name' ? String(e.to) : e.term));
    if (!edit) continue;
    const word = edit.field === 'name' ? String(edit.to) : edit.term;
    return {
      branchId: b.id,
      key: `${b.id}:${b.step}:${b.pending.requestHash}`,
      edit: edit.field === 'name'
        ? { kind: 'name', from: String(edit.from), to: String(edit.to), step: edit.step }
        : { kind: 'score', term: edit.term, from: Number(edit.from), to: Number(edit.to), step: edit.step },
      word,
      nextStep: b.step,
      wordCount: questionWords.length,
      prompt: b.pending.prompt,
      requestHash: b.pending.requestHash,
    };
  }
  return null;
}
