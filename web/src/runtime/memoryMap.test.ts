/**
 * The Memory panel's data (spec 3, Requirement 28). After resuming from an image or the autosave the session has only that one
 * snapshot, so there is no earlier step to compare with: the map must not say that every chunk changed (it used to report all 2,048).
 */
import { readFile } from 'node:fs/promises';
import { CHUNK_SIZE } from '../engine/chunk.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { chooseWindow, loadCell, questionIn, readableRuns, structuresIn } from '../ui/cellCard.js';
import { createRuntimeApi, type Loaders } from './api.js';
import type { FixtureSet } from './effects.js';
import { Guest } from './guest.js';
import { parseStateBlock } from './state.js';
import { TERM_TABLE } from './termTable.js';
let wasm: Uint8Array;
let fixtures: FixtureSet;
beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
});
const loaders = (): Loaders => ({ loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null });
async function runTo(step: number) {
  const api = createRuntimeApi(loaders());
  await api.boot();
  for (let i = 0; i < step; i++) await api.advance();
  return api;
}
describe('memory map data', () => {
  it('with an earlier step it reports what changed, and which chunks hold data', async () => {
    const api = await runTo(4);
    const view = await api.heatmap('main', 4);
    expect(view.previous).toBe(true);
    expect(view.changed.length).toBeGreaterThan(0);
    expect(view.changed.length).toBeLessThan(view.chunkCount);
    expect(view.filled.length).toBeGreaterThan(0);
    expect(view.filled.length).toBeLessThan(view.chunkCount); // most of the memory is still empty (zeros)
  }, 60_000);
  it('reads a chunk from the selected snapshot and treats implicit chunks as zero bytes', async () => {
    const api = await runTo(4);
    const view = await api.heatmap('main', 4);
    const data = await api.readChunk('main', 4, view.filled[0]);
    expect(data).toBeInstanceOf(Uint8Array);
    expect(data).toHaveLength(CHUNK_SIZE);
    expect(data.some(byte => byte !== 0)).toBe(true);
    const empty = Array.from({ length: view.chunkCount }, (_, i) => i).find(i => !view.filled.includes(i));
    expect(empty).toBeDefined();
    expect(await api.readChunk('main', 4, empty!)).toEqual(new Uint8Array(CHUNK_SIZE));
    await expect(api.readChunk('main', 4, view.chunkCount)).rejects.toMatchObject({ name: 'InvalidAction' });
  }, 60_000);
  it('the first snapshot of a session has no earlier step: nothing is reported as changed', async () => {
    const api = await runTo(1);
    const view = await api.heatmap('main', 1);
    expect(view.previous).toBe(false);
    expect(view.changed).toEqual([]);
    expect(view.filled.length).toBeGreaterThan(0);
  }, 60_000);
  it('after resuming from an image the map does not claim that every chunk changed', async () => {
    const source = await runTo(9);
    const original = await source.heatmap('main', 9);
    const image = (await source.exportImage('main', 9)).bytes;

    const resumed = createRuntimeApi(loaders());
    await resumed.boot();
    await resumed.importImage(image);
    const view = await resumed.heatmap('main', 9);
    expect(view.chunkCount).toBe(2048);
    expect(view.previous).toBe(false);
    expect(view.changed.length).toBe(0); // not 2,048
    // what it can say: which chunks hold data, the same ones as in the run the image was taken from
    expect(view.filled).toEqual(original.filled);
    expect(view.filled.length).toBeLessThan(view.chunkCount);
  }, 60_000);
  it('after the next step there is an earlier step again, and the changed chunks are the real ones', async () => {
    const source = await runTo(9);
    const image = (await source.exportImage('main', 9)).bytes;
    const resumed = createRuntimeApi(loaders());
    await resumed.boot();
    await resumed.importImage(image);
    await resumed.advance();
    const view = await resumed.heatmap('main', 10);
    expect(view.previous).toBe(true);
    expect(view.changed.length).toBeGreaterThan(0);
    expect(view.changed.length).toBeLessThan(view.chunkCount);
    expect(view.changed).toEqual((await source.advance().then(() => source.heatmap('main', 10))).changed);
  }, 60_000);
});

