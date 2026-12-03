/**
 * A tiny WebAssembly binary writer, for tests only: it builds small modules with exactly
 * the defect under test (an import, a start function, a growable memory, a missing
 * export) so that moduleInspect and the image properties can be checked against them.
 * No dependency. Not imported by the app.
 */
import { REQUIRED_GUEST_EXPORTS } from './guest.js';

const MAGIC = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

export function u32(value: number): number[] {
  const out: number[] = [];
  let v = value;
  do {
    let byte = v & 0x7f;
    v = Math.floor(v / 128);
    if (v > 0) byte |= 0x80;
    out.push(byte);
  } while (v > 0);
  return out;
}

const name = (text: string) => [...u32(text.length), ...new TextEncoder().encode(text)];
const section = (id: number, body: number[]) => [id, ...u32(body.length), ...body];

export interface BuildOptions {
  imports?: number;
  start?: boolean;
  /** Memory limits; flags: 0 = no maximum, 1 = maximum, 2 = shared (needs a maximum), 4 = 64-bit. null = no memory. */
  memory?: { flags: number; min: number; max?: number } | null;
  /** Memory count (default 1 when `memory` is set). */
  memoryCount?: number;
  /** Export names; default is every export the guest needs. Each is a function except "memory". */
  exports?: Array<{ name: string; kind: number }>;
  /** Extra bytes appended after the sections, e.g. a custom section. */
  tail?: number[];
}

/** A module that satisfies the guest's export list unless `options` break it. */
export function buildModule(options: BuildOptions = {}): Uint8Array {
  const memory = options.memory === undefined ? { flags: 1, min: 128, max: 128 } : options.memory;
  const exports = options.exports ?? REQUIRED_GUEST_EXPORTS.map(e => ({ name: e.name, kind: e.kind === 'memory' ? 2 : 0 }));
  const bytes: number[] = [...MAGIC];
  // type section: one function type () -> ()
  bytes.push(...section(1, [1, 0x60, 0, 0]));
  if (options.imports) {
    const entries: number[] = [];
    for (let i = 0; i < options.imports; i++) entries.push(...name('env'), ...name(`f${i}`), 0x00, 0x00);
    bytes.push(...section(2, [...u32(options.imports), ...entries]));
  }
  // function section: one function of type 0 (so function exports have something to point at)
  bytes.push(...section(3, [1, 0]));
  if (memory) {
    const limits = [memory.flags, ...u32(memory.min), ...(memory.max === undefined ? [] : u32(memory.max))];
    const count = options.memoryCount ?? 1;
    const entries: number[] = [];
    for (let i = 0; i < count; i++) entries.push(...limits);
    bytes.push(...section(5, [...u32(count), ...entries]));
  }
  const exportBody = exports.flatMap(e => [...name(e.name), e.kind, 0]);
  bytes.push(...section(7, [...u32(exports.length), ...exportBody]));
  if (options.start) bytes.push(...section(8, [0]));
  // code section: one empty body
  bytes.push(...section(10, [1, 2, 0, 0x0b]));
  bytes.push(...(options.tail ?? []));
  return new Uint8Array(bytes);
}

/** A custom section (id 0): changes the module's SHA-256 and nothing else. */
export function customSection(label: string, payload: number[] = [1, 2, 3, 4]): number[] {
  return section(0, [...name(label), ...payload]);
}

/** `module` with a custom section appended: valid, behaves the same, different SHA-256. */
export function withCustomSection(module: Uint8Array, label = 'variant', payload?: number[]): Uint8Array {
  return new Uint8Array([...module, ...customSection(label, payload)]);
}

/** Reads a LEB128 u32 at `pos`: the value and the position after it. */
function readU32(bytes: Uint8Array, pos: number): [number, number] {
  let value = 0;
  let shift = 0;
  for (;;) {
    const byte = bytes[pos++];
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return [value, pos];
    shift += 7;
  }
}

/**
 * A copy of `module` in which the function exported as `exportName` has a different body. Everything
 * else is byte for byte the same, so a real guest keeps its memory, data and every other export.
 * `body` is the function body after its size: the locals vector, the instructions and the final `end`
 * (0x0b). The module must have no imports (function indexes are then the exports' own). Tests only.
 */
export function replaceFunctionBody(module: Uint8Array, exportName: string, body: number[]): Uint8Array {
  const sections: Array<{ id: number; headerStart: number; start: number; end: number }> = [];
  for (let pos = 8; pos < module.length;) {
    const headerStart = pos;
    const id = module[pos++];
    const [size, next] = readU32(module, pos);
    sections.push({ id, headerStart, start: next, end: next + size });
    pos = next + size;
  }
  if (sections.some(s => s.id === 2)) throw new Error('replaceFunctionBody: the module has imports');
  const exportSection = sections.find(s => s.id === 7);
  const codeSection = sections.find(s => s.id === 10);
  if (!exportSection || !codeSection) throw new Error('replaceFunctionBody: no export or code section');
  let index = -1;
  {
    let [count, pos] = readU32(module, exportSection.start);
    while (count-- > 0) {
      const [length, afterLength] = readU32(module, pos);
      const name = new TextDecoder().decode(module.subarray(afterLength, afterLength + length));
      const kind = module[afterLength + length];
      const [target, afterIndex] = readU32(module, afterLength + length + 1);
      if (kind === 0 && name === exportName) index = target;
      pos = afterIndex;
    }
  }
  if (index < 0) throw new Error(`replaceFunctionBody: no function export "${exportName}"`);
  const content: number[] = [];
  const [count, firstBody] = readU32(module, codeSection.start);
  let pos = firstBody;
  content.push(...u32(count));
  for (let i = 0; i < count; i++) {
    const [size, bodyStart] = readU32(module, pos);
    if (i === index) content.push(...u32(body.length), ...body);
    else content.push(...module.subarray(pos, bodyStart + size));
    pos = bodyStart + size;
  }
  return new Uint8Array([
    ...module.subarray(0, codeSection.headerStart),
    10, ...u32(content.length), ...content,
    ...module.subarray(codeSection.end),
  ]);
}

/** The function returns the constant `value` (i32.const, end). For a function that returns an i32. */
export const returnsConstant = (value: number): number[] => [0x00, 0x41, ...signedLeb(value), 0x0b];
/** The function never returns: `loop { br 0 }` then `unreachable`, which type-checks against any result type. */
export const loopsForever: number[] = [0x00, 0x03, 0x40, 0x0c, 0x00, 0x0b, 0x00, 0x0b];

function signedLeb(value: number): number[] {
  const out: number[] = [];
  let v = value;
  for (;;) {
    const byte = v & 0x7f;
    v >>= 7;
    if ((v === 0 && (byte & 0x40) === 0) || (v === -1 && (byte & 0x40) !== 0)) {
      out.push(byte);
      return out;
    }
    out.push(byte | 0x80);
  }
}
