import type { AppSettings, StudySession, Subject } from '../types/domain';
import {
  aggregateSessionsQuestions,
  calculateQuestionMetrics,
  extractSessionQuestions,
  sanitizeDurationSeconds,
  type QuestionMetrics,
} from './metrics';
import { addLocalDays, calculateStreak, toLocalDateKey, type StreakStats } from './streak';

export type DashboardPeriodDays = 7 | 14 | 30;

export interface DashboardKpis {
  todaySeconds: number;
  weekSeconds: number;
  weekGoalMinutes: number;
  weekGoalProgressPercent: number;
  monthSeconds: number;
  streak: StreakStats;
  periodQuestions: QuestionMetrics;
  periodSessionsCount: number;
  periodSeconds: number;
}

export interface DailyHoursPoint {
  dateKey: string;
  label: string;
  weekday: string;
  seconds: number;
  hours: number;
  sessionsCount: number;
}

export interface SubjectBreakdownRow {
  subjectId: string;
  name: string;
  shortName: string;
  colorHex: string;
  totalSeconds: number;
  hours: number;
  sessionsCount: number;
  questions: QuestionMetrics;
}

const WEEKDAYS_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'] as const;

export function getStartOfIsoWeekLocal(date: Date): Date {
  const localMidnight = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = localMidnight.getDay(); // 0 = Sun, 1 = Mon, ...
  const diffToMonday = day === 0 ? -6 : 1 - day;
  return addLocalDays(localMidnight, diffToMonday);
}

export function filterActiveSessions(
  sessions: readonly StudySession[],
  examId: string | 'all',
): StudySession[] {
  return sessions.filter((s) => {
    if (s.deleted_at !== null) return false;
    if (examId !== 'all' && s.exam_id !== examId) return false;
    return true;
  });
}

export function computeDashboardKpis(
  sessions: readonly StudySession[],
  settings: AppSettings,
  periodDays: DashboardPeriodDays,
  referenceDate: Date = new Date(),
): DashboardKpis {
  const valid = sessions.filter((s) => s.deleted_at === null);
  const todayStart = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate(),
  );
  const todayKey = toLocalDateKey(todayStart);
  const weekStart = getStartOfIsoWeekLocal(todayStart);
  const weekEndExclusive = addLocalDays(weekStart, 7);
  const periodStart = addLocalDays(todayStart, -(periodDays - 1));
  const tomorrowStart = addLocalDays(todayStart, 1);

  const currentYear = todayStart.getFullYear();
  const currentMonth = todayStart.getMonth();

  let todaySeconds = 0;
  let weekSeconds = 0;
  let monthSeconds = 0;
  let periodSeconds = 0;
  const periodSessions: StudySession[] = [];

  for (const session of valid) {
    const dt = new Date(session.started_at_utc);
    if (Number.isNaN(dt.getTime())) continue;
    const dur = sanitizeDurationSeconds(session.duration_seconds);

    if (toLocalDateKey(dt) === todayKey) {
      todaySeconds += dur;
    }
    if (dt >= weekStart && dt < weekEndExclusive) {
      weekSeconds += dur;
    }
    if (dt.getFullYear() === currentYear && dt.getMonth() === currentMonth) {
      monthSeconds += dur;
    }
    if (dt >= periodStart && dt < tomorrowStart) {
      periodSeconds += dur;
      periodSessions.push(session);
    }
  }

  const weekGoalMinutes =
    Number.isFinite(settings.weekly_hours_goal_minutes) && settings.weekly_hours_goal_minutes > 0
      ? settings.weekly_hours_goal_minutes
      : 840;
  const weekGoalProgressPercent = ((weekSeconds / 60) / weekGoalMinutes) * 100;

  return {
    todaySeconds,
    weekSeconds,
    weekGoalMinutes,
    weekGoalProgressPercent,
    monthSeconds,
    streak: calculateStreak(valid, referenceDate),
    periodQuestions: aggregateSessionsQuestions(periodSessions),
    periodSessionsCount: periodSessions.length,
    periodSeconds,
  };
}

export function computeDailyHoursSeries(
  sessions: readonly StudySession[],
  days: DashboardPeriodDays,
  referenceDate: Date = new Date(),
): DailyHoursPoint[] {
  const todayStart = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate(),
  );

  const buckets = new Map<string, { seconds: number; sessionsCount: number }>();

  for (let i = days - 1; i >= 0; i -= 1) {
    const d = addLocalDays(todayStart, -i);
    buckets.set(toLocalDateKey(d), { seconds: 0, sessionsCount: 0 });
  }

  for (const session of sessions) {
    if (session.deleted_at !== null) continue;
    const dt = new Date(session.started_at_utc);
    if (Number.isNaN(dt.getTime())) continue;
    const key = toLocalDateKey(dt);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.seconds += sanitizeDurationSeconds(session.duration_seconds);
      bucket.sessionsCount += 1;
    }
  }

  const result: DailyHoursPoint[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = addLocalDays(todayStart, -i);
    const key = toLocalDateKey(d);
    const bucket = buckets.get(key) ?? { seconds: 0, sessionsCount: 0 };
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');

    result.push({
      dateKey: key,
      label: `${dd}/${mm}`,
      weekday: WEEKDAYS_PT[d.getDay()],
      seconds: bucket.seconds,
      hours: Number((bucket.seconds / 3600).toFixed(2)),
      sessionsCount: bucket.sessionsCount,
    });
  }

  return result;
}

export function computeSubjectBreakdown(
  sessions: readonly StudySession[],
  subjects: readonly Subject[],
): SubjectBreakdownRow[] {
  const subjectMap = new Map<string, Subject>();
  for (const subj of subjects) {
    if (subj.deleted_at === null) {
      subjectMap.set(subj.id, subj);
    }
  }

  const agg = new Map<
    string,
    {
      seconds: number;
      sessionsCount: number;
      correct: number;
      wrong: number;
      blank: number;
    }
  >();

  for (const session of sessions) {
    if (session.deleted_at !== null) continue;
    const entry = agg.get(session.subject_id) ?? {
      seconds: 0,
      sessionsCount: 0,
      correct: 0,
      wrong: 0,
      blank: 0,
    };

    entry.seconds += sanitizeDurationSeconds(session.duration_seconds);
    entry.sessionsCount += 1;

    const q = extractSessionQuestions(session);
    entry.correct += q.correct;
    entry.wrong += q.wrong;
    entry.blank += q.blank;

    agg.set(session.subject_id, entry);
  }

  const rows: SubjectBreakdownRow[] = [];
  for (const [subjectId, stats] of agg.entries()) {
    const subj = subjectMap.get(subjectId);
    rows.push({
      subjectId,
      name: subj?.name ?? 'Disciplina removida',
      shortName: subj?.short_name ?? '—',
      colorHex: subj?.color_hex ?? '#64748b',
      totalSeconds: stats.seconds,
      hours: Number((stats.seconds / 3600).toFixed(2)),
      sessionsCount: stats.sessionsCount,
      questions: calculateQuestionMetrics(stats.correct, stats.wrong, stats.blank),
    });
  }

  rows.sort((a, b) => b.totalSeconds - a.totalSeconds || b.questions.total - a.questions.total);
  return rows;
}
