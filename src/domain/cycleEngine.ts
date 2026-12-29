import type {
  CycleItem,
  StudyCycle,
  StudySession,
  Subject,
} from '../types/domain';

export interface EvaluatedCycleItem {
  item: CycleItem;
  subject: Subject | null;
  subjectName: string;
  subjectShortName: string;
  subjectColorHex: string;

  // Rounds mode fields
  roundStudiedMinutes: number;
  remainingMinutes: number;
  progressPct: number;

  // Deficit mode fields
  targetPct: number;
  windowStudiedMinutes: number;
  actualPct: number;
  deficitPct: number; // positive = behind target, negative = ahead of target
}

export interface EvaluatedStudyCycle {
  cycle: StudyCycle;
  items: EvaluatedCycleItem[];
  totalTargetMinutes: number;
  totalRoundStudiedCappedMinutes: number;
  roundOverallProgressPct: number;
  isRoundCompleted: boolean;
  totalWindowStudiedMinutes: number;
  suggestedNext: EvaluatedCycleItem | null;
  suggestedReason: string | null;
}

const EPSILON = 1e-9;

function formatMinutesPt(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes));
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h > 0 && m > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (h > 0) return `${h}h`;
  return `${m} min`;
}

/**
 * Pure study cycle evaluator supporting both:
 * - `'rounds'` mode: derives progress from valid sessions since `round_started_at_utc`
 * - `'deficit'` mode: compares target percentage (`target_minutes / total_target`) against actual share in window
 */
