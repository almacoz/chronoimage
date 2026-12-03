import { useCallback, useEffect, useRef, useState } from 'react';
import type { Remote } from 'comlink';
import type { AppState, RuntimeApi } from '../runtime/api.js';
import { createRuntimeClient, type RuntimeClient } from '../runtime/client.js';

export interface UiError {
  name: string;
  message: string;
}

export function toUiError(error: unknown): UiError {
  if (error && typeof error === 'object' && 'message' in error) {
    const e = error as { name?: unknown; message?: unknown };
    return { name: typeof e.name === 'string' ? e.name : 'Error', message: String(e.message) };
  }
  return { name: 'Error', message: String(error) };
}

export interface RuntimeHandle {
  state: AppState | null;
  error: UiError | null;
  busy: string | null;
  progress: { done: number; total: number } | null;
  /** Run one Worker call; errors are captured and shown, never thrown. */
  call: <T>(label: string, fn: (api: Remote<RuntimeApi>) => Promise<T>) => Promise<T | null>;
  /** Read-only Worker call: does not mark the UI busy or clear an action error. */
  query: <T>(fn: (api: Remote<RuntimeApi>) => Promise<T>) => Promise<T | null>;
  clearError: () => void;
}

export function useRuntime(): RuntimeHandle {
  const client = useRef<RuntimeClient | null>(null);
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [busy, setBusy] = useState<string | null>('Loading the agent');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    const instance = createRuntimeClient();
    client.current = instance;
    let alive = true;
    instance
      .subscribe(event => {
        if (!alive) return;
        if (event.type === 'state') setState(event.state);
        else if (event.type === 'autosave') setState(previous => (previous ? { ...previous, autosave: event.autosave } : previous));
        else setProgress({ done: event.done, total: event.total });
      })
      .then(() => instance.api.boot())
      .then(booted => {
        if (alive) setState(booted);
      })
      .catch(e => {
        if (alive) setError(toUiError(e));
      })
      .finally(() => {
        if (alive) setBusy(null);
      });
    return () => {
      alive = false;
      instance.terminate();
      client.current = null;
    };
  }, []);

  const call = useCallback(async <T,>(label: string, fn: (api: Remote<RuntimeApi>) => Promise<T>): Promise<T | null> => {
    const instance = client.current;
    if (!instance) return null;
    setBusy(label);
    setError(null);
    setProgress(null);
    try {
      return await fn(instance.api);
    } catch (e) {
      setError(toUiError(e));
      try {
        setState(await instance.api.getState());
      } catch {
        /* not booted */
      }
      return null;
    } finally {
      setBusy(null);
    }
  }, []);

  const query = useCallback(async <T,>(fn: (api: Remote<RuntimeApi>) => Promise<T>): Promise<T | null> => {
    const instance = client.current;
    if (!instance) return null;
    try {
      return await fn(instance.api);
    } catch {
      return null; // the next state change retries; actions report their own errors
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);
  return { state, error, busy, progress, call, query, clearError };
}
