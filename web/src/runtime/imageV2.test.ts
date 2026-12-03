/**
 * Image format version 2 (spec 2, Phase B, Requirements 19, 20 and 23.1): the module travels inside
 * the file. These extend Property 3 (image.test.ts, which still passes unchanged for version 1).
 * Real snapshots of the real guest; the "other" module is the frozen one with a custom section
 * appended (same code, another SHA-256), and hostile modules are built byte by byte.
 */
import { readFile } from 'node:fs/promises';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '../engine/chunk.js';
import { DEFAULT_WORK_FACTOR } from './defaults.js';
import { EffectRouter, RecordedExecutor, type FixtureSet } from './effects.js';
import {
  GZIP_HEADER_BYTES,
  IMAGE_VERSION,
  MAX_IMAGE_FILE_BYTES,
  MAX_INFLATED_BYTES,
  ImageFormatError,
  ImageIntegrityError,
  ModuleMismatchError,
  ModuleRejectedError,
  VersionMismatchError,
  encodeBody,
  exportImage,
  gzipCanonical,
  importImage,
  openImage,
  type ImageHeader,
} from './image.js';
import { Runtime } from './runtime.js';
import { buildModule, withCustomSection } from './wasmBuilder.js';
import { MAX_MODULE_BYTES } from './moduleInspect.js';

const TYPED = [ImageFormatError, ImageIntegrityError, ModuleMismatchError, ModuleRejectedError, VersionMismatchError];

let wasm: Uint8Array;
let hash: string;
let run: Runtime;
let fixtures: FixtureSet;
let otherModule: Uint8Array;
let otherHash: string;

beforeAll(async () => {
  wasm = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  hash = await sha256Hex(wasm);
  fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
  const compiled = await WebAssembly.compile(wasm.slice().buffer);
  run = await Runtime.create({ module: compiled, router: new EffectRouter(await RecordedExecutor.fromFixtureSet(fixtures), null), workFactor: DEFAULT_WORK_FACTOR });
  await run.run();
  otherModule = withCustomSection(wasm);
  otherHash = await sha256Hex(otherModule);
});

const exportV2 = (step: number, module: Uint8Array = wasm, moduleSha256 = hash) =>
  exportImage({ store: run.chunkStore, snapshot: run.snapshot(step)!, log: run.effectLog, moduleSha256, strategy: 0, workFactor: DEFAULT_WORK_FACTOR, module });
const exportV1 = (step: number) =>
  exportImage({ store: run.chunkStore, snapshot: run.snapshot(step)!, log: run.effectLog, moduleSha256: hash, strategy: 0, workFactor: DEFAULT_WORK_FACTOR });

describe('version 2 round trip', () => {
  it('carries the module: version 2, its size in the header, the same restore as version 1, and a bigger file only by about the module', async () => {
    const v1 = await exportV1(9);
    const v2 = await exportV2(9);
    expect(v2.telemetry.moduleBytes).toBe(wasm.byteLength);
    expect(v1.telemetry.moduleBytes).toBe(0);
    expect(v2.telemetry.uncompressedBytes - v1.telemetry.uncompressedBytes).toBeGreaterThanOrEqual(wasm.byteLength);
    const a = await importImage(v1.bytes, hash);
    const b = await importImage(v2.bytes, hash);
    expect(a.header.version).toBe(1);
    expect(b.header.version).toBe(IMAGE_VERSION);
    expect(b.header.module).toEqual({ bytes: wasm.byteLength });
    expect(b.embeddedModule).toEqual(wasm);
    expect(a.embeddedModule).toBeNull();
    expect(b.snapshot).toEqual(a.snapshot);
    expect(b.header.manifest).toEqual(a.header.manifest);
  });

  it('import(export(S)) with the module restores exactly S, for every snapshot (property)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 13 }), async step => {
        const { bytes } = await exportV2(step);
        const image = await importImage(bytes, hash);
        expect(image.snapshot).toEqual(run.snapshot(step));
        expect(image.log.length).toBe(run.snapshot(step)!.effectLogCursor);
        expect(await sha256Hex(image.embeddedModule!)).toBe(hash);
      }),
      { numRuns: 13 },
    );
  });

  it('a version 1 image written before this change is still read, and importImage still refuses another module with a typed error', async () => {
    const { bytes } = await exportV1(6);
    expect((await importImage(bytes, hash)).header.version).toBe(1);
    await expect(importImage(bytes, otherHash)).rejects.toBeInstanceOf(ModuleMismatchError);
    await expect(openImage(bytes, otherHash)).rejects.toBeInstanceOf(ModuleMismatchError); // no embedded module: nothing to offer
    expect((await openImage(bytes, hash)).kind).toBe('loaded');
  });
});

