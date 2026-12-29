import { db } from '../db/db';
import { monthKeyFromIso } from '../db/repositories';
import {
  mergeAppSettingsLww,
  mergeCollectionsLww,
  resolveEntityLww,
  stripLocalFields,
} from '../domain/mergeLww';
import {
  DEFAULT_APP_SETTINGS,
  normalizeAppSettings,
  type AppSettings,
  type ResolvedAppSettings,
  type StudySession,
} from '../types/domain';
import type {
  CleanEntity,
  CyclesPayload,
  GitHubSyncConfig,
  MonthlySessionsPayload,
  ReviewsPayload,
  SettingsPayload,
  SyncLogEntry,
  SyncResult,
  TaxonomyPayload,
} from '../types/sync';
import { decodeBase64ToUtf8, encodeUtf8ToBase64 } from './base64';
import {
  migrateLegacyLocalStorage,
  readNamespacedItem,
  removeNamespacedItem,
  saveLastAutoSyncAt,
  STORAGE_KEYS,
  writeNamespacedItem,
} from './localStore';

const LOCAL_KV_GITHUB_CONFIG_KEY = 'github_config';
const MAX_LOGS = 10;
const MAX_CONFLICT_RETRIES = 3;
const GITHUB_API_BASE = 'https://api.github.com';

const TAXONOMY_PATH = 'data/taxonomy.json';
const SETTINGS_PATH = 'data/settings.json';
const CYCLES_PATH = 'data/cycles.json';
const REVIEWS_PATH = 'data/reviews.json';

export const DEFAULT_GITHUB_CONFIG: GitHubSyncConfig = {
  owner: '',
  repo: '',
  branch: 'main',
  pat: '',
};

function normalizeGitHubConfig(raw: Partial<GitHubSyncConfig> | null | undefined): GitHubSyncConfig {
  return {
    owner: (raw?.owner ?? '').trim(),
    repo: (raw?.repo ?? '').trim(),
    branch: (raw?.branch ?? 'main').trim() || 'main',
    pat: (raw?.pat ?? '').trim(),
  };
}

function parseGitHubConfigJson(raw: string | null): GitHubSyncConfig | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<GitHubSyncConfig>;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeGitHubConfig(parsed);
  } catch {
    return null;
  }
}

async function mirrorGitHubConfigToDexie(normalized: GitHubSyncConfig): Promise<void> {
  try {
    await db.local_kv.put({
      key: LOCAL_KV_GITHUB_CONFIG_KEY,
      value: JSON.stringify(normalized),
      updated_at: new Date().toISOString(),
    });
  } catch {
    // Ignore IndexedDB errors if unavailable (e.g. restricted private mode)
  }
}

export function loadGitHubConfig(): GitHubSyncConfig {
  migrateLegacyLocalStorage();
  const parsed = parseGitHubConfigJson(readNamespacedItem(STORAGE_KEYS.githubConfig));
  return parsed ?? { ...DEFAULT_GITHUB_CONFIG };
}

export async function saveGitHubConfigPersisted(config: GitHubSyncConfig): Promise<GitHubSyncConfig> {
  const normalized = normalizeGitHubConfig(config);
  writeNamespacedItem(STORAGE_KEYS.githubConfig, JSON.stringify(normalized));
  await mirrorGitHubConfigToDexie(normalized);
  return normalized;
}

export function saveGitHubConfig(config: GitHubSyncConfig): void {
  const normalized = normalizeGitHubConfig(config);
  writeNamespacedItem(STORAGE_KEYS.githubConfig, JSON.stringify(normalized));
  void mirrorGitHubConfigToDexie(normalized);
}

/**
 * Hydrates GitHub Sync config on startup:
 * 1. Migrates legacy Phase 1 keys (`aprovalog.github.config.v1`) non-destructively into `aprovalog_v1:github_config`.
 * 2. If localStorage has a config, ensures it is mirrored into Dexie `local_kv`.
 * 3. If localStorage was partially cleared, recovers the mirrored config from Dexie `local_kv` and restores localStorage.
 */
