import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/db';
import {
  addCycleItem,
  createStudyCycle,
  createStudySession,
  createSubject,
  updateStudyCycle,
} from '../db/repositories';
import { evaluateStudyCycle } from './cycleEngine';
import {
  detectSessionBeforeActiveRound,
  resolveDefaultManualSessionExamId,
  resolveDefaultManualSessionSubjectId,
} from './sessionDefaults';
import {
  formatLocalDateTimeBr,
  getStartOfLocalDayIsoUtc,
  parseLocalDateTimeInput,
  toLocalDateTimeInputValue,
} from './streak';
import type { CycleItem, Exam, StudyCycle, StudySession, Subject } from '../types/domain';

function makeSubject(id: string, name: string, colorHex = '#10b981'): Subject {
  return {
    id,
    name,
    short_name: name.slice(0, 4).toUpperCase(),
    color_hex: colorHex,
    is_archived: false,
    updated_at: '2026-12-01T00:00:00.000Z',
    deleted_at: null,
  };
}

function makeExam(id: string, name: string, isActive: boolean, deletedAt: string | null = null): Exam {
  return {
    id,
    name,
    board: 'CEBRASPE',
    scoring_mode: 'net_penalty',
    exam_date: null,
    is_active: isActive,
    updated_at: '2026-12-01T00:00:00.000Z',
    deleted_at: deletedAt,
  };
}

function makeSession(overrides: Partial<StudySession>): StudySession {
  return {
    id: crypto.randomUUID(),
    exam_id: null,
    subject_id: 'subj-x',
    study_type: 'theory_pdf',
    started_at_utc: '2026-12-20T14:00:00.000Z',
    duration_seconds: 3600,
    pages_read: null,
    notes: '',
    input_source: 'manual',
    topic_entries: [],
    questions_mode: 'aggregate',
    aggregate_questions_correct: 0,
    aggregate_questions_wrong: 0,
    aggregate_questions_blank: 0,
    updated_at: '2026-12-20T15:00:00.000Z',
    deleted_at: null,
    ...overrides,
  };
}

