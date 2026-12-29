/**
 * Centralized namespaced localStorage access for AprovaLog.
 * Protects against key collisions across apps hosted under the same `*.github.io` origin
 * and automatically migrates legacy Phase 1 keys without data loss.
 */

export const STORAGE_NAMESPACE = 'aprovalog_v1:';

export const STORAGE_KEYS = {
  githubConfig: `${STORAGE_NAMESPACE}github_config`,
  syncLogs: `${STORAGE_NAMESPACE}sync_logs`,
  theme: `${STORAGE_NAMESPACE}theme`,
  autoSyncEnabled: `${STORAGE_NAMESPACE}auto_sync_enabled`,
  lastAutoSync: `${STORAGE_NAMESPACE}last_auto_sync`,
  lastExamId: `${STORAGE_NAMESPACE}last_exam_id`,
} as const;

export const LEGACY_STORAGE_KEYS = {
  githubConfig: 'aprovalog.github.config.v1',
  syncLogs: 'aprovalog.sync.logs.v1',
} as const;

export interface MigrationReport {
  migratedKeys: string[];
}

function getSafeStorage(storageOverride?: Storage): Storage | null {
  if (storageOverride) return storageOverride;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Non-destructively migrates legacy Phase 1 localStorage keys into the `aprovalog_v1:` namespace.
 * Never overwrites an already-populated namespaced key.
 */
export function migrateLegacyLocalStorage(storageOverride?: Storage): MigrationReport {
  const storage = getSafeStorage(storageOverride);
  const migratedKeys: string[] = [];
  if (!storage) return { migratedKeys };

  const pairs: ReadonlyArray<readonly [string, string]> = [
    [LEGACY_STORAGE_KEYS.githubConfig, STORAGE_KEYS.githubConfig],
    [LEGACY_STORAGE_KEYS.syncLogs, STORAGE_KEYS.syncLogs],
  ];

  for (const [legacyKey, nextKey] of pairs) {
    try {
      const existingNew = storage.getItem(nextKey);
      if (existingNew !== null && existingNew !== '') {
        continue;
      }
      const legacyVal = storage.getItem(legacyKey);
      if (legacyVal !== null && legacyVal !== '') {
        storage.setItem(nextKey, legacyVal);
        migratedKeys.push(nextKey);
      }
    } catch {
      // Ignore storage access/quota errors gracefully
    }
  }

  return { migratedKeys };
}

export function readNamespacedItem(key: string, storageOverride?: Storage): string | null {
  const storage = getSafeStorage(storageOverride);
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function writeNamespacedItem(
  key: string,
  value: string,
  storageOverride?: Storage,
): boolean {
  const storage = getSafeStorage(storageOverride);
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeNamespacedItem(key: string, storageOverride?: Storage): void {
  const storage = getSafeStorage(storageOverride);
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

export function loadAutoSyncEnabled(storageOverride?: Storage): boolean {
  const raw = readNamespacedItem(STORAGE_KEYS.autoSyncEnabled, storageOverride);
  if (raw === 'false') return false;
  return true;
}

export function saveAutoSyncEnabled(enabled: boolean, storageOverride?: Storage): void {
  writeNamespacedItem(STORAGE_KEYS.autoSyncEnabled, enabled ? 'true' : 'false', storageOverride);
}

export function loadLastAutoSyncAt(storageOverride?: Storage): string | null {
  const raw = readNamespacedItem(STORAGE_KEYS.lastAutoSync, storageOverride);
  return raw && raw.trim().length > 0 ? raw.trim() : null;
}

export function saveLastAutoSyncAt(isoUtc: string, storageOverride?: Storage): void {
  writeNamespacedItem(STORAGE_KEYS.lastAutoSync, isoUtc, storageOverride);
}

export function loadLastExamId(storageOverride?: Storage): string | null {
  const raw = readNamespacedItem(STORAGE_KEYS.lastExamId, storageOverride);
  return raw && raw.trim().length > 0 ? raw.trim() : null;
}

export function saveLastExamId(examId: string | null, storageOverride?: Storage): void {
  if (examId && examId.trim().length > 0) {
    writeNamespacedItem(STORAGE_KEYS.lastExamId, examId.trim(), storageOverride);
  } else {
    removeNamespacedItem(STORAGE_KEYS.lastExamId, storageOverride);
  }
}