export async function hydrateGitHubConfigFromStorage(): Promise<GitHubSyncConfig> {
  migrateLegacyLocalStorage();
  const fromLocalStorage = parseGitHubConfigJson(readNamespacedItem(STORAGE_KEYS.githubConfig));

  if (fromLocalStorage && (fromLocalStorage.owner || fromLocalStorage.repo || fromLocalStorage.pat)) {
    try {
      const existingKv = await db.local_kv.get(LOCAL_KV_GITHUB_CONFIG_KEY);
      if (!existingKv) {
        await mirrorGitHubConfigToDexie(fromLocalStorage);
      }
    } catch {
      // Ignore Dexie read/write error
    }
    return fromLocalStorage;
  }

  try {
    const kvEntry = await db.local_kv.get(LOCAL_KV_GITHUB_CONFIG_KEY);
    const fromDexie = parseGitHubConfigJson(kvEntry?.value ?? null);
    if (fromDexie && (fromDexie.owner || fromDexie.repo || fromDexie.pat)) {
      writeNamespacedItem(STORAGE_KEYS.githubConfig, JSON.stringify(fromDexie));
      return fromDexie;
    }
  } catch {
    // Ignore Dexie read error
  }

  return fromLocalStorage ?? { ...DEFAULT_GITHUB_CONFIG };
}

export function isGitHubConfigured(config: GitHubSyncConfig): boolean {
  return Boolean(config.owner.trim() && config.repo.trim() && config.pat.trim());
}

export function getSyncLogs(): SyncLogEntry[] {
  migrateLegacyLocalStorage();
  try {
    const raw = readNamespacedItem(STORAGE_KEYS.syncLogs);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SyncLogEntry[]).slice(0, MAX_LOGS) : [];
  } catch {
    return [];
  }
}

export function appendSyncLog(
  level: SyncLogEntry['level'],
  message: string,
  details?: string,
): SyncLogEntry[] {
  const entry: SyncLogEntry = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    level,
    message,
    details,
  };
  const next = [entry, ...getSyncLogs()].slice(0, MAX_LOGS);
  writeNamespacedItem(STORAGE_KEYS.syncLogs, JSON.stringify(next));
  return next;
}

export function clearSyncLogs(): void {
  removeNamespacedItem(STORAGE_KEYS.syncLogs);
}

function buildHeaders(pat: string): HeadersInit {
  return {
    Authorization: `Bearer ${pat}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  };
}

function repoBaseUrl(config: GitHubSyncConfig): string {
  return `${GITHUB_API_BASE}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`;
}

export interface ConnectionTestResult {
  ok: boolean;
  fullName?: string;
  isPrivate?: boolean;
  defaultBranch?: string;
  canPush?: boolean;
  error?: string;
}

export async function testGitHubConnection(
  config: GitHubSyncConfig,
): Promise<ConnectionTestResult> {
  if (!isGitHubConfigured(config)) {
    return {
      ok: false,
      error: 'Preencha usuário/organização (owner), repositório (repo) e Fine-Grained PAT.',
    };
  }

  try {
    const res = await fetch(repoBaseUrl(config), {
      method: 'GET',
      headers: buildHeaders(config.pat),
      cache: 'no-store',
    });

    if (!res.ok) {
      let apiMsg = `HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { message?: string };
        if (body.message) apiMsg = `${apiMsg}: ${body.message}`;
      } catch {
        // ignore JSON parse failure
      }
      const err =
        res.status === 401
          ? 'Token inválido ou expirado (HTTP 401).'
          : res.status === 404
            ? 'Repositório não encontrado ou PAT sem acesso (HTTP 404).'
            : apiMsg;
      appendSyncLog('error', 'Falha no teste de conexão GitHub', err);
      return { ok: false, error: err };
    }

    const data = (await res.json()) as {
      full_name?: string;
      private?: boolean;
      default_branch?: string;
      permissions?: { push?: boolean };
    };

    appendSyncLog(
      'success',
      `Conexão validada com ${data.full_name ?? `${config.owner}/${config.repo}`}`,
      data.private ? 'Repositório privado verificado.' : 'Atenção: repositório público.',
    );

    return {
      ok: true,
      fullName: data.full_name,
      isPrivate: Boolean(data.private),
      defaultBranch: data.default_branch,
      canPush: data.permissions?.push,
    };
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : 'Erro de rede ao conectar à API do GitHub.';
    appendSyncLog('error', 'Erro de rede no teste de conexão', msg);
    return { ok: false, error: msg };
  }
}

interface RemoteFileResult<T> {
  exists: boolean;
  sha: string | null;
  content: T | null;
}

