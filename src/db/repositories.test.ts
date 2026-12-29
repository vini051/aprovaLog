import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSyllabusText } from '../domain/syllabusParser';
import { db } from './db';
import {
  applyBulkSyllabusImport,
  createExam,
  createStudySession,
  updateStudySession,
} from './repositories';

describe('StudySession month change and pending_tombstones', () => {
  beforeEach(async () => {
    await db.study_sessions.clear();
    await db.pending_tombstones.clear();
  });

  it('records pending_tombstone for old month and bumps moved session updated_at strictly past tombstone', async () => {
    const created = await createStudySession({
      exam_id: null,
      subject_id: 'subj-1',
      study_type: 'theory_pdf',
      started_at_utc: '2026-01-25T14:00:00.000Z',
      duration_seconds: 3600,
      pages_read: 20,
      notes: 'Sessão de janeiro',
      input_source: 'manual',
      topic_entries: [],
      questions_mode: 'aggregate',
      aggregate_questions_correct: 10,
      aggregate_questions_wrong: 2,
      aggregate_questions_blank: 0,
    });

    const moved = await updateStudySession(created.id, {
      started_at_utc: '2026-02-02T14:00:00.000Z',
    });

    expect(moved).toBeDefined();
    expect(moved!.started_at_utc.slice(0, 7)).toBe('2026-02');
    expect(moved!.is_dirty).toBe(true);

    const tombstones = await db.pending_tombstones.toArray();
    expect(tombstones).toHaveLength(1);
    expect(tombstones[0].id).toBe(created.id);
    expect(tombstones[0].month_key).toBe('2026-01');
    expect(Date.parse(moved!.updated_at)).toBeGreaterThan(Date.parse(tombstones[0].deleted_at));

    // Moving back to 2026-01 before sync clears the stale 2026-01 tombstone and tombstones 2026-02
    await updateStudySession(created.id, {
      started_at_utc: '2026-01-28T14:00:00.000Z',
    });
    const afterReturn = await db.pending_tombstones.toArray();
    expect(afterReturn).toHaveLength(1);
    expect(afterReturn[0].month_key).toBe('2026-02');
  });
});

describe('applyBulkSyllabusImport (atomic batch)', () => {
  beforeEach(async () => {
    await Promise.all([
      db.exams.clear(),
      db.subjects.clear(),
      db.topics.clear(),
      db.exam_topics.clear(),
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persists hundreds of topics atomically in batch and deduplicates case/accent-insensitively on re-import', async () => {
    const exam = await createExam({
      name: 'Auditor Fiscal 2026',
      board: 'FGV',
      scoring_mode: 'standard',
      exam_date: '2026-11-15',
      is_active: true,
    });

    // Build 500 topics across 5 subjects (10 units × 10 items each = 100 topics per subject)
    const lines: string[] = [];
    for (let s = 1; s <= 5; s++) {
      lines.push(`Disciplina Estratégica ${s}:`);
      for (let u = 1; u <= 10; u++) {
        lines.push(`  ${u} Unidade Principal ${u} (Acentuação)`);
        for (let c = 1; c <= 9; c++) {
          lines.push(`    ${u}.${c} Subassunto Técnico ${c}`);
        }
      }
    }

    const parsed = parseSyllabusText(lines.join('\r\n'), {
      mode: 'indented',
      existingSubjects: [],
      existingTopics: [],
    });
    expect(parsed.stats.totalTopics).toBe(500);

    const firstSummary = await applyBulkSyllabusImport(parsed, exam.id);
    expect(firstSummary.createdSubjects).toBe(5);
    expect(firstSummary.createdTopics).toBe(500);
    expect(firstSummary.linkedExamTopics).toBe(500);

    const savedSubjects = await db.subjects.toArray();
    const savedTopics = await db.topics.toArray();
    const savedLinks = await db.exam_topics.toArray();

    expect(savedSubjects).toHaveLength(5);
    expect(savedTopics).toHaveLength(500);
    expect(savedLinks).toHaveLength(500);
    expect(savedSubjects.every((s) => s.is_dirty === true && s.deleted_at === null)).toBe(true);
    expect(savedTopics.every((t) => t.is_dirty === true && t.deleted_at === null)).toBe(true);
    expect(savedLinks.every((l) => l.is_dirty === true && l.deleted_at === null)).toBe(true);

    // Re-import with accent/case differences + 1 genuinely new child topic
    const reimportText = [
      'disciplina estrategica 1:',
      '  1 unidade principal 1 (acentuacao)',
      '    1.1 subassunto tecnico 1',
      '    1.10 Novo Tópico Inédito',
    ].join('\n');

    const reparsed = parseSyllabusText(reimportText, {
      mode: 'indented',
      existingSubjects: savedSubjects,
      existingTopics: savedTopics,
    });

    const secondSummary = await applyBulkSyllabusImport(reparsed, exam.id);
    expect(secondSummary.createdSubjects).toBe(0);
    expect(secondSummary.createdTopics).toBe(1);
    expect(secondSummary.linkedExamTopics).toBe(1);
    expect(await db.subjects.count()).toBe(5);
    expect(await db.topics.count()).toBe(501);
    expect(await db.exam_topics.count()).toBe(501);
  });

  it('rolls back entire transaction cleanly when bulkPut fails, allowing subsequent retries', async () => {
    const parsed = parseSyllabusText(
      [
        'Direito Penal:',
        '  1 Aplicação da Lei Penal',
        '    1.1 Anterioridade e Irretroatividade',
        '  2 Teoria do Crime',
      ].join('\n'),
      {
        mode: 'indented',
        existingSubjects: [],
        existingTopics: [],
      },
    );

    const bulkPutSpy = vi
      .spyOn(db.topics, 'bulkPut')
      .mockRejectedValueOnce(new Error('Simulated QuotaExceededError'));

    await expect(applyBulkSyllabusImport(parsed, null)).rejects.toThrow(
      'Simulated QuotaExceededError',
    );
    expect(bulkPutSpy).toHaveBeenCalledTimes(1);

    // Atomic rollback: neither subjects nor topics should be partially persisted
    expect(await db.subjects.count()).toBe(0);
    expect(await db.topics.count()).toBe(0);
    expect(await db.exam_topics.count()).toBe(0);

    // Subsequent retry succeeds cleanly without stuck state
    const retrySummary = await applyBulkSyllabusImport(parsed, null);
    expect(retrySummary.createdSubjects).toBe(1);
    expect(retrySummary.createdTopics).toBe(3);
    expect(await db.subjects.count()).toBe(1);
    expect(await db.topics.count()).toBe(3);
  });
});
