import {
  normalizeAppSettings,
  type AppSettings,
  type ResolvedAppSettings,
  type SyncableBase,
} from '../types/domain';
import type { CleanEntity } from '../types/sync';

export function stripLocalFields<T extends object>(
  entity: T | CleanEntity<T>,
): CleanEntity<T> {
  const { is_dirty: _ignored, ...rest } = entity as T & { is_dirty?: boolean };
  void _ignored;
  return rest as CleanEntity<T>;
}

function compareIsoTimestamps(a: string, b: string): number {
  const timeA = Date.parse(a);
  const timeB = Date.parse(b);
  if (!Number.isNaN(timeA) && !Number.isNaN(timeB) && timeA !== timeB) {
    return timeA - timeB;
  }
  if (a === b) return 0;
  return a > b ? 1 : -1;
}

/**
 * Last-Write-Wins (LWW) comparison between two versions of the same syncable entity.
 * - Keeps the version with the most recent `updated_at` (UTC).
 * - Preserves tombstones (`deleted_at !== null`) so deletions propagate across devices.
 * - On identical timestamps, prefers tombstone over live record for deterministic convergence.
 */
export function resolveEntityLww<T extends SyncableBase>(
  local: T | undefined,
  remote: CleanEntity<T> | undefined,
): { winner: CleanEntity<T>; source: 'local' | 'remote' } {
  if (!local && !remote) {
    throw new Error('Cannot resolve LWW when both local and remote entities are undefined.');
  }
  if (!local && remote) {
    return { winner: stripLocalFields<T>(remote), source: 'remote' };
  }
  if (local && !remote) {
    return { winner: stripLocalFields<T>(local), source: 'local' };
  }

  const cleanLocal = stripLocalFields<T>(local as T);
  const cleanRemote = stripLocalFields<T>(remote as CleanEntity<T>);

  const diff = compareIsoTimestamps(cleanLocal.updated_at, cleanRemote.updated_at);
  if (diff > 0) {
    return { winner: cleanLocal, source: 'local' };
  }
  if (diff < 0) {
    return { winner: cleanRemote, source: 'remote' };
  }

  // Deterministic tie-breaker when timestamps match identically
  if (cleanRemote.deleted_at !== null && cleanLocal.deleted_at === null) {
    return { winner: cleanRemote, source: 'remote' };
  }
  return { winner: cleanLocal, source: 'local' };
}

export interface CollectionMergeResult<T extends SyncableBase> {
  merged: CleanEntity<T>[];
  needsPush: boolean;
  remoteChangedCount: number;
  localChangedCount: number;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }

  if (typeof a === 'object' && typeof b === 'object') {
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined);
    const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(recB, key)) return false;
      if (!deepEqual(recA[key], recB[key])) return false;
    }
    return true;
  }

  return false;
}

/**
 * Merges a local collection and a remote collection using LWW by entity `id`.
 * Keeps tombstones in `merged` so deletions propagate reliably to all devices.
 */
export function mergeCollectionsLww<T extends SyncableBase>(
  localItems: readonly T[],
  remoteItems: readonly CleanEntity<T>[],
): CollectionMergeResult<T> {
  const localMap = new Map<string, T>();
  for (const item of localItems) {
    localMap.set(item.id, item);
  }

  const remoteMap = new Map<string, CleanEntity<T>>();
  for (const item of remoteItems) {
    remoteMap.set(item.id, stripLocalFields<T>(item));
  }

  const allIds = new Set<string>([...localMap.keys(), ...remoteMap.keys()]);
  const merged: CleanEntity<T>[] = [];
  let needsPush = false;
  let remoteChangedCount = 0;
  let localChangedCount = 0;

  for (const id of allIds) {
    const local = localMap.get(id);
    const remote = remoteMap.get(id);
    const { winner, source } = resolveEntityLww(local, remote);
    merged.push(winner);

    if (source === 'local') {
      if (!remote || !deepEqual(winner, remote) || local?.is_dirty) {
        needsPush = true;
        localChangedCount += 1;
      }
    } else if (!local || !deepEqual(stripLocalFields(local), winner)) {
      remoteChangedCount += 1;
    }
  }

  // Deterministic ordering by id to minimize noisy Git diffs
  merged.sort((a, b) => a.id.localeCompare(b.id));

  return {
    merged,
    needsPush,
    remoteChangedCount,
    localChangedCount,
  };
}

export function mergeAppSettingsLww(
  local: AppSettings | undefined,
  remote: CleanEntity<AppSettings> | undefined,
): { winner: CleanEntity<ResolvedAppSettings>; needsPush: boolean; changedLocally: boolean } {
  if (!local && !remote) {
    throw new Error('Cannot merge app_settings when both local and remote are missing.');
  }
  if (!local && remote) {
    return {
      winner: stripLocalFields<ResolvedAppSettings>(normalizeAppSettings(remote)),
      needsPush: false,
      changedLocally: true,
    };
  }
  if (local && !remote) {
    return {
      winner: stripLocalFields<ResolvedAppSettings>(normalizeAppSettings(local)),
      needsPush: true,
      changedLocally: false,
    };
  }

  const cleanLocal = stripLocalFields<ResolvedAppSettings>(normalizeAppSettings(local));
  const cleanRemote = stripLocalFields<ResolvedAppSettings>(normalizeAppSettings(remote));
  const diff = compareIsoTimestamps(cleanLocal.updated_at, cleanRemote.updated_at);

  if (diff > 0) {
    return { winner: cleanLocal, needsPush: true, changedLocally: false };
  }
  if (diff < 0) {
    return { winner: cleanRemote, needsPush: false, changedLocally: true };
  }
  const differs = !deepEqual(cleanLocal, cleanRemote);
  return {
    winner: cleanLocal,
    needsPush: Boolean(local?.is_dirty && differs),
    changedLocally: false,
  };
}
