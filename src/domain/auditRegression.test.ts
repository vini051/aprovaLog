import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import {
  applySessionReviewActions,
  createStudySession,
  createSubject,
  createTopic,
  ensureInitialRecords,
} from '../db/repositories';
import { buildTopicTree } from '../components/TopicTreeSelector';
import {
  computeTemporalEvolution,
  computeTopicHeatmap,
  type HeatmapTopicNode,
} from './analyticsEngine';
import { evaluateStudyCycle } from './cycleEngine';
import { computeDailyHoursSeries, computeDashboardKpis } from './dashboard';
import { deepEqual, mergeCollectionsLww } from './mergeLww';
import {
  formatClockMs,
  formatDurationCompact,
  formatHoursDecimal,
  sanitizeDurationSeconds,
} from './metrics';
import { addDaysToDateKey, diffDateKeysInDays } from './reviewEngine';
import { calculateStreak, parseLocalDateTimeInput, toLocalDateKey } from './streak';
import { parseSyllabusText } from './syllabusParser';
import { decodeBase64ToUtf8, encodeUtf8ToBase64 } from '../services/base64';
import { createWakeLockController } from '../workers/wakeLock';
import {
  DEFAULT_APP_SETTINGS,
  normalizeAppSettings,
  type CycleItem,
  type StudyCycle,
  type StudySession,
  type Subject,
  type Topic,
} from '../types/domain';

function makeSubject(id: string, name = 'Direito Constitucional'): Subject {
  return {
    id,
    name,
    short_name: 'DC',
    color_hex: '#10b981',
    is_archived: false,
    updated_at: '2026-05-01T10:00:00.000Z',
    deleted_at: null,
  };
}

function makeTopic(
  id: string,
  subjectId: string,
  name: string,
  parentTopicId: string | null = null,
  sortOrder = 0,
): Topic {
  return {
    id,
    subject_id: subjectId,
    parent_topic_id: parentTopicId,
    name,
    sort_order: sortOrder,
    updated_at: '2026-05-01T10:00:00.000Z',
    deleted_at: null,
  };
}

function makeSession(overrides: Partial<StudySession>): StudySession {
  return {
    id: crypto.randomUUID(),
    exam_id: null,
    subject_id: 'subj-1',
    study_type: 'questions',
    started_at_utc: '2026-05-10T15:00:00.000Z',
    duration_seconds: 3600,
    pages_read: null,
    notes: '',
    input_source: 'manual',
    topic_entries: [],
    questions_mode: 'by_topic',
    aggregate_questions_correct: 0,
    aggregate_questions_wrong: 0,
    aggregate_questions_blank: 0,
    updated_at: '2026-05-10T15:00:00.000Z',
    deleted_at: null,
    ...overrides,
  };
}

