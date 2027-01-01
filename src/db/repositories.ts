import { db } from './db';
import {
  DEFAULT_ACTIVE_TIMER,
  DEFAULT_APP_SETTINGS,
  SUBJECT_COLOR_PALETTE,
  normalizeAppSettings,
  pickNextUnusedSubjectColor,
  type ActiveTimer,
  type CycleItem,
  type Exam,
  type ExamTopic,
  type ResolvedAppSettings,
  type SpacedReview,
  type StudyCycle,
  type StudySession,
  type Subject,
  type Topic,
} from '../types/domain';
import {
  normalizeCanonicalName,
  type ParsedSyllabusResult,
  type ParsedTopicNode,
} from '../domain/syllabusParser';
import {
  addDaysToDateKey,
  buildInitialReviewPlan,
  calculateNextReview,
  extractTopicAccuracyFromSession,
} from '../domain/reviewEngine';
import { getStartOfLocalDayIsoUtc, toLocalDateKey } from '../domain/streak';
import {
  POMODORO_BREAK_MAX_MINUTES,
  POMODORO_BREAK_MIN_MINUTES,
  POMODORO_EXTEND_STEP_MS,
  POMODORO_WORK_MAX_MINUTES,
  POMODORO_WORK_MIN_MINUTES,
  clampInt,
  computeExtendedPhaseTarget,
  getPomodoroPhaseTargetMs,
  resolvePomodoroMinutes,
} from '../domain/pomodoro';

export function nowUtcIso(): string {
  return new Date().toISOString();
}

export function createUuid(): string {
  return crypto.randomUUID();
}

export function monthKeyFromIso(isoUtc: string): string {
  return isoUtc.slice(0, 7);
}

/**
 * Ensures singleton records exist locally without marking default settings dirty on first boot.
 */
export async function ensureInitialRecords(): Promise<void> {
  await db.transaction('rw', [db.app_settings, db.active_timer], async () => {
    const existingSettings = await db.app_settings.get('global');
    if (!existingSettings) {
      await db.app_settings.put({ ...DEFAULT_APP_SETTINGS, is_dirty: false });
    }

    const existingTimer = await db.active_timer.get('current');
    if (!existingTimer) {
      await db.active_timer.put({ ...DEFAULT_ACTIVE_TIMER });
    }
  });
}

// ============================================================================
// EXAMS
// ============================================================================

export type ExamInput = Pick<Exam, 'name' | 'board' | 'scoring_mode' | 'exam_date' | 'is_active'>;

export async function createExam(input: ExamInput): Promise<Exam> {
  const exam: Exam = {
    id: createUuid(),
    name: input.name.trim(),
    board: input.board.trim(),
    scoring_mode: input.scoring_mode,
    exam_date: input.exam_date || null,
    is_active: input.is_active,
    updated_at: nowUtcIso(),
    deleted_at: null,
    is_dirty: true,
  };
  await db.exams.put(exam);
  return exam;
}

export async function updateExam(id: string, patch: Partial<ExamInput>): Promise<Exam | undefined> {
  const existing = await db.exams.get(id);
  if (!existing) return undefined;
  const updated: Exam = {
    ...existing,
    ...patch,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    board: patch.board !== undefined ? patch.board.trim() : existing.board,
    updated_at: nowUtcIso(),
    is_dirty: true,
  };
  await db.exams.put(updated);
  return updated;
}

export async function softDeleteExam(id: string): Promise<void> {
  const ts = nowUtcIso();
  await db.transaction('rw', [db.exams, db.exam_topics], async () => {
    const existing = await db.exams.get(id);
    if (existing && existing.deleted_at === null) {
      await db.exams.put({
        ...existing,
        deleted_at: ts,
        updated_at: ts,
        is_dirty: true,
      });
    }

    const linked = await db.exam_topics.where('exam_id').equals(id).toArray();
    for (const et of linked) {
      if (et.deleted_at === null) {
        await db.exam_topics.put({
          ...et,
          deleted_at: ts,
          updated_at: ts,
          is_dirty: true,
        });
      }
    }
  });
}

// ============================================================================
// SUBJECTS
// ============================================================================

export type SubjectInput = Pick<Subject, 'name' | 'short_name' | 'color_hex' | 'is_archived'>;

export function deriveShortName(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && !['de', 'da', 'do', 'das', 'dos', 'e', 'em'].includes(w.toLowerCase()));
  if (words.length === 0) return name.trim().slice(0, 4).toUpperCase() || 'MAT';
  if (words.length === 1) return words[0].slice(0, 4).toUpperCase();
  return words
    .slice(0, 4)
    .map((w) => w[0].toUpperCase())
    .join('');
}

export async function createSubject(input: SubjectInput): Promise<Subject> {
  const name = input.name.trim();
  const subject: Subject = {
    id: createUuid(),
    name,
    short_name: input.short_name.trim() || deriveShortName(name),
    color_hex: input.color_hex || SUBJECT_COLOR_PALETTE[0],
    is_archived: input.is_archived,
    updated_at: nowUtcIso(),
    deleted_at: null,
    is_dirty: true,
  };
  await db.subjects.put(subject);
  return subject;
}

export async function updateSubject(
  id: string,
  patch: Partial<SubjectInput>,
): Promise<Subject | undefined> {
  const existing = await db.subjects.get(id);
  if (!existing) return undefined;
  const updated: Subject = {
    ...existing,
    ...patch,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    short_name: patch.short_name !== undefined ? patch.short_name.trim() : existing.short_name,
    updated_at: nowUtcIso(),
    is_dirty: true,
  };
  await db.subjects.put(updated);
  return updated;
}

export async function softDeleteSubject(id: string): Promise<void> {
  const ts = nowUtcIso();
  await db.transaction('rw', [db.subjects, db.topics, db.exam_topics], async () => {
    const existing = await db.subjects.get(id);
    if (existing && existing.deleted_at === null) {
      await db.subjects.put({
        ...existing,
        deleted_at: ts,
        updated_at: ts,
        is_dirty: true,
      });
    }

    const subjectTopics = await db.topics.where('subject_id').equals(id).toArray();
    const topicIds = new Set<string>();
    for (const topic of subjectTopics) {
      topicIds.add(topic.id);
      if (topic.deleted_at === null) {
        await db.topics.put({
          ...topic,
          deleted_at: ts,
          updated_at: ts,
          is_dirty: true,
        });
      }
    }

    if (topicIds.size > 0) {
      const allLinks = await db.exam_topics.toArray();
      for (const link of allLinks) {
        if (topicIds.has(link.topic_id) && link.deleted_at === null) {
          await db.exam_topics.put({
            ...link,
            deleted_at: ts,
            updated_at: ts,
            is_dirty: true,
          });
        }
      }
    }
  });
}

// ============================================================================
// TOPICS (N-level tree)
// ============================================================================

