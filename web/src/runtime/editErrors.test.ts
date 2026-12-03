/**
 * P1.1 (closing review): each refusal the editor and the search can really get from the runtime is explained, not shown as "That cannot be
 * done right now." The refusals are provoked on the real agent, so the text the page matches is the text the runtime raises.
 */
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { explainError } from '../ui/errorExplain.js';
import { createRuntimeApi, type Loaders } from './api.js';
import type { FixtureSet } from './effects.js';
let wasm: Uint8Array;
let fixtures: FixtureSet;
beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
});
const loaders = (): Loaders => ({ loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null });
const refusal = async (action: () => Promise<unknown>) => {
  try {
    await action();
  } catch (error) {
    const e = error as { name: string; message: string };
    return { name: e.name, message: e.message };
  }
  throw new Error('the runtime did not refuse');
};
const GENERIC = /^(That cannot be done right now|Eso no se puede hacer ahora)\.?$/;
describe('what the runtime refuses, explained', () => {
  it('every refusal of an edit or a search has its own sentence in both languages', async () => {
    const api = await createRuntimeApi(loaders());
    await api.boot();
    for (let i = 0; i < 6; i++) await api.advance();
    const father = await api.searchTerm('main', 'father');
    expect(father.slot).not.toBeNull();
    const slot = father.slot!;
    // a word the agent already has: any word of the vocabulary other than the row's own
    const existing = (await api.searchTerm('main', 'light')).word;
    const refusals: Array<[string, { name: string; message: string }]> = [
      ['exists', await refusal(() => api.editTerm('main', slot, { name: existing }))],
      ['shape', await refusal(() => api.editTerm('main', slot, { name: 'ab' }))],
      ['score', await refusal(() => api.editTerm('main', slot, { score: -1 }))],
      ['nothing', await refusal(() => api.editTerm('main', slot, {}))],
      ['gone', await refusal(() => api.editTerm('main', 16_000, { name: 'zebrafish' }))],
      ['search', await refusal(() => api.searchTerm('main', 'two words'))],
    ];
    for (const [what, e] of refusals) {
      expect(e.name, what).toBe('InvalidAction');
      for (const lang of ['en', 'es'] as const) {
        const text = explainError(e, lang).text;
        expect(text, `${what} ${lang}: ${e.message}`).not.toMatch(GENERIC);
        expect(text, `${what} ${lang}`).not.toContain('technical detail');
        expect(text, `${what} ${lang}`).not.toContain('detalle técnico');
      }
    }
    expect(explainError(refusals[0][1], 'es').text).toBe('«light» ya es una palabra de esta memoria: elige una que el agente no haya visto.');
  }, 60_000);
  it('a branch that already finished has its own sentence', async () => {
    const api = await createRuntimeApi(loaders());
    await api.boot();
    for (let i = 0; i < 13; i++) await api.advance();
    const slot = (await api.searchTerm('main', 'father')).slot!;
    const e = await refusal(() => api.editTerm('main', slot, { name: 'zebrafish' }));
    expect(e.message).toBe('The run has finished; there is no next step to use the edit');
    expect(explainError(e, 'es').text).toMatch(/^Esta rama ya terminó/);
    expect(explainError(e, 'en').text).toMatch(/^This branch has already finished/);
  }, 60_000);
});
