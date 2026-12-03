/**
 * Portable image (.chrono), Requirement 7 and, from version 2, spec 2's Requirement 19.
 * One gzip file, self-contained:
 *
 *   gzip(  u32 LE header length
 *        | header JSON (UTF-8): format, version, module SHA-256, step, cursor,
 *          chunk size, manifest (one SHA-256 per chunk), payload hash list,
 *          effect-log prefix [0, cursor), strategy, work factor, created at,
 *          and, in version 2 only, module: { bytes }
 *        | payload chunks (every distinct non-zero chunk the manifest uses)
 *        | version 2 only: the WebAssembly module's bytes (header.module.bytes of them)
 *        | SHA-256 of everything above (32 bytes) )
 *
 * Version 1 has no module and is read exactly as before. Version 2 appends the
 * module after the payload chunks; every existing digest covers it without change
 * (the gzip FEXTRA digest covers the whole compressed stream, the trailer the whole
 * body), and one more check ties it to the header: SHA-256 of the embedded bytes
 * must equal header.moduleSha256.
 *
 * The gzip header is written in one canonical form and carries, in a
 * standard FEXTRA subfield "CI", the SHA-256 of everything after the header
 * (the deflate stream and gzip's CRC-32 and length). Any gzip tool can still
 * decompress the file. On import the header is checked byte for byte and the
 * digest before decompressing, so every byte of the file is covered,
 * including the deflate padding bits in the last compressed byte that a
 * decoder ignores (found by the tamper property: without this digest,
 * flipping them left the content, its CRC and its hashes unchanged). The
 * content's own SHA-256 trailer and per-chunk hashes are checked after.
 * Import verifies everything before it returns anything.
 *
 * Size limits (spec 2, design.md "Caps"): a file over MAX_IMAGE_FILE_BYTES is refused
 * before it is read, and decompression stops as soon as it would pass
 * MAX_INFLATED_BYTES, so a small compressed bomb cannot exhaust memory.
 *
 * Two entry points differ on purpose. importImage is for the module this app has
 * loaded: any other module hash is a ModuleMismatch, whatever the file embeds, so a
 * caller that restores into the loaded module can never be handed a foreign one.
 * openImage may also return an embedded module that differs, but only after it
 * passed inspectModule (no imports, no start function, one fixed memory, the
 * exports an agent needs); nothing is instantiated here, and running it needs the
 * user's consent (Requirement 21).
 */
import { CHUNK_SIZE, ChunkStore, hashChunk, sha256Hex } from '../engine/chunk.js';
import type { Snapshot } from '../engine/engine.js';
import { EffectLog, type LogEntry } from './effects.js';
import { inspectModule, MAX_MODULE_BYTES, WASM_PAGE_BYTES, ModuleRejectedError, type ModuleFacts } from './moduleInspect.js';

export const IMAGE_FORMAT = 'chronoimage';
/** The newest version: it can carry the module. */
export const IMAGE_VERSION = 2;
/** The first version: no module. Still read, and still written when the module is not embedded. */
export const IMAGE_VERSION_WITHOUT_MODULE = 1;
export const IMAGE_EXTENSION = '.chrono';
/** A dropped file larger than this is refused before it is read (compressed data cannot meaningfully exceed the inflated cap). */
export const MAX_IMAGE_FILE_BYTES = 16 * 1024 * 1024;
/**
 * What a valid image can inflate to: up to 8 MiB of payload chunks, a module up to 1 MiB and a header
 * (172,123 bytes measured at step 13, so 4 MiB is generous), rounded to 16 MiB.
 */
export const MAX_INFLATED_BYTES = 16 * 1024 * 1024;
/**
 * ID1 ID2 CM FLG(FEXTRA) MTIME(4)=0 XFL=0 OS=unknown, XLEN=36,
 * subfield SI1 SI2 = "CI", LEN=32; then 32 bytes of SHA-256.
 */
export const CANONICAL_GZIP_PREFIX = Uint8Array.of(0x1f, 0x8b, 0x08, 0x04, 0, 0, 0, 0, 0x00, 0xff, 36, 0, 0x43, 0x49, 32, 0);
export const GZIP_HEADER_BYTES = CANONICAL_GZIP_PREFIX.length + 32;
const TRAILER_BYTES = 32;

