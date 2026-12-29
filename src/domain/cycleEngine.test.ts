import { describe, expect, it } from 'vitest';
import { evaluateStudyCycle } from './cycleEngine';
import type { CycleItem, StudyCycle, StudySession, Subject } from '../types/domain';

const subjects: Subject[] = [
  {
    id: 'subj-const',
    name: 'Direito Constitucional',
    short_name: 'DCON',
    color_hex: '#10b981',
    is_archived: false,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
  {
    id: 'subj-adm',
    name: 'Direito Administrativo',
    short_name: 'DADM',
    color_hex: '#0ea5e9',
    is_archived: false,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
  {
    id: 'subj-port',
    name: 'Língua Portuguesa',
    short_name: 'PORT',
    color_hex: '#f59e0b',
    is_archived: false,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
];

function makeItem(overrides: Partial<CycleItem>): CycleItem {
  return {
    id: 'item-1',
    cycle_id: 'cycle-1',
    subject_id: 'subj-const',
    sort_order: 0,
    target_minutes: 60,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
    ...overrides,
  };
}

function makeSession(overrides: Partial<StudySession>): StudySession {
  return {
    id: crypto.randomUUID(),
    exam_id: 'exam-1',
    subject_id: 'subj-const',
    study_type: 'theory_pdf',
    started_at_utc: '2026-05-10T10:00:00.000Z',
    duration_seconds: 3600,
    pages_read: null,
    notes: '',
    input_source: 'manual',
    topic_entries: [],
    questions_mode: 'aggregate',
    aggregate_questions_correct: 0,
    aggregate_questions_wrong: 0,
    aggregate_questions_blank: 0,
    updated_at: '2026-05-10T11:00:00.000Z',
    deleted_at: null,
    ...overrides,
  };
}

describe('cycleEngine — Modo Rodada (rounds)', () => {
  const items: CycleItem[] = [
    makeItem({ id: 'i-1', subject_id: 'subj-const', sort_order: 0, target_minutes: 60 }),
    makeItem({ id: 'i-2', subject_id: 'subj-adm', sort_order: 1, target_minutes: 90 }),
    makeItem({ id: 'i-3', subject_id: 'subj-port', sort_order: 2, target_minutes: 60 }),
  ];

  const baseCycle: StudyCycle = {
    id: 'cycle-1',
    exam_id: 'exam-1',
    name: 'Ciclo TCU',
    mode: 'rounds',
    deficit_window_days: 14,
    current_round: 2,
    round_started_at_utc: '2026-05-10T00:00:00.000Z',
    is_active: true,
    updated_at: '2026-05-10T00:00:00.000Z',
    deleted_at: null,
  };

  it('derives progress strictly from valid sessions >= round_started_at_utc and suggests first remaining item by sort_order', () => {
    const sessions: StudySession[] = [
      // Before round start -> MUST be ignored
      makeSession({
        subject_id: 'subj-adm',
        started_at_utc: '2026-05-09T23:00:00.000Z',
        duration_seconds: 5400,
      }),
      // Soft-deleted -> MUST be ignored
      makeSession({
        subject_id: 'subj-adm',
        started_at_utc: '2026-05-10T12:00:00.000Z',
        duration_seconds: 5400,
        deleted_at: '2026-05-10T13:00:00.000Z',
      }),
      // Different exam -> MUST be ignored because cycle.exam_id === 'exam-1'
      makeSession({
        exam_id: 'exam-other',
        subject_id: 'subj-adm',
        started_at_utc: '2026-05-10T14:00:00.000Z',
        duration_seconds: 5400,
      }),
      // Valid: finishes item 1 (60m / 60m)
      makeSession({
        subject_id: 'subj-const',
        started_at_utc: '2026-05-10T09:00:00.000Z',
        duration_seconds: 3600,
      }),
      // Valid: partial progress on item 2 (45m / 90m)
      makeSession({
        subject_id: 'subj-adm',
        started_at_utc: '2026-05-11T09:00:00.000Z',
        duration_seconds: 2700,
      }),
    ];

    const res = evaluateStudyCycle(baseCycle, items, sessions, subjects);

    expect(res.items[0].roundStudiedMinutes).toBeCloseTo(60, 5);
    expect(res.items[0].remainingMinutes).toBe(0);
    expect(res.items[0].progressPct).toBe(100);

    expect(res.items[1].roundStudiedMinutes).toBeCloseTo(45, 5);
    expect(res.items[1].remainingMinutes).toBeCloseTo(45, 5);
    expect(res.items[1].progressPct).toBeCloseTo(50, 5);

    expect(res.items[2].roundStudiedMinutes).toBe(0);
    expect(res.items[2].remainingMinutes).toBe(60);

    expect(res.isRoundCompleted).toBe(false);
    expect(res.suggestedNext?.item.id).toBe('i-2');
    expect(res.suggestedReason).toContain('45 min');
    expect(res.suggestedReason).toContain('Rodada 2');
  });

  it('marks round completed when all items hit remaining === 0 and resets cleanly after advancing round', () => {
    const sessions: StudySession[] = [
      makeSession({ subject_id: 'subj-const', started_at_utc: '2026-05-10T10:00:00.000Z', duration_seconds: 3600 }),
      makeSession({ subject_id: 'subj-adm', started_at_utc: '2026-05-11T10:00:00.000Z', duration_seconds: 5400 }),
      makeSession({ subject_id: 'subj-port', started_at_utc: '2026-05-12T10:00:00.000Z', duration_seconds: 3600 }),
    ];

    const completed = evaluateStudyCycle(baseCycle, items, sessions, subjects);
    expect(completed.isRoundCompleted).toBe(true);
    expect(completed.suggestedNext).toBeNull();
    expect(completed.roundOverallProgressPct).toBe(100);

    // Advance to Round 3 starting after May 12
    const round3Cycle: StudyCycle = {
      ...baseCycle,
      current_round: 3,
      round_started_at_utc: '2026-05-13T00:00:00.000Z',
    };
    const nextRound = evaluateStudyCycle(round3Cycle, items, sessions, subjects);
    expect(nextRound.isRoundCompleted).toBe(false);
    expect(nextRound.roundOverallProgressPct).toBe(0);
    expect(nextRound.suggestedNext?.item.id).toBe('i-1');
  });
});

describe('cycleEngine — Modo Déficit Percentual (deficit)', () => {
  const items: CycleItem[] = [
    // Total target = 200m => weights: 50%, 30%, 20%
    makeItem({ id: 'd-1', subject_id: 'subj-const', sort_order: 0, target_minutes: 100 }),
    makeItem({ id: 'd-2', subject_id: 'subj-adm', sort_order: 1, target_minutes: 60 }),
    makeItem({ id: 'd-3', subject_id: 'subj-port', sort_order: 2, target_minutes: 40 }),
  ];

  const refDate = new Date('2026-05-20T12:00:00.000Z');

  it('computes target %, actual % within deficit_window_days, deficit %, and picks highest deficit', () => {
    const cycle: StudyCycle = {
      id: 'cycle-1',
      exam_id: null,
      name: 'Ciclo Geral',
      mode: 'deficit',
      deficit_window_days: 14,
      current_round: 1,
      round_started_at_utc: '2026-05-01T00:00:00.000Z',
      is_active: true,
      updated_at: '2026-05-01T00:00:00.000Z',
      deleted_at: null,
    };

    const sessions: StudySession[] = [
      // Outside 14d window (May 1 -> 19 days before May 20) -> ignored when window is 14
      makeSession({
        exam_id: null,
        subject_id: 'subj-adm',
        started_at_utc: '2026-05-01T10:00:00.000Z',
        duration_seconds: 18000, // 300m
      }),
      // Inside 14d window: total 100m -> Const 70m (70%), Port 20m (20%), Adm 10m (10%)
      makeSession({
        exam_id: null,
        subject_id: 'subj-const',
        started_at_utc: '2026-05-15T10:00:00.000Z',
        duration_seconds: 4200, // 70m
      }),
      makeSession({
        exam_id: null,
        subject_id: 'subj-port',
        started_at_utc: '2026-05-16T10:00:00.000Z',
        duration_seconds: 1200, // 20m
      }),
      makeSession({
        exam_id: null,
        subject_id: 'subj-adm',
        started_at_utc: '2026-05-18T10:00:00.000Z',
        duration_seconds: 600, // 10m
      }),
    ];

    const res = evaluateStudyCycle(cycle, items, sessions, subjects, refDate);
    expect(res.totalWindowStudiedMinutes).toBeCloseTo(100, 5);

    // Const: target 50%, actual 70% => deficit -20% (surplus)
    expect(res.items[0].targetPct).toBeCloseTo(50, 5);
    expect(res.items[0].actualPct).toBeCloseTo(70, 5);
    expect(res.items[0].deficitPct).toBeCloseTo(-20, 5);

    // Adm: target 30%, actual 10% => deficit +20% (highest deficit!)
    expect(res.items[1].targetPct).toBeCloseTo(30, 5);
    expect(res.items[1].actualPct).toBeCloseTo(10, 5);
    expect(res.items[1].deficitPct).toBeCloseTo(20, 5);

    // Port: target 20%, actual 20% => deficit 0%
    expect(res.items[2].deficitPct).toBeCloseTo(0, 5);

    expect(res.suggestedNext?.item.id).toBe('d-2');

    // Now test window = 0 (all history): May 1 session (300m for Adm) is included!
    // Total = 400m -> Const 70m (17.5%, target 50%, deficit +32.5%), Adm 310m (77.5%, deficit -47.5%), Port 20m (5%, deficit +15%)
    const allHistoryRes = evaluateStudyCycle(
      { ...cycle, deficit_window_days: 0 },
      items,
      sessions,
      subjects,
      refDate,
    );
    expect(allHistoryRes.totalWindowStudiedMinutes).toBeCloseTo(400, 5);
    expect(allHistoryRes.suggestedNext?.item.id).toBe('d-1');
  });

  it('breaks equal deficit ties deterministically using sort_order', () => {
    const equalItems: CycleItem[] = [
      makeItem({ id: 'eq-a', subject_id: 'subj-const', sort_order: 0, target_minutes: 60 }),
      makeItem({ id: 'eq-b', subject_id: 'subj-adm', sort_order: 1, target_minutes: 60 }),
    ];
    const cycle: StudyCycle = {
      id: 'cycle-1',
      exam_id: null,
      name: 'Igual',
      mode: 'deficit',
      deficit_window_days: 14,
      current_round: 1,
      round_started_at_utc: '2026-05-01T00:00:00.000Z',
      is_active: true,
      updated_at: '2026-05-01T00:00:00.000Z',
      deleted_at: null,
    };

    const res = evaluateStudyCycle(cycle, equalItems, [], subjects, refDate);
    expect(res.items[0].deficitPct).toBeCloseTo(50, 5);
    expect(res.items[1].deficitPct).toBeCloseTo(50, 5);
    expect(res.suggestedNext?.item.id).toBe('eq-a');
  });
});
