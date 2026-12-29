import type {
  ExamTopic,
  ScoringView,
  StudySession,
  Subject,
  Topic,
} from '../types/domain';
import { getStartOfIsoWeekLocal } from './dashboard';
import {
  calculateQuestionMetrics,
  extractSessionQuestions,
  sanitizeDurationSeconds,
  type QuestionMetrics,
} from './metrics';
import { addLocalDays, toLocalDateKey } from './streak';
import { diffDateKeysInDays } from './reviewEngine';

export type HeatmapSortBy = 'worst_accuracy' | 'longest_unstudied' | 'syllabus_order';

export interface HeatmapTopicNode {
  topic: Topic;
  depth: number;
  isLinkedToExam: boolean;
  syllabusCode: string | null;
  weight: number | null;
  theoryCompleted: boolean;

  // Own direct metrics (strictly from questions_mode === 'by_topic')
  ownSeconds: number;
  ownMetrics: QuestionMetrics;
  ownLastStudiedAtUtc: string | null;

  // Hierarchical rollup (own + all descendants)
  rolledUpSeconds: number;
  rolledUpMetrics: QuestionMetrics;
  lastStudiedAtUtc: string | null;
  daysSinceLastStudy: number | null;
  isPending: boolean; // True when unstudied (no sessions on self or descendants)

  children: HeatmapTopicNode[];
}

export interface HeatmapSubjectGroup {
  subject: Subject;
  totalSeconds: number;
  byTopicMetrics: QuestionMetrics;
  aggregateOnlyQuestions: number; // Strictly separated — NEVER apportioned to topics
  examCoverage: {
    linkedCount: number;
    studiedCount: number;
    theoryCompletedCount: number;
  };
  nodes: HeatmapTopicNode[];
}

export interface ComputeHeatmapOptions {
  examId: string | 'all';
  subjectId: string | 'all';
  minQuestions: number;
  sortBy: HeatmapSortBy;
  scoringView: ScoringView;
  referenceDate?: Date;
}

function compareSyllabusCode(a: string | null, b: string | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;

  const partsA = a.split('.').map((p) => Number(p));
  const partsB = b.split('.').map((p) => Number(p));
  const len = Math.max(partsA.length, partsB.length);

  for (let i = 0; i < len; i += 1) {
    const na = partsA[i];
    const nb = partsB[i];
    if (na === undefined) return -1;
    if (nb === undefined) return 1;
    if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) {
      return na - nb;
    }
  }
  return a.localeCompare(b, 'pt-BR');
}

function maxIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

/**
 * Computes hierarchical weak-spot Topic Heatmap per subject.
 * STRICT STATISTICAL INTEGRITY:
 * - Only `topic_entries` from sessions with `questions_mode === 'by_topic'` feed topic question accuracy.
 * - Sessions with `questions_mode === 'aggregate'` are NEVER apportioned across topics; their question total
 *   is surfaced separately on `group.aggregateOnlyQuestions`.
 */
