import { describe, expect, it } from 'vitest';
import {
  calculateQuestionMetrics,
  extractSessionQuestions,
  formatSessionPerformanceSummary,
} from './metrics';
import { calculateStreak } from './streak';
import type { StudySession } from '../types/domain';

function makeSession(overrides: Partial<StudySession> = {}): StudySession {
  return {
    id: crypto.randomUUID(),
    exam_id: null,
    subject_id: 'subj-1',
    study_type: 'questions',
    started_at_utc: '2026-05-10T14:00:00.000Z',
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

describe('calculateQuestionMetrics', () => {
  it('calculates exact % Bruto, Pontos Líquidos and % Líquido without blanks', () => {
    const m = calculateQuestionMetrics(29, 6, 0);
    expect(m.total).toBe(35);
    expect(m.netPoints).toBe(23);
    expect(m.grossPercent).toBeCloseTo((29 / 35) * 100, 6);
    expect(m.netPercent).toBeCloseTo((23 / 35) * 100, 6);
  });

  it('includes blank questions in total denominator for both % Bruto and % Líquido', () => {
    const m = calculateQuestionMetrics(30, 10, 10);
    expect(m.total).toBe(50);
    expect(m.grossPercent).toBeCloseTo(60, 6);
    expect(m.netPoints).toBe(20);
    expect(m.netPercent).toBeCloseTo(40, 6);
  });

  it('handles negative net points and negative % Líquido accurately', () => {
    const m = calculateQuestionMetrics(4, 12, 4);
    expect(m.total).toBe(20);
    expect(m.grossPercent).toBeCloseTo(20, 6);
    expect(m.netPoints).toBe(-8);
    expect(m.netPercent).toBeCloseTo(-40, 6);
  });

  it('prevents division by zero when total is 0', () => {
    const m = calculateQuestionMetrics(0, 0, 0);
    expect(m.total).toBe(0);
    expect(m.netPoints).toBe(0);
    expect(m.grossPercent).toBeNull();
    expect(m.netPercent).toBeNull();
  });

  it('extracts metrics respecting by_topic vs aggregate mode', () => {
    const byTopic = makeSession({
      questions_mode: 'by_topic',
      topic_entries: [
        { topic_id: 't1', questions_correct: 15, questions_wrong: 3, questions_blank: 0 },
        { topic_id: 't2', questions_correct: 14, questions_wrong: 3, questions_blank: 0 },
      ],
      aggregate_questions_correct: 99, // must be ignored in by_topic mode
    });

    const mByTopic = extractSessionQuestions(byTopic);
    expect(mByTopic.correct).toBe(29);
    expect(mByTopic.wrong).toBe(6);
    expect(mByTopic.blank).toBe(0);
    expect(formatSessionPerformanceSummary(byTopic)).toBe(
      '29C / 6E / 0B • 82,9% Bruto | 65,7% Líq.',
    );

    const aggregate = makeSession({
      questions_mode: 'aggregate',
      topic_entries: [
        { topic_id: 't1', questions_correct: 99, questions_wrong: 0, questions_blank: 0 },
      ],
      aggregate_questions_correct: 18,
      aggregate_questions_wrong: 2,
      aggregate_questions_blank: 5,
    });

    const mAgg = extractSessionQuestions(aggregate);
    expect(mAgg.total).toBe(25);
    expect(mAgg.grossPercent).toBeCloseTo(72, 6);
    expect(mAgg.netPoints).toBe(16);
    expect(mAgg.netPercent).toBeCloseTo(64, 6);
  });
});

describe('calculateStreak', () => {
  it('computes consecutive valid days ignoring soft-deleted sessions', () => {
    const ref = new Date(2026, 4, 10, 18, 0, 0); // May 10, 2026 local
    const sessions: StudySession[] = [
      makeSession({ started_at_utc: new Date(2026, 4, 10, 10, 0).toISOString() }),
      makeSession({ started_at_utc: new Date(2026, 4, 9, 10, 0).toISOString() }),
      makeSession({ started_at_utc: new Date(2026, 4, 8, 10, 0).toISOString() }),
      // Deleted session on May 7 breaks the streak before May 6
      makeSession({
        started_at_utc: new Date(2026, 4, 7, 10, 0).toISOString(),
        deleted_at: '2026-05-07T12:00:00.000Z',
      }),
      makeSession({ started_at_utc: new Date(2026, 4, 6, 10, 0).toISOString() }),
    ];

    const stats = calculateStreak(sessions, ref);
    expect(stats.studiedToday).toBe(true);
    expect(stats.currentStreak).toBe(3);
    expect(stats.longestStreak).toBe(3);
  });

  it('keeps streak active if user studied yesterday but not today yet', () => {
    const ref = new Date(2026, 4, 10, 9, 0, 0);
    const sessions: StudySession[] = [
      makeSession({ started_at_utc: new Date(2026, 4, 9, 20, 0).toISOString() }),
      makeSession({ started_at_utc: new Date(2026, 4, 8, 15, 0).toISOString() }),
    ];

    const stats = calculateStreak(sessions, ref);
    expect(stats.studiedToday).toBe(false);
    expect(stats.currentStreak).toBe(2);
    expect(stats.longestStreak).toBe(2);
  });
});
