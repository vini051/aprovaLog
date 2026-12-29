import {
  SUBJECT_COLOR_PALETTE,
  type StudySession,
  type Subject,
  type Topic,
} from '../types/domain';
import { getStartOfIsoWeekLocal } from './dashboard';
import { sanitizeDurationSeconds } from './metrics';
import { diffDateKeysInDays } from './reviewEngine';
import { addLocalDays, parseLocalDateTimeInput, toLocalDateKey } from './streak';

export type TimelineGroupBy = 'subject' | 'topic';
export type TimelineRangeMode = 'week' | 'month' | 'year' | 'total' | 'custom';
export type TimelineGranularity = 'day' | 'week' | 'month' | 'year';

export const TIMELINE_OTHER_SERIES_ID = '__other__';
export const TIMELINE_NO_TOPIC_ID = '__no_topic__';
export const TIMELINE_DEFAULT_TOP_LIMIT = 7;

export interface TimelineOptions {
  groupBy: TimelineGroupBy;
  rangeMode: TimelineRangeMode;
  examId: string | 'all';
  subjectId?: string | null;
  periodOffset?: number;
  customStartDate?: string;
  customEndDate?: string;
  isolatedCategoryId?: string | null;
  showAllSeries?: boolean;
  topLimit?: number;
  referenceDate?: Date;
}

export interface TimelineCategorySummary {
  id: string;
  name: string;
  color_hex: string;
  totalSeconds: number;
  sharePct: number;
}

export interface TimelineSeriesDescriptor {
  id: string;
  dataKey: string;
  name: string;
  color_hex: string;
  totalSeconds: number;
  isOther: boolean;
  groupedCount: number;
}

export interface TimelineBucket {
  key: string;
  label: string;
  tooltipTitle: string;
  totalSeconds: number;
  valuesSeconds: Record<string, number>;
  valuesHours: Record<string, number>;
  chartRow: Record<string, string | number>;
}

export interface TimelineResult {
  granularity: TimelineGranularity;
  periodTitle: string;
  rangeLabel: string;
  startDateKey: string | null;
  endDateKey: string | null;
  grandTotalSeconds: number;
  displayedTotalSeconds: number;
  effectiveIsolatedId: string | null;
  categories: TimelineCategorySummary[];
  chartSeries: TimelineSeriesDescriptor[];
  hasOtherBucket: boolean;
  otherCategoriesCount: number;
  buckets: TimelineBucket[];
}

const MONTHS_SHORT_PT = [
  'Jan',
  'Fev',
  'Mar',
  'Abr',
  'Mai',
  'Jun',
  'Jul',
  'Ago',
  'Set',
  'Out',
  'Nov',
  'Dez',
] as const;

const MONTHS_FULL_PT = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
] as const;

const WEEKDAYS_ISO_SHORT_PT = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'] as const;
const WEEKDAYS_JS_SHORT_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatBrDateFromLocal(date: Date): string {
  return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()}`;
}

export function formatBrDateFromKey(dateKey: string): string {
  const parts = dateKey.split('-');
  if (parts.length !== 3) return dateKey;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

/**
 * Formats duration as `hh:mm` (e.g., `02:15`, `12:05`, `00:45`) for tooltips.
 */
export function formatSecondsAsHhMm(totalSeconds: number): string {
  const safe = sanitizeDurationSeconds(totalSeconds);
  const totalMinutes = Math.round(safe / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}:${pad2(minutes)}`;
}

/**
 * Formats duration as `65h 53m` / `12h 05m` / `45m` / `0m` for summaries and side panels.
 */
export function formatSecondsAsHoursMinutes(totalSeconds: number): string {
  const safe = sanitizeDurationSeconds(totalSeconds);
  const totalMinutes = Math.round(safe / 60);
  if (totalMinutes <= 0) return '0m';
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${pad2(minutes)}m`;
}

function makeSeriesDataKey(seriesId: string): string {
  return `s_${seriesId}`;
}

function monthKeyFromLocalDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

interface BucketSkeleton {
  key: string;
  label: string;
  tooltipTitle: string;
}

interface ResolvedWindow {
  granularity: TimelineGranularity;
  periodTitle: string;
  rangeLabel: string;
  startDateKey: string | null;
  endDateKey: string | null;
  buckets: BucketSkeleton[];
}

function buildDailyBuckets(start: Date, end: Date, useWeekdayLabel: boolean): BucketSkeleton[] {
  const skeletons: BucketSkeleton[] = [];
  const totalDays = Math.max(0, diffDateKeysInDays(toLocalDateKey(start), toLocalDateKey(end)));
  for (let i = 0; i <= totalDays; i += 1) {
    const d = addLocalDays(start, i);
    const key = toLocalDateKey(d);
    const weekday = useWeekdayLabel
      ? WEEKDAYS_ISO_SHORT_PT[i % 7]
      : WEEKDAYS_JS_SHORT_PT[d.getDay()];
    const label = useWeekdayLabel
      ? weekday
      : `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
    skeletons.push({
      key,
      label,
      tooltipTitle: `${weekday}, ${formatBrDateFromLocal(d)}`,
    });
  }
  return skeletons;
}