export class ImageFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageFormat';
  }
}
export class VersionMismatchError extends Error {
  constructor(found: unknown) {
    super(`Image format version ${String(found)}; this app reads versions ${IMAGE_VERSION_WITHOUT_MODULE} and ${IMAGE_VERSION}`);
    this.name = 'VersionMismatch';
  }
}
export class ModuleMismatchError extends Error {
  constructor(found: string, expected: string) {
    super(`Image was saved by agent module ${found.slice(0, 12)}…, this app runs ${expected.slice(0, 12)}…`);
    this.name = 'ModuleMismatch';
  }
}
export class ImageIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IntegrityError';
  }
}
export { ModuleRejectedError };

export interface ImageHeader {
  format: typeof IMAGE_FORMAT;
  version: number;
  moduleSha256: string;
  createdAt: string;
  step: number;
  effectLogCursor: number;
  strategy: number;
  workFactor: number;
  chunkSize: number;
  zeroChunkHash: string;
  /** One hash per chunk of memory, in order. */
  manifest: string[];
  /** Hashes of the payload chunks, in payload order (distinct, non-zero). */
  payloads: string[];
  effectLog: LogEntry[];
  /** Version 2: the module's bytes follow the payload chunks. Absent in version 1 and in a version 2 image without one. */
  module?: { bytes: number };
}

export interface ImageTelemetry {
  imageBytes: number;
  uncompressedBytes: number;
  payloadChunks: number;
  zeroChunks: number;
  effectLogEntries: number;
  /** Bytes of the embedded WebAssembly module, 0 if none. */
  moduleBytes: number;
  /** Export: build + compress. Import: decompress + every check. */
  timeMs: number;
}

// --- gzip -------------------------------------------------------------------

class InflateLimitError extends Error {}

/** Read a stream to the end; with a limit, stop and cancel as soon as it would be passed. */
async function readAll(stream: ReadableStream<Uint8Array>, limit: number | null): Promise<Uint8Array> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (limit !== null && total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new InflateLimitError();
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

async function pipe(bytes: Uint8Array, transform: CompressionStream | DecompressionStream, limit: number | null = null): Promise<Uint8Array> {
  const source = new Blob([bytes.slice().buffer]).stream();
  return readAll(source.pipeThrough(transform as unknown as ReadableWritablePair<Uint8Array, Uint8Array>), limit);
}

export async function gzipCanonical(body: Uint8Array): Promise<Uint8Array> {
  const out = await pipe(body, new CompressionStream('gzip'));
  if (out.length < 18 || out[0] !== 0x1f || out[1] !== 0x8b || out[2] !== 0x08 || out[3] !== 0x00) {
    throw new ImageFormatError('Unexpected gzip header from CompressionStream');
  }
  const rest = out.subarray(10); // deflate stream + CRC-32 + ISIZE
  const file = new Uint8Array(GZIP_HEADER_BYTES + rest.length);
  file.set(CANONICAL_GZIP_PREFIX, 0);
  file.set(hexToBytes(await sha256Hex(rest)), CANONICAL_GZIP_PREFIX.length);
  file.set(rest, GZIP_HEADER_BYTES);
  return file;
}

async function gunzipChecked(file: Uint8Array): Promise<Uint8Array> {
  if (file.length < GZIP_HEADER_BYTES + 8) throw new ImageFormatError('Not a ChronoImage image (too short)');
  for (let i = 0; i < CANONICAL_GZIP_PREFIX.length; i++) {
    if (file[i] !== CANONICAL_GZIP_PREFIX[i]) throw new ImageFormatError('Not a ChronoImage image (gzip header)');
  }
  const expected = file.subarray(CANONICAL_GZIP_PREFIX.length, GZIP_HEADER_BYTES);
  const actual = hexToBytes(await sha256Hex(file.subarray(GZIP_HEADER_BYTES)));
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== expected[i]) throw new ImageIntegrityError('Compressed data hash does not match');
  }
  try {
    return await pipe(file, new DecompressionStream('gzip'), MAX_INFLATED_BYTES);
  } catch (error) {
    if (error instanceof InflateLimitError) {
      throw new ImageFormatError(`The image expands to more than ${MAX_INFLATED_BYTES} bytes (16 MiB), more than any valid image holds`);
    }
    // Browsers report this as a generic stream error; the cause is the gzip
    // decoder or its CRC-32 / length check.
    throw new ImageIntegrityError('Compressed data is damaged (gzip decoding or checksum failed)');
  }
}

