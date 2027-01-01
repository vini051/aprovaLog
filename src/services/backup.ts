import { db } from '../db/db';
import {
  mergeAppSettingsLww,
  mergeCollectionsLww,
  stripLocalFields,
} from '../domain/mergeLww';
import { toLocalDateKey } from '../domain/streak';
import { normalizeAppSettings } from '../types/domain';
import type { LocalBackupPayload } from '../types/sync';

export async function buildLocalBackupPayload(): Promise<LocalBackupPayload> {
  const [
    exams,
    subjects,
    topics,
    examTopics,
    sessions,
    settings,
    studyCycles,
    cycleItems,
    spacedReviews,
  ] = await Promise.all([
    db.exams.toArray(),
    db.subjects.toArray(),
    db.topics.toArray(),
    db.exam_topics.toArray(),
    db.study_sessions.toArray(),
    db.app_settings.get('global'),
    db.study_cycles.toArray(),
    db.cycle_items.toArray(),
    db.spaced_reviews.toArray(),
  ]);

  return {
    schema_version: 1,
    exported_at: new Date().toISOString(),
    app: 'AprovaLog',
    data: {
      exams: exams.map(stripLocalFields),
      subjects: subjects.map(stripLocalFields),
      topics: topics.map(stripLocalFields),
      exam_topics: examTopics.map(stripLocalFields),
      study_sessions: sessions.map(stripLocalFields),
      app_settings: stripLocalFields(normalizeAppSettings(settings)),
      study_cycles: studyCycles.map(stripLocalFields),
      cycle_items: cycleItems.map(stripLocalFields),
      spaced_reviews: spacedReviews.map(stripLocalFields),
    },
  };
}

export async function downloadLocalBackupJson(): Promise<string> {
  const payload = await buildLocalBackupPayload();
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const dateTag = toLocalDateKey(new Date());
  const filename = `aprovalog-backup-${dateTag}.json`;

  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();

  // Defer revocation so mobile browsers / WebViews finish starting the blob download
  if (typeof setTimeout === 'function') {
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  } else {
    URL.revokeObjectURL(url);
  }

  return filename;
}

export interface BackupRestoreResult {
  exams: number;
  subjects: number;
  topics: number;
  examTopics: number;
  sessions: number;
  cycles: number;
  cycleItems: number;
  reviews: number;
}

