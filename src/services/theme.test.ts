import { describe, expect, it } from 'vitest';
import { STORAGE_KEYS } from './localStore';
import {
  getNextThemePreference,
  loadThemePreference,
  resolveThemePreference,
  saveThemePreference,
} from './theme';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe('Theme resolution and local persistence', () => {
  it('resolves explicit dark/light and dynamic system preferences accurately', () => {
    expect(resolveThemePreference('dark', false)).toBe('dark');
    expect(resolveThemePreference('dark', true)).toBe('dark');
    expect(resolveThemePreference('light', true)).toBe('light');
    expect(resolveThemePreference('light', false)).toBe('light');
    expect(resolveThemePreference('system', true)).toBe('dark');
    expect(resolveThemePreference('system', false)).toBe('light');
  });

  it('defaults to "dark" when unset or invalid and persists under aprovalog_v1:theme', () => {
    const storage = createMemoryStorage();
    expect(loadThemePreference(storage)).toBe('dark');

    storage.setItem(STORAGE_KEYS.theme, 'invalid_value');
    expect(loadThemePreference(storage)).toBe('dark');

    saveThemePreference('light', storage);
    expect(storage.getItem(STORAGE_KEYS.theme)).toBe('light');
    expect(loadThemePreference(storage)).toBe('light');

    saveThemePreference('system', storage);
    expect(storage.getItem(STORAGE_KEYS.theme)).toBe('system');
    expect(loadThemePreference(storage)).toBe('system');
  });

  it('cycles theme preference cleanly across dark -> light -> system -> dark', () => {
    expect(getNextThemePreference('dark')).toBe('light');
    expect(getNextThemePreference('light')).toBe('system');
    expect(getNextThemePreference('system')).toBe('dark');
  });
});
