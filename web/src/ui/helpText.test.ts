import { describe, expect, it } from 'vitest';
import { HELP } from './helpText.js';

describe('tooltip texts', () => {
  it('are at most 140 characters, plain text, in both languages', () => {
    for (const lang of ['en', 'es'] as const) {
      for (const [term, text] of Object.entries(HELP[lang])) {
        expect(text.length, `${lang} ${term}`).toBeLessThanOrEqual(140);
        expect(text, `${lang} ${term}`).not.toMatch(/[<>]/);
      }
    }
  });
});
