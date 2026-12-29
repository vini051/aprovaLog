import type { StudySession } from '../types/domain';

export interface StreakStats {
  currentStreak: number;
  longestStreak: number;
  studiedToday: boolean;
}

export function toLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addLocalDays(date: Date, deltaDays: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + deltaDays);
}

/**
 * Parses a `datetime-local` (`YYYY-MM-DDTHH:mm[:ss]`) or `YYYY-MM-DD` string strictly
 * in the user's local timezone — never using `new Date('YYYY-MM-DD')` (UTC midnight).
 */
export function parseLocalDateTimeInput(raw: string): Date | null {
  const trimmed = raw.trim();
  const match = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/,
  );
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : 0;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  const dt = new Date(year, month - 1, day, hour, minute, second, 0);
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return dt;
}

/**
 * Returns ISO-8601 UTC string representing local midnight (`00:00:00.000`) of `referenceDate`.
 */
export function getStartOfLocalDayIsoUtc(referenceDate: Date = new Date()): string {
  const localMidnight = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate(),
    0,
    0,
    0,
    0,
  );
  return localMidnight.toISOString();
}

/**
 * Converts an ISO-8601 UTC string to a `YYYY-MM-DDTHH:mm` value in the user's local timezone
 * for `<input type="datetime-local">`.
 */
export function toLocalDateTimeInputValue(isoUtc: string): string {
  const dt = new Date(isoUtc);
  if (Number.isNaN(dt.getTime())) {
    return toLocalDateTimeInputValue(new Date().toISOString());
  }
  const yyyy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const min = String(dt.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

/**
 * Formats an ISO-8601 UTC timestamp in local time as `DD/MM/AAAA HH:mm` (pt-BR).
 */
export function formatLocalDateTimeBr(isoUtc: string): string {
  const dt = new Date(isoUtc);
  if (Number.isNaN(dt.getTime())) return isoUtc;
  const dd = String(dt.getDate()).padStart(2, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const yyyy = dt.getFullYear();
  const hh = String(dt.getHours()).padStart(2, '0');
  const min = String(dt.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
}

/**
 * Calculates consecutive study days (streak) using valid sessions (`deleted_at === null`).
 * If no session was logged today yet, checks whether yesterday keeps the streak alive.
 */
export function calculateStreak(
  sessions: readonly StudySession[],
  referenceDate: Date = new Date(),
): StreakStats {
  const activeDays = new Set<string>();

  for (const session of sessions) {
    if (session.deleted_at !== null) continue;
    const parsed = new Date(session.started_at_utc);
    if (Number.isNaN(parsed.getTime())) continue;
    activeDays.add(toLocalDateKey(parsed));
  }

  if (activeDays.size === 0) {
    return {
      currentStreak: 0,
      longestStreak: 0,
      studiedToday: false,
    };
  }

  const today = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate(),
  );
  const todayKey = toLocalDateKey(today);
  const yesterday = addLocalDays(today, -1);
  const yesterdayKey = toLocalDateKey(yesterday);
  const studiedToday = activeDays.has(todayKey);

  let currentStreak = 0;
  let cursor: Date | null = studiedToday
    ? today
    : activeDays.has(yesterdayKey)
      ? yesterday
      : null;

  while (cursor !== null && activeDays.has(toLocalDateKey(cursor))) {
    currentStreak += 1;
    cursor = addLocalDays(cursor, -1);
  }

  // Compute longest streak across all sorted active day keys
  const sortedKeys = Array.from(activeDays).sort();
  let longestStreak = 0;
  let run = 0;
  let prevDay: Date | null = null;

  for (const key of sortedKeys) {
    const [y, m, d] = key.split('-').map(Number);
    const currentDay = new Date(y, m - 1, d);
    if (prevDay !== null) {
      const expectedNext = toLocalDateKey(addLocalDays(prevDay, 1));
      if (expectedNext === key) {
        run += 1;
      } else {
        run = 1;
      }
    } else {
      run = 1;
    }
    if (run > longestStreak) {
      longestStreak = run;
    }
    prevDay = currentDay;
  }

  return {
    currentStreak,
    longestStreak,
    studiedToday,
  };
}
