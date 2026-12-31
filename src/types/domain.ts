export type ScoringMode = 'standard' | 'net_penalty';

export type ScoringView = 'gross' | 'net';

export type StudyType =
  | 'theory_pdf'
  | 'video'
  | 'questions'
  | 'review'
  | 'law'
  | 'mock_exam';

export type InputSource = 'timer' | 'manual';

export type QuestionsMode = 'by_topic' | 'aggregate';

export type CycleMode = 'rounds' | 'deficit';

export type SpacedReviewStatus = 'pending' | 'completed' | 'skipped';

export type ReviewStrategy = 'fixed' | 'adaptive';

export interface SyncableBase {
  id: string;
  updated_at: string;
  deleted_at: string | null;
  is_dirty?: boolean;
}

export interface Exam extends SyncableBase {
  name: string;
  board: string;
  scoring_mode: ScoringMode;
  exam_date: string | null; // YYYY-MM-DD
  is_active: boolean;
}

export interface Subject extends SyncableBase {
  name: string;
  short_name: string;
  color_hex: string;
  is_archived: boolean;
}

export interface Topic extends SyncableBase {
  subject_id: string;
  parent_topic_id: string | null;
  name: string;
  sort_order: number;
}

export interface ExamTopic extends SyncableBase {
  exam_id: string;
  topic_id: string;
  syllabus_code: string | null;
  weight: number;
  theory_completed: boolean;
}

export interface TopicEntry {
  topic_id: string;
  duration_seconds?: number;
  questions_correct: number;
  questions_wrong: number;
  questions_blank: number;
}

export interface StudySession extends SyncableBase {
  exam_id: string | null;
  subject_id: string;
  study_type: StudyType;
  started_at_utc: string; // ISO-8601 UTC
  duration_seconds: number;
  pages_read: number | null;
  notes: string;
  input_source: InputSource;
  topic_entries: TopicEntry[];
  questions_mode: QuestionsMode;
  aggregate_questions_correct: number;
  aggregate_questions_wrong: number;
  aggregate_questions_blank: number;
}

export interface StudyCycle extends SyncableBase {
  exam_id: string | null;
  name: string;
  mode: CycleMode;
  deficit_window_days: number;
  current_round: number;
  round_started_at_utc: string;
  is_active: boolean;
}

export interface CycleItem extends SyncableBase {
  cycle_id: string;
  subject_id: string;
  sort_order: number;
  target_minutes: number;
}

export interface SpacedReview extends SyncableBase {
  topic_id: string;
  origin_session_id: string | null;
  scheduled_for_date: string; // Local YYYY-MM-DD
  interval_days: number;
  step_index: number;
  status: SpacedReviewStatus;
  completed_session_id: string | null;
  completed_at_utc: string | null;
  last_accuracy_pct: number | null;
}

/**
 * Storage & wire shape for AppSettings.
 * Phase 2 review fields are optional for full backward compatibility with Phase 1
 * IndexedDB records and remote settings.json payloads; always read via `normalizeAppSettings`.
 */
export interface AppSettings {
  id: 'global';
  weekly_hours_goal_minutes: number;
  pomodoro_work_minutes: number;
  pomodoro_break_minutes: number;
  default_scoring_view: ScoringView;
  review_strategy?: ReviewStrategy;
  review_fixed_intervals?: number[];
  review_adaptive_low_pct?: number;
  review_adaptive_high_pct?: number;
  review_adaptive_low_multiplier?: number;
  review_adaptive_high_multiplier?: number;
  review_min_days?: number;
  review_max_days?: number;
  review_scoring_basis?: ScoringView;
  auto_schedule_reviews?: boolean;
  updated_at: string;
  is_dirty?: boolean;
}

export interface ResolvedAppSettings {
  id: 'global';
  weekly_hours_goal_minutes: number;
  pomodoro_work_minutes: number;
  pomodoro_break_minutes: number;
  default_scoring_view: ScoringView;
  review_strategy: ReviewStrategy;
  review_fixed_intervals: number[];
  review_adaptive_low_pct: number;
  review_adaptive_high_pct: number;
  review_adaptive_low_multiplier: number;
  review_adaptive_high_multiplier: number;
  review_min_days: number;
  review_max_days: number;
  review_scoring_basis: ScoringView;
  auto_schedule_reviews: boolean;
  updated_at: string;
  is_dirty?: boolean;
}

export interface SyncMeta {
  path: string;
  sha: string | null;
  last_synced_at: string | null;
}

export interface PendingTombstone {
  id: string;
  month_key: string;
  deleted_at: string;
}

export interface LocalKvEntry {
  key: string;
  value: string;
  updated_at: string;
}

