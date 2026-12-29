import { describe, expect, it } from 'vitest';
import { computeTemporalEvolution, computeTopicHeatmap } from './analyticsEngine';
import type { ExamTopic, StudySession, Subject, Topic } from '../types/domain';

const subjects: Subject[] = [
  {
    id: 'subj-adm',
    name: 'Direito Administrativo',
    short_name: 'DADM',
    color_hex: '#10b981',
    is_archived: false,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
];

const topics: Topic[] = [
  {
    id: 't-parent',
    subject_id: 'subj-adm',
    parent_topic_id: null,
    name: 'Licitações',
    sort_order: 0,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
  {
    id: 't-child-1',
    subject_id: 'subj-adm',
    parent_topic_id: 't-parent',
    name: 'Modalidades',
    sort_order: 0,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
  {
    id: 't-child-2',
    subject_id: 'subj-adm',
    parent_topic_id: 't-parent',
    name: 'Dispensa',
    sort_order: 1,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
  {
    id: 't-unstudied',
    subject_id: 'subj-adm',
    parent_topic_id: null,
    name: 'Improbidade Administrativa',
    sort_order: 1,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
];

const examTopics: ExamTopic[] = [
  {
    id: 'et-1',
    exam_id: 'exam-1',
    topic_id: 't-parent',
    syllabus_code: '1',
    weight: 2,
    theory_completed: true,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
  {
    id: 'et-2',
    exam_id: 'exam-1',
    topic_id: 't-child-1',
    syllabus_code: '1.1',
    weight: 1,
    theory_completed: true,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
  {
    id: 'et-3',
    exam_id: 'exam-1',
    topic_id: 't-child-2',
    syllabus_code: '1.2',
    weight: 1,
    theory_completed: false,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
  {
    id: 'et-4',
    exam_id: 'exam-1',
    topic_id: 't-unstudied',
    syllabus_code: '2',
    weight: 1.5,
    theory_completed: false,
    updated_at: '2026-05-01T00:00:00.000Z',
    deleted_at: null,
  },
];

describe('analyticsEngine — Topic Heatmap & Statistical Integrity', () => {
  it('rolls up child metrics to parent and NEVER contaminates topic accuracy with aggregate sessions', () => {
    const refDate = new Date(2026, 4, 20, 12, 0, 0); // May 20, 2026 local

    const sessions: StudySession[] = [
      // by_topic session on child 1: 8C / 2E / 0B (80% gross, 60% net)
      {
        id: 's-1',
        exam_id: 'exam-1',
        subject_id: 'subj-adm',
        study_type: 'questions',
        started_at_utc: new Date(2026, 4, 15, 10, 0, 0).toISOString(),
        duration_seconds: 1800,
        pages_read: null,
        notes: '',
        input_source: 'manual',
        questions_mode: 'by_topic',
        topic_entries: [
          { topic_id: 't-child-1', questions_correct: 8, questions_wrong: 2, questions_blank: 0 },
        ],
        aggregate_questions_correct: 0,
        aggregate_questions_wrong: 0,
        aggregate_questions_blank: 0,
        updated_at: '2026-05-15T11:00:00.000Z',
        deleted_at: null,
      },
      // by_topic session on child 2: 2C / 8E / 0B (20% gross, -60% net)
      {
        id: 's-2',
        exam_id: 'exam-1',
        subject_id: 'subj-adm',
        study_type: 'questions',
        started_at_utc: new Date(2026, 4, 18, 10, 0, 0).toISOString(),
        duration_seconds: 1200,
        pages_read: null,
        notes: '',
        input_source: 'manual',
        questions_mode: 'by_topic',
        topic_entries: [
          { topic_id: 't-child-2', questions_correct: 2, questions_wrong: 8, questions_blank: 0 },
        ],
        aggregate_questions_correct: 0,
        aggregate_questions_wrong: 0,
        aggregate_questions_blank: 0,
        updated_at: '2026-05-18T11:00:00.000Z',
        deleted_at: null,
      },
      // AGGREGATE session with 100 questions touching both children -> MUST NOT contaminate child 1, child 2, or parent!
      {
        id: 's-agg',
        exam_id: 'exam-1',
        subject_id: 'subj-adm',
        study_type: 'mock_exam',
        started_at_utc: new Date(2026, 4, 19, 10, 0, 0).toISOString(),
        duration_seconds: 3600,
        pages_read: null,
        notes: 'Simulado geral',
        input_source: 'manual',
        questions_mode: 'aggregate',
        topic_entries: [
          { topic_id: 't-child-1', questions_correct: 0, questions_wrong: 0, questions_blank: 0 },
          { topic_id: 't-child-2', questions_correct: 0, questions_wrong: 0, questions_blank: 0 },
        ],
        aggregate_questions_correct: 90,
        aggregate_questions_wrong: 5,
        aggregate_questions_blank: 5,
        updated_at: '2026-05-19T11:00:00.000Z',
        deleted_at: null,
      },
    ];

    const groups = computeTopicHeatmap(subjects, topics, examTopics, sessions, {
      examId: 'exam-1',
      subjectId: 'all',
      minQuestions: 0,
      sortBy: 'worst_accuracy',
      scoringView: 'gross',
      referenceDate: refDate,
    });

    expect(groups).toHaveLength(1);
    const adm = groups[0];

    // Aggregate-only questions reported separately at discipline level
    expect(adm.aggregateOnlyQuestions).toBe(100);
    // by_topic metrics ONLY sum child-1 (10q) + child-2 (10q) = 20q, NOT 120q!
    expect(adm.byTopicMetrics.total).toBe(20);
    expect(adm.byTopicMetrics.grossPercent).toBeCloseTo(50, 5);

    // Exam coverage includes unstudied topic "Improbidade Administrativa"
    expect(adm.examCoverage.linkedCount).toBe(4);
    expect(adm.examCoverage.studiedCount).toBe(3); // parent + 2 children
    expect(adm.examCoverage.theoryCompletedCount).toBe(2);

    const parentNode = adm.nodes.find((n) => n.topic.id === 't-parent')!;
    expect(parentNode.rolledUpMetrics.total).toBe(20);
    expect(parentNode.rolledUpMetrics.correct).toBe(10);
    expect(parentNode.rolledUpMetrics.wrong).toBe(10);
    expect(parentNode.rolledUpMetrics.grossPercent).toBeCloseTo(50, 5);
    expect(parentNode.rolledUpMetrics.netPercent).toBeCloseTo(0, 5);
    expect(parentNode.daysSinceLastStudy).toBe(1); // May 19 -> May 20 = 1 day

    // Children sorted by worst_accuracy: child-2 (20%) before child-1 (80%)
    expect(parentNode.children[0].topic.id).toBe('t-child-2');
    expect(parentNode.children[0].rolledUpMetrics.grossPercent).toBeCloseTo(20, 5);
    expect(parentNode.children[1].topic.id).toBe('t-child-1');
    expect(parentNode.children[1].rolledUpMetrics.grossPercent).toBeCloseTo(80, 5);

    // Unstudied exam topic appears as Pending
    const unstudied = adm.nodes.find((n) => n.topic.id === 't-unstudied')!;
    expect(unstudied.isPending).toBe(true);
    expect(unstudied.syllabusCode).toBe('2');
    expect(unstudied.weight).toBe(1.5);
  });
});

describe('analyticsEngine — Temporal Evolution', () => {
  it('aggregates weekly and monthly gross %, net %, question volume, and hours studied', () => {
    const refDate = new Date(2026, 4, 20, 12, 0, 0); // May 20, 2026

    const sessions: StudySession[] = [
      {
        id: 'e-1',
        exam_id: 'exam-1',
        subject_id: 'subj-adm',
        study_type: 'questions',
        started_at_utc: new Date(2026, 3, 15, 10, 0, 0).toISOString(), // April 2026
        duration_seconds: 3600,
        pages_read: null,
        notes: '',
        input_source: 'manual',
        questions_mode: 'aggregate',
        topic_entries: [],
        aggregate_questions_correct: 15,
        aggregate_questions_wrong: 5,
        aggregate_questions_blank: 0,
        updated_at: '2026-04-15T11:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'e-2',
        exam_id: 'exam-1',
        subject_id: 'subj-adm',
        study_type: 'questions',
        started_at_utc: new Date(2026, 4, 18, 10, 0, 0).toISOString(), // May 2026
        duration_seconds: 5400,
        pages_read: null,
        notes: '',
        input_source: 'manual',
        questions_mode: 'by_topic',
        topic_entries: [
          { topic_id: 't-child-1', questions_correct: 18, questions_wrong: 2, questions_blank: 0 },
        ],
        aggregate_questions_correct: 0,
        aggregate_questions_wrong: 0,
        aggregate_questions_blank: 0,
        updated_at: '2026-05-18T11:00:00.000Z',
        deleted_at: null,
      },
    ];

    const monthly = computeTemporalEvolution(sessions, {
      granularity: 'monthly',
      examId: 'exam-1',
      subjectId: 'all',
      periodsCount: 3,
      referenceDate: refDate,
    });

    expect(monthly).toHaveLength(3);
    const apr = monthly.find((p) => p.periodKey === '2026-04')!;
    const may = monthly.find((p) => p.periodKey === '2026-05')!;

    expect(apr.total_questions).toBe(20);
    expect(apr.gross_pct).toBe(75);
    expect(apr.net_pct).toBe(50);
    expect(apr.hours_studied).toBe(1);

    expect(may.total_questions).toBe(20);
    expect(may.gross_pct).toBe(90);
    expect(may.net_pct).toBe(80);
    expect(may.hours_studied).toBe(1.5);
  });
});