// --- body ---------------------------------------------------------------------

export async function encodeBody(header: ImageHeader, payloads: Uint8Array[], moduleBytes?: Uint8Array): Promise<Uint8Array> {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const embedded = moduleBytes?.byteLength ?? 0;
  const length = 4 + json.length + payloads.length * header.chunkSize + embedded;
  const body = new Uint8Array(length + TRAILER_BYTES);
  new DataView(body.buffer).setUint32(0, json.length, true);
  body.set(json, 4);
  let offset = 4 + json.length;
  for (const payload of payloads) {
    if (payload.byteLength !== header.chunkSize) throw new ImageFormatError('Payload chunk of the wrong size');
    body.set(payload, offset);
    offset += payload.byteLength;
  }
  if (moduleBytes) body.set(moduleBytes, offset);
  const digest = await sha256Hex(body.subarray(0, length));
  body.set(hexToBytes(digest), length);
  return body;
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function isHash(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

// --- export -------------------------------------------------------------------

export interface ExportInput {
  store: ChunkStore;
  snapshot: Snapshot;
  log: EffectLog;
  moduleSha256: string;
  strategy: number;
  workFactor: number;
  /**
   * The running module's bytes. Given: the image is version 2 and carries them, so a page
   * with another module can still resume it. Omitted: version 1, no module.
   */
  module?: Uint8Array;
  now?: () => Date;
}

export async function exportImage(input: ExportInput): Promise<{ bytes: Uint8Array; telemetry: ImageTelemetry }> {
  const t0 = performance.now();
  if (input.module) {
    // Never write an image whose module is not the one its header names.
    if (input.module.byteLength === 0 || input.module.byteLength > MAX_MODULE_BYTES) {
      throw new ImageFormatError(`The module to embed is ${input.module.byteLength} bytes; an embedded module is 1 to ${MAX_MODULE_BYTES} bytes`);
    }
    if ((await sha256Hex(input.module)) !== input.moduleSha256) throw new ImageIntegrityError('The module to embed does not match its hash');
  }
  const zeroChunkHash = await input.store.getZeroChunkHash();
  const payloadHashes: string[] = [];
  const payloads: Uint8Array[] = [];
  const seen = new Set<string>();
  let zeroChunks = 0;
  for (const hash of input.snapshot.chunkHashes) {
    if (hash === zeroChunkHash) {
      zeroChunks++;
      continue;
    }
    if (seen.has(hash)) continue;
    const chunk = input.store.get(hash);
    if (!chunk) throw new ImageIntegrityError(`Chunk ${hash.slice(0, 12)}… is missing from the store`);
    seen.add(hash);
    payloadHashes.push(hash);
    payloads.push(chunk);
  }
  const cursor = input.snapshot.effectLogCursor;
  if (input.log.length < cursor) throw new ImageIntegrityError('Effect log is shorter than the snapshot cursor');
  const header: ImageHeader = {
    format: IMAGE_FORMAT,
    version: input.module ? IMAGE_VERSION : IMAGE_VERSION_WITHOUT_MODULE,
    moduleSha256: input.moduleSha256,
    createdAt: (input.now ?? (() => new Date()))().toISOString(),
    step: input.snapshot.step,
    effectLogCursor: cursor,
    strategy: input.strategy,
    workFactor: input.workFactor,
    chunkSize: CHUNK_SIZE,
    zeroChunkHash,
    manifest: input.snapshot.chunkHashes.slice(),
    payloads: payloadHashes,
    effectLog: input.log.toArray().slice(0, cursor),
    ...(input.module ? { module: { bytes: input.module.byteLength } } : {}),
  };
  const body = await encodeBody(header, payloads, input.module);
  const bytes = await gzipCanonical(body);
  return {
    bytes,
    telemetry: {
      imageBytes: bytes.byteLength,
      uncompressedBytes: body.byteLength,
      payloadChunks: payloads.length,
      zeroChunks,
      effectLogEntries: header.effectLog.length,
      moduleBytes: input.module?.byteLength ?? 0,
      timeMs: performance.now() - t0,
    },
  };
}

// --- import -------------------------------------------------------------------

export interface ImportedImage {
  header: ImageHeader;
  /** A new store holding exactly the image's chunks. */
  store: ChunkStore;
  snapshot: Snapshot;
  log: EffectLog;
  /** The module the image carries (version 2), verified against header.moduleSha256; null if none. Never instantiated here. */
  embeddedModule: Uint8Array | null;
  telemetry: ImageTelemetry;
}

/**
 * Everything both entry points check, in the order the format has always been checked.
 * `expected` is the hash of the module the caller has loaded. A different hash is a
 * ModuleMismatch at the same point as before, unless `allowEmbedded` is set and the
 * image carries a module, in which case the caller (openImage) decides what to do.
 */
async function readImage(file: Uint8Array, expected: string, allowEmbedded: boolean): Promise<ImportedImage> {
  const t0 = performance.now();
  if (file.byteLength > MAX_IMAGE_FILE_BYTES) {
    throw new ImageFormatError(`The file is ${file.byteLength} bytes; an image is at most ${MAX_IMAGE_FILE_BYTES} (16 MiB)`);
  }
  const body = await gunzipChecked(file);
  if (body.length < 4 + TRAILER_BYTES) throw new ImageIntegrityError('Image content is truncated');
  const contentLength = body.length - TRAILER_BYTES;
  const digest = await sha256Hex(body.subarray(0, contentLength));
  const trailer = body.subarray(contentLength);
  const expectedTrailer = hexToBytes(digest);
  for (let i = 0; i < TRAILER_BYTES; i++) {
    if (trailer[i] !== expectedTrailer[i]) throw new ImageIntegrityError('Image content hash does not match');
  }

  const jsonLength = new DataView(body.buffer, body.byteOffset).getUint32(0, true);
  if (4 + jsonLength > contentLength) throw new ImageFormatError('Header length is out of range');
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(4, 4 + jsonLength)));
  } catch {
    throw new ImageFormatError('Header is not valid JSON');
  }
  const header = parsed as Partial<ImageHeader> & Record<string, unknown>;
  if (header.format !== IMAGE_FORMAT) throw new ImageFormatError('Not a ChronoImage image');
  if (header.version !== IMAGE_VERSION_WITHOUT_MODULE && header.version !== IMAGE_VERSION) throw new VersionMismatchError(header.version);
  if (!isHash(header.moduleSha256)) throw new ImageFormatError('Module hash missing');

  // The module block: version 2 may carry one, version 1 may not. Its size is bounded before anything is hashed.
  let moduleBytes = 0;
  if (header.module !== undefined) {
    if (header.version !== IMAGE_VERSION) throw new ImageFormatError('A version 1 image cannot carry a module');
    const declared = (header.module as { bytes?: unknown } | null)?.bytes;
    if (typeof declared !== 'number' || !Number.isInteger(declared) || declared < 1 || declared > MAX_MODULE_BYTES) {
      throw new ImageFormatError(`The embedded module's size is invalid (1 to ${MAX_MODULE_BYTES} bytes)`);
    }
    moduleBytes = declared;
  }

  if (header.moduleSha256 !== expected && !(allowEmbedded && moduleBytes > 0)) throw new ModuleMismatchError(header.moduleSha256, expected);
  if (header.chunkSize !== CHUNK_SIZE) throw new ImageFormatError(`Chunk size ${String(header.chunkSize)}; this app uses ${CHUNK_SIZE}`);
  if (!isCount(header.step) || header.step < 1 || !isCount(header.effectLogCursor)) throw new ImageFormatError('Step or cursor invalid');
  if (!isCount(header.strategy) || !isCount(header.workFactor)) throw new ImageFormatError('Config invalid');
  if (!isHash(header.zeroChunkHash) || !Array.isArray(header.manifest) || !Array.isArray(header.payloads) || !Array.isArray(header.effectLog)) {
    throw new ImageFormatError('Header is incomplete');
  }
  const zeroHash = await hashChunk(new Uint8Array(CHUNK_SIZE));
  if (header.zeroChunkHash !== zeroHash) throw new ImageIntegrityError('Zero-chunk hash is wrong');

  const payloadBytes = contentLength - 4 - jsonLength - moduleBytes;
  if (payloadBytes !== header.payloads.length * CHUNK_SIZE) throw new ImageIntegrityError('Payload size does not match the header');

  // Version 2: the embedded bytes must be the module the header names.
  let embeddedModule: Uint8Array | null = null;
  if (moduleBytes > 0) {
    const start = 4 + jsonLength + payloadBytes;
    embeddedModule = body.slice(start, start + moduleBytes);
    if ((await sha256Hex(embeddedModule)) !== header.moduleSha256) {
      throw new ImageIntegrityError('The embedded module does not match the module hash in the header');
    }
  }

  const store = new ChunkStore();
  const payloadSet = new Set<string>();
  for (let i = 0; i < header.payloads.length; i++) {
    const hash = header.payloads[i];
    if (!isHash(hash) || payloadSet.has(hash) || hash === zeroHash) throw new ImageIntegrityError(`Payload list entry ${i} is invalid`);
    const start = 4 + jsonLength + i * CHUNK_SIZE;
    const { hash: actual } = await store.put(body.subarray(start, start + CHUNK_SIZE));
    if (actual !== hash) throw new ImageIntegrityError(`Payload chunk ${i} does not match its hash`);
    payloadSet.add(hash);
  }
  let zeroChunks = 0;
  for (let i = 0; i < header.manifest.length; i++) {
    const hash = header.manifest[i];
    if (hash === zeroHash) zeroChunks++;
    else if (!payloadSet.has(hash)) throw new ImageIntegrityError(`Manifest chunk ${i} is not in the image`);
  }

  let log: EffectLog;
  try {
    log = new EffectLog(header.effectLog as LogEntry[]);
  } catch (error) {
    throw new ImageIntegrityError(`Effect log is invalid (${error instanceof Error ? error.message : String(error)})`);
  }
  if (log.length !== header.effectLogCursor) throw new ImageIntegrityError('Effect log length does not match the cursor');

  const snapshot: Snapshot = { step: header.step, chunkHashes: header.manifest.slice(), effectLogCursor: header.effectLogCursor };
  return {
    header: header as ImageHeader,
    store,
    snapshot,
    log,
    embeddedModule,
    telemetry: {
      imageBytes: file.byteLength,
      uncompressedBytes: body.byteLength,
      payloadChunks: header.payloads.length,
      zeroChunks,
      effectLogEntries: log.length,
      moduleBytes,
      timeMs: performance.now() - t0,
    },
  };
}

