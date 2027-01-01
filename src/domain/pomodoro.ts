import type { ActiveTimer, AppSettings, PomodoroPhase } from '../types/domain';
import { deepEqual } from './mergeLww';

export const POMODORO_WORK_MIN_MINUTES = 1;
export const POMODORO_WORK_MAX_MINUTES = 240;
export const POMODORO_BREAK_MIN_MINUTES = 1;
export const POMODORO_BREAK_MAX_MINUTES = 60;

export const POMODORO_EXTEND_STEP_MINUTES = 5;
export const POMODORO_EXTEND_STEP_MS = POMODORO_EXTEND_STEP_MINUTES * 60 * 1000;
export const POMODORO_MAX_PHASE_TARGET_MS = POMODORO_WORK_MAX_MINUTES * 60 * 1000;

export interface PomodoroPreset {
  readonly label: string;
  readonly workMinutes: number;
  readonly breakMinutes: number;
}

export const POMODORO_PRESETS: readonly PomodoroPreset[] = [
  { label: '25/5', workMinutes: 25, breakMinutes: 5 },
  { label: '45/10', workMinutes: 45, breakMinutes: 10 },
  { label: '50/10', workMinutes: 50, breakMinutes: 10 },
  { label: '90/15', workMinutes: 90, breakMinutes: 15 },
];

export interface ResolvedPomodoroDurations {
  workMinutes: number;
  breakMinutes: number;
  defaultWorkMinutes: number;
  defaultBreakMinutes: number;
  isOverridden: boolean;
}

/**
 * Clamps a numeric value to an integer within [min, max].
 * Falls back to `fallback` (clamped to [min, max]) if value is NaN or non-finite.
 */
export function clampInt(value: number, min: number, max: number, fallback = min): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return Math.min(max, Math.max(min, Math.trunc(fallback)));
  }
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/**
 * Resolves effective Pomodoro durations for the current local session.
 * Local `activeTimer.custom_*_minutes` overrides take precedence over `appSettings`,
 * without modifying or dirtying `appSettings`.
 */
export function resolvePomodoroMinutes(
  activeTimer: Pick<ActiveTimer, 'custom_work_minutes' | 'custom_break_minutes'>,
  appSettings: Pick<AppSettings, 'pomodoro_work_minutes' | 'pomodoro_break_minutes'>,
): ResolvedPomodoroDurations {
  const defaultWorkMinutes = clampInt(
    appSettings.pomodoro_work_minutes,
    POMODORO_WORK_MIN_MINUTES,
    POMODORO_WORK_MAX_MINUTES,
    50,
  );
  const defaultBreakMinutes = clampInt(
    appSettings.pomodoro_break_minutes,
    POMODORO_BREAK_MIN_MINUTES,
    POMODORO_BREAK_MAX_MINUTES,
    10,
  );

  const hasValidCustomWork =
    typeof activeTimer.custom_work_minutes === 'number' &&
    Number.isFinite(activeTimer.custom_work_minutes);
  const hasValidCustomBreak =
    typeof activeTimer.custom_break_minutes === 'number' &&
    Number.isFinite(activeTimer.custom_break_minutes);

  const workMinutes = hasValidCustomWork
    ? clampInt(
        activeTimer.custom_work_minutes as number,
        POMODORO_WORK_MIN_MINUTES,
        POMODORO_WORK_MAX_MINUTES,
        defaultWorkMinutes,
      )
    : defaultWorkMinutes;

  const breakMinutes = hasValidCustomBreak
    ? clampInt(
        activeTimer.custom_break_minutes as number,
        POMODORO_BREAK_MIN_MINUTES,
        POMODORO_BREAK_MAX_MINUTES,
        defaultBreakMinutes,
      )
    : defaultBreakMinutes;

  const isOverridden =
    (hasValidCustomWork && workMinutes !== defaultWorkMinutes) ||
    (hasValidCustomBreak && breakMinutes !== defaultBreakMinutes);

  return {
    workMinutes,
    breakMinutes,
    defaultWorkMinutes,
    defaultBreakMinutes,
    isOverridden,
  };
}

