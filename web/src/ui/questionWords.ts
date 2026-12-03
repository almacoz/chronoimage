import type { LiveEdit } from '../runtime/runtime.js';
/** A word of the agent's next question, and whether one of the user's edits put it there. */
export interface QuestionWord {
  text: string;
  edited: boolean;
}
export interface ParsedQuestion {
  /** The fixed words around the list ("Segment analysis. Key terms: ", ". Describe theme in max 25 words."). */
  before: string;
  after: string;
  words: QuestionWord[];
}
/** The words an edit put in the memory: the new name of a renamed term, or the term itself when only its score changed. */
export function editedNames(edits: LiveEdit[]): Set<string> {
  return new Set(edits.map(e => (e.field === 'name' ? String(e.to) : e.term)));
}
/**
 * Split the agent's question into its fixed text and its word list, marking the words that come from the user's edits.
 * The agent writes "<prefix>: w1, w2, ..., wN. <suffix>"; anything that does not look like that is returned whole, unmarked.
 */
export function parseQuestion(prompt: string, edits: LiveEdit[]): ParsedQuestion {
  const colon = prompt.indexOf(': ');
  const end = prompt.lastIndexOf('. ');
  if (colon < 0 || end <= colon) return { before: prompt, after: '', words: [] };
  const names = editedNames(edits);
  const words = prompt.slice(colon + 2, end).split(', ').map(text => ({ text, edited: names.has(text) }));
  return { before: prompt.slice(0, colon + 2), after: prompt.slice(end), words };
}
/** The user's edited words that are in this question, in the order they appear. */
export function editedWordsIn(prompt: string, edits: LiveEdit[]): string[] {
  return parseQuestion(prompt, edits).words.filter(w => w.edited).map(w => w.text);
}
export interface RequiredAnswer {
  /** The words of the user's edits found in the unanswered question; empty when none is. */
  edited: string[];
  hash: string | null;
}
/** What a LiveRequired error is about, for the plain message: the question's edited words and the request hash (kept for the detail). */
export function describeRequired(error: { name: string; message: string }, pending: { prompt: string } | null, edits: LiveEdit[]): RequiredAnswer | null {
  if (error.name !== 'LiveRequired') return null;
  const hash = /request ([0-9a-f]{16,})/.exec(error.message)?.[1] ?? null;
  return { edited: pending ? editedWordsIn(pending.prompt, edits) : [], hash };
}