export type TopicInput = Pick<Topic, 'subject_id' | 'parent_topic_id' | 'name' | 'sort_order'>;

export async function createTopic(input: Omit<TopicInput, 'sort_order'> & { sort_order?: number }): Promise<Topic> {
  let sortOrder = input.sort_order;
  if (sortOrder === undefined) {
    const siblings = await db.topics
      .where('subject_id')
      .equals(input.subject_id)
      .filter((t) => t.deleted_at === null && t.parent_topic_id === input.parent_topic_id)
      .toArray();
    sortOrder = siblings.reduce((max, t) => Math.max(max, t.sort_order), -1) + 1;
  }

  const topic: Topic = {
    id: createUuid(),
    subject_id: input.subject_id,
    parent_topic_id: input.parent_topic_id,
    name: input.name.trim(),
    sort_order: sortOrder,
    updated_at: nowUtcIso(),
    deleted_at: null,
    is_dirty: true,
  };
  await db.topics.put(topic);
  return topic;
}

export async function updateTopic(
  id: string,
  patch: Partial<Pick<Topic, 'name' | 'parent_topic_id' | 'sort_order'>>,
): Promise<Topic | undefined> {
  const existing = await db.topics.get(id);
  if (!existing) return undefined;
  const updated: Topic = {
    ...existing,
    ...patch,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    updated_at: nowUtcIso(),
    is_dirty: true,
  };
  await db.topics.put(updated);
  return updated;
}

export async function softDeleteTopic(id: string): Promise<void> {
  const ts = nowUtcIso();
  await db.transaction('rw', [db.topics, db.exam_topics], async () => {
    const target = await db.topics.get(id);
    if (!target) return;

    const subjectTopics = await db.topics.where('subject_id').equals(target.subject_id).toArray();
    const toDelete = new Set<string>([id]);
    let expanded = true;

    while (expanded) {
      expanded = false;
      for (const t of subjectTopics) {
        if (t.parent_topic_id && toDelete.has(t.parent_topic_id) && !toDelete.has(t.id)) {
          toDelete.add(t.id);
          expanded = true;
        }
      }
    }

    for (const t of subjectTopics) {
      if (toDelete.has(t.id) && t.deleted_at === null) {
        await db.topics.put({
          ...t,
          deleted_at: ts,
          updated_at: ts,
          is_dirty: true,
        });
      }
    }

    const links = await db.exam_topics.toArray();
    for (const link of links) {
      if (toDelete.has(link.topic_id) && link.deleted_at === null) {
        await db.exam_topics.put({
          ...link,
          deleted_at: ts,
          updated_at: ts,
          is_dirty: true,
        });
      }
    }
  });
}

// ============================================================================
// EXAM TOPICS
// ============================================================================

export async function linkTopicToExam(input: {
  exam_id: string;
  topic_id: string;
  syllabus_code?: string | null;
  weight?: number;
  theory_completed?: boolean;
}): Promise<ExamTopic> {
  const ts = nowUtcIso();
  const existing = await db.exam_topics
    .where('[exam_id+topic_id]')
    .equals([input.exam_id, input.topic_id])
    .first();

  if (existing) {
    const revived: ExamTopic = {
      ...existing,
      syllabus_code:
        input.syllabus_code !== undefined ? input.syllabus_code : existing.syllabus_code,
      weight: input.weight !== undefined ? input.weight : existing.weight,
      theory_completed:
        input.theory_completed !== undefined
          ? input.theory_completed
          : existing.deleted_at !== null
            ? false
            : existing.theory_completed,
      deleted_at: null,
      updated_at: ts,
      is_dirty: true,
    };
    await db.exam_topics.put(revived);
    return revived;
  }

  const created: ExamTopic = {
    id: createUuid(),
    exam_id: input.exam_id,
    topic_id: input.topic_id,
    syllabus_code: input.syllabus_code ?? null,
    weight: input.weight ?? 1,
    theory_completed: input.theory_completed ?? false,
    updated_at: ts,
    deleted_at: null,
    is_dirty: true,
  };
  await db.exam_topics.put(created);
  return created;
}

export async function updateExamTopic(
  id: string,
  patch: Partial<Pick<ExamTopic, 'syllabus_code' | 'weight' | 'theory_completed'>>,
): Promise<ExamTopic | undefined> {
  const existing = await db.exam_topics.get(id);
  if (!existing) return undefined;
  const updated: ExamTopic = {
    ...existing,
    ...patch,
    updated_at: nowUtcIso(),
    is_dirty: true,
  };
  await db.exam_topics.put(updated);
  return updated;
}

export async function unlinkExamTopic(id: string): Promise<void> {
  const existing = await db.exam_topics.get(id);
  if (!existing || existing.deleted_at !== null) return;
  const ts = nowUtcIso();
  await db.exam_topics.put({
    ...existing,
    deleted_at: ts,
    updated_at: ts,
    is_dirty: true,
  });
}

// ============================================================================
// STUDY SESSIONS
// ============================================================================

export type StudySessionInput = Omit<
  StudySession,
  'id' | 'updated_at' | 'deleted_at' | 'is_dirty'
>;

function sanitizeNonNegInt(value: number, fallback = 0): number {
  if (!Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}

function sanitizeCycleMinutes(value: number, fallback = 60): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(5, Math.round(value));
}

export interface SaveSessionCycleOptions {
  rewindCycleId?: string | null;
}

function buildNewStudySession(input: StudySessionInput, ts: string): StudySession {
  return {
    ...input,
    duration_seconds: sanitizeNonNegInt(input.duration_seconds, 0),
    pages_read: input.pages_read === null ? null : sanitizeNonNegInt(input.pages_read, 0),
    topic_entries: input.topic_entries.map((te) => ({
      ...te,
      duration_seconds:
        te.duration_seconds !== undefined ? sanitizeNonNegInt(te.duration_seconds, 0) : undefined,
      questions_correct: sanitizeNonNegInt(te.questions_correct, 0),
      questions_wrong: sanitizeNonNegInt(te.questions_wrong, 0),
      questions_blank: sanitizeNonNegInt(te.questions_blank, 0),
    })),
    aggregate_questions_correct: sanitizeNonNegInt(input.aggregate_questions_correct, 0),
    aggregate_questions_wrong: sanitizeNonNegInt(input.aggregate_questions_wrong, 0),
    aggregate_questions_blank: sanitizeNonNegInt(input.aggregate_questions_blank, 0),
    id: createUuid(),
    updated_at: ts,
    deleted_at: null,
    is_dirty: true,
  };
}

