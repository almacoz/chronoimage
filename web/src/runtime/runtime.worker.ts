/**
 * The Runtime Worker: owns the guest instances, Engine, chunk store and
 * effect log. The UI reaches it only through Comlink (see client.ts).
 */
import { expose } from 'comlink';
import { createRuntimeApi } from './api.js';
import { UnavailableStore } from './autosave.js';
import { IndexedDbStore } from './autosaveIdb.js';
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
  // The main branch is autosaved in this browser; without IndexedDB the app says why and carries on.
  autosave: typeof indexedDB === 'undefined' ? new UnavailableStore('IndexedDB is not available in this browser') : new IndexedDbStore(),
  liveFetch: (input, init) => fetch(input, init),
  liveEndpoint: '/api/llm',
  async probeLive() {
    const reply = await fetch('/api/llm', { method: 'GET', headers: { accept: 'application/json' } });
    if (!reply.ok) return `Live proxy unavailable (HTTP ${reply.status})`;
    const type = reply.headers.get('content-type') ?? '';
    if (!type.includes('json')) return 'Live proxy not found on this deployment';
    const status = (await reply.json()) as { live?: unknown; code?: unknown };
    if (status.live === true) return null;
    if (status.code === 'disabled') return 'Live LLM is switched off on this deployment';
    if (status.code === 'not_configured') return 'Live LLM is not configured on this deployment';
    return 'Live proxy reported that Live is unavailable';
  },
});

expose(api);