/**
 * Verify an image completely and return its contents, for the module this app has
 * loaded. Any other module hash is a ModuleMismatch (even if the file embeds that
 * module: use openImage for that). Nothing outside the returned objects is touched,
 * so a failure changes no state.
 */
export async function importImage(file: Uint8Array, expectedModuleSha256: string): Promise<ImportedImage> {
  return readImage(file, expectedModuleSha256, false);
}

export type OpenedImage =
  | { kind: 'loaded'; image: ImportedImage }
  | {
      /** The image runs on a module this app has not loaded. Nothing has been instantiated; the user must consent first. */
      kind: 'foreign';
      image: ImportedImage;
      module: Uint8Array;
      moduleSha256: string;
      facts: ModuleFacts;
    };

/**
 * Like importImage, but an image whose embedded module differs from the loaded one is
 * returned as `foreign`, after every integrity check and inspectModule have passed. The
 * module is not compiled or run here. A file with a different module hash and no
 * embedded module is a ModuleMismatch, exactly as in importImage; one whose module
 * fails inspection is a ModuleRejected.
 */
export async function openImage(file: Uint8Array, loadedModuleSha256: string): Promise<OpenedImage> {
  const image = await readImage(file, loadedModuleSha256, true);
  if (image.header.moduleSha256 === loadedModuleSha256) return { kind: 'loaded', image };
  // readImage let it through only because it carries a module (and that module matches the header's hash).
  const module = image.embeddedModule!;
  const facts = inspectModule(module);
  const memoryBytes = facts.memory.initial * WASM_PAGE_BYTES;
  if (image.snapshot.chunkHashes.length * CHUNK_SIZE !== memoryBytes) {
    throw new ModuleRejectedError('memory', `The image holds ${image.snapshot.chunkHashes.length} chunks (${image.snapshot.chunkHashes.length * CHUNK_SIZE} bytes) but the module's memory is ${memoryBytes} bytes`);
  }
  return { kind: 'foreign', image, module, moduleSha256: image.header.moduleSha256, facts };
}
