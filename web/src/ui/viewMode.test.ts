import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyView, chooseView, initialView, VIEW_STORAGE_KEY } from './viewMode.js';

describe('which view the page starts in', () => {
  it('a first visit gets the simple view', () => {
    expect(chooseView(null, null)).toBe('simple');
  });
  it('the address parameter overrides the stored choice, both ways', () => {
    expect(chooseView('full', 'simple')).toBe('full');
    expect(chooseView('simple', 'full')).toBe('simple');
  });
  it('without a parameter the stored choice is used', () => {
    expect(chooseView(null, 'full')).toBe('full');
    expect(chooseView(null, 'simple')).toBe('simple');
  });
  it('a value that is not a view is ignored, and the next source decides', () => {
    expect(chooseView('wide', 'full')).toBe('full');
    expect(chooseView('wide', 'tiny')).toBe('simple');
    expect(chooseView('', '')).toBe('simple');
  });
});

describe('reading and keeping the choice in the browser', () => {
  afterEach(() => vi.unstubAllGlobals());
  const stubBrowser = (search: string, store: Map<string, string> | 'throws') => {
    const replaced: string[] = [];
    vi.stubGlobal('location', { search, href: `http://localhost/${search}` });
    vi.stubGlobal('history', { state: null, replaceState: (_s: unknown, _t: string, url: URL) => { replaced.push(String(url)); } });
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => { if (store === 'throws') throw new Error('storage blocked'); return store.get(key) ?? null; },
      setItem: (key: string, value: string) => { if (store === 'throws') throw new Error('storage blocked'); store.set(key, value); },
    });
    return replaced;
  };
  it('starts from the parameter, then from storage, then simple', () => {
    stubBrowser('?view=full', new Map([[VIEW_STORAGE_KEY, 'simple']]));
    expect(initialView()).toBe('full');
    stubBrowser('', new Map([[VIEW_STORAGE_KEY, 'full']]));
    expect(initialView()).toBe('full');
    stubBrowser('', new Map());
    expect(initialView()).toBe('simple');
  });
  it('with storage blocked it still starts (simple, or what the address says) and choosing does not throw', () => {
    stubBrowser('', 'throws');
    expect(initialView()).toBe('simple');
    stubBrowser('?view=full', 'throws');
    expect(initialView()).toBe('full');
    expect(() => applyView('simple')).not.toThrow();
  });
  it('choosing stores the view and removes the override from the address, keeping the other parameters', () => {
    const store = new Map<string, string>();
    const replaced = stubBrowser('?view=full&lang=es', store);
    applyView('simple');
    expect(store.get(VIEW_STORAGE_KEY)).toBe('simple');
    expect(replaced).toEqual(['http://localhost/?lang=es']);
  });
  it('choosing with no override in the address leaves the address alone', () => {
    const store = new Map<string, string>();
    const replaced = stubBrowser('?lang=es', store);
    applyView('full');
    expect(store.get(VIEW_STORAGE_KEY)).toBe('full');
    expect(replaced).toEqual([]);
  });
});
