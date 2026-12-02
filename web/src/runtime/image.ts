/**
 * Portable image (.chrono), Requirement 7. One gzip file, self-contained:
 *
 *   gzip(  u32 LE header length
 *        | header JSON (UTF-8): format, version, module SHA-256, step, cursor,
 *          chunk size, manifest (one SHA-256 per chunk), payload hash list,
 *          effect-log prefix [0, cursor), strategy, work factor, created at
 *        | payload chunks (every distinct non-zero chunk the manifest uses)
 *        | SHA-256 of everything above (32 bytes) )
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
 */
import { CHUNK_SIZE, ChunkStore, hashChunk, sha256Hex } from '../engine/chunk.js';
import type { Snapshot } from '../engine/engine.js';
import { EffectLog, type LogEntry } from './effects.js';

export const IMAGE_FORMAT = 'chronoimage';
export const IMAGE_VERSION = 1;
export const IMAGE_EXTENSION = '.chrono';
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
    super(`Image format version ${String(found)}; this app reads version ${IMAGE_VERSION}`);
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
}

export interface ImageTelemetry {
  imageBytes: number;
  uncompressedBytes: number;
  payloadChunks: number;
  zeroChunks: number;
  effectLogEntries: number;
  /** Export: build + compress. Import: decompress + every check. */
  timeMs: number;
}

// --- gzip -------------------------------------------------------------------

async function pipe(bytes: Uint8Array, transform: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const source = new Blob([bytes.slice().buffer]).stream();
  const reply = new Response(source.pipeThrough(transform as unknown as ReadableWritablePair<Uint8Array, Uint8Array>));
  return new Uint8Array(await reply.arrayBuffer());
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
    return await pipe(file, new DecompressionStream('gzip'));
  } catch {
    // Browsers report this as a generic stream error; the cause is the gzip
    // decoder or its CRC-32 / length check.
    throw new ImageIntegrityError('Compressed data is damaged (gzip decoding or checksum failed)');
  }
}

// --- body ---------------------------------------------------------------------

export async function encodeBody(header: ImageHeader, payloads: Uint8Array[]): Promise<Uint8Array> {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const length = 4 + json.length + payloads.length * header.chunkSize;
  const body = new Uint8Array(length + TRAILER_BYTES);
  new DataView(body.buffer).setUint32(0, json.length, true);
  body.set(json, 4);
  let offset = 4 + json.length;
  for (const payload of payloads) {
    if (payload.byteLength !== header.chunkSize) throw new ImageFormatError('Payload chunk of the wrong size');
    body.set(payload, offset);
    offset += payload.byteLength;
  }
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
  now?: () => Date;
}

export async function exportImage(input: ExportInput): Promise<{ bytes: Uint8Array; telemetry: ImageTelemetry }> {
  const t0 = performance.now();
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
    version: IMAGE_VERSION,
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
  };
  const body = await encodeBody(header, payloads);
  const bytes = await gzipCanonical(body);
  return {
    bytes,
    telemetry: {
      imageBytes: bytes.byteLength,
      uncompressedBytes: body.byteLength,
      payloadChunks: payloads.length,
      zeroChunks,
      effectLogEntries: header.effectLog.length,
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
  telemetry: ImageTelemetry;
}

/**
 * Verify an image completely and return its contents. Nothing outside the
 * returned objects is touched, so a failure changes no state.
 */
export async function importImage(file: Uint8Array, expectedModuleSha256: string): Promise<ImportedImage> {
  const t0 = performance.now();
  const body = await gunzipChecked(file);
  if (body.length < 4 + TRAILER_BYTES) throw new ImageIntegrityError('Image content is truncated');
  const contentLength = body.length - TRAILER_BYTES;
  const digest = await sha256Hex(body.subarray(0, contentLength));
  const trailer = body.subarray(contentLength);
  const expected = hexToBytes(digest);
  for (let i = 0; i < TRAILER_BYTES; i++) {
    if (trailer[i] !== expected[i]) throw new ImageIntegrityError('Image content hash does not match');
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
  if (header.version !== IMAGE_VERSION) throw new VersionMismatchError(header.version);
  if (!isHash(header.moduleSha256)) throw new ImageFormatError('Module hash missing');
  if (header.moduleSha256 !== expectedModuleSha256) throw new ModuleMismatchError(header.moduleSha256, expectedModuleSha256);
  if (header.chunkSize !== CHUNK_SIZE) throw new ImageFormatError(`Chunk size ${String(header.chunkSize)}; this app uses ${CHUNK_SIZE}`);
  if (!isCount(header.step) || header.step < 1 || !isCount(header.effectLogCursor)) throw new ImageFormatError('Step or cursor invalid');
  if (!isCount(header.strategy) || !isCount(header.workFactor)) throw new ImageFormatError('Config invalid');
  if (!isHash(header.zeroChunkHash) || !Array.isArray(header.manifest) || !Array.isArray(header.payloads) || !Array.isArray(header.effectLog)) {
    throw new ImageFormatError('Header is incomplete');
  }
  const zeroHash = await hashChunk(new Uint8Array(CHUNK_SIZE));
  if (header.zeroChunkHash !== zeroHash) throw new ImageIntegrityError('Zero-chunk hash is wrong');

  const payloadBytes = contentLength - 4 - jsonLength;
  if (payloadBytes !== header.payloads.length * CHUNK_SIZE) throw new ImageIntegrityError('Payload size does not match the header');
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
    telemetry: {
      imageBytes: file.byteLength,
      uncompressedBytes: body.byteLength,
      payloadChunks: header.payloads.length,
      zeroChunks,
      effectLogEntries: log.length,
      timeMs: performance.now() - t0,
    },
  };
}