export function evaluateStudyCycle(
  cycle: StudyCycle,
  allItems: readonly CycleItem[],
  allSessions: readonly StudySession[],
  subjects: readonly Subject[],
  referenceDate: Date = new Date(),
): EvaluatedStudyCycle {
  const subjectMap = new Map<string, Subject>();
  for (const s of subjects) {
    if (s.deleted_at === null && !s.is_archived) {
      subjectMap.set(s.id, s);
    }
  }

  const activeItems = allItems
    .filter(
      (item) =>
        item.deleted_at === null &&
        item.cycle_id === cycle.id &&
        subjectMap.has(item.subject_id),
    )
    .sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id));

  const validSessions = allSessions.filter((s) => {
    if (s.deleted_at !== null) return false;
    if (cycle.exam_id !== null && s.exam_id !== cycle.exam_id) return false;
    return true;
  });

  const roundStartMs = Date.parse(cycle.round_started_at_utc);
  const windowDays =
    Number.isFinite(cycle.deficit_window_days) && cycle.deficit_window_days > 0
      ? Math.floor(cycle.deficit_window_days)
      : 0;
  const windowStartMs =
    windowDays > 0
      ? referenceDate.getTime() - windowDays * 24 * 60 * 60 * 1000
      : Number.NEGATIVE_INFINITY;

  const cycleSubjectIds = new Set(activeItems.map((i) => i.subject_id));

  // Accumulate minutes per subject for rounds and deficit window
  const roundMinutesBySubject = new Map<string, number>();
  const windowMinutesBySubject = new Map<string, number>();
  let totalWindowStudiedMinutes = 0;

  for (const session of validSessions) {
    if (!cycleSubjectIds.has(session.subject_id)) continue;
    const startedMs = Date.parse(session.started_at_utc);
    if (Number.isNaN(startedMs)) continue;

    const safeDuration =
      Number.isFinite(session.duration_seconds) && session.duration_seconds > 0
        ? session.duration_seconds
        : 0;
    const mins = safeDuration / 60;

    if (!Number.isNaN(roundStartMs) && startedMs >= roundStartMs) {
      roundMinutesBySubject.set(
        session.subject_id,
        (roundMinutesBySubject.get(session.subject_id) ?? 0) + mins,
      );
    }

    if (startedMs >= windowStartMs) {
      windowMinutesBySubject.set(
        session.subject_id,
        (windowMinutesBySubject.get(session.subject_id) ?? 0) + mins,
      );
      totalWindowStudiedMinutes += mins;
    }
  }

  const sanitizeTarget = (raw: number): number =>
    Number.isFinite(raw) && raw > 0 ? raw : 0;

  const totalTargetMinutes = activeItems.reduce(
    (sum, item) => sum + sanitizeTarget(item.target_minutes),
    0,
  );

  // If the same subject appears multiple times in a cycle, distribute studied minutes sequentially across blocks in rounds mode
  const remainingBudgetBySubject = new Map<string, number>(roundMinutesBySubject);

  const evaluatedItems: EvaluatedCycleItem[] = activeItems.map((item) => {
    const subj = subjectMap.get(item.subject_id) ?? null;
    const target = sanitizeTarget(item.target_minutes);

    // Rounds mode calculation
    const availableForSubject = remainingBudgetBySubject.get(item.subject_id) ?? 0;
    const duplicateCount = activeItems.filter((i) => i.subject_id === item.subject_id).length;

    let roundStudiedMinutes: number;
    if (duplicateCount === 1) {
      roundStudiedMinutes = availableForSubject;
    } else {
      const allocated = Math.min(target, availableForSubject);
      remainingBudgetBySubject.set(item.subject_id, Math.max(0, availableForSubject - allocated));
      roundStudiedMinutes = allocated;
    }

    const remainingMinutes = Math.max(0, target - roundStudiedMinutes);
    const progressPct = target > 0 ? Math.min(100, (roundStudiedMinutes / target) * 100) : 0;

    // Deficit mode calculation
    const targetPct = totalTargetMinutes > 0 ? (target / totalTargetMinutes) * 100 : 0;
    const windowStudiedMinutes = windowMinutesBySubject.get(item.subject_id) ?? 0;
    const actualPct =
      totalWindowStudiedMinutes > 0
        ? (windowStudiedMinutes / totalWindowStudiedMinutes) * 100
        : 0;
    const deficitPct = targetPct - actualPct;

    return {
      item,
      subject: subj,
      subjectName: subj?.name ?? 'Disciplina removida',
      subjectShortName: subj?.short_name ?? '—',
      subjectColorHex: subj?.color_hex ?? '#64748b',
      roundStudiedMinutes,
      remainingMinutes,
      progressPct,
      targetPct,
      windowStudiedMinutes,
      actualPct,
      deficitPct,
    };
  });

  const totalRoundStudiedCappedMinutes = evaluatedItems.reduce(
    (sum, row) => sum + Math.min(sanitizeTarget(row.item.target_minutes), row.roundStudiedMinutes),
    0,
  );
  const roundOverallProgressPct =
    totalTargetMinutes > 0
      ? Math.min(100, (totalRoundStudiedCappedMinutes / totalTargetMinutes) * 100)
      : 0;

  const isRoundCompleted =
    evaluatedItems.length > 0 &&
    totalTargetMinutes > 0 &&
    evaluatedItems.every((row) => row.remainingMinutes <= EPSILON);

  let suggestedNext: EvaluatedCycleItem | null = null;
  let suggestedReason: string | null = null;

  if (evaluatedItems.length > 0 && totalTargetMinutes > 0) {
    if (cycle.mode === 'rounds') {
      suggestedNext =
        evaluatedItems.find((row) => row.remainingMinutes > EPSILON) ?? null;
      if (suggestedNext) {
        suggestedReason = `Faltam ${formatMinutesPt(suggestedNext.remainingMinutes)} na Rodada ${cycle.current_round}`;
      }
    } else {
      const sortedByDeficit = [...evaluatedItems].sort((a, b) => {
        const diff = b.deficitPct - a.deficitPct;
        if (Math.abs(diff) > EPSILON) return diff;
        return a.item.sort_order - b.item.sort_order || a.item.id.localeCompare(b.item.id);
      });
      suggestedNext = sortedByDeficit[0] ?? null;
      if (suggestedNext) {
        const windowLabel =
          windowDays > 0 ? `nos últimos ${windowDays} dias` : 'em todo o histórico';
        const formattedDeficit = Math.abs(suggestedNext.deficitPct).toFixed(1).replace('.', ',');
        suggestedReason =
          suggestedNext.deficitPct >= 0
            ? `Déficit de -${formattedDeficit}% ${windowLabel} (Meta ${suggestedNext.targetPct.toFixed(1).replace('.', ',')}% vs. Real ${suggestedNext.actualPct.toFixed(1).replace('.', ',')}%)`
            : `Menor superávit (+${formattedDeficit}%) ${windowLabel}`;
      }
    }
  }

  return {
    cycle,
    items: evaluatedItems,
    totalTargetMinutes,
    totalRoundStudiedCappedMinutes,
    roundOverallProgressPct,
    isRoundCompleted,
    totalWindowStudiedMinutes,
    suggestedNext,
    suggestedReason,
  };
}
