/**
 * Property 4: replay divergence is detected (Requirement 8.5).
 * For any log and any altered request during replay, the Runtime halts with
 * NonDeterminismDetected at that effect and never delivers the logged answer.
 * (A guest that asks other questions, e.g. another strategy replaying a
 * strategy-0 log, is covered in runtime.test.ts.)
 */
import { readFile } from 'node:fs/promises';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { EffectLog, EffectRouter, RecordedExecutor, type FixtureSet } from './effects.js';
import { Runtime } from './runtime.js';

// Strategy-0 questions do not depend on the work factor (measured), so the
// recorded answers serve a work-factor-1 run, which keeps the property fast.
const WORK_FACTOR = 1;
let module: WebAssembly.Module;
let reference: Runtime;

beforeAll(async () => {
  const bytes = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
  module = await WebAssembly.compile(bytes.slice().buffer);
  const fixtures = JSON.parse(await readFile(new URL('../../public/fixtures/recorded.json', import.meta.url), 'utf8')) as FixtureSet;
  reference = await Runtime.create({ module, router: new EffectRouter(await RecordedExecutor.fromFixtureSet(fixtures), null), workFactor: WORK_FACTOR });
  await reference.run();
});

describe('Property 4: replay divergence is detected', () => {
  it('an altered logged request at any seq halts the replay exactly there, before the guest runs', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 11 }), fc.stringMatching(/^[0-9a-f]{64}$/), async (seq, otherHash) => {
        const entries = reference.effectLog.toArray();
        fc.pre(otherHash !== entries[seq].requestHash);
        entries[seq] = { ...entries[seq], requestHash: otherHash };
        // No answers outside the log: a replay that got past the mismatch would fail differently.
        const replay = await Runtime.create({
          module, router: new EffectRouter(RecordedExecutor.empty(), null), workFactor: WORK_FACTOR, log: new EffectLog(entries),
        });

        const error = await replay.run().catch(e => e);
        expect(error).toMatchObject({ name: 'NonDeterminismDetected', seq, expectedHash: otherHash });
        expect(replay.status).toBe('blocked');
        expect(replay.effectCursor).toBe(seq);
        // Effect seq is consumed by step seq + 2. The replay stopped after step seq + 1 and
        // its memory is exactly that snapshot of the uninterrupted run, so the logged answer
        // was never written into the guest.
        expect(replay.step).toBe(seq + 1);
        expect(await replay.memoryHash()).toBe(await reference.snapshotMemoryHash(seq + 1));
        // Retrying does not get past it.
        await expect(replay.advance()).rejects.toMatchObject({ name: 'NonDeterminismDetected', seq });
      }),
      { numRuns: 30 },
    );
  }, 180_000);
});
