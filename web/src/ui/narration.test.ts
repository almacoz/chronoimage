/**
 * The narrator (spec 3, U1) reads the last action from the real runtime state. Each sentence carries the figure that action measured,
 * so the tests take the same figure from the Transcript and the state and compare it with the words.
 */
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRuntimeApi, type Loaders } from '../runtime/api.js';
import type { FixtureSet } from '../runtime/effects.js';
import { narrate } from './narration.js';
let wasm: Uint8Array;
let fixtures: FixtureSet;
beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
});
const loaders = (): Loaders => ({ loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null });
async function booted() {
  const api = createRuntimeApi(loaders());
  await api.boot();
  return api;
}
describe('the narrator', () => {
  it('says nothing about an action that has not happened and starts with the new run', async () => {
    const api = await booted();
    const state = await api.getState();
    expect(narrate({ state, race: null }, 'en')!.text).toBe('You started a new run of the agent (work factor 500). Nothing has run yet. Press Run, or take one step at a time.');
  });
  it('a step: its measured compute and capture times and the number of pieces that changed, from the Transcript', async () => {
    const api = await booted();
    for (let i = 0; i < 3; i++) await api.advance();
    const state = await api.getState();
    const step = [...state.transcript].reverse().find(e => e.kind === 'step')!;
    if (step.kind !== 'step') throw new Error('not a step');
    const text = narrate({ state, race: null }, 'en')!.text;
    expect(text).toContain(`step 3 in ${step.computeMs >= 10 ? Math.round(step.computeMs) : step.computeMs.toFixed(1)} ms`);
    expect(text).toContain(`${step.changedChunks.toLocaleString('en-US')} pieces changed`);
    expect(text).toContain('You now have 3 saved copies of its memory, one per step.');
    expect(narrate({ state, race: null }, 'es')!.text).toContain('cambiaron');
  }, 60_000);
  it('a crash: "the live memory was lost; its 9 copies were not", with the copies the engine holds', async () => {
    const api = await booted();
    await api.runToAndCrash(9);
    const state = await api.getState();
    expect(narrate({ state, race: null }, 'en')!.text).toBe('The agent fell at step 9. Its live memory was lost; its 9 copies were not. Now compare three ways to get back.');
    expect(narrate({ state, race: null }, 'es')!.text).toBe('El agente se cayó en el paso 9. Su memoria viva se perdió; sus 9 copias no. Ahora compara tres formas de volver.');
    expect(state.branches[0].snapshotSteps.length).toBe(9);
  }, 60_000);
  it('a race: the same sentence as the table, from the same result; without a result for that step, nothing', async () => {
    const api = await booted();
    await api.runToAndCrash(9);
    const race = await api.race(1);
    const state = await api.getState();
    const text = narrate({ state, race }, 'en')!.text;
    expect(text.startsWith('All three reach the same state (equal fingerprints). Replaying takes ')).toBe(true);
    expect(narrate({ state, race: { ...race, step: 4 } }, 'en')).toBeNull();
    expect(narrate({ state, race: null }, 'en')).toBeNull();
  }, 120_000);
  it('opening an image: the step, the restore time the engine measured, and what the image does not carry', async () => {
    const source = await booted();
    for (let i = 0; i < 6; i++) await source.advance();
    const image = (await source.exportImage('main', 6)).bytes;
    const api = await booted();
    const result = await api.importImage(image);
    const state = await api.getState();
    const text = narrate({ state, race: null }, 'en')!.text;
    const ms = result.restoreMs >= 10 ? String(Math.round(result.restoreMs)) : result.restoreMs.toFixed(1);
    expect(text).toBe(`You opened an image: a new agent came back at step 6 in ${ms} ms, with every piece of memory checked by its fingerprint. Steps 1–5 are not in the image, only the copy of step 6.`);
    expect(narrate({ state, race: null }, 'es')!.text).toContain('Los pasos 1–5 no vienen en la imagen, solo la copia del paso 6.');
    expect(narrate({ state, race: null }, 'en')!.panel).toBe('run-panel');
  }, 60_000);
  it('an edit: the rename, how many pieces were rewritten (the manifest diff) and what happens next', async () => {
    const api = await booted();
    for (let i = 0; i < 6; i++) await api.advance();
    const top = (await api.inspect('main', 6)).terms!;
    await api.editTerm('main', top[0].slot, { name: 'zebrafish' });
    const state = await api.getState();
    const chunks = state.branches[0].edits.at(-1)!.chunks.length;
    const n = narrate({ state, race: null }, 'en')!;
    expect(n.text).toBe(`You changed «${top[0].term}» to «zebrafish». ${chunks} ${chunks === 1 ? 'piece was' : 'pieces were'} rewritten (in red in Memory). At the next step the agent will use it in its question.`);
    expect(n.panel).toBe('memory-panel');
    expect(narrate({ state, race: null }, 'es')!.text).toContain('(en rojo en Memoria). En el próximo paso el agente lo usará en su pregunta.');
  }, 60_000);
  it('a score edit says whether it can move the question, by the strategy of the branch', async () => {
    const api = await booted();
    for (let i = 0; i < 6; i++) await api.advance();
    const top = (await api.inspect('main', 6)).terms!;
    await api.editTerm('main', top[9].slot, { score: 999_999_937 });
    const text = narrate({ state: await api.getState(), race: null }, 'en')!.text;
    expect(text).toContain('This branch ranks by degree, so a score does not move the word');
  }, 60_000);
  it('errors are not narrated: the last action before them is', async () => {
    const api = await booted();
    await api.advance();
    await api.importImage(new Uint8Array(10)).catch(() => undefined);
    const state = await api.getState();
    expect(state.transcript.at(-1)!.kind).toBe('error');
    expect(narrate({ state, race: null }, 'en')!.text).toContain('step 1');
  }, 60_000);
});
