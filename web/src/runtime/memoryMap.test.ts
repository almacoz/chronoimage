/**
 * The Memory panel's data (spec 3, Requirement 28). After resuming from an image or the autosave the session has only that one
 * snapshot, so there is no earlier step to compare with: the map must not say that every chunk changed (it used to report all 2,048).
 */
import { readFile } from 'node:fs/promises';
import { CHUNK_SIZE } from '../engine/chunk.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRuntimeApi, type Loaders } from './api.js';
import type { FixtureSet } from './effects.js';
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
