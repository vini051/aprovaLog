import Dexie, { type EntityTable, type Table } from 'dexie';
import type {
  ActiveTimer,
  AppSettings,
  CycleItem,
  Exam,
  ExamTopic,
  LocalKvEntry,
  PendingTombstone,
  SpacedReview,
  StudyCycle,
  StudySession,
  Subject,
  SyncMeta,
  Topic,
} from '../types/domain';

export class AprovaLogDB extends Dexie {
  exams!: EntityTable<Exam, 'id'>;
  subjects!: EntityTable<Subject, 'id'>;
  topics!: EntityTable<Topic, 'id'>;
  exam_topics!: EntityTable<ExamTopic, 'id'>;
  study_sessions!: EntityTable<StudySession, 'id'>;
  app_settings!: EntityTable<AppSettings, 'id'>;
  sync_meta!: EntityTable<SyncMeta, 'path'>;
  pending_tombstones!: Table<PendingTombstone, [string, string]>;
  active_timer!: EntityTable<ActiveTimer, 'id'>;

  // Phase 2 tables
  study_cycles!: EntityTable<StudyCycle, 'id'>;
  cycle_items!: EntityTable<CycleItem, 'id'>;
  spaced_reviews!: EntityTable<SpacedReview, 'id'>;

  // Local-only redundant KV store (NEVER synced to GitHub or exported in public backups)
  local_kv!: EntityTable<LocalKvEntry, 'key'>;

  constructor(name = 'AprovaLogDB') {
    super(name);

    // Phase 1 schema preserved intact for zero-loss migration
    this.version(1).stores({
      exams: 'id, updated_at',
      subjects: 'id, name, updated_at',
      topics: 'id, subject_id, parent_topic_id, sort_order, updated_at',
      exam_topics: 'id, exam_id, topic_id, [exam_id+topic_id], updated_at',
      study_sessions: 'id, exam_id, subject_id, study_type, started_at_utc, updated_at',
      app_settings: 'id',
      sync_meta: 'path',
      pending_tombstones: '[id+month_key], id, month_key',
      active_timer: 'id',
    });

    // Phase 2 schema extending v1 non-destructively
    this.version(2).stores({
      exams: 'id, updated_at',
      subjects: 'id, name, updated_at',
      topics: 'id, subject_id, parent_topic_id, sort_order, updated_at',
      exam_topics: 'id, exam_id, topic_id, [exam_id+topic_id], updated_at',
      study_sessions: 'id, exam_id, subject_id, study_type, started_at_utc, updated_at',
      app_settings: 'id',
      sync_meta: 'path',
      pending_tombstones: '[id+month_key], id, month_key',
      active_timer: 'id',
      study_cycles: 'id, exam_id, updated_at',
      cycle_items: 'id, cycle_id, subject_id, sort_order, updated_at',
      spaced_reviews: 'id, topic_id, status, scheduled_for_date, updated_at',
    });

    // v3 adds local_kv for redundant local credential persistence without touching any existing table
    this.version(3).stores({
      exams: 'id, updated_at',
      subjects: 'id, name, updated_at',
      topics: 'id, subject_id, parent_topic_id, sort_order, updated_at',
      exam_topics: 'id, exam_id, topic_id, [exam_id+topic_id], updated_at',
      study_sessions: 'id, exam_id, subject_id, study_type, started_at_utc, updated_at',
      app_settings: 'id',
      sync_meta: 'path',
      pending_tombstones: '[id+month_key], id, month_key',
      active_timer: 'id',
      study_cycles: 'id, exam_id, updated_at',
      cycle_items: 'id, cycle_id, subject_id, sort_order, updated_at',
      spaced_reviews: 'id, topic_id, status, scheduled_for_date, updated_at',
      local_kv: 'key',
    });
  }
}

export const db = new AprovaLogDB();