describe('cycleEngine — Repeated Subjects (FIFO Rounds + Consolidated Deficit)', () => {
  const subjects: Subject[] = [
    makeSubject('subj-x', 'Direito Tributário', '#10b981'),
    makeSubject('subj-y', 'Contabilidade Geral', '#0ea5e9'),
    makeSubject('subj-z', 'Auditoria', '#f59e0b'),
  ];

  it('distributes studied minutes in FIFO cascade across repeated blocks in Rounds mode (110m -> 90/90m + 20/90m)', () => {
    const cycle: StudyCycle = {
      id: 'c-fifo',
      exam_id: null,
      name: 'Ciclo Fiscal',
      mode: 'rounds',
      deficit_window_days: 14,
      current_round: 1,
      round_started_at_utc: '2026-12-19T03:00:00.000Z',
      is_active: true,
      updated_at: '2026-12-19T03:00:00.000Z',
      deleted_at: null,
    };

    // Subject X appears at block #1 (sort_order 0, 90m) and block #3 (sort_order 2, 90m)
    const items: CycleItem[] = [
      {
        id: 'b-x1',
        cycle_id: 'c-fifo',
        subject_id: 'subj-x',
        sort_order: 0,
        target_minutes: 90,
        updated_at: '2026-12-19T03:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'b-y1',
        cycle_id: 'c-fifo',
        subject_id: 'subj-y',
        sort_order: 1,
        target_minutes: 90,
        updated_at: '2026-12-19T03:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'b-x2',
        cycle_id: 'c-fifo',
        subject_id: 'subj-x',
        sort_order: 2,
        target_minutes: 90,
        updated_at: '2026-12-19T03:00:00.000Z',
        deleted_at: null,
      },
    ];

    // User studied 110m of Subject X (6600s) and 90m of Subject Y (5400s)
    const sessions: StudySession[] = [
      makeSession({
        subject_id: 'subj-x',
        started_at_utc: '2026-12-20T12:00:00.000Z',
        duration_seconds: 110 * 60,
      }),
      makeSession({
        subject_id: 'subj-y',
        started_at_utc: '2026-12-21T12:00:00.000Z',
        duration_seconds: 90 * 60,
      }),
    ];

    const res = evaluateStudyCycle(cycle, items, sessions, subjects);

    // Block 1 of X: 90/90m (100%, remaining 0)
    expect(res.items[0].item.id).toBe('b-x1');
    expect(res.items[0].roundStudiedMinutes).toBeCloseTo(90, 5);
    expect(res.items[0].remainingMinutes).toBe(0);
    expect(res.items[0].progressPct).toBe(100);

    // Block of Y: 90/90m (100%)
    expect(res.items[1].roundStudiedMinutes).toBeCloseTo(90, 5);
    expect(res.items[1].remainingMinutes).toBe(0);

    // Block 2 of X: ONLY overflow 20/90m (remaining 70m, never double-credited with 110m!)
    expect(res.items[2].item.id).toBe('b-x2');
    expect(res.items[2].roundStudiedMinutes).toBeCloseTo(20, 5);
    expect(res.items[2].remainingMinutes).toBeCloseTo(70, 5);
    expect(res.items[2].progressPct).toBeCloseTo((20 / 90) * 100, 5);

    expect(res.totalTargetMinutes).toBe(270);
    expect(res.totalRoundStudiedCappedMinutes).toBeCloseTo(200, 5);
    expect(res.isRoundCompleted).toBe(false);
    expect(res.suggestedNext?.item.id).toBe('b-x2');
  });

  it('consolidates repeated blocks by subject_id in Deficit mode (90m + 90m in 630m = 180m -> 28.6%)', () => {
    const cycle: StudyCycle = {
      id: 'c-def',
      exam_id: null,
      name: 'Ciclo Déficit',
      mode: 'deficit',
      deficit_window_days: 14,
      current_round: 1,
      round_started_at_utc: '2026-12-01T00:00:00.000Z',
      is_active: true,
      updated_at: '2026-12-01T00:00:00.000Z',
      deleted_at: null,
    };

    // Total = 90 + 90 + 270 + 180 = 630m -> X = 180/630 (28.5714%), Y = 270/630 (42.8571%), Z = 180/630 (28.5714%)
    const items: CycleItem[] = [
      { id: 'd-x1', cycle_id: 'c-def', subject_id: 'subj-x', sort_order: 0, target_minutes: 90, updated_at: '2026-12-01T00:00:00.000Z', deleted_at: null },
      { id: 'd-y1', cycle_id: 'c-def', subject_id: 'subj-y', sort_order: 1, target_minutes: 270, updated_at: '2026-12-01T00:00:00.000Z', deleted_at: null },
      { id: 'd-x2', cycle_id: 'c-def', subject_id: 'subj-x', sort_order: 2, target_minutes: 90, updated_at: '2026-12-01T00:00:00.000Z', deleted_at: null },
      { id: 'd-z1', cycle_id: 'c-def', subject_id: 'subj-z', sort_order: 3, target_minutes: 180, updated_at: '2026-12-01T00:00:00.000Z', deleted_at: null },
    ];

    const refDate = new Date('2026-12-29T12:00:00.000Z');
    // Studied in window: X = 20m (20%), Y = 50m (50%), Z = 30m (30%) -> Total = 100m
    // Without consolidation X would look like 14.3% target vs 20% actual (false surplus!).
    // WITH consolidation X has 28.57% target vs 20% actual => +8.57% deficit (highest deficit!).
    const sessions: StudySession[] = [
      makeSession({ subject_id: 'subj-x', started_at_utc: '2026-12-25T10:00:00.000Z', duration_seconds: 20 * 60 }),
      makeSession({ subject_id: 'subj-y', started_at_utc: '2026-12-26T10:00:00.000Z', duration_seconds: 50 * 60 }),
      makeSession({ subject_id: 'subj-z', started_at_utc: '2026-12-27T10:00:00.000Z', duration_seconds: 30 * 60 }),
    ];

    const res = evaluateStudyCycle(cycle, items, sessions, subjects, refDate);

    // 4 individual blocks remain intact in items, while deficitSubjects consolidates to 3 unique subjects
    expect(res.items).toHaveLength(4);
    expect(res.deficitSubjects).toHaveLength(3);

    const xRow = res.deficitSubjects.find((d) => d.subjectId === 'subj-x')!;
    expect(xRow.blockCount).toBe(2);
    expect(xRow.totalTargetMinutes).toBe(180);
    expect(xRow.targetPct).toBeCloseTo((180 / 630) * 100, 5); // 28.5714... -> 28,6%
    expect(xRow.actualPct).toBeCloseTo(20, 5);
    expect(xRow.deficitPct).toBeCloseTo((180 / 630) * 100 - 20, 5); // +8.57% deficit

    expect(res.suggestedDeficitSubject?.subjectId).toBe('subj-x');
    expect(res.suggestedNext?.item.subject_id).toBe('subj-x');
    expect(res.suggestedReason).toContain('28,6%');
  });
});