async function rewindCycleIfNeededInTx(
  cycleId: string,
  sessionStartedAtUtc: string,
  ts: string,
): Promise<void> {
  const cycle = await db.study_cycles.get(cycleId);
  if (cycle && cycle.deleted_at === null) {
    const sessionMs = Date.parse(sessionStartedAtUtc);
    const cycleMs = Date.parse(cycle.round_started_at_utc);
    if (!Number.isNaN(sessionMs) && (Number.isNaN(cycleMs) || sessionMs < cycleMs)) {
      await db.study_cycles.put({
        ...cycle,
        round_started_at_utc: sessionStartedAtUtc,
        updated_at: ts,
        is_dirty: true,
      });
    }
  }
}

export async function createStudySession(
  input: StudySessionInput,
  options?: SaveSessionCycleOptions,
): Promise<StudySession> {
  const ts = nowUtcIso();
  const session = buildNewStudySession(input, ts);

  if (options?.rewindCycleId) {
    const cycleId = options.rewindCycleId;
    await db.transaction('rw', [db.study_sessions, db.study_cycles], async () => {
      await db.study_sessions.put(session);
      await rewindCycleIfNeededInTx(cycleId, session.started_at_utc, ts);
    });
  } else {
    await db.study_sessions.put(session);
  }
  return session;
}

/**
 * Updates an existing study session.
 * When `started_at_utc` changes month (`YYYY-MM`), records a `pending_tombstones` entry
 * for the old month and assigns a strictly newer `updated_at` (+1ms) to the moved session
 * so LWW merges tombstone the old monthly JSON file and upsert the new monthly JSON file without duplication.
 */
export async function updateStudySession(
  id: string,
  patch: Partial<StudySessionInput>,
  options?: SaveSessionCycleOptions,
): Promise<StudySession | undefined> {
  return db.transaction(
    'rw',
    [db.study_sessions, db.pending_tombstones, db.study_cycles],
    async () => {
      const existing = await db.study_sessions.get(id);
      if (!existing) return undefined;

      const nextStartedAt = patch.started_at_utc ?? existing.started_at_utc;
      const oldMonth = monthKeyFromIso(existing.started_at_utc);
      const newMonth = monthKeyFromIso(nextStartedAt);

      const existingMs = Date.parse(existing.updated_at);
      const nowMs = Date.now();
      let nextUpdatedAt = new Date(
        Number.isFinite(existingMs) && existingMs >= nowMs ? existingMs + 1 : nowMs,
      ).toISOString();

      if (oldMonth !== newMonth) {
        const baseMs = Number.isFinite(existingMs) && existingMs >= nowMs ? existingMs + 1 : nowMs;
        const tombstoneTs = new Date(baseMs).toISOString();
        nextUpdatedAt = new Date(baseMs + 1).toISOString();

        await db.pending_tombstones.put({
          id: existing.id,
          month_key: oldMonth,
          deleted_at: tombstoneTs,
        });

        // If the session was moved back into a previously tombstoned month before sync, clear that stale tombstone
        await db.pending_tombstones.delete([existing.id, newMonth]);
      }

      const updated: StudySession = {
        ...existing,
        ...patch,
        duration_seconds:
          patch.duration_seconds !== undefined
            ? sanitizeNonNegInt(patch.duration_seconds, existing.duration_seconds)
            : existing.duration_seconds,
        pages_read:
          patch.pages_read !== undefined
            ? patch.pages_read === null
              ? null
              : sanitizeNonNegInt(patch.pages_read, 0)
            : existing.pages_read,
        aggregate_questions_correct:
          patch.aggregate_questions_correct !== undefined
            ? sanitizeNonNegInt(patch.aggregate_questions_correct, 0)
            : existing.aggregate_questions_correct,
        aggregate_questions_wrong:
          patch.aggregate_questions_wrong !== undefined
            ? sanitizeNonNegInt(patch.aggregate_questions_wrong, 0)
            : existing.aggregate_questions_wrong,
        aggregate_questions_blank:
          patch.aggregate_questions_blank !== undefined
            ? sanitizeNonNegInt(patch.aggregate_questions_blank, 0)
            : existing.aggregate_questions_blank,
        started_at_utc: nextStartedAt,
        updated_at: nextUpdatedAt,
        is_dirty: true,
      };

      await db.study_sessions.put(updated);

      if (options?.rewindCycleId) {
        const cycle = await db.study_cycles.get(options.rewindCycleId);
        if (cycle && cycle.deleted_at === null) {
          const sessionMs = Date.parse(updated.started_at_utc);
          const cycleMs = Date.parse(cycle.round_started_at_utc);
          if (!Number.isNaN(sessionMs) && (Number.isNaN(cycleMs) || sessionMs < cycleMs)) {
            await db.study_cycles.put({
              ...cycle,
              round_started_at_utc: updated.started_at_utc,
              updated_at: nowUtcIso(),
              is_dirty: true,
            });
          }
        }
      }

      return updated;
    },
  );
}

export async function softDeleteStudySession(id: string): Promise<StudySession | undefined> {
  const existing = await db.study_sessions.get(id);
  if (!existing) return undefined;
  const ts = nowUtcIso();
  const deleted: StudySession = {
    ...existing,
    deleted_at: ts,
    updated_at: ts,
    is_dirty: true,
  };
  await db.study_sessions.put(deleted);
  return deleted;
}

export async function restoreStudySession(id: string): Promise<StudySession | undefined> {
  const existing = await db.study_sessions.get(id);
  if (!existing) return undefined;
  const restored: StudySession = {
    ...existing,
    deleted_at: null,
    updated_at: nowUtcIso(),
    is_dirty: true,
  };
  await db.study_sessions.put(restored);
  return restored;
}

// ============================================================================
// APP SETTINGS & ACTIVE TIMER
// ============================================================================

export type AppSettingsPatch = Partial<
  Omit<ResolvedAppSettings, 'id' | 'updated_at' | 'is_dirty'>
>;

export async function updateAppSettings(patch: AppSettingsPatch): Promise<ResolvedAppSettings> {
  const existing = normalizeAppSettings(await db.app_settings.get('global'));
  const updated: ResolvedAppSettings = normalizeAppSettings({
    ...existing,
    ...patch,
    id: 'global',
    updated_at: nowUtcIso(),
    is_dirty: true,
  });
  await db.app_settings.put(updated);
  return updated;
}

export async function saveActiveTimer(timer: ActiveTimer): Promise<void> {
  await db.active_timer.put({ ...timer, id: 'current' });
}

export async function resetActiveTimer(workMinutes = 50): Promise<ActiveTimer> {
  const safeWork = clampInt(workMinutes, POMODORO_WORK_MIN_MINUTES, POMODORO_WORK_MAX_MINUTES, 50);
  const fresh: ActiveTimer = {
    ...DEFAULT_ACTIVE_TIMER,
    phase_target_ms: safeWork * 60 * 1000,
    target_review_id: null,
    custom_work_minutes: null,
    custom_break_minutes: null,
  };
  await db.active_timer.put(fresh);
  return fresh;
}