async function fetchRemoteJsonFile<T>(
  config: GitHubSyncConfig,
  path: string,
): Promise<RemoteFileResult<T>> {
  const url = `${repoBaseUrl(config)}/contents/${path}?ref=${encodeURIComponent(config.branch)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: buildHeaders(config.pat),
    cache: 'no-store',
  });

  if (res.status === 404) {
    return { exists: false, sha: null, content: null };
  }

  if (!res.ok) {
    const detail = await safeReadErrorMessage(res);
    throw new Error(`Erro ao ler ${path} (HTTP ${res.status}): ${detail}`);
  }

  const data = (await res.json()) as {
    sha: string;
    content?: string;
    encoding?: string;
  };

  let rawBase64 = data.content ?? '';

  // Fallback to Git Blobs API when file exceeds 1 MB on Contents API
  if (!rawBase64 && data.sha) {
    const blobRes = await fetch(`${repoBaseUrl(config)}/git/blobs/${data.sha}`, {
      method: 'GET',
      headers: buildHeaders(config.pat),
      cache: 'no-store',
    });
    if (!blobRes.ok) {
      throw new Error(`Erro ao ler blob de ${path} (HTTP ${blobRes.status})`);
    }
    const blobData = (await blobRes.json()) as { content?: string };
    rawBase64 = blobData.content ?? '';
  }

  if (!rawBase64) {
    return { exists: true, sha: data.sha, content: null };
  }

  const decoded = decodeBase64ToUtf8(rawBase64);
  const parsed = JSON.parse(decoded) as T;
  return {
    exists: true,
    sha: data.sha,
    content: parsed,
  };
}

async function listRemoteSessionMonths(config: GitHubSyncConfig): Promise<string[]> {
  const url = `${repoBaseUrl(config)}/contents/sessions?ref=${encodeURIComponent(config.branch)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: buildHeaders(config.pat),
    cache: 'no-store',
  });

  if (res.status === 404) {
    return [];
  }
  if (!res.ok) {
    const detail = await safeReadErrorMessage(res);
    throw new Error(`Erro ao listar pasta sessions/ (HTTP ${res.status}): ${detail}`);
  }

  const items = (await res.json()) as Array<{ name: string; type: string }>;
  if (!Array.isArray(items)) return [];

  const months: string[] = [];
  for (const item of items) {
    if (item.type !== 'file') continue;
    const match = item.name.match(/^(\d{4}-\d{2})\.json$/);
    if (match) {
      months.push(match[1]);
    }
  }
  return months;
}

async function putRemoteJsonFile(
  config: GitHubSyncConfig,
  path: string,
  payload: unknown,
  sha: string | null,
  commitMessage: string,
): Promise<{ status: number; sha: string | null; error?: string }> {
  const jsonText = JSON.stringify(payload, null, 2);
  const encodedContent = encodeUtf8ToBase64(jsonText);

  const body: Record<string, string> = {
    message: commitMessage,
    content: encodedContent,
    branch: config.branch,
  };
  if (sha) {
    body.sha = sha;
  }

  const res = await fetch(`${repoBaseUrl(config)}/contents/${path}`, {
    method: 'PUT',
    headers: buildHeaders(config.pat),
    body: JSON.stringify(body),
    cache: 'no-store',
  });

  if (res.status === 409) {
    return { status: 409, sha: null, error: 'HTTP 409 Conflict' };
  }

  if (!res.ok) {
    const detail = await safeReadErrorMessage(res);
    return {
      status: res.status,
      sha: null,
      error: `HTTP ${res.status}: ${detail}`,
    };
  }

  const data = (await res.json()) as { content?: { sha?: string } };
  return {
    status: res.status,
    sha: data.content?.sha ?? null,
  };
}

async function safeReadErrorMessage(res: Response): Promise<string> {
  try {
    const json = (await res.json()) as { message?: string };
    return json.message ?? res.statusText;
  } catch {
    return res.statusText || 'Erro desconhecido';
  }
}

async function saveSyncMeta(path: string, sha: string | null): Promise<void> {
  await db.sync_meta.put({
    path,
    sha,
    last_synced_at: new Date().toISOString(),
  });
}