describe('Editable Round Cutoff Date & Retroactive Session Inclusion (19/12)', () => {
  beforeEach(async () => {
    await Promise.all([
      db.study_cycles.clear(),
      db.cycle_items.clear(),
      db.study_sessions.clear(),
      db.subjects.clear(),
    ]);
  });

  it('converts local 00:00:00 to UTC ISO and recalculates round progress after rewinding cutoff to include 19/12 retroactive session', async () => {
    // 1. Local 00:00:00 conversion
    const refAfternoon = new Date(2026, 11, 29, 15, 45, 0);
    const localMidnightUtc = getStartOfLocalDayIsoUtc(refAfternoon);
    const backToInput = toLocalDateTimeInputValue(localMidnightUtc);
    expect(backToInput).toBe('2026-12-29T00:00');
    expect(formatLocalDateTimeBr(localMidnightUtc)).toBe('29/12/2026 00:00');
    if (refAfternoon.getTimezoneOffset() === 180) {
      expect(localMidnightUtc).toBe('2026-12-29T03:00:00.000Z');
    }

    // 2. Create subject & cycle starting 2026-12-29 00:00 local
    const subj = await createSubject({
      name: 'Direito Constitucional',
      short_name: 'DCON',
      color_hex: '#10b981',
      is_archived: false,
    });
    const cycle = await createStudyCycle({
      exam_id: null,
      name: 'Ciclo Retomado',
      mode: 'rounds',
      deficit_window_days: 14,
      round_started_at_utc: localMidnightUtc,
      is_active: true,
    });
    const item = await addCycleItem({
      cycle_id: cycle.id,
      subject_id: subj.id,
      target_minutes: 90,
    });

    // 3. Retroactive session on 19/12/2026 10:00 local
    const dec19Local = parseLocalDateTimeInput('2026-12-19T10:00')!;
    const dec19Utc = dec19Local.toISOString();

    // Detection warns that 19/12 precedes 29/12 round cutoff
    const conflict = detectSessionBeforeActiveRound({
      cycles: [cycle],
      cycleItems: [item],
      subjectId: subj.id,
      examId: null,
      sessionStartedAtUtc: dec19Utc,
    });
    expect(conflict?.cycle.id).toBe(cycle.id);

    // 4. Saving with { rewindCycleId } updates both session and cycle.round_started_at_utc transactionally
    const session = await createStudySession(
      {
        exam_id: null,
        subject_id: subj.id,
        study_type: 'theory_pdf',
        started_at_utc: dec19Utc,
        duration_seconds: 60 * 60, // 60m
        pages_read: 15,
        notes: 'Sessão retroativa de 19/12',
        input_source: 'manual',
        topic_entries: [],
        questions_mode: 'aggregate',
        aggregate_questions_correct: 0,
        aggregate_questions_wrong: 0,
        aggregate_questions_blank: 0,
      },
      { rewindCycleId: cycle.id },
    );

    const updatedCycle = (await db.study_cycles.get(cycle.id))!;
    expect(updatedCycle.round_started_at_utc).toBe(dec19Utc);
    expect(updatedCycle.is_dirty).toBe(true);

    // 5. Cycle evaluation now credits the 60m from 19/12 into Round 1 (60/90m, 30m remaining)
    const evaluated = evaluateStudyCycle(updatedCycle, [item], [session], [subj]);
    expect(evaluated.items[0].roundStudiedMinutes).toBeCloseTo(60, 5);
    expect(evaluated.items[0].remainingMinutes).toBeCloseTo(30, 5);

    // 6. Manual edit of round_started_at_utc via updateStudyCycle to 19/12 00:00 local also works
    const dec19MidnightUtc = parseLocalDateTimeInput('2026-12-19T00:00')!.toISOString();
    const editedCycle = await updateStudyCycle(cycle.id, {
      round_started_at_utc: dec19MidnightUtc,
    });
    expect(editedCycle?.round_started_at_utc).toBe(dec19MidnightUtc);
    expect(editedCycle?.is_dirty).toBe(true);
  });
});