export function computeTopicHeatmap(
  subjects: readonly Subject[],
  topics: readonly Topic[],
  examTopics: readonly ExamTopic[],
  sessions: readonly StudySession[],
  options: ComputeHeatmapOptions,
): HeatmapSubjectGroup[] {
  const refDate = options.referenceDate ?? new Date();
  const todayKey = toLocalDateKey(refDate);

  const activeSubjects = subjects.filter(
    (s) =>
      s.deleted_at === null &&
      (options.subjectId === 'all' || s.id === options.subjectId),
  );
  const activeTopics = topics.filter((t) => t.deleted_at === null);
  const topicById = new Map<string, Topic>(activeTopics.map((t) => [t.id, t]));

  // Exam links map when an exam is filtered
  const examLinkByTopicId = new Map<string, ExamTopic>();
  if (options.examId !== 'all') {
    for (const et of examTopics) {
      if (et.deleted_at === null && et.exam_id === options.examId) {
        examLinkByTopicId.set(et.topic_id, et);
      }
    }
  }

  // Accumulate per-topic direct metrics and per-subject aggregate-only questions
  const ownStats = new Map<
    string,
    {
      seconds: number;
      correct: number;
      wrong: number;
      blank: number;
      lastStudiedAtUtc: string | null;
    }
  >();

  const subjectTotalSeconds = new Map<string, number>();
  const subjectAggregateQuestions = new Map<string, number>();

  for (const session of sessions) {
    if (session.deleted_at !== null) continue;
    if (options.examId !== 'all' && session.exam_id !== options.examId) continue;
    if (options.subjectId !== 'all' && session.subject_id !== options.subjectId) continue;

    const safeSessionDuration = sanitizeDurationSeconds(session.duration_seconds);
    subjectTotalSeconds.set(
      session.subject_id,
      (subjectTotalSeconds.get(session.subject_id) ?? 0) + safeSessionDuration,
    );

    if (session.questions_mode === 'aggregate') {
      const aggCount =
        Math.max(0, Math.floor(session.aggregate_questions_correct || 0)) +
        Math.max(0, Math.floor(session.aggregate_questions_wrong || 0)) +
        Math.max(0, Math.floor(session.aggregate_questions_blank || 0));
      if (aggCount > 0) {
        subjectAggregateQuestions.set(
          session.subject_id,
          (subjectAggregateQuestions.get(session.subject_id) ?? 0) + aggCount,
        );
      }
    }

    if (session.topic_entries.length > 0) {
      const perEntryFallbackSeconds = safeSessionDuration / session.topic_entries.length;

      for (const entry of session.topic_entries) {
        const cur = ownStats.get(entry.topic_id) ?? {
          seconds: 0,
          correct: 0,
          wrong: 0,
          blank: 0,
          lastStudiedAtUtc: null,
        };

        cur.seconds +=
          entry.duration_seconds !== undefined
            ? sanitizeDurationSeconds(entry.duration_seconds)
            : perEntryFallbackSeconds;
        cur.lastStudiedAtUtc = maxIso(cur.lastStudiedAtUtc, session.started_at_utc);

        // STRICT GUARD: only by_topic sessions feed topic question stats
        if (session.questions_mode === 'by_topic') {
          cur.correct += Math.max(0, Math.floor(entry.questions_correct || 0));
          cur.wrong += Math.max(0, Math.floor(entry.questions_wrong || 0));
          cur.blank += Math.max(0, Math.floor(entry.questions_blank || 0));
        }

        ownStats.set(entry.topic_id, cur);
      }
    }
  }

  const getRate = (m: QuestionMetrics): number | null =>
    options.scoringView === 'gross' ? m.grossPercent : m.netPercent;

  const sortNodes = (nodes: HeatmapTopicNode[]): HeatmapTopicNode[] => {
    const sorted = nodes.map((n) => ({
      ...n,
      children: sortNodes(n.children),
    }));

    sorted.sort((a, b) => {
      if (options.sortBy === 'worst_accuracy') {
        const ra = getRate(a.rolledUpMetrics);
        const rb = getRate(b.rolledUpMetrics);
        if (ra !== null && rb !== null && Math.abs(ra - rb) > 1e-9) {
          return ra - rb;
        }
        if (ra !== null && rb === null) return -1;
        if (ra === null && rb !== null) return 1;
        return (
          compareSyllabusCode(a.syllabusCode, b.syllabusCode) ||
          a.topic.sort_order - b.topic.sort_order ||
          a.topic.name.localeCompare(b.topic.name, 'pt-BR')
        );
      }

      if (options.sortBy === 'longest_unstudied') {
        // Unstudied (null) comes first, then largest daysSinceLastStudy
        const da = a.daysSinceLastStudy === null ? Number.POSITIVE_INFINITY : a.daysSinceLastStudy;
        const db = b.daysSinceLastStudy === null ? Number.POSITIVE_INFINITY : b.daysSinceLastStudy;
        if (da !== db) return db - da;
        return (
          compareSyllabusCode(a.syllabusCode, b.syllabusCode) ||
          a.topic.sort_order - b.topic.sort_order
        );
      }

      // syllabus_order
      return (
        compareSyllabusCode(a.syllabusCode, b.syllabusCode) ||
        a.topic.sort_order - b.topic.sort_order ||
        a.topic.name.localeCompare(b.topic.name, 'pt-BR')
      );
    });

    return sorted;
  };

  const groups: HeatmapSubjectGroup[] = [];

  for (const subject of activeSubjects) {
    const subjectAllTopics = activeTopics.filter((t) => t.subject_id === subject.id);

    // Determine visible topic IDs for this subject
    let allowedTopicIds: Set<string>;
    if (options.examId !== 'all') {
      allowedTopicIds = new Set<string>();
      for (const topic of subjectAllTopics) {
        if (examLinkByTopicId.has(topic.id)) {
          // Include topic and its ancestor chain with cycle protection so tree remains coherent
          let cursor: Topic | undefined = topic;
          const seenAncestors = new Set<string>();
          while (cursor && !seenAncestors.has(cursor.id)) {
            seenAncestors.add(cursor.id);
            allowedTopicIds.add(cursor.id);
            cursor = cursor.parent_topic_id ? topicById.get(cursor.parent_topic_id) : undefined;
          }
        }
      }
      // If exam has no topics linked for this subject AND no sessions for this subject, skip
      const hasSubjectSessions = (subjectTotalSeconds.get(subject.id) ?? 0) > 0;
      if (allowedTopicIds.size === 0 && !hasSubjectSessions) {
        continue;
      }
    } else {
      allowedTopicIds = new Set(subjectAllTopics.map((t) => t.id));
    }

    const visibleTopics = subjectAllTopics.filter((t) => allowedTopicIds.has(t.id));
    const byParent = new Map<string | null, Topic[]>();
    for (const t of visibleTopics) {
      const parentKey =
        t.parent_topic_id && t.parent_topic_id !== t.id && allowedTopicIds.has(t.parent_topic_id)
          ? t.parent_topic_id
          : null;
      const list = byParent.get(parentKey) ?? [];
      list.push(t);
      byParent.set(parentKey, list);
    }

    const builtIds = new Set<string>();

    const buildNode = (topic: Topic, depth: number, pathVisited: Set<string>): HeatmapTopicNode => {
      builtIds.add(topic.id);
      const nextVisited = new Set(pathVisited);
      nextVisited.add(topic.id);

      const children = (byParent.get(topic.id) ?? [])
        .filter((child) => !nextVisited.has(child.id))
        .map((child) => buildNode(child, depth + 1, nextVisited));

      const direct = ownStats.get(topic.id) ?? {
        seconds: 0,
        correct: 0,
        wrong: 0,
        blank: 0,
        lastStudiedAtUtc: null,
      };
      const ownMetrics = calculateQuestionMetrics(
        direct.correct,
        direct.wrong,
        direct.blank,
      );

      let rolledSeconds = direct.seconds;
      let rolledCorrect = direct.correct;
      let rolledWrong = direct.wrong;
      let rolledBlank = direct.blank;
      let rolledLastIso = direct.lastStudiedAtUtc;

      for (const child of children) {
        rolledSeconds += child.rolledUpSeconds;
        rolledCorrect += child.rolledUpMetrics.correct;
        rolledWrong += child.rolledUpMetrics.wrong;
        rolledBlank += child.rolledUpMetrics.blank;
        rolledLastIso = maxIso(rolledLastIso, child.lastStudiedAtUtc);
      }

      const rolledUpMetrics = calculateQuestionMetrics(
        rolledCorrect,
        rolledWrong,
        rolledBlank,
      );

      let daysSinceLastStudy: number | null = null;
      if (rolledLastIso) {
        const dt = new Date(rolledLastIso);
        if (!Number.isNaN(dt.getTime())) {
          daysSinceLastStudy = Math.max(0, diffDateKeysInDays(toLocalDateKey(dt), todayKey));
        }
      }

      const link = examLinkByTopicId.get(topic.id);

      return {
        topic,
        depth,
        isLinkedToExam: Boolean(link),
        syllabusCode: link?.syllabus_code ?? null,
        weight: link?.weight ?? null,
        theoryCompleted: link?.theory_completed ?? false,
        ownSeconds: direct.seconds,
        ownMetrics,
        ownLastStudiedAtUtc: direct.lastStudiedAtUtc,
        rolledUpSeconds: rolledSeconds,
        rolledUpMetrics,
        lastStudiedAtUtc: rolledLastIso,
        daysSinceLastStudy,
        isPending: rolledLastIso === null && rolledSeconds === 0 && rolledUpMetrics.total === 0,
        children,
      };
    };

    const rawRoots = (byParent.get(null) ?? []).map((t) => buildNode(t, 0, new Set()));
    // Recover any disconnected cyclic topics as safe roots so they never disappear or loop forever
    for (const t of visibleTopics) {
      if (!builtIds.has(t.id)) {
        rawRoots.push(buildNode(t, 0, new Set()));
      }
    }

    // Apply minQuestions filter keeping ancestor nodes when descendants match
    const filterByMinQuestions = (nodes: HeatmapTopicNode[]): HeatmapTopicNode[] => {
      if (options.minQuestions <= 0) return nodes;
      const kept: HeatmapTopicNode[] = [];
      for (const node of nodes) {
        const filteredChildren = filterByMinQuestions(node.children);
        if (node.rolledUpMetrics.total >= options.minQuestions || filteredChildren.length > 0) {
          kept.push({
            ...node,
            children: filteredChildren,
          });
        }
      }
      return kept;
    };

    const filteredRoots = sortNodes(filterByMinQuestions(rawRoots));

    // Aggregate subject-level by_topic totals from raw root rollup (before minQuestions filtering)
    let subjCorrect = 0;
    let subjWrong = 0;
    let subjBlank = 0;
    for (const root of rawRoots) {
      subjCorrect += root.rolledUpMetrics.correct;
      subjWrong += root.rolledUpMetrics.wrong;
      subjBlank += root.rolledUpMetrics.blank;
    }

    // Coverage metrics for linked exam topics
    let linkedCount = 0;
    let studiedCount = 0;
    let theoryCompletedCount = 0;
    const visitForCoverage = (nodes: readonly HeatmapTopicNode[]) => {
      for (const n of nodes) {
        if (n.isLinkedToExam) {
          linkedCount += 1;
          if (!n.isPending) studiedCount += 1;
          if (n.theoryCompleted) theoryCompletedCount += 1;
        }
        visitForCoverage(n.children);
      }
    };
    visitForCoverage(rawRoots);

    const aggregateOnlyQuestions = subjectAggregateQuestions.get(subject.id) ?? 0;

    if (
      filteredRoots.length === 0 &&
      aggregateOnlyQuestions === 0 &&
      options.minQuestions > 0
    ) {
      continue;
    }

    if (filteredRoots.length === 0 && aggregateOnlyQuestions === 0 && (subjectTotalSeconds.get(subject.id) ?? 0) === 0 && options.examId === 'all') {
      continue;
    }

    groups.push({
      subject,
      totalSeconds: subjectTotalSeconds.get(subject.id) ?? 0,
      byTopicMetrics: calculateQuestionMetrics(subjCorrect, subjWrong, subjBlank),
      aggregateOnlyQuestions,
      examCoverage: {
        linkedCount,
        studiedCount,
        theoryCompletedCount,
      },
      nodes: filteredRoots,
    });
  }

  // Order subject groups according to selected sort
  groups.sort((a, b) => {
    if (options.sortBy === 'worst_accuracy') {
      const ra = getRate(a.byTopicMetrics);
      const rb = getRate(b.byTopicMetrics);
      if (ra !== null && rb !== null && Math.abs(ra - rb) > 1e-9) return ra - rb;
      if (ra !== null && rb === null) return -1;
      if (ra === null && rb !== null) return 1;
    }
    return a.subject.name.localeCompare(b.subject.name, 'pt-BR');
  });

  return groups;
}

