import type { EntityTable } from 'dexie';
import { db } from '../db/db';
import { monthKeyFromIso } from '../db/repositories';
import {
  deepEqual,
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
  type SyncableBase,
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

function redactPat(text: string, pat?: string): string {
  const cleanPat = pat?.trim();
  if (!cleanPat || cleanPat.length < 6) return text;
  return text.split(cleanPat).join('[PAT_REDACTED]');
}

function formatGitHubHttpError(status: number, detail: string, context: string): string {
  if (status === 401) {
    return `${context}: Token (PAT) inválido ou expirado (HTTP 401). Gere um novo Fine-Grained PAT nas Configurações.`;
  }
  if (status === 403) {
    return `${context}: Acesso negado pelo GitHub (HTTP 403). Verifique se o Fine-Grained PAT possui permissão "Contents: Read and Write" neste repositório ou aguarde o limite da API.`;
  }
  if (status === 404) {
    return `${context}: Repositório, branch ou caminho não encontrado, ou PAT sem acesso (HTTP 404).`;
  }
  if (status === 409) {
    return `${context}: Conflito de concorrência ao atualizar arquivo remoto (HTTP 409).`;
  }
  if (status === 422) {
    return `${context}: Requisição rejeitada pelo GitHub (HTTP 422 — verifique se a branch existe ou se há SHA desatualizado): ${detail}`;
  }
  return `${context} (HTTP ${status}): ${detail}`;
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
      const detail = await safeReadErrorMessage(res);
      const err = redactPat(
        formatGitHubHttpError(res.status, detail, 'Falha na conexão GitHub'),
        config.pat,
      );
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
    const rawMsg =
      error instanceof Error ? error.message : 'Erro de rede ao conectar à API do GitHub.';
    const msg = redactPat(rawMsg, config.pat);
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
    throw new Error(formatGitHubHttpError(res.status, detail, `Erro ao ler ${path}`));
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
      const detail = await safeReadErrorMessage(blobRes);
      throw new Error(formatGitHubHttpError(blobRes.status, detail, `Erro ao ler blob de ${path}`));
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
    throw new Error(formatGitHubHttpError(res.status, detail, 'Erro ao listar pasta sessions/'));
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
      error: formatGitHubHttpError(res.status, detail, `Erro ao enviar ${path}`),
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

/**
 * Applies synced/merged records into IndexedDB safely using LWW per entity in a single batch.
 * Performs 1 read (`toArray`) + 1 `bulkPut` strictly for new, remotely updated, or dirty-to-clean rows,
 * emitting 0 writes for already-clean identical rows and preserving newer in-flight local edits.
 */
async function applySyncedCollectionToDexie<T extends SyncableBase>(
  table: EntityTable<T, 'id'>,
  mergedItems: readonly CleanEntity<T>[],
): Promise<number> {
  if (mergedItems.length === 0) return 0;

  const existingRows = await table.toArray();
  const localById = new Map<string, T>();
  for (const row of existingRows) {
    localById.set(row.id, row);
  }

  const toPut: T[] = [];
  let appliedRemoteCount = 0;

  for (const item of mergedItems) {
    const currentLocal = localById.get(item.id);
    if (!currentLocal) {
      toPut.push({ ...(item as unknown as T), is_dirty: false });
      appliedRemoteCount += 1;
      continue;
    }

    const { winner, source } = resolveEntityLww<T>(currentLocal, item);
    if (source === 'remote') {
      if (!deepEqual(stripLocalFields<T>(currentLocal), winner)) {
        toPut.push({ ...(winner as unknown as T), is_dirty: false });
        appliedRemoteCount += 1;
      } else if (currentLocal.is_dirty === true) {
        toPut.push({ ...currentLocal, is_dirty: false });
      }
    } else if (
      currentLocal.is_dirty === true &&
      currentLocal.updated_at === item.updated_at &&
      deepEqual(stripLocalFields<T>(currentLocal), item)
    ) {
      toPut.push({ ...currentLocal, is_dirty: false });
    }
    // Otherwise: either already clean & identical (0 writes) or modified locally while sync was in flight
  }

  if (toPut.length > 0) {
    await table.bulkPut(toPut);
  }

  return appliedRemoteCount;
}

interface FileSyncOutcome {
  pulled: boolean;
  pushed: boolean;
  pulledCount: number;
  pushedCount: number;
}

export function formatSyncResultMessage(
  result: Pick<SyncResult, 'pulledCount' | 'pushedCount'>,
): string {
  if (result.pulledCount > 0 || result.pushedCount > 0) {
    return `Sincronizado (↓ ${result.pulledCount} recebidos • ↑ ${result.pushedCount} enviados)`;
  }
  return 'Tudo atualizado (nenhuma alteração pendente)';
}

async function syncTaxonomy(config: GitHubSyncConfig): Promise<FileSyncOutcome> {
  for (let attempt = 1; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
    const remote = await fetchRemoteJsonFile<TaxonomyPayload>(config, TAXONOMY_PATH);

    const [savedMeta, localExams, localSubjects, localTopics, localExamTopics] = await Promise.all([
      db.sync_meta.get(TAXONOMY_PATH),
      db.exams.toArray(),
      db.subjects.toArray(),
      db.topics.toArray(),
      db.exam_topics.toArray(),
    ]);

    const hasDirtyLocal =
      localExams.some((e) => e.is_dirty === true) ||
      localSubjects.some((s) => s.is_dirty === true) ||
      localTopics.some((t) => t.is_dirty === true) ||
      localExamTopics.some((et) => et.is_dirty === true);

    if (remote.exists && remote.sha !== null && savedMeta?.sha === remote.sha && !hasDirtyLocal) {
      return { pulled: true, pushed: false, pulledCount: 0, pushedCount: 0 };
    }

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

    const localPushedRecords =
      examsRes.localChangedCount +
      subjectsRes.localChangedCount +
      topicsRes.localChangedCount +
      examTopicsRes.localChangedCount;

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
        throw new Error(put.error);
      }

      let pulledCount = 0;
      await db.transaction(
        'rw',
        [db.exams, db.subjects, db.topics, db.exam_topics],
        async () => {
          pulledCount += await applySyncedCollectionToDexie(db.exams, examsRes.merged);
          pulledCount += await applySyncedCollectionToDexie(db.subjects, subjectsRes.merged);
          pulledCount += await applySyncedCollectionToDexie(db.topics, topicsRes.merged);
          pulledCount += await applySyncedCollectionToDexie(db.exam_topics, examTopicsRes.merged);
        },
      );
      await saveSyncMeta(TAXONOMY_PATH, put.sha);
      return {
        pulled: remote.exists,
        pushed: true,
        pulledCount,
        pushedCount: localPushedRecords,
      };
    }

    let pulledCount = 0;
    if (remote.exists) {
      const totalRemoteChanged =
        examsRes.remoteChangedCount +
        subjectsRes.remoteChangedCount +
        topicsRes.remoteChangedCount +
        examTopicsRes.remoteChangedCount;

      if (totalRemoteChanged > 0 || hasDirtyLocal) {
        await db.transaction(
          'rw',
          [db.exams, db.subjects, db.topics, db.exam_topics],
          async () => {
            pulledCount += await applySyncedCollectionToDexie(db.exams, examsRes.merged);
            pulledCount += await applySyncedCollectionToDexie(db.subjects, subjectsRes.merged);
            pulledCount += await applySyncedCollectionToDexie(db.topics, topicsRes.merged);
            pulledCount += await applySyncedCollectionToDexie(db.exam_topics, examTopicsRes.merged);
          },
        );
      }

      if (savedMeta?.sha !== remote.sha) {
        await saveSyncMeta(TAXONOMY_PATH, remote.sha);
      }
    }

    return { pulled: remote.exists, pushed: false, pulledCount, pushedCount: 0 };
  }

  return { pulled: false, pushed: false, pulledCount: 0, pushedCount: 0 };
}