describe('Manual Session Modal Smart Defaults (Exam priority + Empty Subject)', () => {
  const examActive = makeExam('ex-active', 'SEFAZ Active', true);
  const examLast = makeExam('ex-last', 'TCU Last Used', false);
  const examDeleted = makeExam('ex-del', 'Deletado', false, '2026-12-10T00:00:00.000Z');
  const exams = [examActive, examLast, examDeleted];

  it('resolves exam default by priority: last session (updated_at) > saved local preference > active exam > empty, and keeps subject deselected', () => {
    // 1. Most recently updated valid session wins over active exam
    const sessions = [
      makeSession({ exam_id: 'ex-active', updated_at: '2026-12-20T10:00:00.000Z' }),
      makeSession({ exam_id: 'ex-last', updated_at: '2026-12-28T18:00:00.000Z' }),
    ];
    expect(
      resolveDefaultManualSessionExamId({
        sessions,
        exams,
        savedLastExamId: 'ex-active',
      }),
    ).toBe('ex-last');

    // 2. If latest session references a deleted exam, falls back to savedLastExamId
    expect(
      resolveDefaultManualSessionExamId({
        sessions: [makeSession({ exam_id: 'ex-del', updated_at: '2026-12-29T10:00:00.000Z' })],
        exams,
        savedLastExamId: 'ex-last',
      }),
    ).toBe('ex-last');

    // 3. If no sessions and no savedLastExamId, falls back to exam with is_active === true
    expect(
      resolveDefaultManualSessionExamId({
        sessions: [],
        exams,
        savedLastExamId: null,
      }),
    ).toBe('ex-active');

    // 4. If no active exam exists either, returns empty string ""
    expect(
      resolveDefaultManualSessionExamId({
        sessions: [],
        exams: [examLast],
        savedLastExamId: null,
      }),
    ).toBe('');

    // 5. Explicit contextual examId (e.g. from Review or Timer) is preserved
    expect(
      resolveDefaultManualSessionExamId({
        explicitExamId: 'ex-active',
        sessions,
        exams,
        savedLastExamId: 'ex-last',
      }),
    ).toBe('ex-active');

    // 6. Generic manual session starts with empty subject_id (""); contextual shortcut preserves it
    expect(resolveDefaultManualSessionSubjectId(undefined)).toBe('');
    expect(resolveDefaultManualSessionSubjectId(null)).toBe('');
    expect(resolveDefaultManualSessionSubjectId('subj-const')).toBe('subj-const');
  });
});
