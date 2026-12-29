import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from './db';
import { createStudySession, updateStudySession } from './repositories';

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