export type TimerStatus = 'idle' | 'running' | 'paused';
export type TimerMode = 'free' | 'pomodoro';
export type PomodoroPhase = 'work' | 'break';

export interface ActiveTimer {
  id: 'current';
  status: TimerStatus;
  mode: TimerMode;
  pomodoro_phase: PomodoroPhase;
  started_at_utc: string | null;
  paused_accumulated_ms: number;
  phase_target_ms: number;
  exam_id: string | null;
  subject_id: string | null;
  selected_topic_ids: string[];
  study_type: StudyType;
  target_review_id?: string | null;
  custom_work_minutes?: number | null;
  custom_break_minutes?: number | null;
}

export const STUDY_TYPE_LABELS: Record<StudyType, string> = {
  theory_pdf: 'Teoria (PDF)',
  video: 'Videoaula',
  questions: 'Questões',
  review: 'Revisão',
  law: 'Lei Seca',
  mock_exam: 'Simulado',
};

export const SCORING_MODE_LABELS: Record<ScoringMode, string> = {
  standard: 'Padrão (sem penalidade)',
  net_penalty: 'Líquido (1 errada anula 1 certa)',
};

export const CYCLE_MODE_LABELS: Record<CycleMode, string> = {
  rounds: 'Rodada em Blocos',
  deficit: 'Déficit Percentual',
};

export const DEFAULT_REVIEW_FIXED_INTERVALS: readonly number[] = [1, 7, 15, 30, 60];

export const DEFAULT_APP_SETTINGS: ResolvedAppSettings = {
  id: 'global',
  weekly_hours_goal_minutes: 840, // 14h
  pomodoro_work_minutes: 50,
  pomodoro_break_minutes: 10,
  default_scoring_view: 'gross',
  review_strategy: 'adaptive',
  review_fixed_intervals: [...DEFAULT_REVIEW_FIXED_INTERVALS],
  review_adaptive_low_pct: 70,
  review_adaptive_high_pct: 85,
  review_adaptive_low_multiplier: 0.5,
  review_adaptive_high_multiplier: 1.5,
  review_min_days: 1,
  review_max_days: 90,
  review_scoring_basis: 'gross',
  auto_schedule_reviews: true,
  updated_at: '1970-01-01T00:00:00.000Z',
};