describe('Audit Regression — Timezone (UTC-3 / Local Calendar Consistency)', () => {
  it('parses YYYY-MM-DD and YYYY-MM-DDTHH:mm strictly in local time (never UTC midnight shift)', () => {
    const dateOnly = parseLocalDateTimeInput('2026-05-10');
    expect(dateOnly).not.toBeNull();
    expect(toLocalDateKey(dateOnly!)).toBe('2026-05-10');
    expect(dateOnly!.getHours()).toBe(0);
    expect(dateOnly!.getMinutes()).toBe(0);

    const lateNight = parseLocalDateTimeInput('2026-05-10T23:30');
    expect(lateNight).not.toBeNull();
    expect(toLocalDateKey(lateNight!)).toBe('2026-05-10');
    expect(lateNight!.getHours()).toBe(23);
    expect(lateNight!.getMinutes()).toBe(30);

    expect(parseLocalDateTimeInput('invalid-date')).toBeNull();
    expect(parseLocalDateTimeInput('2026-02-31')).toBeNull();
  });

  it('keeps 23:30 local session (02:30 UTC next day in UTC-3) on the correct local day for Streak, KPIs, Daily Chart, Evolution and Spaced Reviews', async () => {
    // Local 2026-05-10 23:30:00 — under TZ=America/Sao_Paulo (UTC-3), toISOString() is 2026-05-11T02:30:00.000Z
    const lateNightMay10Local = new Date(2026, 4, 10, 23, 30, 0);
    const refMay10Local = new Date(2026, 4, 10, 23, 45, 0);
    const prevDayMay9Local = new Date(2026, 4, 9, 23, 15, 0);

    expect(toLocalDateKey(lateNightMay10Local)).toBe('2026-05-10');

    // When runner TZ is UTC-3 (e.g. TZ=America/Sao_Paulo), explicitly assert ISO crosses UTC midnight
    if (lateNightMay10Local.getTimezoneOffset() === 180) {
      expect(lateNightMay10Local.toISOString()).toBe('2026-05-11T02:30:00.000Z');
      // Parsing explicit -03:00 offset must stay May 10 locally
      expect(toLocalDateKey(new Date('2026-05-10T23:30:00-03:00'))).toBe('2026-05-10');
      // Month-end boundary 2026-04-30 23:30 BRT (= 2026-05-01T02:30Z) must stay April locally
      expect(toLocalDateKey(new Date('2026-04-30T23:30:00-03:00'))).toBe('2026-04-30');
    }

    const sessions = [
      makeSession({
        id: 's-may-9',
        started_at_utc: prevDayMay9Local.toISOString(),
        duration_seconds: 1800,
      }),
      makeSession({
        id: 's-may-10',
        started_at_utc: lateNightMay10Local.toISOString(),
        duration_seconds: 3600,
        topic_entries: [
          { topic_id: 't-1', questions_correct: 8, questions_wrong: 2, questions_blank: 0 },
        ],
      }),
    ];

    // Streak on May 10 must include May 10 (studiedToday = true, streak = 2)
    const streak = calculateStreak(sessions, refMay10Local);
    expect(streak.studiedToday).toBe(true);
    expect(streak.currentStreak).toBe(2);

    // Dashboard KPIs on May 10 must credit 3600s to todaySeconds
    const kpis = computeDashboardKpis(sessions, DEFAULT_APP_SETTINGS, 7, refMay10Local);
    expect(kpis.todaySeconds).toBe(3600);
    expect(kpis.monthSeconds).toBe(5400);

    // Daily chart must place 1.0h on 2026-05-10
    const daily = computeDailyHoursSeries(sessions, 7, refMay10Local);
    const may10Point = daily.find((p) => p.dateKey === '2026-05-10');
    expect(may10Point).toBeDefined();
    expect(may10Point!.seconds).toBe(3600);

    // Temporal monthly evolution at month-end 23:30 local stays in April
    const aprilEndLateNight = new Date(2026, 3, 30, 23, 30, 0);
    const evolution = computeTemporalEvolution(
      [
        makeSession({
          started_at_utc: aprilEndLateNight.toISOString(),
          duration_seconds: 3600,
        }),
      ],
      {
        granularity: 'monthly',
        examId: 'all',
        subjectId: 'all',
        periodsCount: 3,
        referenceDate: new Date(2026, 4, 15, 12, 0, 0),
      },
    );
    const aprilBucket = evolution.find((p) => p.periodKey === '2026-04');
    const mayBucket = evolution.find((p) => p.periodKey === '2026-05');
    expect(aprilBucket?.hours_studied).toBe(1);
    expect(mayBucket?.hours_studied).toBe(0);

    // Spaced review initial scheduling from a 23:30 local session schedules +1 day locally (2026-05-11, not 2026-05-12)
    await db.spaced_reviews.clear();
    await db.study_sessions.clear();
    await db.topics.clear();
    await db.subjects.clear();
    await ensureInitialRecords();

    const subj = await createSubject({
      name: 'Português',
      short_name: 'PT',
      color_hex: '#3b82f6',
      is_archived: false,
    });
    const topic = await createTopic({
      subject_id: subj.id,
      parent_topic_id: null,
      name: 'Crase',
    });
    const createdSession = await createStudySession({
      exam_id: null,
      subject_id: subj.id,
      study_type: 'theory_pdf',
      started_at_utc: lateNightMay10Local.toISOString(),
      duration_seconds: 1800,
      pages_read: 10,
      notes: '',
      input_source: 'manual',
      topic_entries: [
        { topic_id: topic.id, questions_correct: 0, questions_wrong: 0, questions_blank: 0 },
      ],
      questions_mode: 'by_topic',
      aggregate_questions_correct: 0,
      aggregate_questions_wrong: 0,
      aggregate_questions_blank: 0,
    });

    const settings = normalizeAppSettings(DEFAULT_APP_SETTINGS);
    const actions = await applySessionReviewActions({
      session: createdSession,
      settings,
      completePendingTopicIds: [],
      scheduleNewTopicIds: [topic.id],
    });
    expect(actions.scheduledCount).toBe(1);

    const pending = await db.spaced_reviews
      .filter((r) => r.deleted_at === null && r.topic_id === topic.id && r.status === 'pending')
      .toArray();
    expect(pending).toHaveLength(1);
    expect(pending[0].scheduled_for_date).toBe('2026-05-11');
  });
});

