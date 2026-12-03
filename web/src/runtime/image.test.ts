/**
 * Property 3: image round trip and tamper detection (Requirements 7.1–7.3),
 * against real snapshots of the real guest.
 */
import { readFile } from 'node:fs/promises';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '../engine/chunk.js';
import { createRuntimeApi, type AppState, type RuntimeApi } from './api.js';
import { DEFAULT_WORK_FACTOR } from './defaults.js';
import { EffectRouter, RecordedExecutor, type FixtureSet } from './effects.js';
import {
  CANONICAL_GZIP_PREFIX,
  GZIP_HEADER_BYTES,
  exportImage,
  ImageFormatError,
  ImageIntegrityError,
  importImage,
  ModuleMismatchError,
  VersionMismatchError,
  encodeBody,
  gzipCanonical,
  type ImageHeader,
} from './image.js';
import { Runtime } from './runtime.js';

const TYPED = [ImageFormatError, ImageIntegrityError, ModuleMismatchError, VersionMismatchError];
let wasm: Uint8Array;
let moduleHash: string;
let module: WebAssembly.Module;
let fixtures: FixtureSet;
let run: Runtime;

beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  moduleHash = await sha256Hex(wasm);
  module = await WebAssembly.compile(wasm.slice().buffer);
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
  run = await Runtime.create({ module, router: new EffectRouter(await RecordedExecutor.fromFixtureSet(fixtures), null), workFactor: DEFAULT_WORK_FACTOR });
  await run.run();
});

const exportAt = (step: number) =>
  exportImage({ store: run.chunkStore, snapshot: run.snapshot(step)!, log: run.effectLog, moduleSha256: moduleHash, strategy: 0, workFactor: DEFAULT_WORK_FACTOR });

describe('image export', () => {
  it('writes a canonical gzip header that any gzip tool accepts, and reports its size separately from the delta', async () => {
    const { bytes, telemetry } = await exportAt(6);
    expect([...bytes.subarray(0, CANONICAL_GZIP_PREFIX.length)]).toEqual([...CANONICAL_GZIP_PREFIX]);
    const { gunzipSync } = await import('node:zlib');
    expect(gunzipSync(bytes).byteLength).toBe(telemetry.uncompressedBytes);
    expect(telemetry.imageBytes).toBe(bytes.byteLength);
    expect(telemetry.payloadChunks + telemetry.zeroChunks).toBeLessThanOrEqual(2048);
    expect(telemetry.effectLogEntries).toBe(run.snapshot(6)!.effectLogCursor);
    expect(new TextDecoder().decode(bytes)).not.toMatch(/sk-or-|bearer /i);
  });
});

describe('Property 3: round trip', () => {
  it('import(export(S)) restores exactly S, for every snapshot of the run', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 13 }), async step => {
        const { bytes } = await exportAt(step);
        const image = await importImage(bytes, moduleHash);
        expect(image.snapshot).toEqual(run.snapshot(step));
        expect(image.log.toArray()).toEqual(run.effectLog.toArray().slice(0, run.snapshot(step)!.effectLogCursor));
        const { runtime } = await Runtime.fromSnapshot({
          module, router: new EffectRouter(RecordedExecutor.empty(), null), store: image.store, snapshot: image.snapshot,
          log: image.log, strategy: image.header.strategy, workFactor: image.header.workFactor,
        });
        expect(await runtime.memoryHash()).toBe(await run.snapshotMemoryHash(step));
        expect([runtime.step, runtime.effectCursor]).toEqual([step, run.snapshot(step)!.effectLogCursor]);
      }),
      { numRuns: 13 },
    );
  }, 120_000);

  it('a resumed image continues to the same final memory as the uninterrupted run', async () => {
    const { bytes } = await exportAt(7);
    const image = await importImage(bytes, moduleHash);
    const { runtime } = await Runtime.fromSnapshot({
      module, router: new EffectRouter(await RecordedExecutor.fromFixtureSet(fixtures), null), store: image.store,
      snapshot: image.snapshot, log: image.log, strategy: 0, workFactor: DEFAULT_WORK_FACTOR,
    });
    await runtime.run();
    expect(runtime.status).toBe('done');
    expect(await runtime.memoryHash()).toBe(await run.memoryHash());
  }, 60_000);
});