describe('opening an image whose module is not the loaded one', () => {
  it('a foreign module comes back as "foreign", inspected and not instantiated; importImage still refuses it', async () => {
    const { bytes } = await exportV2(9);
    const opened = await openImage(bytes, otherHash);
    expect(opened.kind).toBe('foreign');
    if (opened.kind !== 'foreign') return;
    expect(opened.moduleSha256).toBe(hash);
    expect(opened.module).toEqual(wasm);
    expect(opened.facts.memory).toEqual({ initial: 128, maximum: 128 });
    expect(opened.image.snapshot.step).toBe(9);
    // The strict entry point is unchanged: restoring into the loaded module with this file is refused.
    await expect(importImage(bytes, otherHash)).rejects.toBeInstanceOf(ModuleMismatchError);
  });

  it('the module that matches the loaded one is "loaded", embedded or not', async () => {
    const { bytes } = await exportV2(9);
    expect((await openImage(bytes, hash)).kind).toBe('loaded');
  });

  it('a module with an import, a start function, a growable memory, or a missing export is refused by name, and nothing is returned', async () => {
    const cases: Array<[string, Uint8Array, string]> = [
      ['import', buildModule({ imports: 1 }), 'imports'],
      ['start', buildModule({ start: true }), 'start'],
      ['growable', buildModule({ memory: { flags: 1, min: 64, max: 128 } }), 'memory'],
      ['no memory', buildModule({ memory: null }), 'memory'],
      ['missing export', buildModule({ exports: [{ name: 'memory', kind: 2 }] }), 'exports'],
    ];
    for (const [label, module, check] of cases) {
      const moduleHash = await sha256Hex(module);
      const { bytes } = await exportV2(9, module, moduleHash);
      const error = await openImage(bytes, hash).catch(e => e);
      expect(error, label).toBeInstanceOf(ModuleRejectedError);
      expect((error as ModuleRejectedError).check, label).toBe(check);
    }
  });

  it('an image whose memory does not match its module (chunks of 8 MiB, a module of 4 MiB) is refused', async () => {
    const small = buildModule({ memory: { flags: 1, min: 64, max: 64 } });
    const { bytes } = await exportV2(9, small, await sha256Hex(small));
    const error = await openImage(bytes, hash).catch(e => e);
    expect(error).toBeInstanceOf(ModuleRejectedError);
    expect((error as ModuleRejectedError).check).toBe('memory');
  });
});