describe('Audit Regression — Base64 UTF-8 Large Payloads (>100 KB) & Strict Validation', () => {
  it('encodes and decodes a >140 KB UTF-8 JSON payload with accents, symbols and emojis without call stack overflow', () => {
    const unit =
      '{"assunto":"Direito Administrativo — Licitações, Contratos & Improbidade (Lei nº 14.133/2021) ✅📚🔥 çãõáéíóúÁÉÍÓÚ"},';
    const bigPayload = `[${unit.repeat(1300)}{"fim":"ok"}]`;
    const byteLength = new TextEncoder().encode(bigPayload).length;
    expect(byteLength).toBeGreaterThan(120_000);

    const encoded = encodeUtf8ToBase64(bigPayload);
    expect(encoded.length).toBeGreaterThan(160_000);

    // Simulate GitHub API 60-char line wrapping
    const wrapped = encoded.replace(/(.{60})/g, '$1\n');
    const decoded = decodeBase64ToUtf8(wrapped);
    expect(decoded).toBe(bigPayload);
  });

  it('rejects malformed Base64 with mid-stream or excessive padding', () => {
    expect(() => decodeBase64ToUtf8('AA==AA==')).toThrow();
    expect(() => decodeBase64ToUtf8('AA=A')).toThrow();
    expect(() => decodeBase64ToUtf8('====')).toThrow();
    expect(() => decodeBase64ToUtf8('ABC')).toThrow();
  });
});

