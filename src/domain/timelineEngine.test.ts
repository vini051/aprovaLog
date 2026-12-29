import { describe, expect, it } from 'vitest';
import {
  pickNextUnusedSubjectColor,
  SUBJECT_COLOR_PALETTE,
  type StudySession,
  type Subject,
  type Topic,
} from '../types/domain';
import {
  computeTimeline,
  formatSecondsAsHhMm,
  formatSecondsAsHoursMinutes,
  TIMELINE_NO_TOPIC_ID,
  TIMELINE_OTHER_SERIES_ID,
} from './timelineEngine';

function makeSubject(id: string, name: string, colorHex: string, archived = false): Subject {
  return {
    id,
    name,
    short_name: name.slice(0, 4).toUpperCase(),
    color_hex: colorHex,
    is_archived: archived,
    updated_at: '2026-01-01T00:00:00.000Z',
    deleted_at: null,
  };
}

function makeTopic(id: string, subjectId: string, name: string, deletedAt: string | null = null): Topic {
  return {
    id,
    subject_id: subjectId,
    parent_topic_id: null,
    name,
    sort_order: 0,
    updated_at: '2026-01-01T00:00:00.000Z',
    deleted_at: deletedAt,
  };
}

function makeSession(overrides: Partial<StudySession>): StudySession {
  return {
    id: crypto.randomUUID(),
    exam_id: null,
    subject_id: 'subj-1',
    study_type: 'theory_pdf',
    started_at_utc: new Date(2026, 4, 10, 14, 0, 0).toISOString(),
    duration_seconds: 3600,
    pages_read: null,
    notes: '',
    input_source: 'manual',
    topic_entries: [],
    questions_mode: 'by_topic',
    aggregate_questions_correct: 0,
    aggregate_questions_wrong: 0,
    aggregate_questions_blank: 0,
    updated_at: '2026-05-10T14:00:00.000Z',
    deleted_at: null,
    ...overrides,
  };
}