async function applySyncedSettingsToDexie(
  syncedWinner: CleanEntity<ResolvedAppSettings>,
): Promise<number> {
  let appliedRemote = 0;
  await db.transaction('rw', [db.app_settings], async () => {
    const currentLocal = await db.app_settings.get('global');
    if (!currentLocal) {
      await db.app_settings.put({ ...syncedWinner, is_dirty: false });
      appliedRemote = 1;
      return;
    }
    const check = mergeAppSettingsLww(currentLocal, syncedWinner);
    if (check.changedLocally) {
      await db.app_settings.put({ ...check.winner, is_dirty: false });
      appliedRemote = 1;
    } else if (
      currentLocal.is_dirty === true &&
      currentLocal.updated_at === syncedWinner.updated_at &&
      deepEqual(stripLocalFields(normalizeAppSettings(currentLocal)), syncedWinner)
    ) {
      await db.app_settings.put({ ...syncedWinner, is_dirty: false });
    }
    // If already clean & identical (0 writes), or strictly newer locally (keep dirty)
  });
  return appliedRemote;
}

async function syncSettings(config: GitHubSyncConfig): Promise<FileSyncOutcome> {
  for (let attempt = 1; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
    const remote = await fetchRemoteJsonFile<SettingsPayload>(config, SETTINGS_PATH);
    const [savedMeta, localRecord] = await Promise.all([
      db.sync_meta.get(SETTINGS_PATH),
      db.app_settings.get('global'),
    ]);

    const hasDirtyLocal = localRecord?.is_dirty === true;
    if (
      remote.exists &&
      remote.sha !== null &&
      savedMeta?.sha === remote.sha &&
      localRecord !== undefined &&
      !hasDirtyLocal
    ) {
      return { pulled: true, pushed: false, pulledCount: 0, pushedCount: 0 };
    }

    const local = localRecord ?? {
      ...DEFAULT_APP_SETTINGS,
      is_dirty: false,
    };

    const res = mergeAppSettingsLww(local, remote.content?.app_settings);
    const shouldPush =
      res.needsPush &&
      (remote.exists ||
        local.is_dirty === true ||
        local.updated_at !== DEFAULT_APP_SETTINGS.updated_at);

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
        throw new Error(put.error);
      }

      const pulledCount = await applySyncedSettingsToDexie(res.winner);
      await saveSyncMeta(SETTINGS_PATH, put.sha);
      return {
        pulled: remote.exists,
        pushed: true,
        pulledCount,
        pushedCount: 1,
      };
    }

    let pulledCount = 0;
    if (remote.exists) {
      if (res.changedLocally || hasDirtyLocal || localRecord === undefined) {
        pulledCount = await applySyncedSettingsToDexie(res.winner);
      }
      if (savedMeta?.sha !== remote.sha) {
        await saveSyncMeta(SETTINGS_PATH, remote.sha);
      }
    }

    return {
      pulled: remote.exists,
      pushed: false,
      pulledCount,
      pushedCount: 0,
    };
  }

  return { pulled: false, pushed: false, pulledCount: 0, pushedCount: 0 };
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
): Promise<FileSyncOutcome> {
  const path = `sessions/${monthKey}.json`;

  for (let attempt = 1; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
    const remote = await fetchRemoteJsonFile<MonthlySessionsPayload>(config, path);
    const [savedMeta, allLocalSessions, pendingForMonth] = await Promise.all([
      db.sync_meta.get(path),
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

    const hasDirtyInMonth = localForMonth.some((s) => s.is_dirty === true);

    if (
      remote.exists &&
      remote.sha !== null &&
      savedMeta?.sha === remote.sha &&
      !hasDirtyInMonth &&
      pendingForMonth.length === 0
    ) {
      return { pulled: true, pushed: false, pulledCount: 0, pushedCount: 0 };
    }

    const remoteSessions = remote.content?.sessions ?? [];
    const remoteMap = new Map<string, CleanEntity<StudySession>>();
    for (const rs of remoteSessions) {
      remoteMap.set(rs.id, stripLocalFields(rs));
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
        throw new Error(put.error);
      }

      newSha = put.sha;
      pushed = true;
    }

    // Apply merged results into local Dexie in a single batch without letting an old-month tombstone overwrite a newer moved session
    let appliedRemoteChanges = 0;
    const needsLocalTx =
      pushed ||
      mergeRes.remoteChangedCount > 0 ||
      hasDirtyInMonth ||
      pendingForMonth.length > 0;

    if (needsLocalTx) {
      await db.transaction('rw', [db.study_sessions, db.pending_tombstones], async () => {
        const currentRows = await db.study_sessions.toArray();
        const currentById = new Map<string, StudySession>();
        for (const row of currentRows) {
          currentById.set(row.id, row);
        }

        const toPut: StudySession[] = [];

        for (const item of mergeRes.merged) {
          const currentLocal = currentById.get(item.id);
          if (!currentLocal) {
            toPut.push({ ...item, is_dirty: false });
            appliedRemoteChanges += 1;
            continue;
          }

          const { winner, source } = resolveEntityLww(currentLocal, item);
          if (source === 'remote') {
            if (!deepEqual(stripLocalFields(currentLocal), winner)) {
              toPut.push({ ...winner, is_dirty: false });
              appliedRemoteChanges += 1;
            } else if (currentLocal.is_dirty === true) {
              toPut.push({ ...currentLocal, is_dirty: false });
            }
          } else if (
            currentLocal.is_dirty === true &&
            currentLocal.updated_at === item.updated_at &&
            monthKeyFromIso(currentLocal.started_at_utc) === monthKey &&
            !tombstoneIdsForMonth.has(item.id) &&
            deepEqual(stripLocalFields(currentLocal), item)
          ) {
            // Exact version we just verified/pushed is clean now
            toPut.push({ ...currentLocal, is_dirty: false });
          }
        }

        if (toPut.length > 0) {
          await db.study_sessions.bulkPut(toPut);
        }

        if (pendingForMonth.length > 0) {
          const mergedById = new Map(mergeRes.merged.map((m) => [m.id, m]));
          const keysToDelete: [string, string][] = [];
          for (const pt of pendingForMonth) {
            const mergedItem = mergedById.get(pt.id);
            const alreadyTombstonedOnRemote =
              remote.exists && mergedItem !== undefined && mergedItem.deleted_at !== null;
            const movedBackLocally = localForMonth.some((s) => s.id === pt.id);
            if (pushed || alreadyTombstonedOnRemote || movedBackLocally) {
              keysToDelete.push([pt.id, pt.month_key]);
            }
          }
          if (keysToDelete.length > 0) {
            await db.pending_tombstones.bulkDelete(keysToDelete);
          }
        }
      });
    }

    if ((remote.exists || pushed) && (pushed || savedMeta?.sha !== newSha)) {
      await saveSyncMeta(path, newSha);
    }

    return {
      pulled: remote.exists,
      pushed,
      pulledCount: appliedRemoteChanges,
      pushedCount: pushed ? mergeRes.localChangedCount : 0,
    };
  }

  return { pulled: false, pushed: false, pulledCount: 0, pushedCount: 0 };
}

async function syncCycles(config: GitHubSyncConfig): Promise<FileSyncOutcome> {
  for (let attempt = 1; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
    const remote = await fetchRemoteJsonFile<CyclesPayload>(config, CYCLES_PATH);

    const [savedMeta, localCycles, localItems] = await Promise.all([
      db.sync_meta.get(CYCLES_PATH),
      db.study_cycles.toArray(),
      db.cycle_items.toArray(),
    ]);

    const hasDirtyLocal =
      localCycles.some((c) => c.is_dirty === true) ||
      localItems.some((i) => i.is_dirty === true);

    if (remote.exists && remote.sha !== null && savedMeta?.sha === remote.sha && !hasDirtyLocal) {
      return { pulled: true, pushed: false, pulledCount: 0, pushedCount: 0 };
    }

    const cyclesRes = mergeCollectionsLww(localCycles, remote.content?.study_cycles ?? []);
    const itemsRes = mergeCollectionsLww(localItems, remote.content?.cycle_items ?? []);

    const hasAnyData = cyclesRes.merged.length > 0 || itemsRes.merged.length > 0;
    const needsPush =
      hasAnyData && (!remote.exists || cyclesRes.needsPush || itemsRes.needsPush);
    const localPushedRecords = cyclesRes.localChangedCount + itemsRes.localChangedCount;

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
        throw new Error(put.error);
      }

      let pulledCount = 0;
      await db.transaction('rw', [db.study_cycles, db.cycle_items], async () => {
        pulledCount += await applySyncedCollectionToDexie(db.study_cycles, cyclesRes.merged);
        pulledCount += await applySyncedCollectionToDexie(db.cycle_items, itemsRes.merged);
      });
      await saveSyncMeta(CYCLES_PATH, put.sha);
      return {
        pulled: remote.exists,
        pushed: true,
        pulledCount,
        pushedCount: localPushedRecords,
      };
    }

    let pulledCount = 0;
    if (remote.exists) {
      const totalRemoteChanged = cyclesRes.remoteChangedCount + itemsRes.remoteChangedCount;
      if (totalRemoteChanged > 0 || hasDirtyLocal) {
        await db.transaction('rw', [db.study_cycles, db.cycle_items], async () => {
          pulledCount += await applySyncedCollectionToDexie(db.study_cycles, cyclesRes.merged);
          pulledCount += await applySyncedCollectionToDexie(db.cycle_items, itemsRes.merged);
        });
      }
      if (savedMeta?.sha !== remote.sha) {
        await saveSyncMeta(CYCLES_PATH, remote.sha);
      }
    }

    return { pulled: remote.exists, pushed: false, pulledCount, pushedCount: 0 };
  }

  return { pulled: false, pushed: false, pulledCount: 0, pushedCount: 0 };
}