/**
 * Applies or clears a local-only Pomodoro session override on `active_timer` while `status === 'idle'`.
 * Never mutates `app_settings` and never sets `is_dirty`.
 */
export async function applyPomodoroSessionOverride(
  workMinutes: number | null,
  breakMinutes: number | null,
): Promise<ActiveTimer> {
  const current: ActiveTimer = (await db.active_timer.get('current')) ?? { ...DEFAULT_ACTIVE_TIMER };
  if (current.status !== 'idle') {
    return current;
  }

  const appSettings = normalizeAppSettings(await db.app_settings.get('global'));
  const defaults = resolvePomodoroMinutes(
    { custom_work_minutes: null, custom_break_minutes: null },
    appSettings,
  );

  let nextCustomWork: number | null = null;
  let nextCustomBreak: number | null = null;

  if (workMinutes !== null || breakMinutes !== null) {
    const clampedWork =
      workMinutes !== null && Number.isFinite(workMinutes)
        ? clampInt(workMinutes, POMODORO_WORK_MIN_MINUTES, POMODORO_WORK_MAX_MINUTES, defaults.defaultWorkMinutes)
        : defaults.defaultWorkMinutes;
    const clampedBreak =
      breakMinutes !== null && Number.isFinite(breakMinutes)
        ? clampInt(breakMinutes, POMODORO_BREAK_MIN_MINUTES, POMODORO_BREAK_MAX_MINUTES, defaults.defaultBreakMinutes)
        : defaults.defaultBreakMinutes;

    if (clampedWork !== defaults.defaultWorkMinutes || clampedBreak !== defaults.defaultBreakMinutes) {
      nextCustomWork = clampedWork;
      nextCustomBreak = clampedBreak;
    }
  }

  const resolved = resolvePomodoroMinutes(
    { custom_work_minutes: nextCustomWork, custom_break_minutes: nextCustomBreak },
    appSettings,
  );

  const next: ActiveTimer = {
    ...current,
    id: 'current',
    custom_work_minutes: nextCustomWork,
    custom_break_minutes: nextCustomBreak,
    phase_target_ms: getPomodoroPhaseTargetMs(current.pomodoro_phase, resolved),
  };

  await db.active_timer.put(next);
  return next;
}

/**
 * Extends the active or paused Pomodoro phase target by `incrementMs` (default +5 min, capped at 240 min)
 * without pausing or altering `started_at_utc` or `paused_accumulated_ms`.
 */
export async function extendActivePomodoroPhase(
  incrementMs = POMODORO_EXTEND_STEP_MS,
  nowMs = Date.now(),
): Promise<{ timer: ActiveTimer; remainingMs: number; capped: boolean }> {
  const current: ActiveTimer = (await db.active_timer.get('current')) ?? { ...DEFAULT_ACTIVE_TIMER };
  if (current.mode !== 'pomodoro' || current.status === 'idle') {
    return { timer: current, remainingMs: 0, capped: false };
  }

  const pausedBase =
    Number.isFinite(current.paused_accumulated_ms) && current.paused_accumulated_ms > 0
      ? current.paused_accumulated_ms
      : 0;
  let elapsedMs = pausedBase;
  if (current.status === 'running' && current.started_at_utc) {
    const startedMs = Date.parse(current.started_at_utc);
    if (!Number.isNaN(startedMs)) {
      elapsedMs = pausedBase + Math.max(0, nowMs - startedMs);
    }
  }

  const { nextPhaseTargetMs, remainingMs, capped } = computeExtendedPhaseTarget(
    current.phase_target_ms,
    elapsedMs,
    incrementMs,
  );

  const next: ActiveTimer = {
    ...current,
    id: 'current',
    phase_target_ms: nextPhaseTargetMs,
  };

  if (nextPhaseTargetMs !== current.phase_target_ms) {
    await db.active_timer.put(next);
  }

  return { timer: next, remainingMs, capped };
}

// ============================================================================
// STUDY CYCLES & CYCLE ITEMS (Phase 2)
// ============================================================================

export type StudyCycleInput = Pick<
  StudyCycle,
  'exam_id' | 'name' | 'mode' | 'deficit_window_days' | 'is_active'
> & {
  round_started_at_utc?: string;
};

export async function createStudyCycle(input: StudyCycleInput): Promise<StudyCycle> {
  const ts = nowUtcIso();
  const validCustomStart =
    input.round_started_at_utc && !Number.isNaN(Date.parse(input.round_started_at_utc))
      ? new Date(Date.parse(input.round_started_at_utc)).toISOString()
      : getStartOfLocalDayIsoUtc();

  const created: StudyCycle = {
    id: createUuid(),
    exam_id: input.exam_id || null,
    name: input.name.trim(),
    mode: input.mode,
    deficit_window_days: sanitizeNonNegInt(input.deficit_window_days, 14),
    current_round: 1,
    round_started_at_utc: validCustomStart,
    is_active: input.is_active,
    updated_at: ts,
    deleted_at: null,
    is_dirty: true,
  };

  await db.transaction('rw', [db.study_cycles], async () => {
    if (created.is_active) {
      const existing = await db.study_cycles.toArray();
      for (const c of existing) {
        if (c.deleted_at === null && c.is_active) {
          await db.study_cycles.put({
            ...c,
            is_active: false,
            updated_at: ts,
            is_dirty: true,
          });
        }
      }
    }
    await db.study_cycles.put(created);
  });

  return created;
}

export async function updateStudyCycle(
  id: string,
  patch: Partial<
    Pick<
      StudyCycle,
      | 'exam_id'
      | 'name'
      | 'mode'
      | 'deficit_window_days'
      | 'current_round'
      | 'round_started_at_utc'
      | 'is_active'
    >
  >,
): Promise<StudyCycle | undefined> {
  return db.transaction('rw', [db.study_cycles], async () => {
    const existing = await db.study_cycles.get(id);
    if (!existing) return undefined;
    const ts = nowUtcIso();

    if (patch.is_active === true && !existing.is_active) {
      const all = await db.study_cycles.toArray();
      for (const c of all) {
        if (c.id !== id && c.deleted_at === null && c.is_active) {
          await db.study_cycles.put({
            ...c,
            is_active: false,
            updated_at: ts,
            is_dirty: true,
          });
        }
      }
    }

    const nextRoundStart =
      patch.round_started_at_utc !== undefined &&
      !Number.isNaN(Date.parse(patch.round_started_at_utc))
        ? new Date(Date.parse(patch.round_started_at_utc)).toISOString()
        : existing.round_started_at_utc;

    const updated: StudyCycle = {
      ...existing,
      ...patch,
      name: patch.name !== undefined ? patch.name.trim() : existing.name,
      deficit_window_days:
        patch.deficit_window_days !== undefined
          ? sanitizeNonNegInt(patch.deficit_window_days, existing.deficit_window_days)
          : existing.deficit_window_days,
      round_started_at_utc: nextRoundStart,
      updated_at: ts,
      is_dirty: true,
    };
    await db.study_cycles.put(updated);
    return updated;
  });
}

