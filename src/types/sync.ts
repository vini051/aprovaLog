import type {
  AppSettings,
  CycleItem,
  Exam,
  ExamTopic,
  SpacedReview,
  StudyCycle,
  StudySession,
  Subject,
  Topic,
} from './domain';

export interface GitHubSyncConfig {
  owner: string;
  repo: string;
  branch: string;
  pat: string;
}

export type SyncStatusState = 'idle' | 'syncing' | 'success' | 'error' | 'offline';

export interface SyncLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'success' | 'warning' | 'error';
  message: string;
  details?: string;
}

export type CleanEntity<T extends object> = Omit<T, 'is_dirty'>;

export interface TaxonomyPayload {
  schema_version: 1;
  exams: CleanEntity<Exam>[];
  subjects: CleanEntity<Subject>[];
  topics: CleanEntity<Topic>[];
  exam_topics: CleanEntity<ExamTopic>[];
}

export interface SettingsPayload {
  schema_version: 1;
  app_settings: CleanEntity<AppSettings>;
}

export interface MonthlySessionsPayload {
  schema_version: 1;
  month_key: string;
  sessions: CleanEntity<StudySession>[];
}

export interface CyclesPayload {
  schema_version: 1;
  study_cycles: CleanEntity<StudyCycle>[];
  cycle_items: CleanEntity<CycleItem>[];
}

export interface ReviewsPayload {
  schema_version: 1;
  spaced_reviews: CleanEntity<SpacedReview>[];
}

export interface LocalBackupPayload {
  schema_version: 1;
  exported_at: string;
  app: 'AprovaLog';
  data: {
    exams: CleanEntity<Exam>[];
    subjects: CleanEntity<Subject>[];
    topics: CleanEntity<Topic>[];
    exam_topics: CleanEntity<ExamTopic>[];
    study_sessions: CleanEntity<StudySession>[];
    app_settings: CleanEntity<AppSettings>;
    study_cycles?: CleanEntity<StudyCycle>[];
    cycle_items?: CleanEntity<CycleItem>[];
    spaced_reviews?: CleanEntity<SpacedReview>[];
  };
}

export interface SyncResult {
  ok: boolean;
  filesPulled: number;
  filesPushed: number;
  mergedEntities: number;
  pulledCount: number;
  pushedCount: number;
  error?: string;
}