// ============================================================================
// TEMPORAL EVOLUTION (WEEKLY / MONTHLY)
// ============================================================================

export type EvolutionGranularity = 'weekly' | 'monthly';

export interface EvolutionPoint {
  periodKey: string;
  period_label: string;
  gross_pct: number | null;
  net_pct: number | null;
  total_questions: number;
  correct: number;
  wrong: number;
  blank: number;
  hours_studied: number;
  seconds_studied: number;
}

export interface ComputeEvolutionOptions {
  granularity: EvolutionGranularity;
  examId: string | 'all';
  subjectId: string | 'all';
  periodsCount?: number;
  referenceDate?: Date;
}

const MONTHS_PT = [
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

export function computeTemporalEvolution(
  sessions: readonly StudySession[],
  options: ComputeEvolutionOptions,
): EvolutionPoint[] {
  const refDate = options.referenceDate ?? new Date();
  const periodsCount = options.periodsCount ?? (options.granularity === 'weekly' ? 12 : 12);

  const buckets = new Map<
    string,
    {
      label: string;
      seconds: number;
      correct: number;
      wrong: number;
      blank: number;
    }
  >();

  const orderedKeys: string[] = [];

  if (options.granularity === 'weekly') {
    const currentWeekStart = getStartOfIsoWeekLocal(refDate);
    for (let i = periodsCount - 1; i >= 0; i -= 1) {
      const weekStart = addLocalDays(currentWeekStart, -i * 7);
      const key = toLocalDateKey(weekStart);
      const dd = String(weekStart.getDate()).padStart(2, '0');
      const mm = String(weekStart.getMonth() + 1).padStart(2, '0');
      orderedKeys.push(key);
      buckets.set(key, {
        label: `${dd}/${mm}`,
        seconds: 0,
        correct: 0,
        wrong: 0,
        blank: 0,
      });
    }
  } else {
    const baseYear = refDate.getFullYear();
    const baseMonth = refDate.getMonth();
    for (let i = periodsCount - 1; i >= 0; i -= 1) {
      const d = new Date(baseYear, baseMonth - i, 1);
      const yyyy = d.getFullYear();
      const mmIdx = d.getMonth();
      const key = `${yyyy}-${String(mmIdx + 1).padStart(2, '0')}`;
      const yy = String(yyyy).slice(-2);
      orderedKeys.push(key);
      buckets.set(key, {
        label: `${MONTHS_PT[mmIdx]}/${yy}`,
        seconds: 0,
        correct: 0,
        wrong: 0,
        blank: 0,
      });
    }
  }

  for (const session of sessions) {
    if (session.deleted_at !== null) continue;
    if (options.examId !== 'all' && session.exam_id !== options.examId) continue;
    if (options.subjectId !== 'all' && session.subject_id !== options.subjectId) continue;

    const dt = new Date(session.started_at_utc);
    if (Number.isNaN(dt.getTime())) continue;

    const key =
      options.granularity === 'weekly'
        ? toLocalDateKey(getStartOfIsoWeekLocal(dt))
        : `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;

    const bucket = buckets.get(key);
    if (!bucket) continue;

    bucket.seconds += sanitizeDurationSeconds(session.duration_seconds);
    const q = extractSessionQuestions(session);
    bucket.correct += q.correct;
    bucket.wrong += q.wrong;
    bucket.blank += q.blank;
  }

  return orderedKeys.map((key) => {
    const b = buckets.get(key)!;
    const metrics = calculateQuestionMetrics(b.correct, b.wrong, b.blank);
    return {
      periodKey: key,
      period_label: b.label,
      gross_pct:
        metrics.grossPercent !== null ? Number(metrics.grossPercent.toFixed(1)) : null,
      net_pct: metrics.netPercent !== null ? Number(metrics.netPercent.toFixed(1)) : null,
      total_questions: metrics.total,
      correct: metrics.correct,
      wrong: metrics.wrong,
      blank: metrics.blank,
      hours_studied: Number((b.seconds / 3600).toFixed(2)),
      seconds_studied: b.seconds,
    };
  });
}