describe('timelineEngine — Range Modes (week, month, year, total, custom)', () => {
  const subjA = makeSubject('s1', 'Direito Constitucional', '#10b981');
  const subjB = makeSubject('s2', 'Direito Administrativo', '#0ea5e9');
  const refDate = new Date(2026, 11, 29, 15, 0, 0); // Tue, Dec 29, 2026 (local)

  it('aggregates week mode with 7 daily buckets (ISO Mon..Sun) and supports periodOffset navigation', () => {
    // ISO week containing Tue 2026-12-29 is Mon 2026-12-28 .. Sun 2027-01-03
    // Previous week (offset -1) is Mon 2026-12-21 .. Sun 2026-12-27
    const sessions = [
      makeSession({
        subject_id: 's1',
        started_at_utc: new Date(2026, 11, 28, 10, 0, 0).toISOString(),
        duration_seconds: 3600,
      }),
      makeSession({
        subject_id: 's2',
        started_at_utc: new Date(2026, 11, 29, 18, 0, 0).toISOString(),
        duration_seconds: 1800,
      }),
      makeSession({
        subject_id: 's1',
        started_at_utc: new Date(2026, 11, 22, 10, 0, 0).toISOString(), // previous week
        duration_seconds: 7200,
      }),
    ];

    const currWeek = computeTimeline(sessions, [subjA, subjB], [], {
      groupBy: 'subject',
      rangeMode: 'week',
      examId: 'all',
      periodOffset: 0,
      referenceDate: refDate,
    });

    expect(currWeek.granularity).toBe('day');
    expect(currWeek.buckets).toHaveLength(7);
    expect(currWeek.buckets.map((b) => b.label)).toEqual([
      'Seg',
      'Ter',
      'Qua',
      'Qui',
      'Sex',
      'Sáb',
      'Dom',
    ]);
    expect(currWeek.periodTitle).toBe('28/12/2026 – 03/01/2027');
    expect(currWeek.grandTotalSeconds).toBe(5400);
    expect(currWeek.buckets[0].totalSeconds).toBe(3600);
    expect(currWeek.buckets[1].totalSeconds).toBe(1800);

    const prevWeek = computeTimeline(sessions, [subjA, subjB], [], {
      groupBy: 'subject',
      rangeMode: 'week',
      examId: 'all',
      periodOffset: -1,
      referenceDate: refDate,
    });
    expect(prevWeek.periodTitle).toBe('21/12/2026 – 27/12/2026');
    expect(prevWeek.grandTotalSeconds).toBe(7200);
    expect(prevWeek.buckets[1].totalSeconds).toBe(7200);
  });

  it('aggregates month mode with exact calendar days (1..31) and month title', () => {
    const sessions = [
      makeSession({
        subject_id: 's1',
        started_at_utc: new Date(2026, 11, 1, 9, 0, 0).toISOString(),
        duration_seconds: 3600,
      }),
      makeSession({
        subject_id: 's2',
        started_at_utc: new Date(2026, 11, 31, 14, 0, 0).toISOString(),
        duration_seconds: 5400,
      }),
      makeSession({
        subject_id: 's1',
        started_at_utc: new Date(2026, 10, 15, 10, 0, 0).toISOString(), // November
        duration_seconds: 1800,
      }),
    ];

    const dec = computeTimeline(sessions, [subjA, subjB], [], {
      groupBy: 'subject',
      rangeMode: 'month',
      examId: 'all',
      periodOffset: 0,
      referenceDate: refDate,
    });

    expect(dec.granularity).toBe('day');
    expect(dec.periodTitle).toBe('Dezembro 2026');
    expect(dec.rangeLabel).toBe('01/12/2026 a 31/12/2026');
    expect(dec.buckets).toHaveLength(31);
    expect(dec.buckets[0].label).toBe('1');
    expect(dec.buckets[30].label).toBe('31');
    expect(dec.buckets[0].totalSeconds).toBe(3600);
    expect(dec.buckets[30].totalSeconds).toBe(5400);
    expect(dec.grandTotalSeconds).toBe(9000);

    // February 2026 has 28 days
    const feb = computeTimeline(sessions, [subjA, subjB], [], {
      groupBy: 'subject',
      rangeMode: 'month',
      examId: 'all',
      periodOffset: -10,
      referenceDate: refDate,
    });
    expect(feb.periodTitle).toBe('Fevereiro 2026');
    expect(feb.buckets).toHaveLength(28);
  });

  it('aggregates year mode with 12 monthly buckets (Jan..Dez) and year navigation', () => {
    const sessions = [
      makeSession({
        subject_id: 's1',
        started_at_utc: new Date(2026, 0, 15, 10, 0, 0).toISOString(),
        duration_seconds: 3600,
      }),
      makeSession({
        subject_id: 's2',
        started_at_utc: new Date(2026, 6, 20, 10, 0, 0).toISOString(),
        duration_seconds: 7200,
      }),
      makeSession({
        subject_id: 's1',
        started_at_utc: new Date(2025, 11, 20, 10, 0, 0).toISOString(),
        duration_seconds: 1800,
      }),
    ];

    const y2026 = computeTimeline(sessions, [subjA, subjB], [], {
      groupBy: 'subject',
      rangeMode: 'year',
      examId: 'all',
      periodOffset: 0,
      referenceDate: refDate,
    });

    expect(y2026.granularity).toBe('month');
    expect(y2026.periodTitle).toBe('2026');
    expect(y2026.rangeLabel).toBe('01/01/2026 a 31/12/2026');
    expect(y2026.buckets).toHaveLength(12);
    expect(y2026.buckets[0].label).toBe('Jan');
    expect(y2026.buckets[11].label).toBe('Dez');
    expect(y2026.buckets[0].totalSeconds).toBe(3600);
    expect(y2026.buckets[6].totalSeconds).toBe(7200);
    expect(y2026.grandTotalSeconds).toBe(10800);

    const y2025 = computeTimeline(sessions, [subjA, subjB], [], {
      groupBy: 'subject',
      rangeMode: 'year',
      examId: 'all',
      periodOffset: -1,
      referenceDate: refDate,
    });
    expect(y2025.periodTitle).toBe('2025');
    expect(y2025.grandTotalSeconds).toBe(1800);
    expect(y2025.buckets[11].totalSeconds).toBe(1800);
  });

  it('switches total mode automatically between monthly (<= 24 months) and yearly (> 24 months)', () => {
    const shortHistory = [
      makeSession({
        subject_id: 's1',
        started_at_utc: new Date(2025, 6, 10, 10, 0, 0).toISOString(), // Jul 2025
        duration_seconds: 3600,
      }),
      makeSession({
        subject_id: 's2',
        started_at_utc: new Date(2026, 5, 10, 10, 0, 0).toISOString(), // Jun 2026 (12 months span)
        duration_seconds: 7200,
      }),
    ];

    const totalShort = computeTimeline(shortHistory, [subjA, subjB], [], {
      groupBy: 'subject',
      rangeMode: 'total',
      examId: 'all',
      referenceDate: refDate,
    });
    expect(totalShort.granularity).toBe('month');
    expect(totalShort.buckets).toHaveLength(12);
    expect(totalShort.buckets[0].label).toBe('07/25');
    expect(totalShort.buckets[11].label).toBe('06/26');
    expect(totalShort.grandTotalSeconds).toBe(10800);

    const longHistory = [
      makeSession({
        subject_id: 's1',
        started_at_utc: new Date(2023, 2, 10, 10, 0, 0).toISOString(), // Mar 2023
        duration_seconds: 3600,
      }),
      makeSession({
        subject_id: 's2',
        started_at_utc: new Date(2026, 11, 20, 10, 0, 0).toISOString(), // Dec 2026 (46 months > 24)
        duration_seconds: 5400,
      }),
    ];

    const totalLong = computeTimeline(longHistory, [subjA, subjB], [], {
      groupBy: 'subject',
      rangeMode: 'total',
      examId: 'all',
      referenceDate: refDate,
    });
    expect(totalLong.granularity).toBe('year');
    expect(totalLong.buckets.map((b) => b.label)).toEqual(['2023', '2024', '2025', '2026']);
    expect(totalLong.buckets[0].totalSeconds).toBe(3600);
    expect(totalLong.buckets[3].totalSeconds).toBe(5400);
    expect(totalLong.grandTotalSeconds).toBe(9000);
  });

  it('switches custom mode granularity automatically (<=45d day, <=180d week, >180d month) and normalizes reversed dates', () => {
    const sessions = [
      makeSession({
        subject_id: 's1',
        started_at_utc: new Date(2026, 2, 15, 10, 0, 0).toISOString(),
        duration_seconds: 3600,
      }),
    ];

    // 31 days -> daily
    const customDay = computeTimeline(sessions, [subjA], [], {
      groupBy: 'subject',
      rangeMode: 'custom',
      examId: 'all',
      customStartDate: '2026-03-01',
      customEndDate: '2026-03-31',
      referenceDate: refDate,
    });
    expect(customDay.granularity).toBe('day');
    expect(customDay.buckets).toHaveLength(31);
    expect(customDay.grandTotalSeconds).toBe(3600);

    // 92 days (reversed input order) -> weekly
    const customWeek = computeTimeline(sessions, [subjA], [], {
      groupBy: 'subject',
      rangeMode: 'custom',
      examId: 'all',
      customStartDate: '2026-05-31',
      customEndDate: '2026-03-01',
      referenceDate: refDate,
    });
    expect(customWeek.granularity).toBe('week');
    expect(customWeek.startDateKey).toBe('2026-03-01');
    expect(customWeek.endDateKey).toBe('2026-05-31');
    expect(customWeek.grandTotalSeconds).toBe(3600);

    // 300 days -> monthly
    const customMonth = computeTimeline(sessions, [subjA], [], {
      groupBy: 'subject',
      rangeMode: 'custom',
      examId: 'all',
      customStartDate: '2026-01-01',
      customEndDate: '2026-10-27',
      referenceDate: refDate,
    });
    expect(customMonth.granularity).toBe('month');
    expect(customMonth.buckets).toHaveLength(10);
    expect(customMonth.buckets[2].label).toBe('03/26');
    expect(customMonth.buckets[2].totalSeconds).toBe(3600);
  });
});

