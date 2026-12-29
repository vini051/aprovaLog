import {
  DEFAULT_REVIEW_FIXED_INTERVALS,
  type ResolvedAppSettings,
  type ScoringView,
  type SpacedReview,
  type StudySession,
  type Subject,
  type Topic,
} from '../types/domain';
import { calculateQuestionMetrics, type QuestionMetrics } from './metrics';
import { toLocalDateKey } from './streak';

export interface ReviewSchedulePlan {
  step_index: number;
  interval_days: number;
  scheduled_for_date: string; // YYYY-MM-DD
}

export interface ReviewQueueItem {
  review: SpacedReview;
  overdueDays: number; // > 0 overdue, 0 today, < 0 future
  historicalMetrics: QuestionMetrics;
  historicalAccuracyPct: number | null;
}

export interface BatchRescheduleAssignment {
  reviewId: string;
  topicId: string;
  previousDate: string;
  newDate: string;
  dayOffset: number;
}

export function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Adds `days` to a local YYYY-MM-DD date string safely without timezone drift.
 */
export function addDaysToDateKey(dateKey: string, days: number): string {
  const parts = dateKey.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    return toLocalDateKey(new Date());
  }
  const safeDays = Number.isFinite(days) ? Math.trunc(days) : 0;
  const [y, m, d] = parts;
  const dt = new Date(y, m - 1, d + safeDays);
  return toLocalDateKey(dt);
}

/**
 * Returns whole calendar day difference `(toDateKey - fromDateKey)`.
 * Positive when `toDateKey` is after `fromDateKey` (i.e. overdueDays = diffDateKeysInDays(scheduled, today)).
 */
export function diffDateKeysInDays(fromDateKey: string, toDateKey: string): number {
  const a = fromDateKey.split('-').map(Number);
  const b = toDateKey.split('-').map(Number);
  if (
    a.length !== 3 ||
    b.length !== 3 ||
    a.some((n) => Number.isNaN(n)) ||
    b.some((n) => Number.isNaN(n))
  ) {
    return 0;
  }
  const msA = Date.UTC(a[0], a[1] - 1, a[2]);
  const msB = Date.UTC(b[0], b[1] - 1, b[2]);
  return Math.round((msB - msA) / 86_400_000);
}

/**
 * Validates and parses comma/space-separated fixed intervals (e.g. "1, 7, 15, 30, 60").
 * Returns null if invalid (empty, non-integer, <= 0, or not strictly ascending).
 */
export function parseFixedIntervalsInput(raw: string): number[] | null {
  const tokens = raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (tokens.length === 0) return null;

  const nums: number[] = [];
  for (const token of tokens) {
    if (!/^\d+$/.test(token)) return null;
    const val = Number(token);
    if (!Number.isInteger(val) || val <= 0) return null;
    if (nums.length > 0 && val <= nums[nums.length - 1]) return null;
    nums.push(val);
  }
  return nums;
}

/**
 * Rule 1: Initial review scheduling for a topic without a prior completed review.
 */
export function buildInitialReviewPlan(
  sessionLocalDate: string,
  settings: ResolvedAppSettings,
): ReviewSchedulePlan {
  const fixed =
    settings.review_fixed_intervals.length > 0
      ? settings.review_fixed_intervals
      : DEFAULT_REVIEW_FIXED_INTERVALS;
  const intervalDays = fixed[0] ?? 1;
  return {
    step_index: 0,
    interval_days: intervalDays,
    scheduled_for_date: addDaysToDateKey(sessionLocalDate, intervalDays),
  };
}

/**
 * Extracts individual topic accuracy strictly from `topic_entries` when `questions_mode === 'by_topic'`.
 * Never leaks aggregate discipline-level questions into topic-level spaced review accuracy.
 */
export function extractTopicAccuracyFromSession(
  session: Pick<StudySession, 'questions_mode' | 'topic_entries'>,
  topicId: string,
  scoringBasis: ScoringView,
): { accuracyPct: number | null; totalQuestions: number } {
  if (session.questions_mode !== 'by_topic') {
    return { accuracyPct: null, totalQuestions: 0 };
  }
  const entry = session.topic_entries.find((e) => e.topic_id === topicId);
  if (!entry) {
    return { accuracyPct: null, totalQuestions: 0 };
  }
  const metrics = calculateQuestionMetrics(
    entry.questions_correct,
    entry.questions_wrong,
    entry.questions_blank,
  );
  if (metrics.total === 0) {
    return { accuracyPct: null, totalQuestions: 0 };
  }
  return {
    accuracyPct: scoringBasis === 'gross' ? metrics.grossPercent : metrics.netPercent,
    totalQuestions: metrics.total,
  };
}

/**
 * Rule 2: Deterministic calculation of next spaced review after completing a pending review.
 */