describe('Audit Regression — Soft-Deletes, Cyclic Topics, Anti-Duplicity & NaN Safety', () => {
  beforeEach(async () => {
    await Promise.all([
      db.subjects.clear(),
      db.topics.clear(),
      db.study_sessions.clear(),
      db.spaced_reviews.clear(),
      db.app_settings.clear(),
    ]);
    await ensureInitialRecords();
  });

  it('handles cyclic parent_topic_id graphs safely without infinite recursion in TopicHeatmap and TopicTreeSelector', () => {
    const subj = makeSubject('s1', 'Direito Penal');
    const topicA = makeTopic('tA', 's1', 'Parte Geral', 'tB', 0);
    const topicB = makeTopic('tB', 's1', 'Teoria do Crime', 'tA', 1);
    const topicSelf = makeTopic('tSelf', 's1', 'Auto-referência', 'tSelf', 2);
    const validRoot = makeTopic('tRoot', 's1', 'Crimes contra a Pessoa', null, 3);
    const validChild = makeTopic('tChild', 's1', 'Homicídio', 'tRoot', 4);
    const deletedTopic: Topic = {
      ...makeTopic('tDel', 's1', 'Excluído', null, 5),
      deleted_at: '2026-05-05T10:00:00.000Z',
    };

    const allTopics = [topicA, topicB, topicSelf, validRoot, validChild, deletedTopic];
    const sessions = [
      makeSession({
        subject_id: 's1',
        duration_seconds: 1800,
        topic_entries: [
          { topic_id: 'tA', questions_correct: 7, questions_wrong: 3, questions_blank: 0 },
          { topic_id: 'tChild', questions_correct: 9, questions_wrong: 1, questions_blank: 0 },
        ],
      }),
    ];

    const heatmap = computeTopicHeatmap([subj], allTopics, [], sessions, {
      examId: 'all',
      subjectId: 'all',
      minQuestions: 0,
      sortBy: 'worst_accuracy',
      scoringView: 'gross',
      referenceDate: new Date(2026, 4, 12, 12, 0, 0),
    });

    expect(heatmap).toHaveLength(1);
    // Deleted topic excluded; valid + cyclic topics recovered without crash or infinite loop
    const collectIds = (nodes: readonly HeatmapTopicNode[]): string[] =>
      nodes.flatMap((n) => [n.topic.id, ...collectIds(n.children)]);
    const heatmapIds = collectIds(heatmap[0].nodes);
    expect(heatmapIds).toContain('tRoot');
    expect(heatmapIds).toContain('tChild');
    expect(heatmapIds).toContain('tA');
    expect(heatmapIds).toContain('tSelf');
    expect(heatmapIds).not.toContain('tDel');
    // No duplicate visits
    expect(new Set(heatmapIds).size).toBe(heatmapIds.length);

    // TopicTreeSelector buildTopicTree also terminates safely on cycles
    const tree = buildTopicTree([topicA, topicB, topicSelf, validRoot, validChild]);
    const treeIds: string[] = [];
    const walk = (nodes: typeof tree) => {
      for (const node of nodes) {
        treeIds.push(node.topic.id);
        walk(node.children);
      }
    };
    walk(tree);
    expect(treeIds).toContain('tRoot');
    expect(treeIds).toContain('tChild');
    expect(treeIds).toContain('tA');
    expect(treeIds).toContain('tSelf');
    expect(new Set(treeIds).size).toBe(treeIds.length);
  });

  it('guards evaluateStudyCycle against zero/NaN target_minutes, NaN duration_seconds and deleted subjects', () => {
    const subjActive = makeSubject('s-active', 'Constitucional');
    const subjDeleted: Subject = {
      ...makeSubject('s-deleted', 'Removida'),
      deleted_at: '2026-05-05T00:00:00.000Z',
    };

    const cycle: StudyCycle = {
      id: 'c1',
      exam_id: null,
      name: 'Ciclo Teste',
      mode: 'rounds',
      deficit_window_days: Number.NaN,
      current_round: 1,
      round_started_at_utc: '2026-05-01T00:00:00.000Z',
      is_active: true,
      updated_at: '2026-05-01T00:00:00.000Z',
      deleted_at: null,
    };

    const items: CycleItem[] = [
      {
        id: 'i1',
        cycle_id: 'c1',
        subject_id: 's-active',
        sort_order: 0,
        target_minutes: 0,
        updated_at: '2026-05-01T00:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'i2',
        cycle_id: 'c1',
        subject_id: 's-deleted',
        sort_order: 1,
        target_minutes: 60,
        updated_at: '2026-05-01T00:00:00.000Z',
        deleted_at: null,
      },
    ];

    const sessions = [
      makeSession({
        subject_id: 's-active',
        duration_seconds: Number.NaN,
      }),
    ];

    const evaluation = evaluateStudyCycle(
      cycle,
      items,
      sessions,
      [subjActive, subjDeleted],
      new Date(2026, 4, 10, 12, 0, 0),
    );

    expect(evaluation.items).toHaveLength(1); // deleted subject filtered out
    expect(evaluation.totalTargetMinutes).toBe(0);
    expect(evaluation.isRoundCompleted).toBe(false);
    expect(evaluation.suggestedNext).toBeNull();
    expect(Number.isNaN(evaluation.roundOverallProgressPct)).toBe(false);
    expect(Number.isNaN(evaluation.items[0].progressPct)).toBe(false);
    expect(Number.isNaN(evaluation.items[0].targetPct)).toBe(false);
  });

  it('deduplicates pre-existing duplicate pending reviews on completion and keeps strictly 1 pending review per topic', async () => {
    const subj = await createSubject({
      name: 'Direito Civil',
      short_name: 'DCIV',
      color_hex: '#f59e0b',
      is_archived: false,
    });
    const topic = await createTopic({
      subject_id: subj.id,
      parent_topic_id: null,
      name: 'Obrigações',
    });

    // Simulate two duplicate pending reviews arriving from two offline devices
    await db.spaced_reviews.bulkPut([
      {
        id: 'rev-older',
        topic_id: topic.id,
        origin_session_id: null,
        scheduled_for_date: '2026-05-08',
        interval_days: 7,
        step_index: 1,
        status: 'pending',
        completed_session_id: null,
        completed_at_utc: null,
        last_accuracy_pct: null,
        updated_at: '2026-05-01T10:00:00.000Z',
        deleted_at: null,
        is_dirty: false,
      },
      {
        id: 'rev-targeted',
        topic_id: topic.id,
        origin_session_id: null,
        scheduled_for_date: '2026-05-10',
        interval_days: 15,
        step_index: 2,
        status: 'pending',
        completed_session_id: null,
        completed_at_utc: null,
        last_accuracy_pct: null,
        updated_at: '2026-05-02T10:00:00.000Z',
        deleted_at: null,
        is_dirty: false,
      },
    ]);

    const session = await createStudySession({
      exam_id: null,
      subject_id: subj.id,
      study_type: 'review',
      started_at_utc: new Date(2026, 4, 10, 14, 0, 0).toISOString(),
      duration_seconds: 1800,
      pages_read: null,
      notes: '',
      input_source: 'manual',
      topic_entries: [
        { topic_id: topic.id, questions_correct: 8, questions_wrong: 2, questions_blank: 0 },
      ],
      questions_mode: 'by_topic',
      aggregate_questions_correct: 0,
      aggregate_questions_wrong: 0,
      aggregate_questions_blank: 0,
    });

    const settings = normalizeAppSettings(DEFAULT_APP_SETTINGS);
    const result = await applySessionReviewActions({
      session,
      settings,
      completePendingTopicIds: [topic.id],
      scheduleNewTopicIds: [topic.id],
      targetReviewId: 'rev-targeted',
    });

    expect(result.completedCount).toBe(1);
    expect(result.scheduledCount).toBe(1);

    const allTopicReviews = await db.spaced_reviews
      .filter((r) => r.topic_id === topic.id)
      .toArray();
    const activePending = allTopicReviews.filter(
      (r) => r.deleted_at === null && r.status === 'pending',
    );
    const completed = allTopicReviews.filter(
      (r) => r.deleted_at === null && r.status === 'completed',
    );
    const softDeletedDup = allTopicReviews.find((r) => r.id === 'rev-older');

    expect(activePending).toHaveLength(1);
    expect(completed).toHaveLength(1);
    expect(completed[0].id).toBe('rev-targeted');
    expect(completed[0].completed_session_id).toBe(session.id);
    expect(softDeletedDup?.deleted_at).not.toBeNull();
    expect(softDeletedDup?.is_dirty).toBe(true);
    // Next interval from step_index=2 (80% -> medium tier -> step_index=3 -> 30d)
    expect(activePending[0].step_index).toBe(3);
    expect(activePending[0].interval_days).toBe(30);
  });

  it('sanitizes NaN/negative durations and malformed date diffs, and compares objects order-independently in LWW merge', () => {
    expect(sanitizeDurationSeconds(Number.NaN)).toBe(0);
    expect(sanitizeDurationSeconds(-500)).toBe(0);
    expect(sanitizeDurationSeconds(Infinity)).toBe(0);
    expect(formatDurationCompact(Number.NaN)).toBe('0s');
    expect(formatHoursDecimal(-100)).toBe('0,0h');
    expect(formatClockMs(Number.NaN)).toBe('00:00');
    expect(addDaysToDateKey('2026-05-10', Number.NaN)).toBe('2026-05-10');
    expect(diffDateKeysInDays('invalid', '2026-05-10')).toBe(0);

    expect(deepEqual({ a: 1, b: { x: 2, y: 3 } }, { b: { y: 3, x: 2 }, a: 1 })).toBe(true);

    // Identical subject with different JSON key order must NOT trigger unnecessary needsPush
    const localSubj = makeSubject('s-order');
    const remoteReordered = {
      deleted_at: null,
      updated_at: localSubj.updated_at,
      is_archived: false,
      color_hex: localSubj.color_hex,
      short_name: localSubj.short_name,
      name: localSubj.name,
      id: localSubj.id,
    } as Subject;

    const merged = mergeCollectionsLww([localSubj], [remoteReordered]);
    expect(merged.needsPush).toBe(false);
    expect(merged.remoteChangedCount).toBe(0);
  });
});