async function syncTaxonomy(
  config: GitHubSyncConfig,
): Promise<{ pulled: boolean; pushed: boolean; mergedCount: number }> {
  for (let attempt = 1; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
    const remote = await fetchRemoteJsonFile<TaxonomyPayload>(config, TAXONOMY_PATH);

    const [localExams, localSubjects, localTopics, localExamTopics] = await Promise.all([
      db.exams.toArray(),
      db.subjects.toArray(),
      db.topics.toArray(),
      db.exam_topics.toArray(),
    ]);

    const examsRes = mergeCollectionsLww(localExams, remote.content?.exams ?? []);
    const subjectsRes = mergeCollectionsLww(localSubjects, remote.content?.subjects ?? []);
    const topicsRes = mergeCollectionsLww(localTopics, remote.content?.topics ?? []);
    const examTopicsRes = mergeCollectionsLww(
      localExamTopics,
      remote.content?.exam_topics ?? [],
    );

    const hasAnyData =
      examsRes.merged.length > 0 ||
      subjectsRes.merged.length > 0 ||
      topicsRes.merged.length > 0 ||
      examTopicsRes.merged.length > 0;

    const needsPush =
      hasAnyData &&
      (!remote.exists ||
        examsRes.needsPush ||
        subjectsRes.needsPush ||
        topicsRes.needsPush ||
        examTopicsRes.needsPush);

    const mergedCount =
      examsRes.remoteChangedCount +
      subjectsRes.remoteChangedCount +
      topicsRes.remoteChangedCount +
      examTopicsRes.remoteChangedCount;

    if (needsPush) {
      const payload: TaxonomyPayload = {
        schema_version: 1,
        exams: examsRes.merged,
        subjects: subjectsRes.merged,
        topics: topicsRes.merged,
        exam_topics: examTopicsRes.merged,
      };

      const put = await putRemoteJsonFile(
        config,
        TAXONOMY_PATH,
        payload,
        remote.sha,
        `sync: atualizar taxonomia (${new Date().toISOString()})`,
      );

      if (put.status === 409) {
        appendSyncLog(
          'warning',
          `Conflito HTTP 409 em ${TAXONOMY_PATH} (tentativa ${attempt}/${MAX_CONFLICT_RETRIES})`,
          'Reaplicando merge LWW com versão mais recente do repositório.',
        );
        if (attempt === MAX_CONFLICT_RETRIES) {
          throw new Error(
            `Falha após ${MAX_CONFLICT_RETRIES} tentativas de resolver conflito HTTP 409 em ${TAXONOMY_PATH}.`,
          );
        }
        continue;
      }

      if (put.error) {
        throw new Error(`Erro ao enviar ${TAXONOMY_PATH}: ${put.error}`);
      }

      await db.transaction(
        'rw',
        [db.exams, db.subjects, db.topics, db.exam_topics],
        async () => {
          await db.exams.bulkPut(examsRes.merged.map((e) => ({ ...e, is_dirty: false })));
          await db.subjects.bulkPut(subjectsRes.merged.map((s) => ({ ...s, is_dirty: false })));
          await db.topics.bulkPut(topicsRes.merged.map((t) => ({ ...t, is_dirty: false })));
          await db.exam_topics.bulkPut(
            examTopicsRes.merged.map((et) => ({ ...et, is_dirty: false })),
          );
        },
      );
      await saveSyncMeta(TAXONOMY_PATH, put.sha);
      return { pulled: remote.exists, pushed: true, mergedCount };
    }

    if (remote.exists) {
      await db.transaction(
        'rw',
        [db.exams, db.subjects, db.topics, db.exam_topics],
        async () => {
          await db.exams.bulkPut(examsRes.merged.map((e) => ({ ...e, is_dirty: false })));
          await db.subjects.bulkPut(subjectsRes.merged.map((s) => ({ ...s, is_dirty: false })));
          await db.topics.bulkPut(topicsRes.merged.map((t) => ({ ...t, is_dirty: false })));
          await db.exam_topics.bulkPut(
            examTopicsRes.merged.map((et) => ({ ...et, is_dirty: false })),
          );
        },
      );
      await saveSyncMeta(TAXONOMY_PATH, remote.sha);
    }

    return { pulled: remote.exists, pushed: false, mergedCount };
  }

  return { pulled: false, pushed: false, mergedCount: 0 };
}