export function getPomodoroPhaseTargetMs(
  phase: PomodoroPhase,
  durations: Pick<ResolvedPomodoroDurations, 'workMinutes' | 'breakMinutes'>,
): number {
  const minutes = phase === 'work' ? durations.workMinutes : durations.breakMinutes;
  return minutes * 60 * 1000;
}

/**
 * Computes the new `phase_target_ms` after extending an active/paused Pomodoro phase
 * (default +5 min), enforcing the 240-minute ceiling and returning a non-negative remainingMs.
 */
export function computeExtendedPhaseTarget(
  currentPhaseTargetMs: number,
  elapsedMs: number,
  incrementMs = POMODORO_EXTEND_STEP_MS,
  maxTargetMs = POMODORO_MAX_PHASE_TARGET_MS,
): { nextPhaseTargetMs: number; remainingMs: number; capped: boolean } {
  const safeCurrent =
    typeof currentPhaseTargetMs === 'number' &&
    Number.isFinite(currentPhaseTargetMs) &&
    currentPhaseTargetMs > 0
      ? currentPhaseTargetMs
      : 0;
  const safeElapsed =
    typeof elapsedMs === 'number' && Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  const safeIncrement =
    typeof incrementMs === 'number' && Number.isFinite(incrementMs) && incrementMs > 0
      ? incrementMs
      : 0;

  const nextPhaseTargetMs = Math.min(maxTargetMs, safeCurrent + safeIncrement);
  const remainingMs = Math.max(0, nextPhaseTargetMs - safeElapsed);
  const capped = nextPhaseTargetMs === safeCurrent && safeCurrent >= maxTargetMs;

  return {
    nextPhaseTargetMs,
    remainingMs,
    capped,
  };
}

/**
 * Strictly parses a user-entered integer minute string within [min, max].
 * Rejects empty strings, decimals, negative values, zero, NaN, and out-of-range numbers.
 */
export function parseStrictMinutesInput(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    return null;
  }
  return parsed;
}

export interface StudyTimerPresetInput {
  examId?: string | null;
  subjectId?: string | null;
  topicIds?: string[];
  studyType?: ActiveTimer['study_type'];
  targetReviewId?: string | null;
}

export type ApplyStudyTimerPresetResult =
  | { ok: true; next: ActiveTimer }
  | { ok: false; reason: 'timer_active' };

/**
 * Computes the next ActiveTimer state for a quick-study preset.
 * Protects any running or paused timer from having its subject/exam/topics overwritten.
 */
export function applyStudyTimerPreset(
  currentTimer: ActiveTimer,
  preset: StudyTimerPresetInput,
): ApplyStudyTimerPresetResult {
  if (currentTimer.status === 'running' || currentTimer.status === 'paused') {
    return { ok: false, reason: 'timer_active' };
  }

  return {
    ok: true,
    next: {
      ...currentTimer,
      exam_id: preset.examId !== undefined ? preset.examId : currentTimer.exam_id,
      subject_id: preset.subjectId !== undefined ? preset.subjectId : currentTimer.subject_id,
      selected_topic_ids: preset.topicIds ?? [],
      study_type: preset.studyType ?? currentTimer.study_type,
      target_review_id: preset.targetReviewId ?? null,
    },
  };
}

/**
 * Returns true strictly when `optimisticTimer` is active AND `dbTimer` from Dexie's
 * useLiveQuery has caught up to the exact same snapshot (`deepEqual`).
 */
export function shouldClearOptimisticTimer(
  optimisticTimer: ActiveTimer | null,
  dbTimer: ActiveTimer | undefined,
): boolean {
  if (optimisticTimer === null || dbTimer === undefined) {
    return false;
  }
  return deepEqual(dbTimer, optimisticTimer);
}
