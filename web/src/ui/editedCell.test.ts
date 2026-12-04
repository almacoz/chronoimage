/** The card of a chunk edited live puts the edited word first and shows the bytes around the edit, even deep in a full chunk. */
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { createRuntimeApi } from '../runtime/api.js';
import { chooseWindow, loadCell } from './cellCard.js';

it('renaming man to superman in branch B: the card of that chunk lists superman first and frames the edit', async () => {
  const wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  const fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8'));
  const api = createRuntimeApi({ loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null });
  await api.boot();
  for (let i = 0; i < 6; i++) await api.advance();
  await api.fork(6, { strategy: 1 });
  const man = (await api.inspect('fork-b', 6)).terms!.find(t => t.term === 'man')!;
  await api.editTerm('fork-b', man.slot, { name: 'superman' });
  const view = await api.heatmap('fork-b', 6);
  const chunkSize = 4096;
  const byte = view.editedBytes!.find(b => view.edited.includes(Math.floor(b / chunkSize)))!;
  const index = Math.floor(byte / chunkSize);
  const focus = byte - index * chunkSize;
  const plain = await loadCell(step => api.readChunk('fork-b', step, index), 6, false, () => true);
  const loaded = await loadCell(step => api.readChunk('fork-b', step, index), 6, false, () => true, focus);
  expect(plain!.runs.some(r => r.text === 'superman')).toBe(false); // the limit of 8 used to cut it
  expect(loaded!.runs[0].text).toBe('superman');
  const span = chooseWindow(loaded!.bytes!.length, loaded!.runs[0].offset, null, focus);
  expect(span.reason).toBe('edit');
  expect(span.start <= focus && focus < span.start + span.length).toBe(true);
}, 60_000);
