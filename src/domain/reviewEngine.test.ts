import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/db';
import { scheduleInitialReview } from '../db/repositories';
import {
  DEFAULT_APP_SETTINGS,
  type ResolvedAppSettings,
  type SpacedReview,
} from '../types/domain';
import { calculateQuestionMetrics, type QuestionMetrics } from './metrics';
import {
  batchRescheduleOverdue,
  buildInitialReviewPlan,
  calculateNextReview,
  extractTopicAccuracyFromSession,
  hasPendingReviewForTopic,
  parseFixedIntervalsInput,
  sortReviewQueue,
} from './reviewEngine';

function makeReview(overrides: Partial<SpacedReview>): SpacedReview {
  return {
    id: crypto.randomUUID(),
    topic_id: 'topic-1',
    origin_session_id: 'sess-1',
    scheduled_for_date: '2026-05-10',
    interval_days: 7,
    step_index: 1,
    status: 'pending',
    completed_session_id: null,
    completed_at_utc: null,
    last_accuracy_pct: null,
    updated_at: '2026-05-03T10:00:00.000Z',
    deleted_at: null,
    ...overrides,
  };
}

describe('reviewEngine — Initial & Fixed vs Adaptive scheduling', () => {
  const settings: ResolvedAppSettings = {
    ...DEFAULT_APP_SETTINGS,
    review_strategy: 'adaptive',
    review_fixed_intervals: [1, 7, 15, 30, 60],
    review_adaptive_low_pct: 70,
    review_adaptive_high_pct: 85,
    review_adaptive_low_multiplier: 0.5,
    review_adaptive_high_multiplier: 1.5,
    review_min_days: 1,
    review_max_days: 90,
    review_scoring_basis: 'gross',
  };

  it('schedules initial review at step 0 using first fixed interval', () => {
    const plan = buildInitialReviewPlan('2026-05-10', settings);
    expect(plan.step_index).toBe(0);
    expect(plan.interval_days).toBe(1);
    expect(plan.scheduled_for_date).toBe('2026-05-11');
  });

  it('progresses deterministically in fixed strategy and caps at last interval', () => {
    const fixedSettings: ResolvedAppSettings = {
      ...settings,
      review_strategy: 'fixed',
    };

    const next1 = calculateNextReview({ step_index: 0, interval_days: 1 }, '2026-05-10', 40, fixedSettings);
    expect(next1.step_index).toBe(1);
    expect(next1.interval_days).toBe(7);
    expect(next1.scheduled_for_date).toBe('2026-05-17');

    // Already at last step (index 4 -> 60d) stays capped at index 4
    const capped = calculateNextReview({ step_index: 4, interval_days: 60 }, '2026-05-10', 95, fixedSettings);
    expect(capped.step_index).toBe(4);
    expect(capped.interval_days).toBe(60);
    expect(capped.scheduled_for_date).toBe('2026-07-09');
  });

  it('adapts interval across low (<70%), medium (70-85%), high (>=85%), fallback (null), and clamps min/max days', () => {
    // Low accuracy (<70%): regresses step_index by 1 and halves previous interval_days (15 * 0.5 = 7.5 -> 8)
    const low = calculateNextReview({ step_index: 2, interval_days: 15 }, '2026-05-10', 55, settings);
    expect(low.step_index).toBe(1);
    expect(low.interval_days).toBe(8);
    expect(low.scheduled_for_date).toBe('2026-05-18');

    // Clamping min_days: prev interval 1 * 0.5 = 0.5 -> rounded 1, clamped to min_days = 2
    const minClamped = calculateNextReview(
      { step_index: 0, interval_days: 1 },
      '2026-05-10',
      30,
      { ...settings, review_min_days: 2 },
    );
    expect(minClamped.step_index).toBe(0);
    expect(minClamped.interval_days).toBe(2);

    // Medium accuracy (70% <= acc < 85%): advances step_index and uses fixed[next_step]
    const medium = calculateNextReview({ step_index: 1, interval_days: 7 }, '2026-05-10', 78, settings);
    expect(medium.step_index).toBe(2);
    expect(medium.interval_days).toBe(15);
    expect(medium.scheduled_for_date).toBe('2026-05-25');

    // High accuracy (>= 85%): advances step_index and multiplies fixed[next_step] * 1.5 (15 * 1.5 = 22.5 -> 23)
    const high = calculateNextReview({ step_index: 1, interval_days: 7 }, '2026-05-10', 90, settings);
    expect(high.step_index).toBe(2);
    expect(high.interval_days).toBe(23);
    expect(high.scheduled_for_date).toBe('2026-06-02');

    // Clamping max_days: fixed[4] = 60 * 1.5 = 90; if max_days = 45 -> clamped to 45
    const maxClamped = calculateNextReview(
      { step_index: 3, interval_days: 30 },
      '2026-05-10',
      95,
      { ...settings, review_max_days: 45 },
    );
    expect(maxClamped.step_index).toBe(4);
    expect(maxClamped.interval_days).toBe(45);

    // Fallback when no individual questions were answered (null): falls back to standard fixed step
    const fallback = calculateNextReview({ step_index: 1, interval_days: 7 }, '2026-05-10', null, settings);
    expect(fallback.step_index).toBe(2);
    expect(fallback.interval_days).toBe(15);
  });

  it('extracts accuracy exclusively from by_topic individual entries (never aggregate mode)', () => {
    const aggSession = {
      questions_mode: 'aggregate' as const,
      topic_entries: [
        { topic_id: 't1', questions_correct: 10, questions_wrong: 0, questions_blank: 0 },
      ],
    };
    expect(extractTopicAccuracyFromSession(aggSession, 't1', 'gross')).toEqual({
      accuracyPct: null,
      totalQuestions: 0,
    });

    const byTopicSession = {
      questions_mode: 'by_topic' as const,
      topic_entries: [
        { topic_id: 't1', questions_correct: 8, questions_wrong: 2, questions_blank: 0 },
      ],
    };
    expect(extractTopicAccuracyFromSession(byTopicSession, 't1', 'gross').accuracyPct).toBeCloseTo(80, 5);
    expect(extractTopicAccuracyFromSession(byTopicSession, 't1', 'net').accuracyPct).toBeCloseTo(60, 5);
  });

  it('validates fixed interval inputs strictly', () => {
    expect(parseFixedIntervalsInput('1, 7, 15, 30, 60')).toEqual([1, 7, 15, 30, 60]);
    expect(parseFixedIntervalsInput('7, 1, 15')).toBeNull(); // not sorted
    expect(parseFixedIntervalsInput('0, 7')).toBeNull(); // non-positive
    expect(parseFixedIntervalsInput('1, 7, 7')).toBeNull(); // duplicate
    expect(parseFixedIntervalsInput('abc')).toBeNull();
  });
});

