import { describe, expect, it } from 'vitest';
import { computeTopicHeatmap } from './analyticsEngine';
import { evaluateStudyCycle } from './cycleEngine';
import { computeSubjectBreakdown } from './dashboard';
import {
  batchRescheduleOverdue,
  filterReviewsWithActiveTopics,
  sortReviewQueue,
} from './reviewEngine';
import {
  DEFAULT_APP_SETTINGS,
  type CycleItem,
  type ExamTopic,
  type SpacedReview,
  type StudyCycle,
  type StudySession,
  type Subject,
  type Topic,
} from '../types/domain';

function makeSubject(overrides: Partial<Subject> & { id: string; name: string }): Subject {
  return {
    short_name: overrides.name.slice(0, 4).toUpperCase(),
    color_hex: '#10b981',
    is_archived: false,
    updated_at: '2026-05-01T10:00:00.000Z',
    deleted_at: null,
    ...overrides,
  };
}

function makeTopic(
  overrides: Partial<Topic> & { id: string; subject_id: string; name: string },
): Topic {
  return {
    parent_topic_id: null,
    sort_order: 0,
    updated_at: '2026-05-01T10:00:00.000Z',
    deleted_at: null,
    ...overrides,
  };
}

function makeSession(
  overrides: Partial<StudySession> & { id: string; subject_id: string },
): StudySession {
  return {
    exam_id: null,
    study_type: 'questions',
    started_at_utc: '2026-05-10T12:00:00.000Z',
    duration_seconds: 3600,
    pages_read: null,
    notes: '',
    input_source: 'manual',
    topic_entries: [],
    questions_mode: 'by_topic',
    aggregate_questions_correct: 0,
    aggregate_questions_wrong: 0,
    aggregate_questions_blank: 0,
    updated_at: '2026-05-10T13:00:00.000Z',
    deleted_at: null,
    ...overrides,
  };
}

