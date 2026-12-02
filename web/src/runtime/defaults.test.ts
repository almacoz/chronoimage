import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FORK_STEP, DEFAULT_STRATEGY, DEFAULT_WORK_FACTOR } from './defaults.js';

describe('frozen defaults', () => {
  it('work factor is the Gate 2 decision and the smoke test uses the same value', async () => {
    expect(DEFAULT_WORK_FACTOR).toBe(500);
    const smoke = await readFile(new URL('../../smoke-guest.mjs', import.meta.url), 'utf8');
    expect(smoke).toMatch(new RegExp(`^const WORK_FACTOR = ${DEFAULT_WORK_FACTOR};$`, 'm'));
  });

  it('demo path defaults', () => {
    expect(DEFAULT_STRATEGY).toBe(0);
    expect(DEFAULT_FORK_STEP).toBe(6);
  });
});
