import type { StudySession } from '../types/domain';

export interface QuestionMetrics {
  correct: number;
  wrong: number;
  blank: number;
  total: number;
  grossPercent: number | null;
  netPoints: number;
  netPercent: number | null;
}

function sanitizeCount(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

/**
 * Computes exact question performance metrics:
 * - total = correct + wrong + blank
 * - % Bruto = (correct / total) * 100 (when total > 0)
 * - Pontos Líquidos = correct - wrong
 * - % Líquido = ((correct - wrong) / total) * 100 (when total > 0)
 */
export function calculateQuestionMetrics(
  rawCorrect: number,
  rawWrong: number,
  rawBlank: number,
): QuestionMetrics {
  const correct = sanitizeCount(rawCorrect);
  const wrong = sanitizeCount(rawWrong);
  const blank = sanitizeCount(rawBlank);
  const total = correct + wrong + blank;
  const netPoints = correct - wrong;

  if (total === 0) {
    return {
      correct,
      wrong,
      blank,
      total: 0,
      grossPercent: null,
      netPoints: 0,
      netPercent: null,
    };
  }

  return {
    correct,
    wrong,
    blank,
    total,
    grossPercent: (correct / total) * 100,
    netPoints,
    netPercent: (netPoints / total) * 100,
  };
}

/**
 * Extracts question totals respecting questions_mode ('by_topic' vs 'aggregate').
 */
export function extractSessionQuestions(session: StudySession): QuestionMetrics {
  if (session.questions_mode === 'aggregate') {
    return calculateQuestionMetrics(
      session.aggregate_questions_correct,
      session.aggregate_questions_wrong,
      session.aggregate_questions_blank,
    );
  }

  let correct = 0;
  let wrong = 0;
  let blank = 0;
  for (const entry of session.topic_entries) {
    correct += sanitizeCount(entry.questions_correct);
    wrong += sanitizeCount(entry.questions_wrong);
    blank += sanitizeCount(entry.questions_blank);
  }

  return calculateQuestionMetrics(correct, wrong, blank);
}

export function aggregateSessionsQuestions(
  sessions: readonly StudySession[],
): QuestionMetrics {
  let correct = 0;
  let wrong = 0;
  let blank = 0;

  for (const session of sessions) {
    if (session.deleted_at !== null) continue;
    const m = extractSessionQuestions(session);
    correct += m.correct;
    wrong += m.wrong;
    blank += m.blank;
  }

  return calculateQuestionMetrics(correct, wrong, blank);
}

export function formatPercent(value: number | null, decimals = 1): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(decimals).replace('.', ',')}%`;
}

export function sanitizeDurationSeconds(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return value;
}

export function formatDurationCompact(totalSeconds: number): string {
  const safe = Math.floor(sanitizeDurationSeconds(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;

  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${String(minutes).padStart(2, '0')}m` : `${hours}h`;
  }
  if (minutes > 0) {
    return `${minutes}m`;
  }
  return `${seconds}s`;
}

export function formatHoursDecimal(totalSeconds: number): string {
  const hours = sanitizeDurationSeconds(totalSeconds) / 3600;
  return `${hours.toFixed(1).replace('.', ',')}h`;
}

export function formatClockMs(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatSessionPerformanceSummary(session: StudySession): string | null {
  const m = extractSessionQuestions(session);
  if (m.total === 0) return null;
  return `${m.correct}C / ${m.wrong}E / ${m.blank}B • ${formatPercent(m.grossPercent)} Bruto | ${formatPercent(m.netPercent)} Líq.`;
}