describe('Referential integrity under soft-deletes and orphans', () => {
  it('cycleEngine ignores cycle_items whose subject is soft-deleted, archived, or missing', () => {
    const subjects: Subject[] = [
      makeSubject({ id: 's-active', name: 'Direito Constitucional' }),
      makeSubject({
        id: 's-deleted',
        name: 'Disciplina Deletada',
        deleted_at: '2026-05-05T00:00:00.000Z',
      }),
      makeSubject({
        id: 's-archived',
        name: 'Disciplina Arquivada',
        is_archived: true,
      }),
    ];

    const cycle: StudyCycle = {
      id: 'cycle-1',
      exam_id: null,
      name: 'Ciclo Principal',
      mode: 'rounds',
      deficit_window_days: 14,
      current_round: 1,
      round_started_at_utc: '2026-05-01T00:00:00.000Z',
      is_active: true,
      updated_at: '2026-05-01T00:00:00.000Z',
      deleted_at: null,
    };

    const items: CycleItem[] = [
      {
        id: 'ci-deleted',
        cycle_id: 'cycle-1',
        subject_id: 's-deleted',
        sort_order: 0,
        target_minutes: 120,
        updated_at: '2026-05-01T00:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'ci-archived',
        cycle_id: 'cycle-1',
        subject_id: 's-archived',
        sort_order: 1,
        target_minutes: 90,
        updated_at: '2026-05-01T00:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'ci-missing',
        cycle_id: 'cycle-1',
        subject_id: 's-nonexistent',
        sort_order: 2,
        target_minutes: 60,
        updated_at: '2026-05-01T00:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'ci-active',
        cycle_id: 'cycle-1',
        subject_id: 's-active',
        sort_order: 3,
        target_minutes: 60,
        updated_at: '2026-05-01T00:00:00.000Z',
        deleted_at: null,
      },
    ];

    const sessions: StudySession[] = [
      makeSession({ id: 'sess-1', subject_id: 's-active', duration_seconds: 3600 }),
      makeSession({ id: 'sess-del', subject_id: 's-deleted', duration_seconds: 1800 }),
    ];

    const roundsEval = evaluateStudyCycle(
      cycle,
      items,
      sessions,
      subjects,
      new Date('2026-05-12T12:00:00.000Z'),
    );

    expect(roundsEval.items).toHaveLength(1);
    expect(roundsEval.items[0].item.subject_id).toBe('s-active');
    expect(roundsEval.totalTargetMinutes).toBe(60);
    expect(roundsEval.items[0].targetPct).toBeCloseTo(100, 5);
    expect(roundsEval.isRoundCompleted).toBe(true);
    expect(roundsEval.suggestedNext).toBeNull();

    const deficitEval = evaluateStudyCycle(
      { ...cycle, mode: 'deficit' },
      items,
      sessions,
      subjects,
      new Date('2026-05-12T12:00:00.000Z'),
    );
    expect(deficitEval.items).toHaveLength(1);
    expect(deficitEval.suggestedNext?.item.subject_id).toBe('s-active');
  });

  it('reviewEngine ignores spaced_reviews pointing to deleted topics or deleted parent subjects', () => {
    const subjects: Subject[] = [
      makeSubject({ id: 's-ok', name: 'Português' }),
      makeSubject({
        id: 's-del',
        name: 'Matemática Removida',
        deleted_at: '2026-05-02T00:00:00.000Z',
      }),
    ];

    const topics: Topic[] = [
      makeTopic({ id: 't-ok', subject_id: 's-ok', name: 'Crase' }),
      makeTopic({
        id: 't-del',
        subject_id: 's-ok',
        name: 'Tópico Deletado',
        deleted_at: '2026-05-03T00:00:00.000Z',
      }),
      makeTopic({
        id: 't-orphan-subj',
        subject_id: 's-del',
        name: 'Tópico de Disciplina Removida',
      }),
    ];

    const reviews: SpacedReview[] = [
      {
        id: 'r-ok',
        topic_id: 't-ok',
        origin_session_id: null,
        scheduled_for_date: '2026-05-05',
        interval_days: 1,
        step_index: 0,
        status: 'pending',
        completed_session_id: null,
        completed_at_utc: null,
        last_accuracy_pct: null,
        updated_at: '2026-05-04T10:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'r-del-topic',
        topic_id: 't-del',
        origin_session_id: null,
        scheduled_for_date: '2026-05-04',
        interval_days: 1,
        step_index: 0,
        status: 'pending',
        completed_session_id: null,
        completed_at_utc: null,
        last_accuracy_pct: null,
        updated_at: '2026-05-03T10:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'r-missing-topic',
        topic_id: 't-does-not-exist',
        origin_session_id: null,
        scheduled_for_date: '2026-05-01',
        interval_days: 1,
        step_index: 0,
        status: 'pending',
        completed_session_id: null,
        completed_at_utc: null,
        last_accuracy_pct: null,
        updated_at: '2026-05-01T10:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'r-del-subject',
        topic_id: 't-orphan-subj',
        origin_session_id: null,
        scheduled_for_date: '2026-05-02',
        interval_days: 1,
        step_index: 0,
        status: 'pending',
        completed_session_id: null,
        completed_at_utc: null,
        last_accuracy_pct: null,
        updated_at: '2026-05-02T10:00:00.000Z',
        deleted_at: null,
      },
    ];

    const filtered = filterReviewsWithActiveTopics(reviews, topics, subjects);
    expect(filtered.map((r) => r.id)).toEqual(['r-ok']);

    const sorted = sortReviewQueue(
      reviews,
      new Map(),
      DEFAULT_APP_SETTINGS,
      '2026-05-10',
      topics,
      subjects,
    );
    expect(sorted.map((item) => item.review.id)).toEqual(['r-ok']);

    const rescheduled = batchRescheduleOverdue(reviews, '2026-05-10', 3, topics, subjects);
    expect(rescheduled).toEqual([
      {
        reviewId: 'r-ok',
        topicId: 't-ok',
        previousDate: '2026-05-05',
        newDate: '2026-05-10',
        dayOffset: 0,
      },
    ]);
  });

  it('analyticsEngine (Heatmap) ignores soft-deleted subjects/topics and safely promotes active child topics', () => {
    const subjects: Subject[] = [
      makeSubject({ id: 's-ok', name: 'Direito Administrativo' }),
      makeSubject({
        id: 's-del',
        name: 'Economia Deletada',
        deleted_at: '2026-05-05T00:00:00.000Z',
      }),
    ];

    const topics: Topic[] = [
      makeTopic({
        id: 't-parent-del',
        subject_id: 's-ok',
        name: 'Pai Deletado',
        deleted_at: '2026-05-06T00:00:00.000Z',
      }),
      makeTopic({
        id: 't-child-alive',
        subject_id: 's-ok',
        parent_topic_id: 't-parent-del',
        name: 'Licitações (Filho Ativo)',
      }),
      makeTopic({
        id: 't-of-del-subj',
        subject_id: 's-del',
        name: 'Microeconomia',
      }),
    ];

    const examTopics: ExamTopic[] = [
      {
        id: 'et-1',
        exam_id: 'exam-1',
        topic_id: 't-parent-del',
        syllabus_code: '1',
        weight: 1,
        theory_completed: false,
        updated_at: '2026-05-01T00:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'et-2',
        exam_id: 'exam-1',
        topic_id: 't-child-alive',
        syllabus_code: '1.1',
        weight: 2,
        theory_completed: true,
        updated_at: '2026-05-01T00:00:00.000Z',
        deleted_at: null,
      },
    ];

    const sessions: StudySession[] = [
      makeSession({
        id: 'sess-ok',
        exam_id: 'exam-1',
        subject_id: 's-ok',
        topic_entries: [
          {
            topic_id: 't-child-alive',
            questions_correct: 8,
            questions_wrong: 2,
            questions_blank: 0,
          },
          {
            topic_id: 't-parent-del',
            questions_correct: 1,
            questions_wrong: 9,
            questions_blank: 0,
          },
        ],
      }),
      makeSession({
        id: 'sess-orphan-subj',
        exam_id: 'exam-1',
        subject_id: 's-del',
        topic_entries: [
          {
            topic_id: 't-of-del-subj',
            questions_correct: 5,
            questions_wrong: 5,
            questions_blank: 0,
          },
        ],
      }),
    ];

    const heatmap = computeTopicHeatmap(subjects, topics, examTopics, sessions, {
      examId: 'exam-1',
      subjectId: 'all',
      minQuestions: 0,
      sortBy: 'syllabus_order',
      scoringView: 'gross',
      referenceDate: new Date('2026-05-12T12:00:00.000Z'),
    });

    expect(heatmap).toHaveLength(1);
    expect(heatmap[0].subject.id).toBe('s-ok');
    // Active child of deleted parent is promoted safely to root; deleted parent is excluded
    expect(heatmap[0].nodes).toHaveLength(1);
    expect(heatmap[0].nodes[0].topic.id).toBe('t-child-alive');
    expect(heatmap[0].nodes[0].rolledUpMetrics.grossPercent).toBeCloseTo(80, 5);
  });

  it('dashboard computeSubjectBreakdown renders safe fallback for sessions pointing to soft-deleted subjects', () => {
    const subjects: Subject[] = [
      makeSubject({ id: 's-alive', name: 'Contabilidade' }),
      makeSubject({
        id: 's-deleted',
        name: 'Auditoria Removida',
        deleted_at: '2026-05-05T00:00:00.000Z',
      }),
    ];

    const sessions: StudySession[] = [
      makeSession({ id: 's1', subject_id: 's-alive', duration_seconds: 1800 }),
      makeSession({ id: 's2', subject_id: 's-deleted', duration_seconds: 3600 }),
      makeSession({ id: 's3', subject_id: 's-nonexistent', duration_seconds: 900 }),
    ];

    const breakdown = computeSubjectBreakdown(sessions, subjects);
    expect(breakdown).toHaveLength(3);

    const aliveRow = breakdown.find((r) => r.subjectId === 's-alive');
    const deletedRow = breakdown.find((r) => r.subjectId === 's-deleted');
    const missingRow = breakdown.find((r) => r.subjectId === 's-nonexistent');

    expect(aliveRow?.name).toBe('Contabilidade');
    expect(deletedRow?.name).toBe('Disciplina removida');
    expect(missingRow?.name).toBe('Disciplina removida');
  });
});