describe('Audit Regression — Syllabus Parser Edge Cases', () => {
  it('preserves skipped-level siblings, subject base-indent, mixed TAB+spaces, non-code numeric prefixes and large pastes', () => {
    const existingSubj = makeSubject('subj-da', 'Direito Administrativo');

    // 1. Skipped-level hierarchy (0 -> 2, followed by sibling at 2)
    const skipped = parseSyllabusText(
      ['1 Atos Administrativos', '    Requisitos', '    Atributos', '  Extinção'].join('\n'),
      {
        mode: 'indented',
        targetSubjectId: existingSubj.id,
        existingSubjects: [existingSubj],
        existingTopics: [],
      },
    );
    expect(skipped.subjects).toHaveLength(1);
    const root = skipped.subjects[0].topics[0];
    expect(root.name).toBe('Atos Administrativos');
    // Requisitos and Atributos were at indent 4 (same level) -> both are siblings under Atos Administrativos!
    expect(root.children.map((c) => c.name)).toEqual(['Requisitos', 'Atributos', 'Extinção']);
    expect(root.children[0].children).toHaveLength(0);

    // 2. Auto-detected subject header with root topics at indent 0 and child at indent 2
    const autoSubj = parseSyllabusText(
      [
        'DIREITO CONSTITUCIONAL:',
        '1 Princípios Fundamentais',
        '  1.1 Fundamentos',
        '2 Direitos',
      ].join('\n'),
      {
        mode: 'indented',
        targetSubjectId: null,
        existingSubjects: [],
        existingTopics: [],
      },
    );
    expect(autoSubj.subjects).toHaveLength(1);
    expect(autoSubj.subjects[0].name).toBe('DIREITO CONSTITUCIONAL');
    expect(autoSubj.subjects[0].topics).toHaveLength(2);
    expect(autoSubj.subjects[0].topics[0].children).toHaveLength(1);
    expect(autoSubj.subjects[0].topics[0].children[0].name).toBe('Fundamentos');

    // 3. Mixed TAB + spaces indentation and non-code numeric prefixes must NOT be split into fake syllabusCode
    const nonCode = parseSyllabusText(
      ['2ª Fase OAB', '\t100% Foco em Questões', '  1.2.3 Licitações'].join('\n'),
      {
        mode: 'indented',
        targetSubjectId: existingSubj.id,
        existingSubjects: [existingSubj],
        existingTopics: [],
      },
    );
    expect(nonCode.subjects[0].topics).toHaveLength(1);
    expect(nonCode.subjects[0].topics[0].syllabusCode).toBeNull();
    expect(nonCode.subjects[0].topics[0].name).toBe('2ª Fase OAB');
    expect(nonCode.subjects[0].topics[0].children[0].syllabusCode).toBeNull();
    expect(nonCode.subjects[0].topics[0].children[0].name).toBe('100% Foco em Questões');
    expect(nonCode.subjects[0].topics[0].children[1].syllabusCode).toBe('1.2.3');
    expect(nonCode.subjects[0].topics[0].children[1].name).toBe('Licitações');

    // 4. Large paste (1,200 lines) parses cleanly without stack or perf issues
    const lines = Array.from({ length: 1200 }, (_, i) =>
      i % 4 === 0 ? `${i / 4 + 1} Tópico ${i}` : `  ${Math.floor(i / 4) + 1}.${i % 4} Sub ${i}`,
    );
    const large = parseSyllabusText(lines.join('\n'), {
      mode: 'indented',
      targetSubjectId: existingSubj.id,
      existingSubjects: [existingSubj],
      existingTopics: [],
    });
    expect(large.subjects).toHaveLength(1);
    expect(large.subjects[0].topics).toHaveLength(300);
    expect(large.subjects[0].topics[0].children).toHaveLength(3);
  });
});

describe('Audit Regression — Wake Lock Race Condition', () => {
  it('immediately releases a late-resolving WakeLockSentinel if release() was called while acquire() was in flight', async () => {
    const sentinelRelease = vi.fn(async () => undefined);
    let resolveRequest!: (sentinel: {
      released: boolean;
      release: () => Promise<void>;
      addEventListener: () => void;
    }) => void;

    const requestMock = vi.fn(
      () =>
        new Promise<{
          released: boolean;
          release: () => Promise<void>;
          addEventListener: () => void;
        }>((resolve) => {
          resolveRequest = resolve;
        }),
    );

    vi.stubGlobal('navigator', {
      wakeLock: { request: requestMock },
    });

    try {
      const controller = createWakeLockController();
      expect(controller.isSupported).toBe(true);
      const acquirePromise = controller.acquire();
      // User pauses/stops timer BEFORE navigator.wakeLock.request resolves
      await controller.release();

      // Now the browser resolves the earlier wakeLock.request
      resolveRequest({
        released: false,
        release: sentinelRelease,
        addEventListener: () => undefined,
      });

      const acquired = await acquirePromise;
      expect(acquired).toBe(false);
      expect(sentinelRelease).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
