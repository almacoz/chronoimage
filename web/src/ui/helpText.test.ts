import { describe, expect, it } from 'vitest';
import { HELP } from './helpText.js';

describe('tooltip texts', () => {
  it('are at most 140 characters, plain text', () => {
    for (const [term, text] of Object.entries(HELP)) {
      expect(text.length, term).toBeLessThanOrEqual(140);
      expect(text, term).not.toMatch(/[<>]/);
    }
  });
});