export async function setActiveStudyCycle(id: string): Promise<void> {
  await updateStudyCycle(id, { is_active: true });
}

export async function advanceStudyCycleRound(id: string): Promise<StudyCycle | undefined> {
  const existing = await db.study_cycles.get(id);
  if (!existing || existing.deleted_at !== null) return undefined;
  const ts = nowUtcIso();
  const updated: StudyCycle = {
    ...existing,
    current_round: Math.max(1, sanitizeNonNegInt(existing.current_round, 1)) + 1,
    round_started_at_utc: ts,
    updated_at: ts,
    is_dirty: true,
  };
  await db.study_cycles.put(updated);
  return updated;
}

export async function softDeleteStudyCycle(id: string): Promise<void> {
  const ts = nowUtcIso();
  await db.transaction('rw', [db.study_cycles, db.cycle_items], async () => {
    const existing = await db.study_cycles.get(id);
    if (existing && existing.deleted_at === null) {
      await db.study_cycles.put({
        ...existing,
        is_active: false,
        deleted_at: ts,
        updated_at: ts,
        is_dirty: true,
      });
    }

    const items = await db.cycle_items.where('cycle_id').equals(id).toArray();
    for (const item of items) {
      if (item.deleted_at === null) {
        await db.cycle_items.put({
          ...item,
          deleted_at: ts,
          updated_at: ts,
          is_dirty: true,
        });
      }
    }

    // Activate another available cycle if the deleted one was active
    if (existing?.is_active) {
      const remaining = (await db.study_cycles.toArray()).filter(
        (c) => c.deleted_at === null && c.id !== id,
      );
      if (remaining.length > 0 && !remaining.some((c) => c.is_active)) {
        await db.study_cycles.put({
          ...remaining[0],
          is_active: true,
          updated_at: ts,
          is_dirty: true,
        });
      }
    }
  });
}

export async function addCycleItem(input: {
  cycle_id: string;
  subject_id: string;
  target_minutes: number;
  sort_order?: number;
}): Promise<CycleItem> {
  let sortOrder = input.sort_order;
  if (sortOrder === undefined) {
    const siblings = await db.cycle_items
      .where('cycle_id')
      .equals(input.cycle_id)
      .filter((i) => i.deleted_at === null)
      .toArray();
    sortOrder = siblings.reduce((max, i) => Math.max(max, i.sort_order), -1) + 1;
  }

  const item: CycleItem = {
    id: createUuid(),
    cycle_id: input.cycle_id,
    subject_id: input.subject_id,
    sort_order: sortOrder,
    target_minutes: sanitizeCycleMinutes(input.target_minutes, 60),
    updated_at: nowUtcIso(),
    deleted_at: null,
    is_dirty: true,
  };
  await db.cycle_items.put(item);
  return item;
}

export async function updateCycleItem(
  id: string,
  patch: Partial<Pick<CycleItem, 'subject_id' | 'target_minutes' | 'sort_order'>>,
): Promise<CycleItem | undefined> {
  const existing = await db.cycle_items.get(id);
  if (!existing) return undefined;
  const updated: CycleItem = {
    ...existing,
    ...patch,
    target_minutes:
      patch.target_minutes !== undefined
        ? sanitizeCycleMinutes(patch.target_minutes, existing.target_minutes)
        : existing.target_minutes,
    updated_at: nowUtcIso(),
    is_dirty: true,
  };
  await db.cycle_items.put(updated);
  return updated;
}

export async function reorderCycleItems(
  cycleId: string,
  orderedItemIds: readonly string[],
): Promise<void> {
  const ts = nowUtcIso();
  await db.transaction('rw', [db.cycle_items], async () => {
    const items = await db.cycle_items.where('cycle_id').equals(cycleId).toArray();
    const byId = new Map(items.map((i) => [i.id, i]));
    for (let idx = 0; idx < orderedItemIds.length; idx += 1) {
      const item = byId.get(orderedItemIds[idx]);
      if (item && item.deleted_at === null && item.sort_order !== idx) {
        await db.cycle_items.put({
          ...item,
          sort_order: idx,
          updated_at: ts,
          is_dirty: true,
        });
      }
    }
  });
}

export async function softDeleteCycleItem(id: string): Promise<void> {
  const existing = await db.cycle_items.get(id);
  if (!existing || existing.deleted_at !== null) return;
  const ts = nowUtcIso();
  await db.cycle_items.put({
    ...existing,
    deleted_at: ts,
    updated_at: ts,
    is_dirty: true,
  });
}

// ============================================================================
// SPACED REVIEWS (Phase 2)
// ============================================================================

export async function scheduleInitialReview(input: {
  topic_id: string;
  origin_session_id: string | null;
  session_local_date: string;
  settings?: ResolvedAppSettings;
}): Promise<SpacedReview> {
  return db.transaction('rw', [db.spaced_reviews, db.app_settings], async () => {
    const existingPending = await db.spaced_reviews
      .where('topic_id')
      .equals(input.topic_id)
      .filter((r) => r.deleted_at === null && r.status === 'pending')
      .first();

    // Anti-duplicity guard: never create two pending reviews for the same topic_id
    if (existingPending) {
      return existingPending;
    }

    const resolvedSettings =
      input.settings ?? normalizeAppSettings(await db.app_settings.get('global'));
    const plan = buildInitialReviewPlan(input.session_local_date, resolvedSettings);
    const ts = nowUtcIso();

    const created: SpacedReview = {
      id: createUuid(),
      topic_id: input.topic_id,
      origin_session_id: input.origin_session_id,
      scheduled_for_date: plan.scheduled_for_date,
      interval_days: plan.interval_days,
      step_index: plan.step_index,
      status: 'pending',
      completed_session_id: null,
      completed_at_utc: null,
      last_accuracy_pct: null,
      updated_at: ts,
      deleted_at: null,
      is_dirty: true,
    };

    await db.spaced_reviews.put(created);
    return created;
  });
}

