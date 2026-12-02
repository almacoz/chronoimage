/**
 * Live editing (Smalltalk-style): write into a running agent's memory at a
 * safepoint and let it continue. Real guest, shipped fixtures.
 */
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRuntimeApi, type Loaders } from './api.js';
import { DEFAULT_FORK_STEP } from './defaults.js';
import { EffectRouter, RecordedExecutor, type FixtureSet } from './effects.js';
import { Runtime } from './runtime.js';

let wasm: Uint8Array;
let fixtures: FixtureSet;

beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
});

// TEST DATA ONLY: a fake proxy reply, so a run can continue past an unrecorded question.
const fakeLive = (async () => new Response(JSON.stringify({
  text: 'test answer', model: 'test-model', provider: null, finishReason: 'stop', usage: null, cost: null, reasoningTokens: null,
}), { status: 200 })) as typeof fetch;

function loaders(overrides: Partial<Loaders> = {}): Loaders {
  return { loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null, ...overrides };
}

describe('live editing', () => {
  it('the term table read from memory matches the guest\'s own top 10 at every step', async () => {
    const api = createRuntimeApi(loaders());
    const booted = await api.boot();
    expect(booted.liveEdit).toEqual({ available: true, reason: null });
    await api.run();
    for (let step = 1; step <= 13; step++) {
      const view = await api.inspect('main', step);
      expect(view.terms!.map(t => [t.term, t.score, t.degree])).toEqual(view.state.topTerms.map(t => [t.term, t.score, t.degree]));
      expect(view.live).toBe(false); // done: no next step to use an edit
    }
  }, 60_000);

  it('a rename is written into the running instance, re-captured, and the next question uses it', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    for (let i = 0; i < DEFAULT_FORK_STEP; i++) await api.advance();
    const before = await api.inspect('main', DEFAULT_FORK_STEP);
    expect(before.live).toBe(true);
    const first = before.terms![0];
    const pendingBefore = (await api.getState()).branches[0].pending!.prompt;

    const state = await api.editTerm('main', first.slot, { name: 'chronoimage' });
    expect(state.branches[0].edits).toMatchObject([{ step: 6, slot: first.slot, term: first.term, field: 'name', from: first.term, to: 'chronoimage' }]);
    expect(state.transcript.at(-1)).toMatchObject({ kind: 'edit', branch: 'main', step: 6, from: first.term, to: 'chronoimage' });
    expect(state.branches[0].pending!.prompt).toBe(pendingBefore); // asked before the edit
    const after = await api.inspect('main', DEFAULT_FORK_STEP);
    expect(after.terms![0]).toMatchObject({ slot: first.slot, term: 'chronoimage', degree: first.degree, score: first.score });

    // Step 7 consumes the recorded answer to the old question, then asks with the new name.
    const s7 = await api.advance();
    const record = s7.branches[0].records.find(r => r.step === 7)!;
    expect(record.requested!.prompt).toContain('chronoimage');
    expect(record.requested!.prompt).not.toContain(` ${first.term},`);
    // Nobody recorded an answer for that question.
    await expect(api.advance()).rejects.toMatchObject({ name: 'LiveRequired' });
  }, 60_000);

  it('rejects names the agent could not hold, names already in memory, and edits of a finished run', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    await api.advance();
    const [a, b] = (await api.inspect('main', 1)).terms!;
    await expect(api.editTerm('main', a.slot, { name: 'No' })).rejects.toMatchObject({ name: 'InvalidAction' });
    await expect(api.editTerm('main', a.slot, { name: b.term })).rejects.toMatchObject({ name: 'InvalidAction' });
    await expect(api.editTerm('main', a.slot, { score: -1 })).rejects.toMatchObject({ name: 'InvalidAction' });
    await api.run();
    await expect(api.editTerm('main', a.slot, { score: 5 })).rejects.toMatchObject({ name: 'InvalidAction' });
  }, 60_000);

  it('a score edit on branch B (ranks by score) moves the term; the effect panel lists it and compares up to where B stopped', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    await api.run();
    await api.fork(DEFAULT_FORK_STEP, { strategy: 1 });
    const view = await api.inspect('fork-b', DEFAULT_FORK_STEP);
    // B shares main's snapshot of step 6 (strategy 0), but its live memory runs strategy 1.
    expect(view.config.strategy).toBe(0);
    expect(view.liveConfig).toEqual({ strategy: 1, workFactor: 500 });
    expect(view.terms!.map(t => t.score)).toEqual([...view.terms!.map(t => t.score)].sort((x, y) => y - x));
    const tenth = view.terms![9];
    await api.editTerm('fork-b', tenth.slot, { score: 1_000_000_000 });
    await expect(api.runBranches()).rejects.toMatchObject({ name: 'LiveRequired' });
    const state = await api.getState();
    expect(state.branches.slice(1).map(b => b.status)).toEqual(['done', 'blocked']);
    const b7 = await api.inspect('fork-b', 7);
    expect(b7.state.topTerms[0].term).toBe(tenth.term);
    const effect = (await api.forkSummary()).effect!;
    expect(effect.changes).toEqual([
      { field: 'strategy', step: 6, from: 0, to: 1 },
      { field: 'score', term: tenth.term, step: 6, from: tenth.score, to: 1_000_000_000 },
    ]);
    expect(effect.stopped).toMatchObject({ a: 'done', b: 'blocked', bError: { name: 'LiveRequired' } });
    expect(effect.finalStep).toBe(7);
    expect(effect.control).toMatchObject({ matches: true, aEdited: false });
  }, 120_000);

  it('the edit waits for the safepoint when a step is running', async () => {
    const module = await WebAssembly.compile(wasm.slice().buffer);
    const router = new EffectRouter(await RecordedExecutor.fromFixtureSet(fixtures), null);
    const rt = await Runtime.create({ module, router, strategy: 0, workFactor: 500 });
    await rt.advance();
    const slot = rt.termsAt(1)[0].slot;
    const stepping = rt.advance(); // not awaited: the step is in progress
    const edits = await rt.editTerm(slot, { score: 77 });
    await stepping;
    expect(edits[0].step).toBe(2); // applied after step 2 finished, never inside it
    expect(rt.termsAt(2).find(t => t.slot === slot)!.score).toBe(77);
  }, 60_000);

  it('only the image keeps a live edit: restore matches, cold restart and replay cannot rebuild it', async () => {
    // Recorded: the edit changes memory but the run still reaches step 7.
    const api = createRuntimeApi(loaders());
    await api.boot();
    for (let i = 0; i < DEFAULT_FORK_STEP; i++) await api.advance();
    await api.editTerm('main', (await api.inspect('main', 6)).terms![0].slot, { name: 'chronoimage' });
    await api.runToAndCrash(7);
    const race = await api.race(1);
    const by = Object.fromEntries(race.summaries.map(s => [s.strategy, s]));
    expect(by.restore).toMatchObject({ hashOk: 1, stopped: 0 });
    expect(by.cold).toMatchObject({ hashOk: 0, stopped: 0 });
    expect(by.replay).toMatchObject({ hashOk: 0, stopped: 0 });

    // With answers for the edited questions (fake Live), replay reaches the edited question and stops.
    const live = createRuntimeApi(loaders({ liveFetch: fakeLive, probeLive: async () => null }));
    await live.boot();
    for (let i = 0; i < DEFAULT_FORK_STEP; i++) await live.advance();
    await live.editTerm('main', (await live.inspect('main', 6)).terms![0].slot, { name: 'chronoimage' });
    await live.setLive(true);
    await live.runToAndCrash(9);
    const r = Object.fromEntries((await live.race(1)).summaries.map(s => [s.strategy, s]));
    expect(r.restore).toMatchObject({ hashOk: 1, stopped: 0 });
    expect(r.replay).toMatchObject({ hashOk: 0, stopped: 1, stoppedBy: 'NonDeterminismDetected at step 8' });
    expect(r.cold).toMatchObject({ hashOk: 0, stopped: 1 });
  }, 120_000);

  it('a saved image carries the edit into a new session', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    for (let i = 0; i < DEFAULT_FORK_STEP; i++) await api.advance();
    const slot = (await api.inspect('main', 6)).terms![0].slot;
    await api.editTerm('main', slot, { name: 'chronoimage' });
    const image = await api.exportImage('main', 6);
    const other = createRuntimeApi(loaders());
    await other.boot();
    await other.importImage(image.bytes);
    expect((await other.inspect('main', 6)).terms!.find(t => t.slot === slot)!.term).toBe('chronoimage');
  }, 60_000);
});

describe('advanceBranches with one branch blocked', () => {
  it('keeps stepping the other branch to the end', async () => {
    const api = createRuntimeApi(loaders());
    await api.boot();
    await api.run();
    await api.fork(DEFAULT_FORK_STEP, { strategy: 1 });
    const tenth = (await api.inspect('fork-b', DEFAULT_FORK_STEP)).terms![9];
    await api.editTerm('fork-b', tenth.slot, { score: 1_000_000_000 });
    let state = await api.getState();
    for (let i = 0; i < 20 && !state.branches.slice(1).every(b => b.status === 'done' || b.status === 'blocked'); i++) state = await api.advanceBranches();
    expect(state.branches.slice(1).map(b => [b.status, b.step])).toEqual([['done', 13], ['blocked', 7]]);
    await expect(api.advanceBranches()).rejects.toMatchObject({ name: 'LiveRequired' }); // only B left: retried, still blocked
  }, 120_000);
});
