import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import {
  countDirtyEntities,
  createStudySession,
  createSubject,
  ensureInitialRecords,
  updateAppSettings,
  updateStudySession,
  updateSubject,
} from '../db/repositories';
import { stripLocalFields } from '../domain/mergeLww';
import { buildLocalBackupPayload } from './backup';
import { decodeBase64ToUtf8, encodeUtf8ToBase64 } from './base64';
import {
  getSyncLogs,
  isGitHubSyncInFlight,
  saveGitHubConfigPersisted,
  syncWithGitHub,
} from './githubSync';
import type {
  GitHubSyncConfig,
  MonthlySessionsPayload,
  TaxonomyPayload,
} from '../types/sync';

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

const TEST_CONFIG: GitHubSyncConfig = {
  owner: 'usuario-audit',
  repo: 'aprovalog-privado',
  branch: 'main',
  pat: 'github_pat_SUPER_SECRET_TOKEN_9876543210',
};

describe('Audit Regression — GitHub Sync Concurrency, LWW Safety, Errors & Secrets', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    await Promise.all([
      db.exams.clear(),
      db.subjects.clear(),
      db.topics.clear(),
      db.exam_topics.clear(),
      db.study_sessions.clear(),
      db.app_settings.clear(),
      db.study_cycles.clear(),
      db.cycle_items.clear(),
      db.spaced_reviews.clear(),
      db.sync_meta.clear(),
      db.pending_tombstones.clear(),
      db.local_kv.clear(),
    ]);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllGlobals();
  });

  it('enforces a concurrency mutex so parallel syncWithGitHub calls share one in-flight run', async () => {
    await ensureInitialRecords();
    let taxonomyGetCount = 0;
    let releaseFirstGet!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirstGet = resolve;
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'GET' && url.includes('/contents/data/taxonomy.json')) {
        taxonomyGetCount += 1;
        await gate;
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }
      if (method === 'GET') {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }
      return new Response(JSON.stringify({ content: { sha: 'sha-1' } }), { status: 200 });
    }) as typeof fetch;

    expect(isGitHubSyncInFlight()).toBe(false);

    const p1 = syncWithGitHub(TEST_CONFIG);
    const p2 = syncWithGitHub(TEST_CONFIG);

    expect(isGitHubSyncInFlight()).toBe(true);
    releaseFirstGet();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(r2);
    expect(r1.ok).toBe(true);
    expect(taxonomyGetCount).toBe(1);
    expect(isGitHubSyncInFlight()).toBe(false);
  });

  it('does not overwrite a newer local edit made while PUT data/taxonomy.json or data/settings.json is in flight', async () => {
    await ensureInitialRecords();
    const subject = await createSubject({
      name: 'Direito Administrativo v1',
      short_name: 'DA1',
      color_hex: '#10b981',
      is_archived: false,
    });
    await updateAppSettings({ pomodoro_work_minutes: 45 });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'GET') {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }

      if (method === 'PUT' && url.includes('/contents/data/taxonomy.json')) {
        // User edits subject locally BEFORE the network PUT finishes
        await new Promise((r) => setTimeout(r, 10));
        await updateSubject(subject.id, { name: 'Direito Administrativo v2 (Local)' });
        return new Response(JSON.stringify({ content: { sha: 'tax-sha-1' } }), { status: 201 });
      }

      if (method === 'PUT' && url.includes('/contents/data/settings.json')) {
        // User changes pomodoro_work_minutes locally BEFORE the network PUT finishes
        await new Promise((r) => setTimeout(r, 10));
        await updateAppSettings({ pomodoro_work_minutes: 60 });
        return new Response(JSON.stringify({ content: { sha: 'set-sha-1' } }), { status: 201 });
      }

      return new Response(JSON.stringify({ content: { sha: 'sha-ok' } }), { status: 201 });
    }) as typeof fetch;

    const result = await syncWithGitHub(TEST_CONFIG);
    expect(result.ok).toBe(true);

    const localSubj = await db.subjects.get(subject.id);
    expect(localSubj?.name).toBe('Direito Administrativo v2 (Local)');
    // Must remain dirty so the next sync pushes v2!
    expect(localSubj?.is_dirty).toBe(true);

    const localSettings = await db.app_settings.get('global');
    expect(localSettings?.pomodoro_work_minutes).toBe(60);
    expect(localSettings?.is_dirty).toBe(true);
  });

  it('returns clear pt-BR messages for HTTP 401/403/422 and redacts PAT from error strings and sync logs', async () => {
    await ensureInitialRecords();

    // Test 401 with echoed PAT in upstream error
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({ message: `Bad credentials for ${TEST_CONFIG.pat}` }),
        { status: 401 },
      );
    }) as typeof fetch;

    const res401 = await syncWithGitHub(TEST_CONFIG);
    expect(res401.ok).toBe(false);
    expect(res401.error).toContain('HTTP 401');
    expect(res401.error).toContain('PAT');
    expect(res401.error).not.toContain(TEST_CONFIG.pat);

    const logs = getSyncLogs();
    expect(JSON.stringify(logs)).not.toContain(TEST_CONFIG.pat);

    // Test 403 permission error
    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ message: 'Resource not accessible by personal access token' }), {
        status: 403,
      });
    }) as typeof fetch;

    const res403 = await syncWithGitHub(TEST_CONFIG);
    expect(res403.ok).toBe(false);
    expect(res403.error).toContain('HTTP 403');
    expect(res403.error).toContain('Contents: Read and Write');

    // Test 422 validation error on PUT
    await createSubject({
      name: 'Economia',
      short_name: 'ECO',
      color_hex: '#06b6d4',
      is_archived: false,
    });
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET').toUpperCase() === 'GET') {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }
      return new Response(JSON.stringify({ message: 'Invalid request' }), { status: 422 });
    }) as typeof fetch;

    const res422 = await syncWithGitHub(TEST_CONFIG);
    expect(res422.ok).toBe(false);
    expect(res422.error).toContain('HTTP 422');
  });

  it('cleans up pending_tombstones when old month already holds tombstone on remote (no stuck dirty count)', async () => {
    await ensureInitialRecords();
    const subject = await createSubject({
      name: 'Física',
      short_name: 'FIS',
      color_hex: '#6366f1',
      is_archived: false,
    });

    const session = await createStudySession({
      exam_id: null,
      subject_id: subject.id,
      study_type: 'theory_pdf',
      started_at_utc: '2026-04-28T15:00:00.000Z',
      duration_seconds: 3600,
      pages_read: 10,
      notes: 'Inicial',
      input_source: 'manual',
      topic_entries: [],
      questions_mode: 'aggregate',
      aggregate_questions_correct: 0,
      aggregate_questions_wrong: 0,
      aggregate_questions_blank: 0,
    });

    // Move session to 2026-05 -> creates pending_tombstone for 2026-04
    const moved = await updateStudySession(session.id, {
      started_at_utc: '2026-05-02T15:00:00.000Z',
    });
    expect(moved).toBeDefined();
    const pendingBefore = await db.pending_tombstones.toArray();
    expect(pendingBefore).toHaveLength(1);
    expect(pendingBefore[0].month_key).toBe('2026-04');
    // Moved session updated_at must strictly exceed tombstone deleted_at
    expect(Date.parse(moved!.updated_at)).toBeGreaterThan(Date.parse(pendingBefore[0].deleted_at));

    // Remote 2026-04 ALREADY has a newer tombstone for this session (so PUT is NOT needed on 2026-04)
    const remoteApril: MonthlySessionsPayload = {
      schema_version: 1,
      month_key: '2026-04',
      sessions: [
        {
          ...stripLocalFields(session),
          deleted_at: '2099-12-30T00:00:00.000Z',
          updated_at: '2099-12-30T00:00:00.000Z',
        },
      ],
    };

    const remoteFiles = new Map<string, { sha: string; content: string }>([
      [
        'sessions/2026-04.json',
        { sha: 'apr-sha', content: JSON.stringify(remoteApril) },
      ],
    ]);

    let putAprilCalled = false;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'GET' && url.includes('/contents/sessions?')) {
        return new Response(
          JSON.stringify([{ name: '2026-04.json', path: 'sessions/2026-04.json', type: 'file' }]),
          { status: 200 },
        );
      }

      const match = url.match(/\/contents\/([^?]+)/);
      const path = match ? match[1] : '';

      if (method === 'GET') {
        const entry = remoteFiles.get(path);
        if (!entry) {
          return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        }
        return new Response(
          JSON.stringify({
            sha: entry.sha,
            content: encodeUtf8ToBase64(entry.content),
            encoding: 'base64',
          }),
          { status: 200 },
        );
      }

      if (method === 'PUT') {
        if (path === 'sessions/2026-04.json') {
          putAprilCalled = true;
        }
        const body = JSON.parse(String(init?.body)) as { content: string };
        const decoded = decodeBase64ToUtf8(body.content);
        const sha = `sha-${Math.random().toString(36).slice(2, 8)}`;
        remoteFiles.set(path, { sha, content: decoded });
        return new Response(JSON.stringify({ content: { sha } }), { status: 200 });
      }

      return new Response(null, { status: 405 });
    }) as typeof fetch;

    const res = await syncWithGitHub(TEST_CONFIG);
    expect(res.ok).toBe(true);
    expect(putAprilCalled).toBe(false);
    // Stale pending_tombstone must have been cleared!
    expect(await db.pending_tombstones.count()).toBe(0);

    // Ensure taxonomy push stripped is_dirty
    const taxRaw = remoteFiles.get('data/taxonomy.json')?.content;
    expect(taxRaw).toBeDefined();
    const tax = JSON.parse(taxRaw!) as TaxonomyPayload;
    expect('is_dirty' in tax.subjects[0]).toBe(false);

    // No dirty entities left behind
    expect(await countDirtyEntities()).toBe(0);
  });

  it('never leaks GitHub credentials (local_kv / PAT) into exported local backups', async () => {
    await ensureInitialRecords();
    await saveGitHubConfigPersisted(TEST_CONFIG);

    const payload = await buildLocalBackupPayload();
    expect('local_kv' in (payload as unknown as Record<string, unknown>)).toBe(false);
    expect('local_kv' in (payload.data as unknown as Record<string, unknown>)).toBe(false);

    const json = JSON.stringify(payload);
    expect(json).not.toContain(TEST_CONFIG.pat);
    expect(json).not.toContain(TEST_CONFIG.owner);
    expect(json).not.toContain('github_config');
  });
});