async function syncReviews(config: GitHubSyncConfig): Promise<FileSyncOutcome> {
  for (let attempt = 1; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
    const remote = await fetchRemoteJsonFile<ReviewsPayload>(config, REVIEWS_PATH);
    const [savedMeta, localReviews] = await Promise.all([
      db.sync_meta.get(REVIEWS_PATH),
      db.spaced_reviews.toArray(),
    ]);

    const hasDirtyLocal = localReviews.some((r) => r.is_dirty === true);

    if (remote.exists && remote.sha !== null && savedMeta?.sha === remote.sha && !hasDirtyLocal) {
      return { pulled: true, pushed: false, pulledCount: 0, pushedCount: 0 };
    }

    const reviewsRes = mergeCollectionsLww(localReviews, remote.content?.spaced_reviews ?? []);

    const hasAnyData = reviewsRes.merged.length > 0;
    const needsPush = hasAnyData && (!remote.exists || reviewsRes.needsPush);
    const localPushedRecords = reviewsRes.localChangedCount;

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
        throw new Error(put.error);
      }

      let pulledCount = 0;
      await db.transaction('rw', [db.spaced_reviews], async () => {
        pulledCount += await applySyncedCollectionToDexie(db.spaced_reviews, reviewsRes.merged);
      });
      await saveSyncMeta(REVIEWS_PATH, put.sha);
      return {
        pulled: remote.exists,
        pushed: true,
        pulledCount,
        pushedCount: localPushedRecords,
      };
    }

    let pulledCount = 0;
    if (remote.exists) {
      if (reviewsRes.remoteChangedCount > 0 || hasDirtyLocal) {
        await db.transaction('rw', [db.spaced_reviews], async () => {
          pulledCount += await applySyncedCollectionToDexie(db.spaced_reviews, reviewsRes.merged);
        });
      }
      if (savedMeta?.sha !== remote.sha) {
        await saveSyncMeta(REVIEWS_PATH, remote.sha);
      }
    }

    return { pulled: remote.exists, pushed: false, pulledCount, pushedCount: 0 };
  }

  return { pulled: false, pushed: false, pulledCount: 0, pushedCount: 0 };
}

