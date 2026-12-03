import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { createRuntimeApi, type Loaders } from '../runtime/api.js';
import type { FixtureSet } from '../runtime/effects.js';
import { PromptNotAllowedError } from '../runtime/effects.js';
import { inspectModule, MAX_MODULE_BYTES, ModuleRejectedError } from '../runtime/moduleInspect.js';
import { buildModule } from '../runtime/wasmBuilder.js';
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

  it('every message a module from an image can be refused with has a Spanish version', () => {
    const real = (build: () => Uint8Array): string => {
      try {
        inspectModule(build());
      } catch (error) {
        if (error instanceof ModuleRejectedError) return error.message;
        throw error;
      }
      throw new Error('the module was accepted');
    };
    const messages = [
      real(() => new Uint8Array(MAX_MODULE_BYTES + 1)),
      real(() => new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])),
      real(() => buildModule({ imports: 2 })),
      real(() => buildModule({ start: true })),
      real(() => buildModule({ memory: { flags: 0, min: 128 } })),
      real(() => buildModule({ memory: { flags: 1, min: 64, max: 128 } })),
      real(() => buildModule({ memory: { flags: 1, min: 256, max: 256 } })),
      real(() => buildModule({ memory: { flags: 3, min: 128, max: 128 } })),
      real(() => buildModule({ memory: null })),
      real(() => buildModule({ memory: { flags: 1, min: 128, max: 128 }, memoryCount: 2 })),
      real(() => buildModule({ exports: [{ name: 'memory', kind: 2 }] })),
      new PromptNotAllowedError('x').message,
      'Recorded responses are not used for a module loaded from an image. Turn Live on to run it.',
      new ModuleRejectedError('compile', 'The module does not compile: CompileError: wasm validation').message,
      new ModuleRejectedError('state', 'The module cannot run the saved state: Guest state layout v0').message,
      new ModuleRejectedError('state', "The module's state block does not parse after restoring the image: bad magic").message,
      'The file is 20.00 MiB; an image is at most 16.00 MiB. Nothing was read.',
      'There is no module waiting for confirmation',
    ];
    for (const message of messages) {
      expect(runtimeText('es', message), message).not.toBe(message);
      expect(runtimeText('en', message)).toBe(message);
    }
    // numbers and hashes survive the translation
    expect(runtimeText('es', 'The file is 20.00 MiB; an image is at most 16.00 MiB. Nothing was read.')).toBe('El archivo pesa 20.00 MiB; una imagen pesa como máximo 16.00 MiB. No se leyó nada.');
  });
  it('the saved-module Transcript lines keep the hash prefix and the size in both languages', () => {
    const base = { seq: 1, at: 10, kind: 'module', sha256: 'ab12cd34ef56' + '0'.repeat(52), bytes: 428_716 } as const;
    for (const action of ['found', 'confirmed', 'cancelled'] as const) {
      for (const lang of ['en', 'es'] as const) {
        const text = describeEntry({ ...base, action }, lang).text;
        expect(text, `${action} ${lang}`).toContain('sha256 ab12cd34ef56');
        expect(text).toContain('418.7 KiB');
      }
    }
    expect(describeEntry({ ...base, action: 'found' }, 'es').text).not.toBe(describeEntry({ ...base, action: 'found' }, 'en').text);
  });
  it('Transcript lines keep every measured number in both languages', () => {
    const entry = { seq: 3, at: 1200, kind: 'step', branch: 'main', step: 6, final: false, computeMs: 35.7, captureMs: 4.6, changedChunks: 267, changedBytes: 1_093_632, effect: { seq: 4, origin: 'recorded', source: 'executor' } } as const;
    const numbers = (text: string) => text.match(/\d+(\.\d+)?/g);
    expect(numbers(describeEntry(entry, 'es').text)).toEqual(numbers(describeEntry(entry, 'en').text));
    expect(describeEntry(entry, 'en').text).toBe('main step 6 · compute 35.7 ms · capture 4.6 ms · 267 chunks (1.04 MiB) changed · answer 4 recorded');
  });
});
