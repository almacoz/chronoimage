/**
 * The narrator (spec 3, U1) reads the last action from the real runtime state. Each sentence carries the figure that action measured,
 * so the tests take the same figure from the Transcript and the state and compare it with the words.
 */
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRuntimeApi, type Loaders } from '../runtime/api.js';
import type { FixtureSet } from '../runtime/effects.js';
import { lastRestoreSinceCrash, narrate } from './narration.js';
import { sentenceMs } from './raceHeadline.js';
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
    expect(n.text).toBe(`You changed «${top[0].term}» to «zebrafish». ${chunks} ${chunks === 1 ? 'piece was' : 'pieces were'} rewritten (in red in Memory). At the next step the agent will use «zebrafish» in its question.`);
    expect(n.panel).toBe('memory-panel');
    expect(narrate({ state, race: null }, 'es')!.text).toContain('(en rojo en Memoria). En el próximo paso el agente usará «zebrafish» en su pregunta.');
  }, 60_000);
  // P1.4 (closing review): the narrator must not say the agent will use a word it will not ask about.
  it('a rename of a word outside the 10 main words says the next question does not change; the Transcript knows it at the edit', async () => {
    const api = await booted();
    for (let i = 0; i < 6; i++) await api.advance();
    const top = new Set((await api.inspect('main', 6)).terms!.map(t => t.term));
    let outside: { word: string; slot: number } | null = null;
    for (const word of ['life', 'felix', 'night', 'day', 'eyes', 'hand', 'heart', 'water', 'time', 'death']) {
      const found = await api.searchTerm('main', word);
      if (found.slot !== null && !top.has(word)) { outside = { word, slot: found.slot }; break; }
    }
    expect(outside, 'a word of the vocabulary that is not in the top 10 at step 6').not.toBeNull();
    await api.editTerm('main', outside!.slot, { name: 'zebrafish' });
    const state = await api.getState();
    const edit = state.transcript.filter(e => e.kind === 'edit').at(-1)!;
    expect(edit.kind === 'edit' && edit.inTopTen).toBe(false);
    expect(narrate({ state, race: null }, 'en')!.text).toMatch(/rewritten \(in red in Memory\)\. «zebrafish» is not among its 10 main words, so the next question does not change\.$/);
    expect(narrate({ state, race: null }, 'es')!.text).toMatch(/\(en rojo en Memoria\)\. «zebrafish» no está entre sus 10 palabras principales, así que la próxima pregunta no cambia\.$/);
  }, 60_000);
  it('on branch B the top 10 is the one B ranks by (score), not main\'s (degree)', async () => {
    const api = await booted();
    for (let i = 0; i < 6; i++) await api.advance();
    await api.fork(6);
    const b = await api.inspect('fork-b', 6);
    const topB = b.terms!;
    const topA = (await api.inspect('fork-a', 6)).terms!;
    const onlyInB = topB.find(t => !topA.some(a => a.slot === t.slot));
    expect(onlyInB, 'a word that only branch B (by score) has in its top 10').toBeDefined();
    await api.editTerm('fork-b', onlyInB!.slot, { name: 'zebrafish' });
    const inB = (await api.getState()).transcript.filter(e => e.kind === 'edit').at(-1)!;
    expect(inB.kind === 'edit' && inB.inTopTen).toBe(true);
    // the same word on A, which ranks by degree, is outside its top 10
    await api.editTerm('fork-a', onlyInB!.slot, { name: 'zebrafish' });
    const inA = (await api.getState()).transcript.filter(e => e.kind === 'edit').at(-1)!;
    expect(inA.kind === 'edit' && inA.inTopTen).toBe(false);
  }, 60_000);
  it('when it is not known, the sentence is conditional, never an assurance', async () => {
    const api = await booted();
    for (let i = 0; i < 6; i++) await api.advance();
    const top = (await api.inspect('main', 6)).terms!;
    await api.editTerm('main', top[0].slot, { name: 'zebrafish' });
    const state = await api.getState();
    const unknown = { ...state, transcript: state.transcript.map(e => (e.kind === 'edit' ? { ...e, inTopTen: null } : e)) };
    expect(narrate({ state: unknown, race: null }, 'en')!.text).toMatch(/If «zebrafish» is among its 10 main words, the agent will use it in its next question\.$/);
    expect(narrate({ state: unknown, race: null }, 'es')!.text).toMatch(/Si «zebrafish» está entre sus 10 palabras principales, el agente la usará en su próxima pregunta\.$/);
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

// P1.3 (closing review): step 4 asks "Does it end exactly as if it had never crashed?"; the narrator answers it from what happened.
describe('the narrator after crash, restore and the final step', () => {
  async function restoredRun(crashAt: number) {
    const api = await booted();
    await api.runToAndCrash(crashAt);
    await api.resumeFromSnapshot();
    for (let i = crashAt; i < 13; i++) await api.advance();
    return { api, state: await api.getState() };
  }
  it('says one sentence with the restore time the runtime measured and the steps that were not repeated', async () => {
    const { state } = await restoredRun(9);
    const restore = state.transcript.find(e => e.kind === 'restore')!;
    if (restore.kind !== 'restore') throw new Error('no restore');
    expect(restore.step).toBe(9);
    const ms = sentenceMs(restore.restoreMs);
    expect(narrate({ state, race: null }, 'en')!.text).toBe(`You pasted the copy of step 9 in ${ms} and the agent went on to the end (4 more steps) without repeating any.`);
    expect(narrate({ state, race: null }, 'es')!.text).toBe(`Pegaste la copia del paso 9 en ${ms} y el agente siguió hasta el final (4 pasos más) sin repetir ninguno.`);
    expect(narrate({ state, race: null }, 'en')!.panel).toBe('run-panel');
  }, 60_000);
  it('one step left is "1 more step" / "1 paso más"', async () => {
    const { state } = await restoredRun(12);
    expect(narrate({ state, race: null }, 'en')!.text).toMatch(/\(1 more step\)/);
    expect(narrate({ state, race: null }, 'es')!.text).toMatch(/\(1 paso más\)/);
  }, 60_000);
  it('a run that never crashed, or whose crash was followed by a new run, keeps the plain final sentence', async () => {
    const plain = await booted();
    for (let i = 0; i < 13; i++) await plain.advance();
    expect(narrate({ state: await plain.getState(), race: null }, 'en')!.text).toMatch(/^The agent finished: its final answer arrived at step 13\. You now have 13 saved copies/);
    const api = await booted();
    await api.runToAndCrash(9);
    await api.boot(); // a new run after the crash: nothing was restored
    for (let i = 0; i < 13; i++) await api.advance();
    const state = await api.getState();
    expect(lastRestoreSinceCrash(state.transcript, state.transcript.at(-1)!.seq)).toBeNull();
    expect(narrate({ state, race: null }, 'en')!.text).toMatch(/^The agent finished: its final answer arrived at step 13\./);
  }, 60_000);
  it('a restore with no crash before it is not "since the crash"', () => {
    const transcript = [{ seq: 1, kind: 'restore', step: 9, restoreMs: 5 }, { seq: 2, kind: 'step', branch: 'main', step: 13, final: true }] as never;
    expect(lastRestoreSinceCrash(transcript, 2)).toBeNull();
  });
  it('adds the fingerprint check when it is back: same, or different, said as it is; nothing while it is pending', async () => {
    const { state } = await restoredRun(9);
    const finalSeq = state.transcript.filter(e => e.kind !== 'error').at(-1)!.seq;
    const base = narrate({ state, race: null }, 'en')!.text;
    expect(narrate({ state, race: null, verified: null }, 'en')!.text).toBe(base);
    const same = narrate({ state, race: null, verified: { seq: finalSeq, check: { matches: true, hash: 'abcdef012345', busyMs: 600 } } }, 'en')!.text;
    expect(same).toBe(`${base} It ended identical to a run without a crash: same fingerprint (abcdef012345…).`);
    expect(narrate({ state, race: null, verified: { seq: finalSeq, check: { matches: true, hash: 'abcdef012345', busyMs: 600 } } }, 'es')!.text).toMatch(/Terminó idéntico a una ejecución sin caída: misma huella \(abcdef012345…\)\.$/);
    const differ = narrate({ state, race: null, verified: { seq: finalSeq, check: { matches: false, hash: 'abcdef012345', busyMs: 600 } } }, 'en')!.text;
    expect(differ).toBe(`${base} It did not end the same as a run without a crash: the fingerprint of its final memory differs.`);
    expect(narrate({ state, race: null, verified: { seq: finalSeq, check: { matches: false, hash: 'abcdef012345', busyMs: 600 } } }, 'es')!.text).toMatch(/No terminó igual que una ejecución sin caída: la huella de su memoria final es distinta\.$/);
    // a result that belongs to another run is not used; one that could not be made says nothing
    expect(narrate({ state, race: null, verified: { seq: finalSeq + 5, check: { matches: true, hash: 'abcdef012345', busyMs: 1 } } }, 'en')!.text).toBe(base);
    expect(narrate({ state, race: null, verified: { seq: finalSeq, check: null } }, 'en')!.text).toBe(base);
  }, 60_000);
});

// P2.f (closing review): a word searched through time is narrated from the result the Inspector shows, and only while nothing else happened after it.
describe('the narrator after a search', () => {
  async function searched(word: string, steps = 8) {
    const api = await booted();
    for (let i = 0; i < steps; i++) await api.advance();
    const result = await api.searchTerm('main', word);
    const state = await api.getState();
    const afterSeq = state.transcript.filter(e => e.kind !== 'error').at(-1)!.seq;
    return { api, state, result, afterSeq };
  }
  it('a word that entered the top 10 and left it: the steps and the chunk of its row, all from the result', async () => {
    const { state, result, afterSeq } = await searched('felix');
    expect(result.enteredTop10).not.toBeNull();
    expect(result.leftTop10).not.toBeNull();
    const text = narrate({ state, race: null, search: { afterSeq, id: 1, result } }, 'en')!;
    expect(text.text).toBe(`«felix» entered the top 10 at step ${result.enteredTop10} and left it at step ${result.leftTop10}; its row lives in chunk ${result.chunk}.`);
    expect(text.panel).toBe('inspector-panel');
    expect(narrate({ state, race: null, search: { afterSeq, id: 1, result } }, 'es')!.text).toBe(`«felix» entró al top 10 en el paso ${result.enteredTop10} y salió en el paso ${result.leftTop10}; su fila vive en el chunk ${result.chunk}.`);
  }, 60_000);
  it('a word that is still in the top 10 at the last copy, one that never was, and one that is in no copy', async () => {
    // a word of the top 10 at the last copy that never left it since it entered (from the run itself, not named in advance)
    const probe = await searched('felix');
    const top = (await probe.api.inspect('main', 8)).terms!.map(t => t.term);
    let stay: Awaited<ReturnType<typeof searched>> | null = null;
    let stayWord = '';
    for (const word of top) {
      const candidate = await searched(word);
      if (candidate.result.enteredTop10 !== null && candidate.result.leftTop10 === null) { stay = candidate; stayWord = word; break; }
    }
    expect(stay, 'a word of the top 10 at step 8 that never left it').not.toBeNull();
    const last = stay!.result.rows.at(-1)!.step;
    expect(narrate({ state: stay!.state, race: null, search: { afterSeq: stay!.afterSeq, id: 1, result: stay!.result } }, 'en')!.text)
      .toBe(`«${stayWord}» entered the top 10 at step ${stay!.result.enteredTop10} and is still in it at step ${last}; its row lives in chunk ${stay!.result.chunk}.`);
    // a word of the vocabulary that was never in the top 10 in these copies
    let never: Awaited<ReturnType<typeof searched>> | null = null;
    let neverWord = '';
    for (const word of ['cow', 'cot', 'thy', 'tie', 'top', 'cry', 'cup', 'night', 'hand', 'heart', 'water', 'time']) {
      const candidate = await searched(word);
      if (candidate.result.slot !== null && candidate.result.enteredTop10 === null) { never = candidate; neverWord = word; break; }
    }
    expect(never, 'a word of the vocabulary that is in no top 10 of these copies').not.toBeNull();
    expect(narrate({ state: never!.state, race: null, search: { afterSeq: never!.afterSeq, id: 1, result: never!.result } }, 'en')!.text)
      .toBe(`«${neverWord}» was never in the top 10 in the ${never!.result.rows.length} saved copies; its row lives in chunk ${never!.result.chunk}.`);
    const none = await searched('zzzzzz');
    expect(none.result.slot).toBeNull();
    expect(narrate({ state: none.state, race: null, search: { afterSeq: none.afterSeq, id: 1, result: none.result } }, 'en')!.text).toBe(`«zzzzzz» is in none of the ${none.result.rows.length} saved copies.`);
    expect(narrate({ state: none.state, race: null, search: { afterSeq: none.afterSeq, id: 1, result: none.result } }, 'es')!.text).toBe(`«zzzzzz» no está en ninguna de las ${none.result.rows.length} copias guardadas.`);
  }, 120_000);
  it('once anything else happens the search is not narrated any more', async () => {
    const { api, result, afterSeq } = await searched('felix', 6);
    await api.advance();
    const later = await api.getState();
    expect(narrate({ state: later, race: null, search: { afterSeq, id: 1, result } }, 'en')!.text).toMatch(/^The agent took step 7/);
    // two searches in a row are two narrations, so the page can tell them apart
    const state = await api.getState();
    const a = narrate({ state: later, race: null, search: { afterSeq: later.transcript.filter(e => e.kind !== 'error').at(-1)!.seq, id: 1, result } }, 'en')!;
    const b = narrate({ state: later, race: null, search: { afterSeq: later.transcript.filter(e => e.kind !== 'error').at(-1)!.seq, id: 2, result } }, 'en')!;
    expect(a.seq).not.toBe(b.seq);
    expect(state.transcript.length).toBe(later.transcript.length);
  }, 60_000);
});