export function calculateNextReview(
  prev: Pick<SpacedReview, 'step_index' | 'interval_days'>,
  sessionLocalDate: string,
  topicAccuracyPct: number | null,
  settings: ResolvedAppSettings,
): ReviewSchedulePlan {
  const fixed =
    settings.review_fixed_intervals.length > 0
      ? settings.review_fixed_intervals
      : DEFAULT_REVIEW_FIXED_INTERVALS;

  const minDays = Math.max(1, settings.review_min_days);
  const maxDays = Math.max(minDays, settings.review_max_days);

  // Strategy: fixed
  if (settings.review_strategy === 'fixed') {
    const nextStep = Math.min(prev.step_index + 1, fixed.length - 1);
    const nextInterval = fixed[nextStep];
    return {
      step_index: nextStep,
      interval_days: nextInterval,
      scheduled_for_date: addDaysToDateKey(sessionLocalDate, nextInterval),
    };
  }

  // Strategy: adaptive — fallback to fixed progression when topic had 0 individual questions
  if (topicAccuracyPct === null || !Number.isFinite(topicAccuracyPct)) {
    const nextStep = Math.min(prev.step_index + 1, fixed.length - 1);
    const nextInterval = fixed[nextStep];
    return {
      step_index: nextStep,
      interval_days: nextInterval,
      scheduled_for_date: addDaysToDateKey(sessionLocalDate, nextInterval),
    };
  }

  if (topicAccuracyPct < settings.review_adaptive_low_pct) {
    const nextStep = Math.max(0, prev.step_index - 1);
    const nextInterval = clampNumber(
      Math.round(prev.interval_days * settings.review_adaptive_low_multiplier),
      minDays,
      maxDays,
    );
    return {
      step_index: nextStep,
      interval_days: nextInterval,
      scheduled_for_date: addDaysToDateKey(sessionLocalDate, nextInterval),
    };
  }

  if (topicAccuracyPct < settings.review_adaptive_high_pct) {
    const nextStep = Math.min(prev.step_index + 1, fixed.length - 1);
    const nextInterval = clampNumber(fixed[nextStep], minDays, maxDays);
    return {
      step_index: nextStep,
      interval_days: nextInterval,
      scheduled_for_date: addDaysToDateKey(sessionLocalDate, nextInterval),
    };
  }

  // High accuracy (>= review_adaptive_high_pct)
  const nextStep = Math.min(prev.step_index + 1, fixed.length - 1);
  const nextInterval = clampNumber(
    Math.round(fixed[nextStep] * settings.review_adaptive_high_multiplier),
    minDays,
    maxDays,
  );
  return {
    step_index: nextStep,
    interval_days: nextInterval,
    scheduled_for_date: addDaysToDateKey(sessionLocalDate, nextInterval),
  };
}

/**
 * Rule 3: Anti-duplicity guard helpers.
 */
export function findPendingReviewForTopic(
  reviews: readonly SpacedReview[],
  topicId: string,
): SpacedReview | undefined {
  return reviews.find(
    (r) => r.deleted_at === null && r.status === 'pending' && r.topic_id === topicId,
  );
}

export function hasPendingReviewForTopic(
  reviews: readonly SpacedReview[],
  topicId: string,
): boolean {
  return findPendingReviewForTopic(reviews, topicId) !== undefined;
}

/**
 * Computes historical per-topic question metrics strictly from `questions_mode === 'by_topic'` sessions.
 */
export function computeTopicHistoricalAccuracyMap(
  sessions: readonly StudySession[],
): Map<string, QuestionMetrics> {
  const agg = new Map<string, { correct: number; wrong: number; blank: number }>();

  for (const session of sessions) {
    if (session.deleted_at !== null) continue;
    if (session.questions_mode !== 'by_topic') continue;

    for (const entry of session.topic_entries) {
      const prev = agg.get(entry.topic_id) ?? { correct: 0, wrong: 0, blank: 0 };
      prev.correct += Math.max(0, Math.floor(entry.questions_correct || 0));
      prev.wrong += Math.max(0, Math.floor(entry.questions_wrong || 0));
      prev.blank += Math.max(0, Math.floor(entry.questions_blank || 0));
      agg.set(entry.topic_id, prev);
    }
  }

  const result = new Map<string, QuestionMetrics>();
  for (const [topicId, counts] of agg.entries()) {
    result.set(
      topicId,
      calculateQuestionMetrics(counts.correct, counts.wrong, counts.blank),
    );
  }
  return result;
}

const EMPTY_METRICS: QuestionMetrics = calculateQuestionMetrics(0, 0, 0);

/**
 * Filters out reviews referencing soft-deleted or missing topics (and optionally deleted subjects).
 */
