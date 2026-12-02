/**
 * UI-side handle to the Runtime Worker.
 */
import { proxy, wrap, type Remote } from 'comlink';
import type { RuntimeApi } from './api.js';
import type { RuntimeEvent } from './runtime.js';

export interface RuntimeClient {
  api: Remote<RuntimeApi>;
  subscribe(listener: (event: RuntimeEvent) => void): Promise<void>;
  terminate(): void;
}

export function createRuntimeClient(): RuntimeClient {
  const worker = new Worker(new URL('./runtime.worker.ts', import.meta.url), { type: 'module' });
  const api = wrap<RuntimeApi>(worker);
  return {
    api,
    subscribe: listener => api.subscribe(proxy(listener)),
    terminate: () => worker.terminate(),
  };
}
