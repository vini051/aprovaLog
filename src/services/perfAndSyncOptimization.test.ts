import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import {
  createStudyCycle,
  createStudySessionWithReviews,
  createSubject,
  ensureInitialRecords,
  scheduleInitialReview,
} from '../db/repositories';
import { applyStudyTimerPreset, shouldClearOptimisticTimer } from '../domain/pomodoro';
import {
  DEFAULT_ACTIVE_TIMER,
  DEFAULT_APP_SETTINGS,
  type ActiveTimer,
  type Topic,
} from '../types/domain';
import type { GitHubSyncConfig, LocalBackupPayload, TaxonomyPayload } from '../types/sync';
import { importLocalBackupJson } from './backup';
import { decodeBase64ToUtf8, encodeUtf8ToBase64 } from './base64';
import { syncWithGitHub } from './githubSync';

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
  owner: 'usuario-perf',
  repo: 'aprovalog-perf',
  branch: 'main',
  pat: 'github_pat_perf_test_123456',
};

function makeTopic(index: number, updatedAt: string): Topic {
  return {
    id: `topic-${String(index).padStart(3, '0')}`,
    subject_id: 'subj-1',
    parent_topic_id: null,
    name: `Assunto ${index}`,
    sort_order: index,
    updated_at: updatedAt,
    deleted_at: null,
    is_dirty: false,
  };
}

