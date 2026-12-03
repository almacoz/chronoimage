/**
 * Static inspection of a WebAssembly module that arrived inside an image (spec 2,
 * Phase B, Requirement 20.1). Pure TypeScript, no dependency. It reads the binary's
 * section layout and never instantiates or executes anything, so a hostile module
 * can be refused before the user is even asked about it.
 *
 * Why a hand-written walk: the JavaScript API (WebAssembly.Module.imports/exports)
 * cannot report a memory's limits, and "initial equals maximum" (fixed memory, no
 * growth) is exactly what the engine's chunk manifest depends on. The same walk
 * finds the start section, which would run code at instantiation.
 *
 * Caps (design.md, "Caps"): module 1 MiB (the frozen module is 418.6 KiB), memory at
 * most 128 pages = 8 MiB (the frozen module's size).
 */
import { REQUIRED_GUEST_EXPORTS } from './guest.js';

export const MAX_MODULE_BYTES = 1024 * 1024;
export const MAX_MEMORY_PAGES = 128;
export const WASM_PAGE_BYTES = 65536;

export type ModuleCheck =
  | 'size'
  | 'format'
  | 'imports'
  | 'start'
  | 'memory'
  | 'exports'
  /** Raised later, after the user's consent: the module did not compile, or its state block did not parse once the image was restored into it. */
  | 'compile'
  | 'state';

/** A module was refused; `check` names the rule, `message` says why in one sentence. */
export class ModuleRejectedError extends Error {
  readonly check: ModuleCheck;
  constructor(check: ModuleCheck, message: string) {
    super(message);
    this.name = 'ModuleRejected';
    this.check = check;
  }
}

export interface ModuleFacts {
  bytes: number;
  memory: { initial: number; maximum: number };
  exports: Array<{ name: string; kind: 'function' | 'table' | 'memory' | 'global' | 'tag' }>;
}

const KIND = ['function', 'table', 'memory', 'global', 'tag'] as const;
const MAGIC = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

class Reader {
  pos: number;
  readonly end: number;
  private readonly bytes: Uint8Array;
  constructor(bytes: Uint8Array, pos: number, end: number) {
    this.bytes = bytes;
    this.pos = pos;
    this.end = end;
  }
  byte(): number {
    if (this.pos >= this.end) throw new ModuleRejectedError('format', 'The module ends in the middle of a section');
    return this.bytes[this.pos++];
  }
  /** Unsigned LEB128, at most 5 bytes (a u32). */
  u32(): number {
    let result = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const b = this.byte();
      result += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) {
        if (result > 0xffff_ffff) break;
        return result;
      }
    }
    throw new ModuleRejectedError('format', 'The module has a malformed number');
  }
  name(): string {
    const length = this.u32();
    if (this.pos + length > this.end) throw new ModuleRejectedError('format', 'The module has a name that runs past its section');
    const text = new TextDecoder('utf-8', { fatal: false }).decode(this.bytes.subarray(this.pos, this.pos + length));
    this.pos += length;
    return text;
  }
  skip(count: number): void {
    if (this.pos + count > this.end) throw new ModuleRejectedError('format', 'The module has an entry that runs past its section');
    this.pos += count;
  }
}

/** Read limits: flag byte, then minimum, then maximum when bit 0 is set. */
function limits(r: Reader): { flags: number; min: number; max: number | null } {
  const flags = r.byte();
  const min = r.u32();
  const max = flags & 1 ? r.u32() : null;
  return { flags, min, max };
}

/**
 * Check `bytes` against every rule of Requirement 20.1 that does not need the
 * module to be compiled or run. Throws ModuleRejectedError on the first failure.
 */
