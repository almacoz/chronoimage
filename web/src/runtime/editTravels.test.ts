/** A live edit travels in the image: branch B saved after renaming man to superman, opened in a fresh page, still holds superman. */
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { createRuntimeApi } from './api.js';

it('the image of an edited branch carries the edit into a fresh agent', async () => {
  const wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  const fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8'));
  const make = () => createRuntimeApi({ loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null });
  const api = make();
  await api.boot();
  for (let i = 0; i < 6; i++) await api.advance();
  await api.fork(6, { strategy: 1 });
  const man = (await api.inspect('fork-b', 6)).terms!.find(t => t.term === 'man')!;
  const state = await api.editTerm('fork-b', man.slot, { name: 'superman' });
  const b = state.branches.find(x => x.id === 'fork-b')!;
  const step = b.snapshotSteps.at(-1)!;
  const image = await api.exportImage('fork-b', step);
  const fresh = make();
  await fresh.boot();
  const opened = await fresh.importImage(image.bytes);
  const view = await fresh.inspect('main', opened.step);
  expect(view.terms!.some(t => t.term === 'superman')).toBe(true);
  expect(view.terms!.some(t => t.term === 'man' && t.slot === man.slot)).toBe(false);
}, 60_000);