describe('Performance & Sync Optimization Regressions', () => {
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
      db.active_timer.clear(),
    ]);
    await ensureInitialRecords();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('performs 0 IndexedDB writes on db.topics during a no-op re-sync with 120 already-synced topics', async () => {
    const baseTs = '2026-12-01T10:00:00.000Z';
    const topics: Topic[] = Array.from({ length: 120 }, (_, i) => makeTopic(i + 1, baseTs));

    await db.topics.bulkPut(topics);
    await db.sync_meta.put({
      path: 'data/taxonomy.json',
      sha: 'sha-tax-v1',
      last_synced_at: baseTs,
    });

    const remoteTax: TaxonomyPayload = {
      schema_version: 1,
      exams: [],
      subjects: [],
      topics: topics.map(({ is_dirty: _unused, ...clean }) => clean),
      exam_topics: [],
    };

    const remoteFiles = new Map<string, { sha: string; content: string }>([
      ['data/taxonomy.json', { sha: 'sha-tax-v1', content: JSON.stringify(remoteTax) }],
    ]);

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
      return new Response(null, { status: 500 });
    }) as typeof fetch;

    const putSpy = vi.spyOn(db.topics, 'put');
    const bulkPutSpy = vi.spyOn(db.topics, 'bulkPut');

    const result = await syncWithGitHub(TEST_CONFIG);
    expect(result.ok).toBe(true);
    expect(result.pulledCount).toBe(0);
    expect(result.pushedCount).toBe(0);
    expect(putSpy).toHaveBeenCalledTimes(0);
    expect(bulkPutSpy).toHaveBeenCalledTimes(0);
  });

  it('writes strictly the 1 changed topic via bulkPut when 1 of 100 topics updates remotely, preserving newer in-flight local edits', async () => {
    const baseTs = '2026-12-01T10:00:00.000Z';
    const remoteUpdateTs = '2026-12-02T10:00:00.000Z';

    const topics: Topic[] = Array.from({ length: 100 }, (_, i) => makeTopic(i + 1, baseTs));
    await db.topics.bulkPut(topics);
    await db.sync_meta.put({
      path: 'data/taxonomy.json',
      sha: 'sha-tax-v1',
      last_synced_at: baseTs,
    });

    const remoteTopics = topics.map(({ is_dirty: _unused, ...clean }) =>
      clean.id === 'topic-042'
        ? { ...clean, name: 'Assunto 42 (Atualizado Remotamente)', updated_at: remoteUpdateTs }
        : clean,
    );

    const remoteTax: TaxonomyPayload = {
      schema_version: 1,
      exams: [],
      subjects: [],
      topics: remoteTopics,
      exam_topics: [],
    };

    const remoteFiles = new Map<string, { sha: string; content: string }>([
      ['data/taxonomy.json', { sha: 'sha-tax-v2', content: JSON.stringify(remoteTax) }],
    ]);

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
        remoteFiles.set(path, { sha: 'sha-tax-v3', content: decoded });
        return new Response(JSON.stringify({ content: { sha: 'sha-tax-v3' } }), { status: 200 });
      }
      return new Response(null, { status: 500 });
    }) as typeof fetch;

    const putSpy = vi.spyOn(db.topics, 'put');
    const bulkPutSpy = vi.spyOn(db.topics, 'bulkPut');

    const res = await syncWithGitHub(TEST_CONFIG);
    expect(res.ok).toBe(true);
    expect(res.pulledCount).toBe(1);
    expect(res.pushedCount).toBe(0);
    expect(putSpy).toHaveBeenCalledTimes(0);
    expect(bulkPutSpy).toHaveBeenCalledTimes(1);
    const writtenBatch = bulkPutSpy.mock.calls[0][0] as Topic[];
    expect(writtenBatch).toHaveLength(1);
    expect(writtenBatch[0].id).toBe('topic-042');
    expect(writtenBatch[0].name).toBe('Assunto 42 (Atualizado Remotamente)');
    expect(writtenBatch[0].is_dirty).toBe(false);

    // Now test in-flight local edit preservation during a remote push:
    // Mark topic-005 dirty locally; during PUT, user edits topic-005 again to a newer timestamp.
    await db.topics.put({
      ...topics[4],
      name: 'Assunto 5 (v1 local)',
      updated_at: '2026-12-03T10:00:00.000Z',
      is_dirty: true,
    });

    bulkPutSpy.mockClear();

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
        // User edits topic-005 AGAIN while PUT is in flight!
        await db.topics.put({
          ...topics[4],
          name: 'Assunto 5 (v2 editado em voo)',
          updated_at: '2026-12-03T10:05:00.000Z',
          is_dirty: true,
        });
        const body = JSON.parse(String(init?.body)) as { content: string };
        remoteFiles.set(path, { sha: 'sha-tax-v3', content: decodeBase64ToUtf8(body.content) });
        return new Response(JSON.stringify({ content: { sha: 'sha-tax-v3' } }), { status: 200 });
      }
      return new Response(null, { status: 500 });
    }) as typeof fetch;

    const pushRes = await syncWithGitHub(TEST_CONFIG);
    expect(pushRes.ok).toBe(true);
    // bulkPut must NOT overwrite the newer in-flight edit
    expect(bulkPutSpy).toHaveBeenCalledTimes(0);
    const preserved = await db.topics.get('topic-005');
    expect(preserved?.name).toBe('Assunto 5 (v2 editado em voo)');
    expect(preserved?.is_dirty).toBe(true);
  });

  it('protects running and paused timers in applyStudyTimerPreset without overwriting subject/exam', () => {
    const runningTimer: ActiveTimer = {
      ...DEFAULT_ACTIVE_TIMER,
      status: 'running',
      exam_id: 'exam-orig',
      subject_id: 'subj-orig',
      selected_topic_ids: ['topic-orig'],
      target_review_id: 'rev-orig',
      started_at_utc: '2026-12-31T15:00:00.000Z',
    };

    const blockedRunning = applyStudyTimerPreset(runningTimer, {
      examId: 'exam-new',
      subjectId: 'subj-new',
      topicIds: ['topic-new'],
      targetReviewId: null,
    });
    expect(blockedRunning).toEqual({ ok: false, reason: 'timer_active' });

    const pausedTimer: ActiveTimer = {
      ...runningTimer,
      status: 'paused',
      started_at_utc: null,
      paused_accumulated_ms: 120_000,
    };
    const blockedPaused = applyStudyTimerPreset(pausedTimer, {
      examId: 'exam-new',
      subjectId: 'subj-new',
    });
    expect(blockedPaused).toEqual({ ok: false, reason: 'timer_active' });

    const idleTimer: ActiveTimer = {
      ...DEFAULT_ACTIVE_TIMER,
      status: 'idle',
    };
    const applied = applyStudyTimerPreset(idleTimer, {
      examId: 'exam-new',
      subjectId: 'subj-new',
      topicIds: ['topic-1'],
      studyType: 'review',
      targetReviewId: 'rev-1',
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.next.exam_id).toBe('exam-new');
      expect(applied.next.subject_id).toBe('subj-new');
      expect(applied.next.selected_topic_ids).toEqual(['topic-1']);
      expect(applied.next.study_type).toBe('review');
      expect(applied.next.target_review_id).toBe('rev-1');
    }
  });

  it('atomically creates study session, rewinds cycle, and updates spaced reviews in createStudySessionWithReviews', async () => {
    const subj = await createSubject({
      name: 'Direito Constitucional',
      short_name: 'DCON',
      color_hex: '#10b981',
      is_archived: false,
    });
    const cycle = await createStudyCycle({
      name: 'Ciclo Principal',
      exam_id: null,
      mode: 'rounds',
      deficit_window_days: 14,
      round_started_at_utc: '2026-12-20T03:00:00.000Z',
      is_active: true,
    });

    const existingPending = await scheduleInitialReview({
      topic_id: 'topic-pending',
      origin_session_id: null,
      session_local_date: '2026-12-10',
    });
    expect(existingPending).not.toBeNull();

    const txSpy = vi.spyOn(db, 'transaction');

    const result = await createStudySessionWithReviews({
      sessionInput: {
        exam_id: null,
        subject_id: subj.id,
        study_type: 'review',
        started_at_utc: '2026-12-18T14:00:00.000Z', // earlier than cycle round_started_at_utc
        duration_seconds: 3600,
        pages_read: 12,
        notes: 'Sessão atômica com revisões',
        input_source: 'manual',
        topic_entries: [
          {
            topic_id: 'topic-pending',
            questions_correct: 9,
            questions_wrong: 1,
            questions_blank: 0,
          },
          {
            topic_id: 'topic-new',
            questions_correct: 0,
            questions_wrong: 0,
            questions_blank: 0,
          },
        ],
        questions_mode: 'by_topic',
        aggregate_questions_correct: 0,
        aggregate_questions_wrong: 0,
        aggregate_questions_blank: 0,
      },
      rewindCycleId: cycle.id,
      completePendingTopicIds: ['topic-pending'],
      scheduleNewTopicIds: ['topic-new'],
      targetReviewId: existingPending!.id,
    });

    // Executed in a single rw transaction
    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(result.completedCount).toBe(1);
    expect(result.scheduledCount).toBe(2); // 1 rescheduled next + 1 initial

    const savedSession = await db.study_sessions.get(result.session.id);
    expect(savedSession?.notes).toBe('Sessão atômica com revisões');

    const rewoundCycle = await db.study_cycles.get(cycle.id);
    expect(rewoundCycle?.round_started_at_utc).toBe('2026-12-18T14:00:00.000Z');

    const allReviews = await db.spaced_reviews.toArray();
    const completed = allReviews.filter((r) => r.status === 'completed');
    const pending = allReviews.filter((r) => r.status === 'pending' && r.deleted_at === null);
    expect(completed).toHaveLength(1);
    expect(completed[0].completed_session_id).toBe(result.session.id);
    expect(pending).toHaveLength(2);
    expect(pending.map((r) => r.topic_id).sort()).toEqual(['topic-new', 'topic-pending']);
  });

  it('clears optimisticTimer strictly when dbTimer matches the exact snapshot (shouldClearOptimisticTimer)', () => {
    const optimistic: ActiveTimer = {
      ...DEFAULT_ACTIVE_TIMER,
      id: 'current',
      subject_id: 'subj-new',
      exam_id: 'exam-new',
      selected_topic_ids: ['topic-a'],
      phase_target_ms: 45 * 60 * 1000,
    };

    // No optimistic overlay active
    expect(shouldClearOptimisticTimer(null, optimistic)).toBe(false);
    // dbTimer not hydrated yet
    expect(shouldClearOptimisticTimer(optimistic, undefined)).toBe(false);
    // dbTimer still holds stale snapshot (must NOT clear and flash old subject)
    expect(
      shouldClearOptimisticTimer(optimistic, {
        ...optimistic,
        subject_id: 'subj-old',
      }),
    ).toBe(false);
    // dbTimer holds intermediate snapshot with different target
    expect(
      shouldClearOptimisticTimer(optimistic, {
        ...optimistic,
        phase_target_ms: 50 * 60 * 1000,
      }),
    ).toBe(false);
    // Exact match -> safe to clear optimistic overlay deterministically
    expect(shouldClearOptimisticTimer(optimistic, { ...optimistic })).toBe(true);
  });

  it('clears db.sync_meta on replace backup restore so subsequent sync pulls remote topics instead of short-circuiting on stale SHA', async () => {
    const baseTs = '2026-12-01T10:00:00.000Z';
    const remoteTopic = makeTopic(1, baseTs);
    const staleSha = 'sha-tax-same-as-remote';

    // Simulate previously synced local DB with stale SHA in sync_meta
    await db.topics.put(remoteTopic);
    await db.sync_meta.put({
      path: 'data/taxonomy.json',
      sha: staleSha,
      last_synced_at: baseTs,
    });

    // User restores a backup in 'replace' mode that has empty topics[]
    const backupPayload: LocalBackupPayload = {
      schema_version: 1,
      exported_at: '2026-12-31T12:00:00.000Z',
      app: 'AprovaLog',
      data: {
        exams: [],
        subjects: [],
        topics: [],
        exam_topics: [],
        study_sessions: [],
        app_settings: {
          ...DEFAULT_APP_SETTINGS,
          updated_at: '1970-01-01T00:00:00.000Z',
        },
        study_cycles: [],
        cycle_items: [],
        spaced_reviews: [],
      },
    };

    await importLocalBackupJson(JSON.stringify(backupPayload), 'replace');

    // sync_meta MUST be cleared and local topics emptied
    expect(await db.sync_meta.count()).toBe(0);
    expect(await db.topics.count()).toBe(0);

    // Next syncWithGitHub sees the SAME remote SHA as before restore — must still pull remoteTopic
    const remoteTax: TaxonomyPayload = {
      schema_version: 1,
      exams: [],
      subjects: [],
      topics: [{ ...remoteTopic, is_dirty: undefined } as Topic],
      exam_topics: [],
    };
    const remoteFiles = new Map<string, { sha: string; content: string }>([
      ['data/taxonomy.json', { sha: staleSha, content: JSON.stringify(remoteTax) }],
    ]);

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
        remoteFiles.set(path, { sha: `sha-put-${path}`, content: decodeBase64ToUtf8(body.content) });
        return new Response(JSON.stringify({ content: { sha: `sha-put-${path}` } }), {
          status: 200,
        });
      }
      return new Response(null, { status: 500 });
    }) as typeof fetch;

    const res = await syncWithGitHub(TEST_CONFIG);
    expect(res.ok).toBe(true);
    expect(res.pulledCount).toBe(1);
    expect(await db.topics.count()).toBe(1);
    expect((await db.topics.get(remoteTopic.id))?.name).toBe(remoteTopic.name);
    expect((await db.sync_meta.get('data/taxonomy.json'))?.sha).toBe(staleSha);
  });
});
