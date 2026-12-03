/**
 * The views that depend on a branch's memory are read again when viewRevision
 * changes. A live edit must change it: the edit moves neither the step nor the
 * status, and before this the Inspector went on showing the old name and score.
 */
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRuntimeApi } from '../runtime/api.js';
import type { FixtureSet } from '../runtime/effects.js';
import { viewRevision } from './viewRevision.js';

let wasm: Uint8Array;
let fixtures: FixtureSet;

beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
});

describe('viewRevision', () => {
  it('is empty without a state', () => {
    expect(viewRevision(null)).toBe('');
  });

  it('changes after a live edit at the same step and status, and the re-read Inspector shows the edit', async () => {
    const api = createRuntimeApi({ loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null });
    let state = await api.boot();
    for (let i = 0; i < 6; i++) state = await api.advance();
    const main = () => state.branches.find(b => b.id === 'main')!;
    expect(main().step).toBe(6);
    const before = viewRevision(state);
    const top = (await api.inspect('main', 6)).terms![0];

    state = await api.editTerm('main', top.slot, { name: 'zebrafish', score: top.score + 1 });

    expect(main().step).toBe(6);
    expect(main().status).toBe('ready');
    expect(viewRevision(state)).not.toBe(before);
    const after = (await api.inspect('main', 6)).terms!.find(t => t.slot === top.slot)!;
    expect(after).toMatchObject({ term: 'zebrafish', score: top.score + 1 });
  }, 60_000);

  it('changes again for a second edit of the same term', async () => {
    const api = createRuntimeApi({ loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null });
    await api.boot();
    for (let i = 0; i < 6; i++) await api.advance();
    const top = (await api.inspect('main', 6)).terms![0];
    let state = await api.editTerm('main', top.slot, { score: top.score + 1 });
    const first = viewRevision(state);
    state = await api.editTerm('main', top.slot, { score: top.score + 2 });
    expect(viewRevision(state)).not.toBe(first);
  }, 60_000);
});
