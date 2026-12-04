/**
 * Host-side wrapper for the guest ABI (see guest/README.md).
 * Pure: no DOM, no Worker APIs, so it runs in Node tests.
 */

import { parseStateBlock, STATE_LAYOUT_VERSION, type GuestState } from './state.js';

const STATUS_EFFECT = 0;
const STATUS_DONE = 1;
const NO_RESULT = 0xffff_ffff;

export type StepResult =
  | { status: 'effect'; length: number }
  | { status: 'done' }
  | { status: 'fail'; code: number };

export class GuestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GuestError';
  }
}

interface GuestExports {
  memory: WebAssembly.Memory;
  init: () => void;
  step: (inputLength: number) => number;
  last_result: () => number;
  io_ptr: () => number;
  io_cap: () => number;
  config_ptr: () => number;
  config_cap: () => number;
  state_ptr: () => number;
  state_cap: () => number;
  state_layout_version: () => number;
}

const REQUIRED_EXPORTS: ReadonlyArray<keyof GuestExports> = [
  'memory', 'init', 'step', 'last_result', 'io_ptr', 'io_cap',
  'config_ptr', 'config_cap', 'state_ptr', 'state_cap', 'state_layout_version',
];

/**
 * The same list with each export's kind. moduleInspect.ts checks a module that came
 * inside an image against it before anything is instantiated, so the check and
 * instantiate() cannot drift apart. Extra exports are allowed (the frozen module
 * has three more).
 */
export const REQUIRED_GUEST_EXPORTS: ReadonlyArray<{ name: string; kind: 'function' | 'memory' }> =
  REQUIRED_EXPORTS.map(name => ({ name, kind: name === 'memory' ? 'memory' : 'function' }));

export function decodeResult(word: number): StepResult {
  const value = word >>> 0;
  const status = value >>> 24;
  if (status === STATUS_EFFECT) return { status: 'effect', length: value & 0x00ff_ffff };
  if (status === STATUS_DONE) return { status: 'done' };
  return { status: 'fail', code: status };
}

export class Guest {
  private readonly exports: GuestExports;

  private constructor(exports: GuestExports) {
    this.exports = exports;
  }

  /** Instantiate a fresh guest. The module must have no imports. */
  static async instantiate(module: WebAssembly.Module): Promise<Guest> {
    if (WebAssembly.Module.imports(module).length > 0) {
      throw new GuestError('Guest module must not have imports');
    }
    const instance = await WebAssembly.instantiate(module, {});
    const raw = instance.exports as Record<string, unknown>;
    for (const name of REQUIRED_EXPORTS) {
      if (!(name in raw)) throw new GuestError(`Guest module is missing export "${name}"`);
    }
    const exports = raw as unknown as GuestExports;
    const version = exports.state_layout_version();
    if (version !== STATE_LAYOUT_VERSION) {
      throw new GuestError(`Guest state layout v${version}, this host reads v${STATE_LAYOUT_VERSION}`);
    }
    return new Guest(exports);
  }

  /** Address and size of the state block (static: identical in every instance of a module). */
  stateRegion(): { ptr: number; cap: number } {
    return { ptr: this.exports.state_ptr(), cap: this.exports.state_cap() };
  }

  /** Address and size of the I/O buffer: the question the agent writes at the end of a step, and the answer the host writes back. */
  ioRegion(): { ptr: number; cap: number } {
    return { ptr: this.exports.io_ptr(), cap: this.exports.io_cap() };
  }
  /** Address and size of the config block (strategy, work factor). */
  configRegion(): { ptr: number; cap: number } {
    return { ptr: this.exports.config_ptr(), cap: this.exports.config_cap() };
  }

  /** Parsed state block from live memory. */
  state(): GuestState {
    const { ptr, cap } = this.stateRegion();
    return parseStateBlock(new Uint8Array(this.exports.memory.buffer, ptr, cap));
  }

  /** Live view of the guest's linear memory (not a copy). */
  bytes(): Uint8Array {
    return new Uint8Array(this.exports.memory.buffer);
  }

  /** Write the config block. Does not call init(). */
  configure(strategy: number, workFactor: number): void {
    if (strategy !== 0 && strategy !== 1) throw new GuestError(`Invalid strategy ${strategy}`);
    if (!Number.isInteger(workFactor) || workFactor < 1) {
      throw new GuestError(`Invalid work factor ${workFactor}`);
    }
    const view = new DataView(this.exports.memory.buffer, this.exports.config_ptr(), this.exports.config_cap());
    view.setUint32(0, strategy, true);
    view.setUint32(4, workFactor, true);
  }

  init(): void {
    this.exports.init();
  }

  step(inputLength: number): StepResult {
    return decodeResult(this.exports.step(inputLength));
  }

  /** Result of the most recent step(), read from guest memory; null if none since init(). */
  lastResult(): StepResult | null {
    const word = this.exports.last_result() >>> 0;
    return word === NO_RESULT ? null : decodeResult(word);
  }

  readPrompt(length: number): string {
    if (length > this.exports.io_cap()) throw new GuestError(`Prompt length ${length} exceeds I/O region`);
    const io = new Uint8Array(this.exports.memory.buffer, this.exports.io_ptr(), length);
    return new TextDecoder('utf-8', { fatal: true }).decode(io);
  }

  /** Write an effect response into the I/O region; returns its byte length. */
  writeResponse(text: string): number {
    const encoded = new TextEncoder().encode(text);
    const cap = this.exports.io_cap();
    if (encoded.byteLength > cap) {
      throw new GuestError(`Response of ${encoded.byteLength} bytes exceeds I/O region of ${cap}`);
    }
    const io = new Uint8Array(this.exports.memory.buffer, this.exports.io_ptr(), cap);
    io.fill(0);
    io.set(encoded);
    return encoded.byteLength;
  }
}
