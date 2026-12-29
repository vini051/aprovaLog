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
