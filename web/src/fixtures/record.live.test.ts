/**
 * Records web/public/fixtures/recorded.json through the local proxy.
 * Opt-in and manual: npm run record:fixtures (RECORD_FIXTURES=1).
 *
 * Starts the Vite dev server, whose dev-only middleware serves /api/llm with
 * the same handler as Vercel and reads LLM_* from the repo-root .env.local.
 * This file never reads the key. Real provider calls cost money; the
 * automated suite never runs this.
 */
import { readFile, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../engine/chunk.js';
import { DEFAULT_FORK_STEP, DEFAULT_WORK_FACTOR, FROZEN_MODULE_SHA256 } from '../runtime/defaults.js';
import { LiveExecutor, RecordedExecutor } from '../runtime/effects.js';
import { recordDefaultPath } from './recorder.js';

const webRoot = fileURLToPath(new URL('../..', import.meta.url));
const outFile = new URL('../../public/fixtures/recorded.json', import.meta.url);

describe.runIf(process.env.RECORD_FIXTURES === '1')('record fixtures (real provider, manual)', () => {
  it('records the default path, validates every answer and writes the file atomically', async () => {
    const bytes = new Uint8Array(await readFile(new URL('../../public/agent.wasm', import.meta.url)));
    const moduleSha256 = await sha256Hex(bytes);
    expect(moduleSha256, 'agent.wasm is not the frozen guest').toBe(FROZEN_MODULE_SHA256);
    const module = await WebAssembly.compile(bytes.slice().buffer);

    const server = await createServer({ root: webRoot, server: { port: 0, strictPort: false }, logLevel: 'warn' });
    await server.listen();
    try {
      const base = server.resolvedUrls?.local[0];
      if (!base) throw new Error('dev server has no local URL');
      const live = new LiveExecutor({ endpoint: new URL('api/llm', base).href, timeoutMs: 60_000 });
      const { set, finalHashes } = await recordDefaultPath({
        module,
        moduleSha256,
        workFactor: DEFAULT_WORK_FACTOR,
        forkStep: DEFAULT_FORK_STEP,
        live,
      });

      const json = `${JSON.stringify(set, null, 2)}\n`;
      // Belt and braces: an OpenRouter key never belongs in a fixture.
      expect(json).not.toMatch(/sk-or-[A-Za-z0-9-]{8,}/);
      await RecordedExecutor.fromFixtureSet(JSON.parse(json));
      const temp = new URL('../../public/fixtures/recorded.json.tmp', import.meta.url);
      await writeFile(temp, json);
      await rename(temp, outFile);

      const summary = {
        entries: set.entries.length,
        runs: set.runs,
        models: [...new Set(set.entries.map(e => e.model))],
        providers: [...new Set(set.entries.map(e => e.provider))],
        finishReasons: [...new Set(set.entries.map(e => e.finishReason))],
        reasoningTokens: [...new Set(set.entries.map(e => e.reasoningTokens))],
        usageReported: set.entries.filter(e => e.usage !== null).length,
        costReported: set.entries.filter(e => e.cost !== null).length,
        latencyMs: { min: Math.min(...set.entries.map(e => e.latencyMs)), max: Math.max(...set.entries.map(e => e.latencyMs)) },
        finalHashes,
      };
      console.log(`RECORDED=${JSON.stringify(summary)}`);
    } finally {
      await server.close();
    }
  }, 600_000);
});
