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