function buildMonthDayBuckets(year: number, monthIndex: number): BucketSkeleton[] {
  const lastDay = new Date(year, monthIndex + 1, 0).getDate();
  const skeletons: BucketSkeleton[] = [];
  for (let day = 1; day <= lastDay; day += 1) {
    const d = new Date(year, monthIndex, day);
    const key = toLocalDateKey(d);
    const weekday = WEEKDAYS_JS_SHORT_PT[d.getDay()];
    skeletons.push({
      key,
      label: String(day),
      tooltipTitle: `${weekday}, ${formatBrDateFromLocal(d)}`,
    });
  }
  return skeletons;
}

function buildWeeklyBuckets(start: Date, end: Date): BucketSkeleton[] {
  const skeletons: BucketSkeleton[] = [];
  const startKey = toLocalDateKey(start);
  const endKey = toLocalDateKey(end);
  let cursor = getStartOfIsoWeekLocal(start);

  while (toLocalDateKey(cursor) <= endKey) {
    const weekEnd = addLocalDays(cursor, 6);
    const key = toLocalDateKey(cursor);
    const displayStart = key < startKey ? start : cursor;
    const displayEnd = toLocalDateKey(weekEnd) > endKey ? end : weekEnd;
    skeletons.push({
      key,
      label: `${pad2(cursor.getDate())}/${pad2(cursor.getMonth() + 1)}`,
      tooltipTitle: `Semana ${formatBrDateFromLocal(displayStart)} – ${formatBrDateFromLocal(displayEnd)}`,
    });
    cursor = addLocalDays(cursor, 7);
  }
  return skeletons;
}

function buildMonthlyBuckets(
  startYear: number,
  startMonth: number,
  endYear: number,
  endMonth: number,
  labelStyle: 'short_month' | 'mm_yy',
): BucketSkeleton[] {
  const skeletons: BucketSkeleton[] = [];
  const totalMonths = (endYear - startYear) * 12 + (endMonth - startMonth);
  for (let i = 0; i <= totalMonths; i += 1) {
    const d = new Date(startYear, startMonth + i, 1);
    const y = d.getFullYear();
    const m = d.getMonth();
    const key = `${y}-${pad2(m + 1)}`;
    const label =
      labelStyle === 'short_month'
        ? MONTHS_SHORT_PT[m]
        : `${pad2(m + 1)}/${String(y).slice(-2)}`;
    skeletons.push({
      key,
      label,
      tooltipTitle: `${MONTHS_FULL_PT[m]} ${y}`,
    });
  }
  return skeletons;
}

function buildYearlyBuckets(startYear: number, endYear: number): BucketSkeleton[] {
  const skeletons: BucketSkeleton[] = [];
  for (let y = startYear; y <= endYear; y += 1) {
    const key = String(y);
    skeletons.push({
      key,
      label: key,
      tooltipTitle: `Ano ${key}`,
    });
  }
  return skeletons;
}