export async function completeReviewAndScheduleNext(input: {
  review_id: string;
  completed_session_id: string | null;
  session_local_date: string;
  accuracy_pct: number | null;
  settings?: ResolvedAppSettings;
}): Promise<{ completed: SpacedReview; next: SpacedReview } | undefined> {
  return db.transaction('rw', [db.spaced_reviews, db.app_settings], async () => {
    const existing = await db.spaced_reviews.get(input.review_id);
    if (!existing || existing.deleted_at !== null || existing.status !== 'pending') {
      return undefined;
    }

    const resolvedSettings =
      input.settings ?? normalizeAppSettings(await db.app_settings.get('global'));
    const ts = nowUtcIso();

    const completed: SpacedReview = {
      ...existing,
      status: 'completed',
      completed_session_id: input.completed_session_id,
      completed_at_utc: ts,
      last_accuracy_pct: input.accuracy_pct,
      updated_at: ts,
      is_dirty: true,
    };
    await db.spaced_reviews.put(completed);

    // Check guard against any other pending review for this topic
    const otherPending = await db.spaced_reviews
      .where('topic_id')
      .equals(existing.topic_id)
      .filter((r) => r.deleted_at === null && r.status === 'pending' && r.id !== existing.id)
      .first();
    if (otherPending) {
      return { completed, next: otherPending };
    }

    const nextPlan = calculateNextReview(
      existing,
      input.session_local_date,
      input.accuracy_pct,
      resolvedSettings,
    );

    const next: SpacedReview = {
      id: createUuid(),
      topic_id: existing.topic_id,
      origin_session_id: input.completed_session_id ?? existing.origin_session_id,
      scheduled_for_date: nextPlan.scheduled_for_date,
      interval_days: nextPlan.interval_days,
      step_index: nextPlan.step_index,
      status: 'pending',
      completed_session_id: null,
      completed_at_utc: null,
      last_accuracy_pct: input.accuracy_pct,
      updated_at: ts,
      deleted_at: null,
      is_dirty: true,
    };
    await db.spaced_reviews.put(next);

    return { completed, next };
  });
}

export async function skipSpacedReview(
  reviewId: string,
  postponeDays?: number | null,
  todayDateKey: string = toLocalDateKey(new Date()),
): Promise<{ skipped: SpacedReview; postponed?: SpacedReview } | undefined> {
  return db.transaction('rw', [db.spaced_reviews], async () => {
    const existing = await db.spaced_reviews.get(reviewId);
    if (!existing || existing.deleted_at !== null || existing.status !== 'pending') {
      return undefined;
    }

    const ts = nowUtcIso();
    const skipped: SpacedReview = {
      ...existing,
      status: 'skipped',
      completed_at_utc: ts,
      updated_at: ts,
      is_dirty: true,
    };
    await db.spaced_reviews.put(skipped);

    if (postponeDays && Number.isFinite(postponeDays) && postponeDays > 0) {
      const otherPending = await db.spaced_reviews
        .where('topic_id')
        .equals(existing.topic_id)
        .filter((r) => r.deleted_at === null && r.status === 'pending' && r.id !== existing.id)
        .first();
      if (otherPending) {
        return { skipped, postponed: otherPending };
      }

      const postponed: SpacedReview = {
        id: createUuid(),
        topic_id: existing.topic_id,
        origin_session_id: existing.origin_session_id,
        scheduled_for_date: addDaysToDateKey(todayDateKey, Math.floor(postponeDays)),
        interval_days: existing.interval_days,
        step_index: existing.step_index,
        status: 'pending',
        completed_session_id: null,
        completed_at_utc: null,
        last_accuracy_pct: existing.last_accuracy_pct,
        updated_at: ts,
        deleted_at: null,
        is_dirty: true,
      };
      await db.spaced_reviews.put(postponed);
      return { skipped, postponed };
    }

    return { skipped };
  });
}

export async function applyBatchReschedule(
  assignments: ReadonlyArray<{ reviewId: string; newDate: string }>,
): Promise<number> {
  if (assignments.length === 0) return 0;
  const ts = nowUtcIso();
  let updatedCount = 0;

  await db.transaction('rw', [db.spaced_reviews], async () => {
    for (const a of assignments) {
      const existing = await db.spaced_reviews.get(a.reviewId);
      if (existing && existing.deleted_at === null && existing.status === 'pending') {
        await db.spaced_reviews.put({
          ...existing,
          scheduled_for_date: a.newDate,
          updated_at: ts,
          is_dirty: true,
        });
        updatedCount += 1;
      }
    }
  });

  return updatedCount;
}

async function applySessionReviewActionsInTx(input: {
  session: StudySession;
  completePendingTopicIds: readonly string[];
  scheduleNewTopicIds: readonly string[];
  targetReviewId?: string | null;
  resolvedSettings: ResolvedAppSettings;
  ts: string;
}): Promise<{ completedCount: number; scheduledCount: number }> {
  const {
    session,
    completePendingTopicIds,
    scheduleNewTopicIds,
    targetReviewId,
    resolvedSettings,
    ts,
  } = input;

  if (completePendingTopicIds.length === 0 && scheduleNewTopicIds.length === 0) {
    return { completedCount: 0, scheduledCount: 0 };
  }

  const parsedDate = new Date(session.started_at_utc);
  const sessionLocalDate = Number.isNaN(parsedDate.getTime())
    ? toLocalDateKey(new Date())
    : toLocalDateKey(parsedDate);

  const completeSet = new Set(completePendingTopicIds);
  const scheduleSet = new Set(scheduleNewTopicIds);
  const allTargetTopicIds = Array.from(new Set([...completeSet, ...scheduleSet]));

  // Single indexed query for all involved topics instead of N sequential queries
  const existingPendingRows = await db.spaced_reviews
    .where('topic_id')
    .anyOf(allTargetTopicIds)
    .filter((r) => r.deleted_at === null && r.status === 'pending')
    .toArray();

  const pendingByTopicId = new Map<string, SpacedReview[]>();
  for (const row of existingPendingRows) {
    const list = pendingByTopicId.get(row.topic_id) ?? [];
    list.push(row);
    pendingByTopicId.set(row.topic_id, list);
  }

  const reviewsToPut: SpacedReview[] = [];
  let completedCount = 0;
  let scheduledCount = 0;

  for (const topicId of completeSet) {
    const pendingList = pendingByTopicId.get(topicId) ?? [];
    if (pendingList.length === 0) continue;

    const primary =
      (targetReviewId ? pendingList.find((r) => r.id === targetReviewId) : undefined) ??
      pendingList[0];

    const { accuracyPct } = extractTopicAccuracyFromSession(
      session,
      topicId,
      resolvedSettings.review_scoring_basis,
    );

    reviewsToPut.push({
      ...primary,
      status: 'completed',
      completed_session_id: session.id,
      completed_at_utc: ts,
      last_accuracy_pct: accuracyPct,
      updated_at: ts,
      is_dirty: true,
    });

    // Anti-duplicity invariant: if duplicate pending reviews existed for this topic (e.g. from offline sync),
    // soft-delete redundant extras so strictly 1 pending review exists after completion.
    for (const extra of pendingList) {
      if (extra.id === primary.id) continue;
      reviewsToPut.push({
        ...extra,
        deleted_at: ts,
        updated_at: ts,
        is_dirty: true,
      });
    }

    const nextPlan = calculateNextReview(
      primary,
      sessionLocalDate,
      accuracyPct,
      resolvedSettings,
    );

    reviewsToPut.push({
      id: createUuid(),
      topic_id: topicId,
      origin_session_id: session.id,
      scheduled_for_date: nextPlan.scheduled_for_date,
      interval_days: nextPlan.interval_days,
      step_index: nextPlan.step_index,
      status: 'pending',
      completed_session_id: null,
      completed_at_utc: null,
      last_accuracy_pct: accuracyPct,
      updated_at: ts,
      deleted_at: null,
      is_dirty: true,
    });

    completedCount += 1;
    scheduledCount += 1;
  }

  for (const topicId of scheduleSet) {
    if (completeSet.has(topicId)) continue;
    const existingPending = pendingByTopicId.get(topicId);
    if (existingPending && existingPending.length > 0) continue; // Anti-duplicity guard

    const plan = buildInitialReviewPlan(sessionLocalDate, resolvedSettings);
    reviewsToPut.push({
      id: createUuid(),
      topic_id: topicId,
      origin_session_id: session.id,
      scheduled_for_date: plan.scheduled_for_date,
      interval_days: plan.interval_days,
      step_index: plan.step_index,
      status: 'pending',
      completed_session_id: null,
      completed_at_utc: null,
      last_accuracy_pct: null,
      updated_at: ts,
      deleted_at: null,
      is_dirty: true,
    });
    scheduledCount += 1;
  }

  if (reviewsToPut.length > 0) {
    await db.spaced_reviews.bulkPut(reviewsToPut);
  }

  return { completedCount, scheduledCount };
}