describe('version 2 tamper detection (the embedded module included)', () => {
  let image: Uint8Array;
  let bodyStart: number;
  beforeAll(async () => {
    image = (await exportV2(6)).bytes;
    bodyStart = GZIP_HEADER_BYTES;
  });

  it('any single-byte corruption of the file, anywhere, fails with a typed error (property, 300 random positions)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.nat(image.length - 1), fc.integer({ min: 1, max: 255 }), async (index, mask) => {
        const corrupted = image.slice();
        corrupted[index] ^= mask;
        const error = await openImage(corrupted, otherHash).catch(e => e);
        expect(TYPED.some(T => error instanceof T), `byte ${index}: ${String(error)}`).toBe(true);
      }),
      { numRuns: 300 },
    );
  }, 300_000);

  it('every bit of the gzip header, the last deflate byte and the gzip trailer is still checked in version 2', async () => {
    const positions = [...Array(GZIP_HEADER_BYTES).keys(), ...Array.from({ length: 9 }, (_, i) => image.length - 9 + i)];
    for (const index of positions) {
      for (let bit = 0; bit < 8; bit++) {
        const corrupted = image.slice();
        corrupted[index] ^= 1 << bit;
        await expect(openImage(corrupted, otherHash), `byte ${index} bit ${bit}`).rejects.toSatisfy((e: unknown) => TYPED.some(T => e instanceof T));
      }
    }
    expect(bodyStart).toBe(GZIP_HEADER_BYTES);
  });

  /** Decompress, edit the body, recompress with a valid gzip header and CRC: only the content digests can catch it. */
  const gunzip = async (file: Uint8Array) => new Uint8Array(await new Response(new Blob([file.slice().buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const locateModule = async (file: Uint8Array) => {
    const body = await gunzip(file);
    const jsonLength = new DataView(body.buffer).getUint32(0, true);
    const header = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + jsonLength))) as ImageHeader;
    const start = 4 + jsonLength + header.payloads.length * 4096;
    return { body, start, length: header.module!.bytes };
  };

  it('a byte of the embedded module changed and the file re-compressed with a valid CRC fails the content hash', async () => {
    const { body, start, length } = await locateModule(image);
    for (const offset of [0, 8, Math.floor(length / 2), length - 1]) {
      const edited = body.slice();
      edited[start + offset] ^= 0x01;
      await expect(openImage(await gzipCanonical(edited), otherHash), `module byte ${offset}`).rejects.toThrow('content hash');
    }
  });

  it('the module swapped for another and the trailer recomputed (everything consistent but the header) fails the module hash', async () => {
    const { body, start, length } = await locateModule(image);
    // Same length, different bytes: patch the module and recompute the SHA-256 trailer so only the header's module hash is left to catch it.
    const edited = body.slice();
    edited[start + length - 1] ^= 0xff;
    const content = edited.subarray(0, edited.length - 32);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', content));
    edited.set(digest, edited.length - 32);
    const error = await openImage(await gzipCanonical(edited), otherHash).catch(e => e);
    expect(error).toBeInstanceOf(ImageIntegrityError);
    expect((error as Error).message).toContain('embedded module does not match');
  });

  it('a header that declares a module the body does not hold, or a size out of range, is refused', async () => {
    const fresh = await importImage(image, hash);
    const payloads = fresh.header.payloads.map(h => fresh.store.get(h)!);
    for (const declared of [0, -1, 1.5, MAX_MODULE_BYTES + 1, 'big']) {
      const header = { ...fresh.header, module: { bytes: declared as number } } as ImageHeader;
      await expect(openImage(await gzipCanonical(await encodeBody(header, payloads, wasm)), otherHash), String(declared)).rejects.toBeInstanceOf(ImageFormatError);
    }
    // Declares 5 bytes more than are there.
    const lying = { ...fresh.header, module: { bytes: wasm.byteLength + 5 } } as ImageHeader;
    await expect(openImage(await gzipCanonical(await encodeBody(lying, payloads, wasm)), otherHash)).rejects.toBeInstanceOf(ImageIntegrityError);
    // A version 1 header cannot carry a module.
    const v1WithModule = { ...fresh.header, version: 1, module: { bytes: wasm.byteLength } } as ImageHeader;
    await expect(openImage(await gzipCanonical(await encodeBody(v1WithModule, payloads, wasm)), otherHash)).rejects.toBeInstanceOf(ImageFormatError);
  });
});

describe('size limits', () => {
  it('a file over the limit is refused before it is read, and a compressed bomb is stopped while inflating', async () => {
    // A file that is otherwise well-formed (canonical gzip header, valid digest, random incompressible
    // content), so only the file-size limit can be the reason it is refused. (Zeros of that size would not
    // do: they are not a gzip, and would be refused for that reason even with no limit; found by removing it.)
    const random = new Uint8Array(MAX_IMAGE_FILE_BYTES);
    for (let offset = 0; offset < random.length; offset += 65536) crypto.getRandomValues(random.subarray(offset, offset + 65536));
    const huge = await gzipCanonical(random);
    expect(huge.byteLength).toBeGreaterThan(MAX_IMAGE_FILE_BYTES);
    const tooBig = await importImage(huge, hash).catch(e => e);
    expect(tooBig).toBeInstanceOf(ImageFormatError);
    expect((tooBig as Error).message).toContain('an image is at most');
    // A genuine, tiny gzip whose body is 3x the inflated cap of zeros: the outer digest is valid (we compute it),
    // so only the inflate limit can stop it.
    const bomb = await gzipCanonical(new Uint8Array(MAX_INFLATED_BYTES * 3));
    expect(bomb.byteLength).toBeLessThan(200_000);
    const error = await importImage(bomb, hash).catch(e => e);
    expect(error).toBeInstanceOf(ImageFormatError);
    expect((error as Error).message).toContain('expands to more than');
  });

  it('an image exactly under the cap still imports (the cap is not in the way of a real image)', async () => {
    const { bytes, telemetry } = await exportV2(13);
    expect(telemetry.uncompressedBytes).toBeLessThan(MAX_INFLATED_BYTES);
    expect(bytes.byteLength).toBeLessThan(MAX_IMAGE_FILE_BYTES);
    expect((await importImage(bytes, hash)).snapshot.step).toBe(13);
  });
});

describe('writing', () => {
  it('refuses to embed a module that is not the one the header names, or an empty or oversize one', async () => {
    await expect(exportV2(6, otherModule, hash)).rejects.toBeInstanceOf(ImageIntegrityError);
    await expect(exportV2(6, new Uint8Array(0), hash)).rejects.toBeInstanceOf(ImageFormatError);
    await expect(exportV2(6, new Uint8Array(MAX_MODULE_BYTES + 1), hash)).rejects.toBeInstanceOf(ImageFormatError);
  });
});
