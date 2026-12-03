import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRuntimeApi, type Loaders } from '../runtime/api.js';
import type { FixtureSet } from '../runtime/effects.js';
import { runtimeText } from './i18n.js';
import { describeEntry } from './transcriptText.js';

let wasm: Uint8Array;
let fixtures: FixtureSet;
beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
});
const loaders = (o: Partial<Loaders> = {}): Loaders => ({ loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null, ...o });

describe('interface language', () => {
  it('English is shown unchanged', () => {
    expect(runtimeText('en', 'Live mode is not configured in this deployment')).toBe('Live mode is not configured in this deployment');
  });

  it('the Worker messages the header shows have a Spanish version (they would drift silently otherwise)', async () => {
    const messages = [
      (await createRuntimeApi(loaders({ loadFixtures: async () => null })).boot()).recordedLimitation!,
      (await createRuntimeApi(loaders()).boot({ workFactor: 10 })).recordedLimitation!,
      (await createRuntimeApi(loaders()).boot()).liveUnavailableReason!,
      'Live proxy unavailable (HTTP 404)',
      'Live LLM is switched off on this deployment',
    ];
    for (const message of messages) {
      expect(message).toBeTruthy();
      expect(runtimeText('es', message), message).not.toBe(message);
    }
    expect(runtimeText('es', 'Live proxy unavailable (HTTP 404)')).toBe('Proxy del modo en vivo no disponible (HTTP 404)');
  }, 60_000);

  it('Transcript lines keep every measured number in both languages', () => {
    const entry = { seq: 3, at: 1200, kind: 'step', branch: 'main', step: 6, final: false, computeMs: 35.7, captureMs: 4.6, changedChunks: 267, changedBytes: 1_093_632, effect: { seq: 4, origin: 'recorded', source: 'executor' } } as const;
    const numbers = (text: string) => text.match(/\d+(\.\d+)?/g);
    expect(numbers(describeEntry(entry, 'es').text)).toEqual(numbers(describeEntry(entry, 'en').text));
    expect(describeEntry(entry, 'en').text).toBe('main step 6 · compute 35.7 ms · capture 4.6 ms · 267 chunks (1.04 MiB) changed · answer 4 recorded');
  });
});