describe('timelineEngine — Top-7 + Outras, Isolation, Topic Mode & Local Timezone (UTC-3)', () => {
  it('groups > 7 subjects into Top 7 + Outras while keeping exact bar sum and full side-panel breakdown', () => {
    const subjects = Array.from({ length: 10 }, (_, idx) =>
      makeSubject(`s${idx + 1}`, `Disciplina ${idx + 1}`, SUBJECT_COLOR_PALETTE[idx]),
    );

    // Durations strictly decreasing: 10h, 9h, 8h, 7h, 6h, 5h, 4h, 3h, 2h, 1h -> total = 55h
    const sessions = subjects.map((subj, idx) =>
      makeSession({
        subject_id: subj.id,
        started_at_utc: new Date(2026, idx % 3, 10, 12, 0, 0).toISOString(),
        duration_seconds: (10 - idx) * 3600,
      }),
    );

    const res = computeTimeline(sessions, subjects, [], {
      groupBy: 'subject',
      rangeMode: 'year',
      examId: 'all',
      referenceDate: new Date(2026, 6, 1, 12, 0, 0),
    });

    expect(res.grandTotalSeconds).toBe(55 * 3600);
    expect(res.hasOtherBucket).toBe(true);
    expect(res.otherCategoriesCount).toBe(3);

    // Side panel keeps ALL 10 subjects individually
    expect(res.categories).toHaveLength(10);
    expect(res.categories[0].id).toBe('s1');
    expect(res.categories[9].id).toBe('s10');
    const shareSum = res.categories.reduce((acc, c) => acc + c.sharePct, 0);
    expect(shareSum).toBeCloseTo(100, 6);

    // Chart has strictly 7 top subjects + 1 "Outras" series = 8
    expect(res.chartSeries).toHaveLength(8);
    const otherSeries = res.chartSeries[7];
    expect(otherSeries.id).toBe(TIMELINE_OTHER_SERIES_ID);
    expect(otherSeries.name).toBe('Outras');
    expect(otherSeries.isOther).toBe(true);
    expect(otherSeries.groupedCount).toBe(3);
    expect(otherSeries.totalSeconds).toBe((3 + 2 + 1) * 3600);
    expect(otherSeries.color_hex).toContain('--chart-other');

    // Sum of all stacked bars across all buckets MUST equal grandTotalSeconds exactly
    const stackedTotalSeconds = res.buckets.reduce((acc, bucket) => {
      const barSum = res.chartSeries.reduce(
        (sAcc, series) => sAcc + (bucket.valuesSeconds[series.id] ?? 0),
        0,
      );
      expect(barSum).toBe(bucket.totalSeconds);
      return acc + barSum;
    }, 0);
    expect(stackedTotalSeconds).toBe(res.grandTotalSeconds);

    // showAllSeries = true expands all 10 individually with no Outras series
    const expanded = computeTimeline(sessions, subjects, [], {
      groupBy: 'subject',
      rangeMode: 'year',
      examId: 'all',
      showAllSeries: true,
      referenceDate: new Date(2026, 6, 1, 12, 0, 0),
    });
    expect(expanded.chartSeries).toHaveLength(10);
    expect(expanded.chartSeries.some((s) => s.isOther)).toBe(false);

    // Isolating a subject that was inside "Outras" (s9 = 2h) displays ONLY s9 on baseline y=0
    const isolated = computeTimeline(sessions, subjects, [], {
      groupBy: 'subject',
      rangeMode: 'year',
      examId: 'all',
      isolatedCategoryId: 's9',
      referenceDate: new Date(2026, 6, 1, 12, 0, 0),
    });
    expect(isolated.effectiveIsolatedId).toBe('s9');
    expect(isolated.chartSeries).toHaveLength(1);
    expect(isolated.chartSeries[0].id).toBe('s9');
    expect(isolated.displayedTotalSeconds).toBe(2 * 3600);
    // Grand total & full side panel remain intact for percentage context
    expect(isolated.grandTotalSeconds).toBe(55 * 3600);
    expect(isolated.categories).toHaveLength(10);
  });

  it('keeps 23:30 local sessions (crossing UTC midnight in UTC-3) on the exact local day and month', () => {
    const subj = makeSubject('s1', 'Português', '#10b981');
    // Local April 30, 2026 23:30 (in America/Sao_Paulo UTC-3 => 2026-05-01T02:30:00.000Z)
    const aprilEndLateNight = new Date(2026, 3, 30, 23, 30, 0);
    // Local Sunday Dec 27, 2026 23:30 (in America/Sao_Paulo UTC-3 => 2026-12-28T02:30:00.000Z)
    const sundayLateNight = new Date(2026, 11, 27, 23, 30, 0);

    if (aprilEndLateNight.getTimezoneOffset() === 180) {
      expect(aprilEndLateNight.toISOString()).toBe('2026-05-01T02:30:00.000Z');
      expect(sundayLateNight.toISOString()).toBe('2026-12-28T02:30:00.000Z');
    }

    const sessions = [
      makeSession({
        subject_id: 's1',
        started_at_utc: aprilEndLateNight.toISOString(),
        duration_seconds: 3600,
      }),
      makeSession({
        subject_id: 's1',
        started_at_utc: sundayLateNight.toISOString(),
        duration_seconds: 1800,
      }),
    ];

    // Year view: April 30 23:30 MUST land in April (index 3), NOT May (index 4)
    const yearRes = computeTimeline(sessions, [subj], [], {
      groupBy: 'subject',
      rangeMode: 'year',
      examId: 'all',
      referenceDate: new Date(2026, 5, 15, 12, 0, 0),
    });
    expect(yearRes.buckets[3].label).toBe('Abr');
    expect(yearRes.buckets[3].totalSeconds).toBe(3600);
    expect(yearRes.buckets[4].label).toBe('Mai');
    expect(yearRes.buckets[4].totalSeconds).toBe(0);

    // Month view for April: MUST land on day 30
    const aprilRes = computeTimeline(sessions, [subj], [], {
      groupBy: 'subject',
      rangeMode: 'month',
      examId: 'all',
      referenceDate: new Date(2026, 3, 15, 12, 0, 0),
    });
    expect(aprilRes.buckets[29].label).toBe('30');
    expect(aprilRes.buckets[29].totalSeconds).toBe(3600);

    // Week view for Mon Dec 21 .. Sun Dec 27: Sunday 23:30 MUST land on Dom (index 6), NOT bleed into next week
    const weekRes = computeTimeline(sessions, [subj], [], {
      groupBy: 'subject',
      rangeMode: 'week',
      examId: 'all',
      referenceDate: new Date(2026, 11, 24, 12, 0, 0),
    });
    expect(weekRes.buckets[6].label).toBe('Dom');
    expect(weekRes.buckets[6].totalSeconds).toBe(1800);
  });

  it('aggregates Topic mode accurately across single, multi-topic, untagged, and soft-deleted topics', () => {
    const subjA = makeSubject('s1', 'Direito Penal', '#f43f5e');
    const subjB = makeSubject('s2', 'Outra', '#3b82f6');
    const t1 = makeTopic('t1', 's1', 'Teoria do Crime');
    const t2 = makeTopic('t2', 's1', 'Penas');
    const tDel = makeTopic('t3', 's1', 'Removido', '2026-04-01T00:00:00.000Z');

    const sessions = [
      // Single topic -> full 3600s
      makeSession({
        exam_id: 'ex-1',
        subject_id: 's1',
        started_at_utc: new Date(2026, 2, 10, 10, 0, 0).toISOString(),
        duration_seconds: 3600,
        topic_entries: [
          { topic_id: 't1', questions_correct: 5, questions_wrong: 1, questions_blank: 0 },
        ],
      }),
      // Multi-topic without explicit duration -> 50/50 split (1800s each)
      makeSession({
        exam_id: 'ex-1',
        subject_id: 's1',
        started_at_utc: new Date(2026, 2, 12, 10, 0, 0).toISOString(),
        duration_seconds: 3600,
        topic_entries: [
          { topic_id: 't1', questions_correct: 2, questions_wrong: 0, questions_blank: 0 },
          { topic_id: 't2', questions_correct: 2, questions_wrong: 0, questions_blank: 0 },
        ],
      }),
      // Session with no topic_entries -> TIMELINE_NO_TOPIC_ID (1200s)
      makeSession({
        exam_id: 'ex-1',
        subject_id: 's1',
        started_at_utc: new Date(2026, 2, 14, 10, 0, 0).toISOString(),
        duration_seconds: 1200,
        topic_entries: [],
      }),
      // Session referencing soft-deleted topic -> fallback name 'Assunto removido' (600s)
      makeSession({
        exam_id: 'ex-1',
        subject_id: 's1',
        started_at_utc: new Date(2026, 2, 15, 10, 0, 0).toISOString(),
        duration_seconds: 600,
        topic_entries: [
          { topic_id: 't3', questions_correct: 0, questions_wrong: 0, questions_blank: 0 },
        ],
      }),
      // Different exam (must be excluded when examId = 'ex-1')
      makeSession({
        exam_id: 'ex-other',
        subject_id: 's1',
        started_at_utc: new Date(2026, 2, 16, 10, 0, 0).toISOString(),
        duration_seconds: 9999,
        topic_entries: [
          { topic_id: 't2', questions_correct: 0, questions_wrong: 0, questions_blank: 0 },
        ],
      }),
      // Different subject (must be excluded)
      makeSession({
        exam_id: 'ex-1',
        subject_id: 's2',
        started_at_utc: new Date(2026, 2, 17, 10, 0, 0).toISOString(),
        duration_seconds: 9999,
      }),
    ];

    const res = computeTimeline(sessions, [subjA, subjB], [t1, t2, tDel], {
      groupBy: 'topic',
      rangeMode: 'year',
      examId: 'ex-1',
      subjectId: 's1',
      referenceDate: new Date(2026, 5, 1, 12, 0, 0),
    });

    // Total for ex-1 & s1: 3600 + 3600 + 1200 + 600 = 9000s
    expect(res.grandTotalSeconds).toBe(9000);
    expect(res.categories.map((c) => [c.id, c.name, c.totalSeconds])).toEqual([
      ['t1', 'Teoria do Crime', 5400],
      ['t2', 'Penas', 1800],
      [TIMELINE_NO_TOPIC_ID, 'Sem assunto definido', 1200],
      ['t3', 'Assunto removido', 600],
    ]);
    // Distinct colors assigned to active topics
    expect(res.categories[0].color_hex).not.toBe(res.categories[1].color_hex);

    // Formatting helpers sanity
    expect(formatSecondsAsHhMm(7500)).toBe('02:05');
    expect(formatSecondsAsHoursMinutes(65 * 3600 + 53 * 60)).toBe('65h 53m');
    expect(formatSecondsAsHoursMinutes(45 * 60)).toBe('45m');
  });
});

