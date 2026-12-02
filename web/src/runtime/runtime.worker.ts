/**
 * The Runtime Worker: owns the guest instances, Engine, chunk store and
 * effect log. The UI reaches it only through Comlink (see client.ts).
 */
import { expose } from 'comlink';
import { createRuntimeApi } from './api.js';
import type { FixtureSet } from './effects.js';

const base = import.meta.env.BASE_URL;

const api = createRuntimeApi({
  async loadModule() {
    const reply = await fetch(`${base}agent.wasm`);
    if (!reply.ok) throw new Error(`Could not load agent.wasm: HTTP ${reply.status}`);
    return new Uint8Array(await reply.arrayBuffer());
  },
  async loadFixtures() {
    // Always deployed. Real recordings are added in Task 8; until then the
    // set is empty, so Recorded mode raises LiveRequired on the first effect.
    // Strict on purpose: a dev or SPA server may answer a missing file with
    // index.html, which must not be mistaken for "no fixtures".
    const reply = await fetch(`${base}fixtures/recorded.json`);
    if (!reply.ok) throw new Error(`Could not load fixtures: HTTP ${reply.status}`);
    const type = reply.headers.get('content-type') ?? '';
    if (!type.includes('json')) throw new Error(`Fixtures are not JSON (content-type "${type}")`);
    return (await reply.json()) as FixtureSet;
  },
  liveFetch: (input, init) => fetch(input, init),
  liveEndpoint: '/api/llm',
});

expose(api);