async function syncSettings(
  config: GitHubSyncConfig,
): Promise<{ pulled: boolean; pushed: boolean; mergedCount: number }> {
  for (let attempt = 1; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
    const remote = await fetchRemoteJsonFile<SettingsPayload>(config, SETTINGS_PATH);
    const local = (await db.app_settings.get('global')) ?? {
      ...DEFAULT_APP_SETTINGS,
      is_dirty: false,
    };

    const res = mergeAppSettingsLww(local, remote.content?.app_settings);
    const shouldPush =
      res.needsPush && (remote.exists || local.is_dirty === true || local.updated_at !== DEFAULT_APP_SETTINGS.updated_at);

    if (shouldPush) {
      const payload: SettingsPayload = {
        schema_version: 1,
        app_settings: res.winner,
      };
      const put = await putRemoteJsonFile(
        config,
        SETTINGS_PATH,
        payload,
        remote.sha,
        `sync: atualizar configurações (${new Date().toISOString()})`,
      );

      if (put.status === 409) {
        appendSyncLog(
          'warning',
          `Conflito HTTP 409 em ${SETTINGS_PATH} (tentativa ${attempt}/${MAX_CONFLICT_RETRIES})`,
        );
        if (attempt === MAX_CONFLICT_RETRIES) {
          throw new Error(
            `Falha após ${MAX_CONFLICT_RETRIES} tentativas de resolver conflito HTTP 409 em ${SETTINGS_PATH}.`,
          );
        }
        continue;
      }

      if (put.error) {
        throw new Error(`Erro ao enviar ${SETTINGS_PATH}: ${put.error}`);
      }

      await db.app_settings.put({ ...res.winner, is_dirty: false });
      await saveSyncMeta(SETTINGS_PATH, put.sha);
      return {
        pulled: remote.exists,
        pushed: true,
        mergedCount: res.changedLocally ? 1 : 0,
      };
    }

    if (remote.exists) {
      await db.app_settings.put({ ...res.winner, is_dirty: false });
      await saveSyncMeta(SETTINGS_PATH, remote.sha);
    }

    return {
      pulled: remote.exists,
      pushed: false,
      mergedCount: res.changedLocally ? 1 : 0,
    };
  }

  return { pulled: false, pushed: false, mergedCount: 0 };
}

function buildTombstoneSessionRecord(
  tombstone: { id: string; month_key: string; deleted_at: string },
  remoteTemplate: CleanEntity<StudySession> | undefined,
  localCurrent: StudySession | undefined,
): StudySession {
  const base = remoteTemplate ?? (localCurrent ? stripLocalFields(localCurrent) : null);
  if (base) {
    return {
      ...base,
      id: tombstone.id,
      started_at_utc:
        remoteTemplate?.started_at_utc ?? `${tombstone.month_key}-01T00:00:00.000Z`,
      deleted_at: tombstone.deleted_at,
      updated_at: tombstone.deleted_at,
      is_dirty: true,
    };
  }

  return {
    id: tombstone.id,
    exam_id: null,
    subject_id: '',
    study_type: 'theory_pdf',
    started_at_utc: `${tombstone.month_key}-01T00:00:00.000Z`,
    duration_seconds: 0,
    pages_read: null,
    notes: '',
    input_source: 'manual',
    topic_entries: [],
    questions_mode: 'by_topic',
    aggregate_questions_correct: 0,
    aggregate_questions_wrong: 0,
    aggregate_questions_blank: 0,
    updated_at: tombstone.deleted_at,
    deleted_at: tombstone.deleted_at,
    is_dirty: true,
  };
}