/** The card of a memory cell (spec 4, Requirements 43 to 46) against the bytes of a real snapshot of the real agent. */
describe('memory cell card on a real snapshot', () => {
  it('the layout comes from the module\'s own exports and from the verified term table', async () => {
    const api = await runTo(6);
    const view = await api.heatmap('main', 6);
    const guest = await Guest.instantiate(await WebAssembly.compile(wasm.slice().buffer));
    expect(view.layout.state).toEqual({ offset: guest.stateRegion().ptr, bytes: guest.stateRegion().cap });
    expect(view.layout.config).toEqual({ offset: guest.configRegion().ptr, bytes: guest.configRegion().cap });
    expect(view.layout.io).toMatchObject({ offset: guest.ioRegion().ptr, bytes: guest.ioRegion().cap });
    expect(view.layout.termTable).toEqual({ offset: TERM_TABLE.offset, rowBytes: TERM_TABLE.entrySize, rows: TERM_TABLE.slots });
  }, 60_000);
  it('three-letter words show up ("man"), and a chunk with no longer text shows no text at all', async () => {
    const api = await runTo(6);
    const view = await api.heatmap('main', 6);
    const words: string[] = [];
    let withoutLongText = 0;
    for (const index of view.filled) {
      const runs = readableRuns(await api.readChunk('main', 6, index), Infinity);
      words.push(...runs.map(run => run.text));
      const hasLong = runs.some(run => run.text.length >= 4);
      if (!hasLong) {
        withoutLongText++;
        expect(runs).toEqual([]); // 3 printable bytes of binary data are not text
      }
      for (const run of runs) if (run.text.length === 3) expect(run.text).toMatch(/^[A-Za-z]{3}$/);
    }
    expect(words).toContain('man');
    expect(withoutLongText).toBeGreaterThan(0); // the binary chunks exist, so the second check ran
  }, 60_000);
  it('the term table rows named for a chunk are the rows really stored there ("felix")', async () => {
    const api = await runTo(6);
    const view = await api.heatmap('main', 6);
    const found = await api.searchTerm('main', 'felix');
    expect(found.slot).not.toBeNull();
    const slot = found.slot!;
    const chunk = found.chunk!;
    const terms = structuresIn(chunk, CHUNK_SIZE, view.layout).find(structure => structure.kind === 'terms');
    expect(terms?.rows).toBeDefined();
    expect(terms!.rows!.first).toBeLessThanOrEqual(slot);
    expect(terms!.rows!.last).toBeGreaterThanOrEqual(slot);
    // the row's text sits at byte 4 of the row, so it is a readable run at that position of the chunk
    const runs = readableRuns(await api.readChunk('main', 6, chunk), Infinity);
    expect(runs).toContainEqual({ offset: found.byteOffset! + TERM_TABLE.field.text - chunk * CHUNK_SIZE, text: 'felix' });
  }, 60_000);
  it('the state block named for a chunk holds the agent\'s ranked terms', async () => {
    const api = await runTo(6);
    const view = await api.heatmap('main', 6);
    const chunk = Math.floor(view.layout.state.offset / CHUNK_SIZE);
    const found = structuresIn(chunk, CHUNK_SIZE, view.layout).find(structure => structure.kind === 'state');
    expect(found).toMatchObject({ from: view.layout.state.offset - chunk * CHUNK_SIZE, to: view.layout.state.offset + view.layout.state.bytes - 1 - chunk * CHUNK_SIZE });
    const bytes = await api.readChunk('main', 6, chunk);
    const state = parseStateBlock(bytes.subarray(found!.from, found!.to + 1));
    const top = state.topTerms[0].term;
    expect(readableRuns(bytes, Infinity).some(run => run.text === top && run.offset >= found!.from && run.offset <= found!.to)).toBe(true);
  }, 60_000);
  it('a chunk that changed in the step and has no readable text is shown around its first changed byte', async () => {
    const api = await runTo(6);
    const view = await api.heatmap('main', 6);
    const found: number[] = [];
    for (const index of view.changed) {
      const asked: number[] = [];
      const loaded = await loadCell(async step => { asked.push(step); return api.readChunk('main', step, index); }, 6, true, () => true);
      if (loaded!.runs.length > 0) {
        expect(asked).toEqual([6]); // text: one read
        continue;
      }
      expect(asked).toEqual([6, 5]);
      found.push(index);
      const before = await api.readChunk('main', 5, index);
      const at = loaded!.change!;
      expect(at).not.toBeNull();
      expect(loaded!.bytes![at]).not.toBe(before[at]);
      expect(loaded!.bytes!.subarray(0, at)).toEqual(before.subarray(0, at)); // nothing differs before it
      expect(chooseWindow(CHUNK_SIZE, null, at).reason).toBe('change');
    }
    expect(found.length).toBeGreaterThan(0); // the case exists in the real run (70 of the 267 changed chunks at step 6 when measured)
  }, 60_000);
  it('the chunk that holds the start of the I/O buffer shows the question the agent asked at that step, exactly', async () => {
    const api = await runTo(6);
    const view = await api.heatmap('main', 6);
    const state = await api.getState();
    const asked = state.branches[0].pending!.prompt;
    expect(view.layout.io.promptBytes).toBe(new TextEncoder().encode(asked).length);
    const chunk = Math.floor(view.layout.io.offset / CHUNK_SIZE);
    const kinds = structuresIn(chunk, CHUNK_SIZE, view.layout).map(structure => structure.kind);
    expect(kinds).toEqual(['config', 'io']);
    expect(questionIn(chunk, CHUNK_SIZE, view.layout, await api.readChunk('main', 6, chunk))).toBe(asked);
    // an earlier step has its own question, and the card shows that one
    const earlier = await api.heatmap('main', 3);
    const askedThen = state.branches[0].records.find(r => r.step === 3)!.requested!.prompt;
    expect(questionIn(chunk, CHUNK_SIZE, earlier.layout, await api.readChunk('main', 3, chunk))).toBe(askedThen);
    expect(askedThen).not.toBe(asked);
  }, 60_000);
  it('after a rename and one more step the question stored in the buffer carries the edited word', async () => {
    const api = await runTo(6);
    const top = (await api.inspect('main', 6)).terms!;
    await api.editTerm('main', top[0].slot, { name: 'zebrafish' });
    await api.advance();
    const view = await api.heatmap('main', 7);
    const chunk = Math.floor(view.layout.io.offset / CHUNK_SIZE);
    const stored = questionIn(chunk, CHUNK_SIZE, view.layout, await api.readChunk('main', 7, chunk));
    expect(stored).toContain('zebrafish');
  }, 60_000);
});