export async function applySessionReviewActions(input: {
  session: StudySession;
  completePendingTopicIds: readonly string[];
  scheduleNewTopicIds: readonly string[];
  targetReviewId?: string | null;
  settings?: ResolvedAppSettings;
}): Promise<{ completedCount: number; scheduledCount: number }> {
  const { session, completePendingTopicIds, scheduleNewTopicIds, targetReviewId } = input;
  if (completePendingTopicIds.length === 0 && scheduleNewTopicIds.length === 0) {
    return { completedCount: 0, scheduledCount: 0 };
  }

  const resolvedSettings =
    input.settings ?? normalizeAppSettings(await db.app_settings.get('global'));

  let result = { completedCount: 0, scheduledCount: 0 };
  await db.transaction('rw', [db.spaced_reviews], async () => {
    result = await applySessionReviewActionsInTx({
      session,
      completePendingTopicIds,
      scheduleNewTopicIds,
      targetReviewId,
      resolvedSettings,
      ts: nowUtcIso(),
    });
  });

  return result;
}

/**
 * Atomically creates a study session, optionally rewinds the active cycle's round cutoff,
 * and applies spaced review completions/schedules in a SINGLE Dexie rw transaction
 * to avoid double useLiveQuery invalidation cascades.
 */
export async function createStudySessionWithReviews(input: {
  sessionInput: StudySessionInput;
  rewindCycleId?: string | null;
  completePendingTopicIds: readonly string[];
  scheduleNewTopicIds: readonly string[];
  targetReviewId?: string | null;
  settings?: ResolvedAppSettings;
}): Promise<{ session: StudySession; completedCount: number; scheduledCount: number }> {
  const ts = nowUtcIso();
  const session = buildNewStudySession(input.sessionInput, ts);
  const hasReviews =
    input.completePendingTopicIds.length > 0 || input.scheduleNewTopicIds.length > 0;
  const resolvedSettings = hasReviews
    ? input.settings ?? normalizeAppSettings(await db.app_settings.get('global'))
    : undefined;

  let completedCount = 0;
  let scheduledCount = 0;

  if (input.rewindCycleId && hasReviews && resolvedSettings) {
    const cycleId = input.rewindCycleId;
    await db.transaction(
      'rw',
      [db.study_sessions, db.study_cycles, db.spaced_reviews],
      async () => {
        await db.study_sessions.put(session);
        await rewindCycleIfNeededInTx(cycleId, session.started_at_utc, ts);
        const rev = await applySessionReviewActionsInTx({
          session,
          completePendingTopicIds: input.completePendingTopicIds,
          scheduleNewTopicIds: input.scheduleNewTopicIds,
          targetReviewId: input.targetReviewId,
          resolvedSettings,
          ts,
        });
        completedCount = rev.completedCount;
        scheduledCount = rev.scheduledCount;
      },
    );
  } else if (hasReviews && resolvedSettings) {
    await db.transaction('rw', [db.study_sessions, db.spaced_reviews], async () => {
      await db.study_sessions.put(session);
      const rev = await applySessionReviewActionsInTx({
        session,
        completePendingTopicIds: input.completePendingTopicIds,
        scheduleNewTopicIds: input.scheduleNewTopicIds,
        targetReviewId: input.targetReviewId,
        resolvedSettings,
        ts,
      });
      completedCount = rev.completedCount;
      scheduledCount = rev.scheduledCount;
    });
  } else if (input.rewindCycleId) {
    const cycleId = input.rewindCycleId;
    await db.transaction('rw', [db.study_sessions, db.study_cycles], async () => {
      await db.study_sessions.put(session);
      await rewindCycleIfNeededInTx(cycleId, session.started_at_utc, ts);
    });
  } else {
    await db.study_sessions.put(session);
  }

  return { session, completedCount, scheduledCount };
}

// ============================================================================
// BULK IMPORT PERSISTENCE
// ============================================================================

