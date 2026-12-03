/**
 * moduleInspect (spec 2, Phase B, Requirement 20.1): the checks that run on a module from a
 * file before anything is instantiated. Each bad module has exactly one defect, and each
 * must be refused by the rule that names it (not merely refused), or a checker that
 * rejected everything would pass this file. The good cases show it also accepts.
 */
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { inspectModule, MAX_MEMORY_PAGES, MAX_MODULE_BYTES, ModuleRejectedError, type ModuleCheck } from './moduleInspect.js';
import { REQUIRED_GUEST_EXPORTS } from './guest.js';
import { buildModule, customSection, u32, withCustomSection } from './wasmBuilder.js';

let frozen: Uint8Array;
beforeAll(async () => {
  frozen = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
});

function refusedBy(bytes: Uint8Array): ModuleCheck {
  try {
    inspectModule(bytes);
  } catch (error) {
    if (error instanceof ModuleRejectedError) return error.check;
    throw error;
  }
  throw new Error('the module was accepted');
}

describe('modules that are accepted', () => {
  it('the frozen agent module, with the facts the design recorded about it', () => {
    const facts = inspectModule(frozen);
    expect(facts.bytes).toBe(frozen.byteLength);
    expect(facts.memory).toEqual({ initial: 128, maximum: 128 });
    for (const need of REQUIRED_GUEST_EXPORTS) expect(facts.exports).toContainEqual({ name: need.name, kind: need.kind });
    // It also exports three things the guest wrapper does not need; extra exports are allowed.
    expect(facts.exports.map(e => e.name)).toEqual(expect.arrayContaining(['heap_base', 'state_entry_count', 'state_entry_size']));
  });

  it('the frozen module with a custom section appended (same code, other hash) and a minimal valid module', () => {
    expect(inspectModule(withCustomSection(frozen)).memory).toEqual({ initial: 128, maximum: 128 });
    expect(inspectModule(buildModule()).memory).toEqual({ initial: 128, maximum: 128 });
    expect(inspectModule(buildModule({ memory: { flags: 1, min: 16, max: 16 } })).memory).toEqual({ initial: 16, maximum: 16 });
    const withExtra = buildModule({ exports: [...REQUIRED_GUEST_EXPORTS.map(e => ({ name: e.name, kind: e.kind === 'memory' ? 2 : 0 })), { name: 'extra', kind: 0 }] });
    expect(inspectModule(withExtra).exports.map(e => e.name)).toContain('extra');
  });

  it('accepts exactly at the limits', () => {
    expect(inspectModule(buildModule({ memory: { flags: 1, min: MAX_MEMORY_PAGES, max: MAX_MEMORY_PAGES } })).memory.initial).toBe(MAX_MEMORY_PAGES);
    const padded = new Uint8Array(MAX_MODULE_BYTES);
    const base = buildModule();
    padded.set(base);
    // fill the rest with one custom section of the exact size that reaches the limit
    const room = MAX_MODULE_BYTES - base.length;
    const header = [0, ...u32(room - 1 - u32(room - 1).length)];
    expect(header.length).toBeLessThan(room);
    const body = new Uint8Array(room);
    body.set(header);
    const name = [...u32(1), 0x78];
    body.set(name, header.length);
    padded.set(body, base.length);
    expect(padded.byteLength).toBe(MAX_MODULE_BYTES);
    expect(() => inspectModule(padded)).not.toThrow();
  });
});

