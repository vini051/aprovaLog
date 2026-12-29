import type { CycleItem, Exam, StudyCycle, StudySession } from '../types/domain';

export interface ResolveDefaultExamInput {
  explicitExamId?: string | null;
  sessions: readonly StudySession[];
  exams: readonly Exam[];
  savedLastExamId: string | null;
}

/**
 * Resolves the default `exam_id` when opening the Manual Session modal:
 * 1. Explicit contextual `exam_id` (e.g. Finish Timer, Review, Heatmap) when provided.
 * 2. Most recently saved session's `exam_id` (by `updated_at`), if that exam is still active (`deleted_at === null`).
 * 3. Fallback to namespaced `aprovalog_v1:last_exam_id`, if that exam still exists (`deleted_at === null`).
 * 4. Active exam (`is_active === true`).
 * 5. Empty string `""` if none exist.
 */
export function resolveDefaultManualSessionExamId(input: ResolveDefaultExamInput): string {
  const activeExams = input.exams.filter((e) => e.deleted_at === null);
  const activeExamIds = new Set(activeExams.map((e) => e.id));

  if (input.explicitExamId !== undefined) {
    if (input.explicitExamId === null || input.explicitExamId === '') return '';
    return activeExamIds.has(input.explicitExamId) ? input.explicitExamId : '';
  }

  // Latest saved non-deleted session by updated_at
  let latestSession: StudySession | null = null;
  let latestMs = Number.NEGATIVE_INFINITY;

  for (const s of input.sessions) {
    if (s.deleted_at !== null) continue;
    const ms = Date.parse(s.updated_at);
    const comparable = Number.isNaN(ms) ? 0 : ms;
    if (latestSession === null || comparable > latestMs) {
      latestSession = s;
      latestMs = comparable;
    }
  }

  if (latestSession?.exam_id && activeExamIds.has(latestSession.exam_id)) {
    return latestSession.exam_id;
  }

  if (input.savedLastExamId && activeExamIds.has(input.savedLastExamId)) {
    return input.savedLastExamId;
  }

  return activeExams.find((e) => e.is_active)?.id ?? '';
}

/**
 * Resolves the default `subject_id` when opening the Session modal:
 * - Preserves explicit contextual `subject_id` (Cycle, Review, Heatmap, Timer, Edit).
 * - Starts deselected (`""`) for generic manual session entry.
 */
export function resolveDefaultManualSessionSubjectId(explicitSubjectId?: string | null): string {
  if (explicitSubjectId && explicitSubjectId.trim().length > 0) {
    return explicitSubjectId;
  }
  return '';
}

export interface RetroactiveRoundConflict {
  cycle: StudyCycle;
}

/**
 * Detects whether a session date/time falls strictly before the active round's cutoff
 * (`round_started_at_utc`) for an active cycle in `rounds` mode containing `subjectId`
 * with a compatible `exam_id`.
 */
export function detectSessionBeforeActiveRound(params: {
  cycles: readonly StudyCycle[];
  cycleItems: readonly CycleItem[];
  subjectId: string;
  examId: string | null;
  sessionStartedAtUtc: string | null;
}): RetroactiveRoundConflict | null {
  if (!params.subjectId || !params.sessionStartedAtUtc) return null;
  const sessionMs = Date.parse(params.sessionStartedAtUtc);
  if (Number.isNaN(sessionMs)) return null;

  const activeCycle = params.cycles.find(
    (c) => c.deleted_at === null && c.is_active && c.mode === 'rounds',
  );
  if (!activeCycle) return null;

  // Exam compatibility: cycle without exam matches all; cycle with exam must match selected exam
  if (activeCycle.exam_id !== null && activeCycle.exam_id !== params.examId) {
    return null;
  }

  const hasSubjectInCycle = params.cycleItems.some(
    (item) =>
      item.deleted_at === null &&
      item.cycle_id === activeCycle.id &&
      item.subject_id === params.subjectId,
  );
  if (!hasSubjectInCycle) return null;

  const roundStartMs = Date.parse(activeCycle.round_started_at_utc);
  if (Number.isNaN(roundStartMs)) return null;

  if (sessionMs < roundStartMs) {
    return { cycle: activeCycle };
  }
  return null;
}