describe('20-Color Subject Palette & pickNextUnusedSubjectColor', () => {
  it('provides 20 unique hex colors and pre-selects the first unused active color before rotating', () => {
    expect(SUBJECT_COLOR_PALETTE).toHaveLength(20);
    expect(new Set(SUBJECT_COLOR_PALETTE.map((c) => c.toLowerCase())).size).toBe(20);

    // Archived and soft-deleted subjects should NOT reserve colors
    const subjects: Subject[] = [
      makeSubject('s1', 'A', SUBJECT_COLOR_PALETTE[0], false),
      makeSubject('s2', 'B', SUBJECT_COLOR_PALETTE[1], true), // archived -> color #2 is free
      {
        ...makeSubject('s3', 'C', SUBJECT_COLOR_PALETTE[2], false),
        deleted_at: '2026-05-01T00:00:00.000Z', // deleted -> color #3 is free
      },
    ];
    expect(pickNextUnusedSubjectColor(subjects)).toBe(SUBJECT_COLOR_PALETTE[1]);

    // When all 20 colors are used by active subjects, rotates deterministically
    const all20 = SUBJECT_COLOR_PALETTE.map((hex, i) => makeSubject(`all-${i}`, `M${i}`, hex));
    expect(pickNextUnusedSubjectColor(all20, 0)).toBe(SUBJECT_COLOR_PALETTE[0]);
    expect(pickNextUnusedSubjectColor(all20, 3)).toBe(SUBJECT_COLOR_PALETTE[3]);
  });
});