function resolveWindow(
  rangeMode: TimelineRangeMode,
  periodOffset: number,
  refDate: Date,
  candidateSessions: readonly { session: StudySession; localDate: Date; localDateKey: string }[],
  customStartDate?: string,
  customEndDate?: string,
): ResolvedWindow {
  const safeOffset = Number.isFinite(periodOffset) ? Math.trunc(periodOffset) : 0;

  if (rangeMode === 'week') {
    const baseMonday = getStartOfIsoWeekLocal(refDate);
    const start = addLocalDays(baseMonday, safeOffset * 7);
    const end = addLocalDays(start, 6);
    const startKey = toLocalDateKey(start);
    const endKey = toLocalDateKey(end);
    return {
      granularity: 'day',
      periodTitle: `${formatBrDateFromLocal(start)} – ${formatBrDateFromLocal(end)}`,
      rangeLabel: `${formatBrDateFromLocal(start)} a ${formatBrDateFromLocal(end)}`,
      startDateKey: startKey,
      endDateKey: endKey,
      buckets: buildDailyBuckets(start, end, true),
    };
  }

  if (rangeMode === 'month') {
    const start = new Date(refDate.getFullYear(), refDate.getMonth() + safeOffset, 1);
    const y = start.getFullYear();
    const m = start.getMonth();
    const end = new Date(y, m + 1, 0);
    return {
      granularity: 'day',
      periodTitle: `${MONTHS_FULL_PT[m]} ${y}`,
      rangeLabel: `${formatBrDateFromLocal(start)} a ${formatBrDateFromLocal(end)}`,
      startDateKey: toLocalDateKey(start),
      endDateKey: toLocalDateKey(end),
      buckets: buildMonthDayBuckets(y, m),
    };
  }

  if (rangeMode === 'year') {
    const year = refDate.getFullYear() + safeOffset;
    const start = new Date(year, 0, 1);
    const end = new Date(year, 11, 31);
    return {
      granularity: 'month',
      periodTitle: String(year),
      rangeLabel: `${formatBrDateFromLocal(start)} a ${formatBrDateFromLocal(end)}`,
      startDateKey: toLocalDateKey(start),
      endDateKey: toLocalDateKey(end),
      buckets: buildMonthlyBuckets(year, 0, year, 11, 'short_month'),
    };
  }

  if (rangeMode === 'total') {
    if (candidateSessions.length === 0) {
      return {
        granularity: 'month',
        periodTitle: 'Todo o histórico',
        rangeLabel: 'Sem sessões registradas',
        startDateKey: null,
        endDateKey: null,
        buckets: [],
      };
    }

    let minEntry = candidateSessions[0];
    let maxEntry = candidateSessions[0];
    for (let i = 1; i < candidateSessions.length; i += 1) {
      const curr = candidateSessions[i];
      if (curr.localDateKey < minEntry.localDateKey) minEntry = curr;
      if (curr.localDateKey > maxEntry.localDateKey) maxEntry = curr;
    }

    const minDate = new Date(
      minEntry.localDate.getFullYear(),
      minEntry.localDate.getMonth(),
      minEntry.localDate.getDate(),
    );
    const maxDate = new Date(
      maxEntry.localDate.getFullYear(),
      maxEntry.localDate.getMonth(),
      maxEntry.localDate.getDate(),
    );

    const monthSpan =
      (maxDate.getFullYear() - minDate.getFullYear()) * 12 +
      (maxDate.getMonth() - minDate.getMonth()) +
      1;

    if (monthSpan <= 24) {
      return {
        granularity: 'month',
        periodTitle: 'Todo o histórico',
        rangeLabel: `${formatBrDateFromLocal(minDate)} a ${formatBrDateFromLocal(maxDate)}`,
        startDateKey: toLocalDateKey(minDate),
        endDateKey: toLocalDateKey(maxDate),
        buckets: buildMonthlyBuckets(
          minDate.getFullYear(),
          minDate.getMonth(),
          maxDate.getFullYear(),
          maxDate.getMonth(),
          'mm_yy',
        ),
      };
    }

    return {
      granularity: 'year',
      periodTitle: 'Todo o histórico',
      rangeLabel: `${formatBrDateFromLocal(minDate)} a ${formatBrDateFromLocal(maxDate)}`,
      startDateKey: toLocalDateKey(minDate),
      endDateKey: toLocalDateKey(maxDate),
      buckets: buildYearlyBuckets(minDate.getFullYear(), maxDate.getFullYear()),
    };
  }

  // rangeMode === 'custom'
  const fallbackStart = new Date(refDate.getFullYear(), 0, 1);
  const fallbackEnd = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());
  const parsedStart = customStartDate ? parseLocalDateTimeInput(customStartDate) : null;
  const parsedEnd = customEndDate ? parseLocalDateTimeInput(customEndDate) : null;

  let start = parsedStart
    ? new Date(parsedStart.getFullYear(), parsedStart.getMonth(), parsedStart.getDate())
    : fallbackStart;
  let end = parsedEnd
    ? new Date(parsedEnd.getFullYear(), parsedEnd.getMonth(), parsedEnd.getDate())
    : fallbackEnd;

  if (toLocalDateKey(start) > toLocalDateKey(end)) {
    const tmp = start;
    start = end;
    end = tmp;
  }

  const startKey = toLocalDateKey(start);
  const endKey = toLocalDateKey(end);
  const daySpan = diffDateKeysInDays(startKey, endKey) + 1;

  let granularity: TimelineGranularity;
  let buckets: BucketSkeleton[];
  if (daySpan <= 45) {
    granularity = 'day';
    buckets = buildDailyBuckets(start, end, false);
  } else if (daySpan <= 180) {
    granularity = 'week';
    buckets = buildWeeklyBuckets(start, end);
  } else {
    granularity = 'month';
    buckets = buildMonthlyBuckets(
      start.getFullYear(),
      start.getMonth(),
      end.getFullYear(),
      end.getMonth(),
      'mm_yy',
    );
  }

  return {
    granularity,
    periodTitle: `${formatBrDateFromLocal(start)} – ${formatBrDateFromLocal(end)}`,
    rangeLabel: `${formatBrDateFromLocal(start)} a ${formatBrDateFromLocal(end)}`,
    startDateKey: startKey,
    endDateKey: endKey,
    buckets,
  };
}