export function inspectModule(bytes: Uint8Array): ModuleFacts {
  if (bytes.byteLength > MAX_MODULE_BYTES) {
    throw new ModuleRejectedError('size', `The module is ${bytes.byteLength} bytes; the limit is ${MAX_MODULE_BYTES} (1 MiB)`);
  }
  if (bytes.byteLength < MAGIC.length || MAGIC.some((b, i) => bytes[i] !== b)) {
    throw new ModuleRejectedError('format', 'This is not a WebAssembly module (version 1)');
  }

  let memoryCount = 0;
  let memory: { initial: number; maximum: number } | null = null;
  const exported: ModuleFacts['exports'] = [];
  let lastId = 0;

  const top = new Reader(bytes, MAGIC.length, bytes.byteLength);
  while (top.pos < top.end) {
    const id = top.byte();
    const size = top.u32();
    const start = top.pos;
    if (start + size > bytes.byteLength) throw new ModuleRejectedError('format', 'A section runs past the end of the module');
    const section = new Reader(bytes, start, start + size);
    // Ids other than 0 (custom) appear at most once and in increasing order, except
    // the data-count section (12), which sits between 9 and 10.
    if (id !== 0) {
      const order = id === 12 ? 9.5 : id;
      if (order <= lastId) throw new ModuleRejectedError('format', `Section ${id} is repeated or out of order`);
      lastId = order;
    }

    if (id === 2) {
      const imports = section.u32();
      if (imports > 0) {
        throw new ModuleRejectedError('imports', `The module imports ${imports} item${imports === 1 ? '' : 's'} from the host; an agent module must import nothing (it could then reach whatever the host gives it)`);
      }
    } else if (id === 8) {
      throw new ModuleRejectedError('start', 'The module has a start function, which would run code the moment it is instantiated, before anyone confirmed anything');
    } else if (id === 5) {
      memoryCount = section.u32();
      if (memoryCount !== 1) throw new ModuleRejectedError('memory', `The module declares ${memoryCount} memories; an agent module has exactly one`);
      const { flags, min, max } = limits(section);
      if (flags !== 1) {
        const why = flags & 2 ? 'shared' : flags & 4 ? '64-bit' : max === null ? 'growable without a maximum' : 'of an unsupported kind';
        throw new ModuleRejectedError('memory', `The module's memory is ${why}; it must be a plain memory with a maximum`);
      }
      if (max === null || min !== max) {
        throw new ModuleRejectedError('memory', `The module's memory can grow (initial ${min} pages, maximum ${max ?? 'none'}); it must be fixed, with initial equal to maximum`);
      }
      if (min > MAX_MEMORY_PAGES) {
        throw new ModuleRejectedError('memory', `The module's memory is ${min} pages (${(min * WASM_PAGE_BYTES) / 1048576} MiB); the limit is ${MAX_MEMORY_PAGES} pages (8 MiB)`);
      }
      memory = { initial: min, maximum: max };
    } else if (id === 7) {
      const count = section.u32();
      for (let i = 0; i < count; i++) {
        const name = section.name();
        const kind = section.byte();
        section.u32(); // index
        if (kind >= KIND.length) throw new ModuleRejectedError('format', `The module exports "${name}" with an unknown kind`);
        exported.push({ name, kind: KIND[kind] });
      }
    }
    top.pos = start + size;
  }

  if (memoryCount === 0 || memory === null) throw new ModuleRejectedError('memory', 'The module declares no memory of its own; an agent module has exactly one');
  const missing = REQUIRED_GUEST_EXPORTS.filter(need => !exported.some(e => e.name === need.name && e.kind === need.kind));
  if (missing.length > 0) {
    const wrongKind = missing.filter(need => exported.some(e => e.name === need.name));
    const absent = missing.filter(need => !exported.some(e => e.name === need.name));
    const parts = [
      absent.length ? `missing: ${absent.map(m => m.name).join(', ')}` : '',
      wrongKind.length ? `of the wrong kind: ${wrongKind.map(m => `${m.name} (needs a ${m.kind})`).join(', ')}` : '',
    ].filter(Boolean);
    throw new ModuleRejectedError('exports', `The module does not export what an agent needs (${parts.join('; ')})`);
  }
  return { bytes: bytes.byteLength, memory, exports: exported };
}