let inFlightSyncPromise: Promise<SyncResult> | null = null;

export function isGitHubSyncInFlight(): boolean {
  return inFlightSyncPromise !== null;
}

async function runSyncWithGitHub(configOverride?: GitHubSyncConfig): Promise<SyncResult> {
  const config = configOverride ?? loadGitHubConfig();

  if (!isGitHubConfigured(config)) {
    const error = 'Configure o repositório GitHub e o PAT em Configurações antes de sincronizar.';
    appendSyncLog('warning', 'Sincronização cancelada', error);
    return {
      ok: false,
      filesPulled: 0,
      filesPushed: 0,
      mergedEntities: 0,
      pulledCount: 0,
      pushedCount: 0,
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
      pulledCount: 0,
      pushedCount: 0,
      error,
    };
  }

  let filesPulled = 0;
  let filesPushed = 0;
  let pulledCount = 0;
  let pushedCount = 0;

  try {
    appendSyncLog(
      'info',
      `Iniciando sincronização com ${config.owner}/${config.repo} (${config.branch})`,
    );

    const tax = await syncTaxonomy(config);
    if (tax.pulled) filesPulled += 1;
    if (tax.pushed) filesPushed += 1;
    pulledCount += tax.pulledCount;
    pushedCount += tax.pushedCount;

    const set = await syncSettings(config);
    if (set.pulled) filesPulled += 1;
    if (set.pushed) filesPushed += 1;
    pulledCount += set.pulledCount;
    pushedCount += set.pushedCount;

    const cyc = await syncCycles(config);
    if (cyc.pulled) filesPulled += 1;
    if (cyc.pushed) filesPushed += 1;
    pulledCount += cyc.pulledCount;
    pushedCount += cyc.pushedCount;

    const rev = await syncReviews(config);
    if (rev.pulled) filesPulled += 1;
    if (rev.pushed) filesPushed += 1;
    pulledCount += rev.pulledCount;
    pushedCount += rev.pushedCount;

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
      pulledCount += res.pulledCount;
      pushedCount += res.pushedCount;
    }

    saveLastAutoSyncAt(new Date().toISOString());

    const outcomeTitle = formatSyncResultMessage({ pulledCount, pushedCount });
    appendSyncLog(
      'success',
      outcomeTitle,
      `Arquivos lidos: ${filesPulled} • Arquivos enviados: ${filesPushed} • ↓ ${pulledCount} recebidos • ↑ ${pushedCount} enviados`,
    );

    return {
      ok: true,
      filesPulled,
      filesPushed,
      mergedEntities: pulledCount,
      pulledCount,
      pushedCount,
    };
  } catch (error) {
    const rawMessage =
      error instanceof Error ? error.message : 'Erro inesperado durante a sincronização.';
    const message = redactPat(rawMessage, config.pat);
    appendSyncLog('error', 'Erro na sincronização com GitHub', message);
    return {
      ok: false,
      filesPulled,
      filesPushed,
      mergedEntities: pulledCount,
      pulledCount,
      pushedCount,
      error: message,
    };
  }
}

/**
 * Full decentralized Pull -> Merge LWW -> Push sync against user's private GitHub repository.
 * Protected by a module-level in-flight mutex so concurrent auto-sync and manual triggers
 * share the active run without racing or issuing duplicate GitHub API requests.
 */
export async function syncWithGitHub(configOverride?: GitHubSyncConfig): Promise<SyncResult> {
  if (inFlightSyncPromise) {
    return inFlightSyncPromise;
  }

  const runPromise = runSyncWithGitHub(configOverride);
  inFlightSyncPromise = runPromise;
  try {
    return await runPromise;
  } finally {
    if (inFlightSyncPromise === runPromise) {
      inFlightSyncPromise = null;
    }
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