describe('reviewEngine — Anti-duplicity guard, Priority Sorting, and Batch Reschedule', () => {
  beforeEach(async () => {
    await db.spaced_reviews.clear();
  });

  it('enforces anti-duplicity guard so no two pending reviews exist for the same topic', async () => {
    const first = await scheduleInitialReview({
      topic_id: 'topic-unique',
      origin_session_id: 's1',
      session_local_date: '2026-05-10',
    });
    const second = await scheduleInitialReview({
      topic_id: 'topic-unique',
      origin_session_id: 's2',
      session_local_date: '2026-05-11',
    });

    expect(second.id).toBe(first.id);
    const allPending = await db.spaced_reviews
      .filter((r) => r.deleted_at === null && r.status === 'pending')
      .toArray();
    expect(allPending).toHaveLength(1);
    expect(hasPendingReviewForTopic(allPending, 'topic-unique')).toBe(true);
  });

  it('sorts queue with low accuracy (<threshold) first, no-question topics in middle, high accuracy last, and overdue days as tie-breaker', () => {
    const today = '2026-05-20';
    const reviews: SpacedReview[] = [
      makeReview({ id: 'r-high-very-old', topic_id: 't-high', scheduled_for_date: '2026-05-01' }),
      makeReview({ id: 'r-none-recent', topic_id: 't-none-1', scheduled_for_date: '2026-05-19' }),
      makeReview({ id: 'r-none-older', topic_id: 't-none-2', scheduled_for_date: '2026-05-10' }),
      makeReview({ id: 'r-low-60-a', topic_id: 't-low-60-a', scheduled_for_date: '2026-05-18' }),
      makeReview({ id: 'r-low-60-b', topic_id: 't-low-60-b', scheduled_for_date: '2026-05-12' }),
      makeReview({ id: 'r-low-40', topic_id: 't-low-40', scheduled_for_date: '2026-05-20' }),
    ];

    const metricsMap = new Map<string, QuestionMetrics>([
      ['t-high', calculateQuestionMetrics(9, 1, 0)], // 90%
      ['t-low-60-a', calculateQuestionMetrics(6, 4, 0)], // 60%, 2d overdue
      ['t-low-60-b', calculateQuestionMetrics(6, 4, 0)], // 60%, 8d overdue (beats a!)
      ['t-low-40', calculateQuestionMetrics(4, 6, 0)], // 40%, 0d overdue (worst acc -> #1!)
    ]);

    const sorted = sortReviewQueue(
      reviews,
      metricsMap,
      { review_adaptive_low_pct: 70, review_scoring_basis: 'gross' },
      today,
    );

    expect(sorted.map((s) => s.review.id)).toEqual([
      'r-low-40',
      'r-low-60-b',
      'r-low-60-a',
      'r-none-older',
      'r-none-recent',
      'r-high-very-old',
    ]);
  });

  it('distributes overdue reviews evenly across spreadDays keeping highest priority on earliest days', () => {
    const today = '2026-05-20';
    // Already prioritized 7 overdue reviews (p0 highest priority -> p6 lowest priority)
    const prioritized = Array.from({ length: 7 }, (_, i) =>
      makeReview({
        id: `p${i}`,
        topic_id: `t${i}`,
        scheduled_for_date: '2026-05-10',
      }),
    );

    const plan = batchRescheduleOverdue(prioritized, today, 3);
    expect(plan).toHaveLength(7);

    // 7 items across 3 days => Day 0: 3 items (p0,p1,p2), Day 1: 2 items (p3,p4), Day 2: 2 items (p5,p6)
    expect(plan.filter((a) => a.newDate === '2026-05-20').map((a) => a.reviewId)).toEqual([
      'p0',
      'p1',
      'p2',
    ]);
    expect(plan.filter((a) => a.newDate === '2026-05-21').map((a) => a.reviewId)).toEqual([
      'p3',
      'p4',
    ]);
    expect(plan.filter((a) => a.newDate === '2026-05-22').map((a) => a.reviewId)).toEqual([
      'p5',
      'p6',
    ]);
  });
});