async function syncMonthSessions(
  config: GitHubSyncConfig,
  monthKey: string,
): Promise<{ pulled: boolean; pushed: boolean; mergedCount: number }> {
  const path = `sessions/${monthKey}.json`;

  for (let attempt = 1; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
    const remote = await fetchRemoteJsonFile<MonthlySessionsPayload>(config, path);
    const remoteSessions = remote.content?.sessions ?? [];
    const remoteMap = new Map<string, CleanEntity<StudySession>>();
    for (const rs of remoteSessions) {
      remoteMap.set(rs.id, stripLocalFields(rs));
    }

    const [allLocalSessions, pendingForMonth] = await Promise.all([
      db.study_sessions.toArray(),
      db.pending_tombstones.where('month_key').equals(monthKey).toArray(),
    ]);

    const localById = new Map<string, StudySession>();
    const localForMonth: StudySession[] = [];
    for (const s of allLocalSessions) {
      localById.set(s.id, s);
      if (monthKeyFromIso(s.started_at_utc) === monthKey) {
        localForMonth.push(s);
      }
    }

    const localInputs: StudySession[] = [...localForMonth];
    const tombstoneIdsForMonth = new Set<string>();

    for (const pt of pendingForMonth) {
      tombstoneIdsForMonth.add(pt.id);
      // Only push tombstone to this month if session isn't currently living in this month
      if (!localForMonth.some((s) => s.id === pt.id)) {
        localInputs.push(
          buildTombstoneSessionRecord(pt, remoteMap.get(pt.id), localById.get(pt.id)),
        );
      }
    }

    const mergeRes = mergeCollectionsLww(localInputs, remoteSessions);
    const needsPush =
      mergeRes.merged.length > 0 && (!remote.exists || mergeRes.needsPush);

    let newSha = remote.sha;
    let pushed = false;

    if (needsPush) {
      const payload: MonthlySessionsPayload = {
        schema_version: 1,
        month_key: monthKey,
        sessions: mergeRes.merged,
      };
      const put = await putRemoteJsonFile(
        config,
        path,
        payload,
        remote.sha,
        `sync: sessões ${monthKey} (${new Date().toISOString()})`,
      );

      if (put.status === 409) {
        appendSyncLog(
          'warning',
          `Conflito HTTP 409 em ${path} (tentativa ${attempt}/${MAX_CONFLICT_RETRIES})`,
          'Refazendo Pull e reaplicando merge LWW.',
        );
        if (attempt === MAX_CONFLICT_RETRIES) {
          throw new Error(
            `Falha após ${MAX_CONFLICT_RETRIES} tentativas de resolver conflito HTTP 409 em ${path}.`,
          );
        }
        continue;
      }

      if (put.error) {
        throw new Error(`Erro ao enviar ${path}: ${put.error}`);
      }

      newSha = put.sha;
      pushed = true;
    }

    // Apply merged results into local Dexie without letting an old-month tombstone overwrite a newer moved session
    let appliedRemoteChanges = 0;
    await db.transaction('rw', [db.study_sessions, db.pending_tombstones], async () => {
      for (const item of mergeRes.merged) {
        const currentLocal = await db.study_sessions.get(item.id);
        if (!currentLocal) {
          await db.study_sessions.put({ ...item, is_dirty: false });
          appliedRemoteChanges += 1;
          continue;
        }

        const { winner, source } = resolveEntityLww(currentLocal, item);
        if (source === 'remote') {
          await db.study_sessions.put({ ...winner, is_dirty: false });
          appliedRemoteChanges += 1;
        } else if (
          currentLocal.updated_at === item.updated_at &&
          monthKeyFromIso(currentLocal.started_at_utc) === monthKey &&
          !tombstoneIdsForMonth.has(item.id)
        ) {
          // Exact version we just verified/pushed is clean now
          await db.study_sessions.put({ ...currentLocal, is_dirty: false });
        }
      }

      if (pushed && pendingForMonth.length > 0) {
        for (const pt of pendingForMonth) {
          await db.pending_tombstones.delete([pt.id, pt.month_key]);
        }
      }
    });

    if (remote.exists || pushed) {
      await saveSyncMeta(path, newSha);
    }

    return {
      pulled: remote.exists,
      pushed,
      mergedCount: appliedRemoteChanges,
    };
  }

  return { pulled: false, pushed: false, mergedCount: 0 };
}