describe('modules that are refused, each by the rule that names its defect', () => {
  it('a module with an import (it could reach whatever the host offered)', () => {
    expect(refusedBy(buildModule({ imports: 1 }))).toBe('imports');
    expect(refusedBy(buildModule({ imports: 3 }))).toBe('imports');
  });

  it('a module with a start function (it would run code at instantiation)', () => {
    expect(refusedBy(buildModule({ start: true }))).toBe('start');
  });

  it('a memory that can grow, is shared, is 64-bit, is missing, or is too big', () => {
    expect(refusedBy(buildModule({ memory: { flags: 0, min: 128 } }))).toBe('memory'); // no maximum
    expect(refusedBy(buildModule({ memory: { flags: 1, min: 64, max: 128 } }))).toBe('memory'); // can grow
    expect(refusedBy(buildModule({ memory: { flags: 3, min: 128, max: 128 } }))).toBe('memory'); // shared
    expect(refusedBy(buildModule({ memory: { flags: 5, min: 128, max: 128 } }))).toBe('memory'); // 64-bit
    expect(refusedBy(buildModule({ memory: null }))).toBe('memory'); // none
    expect(refusedBy(buildModule({ memory: { flags: 1, min: 128, max: 128 }, memoryCount: 2 }))).toBe('memory'); // two
    expect(refusedBy(buildModule({ memory: { flags: 1, min: MAX_MEMORY_PAGES + 1, max: MAX_MEMORY_PAGES + 1 } }))).toBe('memory'); // over the cap
  });

  it('a module missing an export the guest needs, or exporting it as the wrong kind', () => {
    for (const need of REQUIRED_GUEST_EXPORTS) {
      const without = REQUIRED_GUEST_EXPORTS.filter(e => e.name !== need.name).map(e => ({ name: e.name, kind: e.kind === 'memory' ? 2 : 0 }));
      expect(refusedBy(buildModule({ exports: without })), `without ${need.name}`).toBe('exports');
    }
    const wrongKind = REQUIRED_GUEST_EXPORTS.map(e => ({ name: e.name, kind: e.name === 'step' ? 2 : e.kind === 'memory' ? 2 : 0 }));
    expect(refusedBy(buildModule({ exports: wrongKind }))).toBe('exports'); // step exported as a memory
    const memoryAsFunction = REQUIRED_GUEST_EXPORTS.map(e => ({ name: e.name, kind: 0 }));
    expect(refusedBy(buildModule({ exports: memoryAsFunction }))).toBe('exports');
  });

  it('a module over the size limit, and bytes that are not a WebAssembly module', () => {
    const big = new Uint8Array(MAX_MODULE_BYTES + 1);
    big.set(buildModule());
    expect(refusedBy(big)).toBe('size');
    expect(refusedBy(new Uint8Array([1, 2, 3]))).toBe('format');
    expect(refusedBy(new Uint8Array(40))).toBe('format');
    const wrongVersion = buildModule();
    wrongVersion[4] = 2;
    expect(refusedBy(wrongVersion)).toBe('format');
  });

  it('a damaged module: a section that runs past the end, a truncated one, repeated and out-of-order sections', () => {
    const good = buildModule();
    expect(refusedBy(good.subarray(0, good.length - 3))).toBe('format'); // cut in the middle of the code section
    const longSection = new Uint8Array([...good, 10, 0xff, 0x7f]); // a section claiming more bytes than remain
    expect(refusedBy(longSection)).toBe('format');
    expect(refusedBy(buildModule({ tail: [...customSection('a'), 5, 3, 1, 1, 128] }))).toBe('format'); // memory section after the code section: out of order
    expect(refusedBy(buildModule({ tail: [1, 4, 1, 0x60, 0, 0] }))).toBe('format'); // a second type section
  });

  it('never throws anything but ModuleRejected, whatever the bytes are (a random-input check)', () => {
    let state = 12345;
    const next = () => (state = (state * 1103515245 + 12345) & 0x7fffffff);
    for (let i = 0; i < 400; i++) {
      const bytes = new Uint8Array(8 + (next() % 200));
      for (let j = 0; j < bytes.length; j++) bytes[j] = next() & 0xff;
      bytes.set([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]); // valid header, random sections after it
      try {
        inspectModule(bytes);
      } catch (error) {
        expect(error).toBeInstanceOf(ModuleRejectedError);
      }
    }
  });
});