export function filterReviewsWithActiveTopics(
  reviews: readonly SpacedReview[],
  topics: readonly Topic[],
  subjects?: readonly Subject[],
): SpacedReview[] {
  const activeSubjectIds = subjects
    ? new Set(subjects.filter((s) => s.deleted_at === null).map((s) => s.id))
    : null;

  const activeTopicIds = new Set<string>();
  for (const t of topics) {
    if (t.deleted_at !== null) continue;
    if (activeSubjectIds && !activeSubjectIds.has(t.subject_id)) continue;
    activeTopicIds.add(t.id);
  }

  return reviews.filter((r) => r.deleted_at === null && activeTopicIds.has(r.topic_id));
}

/**
 * Rule 4: Priority queue sorting for due/overdue reviews:
 * - Tier 0: topics with recorded questions and accuracy < `review_adaptive_low_pct` (lowest accuracy first)
 * - Tier 1: topics without recorded questions
 * - Tier 2: topics with recorded questions and accuracy >= `review_adaptive_low_pct` (lowest accuracy first)
 * Tie-breaker within any tier: higher overdue days first, then earlier scheduled date.
 * When `topics` is provided, reviews whose topic (or subject) was soft-deleted are ignored.
 */
export function sortReviewQueue(
  reviews: readonly SpacedReview[],
  topicMetricsMap: ReadonlyMap<string, QuestionMetrics>,
  settings: Pick<ResolvedAppSettings, 'review_adaptive_low_pct' | 'review_scoring_basis'>,
  todayDateKey: string,
  topics?: readonly Topic[],
  subjects?: readonly Subject[],
): ReviewQueueItem[] {
  const candidateReviews = topics
    ? filterReviewsWithActiveTopics(reviews, topics, subjects)
    : reviews.filter((r) => r.deleted_at === null);

  const items: ReviewQueueItem[] = candidateReviews
    .filter((r) => r.status === 'pending')
    .map((review) => {
      const metrics = topicMetricsMap.get(review.topic_id) ?? EMPTY_METRICS;
      const accuracy =
        metrics.total > 0
          ? settings.review_scoring_basis === 'gross'
            ? metrics.grossPercent
            : metrics.netPercent
          : null;
      return {
        review,
        overdueDays: diffDateKeysInDays(review.scheduled_for_date, todayDateKey),
        historicalMetrics: metrics,
        historicalAccuracyPct: accuracy,
      };
    });

  const lowThreshold = settings.review_adaptive_low_pct;

  const priorityTier = (acc: number | null): number => {
    if (acc === null) return 1;
    if (acc < lowThreshold) return 0;
    return 2;
  };

  items.sort((a, b) => {
    const tierA = priorityTier(a.historicalAccuracyPct);
    const tierB = priorityTier(b.historicalAccuracyPct);
    if (tierA !== tierB) return tierA - tierB;

    if (
      a.historicalAccuracyPct !== null &&
      b.historicalAccuracyPct !== null &&
      Math.abs(a.historicalAccuracyPct - b.historicalAccuracyPct) > 1e-9
    ) {
      return a.historicalAccuracyPct - b.historicalAccuracyPct;
    }

    if (b.overdueDays !== a.overdueDays) {
      return b.overdueDays - a.overdueDays;
    }

    return (
      a.review.scheduled_for_date.localeCompare(b.review.scheduled_for_date) ||
      a.review.id.localeCompare(b.review.id)
    );
  });

  return items;
}

/**
 * Rule 5: Batch-reschedules overdue pending reviews evenly across `[today, today + spreadDays - 1]`,
 * keeping highest-priority topics (lowest accuracy / most overdue) on the earliest days.
 */
export function batchRescheduleOverdue(
  prioritizedOverdueReviews: readonly SpacedReview[],
  todayDateKey: string,
  spreadDays: number,
  topics?: readonly Topic[],
  subjects?: readonly Subject[],
): BatchRescheduleAssignment[] {
  const validReviews = topics
    ? filterReviewsWithActiveTopics(prioritizedOverdueReviews, topics, subjects)
    : prioritizedOverdueReviews.filter((r) => r.deleted_at === null);

  const overdueOnly = validReviews.filter(
    (r) => r.status === 'pending' && r.scheduled_for_date < todayDateKey,
  );

  const count = overdueOnly.length;
  if (count === 0) return [];

  const days = Math.max(1, Math.floor(spreadDays));
  const basePerDay = Math.floor(count / days);
  const remainder = count % days;

  const assignments: BatchRescheduleAssignment[] = [];
  let cursor = 0;

  for (let dayOffset = 0; dayOffset < days && cursor < count; dayOffset += 1) {
    const bucketSize = basePerDay + (dayOffset < remainder ? 1 : 0);
    const targetDate = addDaysToDateKey(todayDateKey, dayOffset);

    for (let i = 0; i < bucketSize && cursor < count; i += 1) {
      const review = overdueOnly[cursor++];
      assignments.push({
        reviewId: review.id,
        topicId: review.topic_id,
        previousDate: review.scheduled_for_date,
        newDate: targetDate,
        dayOffset,
      });
    }
  }

  return assignments;
}