async function syncCycles(
  config: GitHubSyncConfig,
): Promise<{ pulled: boolean; pushed: boolean; mergedCount: number }> {
  for (let attempt = 1; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
    const remote = await fetchRemoteJsonFile<CyclesPayload>(config, CYCLES_PATH);

    const [localCycles, localItems] = await Promise.all([
      db.study_cycles.toArray(),
      db.cycle_items.toArray(),
    ]);

    const cyclesRes = mergeCollectionsLww(localCycles, remote.content?.study_cycles ?? []);
    const itemsRes = mergeCollectionsLww(localItems, remote.content?.cycle_items ?? []);

    const hasAnyData = cyclesRes.merged.length > 0 || itemsRes.merged.length > 0;
    const needsPush =
      hasAnyData && (!remote.exists || cyclesRes.needsPush || itemsRes.needsPush);
    const mergedCount = cyclesRes.remoteChangedCount + itemsRes.remoteChangedCount;

    if (needsPush) {
      const payload: CyclesPayload = {
        schema_version: 1,
        study_cycles: cyclesRes.merged,
        cycle_items: itemsRes.merged,
      };

      const put = await putRemoteJsonFile(
        config,
        CYCLES_PATH,
        payload,
        remote.sha,
        `sync: atualizar ciclos de estudo (${new Date().toISOString()})`,
      );

      if (put.status === 409) {
        appendSyncLog(
          'warning',
          `Conflito HTTP 409 em ${CYCLES_PATH} (tentativa ${attempt}/${MAX_CONFLICT_RETRIES})`,
          'Reaplicando merge LWW com versão mais recente do repositório.',
        );
        if (attempt === MAX_CONFLICT_RETRIES) {
          throw new Error(
            `Falha após ${MAX_CONFLICT_RETRIES} tentativas de resolver conflito HTTP 409 em ${CYCLES_PATH}.`,
          );
        }
        continue;
      }

      if (put.error) {
        throw new Error(`Erro ao enviar ${CYCLES_PATH}: ${put.error}`);
      }

      await db.transaction('rw', [db.study_cycles, db.cycle_items], async () => {
        await db.study_cycles.bulkPut(cyclesRes.merged.map((c) => ({ ...c, is_dirty: false })));
        await db.cycle_items.bulkPut(itemsRes.merged.map((ci) => ({ ...ci, is_dirty: false })));
      });
      await saveSyncMeta(CYCLES_PATH, put.sha);
      return { pulled: remote.exists, pushed: true, mergedCount };
    }

    if (remote.exists) {
      await db.transaction('rw', [db.study_cycles, db.cycle_items], async () => {
        await db.study_cycles.bulkPut(cyclesRes.merged.map((c) => ({ ...c, is_dirty: false })));
        await db.cycle_items.bulkPut(itemsRes.merged.map((ci) => ({ ...ci, is_dirty: false })));
      });
      await saveSyncMeta(CYCLES_PATH, remote.sha);
    }

    return { pulled: remote.exists, pushed: false, mergedCount };
  }

  return { pulled: false, pushed: false, mergedCount: 0 };
}

async function syncReviews(
  config: GitHubSyncConfig,
): Promise<{ pulled: boolean; pushed: boolean; mergedCount: number }> {
  for (let attempt = 1; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
    const remote = await fetchRemoteJsonFile<ReviewsPayload>(config, REVIEWS_PATH);
    const localReviews = await db.spaced_reviews.toArray();
    const reviewsRes = mergeCollectionsLww(localReviews, remote.content?.spaced_reviews ?? []);

    const hasAnyData = reviewsRes.merged.length > 0;
    const needsPush = hasAnyData && (!remote.exists || reviewsRes.needsPush);
    const mergedCount = reviewsRes.remoteChangedCount;

    if (needsPush) {
      const payload: ReviewsPayload = {
        schema_version: 1,
        spaced_reviews: reviewsRes.merged,
      };

      const put = await putRemoteJsonFile(
        config,
        REVIEWS_PATH,
        payload,
        remote.sha,
        `sync: atualizar revisões espaçadas (${new Date().toISOString()})`,
      );

      if (put.status === 409) {
        appendSyncLog(
          'warning',
          `Conflito HTTP 409 em ${REVIEWS_PATH} (tentativa ${attempt}/${MAX_CONFLICT_RETRIES})`,
          'Reaplicando merge LWW com versão mais recente do repositório.',
        );
        if (attempt === MAX_CONFLICT_RETRIES) {
          throw new Error(
            `Falha após ${MAX_CONFLICT_RETRIES} tentativas de resolver conflito HTTP 409 em ${REVIEWS_PATH}.`,
          );
        }
        continue;
      }

      if (put.error) {
        throw new Error(`Erro ao enviar ${REVIEWS_PATH}: ${put.error}`);
      }

      await db.spaced_reviews.bulkPut(reviewsRes.merged.map((r) => ({ ...r, is_dirty: false })));
      await saveSyncMeta(REVIEWS_PATH, put.sha);
      return { pulled: remote.exists, pushed: true, mergedCount };
    }

    if (remote.exists) {
      await db.spaced_reviews.bulkPut(reviewsRes.merged.map((r) => ({ ...r, is_dirty: false })));
      await saveSyncMeta(REVIEWS_PATH, remote.sha);
    }

    return { pulled: remote.exists, pushed: false, mergedCount };
  }

  return { pulled: false, pushed: false, mergedCount: 0 };
}

