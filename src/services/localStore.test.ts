import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import { buildLocalBackupPayload } from './backup';
import {
  hydrateGitHubConfigFromStorage,
  loadGitHubConfig,
  saveGitHubConfigPersisted,
} from './githubSync';
import {
  LEGACY_STORAGE_KEYS,
  loadAutoSyncEnabled,
  migrateLegacyLocalStorage,
  saveAutoSyncEnabled,
  STORAGE_KEYS,
} from './localStore';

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

describe('Namespaced localStorage migration and Dexie local_kv redundancy', () => {
  let memStorage: Storage;

  beforeEach(async () => {
    memStorage = createMemoryStorage();
    vi.stubGlobal('localStorage', memStorage);
    await db.local_kv.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('migrates legacy Phase 1 localStorage keys into aprovalog_v1: namespace without data loss', () => {
    const legacyConfig = JSON.stringify({
      owner: 'concurseiro',
      repo: 'dados-privados',
      branch: 'main',
      pat: 'github_pat_legado_9999',
    });
    const legacyLogs = JSON.stringify([
      { id: 'log-1', timestamp: '2026-05-01T10:00:00.000Z', level: 'success', message: 'Sync OK' },
    ]);

    memStorage.setItem(LEGACY_STORAGE_KEYS.githubConfig, legacyConfig);
    memStorage.setItem(LEGACY_STORAGE_KEYS.syncLogs, legacyLogs);

    const report = migrateLegacyLocalStorage(memStorage);
    expect(report.migratedKeys).toEqual([STORAGE_KEYS.githubConfig, STORAGE_KEYS.syncLogs]);
    expect(memStorage.getItem(STORAGE_KEYS.githubConfig)).toBe(legacyConfig);
    expect(memStorage.getItem(STORAGE_KEYS.syncLogs)).toBe(legacyLogs);

    const loaded = loadGitHubConfig();
    expect(loaded).toEqual({
      owner: 'concurseiro',
      repo: 'dados-privados',
      branch: 'main',
      pat: 'github_pat_legado_9999',
    });
  });

  it('does NOT overwrite an already-populated namespaced key during legacy migration', () => {
    memStorage.setItem(
      LEGACY_STORAGE_KEYS.githubConfig,
      JSON.stringify({ owner: 'old', repo: 'old', branch: 'main', pat: 'old_pat' }),
    );
    memStorage.setItem(
      STORAGE_KEYS.githubConfig,
      JSON.stringify({ owner: 'new', repo: 'new', branch: 'main', pat: 'new_pat' }),
    );

    const report = migrateLegacyLocalStorage(memStorage);
    expect(report.migratedKeys).toEqual([]);
    expect(loadGitHubConfig().owner).toBe('new');
    expect(loadGitHubConfig().pat).toBe('new_pat');
  });

  it('mirrors GitHub config in Dexie local_kv, recovers after localStorage wipe, and excludes it from public backup JSON', async () => {
    await saveGitHubConfigPersisted({
      owner: 'vini051',
      repo: 'estudos-privado',
      branch: 'main',
      pat: 'github_pat_super_secret_1234',
    });

    // Simulate browser clearing localStorage while IndexedDB survives
    memStorage.clear();
    expect(memStorage.getItem(STORAGE_KEYS.githubConfig)).toBeNull();

    const recovered = await hydrateGitHubConfigFromStorage();
    expect(recovered).toEqual({
      owner: 'vini051',
      repo: 'estudos-privado',
      branch: 'main',
      pat: 'github_pat_super_secret_1234',
    });
    // localStorage must also be repopulated
    expect(memStorage.getItem(STORAGE_KEYS.githubConfig)).not.toBeNull();

    // Public local backup JSON must NEVER include local_kv or PAT
    const backupJson = JSON.stringify(await buildLocalBackupPayload());
    expect(backupJson).not.toContain('github_pat_super_secret_1234');
    expect(backupJson).not.toContain('local_kv');
  });

  it('defaults auto-sync preference to true and persists explicit toggles under aprovalog_v1:', () => {
    expect(loadAutoSyncEnabled(memStorage)).toBe(true);
    saveAutoSyncEnabled(false, memStorage);
    expect(memStorage.getItem(STORAGE_KEYS.autoSyncEnabled)).toBe('false');
    expect(loadAutoSyncEnabled(memStorage)).toBe(false);
    saveAutoSyncEnabled(true, memStorage);
    expect(loadAutoSyncEnabled(memStorage)).toBe(true);
  });
});