export function normalizeAppSettings(
  raw?: Partial<AppSettings> | null,
): ResolvedAppSettings {
  const validIntervals =
    Array.isArray(raw?.review_fixed_intervals) &&
    raw.review_fixed_intervals.length > 0 &&
    raw.review_fixed_intervals.every((n) => Number.isInteger(n) && n > 0)
      ? [...raw.review_fixed_intervals]
      : [...DEFAULT_APP_SETTINGS.review_fixed_intervals];

  const minDays =
    typeof raw?.review_min_days === 'number' && Number.isFinite(raw.review_min_days) && raw.review_min_days >= 1
      ? Math.floor(raw.review_min_days)
      : DEFAULT_APP_SETTINGS.review_min_days;

  const maxDaysCandidate =
    typeof raw?.review_max_days === 'number' && Number.isFinite(raw.review_max_days) && raw.review_max_days >= 1
      ? Math.floor(raw.review_max_days)
      : DEFAULT_APP_SETTINGS.review_max_days;
  const maxDays = Math.max(minDays, maxDaysCandidate);

  const normalized: ResolvedAppSettings = {
    id: 'global',
    weekly_hours_goal_minutes:
      typeof raw?.weekly_hours_goal_minutes === 'number' &&
      Number.isFinite(raw.weekly_hours_goal_minutes) &&
      raw.weekly_hours_goal_minutes > 0
        ? raw.weekly_hours_goal_minutes
        : DEFAULT_APP_SETTINGS.weekly_hours_goal_minutes,
    pomodoro_work_minutes:
      typeof raw?.pomodoro_work_minutes === 'number' &&
      Number.isFinite(raw.pomodoro_work_minutes) &&
      raw.pomodoro_work_minutes > 0
        ? raw.pomodoro_work_minutes
        : DEFAULT_APP_SETTINGS.pomodoro_work_minutes,
    pomodoro_break_minutes:
      typeof raw?.pomodoro_break_minutes === 'number' &&
      Number.isFinite(raw.pomodoro_break_minutes) &&
      raw.pomodoro_break_minutes > 0
        ? raw.pomodoro_break_minutes
        : DEFAULT_APP_SETTINGS.pomodoro_break_minutes,
    default_scoring_view:
      raw?.default_scoring_view === 'net' || raw?.default_scoring_view === 'gross'
        ? raw.default_scoring_view
        : DEFAULT_APP_SETTINGS.default_scoring_view,
    review_strategy:
      raw?.review_strategy === 'fixed' || raw?.review_strategy === 'adaptive'
        ? raw.review_strategy
        : DEFAULT_APP_SETTINGS.review_strategy,
    review_fixed_intervals: validIntervals,
    review_adaptive_low_pct:
      typeof raw?.review_adaptive_low_pct === 'number' &&
      Number.isFinite(raw.review_adaptive_low_pct)
        ? raw.review_adaptive_low_pct
        : DEFAULT_APP_SETTINGS.review_adaptive_low_pct,
    review_adaptive_high_pct:
      typeof raw?.review_adaptive_high_pct === 'number' &&
      Number.isFinite(raw.review_adaptive_high_pct)
        ? raw.review_adaptive_high_pct
        : DEFAULT_APP_SETTINGS.review_adaptive_high_pct,
    review_adaptive_low_multiplier:
      typeof raw?.review_adaptive_low_multiplier === 'number' &&
      Number.isFinite(raw.review_adaptive_low_multiplier) &&
      raw.review_adaptive_low_multiplier > 0
        ? raw.review_adaptive_low_multiplier
        : DEFAULT_APP_SETTINGS.review_adaptive_low_multiplier,
    review_adaptive_high_multiplier:
      typeof raw?.review_adaptive_high_multiplier === 'number' &&
      Number.isFinite(raw.review_adaptive_high_multiplier) &&
      raw.review_adaptive_high_multiplier > 0
        ? raw.review_adaptive_high_multiplier
        : DEFAULT_APP_SETTINGS.review_adaptive_high_multiplier,
    review_min_days: minDays,
    review_max_days: maxDays,
    review_scoring_basis:
      raw?.review_scoring_basis === 'net' || raw?.review_scoring_basis === 'gross'
        ? raw.review_scoring_basis
        : DEFAULT_APP_SETTINGS.review_scoring_basis,
    auto_schedule_reviews:
      typeof raw?.auto_schedule_reviews === 'boolean'
        ? raw.auto_schedule_reviews
        : DEFAULT_APP_SETTINGS.auto_schedule_reviews,
    updated_at: raw?.updated_at ?? DEFAULT_APP_SETTINGS.updated_at,
  };

  if (raw?.is_dirty !== undefined) {
    normalized.is_dirty = raw.is_dirty;
  }

  return normalized;
}

export const DEFAULT_ACTIVE_TIMER: ActiveTimer = {
  id: 'current',
  status: 'idle',
  mode: 'free',
  pomodoro_phase: 'work',
  started_at_utc: null,
  paused_accumulated_ms: 0,
  phase_target_ms: 50 * 60 * 1000,
  exam_id: null,
  subject_id: null,
  selected_topic_ids: [],
  study_type: 'theory_pdf',
  target_review_id: null,
  custom_work_minutes: null,
  custom_break_minutes: null,
};

export const SUBJECT_COLOR_PALETTE: readonly string[] = [
  '#10b981', // emerald
  '#0ea5e9', // sky
  '#f59e0b', // amber
  '#f43f5e', // rose
  '#8b5cf6', // violet
  '#ef4444', // red
  '#14b8a6', // teal
  '#3b82f6', // blue
  '#f97316', // orange
  '#ec4899', // pink
  '#84cc16', // lime
  '#6366f1', // indigo
  '#eab308', // yellow
  '#06b6d4', // cyan
  '#a855f7', // purple
  '#22c55e', // green
  '#d946ef', // fuchsia
  '#fb7185', // rose-light
  '#0284c7', // sky-deep
  '#64748b', // slate
];

/**
 * Picks the first hex color from `SUBJECT_COLOR_PALETTE` not yet used by any active
 * (`!is_archived && deleted_at === null`) subject; rotates once all 20 are in use.
 */
export function pickNextUnusedSubjectColor(
  subjects: readonly Pick<Subject, 'color_hex' | 'is_archived' | 'deleted_at'>[],
  rotationOffset = 0,
): string {
  const active = subjects.filter((s) => s.deleted_at === null && !s.is_archived);
  const used = new Set(active.map((s) => s.color_hex.trim().toLowerCase()));
  const firstUnused = SUBJECT_COLOR_PALETTE.find((hex) => !used.has(hex.toLowerCase()));
  if (firstUnused) {
    return firstUnused;
  }
  const idx = Math.abs(active.length + rotationOffset) % SUBJECT_COLOR_PALETTE.length;
  return SUBJECT_COLOR_PALETTE[idx];
}