function getBucketKeyForLocalDate(localDate: Date, granularity: TimelineGranularity): string {
  switch (granularity) {
    case 'day':
      return toLocalDateKey(localDate);
    case 'week':
      return toLocalDateKey(getStartOfIsoWeekLocal(localDate));
    case 'month':
      return monthKeyFromLocalDate(localDate);
    case 'year':
      return String(localDate.getFullYear());
  }
}

function splitSessionDurationByTopics(
  session: StudySession,
  totalSeconds: number,
): Array<{ categoryId: string; seconds: number }> {
  if (totalSeconds <= 0) return [];
  if (!session.topic_entries || session.topic_entries.length === 0) {
    return [{ categoryId: TIMELINE_NO_TOPIC_ID, seconds: totalSeconds }];
  }

  // Deduplicate topic entries within a session preserving order
  const uniqueMap = new Map<string, number>();
  let explicitSum = 0;

  for (const entry of session.topic_entries) {
    const explicit =
      typeof entry.duration_seconds === 'number' &&
      Number.isFinite(entry.duration_seconds) &&
      entry.duration_seconds > 0
        ? entry.duration_seconds
        : 0;
    uniqueMap.set(entry.topic_id, (uniqueMap.get(entry.topic_id) ?? 0) + explicit);
    explicitSum += explicit;
  }

  const entries = Array.from(uniqueMap.entries());
  if (entries.length === 1) {
    return [{ categoryId: entries[0][0], seconds: totalSeconds }];
  }

  if (explicitSum > 0) {
    // Scale proportionally to match session.duration_seconds exactly so bucket totals never drift
    return entries
      .filter(([, sec]) => sec > 0)
      .map(([topicId, sec]) => ({
        categoryId: topicId,
        seconds: (totalSeconds * sec) / explicitSum,
      }));
  }

  const share = totalSeconds / entries.length;
  return entries.map(([topicId]) => ({
    categoryId: topicId,
    seconds: share,
  }));
}

/**
 * Pure aggregation engine for the Long-Term Study Timeline (Stacked Bar + Synchronized Side Panel).
 * - Uses strictly local calendar dates (immune to UTC-3 late-night date shifts).
 * - Supports Week, Month, Year, Total (<=24m monthly / >24m yearly), and Custom (<=45d daily / <=180d weekly / >180d monthly).
 * - Applies Top-7 + "Outras" grouping to reduce visual clutter while preserving the full breakdown in `categories`.
 * - Supports interactive isolation of a single category on baseline `y = 0`.
 */