/**
 * Full decentralized Pull -> Merge LWW -> Push sync against user's private GitHub repository.
 */
export async function syncWithGitHub(configOverride?: GitHubSyncConfig): Promise<SyncResult> {
  const config = configOverride ?? loadGitHubConfig();

  if (!isGitHubConfigured(config)) {
    const error = 'Configure o repositório GitHub e o PAT em Configurações antes de sincronizar.';
    appendSyncLog('warning', 'Sincronização cancelada', error);
    return {
      ok: false,
      filesPulled: 0,
      filesPushed: 0,
      mergedEntities: 0,
      error,
    };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const error = 'Sem conexão com a internet. Suas alterações permanecem salvas localmente.';
    appendSyncLog('warning', 'Offline', error);
    return {
      ok: false,
      filesPulled: 0,
      filesPushed: 0,
      mergedEntities: 0,
      error,
    };
  }

  let filesPulled = 0;
  let filesPushed = 0;
  let mergedEntities = 0;

  try {
    appendSyncLog(
      'info',
      `Iniciando sincronização com ${config.owner}/${config.repo} (${config.branch})`,
    );

    const tax = await syncTaxonomy(config);
    if (tax.pulled) filesPulled += 1;
    if (tax.pushed) filesPushed += 1;
    mergedEntities += tax.mergedCount;

    const set = await syncSettings(config);
    if (set.pulled) filesPulled += 1;
    if (set.pushed) filesPushed += 1;
    mergedEntities += set.mergedCount;

    const cyc = await syncCycles(config);
    if (cyc.pulled) filesPulled += 1;
    if (cyc.pushed) filesPushed += 1;
    mergedEntities += cyc.mergedCount;

    const rev = await syncReviews(config);
    if (rev.pulled) filesPulled += 1;
    if (rev.pushed) filesPushed += 1;
    mergedEntities += rev.mergedCount;

    const [remoteMonths, allLocalSessions, allPendingTombstones] = await Promise.all([
      listRemoteSessionMonths(config),
      db.study_sessions.toArray(),
      db.pending_tombstones.toArray(),
    ]);

    const monthsSet = new Set<string>(remoteMonths);
    for (const s of allLocalSessions) {
      if (s.started_at_utc.length >= 7) {
        monthsSet.add(monthKeyFromIso(s.started_at_utc));
      }
    }
    for (const pt of allPendingTombstones) {
      monthsSet.add(pt.month_key);
    }

    const sortedMonths = Array.from(monthsSet).sort();
    for (const monthKey of sortedMonths) {
      const res = await syncMonthSessions(config, monthKey);
      if (res.pulled) filesPulled += 1;
      if (res.pushed) filesPushed += 1;
      mergedEntities += res.mergedCount;
    }

    saveLastAutoSyncAt(new Date().toISOString());

    appendSyncLog(
      'success',
      'Sincronização concluída com sucesso',
      `Baixados: ${filesPulled} arquivo(s) • Enviados: ${filesPushed} arquivo(s) • Atualizados localmente: ${mergedEntities}`,
    );

    return {
      ok: true,
      filesPulled,
      filesPushed,
      mergedEntities,
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Erro inesperado durante a sincronização.';
    appendSyncLog('error', 'Erro na sincronização com GitHub', message);
    return {
      ok: false,
      filesPulled,
      filesPushed,
      mergedEntities,
      error: message,
    };
  }
}

export async function getLastSyncedAt(): Promise<string | null> {
  const metas = await db.sync_meta.toArray();
  let latest: string | null = null;
  for (const m of metas) {
    if (m.last_synced_at && (!latest || m.last_synced_at > latest)) {
      latest = m.last_synced_at;
    }
  }
  return latest;
}

export function clearSyncMetaCache(): Promise<void> {
  return db.sync_meta.clear();
}

export function sanitizeAppSettings(
  settings: AppSettings | undefined,
): CleanEntity<ResolvedAppSettings> {
  return stripLocalFields(normalizeAppSettings(settings ?? DEFAULT_APP_SETTINGS));
}