export async function applyBulkSyllabusImport(
  parsed: ParsedSyllabusResult,
  examId: string | null,
): Promise<{ createdSubjects: number; createdTopics: number; linkedExamTopics: number }> {
  if (!parsed || parsed.subjects.length === 0) {
    return { createdSubjects: 0, createdTopics: 0, linkedExamTopics: 0 };
  }

  let createdSubjects = 0;
  let createdTopics = 0;
  let linkedExamTopics = 0;

  await db.transaction('rw', [db.subjects, db.topics, db.exam_topics], async () => {
    const [existingSubjects, existingTopics, existingExamTopics] = await Promise.all([
      db.subjects.toArray(),
      db.topics.toArray(),
      examId ? db.exam_topics.where('exam_id').equals(examId).toArray() : Promise.resolve([]),
    ]);

    const activeSubjectById = new Map<string, Subject>();
    const activeSubjectByNorm = new Map<string, Subject>();
    const trackedColorSubjects: Subject[] = [];

    for (const s of existingSubjects) {
      if (s.deleted_at !== null) continue;
      activeSubjectById.set(s.id, s);
      activeSubjectByNorm.set(normalizeCanonicalName(s.name), s);
      if (!s.is_archived) {
        trackedColorSubjects.push(s);
      }
    }

    const activeTopicById = new Map<string, Topic>();
    const activeTopicByKey = new Map<string, Topic>();
    const nextSortOrderByParent = new Map<string, number>();

    for (const t of existingTopics) {
      if (t.deleted_at !== null) continue;
      activeTopicById.set(t.id, t);
      const parentScope = `${t.subject_id}::${t.parent_topic_id ?? 'ROOT'}`;
      const canonicalKey = `${parentScope}::${normalizeCanonicalName(t.name)}`;
      if (!activeTopicByKey.has(canonicalKey)) {
        activeTopicByKey.set(canonicalKey, t);
      }
      const prevNext = nextSortOrderByParent.get(parentScope) ?? 0;
      if (t.sort_order + 1 > prevNext) {
        nextSortOrderByParent.set(parentScope, t.sort_order + 1);
      }
    }

    const examTopicByTopicId = new Map<string, ExamTopic>();
    for (const et of existingExamTopics) {
      examTopicByTopicId.set(et.topic_id, et);
    }

    const newSubjects: Subject[] = [];
    const newTopics: Topic[] = [];
    const examTopicsToPutMap = new Map<string, ExamTopic>();
    const ts = nowUtcIso();
    let rotationOffset = 0;

    for (const subjNode of parsed.subjects) {
      const cleanSubjectName = subjNode.name.trim();
      const normSubject = normalizeCanonicalName(cleanSubjectName);
      if (!normSubject) continue;

      let matchedSubject: Subject | undefined =
        (subjNode.existingSubjectId ? activeSubjectById.get(subjNode.existingSubjectId) : undefined) ??
        activeSubjectByNorm.get(normSubject);

      if (!matchedSubject) {
        const pickedColor = pickNextUnusedSubjectColor(trackedColorSubjects, rotationOffset);
        const createdSubject: Subject = {
          id: createUuid(),
          name: cleanSubjectName,
          short_name: deriveShortName(cleanSubjectName),
          color_hex: pickedColor,
          is_archived: false,
          updated_at: ts,
          deleted_at: null,
          is_dirty: true,
        };
        rotationOffset += 1;
        trackedColorSubjects.push(createdSubject);
        activeSubjectById.set(createdSubject.id, createdSubject);
        activeSubjectByNorm.set(normSubject, createdSubject);
        newSubjects.push(createdSubject);
        matchedSubject = createdSubject;
        createdSubjects += 1;
      }

      const subjectId = matchedSubject.id;

      // Iterative pre-order DFS preserving sibling order without recursion depth risk
      const stack: Array<{ node: ParsedTopicNode; parentTopicId: string | null }> = [];
      for (let i = subjNode.topics.length - 1; i >= 0; i -= 1) {
        stack.push({ node: subjNode.topics[i], parentTopicId: null });
      }

      while (stack.length > 0) {
        const { node, parentTopicId } = stack.pop()!;
        const cleanTopicName = node.name.trim();
        const normTopic = normalizeCanonicalName(cleanTopicName);
        if (!normTopic) continue;

        const parentScope = `${subjectId}::${parentTopicId ?? 'ROOT'}`;
        const canonicalKey = `${parentScope}::${normTopic}`;

        let matchedTopic: Topic | undefined;
        if (node.existingTopicId) {
          const byId = activeTopicById.get(node.existingTopicId);
          if (byId && byId.subject_id === subjectId && byId.parent_topic_id === parentTopicId) {
            matchedTopic = byId;
          }
        }
        if (!matchedTopic) {
          matchedTopic = activeTopicByKey.get(canonicalKey);
        }

        if (!matchedTopic) {
          const nextOrder = nextSortOrderByParent.get(parentScope) ?? 0;
          nextSortOrderByParent.set(parentScope, nextOrder + 1);
          const createdTopic: Topic = {
            id: createUuid(),
            subject_id: subjectId,
            parent_topic_id: parentTopicId,
            name: cleanTopicName,
            sort_order: nextOrder,
            updated_at: ts,
            deleted_at: null,
            is_dirty: true,
          };
          activeTopicById.set(createdTopic.id, createdTopic);
          activeTopicByKey.set(canonicalKey, createdTopic);
          newTopics.push(createdTopic);
          matchedTopic = createdTopic;
          createdTopics += 1;
        }

        const topicId = matchedTopic.id;

        if (examId) {
          const existingLink = examTopicByTopicId.get(topicId);
          if (!existingLink) {
            const createdLink: ExamTopic = {
              id: createUuid(),
              exam_id: examId,
              topic_id: topicId,
              syllabus_code: node.syllabusCode,
              weight: 1,
              theory_completed: false,
              updated_at: ts,
              deleted_at: null,
              is_dirty: true,
            };
            examTopicByTopicId.set(topicId, createdLink);
            examTopicsToPutMap.set(topicId, createdLink);
            linkedExamTopics += 1;
          } else if (
            existingLink.deleted_at !== null ||
            (node.syllabusCode && !existingLink.syllabus_code)
          ) {
            const updatedLink: ExamTopic = {
              ...existingLink,
              syllabus_code: node.syllabusCode ?? existingLink.syllabus_code,
              deleted_at: null,
              updated_at: ts,
              is_dirty: true,
            };
            examTopicByTopicId.set(topicId, updatedLink);
            examTopicsToPutMap.set(topicId, updatedLink);
            linkedExamTopics += 1;
          }
        }

        for (let i = node.children.length - 1; i >= 0; i -= 1) {
          stack.push({ node: node.children[i], parentTopicId: topicId });
        }
      }
    }

    const newExamTopics = Array.from(examTopicsToPutMap.values());

    if (newSubjects.length > 0) {
      await db.subjects.bulkPut(newSubjects);
    }
    if (newTopics.length > 0) {
      await db.topics.bulkPut(newTopics);
    }
    if (newExamTopics.length > 0) {
      await db.exam_topics.bulkPut(newExamTopics);
    }
  });

  return { createdSubjects, createdTopics, linkedExamTopics };
}

// ============================================================================
// DIRTY COUNTER
// ============================================================================

export async function countDirtyEntities(): Promise<number> {
  const [
    exams,
    subjects,
    topics,
    examTopics,
    sessions,
    settings,
    cycles,
    cycleItems,
    reviews,
    tombstones,
  ] = await Promise.all([
    db.exams.filter((r) => r.is_dirty === true).count(),
    db.subjects.filter((r) => r.is_dirty === true).count(),
    db.topics.filter((r) => r.is_dirty === true).count(),
    db.exam_topics.filter((r) => r.is_dirty === true).count(),
    db.study_sessions.filter((r) => r.is_dirty === true).count(),
    db.app_settings.filter((r) => r.is_dirty === true).count(),
    db.study_cycles.filter((r) => r.is_dirty === true).count(),
    db.cycle_items.filter((r) => r.is_dirty === true).count(),
    db.spaced_reviews.filter((r) => r.is_dirty === true).count(),
    db.pending_tombstones.count(),
  ]);

  return (
    exams +
    subjects +
    topics +
    examTopics +
    sessions +
    settings +
    cycles +
    cycleItems +
    reviews +
    tombstones
  );
}