describe('Property 3: tamper detection', () => {
  let api: RuntimeApi;
  let before: AppState;
  let beforeHash: string;
  let image: Uint8Array;
  let fresh: Awaited<ReturnType<typeof importImage>>;

  beforeAll(async () => {
    api = createRuntimeApi({ loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null });
    await api.boot();
    await api.advance();
    await api.advance();
    before = await api.getState();
    beforeHash = await api.memoryHash('main');
    image = (await exportAt(5)).bytes;
    fresh = await importImage(image, moduleHash);
  });

  it('any single-byte corruption fails with a typed error and changes no state', async () => {
    await fc.assert(
      fc.asyncProperty(fc.nat(image.length - 1), fc.integer({ min: 1, max: 255 }), async (index, mask) => {
        const corrupted = image.slice();
        corrupted[index] ^= mask;
        const lastSeq = (await api.getState()).transcript.at(-1)!.seq;
        const error = await api.importImage(corrupted).catch(e => e);
        expect(TYPED.some(T => error instanceof T), `byte ${index}: ${String(error)}`).toBe(true);
        // The rejection is shown (one Transcript line); nothing else changes.
        const after = await api.getState();
        expect({ ...after, transcript: [] }).toEqual({ ...before, transcript: [] });
        const added = after.transcript.filter(e => e.seq > lastSeq);
        expect(added.map(e => e.kind)).toEqual(['error']);
        expect(await api.memoryHash('main')).toBe(beforeHash);
      }),
      { numRuns: 300 },
    );
  }, 300_000);

  it('every bit of the gzip header, the last deflate byte and the gzip trailer is checked', async () => {
    // The last deflate byte (just before the 8-byte trailer) holds padding bits
    // a decoder ignores; the tamper property found them, the header digest covers them.
    const positions = [...Array(GZIP_HEADER_BYTES).keys(), ...Array.from({ length: 9 }, (_, i) => image.length - 9 + i)];
    for (const index of positions) {
      for (let bit = 0; bit < 8; bit++) {
        const corrupted = image.slice();
        corrupted[index] ^= 1 << bit;
        await expect(importImage(corrupted, moduleHash), `byte ${index} bit ${bit}`).rejects.toSatisfy((e: unknown) => TYPED.some(T => e instanceof T));
      }
    }
  });

  it('rejects truncation, a different module and a different version', async () => {
    await expect(importImage(image.subarray(0, image.length - 1), moduleHash)).rejects.toBeInstanceOf(ImageIntegrityError);
    await expect(importImage(image.subarray(0, 5), moduleHash)).rejects.toBeInstanceOf(ImageFormatError);
    await expect(importImage(image, 'f'.repeat(64))).rejects.toBeInstanceOf(ModuleMismatchError);

    // A well-formed image of a version that does not exist (correct hashes, so only the version differs).
    // Version 2 used to be this test's "other version"; since spec 2 it is a real format.
    const payloads = fresh.header.payloads.map(h => fresh.store.get(h)!);
    const v3: ImageHeader = { ...fresh.header, version: 3 };
    await expect(importImage(await gzipCanonical(await encodeBody(v3, payloads)), moduleHash)).rejects.toBeInstanceOf(VersionMismatchError);
    // Version 2 without an embedded module is valid, and is still only for the module it names.
    const v2: ImageHeader = { ...fresh.header, version: 2 };
    const v2File = await gzipCanonical(await encodeBody(v2, payloads));
    expect((await importImage(v2File, moduleHash)).embeddedModule).toBeNull();
    await expect(importImage(v2File, 'f'.repeat(64))).rejects.toBeInstanceOf(ModuleMismatchError);
    await expect(importImage(new TextEncoder().encode('not an image at all, just text'), moduleHash)).rejects.toBeInstanceOf(ImageFormatError);
  });

  it('content edited and re-compressed (valid gzip CRC) fails the content hash', async () => {
    // Decompress, change one answer in the header, re-compress: gzip's CRC is
    // valid again, so only the SHA-256 trailer can catch it.
    const body = new Uint8Array(await new Response(new Blob([image.slice().buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    const text = new TextDecoder().decode(body);
    const answer = fresh.header.effectLog[0].response;
    const at = text.indexOf(answer);
    expect(at).toBeGreaterThan(0);
    const edited = body.slice();
    edited[new TextEncoder().encode(text.slice(0, at)).length] ^= 0x20; // flip the case of one letter
    await expect(importImage(await gzipCanonical(edited), moduleHash)).rejects.toThrow('content hash');
  });

  it('a valid import replaces the run; a failed one never does', async () => {
    const other = createRuntimeApi({ loadModule: async () => wasm, loadFixtures: async () => fixtures, liveFetch: null });
    await other.boot();
    const result = await other.importImage(image);
    expect(result.step).toBe(5);
    expect(result.restoreMs).toBeGreaterThan(0);
    expect(result.state.imported).toMatchObject({ step: 5, imageBytes: image.length });
    expect(result.state.branches[0]).toMatchObject({ step: 5, status: 'ready', snapshotSteps: [5] });
    expect(await other.memoryHash('main')).toBe(await run.snapshotMemoryHash(5));
    const finished = await other.run();
    expect(finished.branches[0].status).toBe('done');
    expect(await other.memoryHash('main')).toBe(await run.memoryHash());
  }, 60_000);
});