export function computeTimeline(
  sessions: readonly StudySession[],
  subjects: readonly Subject[],
  topics: readonly Topic[],
  options: TimelineOptions,
): TimelineResult {
  const refDate = options.referenceDate ?? new Date();
  const topLimit = Math.max(1, Math.floor(options.topLimit ?? TIMELINE_DEFAULT_TOP_LIMIT));
  const showAllSeries = options.showAllSeries ?? false;

  const subjectById = new Map<string, Subject>(subjects.map((s) => [s.id, s]));
  const topicById = new Map<string, Topic>(topics.map((t) => [t.id, t]));

  // Pre-filter sessions by validity, exam, and (in topic mode) subject
  const candidateSessions: Array<{
    session: StudySession;
    localDate: Date;
    localDateKey: string;
    durationSeconds: number;
  }> = [];

  const requiresSubject = options.groupBy === 'topic';
  const targetSubjectId = options.subjectId ?? null;

  if (!requiresSubject || targetSubjectId) {
    for (const session of sessions) {
      if (session.deleted_at !== null) continue;
      if (options.examId !== 'all' && session.exam_id !== options.examId) continue;
      if (requiresSubject && session.subject_id !== targetSubjectId) continue;

      const dt = new Date(session.started_at_utc);
      if (Number.isNaN(dt.getTime())) continue;

      const dur = sanitizeDurationSeconds(session.duration_seconds);
      if (dur <= 0) continue;

      candidateSessions.push({
        session,
        localDate: dt,
        localDateKey: toLocalDateKey(dt),
        durationSeconds: dur,
      });
    }
  }

  const windowInfo = resolveWindow(
    options.rangeMode,
    options.periodOffset ?? 0,
    refDate,
    candidateSessions,
    options.customStartDate,
    options.customEndDate,
  );

  // Raw accumulation: bucketKey -> (categoryId -> seconds) and categoryId -> totalSeconds
  const bucketCategoryMap = new Map<string, Map<string, number>>();
  for (const skel of windowInfo.buckets) {
    bucketCategoryMap.set(skel.key, new Map<string, number>());
  }
  const categoryTotals = new Map<string, number>();

  let grandTotalSeconds = 0;

  if (windowInfo.startDateKey && windowInfo.endDateKey) {
    for (const entry of candidateSessions) {
      if (
        entry.localDateKey < windowInfo.startDateKey ||
        entry.localDateKey > windowInfo.endDateKey
      ) {
        continue;
      }

      const bucketKey = getBucketKeyForLocalDate(entry.localDate, windowInfo.granularity);
      const bucketMap = bucketCategoryMap.get(bucketKey);
      if (!bucketMap) continue;

      const allocations =
        options.groupBy === 'subject'
          ? [{ categoryId: entry.session.subject_id, seconds: entry.durationSeconds }]
          : splitSessionDurationByTopics(entry.session, entry.durationSeconds);

      for (const alloc of allocations) {
        if (alloc.seconds <= 0) continue;
        bucketMap.set(alloc.categoryId, (bucketMap.get(alloc.categoryId) ?? 0) + alloc.seconds);
        categoryTotals.set(
          alloc.categoryId,
          (categoryTotals.get(alloc.categoryId) ?? 0) + alloc.seconds,
        );
        grandTotalSeconds += alloc.seconds;
      }
    }
  }

  // Build sorted full categories list (side panel ALWAYS shows all categories without truncation)
  const rawCategories = Array.from(categoryTotals.entries())
    .filter(([, totalSeconds]) => totalSeconds > 0)
    .map(([id, totalSeconds]) => {
      if (options.groupBy === 'subject') {
        const subj = subjectById.get(id);
        return {
          id,
          name: subj ? subj.name : 'Disciplina removida',
          color_hex: subj ? subj.color_hex : '#64748b',
          totalSeconds,
        };
      }

      if (id === TIMELINE_NO_TOPIC_ID) {
        return {
          id,
          name: 'Sem assunto definido',
          color_hex: '#64748b',
          totalSeconds,
        };
      }

      const topic = topicById.get(id);
      return {
        id,
        name: topic && topic.deleted_at === null ? topic.name : 'Assunto removido',
        color_hex: '', // assigned below by descending rank so top topics always get distinct colors
        totalSeconds,
      };
    })
    .sort((a, b) => b.totalSeconds - a.totalSeconds || a.name.localeCompare(b.name, 'pt-BR'));

  let topicColorCursor = 0;
  const categories: TimelineCategorySummary[] = rawCategories.map((cat) => {
    let colorHex = cat.color_hex;
    if (options.groupBy === 'topic' && cat.id !== TIMELINE_NO_TOPIC_ID) {
      colorHex = SUBJECT_COLOR_PALETTE[topicColorCursor % SUBJECT_COLOR_PALETTE.length];
      topicColorCursor += 1;
    }
    return {
      id: cat.id,
      name: cat.name,
      color_hex: colorHex,
      totalSeconds: cat.totalSeconds,
      sharePct: grandTotalSeconds > 0 ? (cat.totalSeconds / grandTotalSeconds) * 100 : 0,
    };
  });

  const effectiveIsolatedId =
    options.isolatedCategoryId && categories.some((c) => c.id === options.isolatedCategoryId)
      ? options.isolatedCategoryId
      : null;

  const hasOtherBucket = categories.length > topLimit;
  const otherCategoriesCount = Math.max(0, categories.length - topLimit);

  // Determine chartSeries and mapping from raw categoryId -> chart series id
  const chartSeries: TimelineSeriesDescriptor[] = [];
  const categoryToSeriesId = new Map<string, string>();

  if (effectiveIsolatedId !== null) {
    const isolated = categories.find((c) => c.id === effectiveIsolatedId)!;
    chartSeries.push({
      id: isolated.id,
      dataKey: makeSeriesDataKey(isolated.id),
      name: isolated.name,
      color_hex: isolated.color_hex,
      totalSeconds: isolated.totalSeconds,
      isOther: false,
      groupedCount: 1,
    });
    categoryToSeriesId.set(isolated.id, isolated.id);
  } else if (!showAllSeries && hasOtherBucket) {
    const topCats = categories.slice(0, topLimit);
    const otherCats = categories.slice(topLimit);
    for (const c of topCats) {
      chartSeries.push({
        id: c.id,
        dataKey: makeSeriesDataKey(c.id),
        name: c.name,
        color_hex: c.color_hex,
        totalSeconds: c.totalSeconds,
        isOther: false,
        groupedCount: 1,
      });
      categoryToSeriesId.set(c.id, c.id);
    }

    const otherTotal = otherCats.reduce((acc, c) => acc + c.totalSeconds, 0);
    chartSeries.push({
      id: TIMELINE_OTHER_SERIES_ID,
      dataKey: makeSeriesDataKey(TIMELINE_OTHER_SERIES_ID),
      name: 'Outras',
      color_hex: 'var(--chart-other, #64748b)',
      totalSeconds: otherTotal,
      isOther: true,
      groupedCount: otherCats.length,
    });
    for (const c of otherCats) {
      categoryToSeriesId.set(c.id, TIMELINE_OTHER_SERIES_ID);
    }
  } else {
    for (const c of categories) {
      chartSeries.push({
        id: c.id,
        dataKey: makeSeriesDataKey(c.id),
        name: c.name,
        color_hex: c.color_hex,
        totalSeconds: c.totalSeconds,
        isOther: false,
        groupedCount: 1,
      });
      categoryToSeriesId.set(c.id, c.id);
    }
  }

  let displayedTotalSeconds = 0;

  const buckets: TimelineBucket[] = windowInfo.buckets.map((skel) => {
    const rawMap = bucketCategoryMap.get(skel.key) ?? new Map<string, number>();
    const valuesSeconds: Record<string, number> = {};
    const valuesHours: Record<string, number> = {};
    const chartRow: Record<string, string | number> = {
      key: skel.key,
      label: skel.label,
      tooltipTitle: skel.tooltipTitle,
    };

    for (const s of chartSeries) {
      valuesSeconds[s.id] = 0;
    }

    let bucketTotalSeconds = 0;
    for (const [catId, seconds] of rawMap.entries()) {
      const targetSeriesId = categoryToSeriesId.get(catId);
      if (!targetSeriesId) continue;
      valuesSeconds[targetSeriesId] = (valuesSeconds[targetSeriesId] ?? 0) + seconds;
      bucketTotalSeconds += seconds;
    }

    for (const s of chartSeries) {
      const sec = valuesSeconds[s.id] ?? 0;
      const hrs = sec / 3600;
      valuesHours[s.id] = hrs;
      chartRow[s.dataKey] = hrs;
    }

    chartRow.totalSeconds = bucketTotalSeconds;
    displayedTotalSeconds += bucketTotalSeconds;

    return {
      key: skel.key,
      label: skel.label,
      tooltipTitle: skel.tooltipTitle,
      totalSeconds: bucketTotalSeconds,
      valuesSeconds,
      valuesHours,
      chartRow,
    };
  });

  return {
    granularity: windowInfo.granularity,
    periodTitle: windowInfo.periodTitle,
    rangeLabel: windowInfo.rangeLabel,
    startDateKey: windowInfo.startDateKey,
    endDateKey: windowInfo.endDateKey,
    grandTotalSeconds,
    displayedTotalSeconds,
    effectiveIsolatedId,
    categories,
    chartSeries,
    hasOtherBucket,
    otherCategoriesCount,
    buckets,
  };
}