export async function importLocalBackupJson(
  rawJson: string,
  mode: 'merge' | 'replace' = 'merge',
): Promise<BackupRestoreResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Arquivo JSON inválido ou corrompido.');
  }

  const candidate = parsed as Partial<LocalBackupPayload>;
  if (
    !candidate ||
    candidate.schema_version !== 1 ||
    !candidate.data ||
    !Array.isArray(candidate.data.exams) ||
    !Array.isArray(candidate.data.subjects) ||
    !Array.isArray(candidate.data.topics) ||
    !Array.isArray(candidate.data.exam_topics) ||
    !Array.isArray(candidate.data.study_sessions)
  ) {
    throw new Error(
      'Formato de backup não reconhecido. Esperado arquivo exportado pelo AprovaLog (schema v1).',
    );
  }

  const incoming = candidate.data;
  // Backward compatibility with Phase 1 backups where Phase 2 arrays did not exist
  const incomingCycles = Array.isArray(incoming.study_cycles) ? incoming.study_cycles : [];
  const incomingCycleItems = Array.isArray(incoming.cycle_items) ? incoming.cycle_items : [];
  const incomingReviews = Array.isArray(incoming.spaced_reviews) ? incoming.spaced_reviews : [];

  if (mode === 'replace') {
    await db.transaction(
      'rw',
      [
        db.exams,
        db.subjects,
        db.topics,
        db.exam_topics,
        db.study_sessions,
        db.app_settings,
        db.study_cycles,
        db.cycle_items,
        db.spaced_reviews,
        db.pending_tombstones,
        db.sync_meta,
      ],
      async () => {
        await Promise.all([
          db.exams.clear(),
          db.subjects.clear(),
          db.topics.clear(),
          db.exam_topics.clear(),
          db.study_sessions.clear(),
          db.study_cycles.clear(),
          db.cycle_items.clear(),
          db.spaced_reviews.clear(),
          db.pending_tombstones.clear(),
          db.sync_meta.clear(),
        ]);

        await db.exams.bulkPut(
          incoming.exams.map((e) => ({ ...stripLocalFields(e), is_dirty: true })),
        );
        await db.subjects.bulkPut(
          incoming.subjects.map((s) => ({ ...stripLocalFields(s), is_dirty: true })),
        );
        await db.topics.bulkPut(
          incoming.topics.map((t) => ({ ...stripLocalFields(t), is_dirty: true })),
        );
        await db.exam_topics.bulkPut(
          incoming.exam_topics.map((et) => ({ ...stripLocalFields(et), is_dirty: true })),
        );
        await db.study_sessions.bulkPut(
          incoming.study_sessions.map((s) => ({ ...stripLocalFields(s), is_dirty: true })),
        );
        await db.study_cycles.bulkPut(
          incomingCycles.map((c) => ({ ...stripLocalFields(c), is_dirty: true })),
        );
        await db.cycle_items.bulkPut(
          incomingCycleItems.map((ci) => ({ ...stripLocalFields(ci), is_dirty: true })),
        );
        await db.spaced_reviews.bulkPut(
          incomingReviews.map((r) => ({ ...stripLocalFields(r), is_dirty: true })),
        );

        if (incoming.app_settings) {
          await db.app_settings.put({
            ...stripLocalFields(normalizeAppSettings(incoming.app_settings)),
            id: 'global',
            is_dirty: true,
          });
        }
      },
    );

    return {
      exams: incoming.exams.length,
      subjects: incoming.subjects.length,
      topics: incoming.topics.length,
      examTopics: incoming.exam_topics.length,
      sessions: incoming.study_sessions.length,
      cycles: incomingCycles.length,
      cycleItems: incomingCycleItems.length,
      reviews: incomingReviews.length,
    };
  }

  // Safe LWW merge mode
  const [
    localExams,
    localSubjects,
    localTopics,
    localExamTopics,
    localSessions,
    localSettings,
    localCycles,
    localCycleItems,
    localReviews,
  ] = await Promise.all([
    db.exams.toArray(),
    db.subjects.toArray(),
    db.topics.toArray(),
    db.exam_topics.toArray(),
    db.study_sessions.toArray(),
    db.app_settings.get('global'),
    db.study_cycles.toArray(),
    db.cycle_items.toArray(),
    db.spaced_reviews.toArray(),
  ]);

  const examsMerged = mergeCollectionsLww(localExams, incoming.exams).merged;
  const subjectsMerged = mergeCollectionsLww(localSubjects, incoming.subjects).merged;
  const topicsMerged = mergeCollectionsLww(localTopics, incoming.topics).merged;
  const examTopicsMerged = mergeCollectionsLww(localExamTopics, incoming.exam_topics).merged;
  const sessionsMerged = mergeCollectionsLww(localSessions, incoming.study_sessions).merged;
  const cyclesMerged = mergeCollectionsLww(localCycles, incomingCycles).merged;
  const cycleItemsMerged = mergeCollectionsLww(localCycleItems, incomingCycleItems).merged;
  const reviewsMerged = mergeCollectionsLww(localReviews, incomingReviews).merged;
  const settingsMerged = incoming.app_settings
    ? mergeAppSettingsLww(localSettings, incoming.app_settings).winner
    : stripLocalFields(normalizeAppSettings(localSettings));

  await db.transaction(
    'rw',
    [
      db.exams,
      db.subjects,
      db.topics,
      db.exam_topics,
      db.study_sessions,
      db.app_settings,
      db.study_cycles,
      db.cycle_items,
      db.spaced_reviews,
    ],
    async () => {
      await db.exams.bulkPut(examsMerged.map((e) => ({ ...e, is_dirty: true })));
      await db.subjects.bulkPut(subjectsMerged.map((s) => ({ ...s, is_dirty: true })));
      await db.topics.bulkPut(topicsMerged.map((t) => ({ ...t, is_dirty: true })));
      await db.exam_topics.bulkPut(examTopicsMerged.map((et) => ({ ...et, is_dirty: true })));
      await db.study_sessions.bulkPut(sessionsMerged.map((s) => ({ ...s, is_dirty: true })));
      await db.study_cycles.bulkPut(cyclesMerged.map((c) => ({ ...c, is_dirty: true })));
      await db.cycle_items.bulkPut(cycleItemsMerged.map((ci) => ({ ...ci, is_dirty: true })));
      await db.spaced_reviews.bulkPut(reviewsMerged.map((r) => ({ ...r, is_dirty: true })));
      await db.app_settings.put({ ...settingsMerged, id: 'global', is_dirty: true });
    },
  );

  return {
    exams: examsMerged.length,
    subjects: subjectsMerged.length,
    topics: topicsMerged.length,
    examTopics: examTopicsMerged.length,
    sessions: sessionsMerged.length,
    cycles: cyclesMerged.length,
    cycleItems: cycleItemsMerged.length,
    reviews: reviewsMerged.length,
  };
}
