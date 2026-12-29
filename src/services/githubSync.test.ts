import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import {
  addCycleItem,
  createStudyCycle,
  createStudySession,
  createSubject,
  ensureInitialRecords,
  scheduleInitialReview,
  updateAppSettings,
  updateStudySession,
} from '../db/repositories';
import { DEFAULT_APP_SETTINGS, normalizeAppSettings } from '../types/domain';
import { importLocalBackupJson } from './backup';
import { decodeBase64ToUtf8, encodeUtf8ToBase64 } from './base64';
import { formatSyncResultMessage, syncWithGitHub } from './githubSync';
import type {
  CyclesPayload,
  GitHubSyncConfig,
  MonthlySessionsPayload,
  ReviewsPayload,
  SettingsPayload,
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
  owner: 'usuario-teste',
  repo: 'estudos-privado',
  branch: 'main',
  pat: 'github_pat_secreto_123456',
};

describe('GitHub REST API sync engine', () => {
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
    ]);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllGlobals();
  });

  it('retries HTTP 409 Conflict with fresh Pull + LWW Merge and strips secrets & is_dirty from JSON', async () => {
    await createSubject({
      name: 'Direito Tributário',
      short_name: 'DTRIB',
      color_hex: '#10b981',
      is_archived: false,
    });

    const remoteFiles = new Map<string, { sha: string; content: string }>();
    let taxonomyPutAttempts = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      // List sessions directory
      if (method === 'GET' && url.includes('/contents/sessions?')) {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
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
        const body = JSON.parse(String(init?.body)) as { content: string; sha?: string };
        const decodedJson = decodeBase64ToUtf8(body.content);

        // Security assertion: never include PAT or repo config in synced JSON
        expect(decodedJson).not.toContain(TEST_CONFIG.pat);
        expect(decodedJson).not.toContain('is_dirty');

        if (path === 'data/taxonomy.json') {
          taxonomyPutAttempts += 1;
          if (taxonomyPutAttempts === 1) {
            // Simulate concurrent push from another device causing HTTP 409
            const concurrentRemote: TaxonomyPayload = {
              schema_version: 1,
              exams: [],
              subjects: [
                {
                  id: 'remote-subj-1',
                  name: 'Língua Portuguesa',
                  short_name: 'PORT',
                  color_hex: '#0ea5e9',
                  is_archived: false,
                  updated_at: '2026-05-05T12:00:00.000Z',
                  deleted_at: null,
                },
              ],
              topics: [],
              exam_topics: [],
            };
            remoteFiles.set(path, {
              sha: 'sha-concurrent-v2',
              content: JSON.stringify(concurrentRemote),
            });
            return new Response(JSON.stringify({ message: 'Conflict' }), { status: 409 });
          }
        }

        const nextSha = `sha-${path}-${taxonomyPutAttempts}`;
        remoteFiles.set(path, { sha: nextSha, content: decodedJson });
        return new Response(JSON.stringify({ content: { sha: nextSha } }), { status: 200 });
      }

      return new Response(null, { status: 500 });
    }) as typeof fetch;

    const result = await syncWithGitHub(TEST_CONFIG);
    expect(result.ok).toBe(true);
    expect(taxonomyPutAttempts).toBe(2);

    // Both local "Direito Tributário" and concurrent remote "Língua Portuguesa" must coexist cleanly
    const finalSubjects = await db.subjects.toArray();
    expect(finalSubjects).toHaveLength(2);
    expect(finalSubjects.map((s) => s.name).sort()).toEqual([
      'Direito Tributário',
      'Língua Portuguesa',
    ]);
    expect(finalSubjects.every((s) => s.is_dirty === false)).toBe(true);
  });

  it('propagates cross-month session moves via pending_tombstones without duplicating or deleting locally', async () => {
    const created = await createStudySession({
      exam_id: null,
      subject_id: 'subj-1',
      study_type: 'questions',
      started_at_utc: '2026-01-20T10:00:00.000Z',
      duration_seconds: 1800,
      pages_read: null,
      notes: 'Sessão movida de mês',
      input_source: 'manual',
      topic_entries: [],
      questions_mode: 'aggregate',
      aggregate_questions_correct: 15,
      aggregate_questions_wrong: 3,
      aggregate_questions_blank: 2,
    });

    // Simulate that 2026-01.json already existed on remote before the move
    const initialJanPayload: MonthlySessionsPayload = {
      schema_version: 1,
      month_key: '2026-01',
      sessions: [
        {
          ...created,
          updated_at: '2026-01-20T11:00:00.000Z',
        },
      ],
    };

    const remoteFiles = new Map<string, { sha: string; content: string }>([
      ['sessions/2026-01.json', { sha: 'sha-jan-1', content: JSON.stringify(initialJanPayload) }],
    ]);

    // User edits date into February 2026
    await updateStudySession(created.id, {
      started_at_utc: '2026-02-05T10:00:00.000Z',
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'GET' && url.includes('/contents/sessions?')) {
        const list = Array.from(remoteFiles.keys())
          .filter((k) => k.startsWith('sessions/'))
          .map((k) => ({ name: k.replace('sessions/', ''), type: 'file' }));
        return new Response(JSON.stringify(list), { status: 200 });
      }

      const match = url.match(/\/contents\/([^?]+)/);
      const path = match ? match[1] : '';

      if (method === 'GET') {
        const entry = remoteFiles.get(path);
        if (!entry) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        return new Response(
          JSON.stringify({ sha: entry.sha, content: encodeUtf8ToBase64(entry.content) }),
          { status: 200 },
        );
      }

      if (method === 'PUT') {
        const body = JSON.parse(String(init?.body)) as { content: string };
        const decoded = decodeBase64ToUtf8(body.content);
        const sha = `sha-${path}-updated`;
        remoteFiles.set(path, { sha, content: decoded });
        return new Response(JSON.stringify({ content: { sha } }), { status: 200 });
      }

      return new Response(null, { status: 500 });
    }) as typeof fetch;

    const result = await syncWithGitHub(TEST_CONFIG);
    expect(result.ok).toBe(true);

    // 2026-01.json must contain a tombstone for the moved session
    const janPayload = JSON.parse(
      remoteFiles.get('sessions/2026-01.json')!.content,
    ) as MonthlySessionsPayload;
    expect(janPayload.sessions).toHaveLength(1);
    expect(janPayload.sessions[0].id).toBe(created.id);
    expect(janPayload.sessions[0].deleted_at).not.toBeNull();

    // 2026-02.json must contain the live session
    const febPayload = JSON.parse(
      remoteFiles.get('sessions/2026-02.json')!.content,
    ) as MonthlySessionsPayload;
    expect(febPayload.sessions).toHaveLength(1);
    expect(febPayload.sessions[0].id).toBe(created.id);
    expect(febPayload.sessions[0].deleted_at).toBeNull();

    // Local IndexedDB must STILL have the session alive in February and pending_tombstones cleared
    const localSession = await db.study_sessions.get(created.id);
    expect(localSession?.deleted_at).toBeNull();
    expect(localSession?.started_at_utc.slice(0, 7)).toBe('2026-02');
    expect(localSession?.is_dirty).toBe(false);
    expect(await db.pending_tombstones.count()).toBe(0);
  });

  it('syncs Phase 2 data/cycles.json and data/reviews.json cleanly and imports Phase 1 backups without errors', async () => {
    const cycle = await createStudyCycle({
      exam_id: null,
      name: 'Ciclo Polícia Federal',
      mode: 'rounds',
      deficit_window_days: 14,
      is_active: true,
    });
    await addCycleItem({
      cycle_id: cycle.id,
      subject_id: 'subj-pf-1',
      target_minutes: 90,
    });
    await scheduleInitialReview({
      topic_id: 'topic-pf-1',
      origin_session_id: null,
      session_local_date: '2026-05-15',
    });

    const remoteFiles = new Map<string, { sha: string; content: string }>();

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'GET' && url.includes('/contents/sessions?')) {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }

      const match = url.match(/\/contents\/([^?]+)/);
      const path = match ? match[1] : '';

      if (method === 'GET') {
        const entry = remoteFiles.get(path);
        if (!entry) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        return new Response(
          JSON.stringify({ sha: entry.sha, content: encodeUtf8ToBase64(entry.content) }),
          { status: 200 },
        );
      }

      if (method === 'PUT') {
        const body = JSON.parse(String(init?.body)) as { content: string };
        const decoded = decodeBase64ToUtf8(body.content);
        expect(decoded).not.toContain('is_dirty');
        const sha = `sha-${path}`;
        remoteFiles.set(path, { sha, content: decoded });
        return new Response(JSON.stringify({ content: { sha } }), { status: 200 });
      }

      return new Response(null, { status: 500 });
    }) as typeof fetch;

    const syncRes = await syncWithGitHub(TEST_CONFIG);
    expect(syncRes.ok).toBe(true);

    const cyclesJson = JSON.parse(remoteFiles.get('data/cycles.json')!.content) as CyclesPayload;
    expect(cyclesJson.study_cycles).toHaveLength(1);
    expect(cyclesJson.study_cycles[0].name).toBe('Ciclo Polícia Federal');
    expect(cyclesJson.cycle_items).toHaveLength(1);

    const reviewsJson = JSON.parse(remoteFiles.get('data/reviews.json')!.content) as ReviewsPayload;
    expect(reviewsJson.spaced_reviews).toHaveLength(1);
    expect(reviewsJson.spaced_reviews[0].scheduled_for_date).toBe('2026-05-16');

    // Backward compatibility: importing a Phase 1 JSON backup without cycles/reviews arrays succeeds cleanly
    const legacyPhase1Backup = JSON.stringify({
      schema_version: 1,
      exported_at: '2026-04-01T10:00:00.000Z',
      app: 'AprovaLog',
      data: {
        exams: [],
        subjects: [
          {
            id: 'legacy-subj-1',
            name: 'Direito Penal',
            short_name: 'DPEN',
            color_hex: '#f43f5e',
            is_archived: false,
            updated_at: '2026-04-01T10:00:00.000Z',
            deleted_at: null,
          },
        ],
        topics: [],
        exam_topics: [],
        study_sessions: [],
        app_settings: {
          id: 'global',
          weekly_hours_goal_minutes: 900,
          pomodoro_work_minutes: 50,
          pomodoro_break_minutes: 10,
          default_scoring_view: 'net',
          updated_at: '2026-04-01T10:00:00.000Z',
        },
      },
    });

    const restoreSummary = await importLocalBackupJson(legacyPhase1Backup, 'merge');
    expect(restoreSummary.subjects).toBe(1);
    expect(restoreSummary.cycles).toBe(1); // Existing Phase 2 cycle preserved on merge
    expect(restoreSummary.reviews).toBe(1);

    const resolvedSettings = normalizeAppSettings(await db.app_settings.get('global'));
    expect(resolvedSettings.weekly_hours_goal_minutes).toBe(900);
    expect(resolvedSettings.review_strategy).toBe('adaptive');
    expect(resolvedSettings.review_fixed_intervals).toEqual([1, 7, 15, 30, 60]);
  });

  it('adopts remote app_settings on a brand-new device without overwriting remote until user edits manually', async () => {
    // Fresh device bootstrap seeds app_settings with epoch timestamp and is_dirty = false
    await ensureInitialRecords();
    const seeded = await db.app_settings.get('global');
    expect(seeded?.updated_at).toBe('1970-01-01T00:00:00.000Z');
    expect(seeded?.is_dirty).toBe(false);
    expect(DEFAULT_APP_SETTINGS.updated_at).toBe('1970-01-01T00:00:00.000Z');

    const remoteSettings: SettingsPayload = {
      schema_version: 1,
      app_settings: {
        ...DEFAULT_APP_SETTINGS,
        weekly_hours_goal_minutes: 1500,
        pomodoro_work_minutes: 45,
        pomodoro_break_minutes: 15,
        default_scoring_view: 'net',
        review_strategy: 'fixed',
        review_fixed_intervals: [1, 3, 7, 21],
        updated_at: '2026-04-15T09:30:00.000Z',
      },
    };

    const remoteFiles = new Map<string, { sha: string; content: string }>([
      ['data/settings.json', { sha: 'sha-settings-v1', content: JSON.stringify(remoteSettings) }],
    ]);
    const putPaths: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'GET' && url.includes('/contents/sessions?')) {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }

      const match = url.match(/\/contents\/([^?]+)/);
      const path = match ? match[1] : '';

      if (method === 'GET') {
        const entry = remoteFiles.get(path);
        if (!entry) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        return new Response(
          JSON.stringify({ sha: entry.sha, content: encodeUtf8ToBase64(entry.content) }),
          { status: 200 },
        );
      }

      if (method === 'PUT') {
        putPaths.push(path);
        const body = JSON.parse(String(init?.body)) as { content: string };
        const decoded = decodeBase64ToUtf8(body.content);
        const sha = `sha-${path}-v2`;
        remoteFiles.set(path, { sha, content: decoded });
        return new Response(JSON.stringify({ content: { sha } }), { status: 200 });
      }

      return new Response(null, { status: 500 });
    }) as typeof fetch;

    // 1. First sync on new device must PULL remote settings and issue ZERO PUTs
    const firstSync = await syncWithGitHub(TEST_CONFIG);
    expect(firstSync.ok).toBe(true);
    expect(putPaths).toEqual([]);
    expect(firstSync.filesPushed).toBe(0);

    const adopted = await db.app_settings.get('global');
    expect(adopted?.weekly_hours_goal_minutes).toBe(1500);
    expect(adopted?.pomodoro_work_minutes).toBe(45);
    expect(adopted?.default_scoring_view).toBe('net');
    expect(adopted?.review_strategy).toBe('fixed');
    expect(adopted?.review_fixed_intervals).toEqual([1, 3, 7, 21]);
    expect(adopted?.is_dirty).toBe(false);

    // 2. Subsequent manual change by the user DOES overwrite remote data/settings.json
    await updateAppSettings({ weekly_hours_goal_minutes: 1800 });
    const dirtyLocal = await db.app_settings.get('global');
    expect(dirtyLocal?.is_dirty).toBe(true);

    const secondSync = await syncWithGitHub(TEST_CONFIG);
    expect(secondSync.ok).toBe(true);
    expect(putPaths).toEqual(['data/settings.json']);

    const pushedRemote = JSON.parse(
      remoteFiles.get('data/settings.json')!.content,
    ) as SettingsPayload;
    expect(pushedRemote.app_settings.weekly_hours_goal_minutes).toBe(1800);
    expect((await db.app_settings.get('global'))?.is_dirty).toBe(false);
  });

  it('discovers and pulls all historical monthly sessions/YYYY-MM.json files on an empty local database', async () => {
    await ensureInitialRecords();
    expect(await db.study_sessions.count()).toBe(0);

    const makeRemoteMonth = (monthKey: string, sessionId: string, notes: string): MonthlySessionsPayload => ({
      schema_version: 1,
      month_key: monthKey,
      sessions: [
        {
          id: sessionId,
          exam_id: null,
          subject_id: 'subj-1',
          study_type: 'questions',
          started_at_utc: `${monthKey}-15T14:00:00.000Z`,
          duration_seconds: 3600,
          pages_read: null,
          notes,
          input_source: 'manual',
          topic_entries: [],
          questions_mode: 'aggregate',
          aggregate_questions_correct: 20,
          aggregate_questions_wrong: 5,
          aggregate_questions_blank: 0,
          updated_at: `${monthKey}-15T15:00:00.000Z`,
          deleted_at: null,
        },
      ],
    });

    const remoteFiles = new Map<string, { sha: string; content: string }>([
      [
        'sessions/2025-11.json',
        {
          sha: 'sha-2025-11',
          content: JSON.stringify(makeRemoteMonth('2025-11', 'sess-nov', 'Revisão de Novembro')),
        },
      ],
      [
        'sessions/2025-12.json',
        {
          sha: 'sha-2025-12',
          content: JSON.stringify(makeRemoteMonth('2025-12', 'sess-dec', 'Simulado de Dezembro')),
        },
      ],
      [
        'sessions/2026-01.json',
        {
          sha: 'sha-2026-01',
          content: JSON.stringify(makeRemoteMonth('2026-01', 'sess-jan', 'Teoria de Janeiro')),
        },
      ],
    ]);

    const putPaths: string[] = [];
    let listedSessionsDir = false;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'GET' && url.includes('/contents/sessions?')) {
        listedSessionsDir = true;
        return new Response(
          JSON.stringify([
            { name: '2025-11.json', type: 'file' },
            { name: '2025-12.json', type: 'file' },
            { name: '2026-01.json', type: 'file' },
            { name: 'README.md', type: 'file' },
            { name: 'archive', type: 'dir' },
          ]),
          { status: 200 },
        );
      }

      const match = url.match(/\/contents\/([^?]+)/);
      const path = match ? match[1] : '';

      if (method === 'GET') {
        const entry = remoteFiles.get(path);
        if (!entry) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        return new Response(
          JSON.stringify({ sha: entry.sha, content: encodeUtf8ToBase64(entry.content) }),
          { status: 200 },
        );
      }

      if (method === 'PUT') {
        putPaths.push(path);
        return new Response(JSON.stringify({ content: { sha: 'unexpected' } }), { status: 200 });
      }

      return new Response(null, { status: 500 });
    }) as typeof fetch;

    const result = await syncWithGitHub(TEST_CONFIG);
    expect(result.ok).toBe(true);
    expect(listedSessionsDir).toBe(true);
    expect(result.filesPulled).toBe(3);
    expect(result.filesPushed).toBe(0);
    expect(putPaths).toEqual([]);

    const localSessions = await db.study_sessions.toArray();
    expect(localSessions).toHaveLength(3);
    expect(localSessions.map((s) => s.id).sort()).toEqual(['sess-dec', 'sess-jan', 'sess-nov']);
    expect(localSessions.every((s) => s.is_dirty === false)).toBe(true);
  });

  it('reports accurate pulledCount, pushedCount and formatted summary messages across push, no-op, pull and bidirectional syncs', async () => {
    await ensureInitialRecords();

    const remoteFiles = new Map<string, { sha: string; content: string }>();
    let shaCounter = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'GET' && url.includes('/contents/sessions?')) {
        const entries = Array.from(remoteFiles.keys())
          .filter((k) => k.startsWith('sessions/'))
          .map((k) => ({ name: k.replace('sessions/', ''), type: 'file' }));
        if (entries.length === 0) {
          return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        }
        return new Response(JSON.stringify(entries), { status: 200 });
      }

      const match = url.match(/\/contents\/([^?]+)/);
      const path = match ? match[1] : '';

      if (method === 'GET') {
        const entry = remoteFiles.get(path);
        if (!entry) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        return new Response(
          JSON.stringify({ sha: entry.sha, content: encodeUtf8ToBase64(entry.content) }),
          { status: 200 },
        );
      }

      if (method === 'PUT') {
        const body = JSON.parse(String(init?.body)) as { content: string };
        const decoded = decodeBase64ToUtf8(body.content);
        shaCounter += 1;
        const sha = `sha-v${shaCounter}`;
        remoteFiles.set(path, { sha, content: decoded });
        return new Response(JSON.stringify({ content: { sha } }), { status: 200 });
      }

      return new Response(null, { status: 500 });
    }) as typeof fetch;

    // 1. Push-only: 2 new local subjects
    const subjA = await createSubject({
      name: 'Direito Civil',
      short_name: 'DCIV',
      color_hex: '#10b981',
      is_archived: false,
    });
    await createSubject({
      name: 'Direito Processual Civil',
      short_name: 'DPC',
      color_hex: '#0ea5e9',
      is_archived: false,
    });

    const pushRes = await syncWithGitHub(TEST_CONFIG);
    expect(pushRes.ok).toBe(true);
    expect(pushRes.pulledCount).toBe(0);
    expect(pushRes.pushedCount).toBe(2);
    expect(formatSyncResultMessage(pushRes)).toBe('Sincronizado (↓ 0 recebidos • ↑ 2 enviados)');

    // 2. Immediate re-sync with zero changes
    const noopRes = await syncWithGitHub(TEST_CONFIG);
    expect(noopRes.ok).toBe(true);
    expect(noopRes.pulledCount).toBe(0);
    expect(noopRes.pushedCount).toBe(0);
    expect(formatSyncResultMessage(noopRes)).toBe('Tudo atualizado (nenhuma alteração pendente)');

    // 3. Pull-only: remote adds 1 subject + 2 sessions in sessions/2026-03.json
    const currentTax = JSON.parse(remoteFiles.get('data/taxonomy.json')!.content) as TaxonomyPayload;
    currentTax.subjects.push({
      id: 'remote-subj-econ',
      name: 'Economia',
      short_name: 'ECON',
      color_hex: '#f59e0b',
      is_archived: false,
      updated_at: '2026-12-29T20:00:00.000Z',
      deleted_at: null,
    });
    remoteFiles.set('data/taxonomy.json', {
      sha: 'sha-remote-tax-update',
      content: JSON.stringify(currentTax),
    });

    const remoteSessionsPayload: MonthlySessionsPayload = {
      schema_version: 1,
      month_key: '2026-03',
      sessions: [
        {
          id: 'remote-sess-1',
          exam_id: null,
          subject_id: subjA.id,
          study_type: 'theory_pdf',
          started_at_utc: '2026-03-10T14:00:00.000Z',
          duration_seconds: 3600,
          pages_read: 15,
          notes: 'Remota 1',
          input_source: 'manual',
          topic_entries: [],
          questions_mode: 'aggregate',
          aggregate_questions_correct: 0,
          aggregate_questions_wrong: 0,
          aggregate_questions_blank: 0,
          updated_at: '2026-03-10T15:00:00.000Z',
          deleted_at: null,
        },
        {
          id: 'remote-sess-2',
          exam_id: null,
          subject_id: subjA.id,
          study_type: 'questions',
          started_at_utc: '2026-03-12T14:00:00.000Z',
          duration_seconds: 1800,
          pages_read: null,
          notes: 'Remota 2',
          input_source: 'manual',
          topic_entries: [],
          questions_mode: 'aggregate',
          aggregate_questions_correct: 10,
          aggregate_questions_wrong: 2,
          aggregate_questions_blank: 0,
          updated_at: '2026-03-12T15:00:00.000Z',
          deleted_at: null,
        },
      ],
    };
    remoteFiles.set('sessions/2026-03.json', {
      sha: 'sha-remote-2026-03',
      content: JSON.stringify(remoteSessionsPayload),
    });

    const pullRes = await syncWithGitHub(TEST_CONFIG);
    expect(pullRes.ok).toBe(true);
    expect(pullRes.pulledCount).toBe(3);
    expect(pullRes.pushedCount).toBe(0);
    expect(formatSyncResultMessage(pullRes)).toBe('Sincronizado (↓ 3 recebidos • ↑ 0 enviados)');

    // 4. Bidirectional: 2 local changes (1 session + 1 settings update) & 2 remote changes (1 cycle + 1 review)
    await createStudySession({
      exam_id: null,
      subject_id: subjA.id,
      study_type: 'review',
      started_at_utc: '2026-04-02T14:00:00.000Z',
      duration_seconds: 2400,
      pages_read: null,
      notes: 'Local bidirecional',
      input_source: 'manual',
      topic_entries: [],
      questions_mode: 'aggregate',
      aggregate_questions_correct: 5,
      aggregate_questions_wrong: 0,
      aggregate_questions_blank: 0,
    });
    await updateAppSettings({ weekly_hours_goal_minutes: 1200 });

    const remoteCycles: CyclesPayload = {
      schema_version: 1,
      study_cycles: [
        {
          id: 'remote-cycle-1',
          exam_id: null,
          name: 'Ciclo Remoto',
          mode: 'rounds',
          deficit_window_days: 14,
          current_round: 1,
          round_started_at_utc: '2026-04-01T03:00:00.000Z',
          is_active: true,
          updated_at: '2026-04-01T12:00:00.000Z',
          deleted_at: null,
        },
      ],
      cycle_items: [],
    };
    remoteFiles.set('data/cycles.json', {
      sha: 'sha-remote-cycles',
      content: JSON.stringify(remoteCycles),
    });

    const remoteReviews: ReviewsPayload = {
      schema_version: 1,
      spaced_reviews: [
        {
          id: 'remote-rev-1',
          topic_id: 'remote-topic-1',
          origin_session_id: null,
          scheduled_for_date: '2026-04-10',
          interval_days: 7,
          step_index: 1,
          status: 'pending',
          completed_session_id: null,
          completed_at_utc: null,
          last_accuracy_pct: 80,
          updated_at: '2026-04-01T12:00:00.000Z',
          deleted_at: null,
        },
      ],
    };
    remoteFiles.set('data/reviews.json', {
      sha: 'sha-remote-reviews',
      content: JSON.stringify(remoteReviews),
    });

    const biRes = await syncWithGitHub(TEST_CONFIG);
    expect(biRes.ok).toBe(true);
    expect(biRes.pulledCount).toBe(2);
    expect(biRes.pushedCount).toBe(2);
    expect(formatSyncResultMessage(biRes)).toBe('Sincronizado (↓ 2 recebidos • ↑ 2 enviados)');
  });
});
