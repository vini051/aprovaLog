import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  CalendarClock,
  CalendarRange,
  Check,
  CheckCircle2,
  Clock,
  FastForward,
  Play,
  PlusCircle,
  Sparkles,
  X,
} from 'lucide-react';
import { db } from '../db/db';
import {
  applyBatchReschedule,
  completeReviewAndScheduleNext,
  skipSpacedReview,
} from '../db/repositories';
import { formatPercent } from '../domain/metrics';
import {
  addDaysToDateKey,
  batchRescheduleOverdue,
  computeTopicHistoricalAccuracyMap,
  filterReviewsWithActiveTopics,
  sortReviewQueue,
} from '../domain/reviewEngine';
import { toLocalDateKey } from '../domain/streak';
import type { SpacedReview, Topic } from '../types/domain';
import type { NavTab } from '../types/navigation';
import { useAppContext } from '../components/AppContext';
import { ModalBackdrop } from '../components/ModalBackdrop';

interface SpacedReviewsPageProps {
  onNavigate: (tab: NavTab) => void;
}

type ReviewViewTab = 'priority' | 'upcoming' | 'history';

function formatDateBr(dateKey: string): string {
  const parts = dateKey.split('-');
  if (parts.length !== 3) return dateKey;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function buildTopicPath(topicId: string, topicMap: ReadonlyMap<string, Topic>): string {
  const names: string[] = [];
  const visited = new Set<string>();
  let cursor = topicMap.get(topicId);
  while (cursor && !visited.has(cursor.id) && visited.size < 20) {
    visited.add(cursor.id);
    names.unshift(cursor.name);
    cursor = cursor.parent_topic_id ? topicMap.get(cursor.parent_topic_id) : undefined;
  }
  return names.join(' › ') || 'Assunto removido';
}

function accuracyPillClass(pct: number | null): string {
  if (pct === null) return 'bg-slate-200/85 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400 border-slate-300 dark:border-zinc-700';
  if (pct < 60) return 'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30';
  if (pct < 75) return 'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-500/30';
  if (pct < 85) return 'bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/30';
  return 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30';
}

export function SpacedReviewsPage({ onNavigate }: SpacedReviewsPageProps) {
  const {
    settings,
    prepareStudyTimerPreset,
    openManualSessionModal,
    pushToast,
  } = useAppContext();

  const [viewTab, setViewTab] = useState<ReviewViewTab>('priority');
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [spreadDays, setSpreadDays] = useState<number>(5);
  const [openSkipMenuId, setOpenSkipMenuId] = useState<string | null>(null);
  const [openCompleteMenuId, setOpenCompleteMenuId] = useState<string | null>(null);

  const reviews =
    useLiveQuery(
      () => db.spaced_reviews.filter((r) => r.deleted_at === null).toArray(),
      [],
      [],
    ) ?? [];
  const sessions =
    useLiveQuery(
      () => db.study_sessions.filter((s) => s.deleted_at === null).toArray(),
      [],
      [],
    ) ?? [];
  const subjects =
    useLiveQuery(() => db.subjects.filter((s) => s.deleted_at === null).toArray(), [], []) ?? [];
  const topics =
    useLiveQuery(() => db.topics.filter((t) => t.deleted_at === null).toArray(), [], []) ?? [];
  const exams =
    useLiveQuery(() => db.exams.filter((e) => e.deleted_at === null).toArray(), [], []) ?? [];
  const examTopics =
    useLiveQuery(() => db.exam_topics.filter((et) => et.deleted_at === null).toArray(), [], []) ??
    [];

  const todayKey = toLocalDateKey(new Date());
  const next7EndKey = addDaysToDateKey(todayKey, 7);

  const subjectMap = useMemo(() => new Map(subjects.map((s) => [s.id, s])), [subjects]);
  const topicMap = useMemo(() => new Map(topics.map((t) => [t.id, t])), [topics]);
  const topicMetricsMap = useMemo(() => computeTopicHistoricalAccuracyMap(sessions), [sessions]);

  const activeExamId = useMemo(() => exams.find((e) => e.is_active)?.id ?? null, [exams]);

  const examIdByTopicId = useMemo(() => {
    const map = new Map<string, string>();
    for (const et of examTopics) {
      if (et.exam_id === activeExamId) {
        map.set(et.topic_id, et.exam_id);
      } else if (!map.has(et.topic_id)) {
        map.set(et.topic_id, et.exam_id);
      }
    }
    return map;
  }, [examTopics, activeExamId]);

  const { overdueQueue, todayQueue, priorityQueue, upcomingQueue, historyList, next7Count } =
    useMemo(() => {
      const validPending = filterReviewsWithActiveTopics(reviews, topics, subjects).filter(
        (r) => r.status === 'pending',
      );
      const overdueRaw = validPending.filter((r) => r.scheduled_for_date < todayKey);
      const todayRaw = validPending.filter((r) => r.scheduled_for_date === todayKey);
      const dueRaw = validPending.filter((r) => r.scheduled_for_date <= todayKey);
      const futureRaw = validPending.filter((r) => r.scheduled_for_date > todayKey);

      const overdueSorted = sortReviewQueue(
        overdueRaw,
        topicMetricsMap,
        settings,
        todayKey,
        topics,
        subjects,
      );
      const todaySorted = sortReviewQueue(
        todayRaw,
        topicMetricsMap,
        settings,
        todayKey,
        topics,
        subjects,
      );
      const dueSorted = sortReviewQueue(
        dueRaw,
        topicMetricsMap,
        settings,
        todayKey,
        topics,
        subjects,
      );

      const upcoming = futureRaw
        .map((r) => {
          const metrics = topicMetricsMap.get(r.topic_id);
          return {
            review: r,
            metrics,
          };
        })
        .sort((a, b) =>
          a.review.scheduled_for_date.localeCompare(b.review.scheduled_for_date),
        );

      const n7 = futureRaw.filter((r) => r.scheduled_for_date <= next7EndKey).length;

      const hist = reviews
        .filter((r) => r.status === 'completed' || r.status === 'skipped')
        .sort(
          (a, b) =>
            (Date.parse(b.completed_at_utc ?? b.updated_at) || 0) -
            (Date.parse(a.completed_at_utc ?? a.updated_at) || 0),
        );

      return {
        overdueQueue: overdueSorted,
        todayQueue: todaySorted,
        priorityQueue: dueSorted,
        upcomingQueue: upcoming,
        historyList: hist,
        next7Count: n7,
      };
    }, [reviews, topics, subjects, topicMetricsMap, settings, todayKey, next7EndKey]);

  const batchPreview = useMemo(() => {
    const overdueReviews = overdueQueue.map((item) => item.review);
    const assignments = batchRescheduleOverdue(
      overdueReviews,
      todayKey,
      spreadDays,
      topics,
      subjects,
    );
    const byDate = new Map<string, number>();
    for (const a of assignments) {
      byDate.set(a.newDate, (byDate.get(a.newDate) ?? 0) + 1);
    }
    return {
      assignments,
      buckets: Array.from(byDate.entries()).sort((a, b) => a[0].localeCompare(b[0])),
    };
  }, [overdueQueue, todayKey, spreadDays, topics, subjects]);

  const handleReviewNow = async (review: SpacedReview) => {
    const topic = topicMap.get(review.topic_id);
    if (!topic) {
      pushToast({ tone: 'warning', message: 'Assunto não encontrado no catálogo.' });
      return;
    }
    await prepareStudyTimerPreset({
      examId: examIdByTopicId.get(topic.id) ?? activeExamId,
      subjectId: topic.subject_id,
      topicIds: [topic.id],
      studyType: 'review',
      targetReviewId: review.id,
    });
    onNavigate('study');
  };

  const handleManualReviewSession = (review: SpacedReview) => {
    const topic = topicMap.get(review.topic_id);
    if (!topic) return;
    setOpenCompleteMenuId(null);
    openManualSessionModal({
      examId: examIdByTopicId.get(topic.id) ?? activeExamId,
      subjectId: topic.subject_id,
      topicIds: [topic.id],
      studyType: 'review',
      targetReviewId: review.id,
    });
  };

  const handleQuickComplete = async (review: SpacedReview) => {
    setOpenCompleteMenuId(null);
    const res = await completeReviewAndScheduleNext({
      review_id: review.id,
      completed_session_id: null,
      session_local_date: todayKey,
      accuracy_pct: null,
      settings,
    });
    if (res) {
      pushToast({
        tone: 'success',
        message: `Revisão concluída! Próxima agendada para ${formatDateBr(
          res.next.scheduled_for_date,
        )} (+${res.next.interval_days}d).`,
      });
    }
  };

  const handleSkipOrPostpone = async (review: SpacedReview, postponeDays: number | null) => {
    setOpenSkipMenuId(null);
    const res = await skipSpacedReview(review.id, postponeDays, todayKey);
    if (res) {
      pushToast({
        tone: 'info',
        message: res.postponed
          ? `Revisão adiada para ${formatDateBr(res.postponed.scheduled_for_date)}.`
          : 'Revisão marcada como pulada.',
      });
    }
  };

  const handleConfirmBatchReschedule = async () => {
    const count = await applyBatchReschedule(batchPreview.assignments);
    setBatchModalOpen(false);
    pushToast({
      tone: 'success',
      message: `${count} revisão(ões) atrasada(s) redistribuída(s) ao longo de ${spreadDays} dia(s).`,
    });
  };

  return (
    <div className="min-w-0 space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            Revisões Espaçadas
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-zinc-400">
            Fila ordenada por prioridade (menor acurácia primeiro) com intervalos adaptativos por desempenho.
          </p>
        </div>

        {overdueQueue.length > 0 && (
          <button
            id="btn-batch-reschedule"
            type="button"
            onClick={() => setBatchModalOpen(true)}
            className="inline-flex w-full shrink-0 items-center justify-center gap-2 rounded-xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/15 px-4 py-2.5 text-xs font-semibold text-amber-900 dark:text-amber-200 transition hover:bg-amber-100 dark:hover:bg-amber-500/25 sm:w-auto"
          >
            <CalendarRange className="h-4 w-4 shrink-0" />
            Reagendar Atrasadas em Lote ({overdueQueue.length})
          </button>
        )}
      </div>

      {/* Top Summary Strip */}
      <section className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <div className="min-w-0 rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-4">
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-zinc-400">
            <span>Atrasadas</span>
            <AlertTriangle
              className={`h-4 w-4 shrink-0 ${overdueQueue.length > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400 dark:text-zinc-600'}`}
            />
          </div>
          <div className="mt-2 flex flex-wrap items-baseline gap-2">
            <span
              className={`text-2xl font-semibold tabular-nums ${
                overdueQueue.length > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-zinc-100'
              }`}
            >
              {overdueQueue.length}
            </span>
            {overdueQueue.length > 0 && (
              <span className="rounded-full bg-rose-50 dark:bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-700 dark:text-rose-300">
                Urgente
              </span>
            )}
          </div>
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-4">
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-zinc-400">
            <span>Para Hoje</span>
            <Clock
              className={`h-4 w-4 shrink-0 ${todayQueue.length > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400 dark:text-zinc-600'}`}
            />
          </div>
          <div className="mt-2 flex flex-wrap items-baseline gap-2">
            <span
              className={`text-2xl font-semibold tabular-nums ${
                todayQueue.length > 0 ? 'text-amber-800 dark:text-amber-300' : 'text-slate-900 dark:text-zinc-100'
              }`}
            >
              {todayQueue.length}
            </span>
            {todayQueue.length > 0 && (
              <span className="rounded-full bg-amber-50 dark:bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                Hoje
              </span>
            )}
          </div>
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-4">
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-zinc-400">
            <span>Próximos 7 dias</span>
            <CalendarClock className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
            {next7Count}
          </div>
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-4">
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-zinc-400">
            <span className="truncate">Estratégia Ativa</span>
            <Sparkles className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="mt-2 text-base font-semibold text-slate-900 dark:text-zinc-100">
            {settings.review_strategy === 'adaptive' ? 'Adaptativa' : 'Fixa'}
          </div>
          <div className="mt-0.5 truncate font-mono-tabular text-[11px] text-slate-500 dark:text-zinc-500">
            Escada: {settings.review_fixed_intervals.join(' • ')}d
          </div>
        </div>
      </section>

      {/* View Tabs */}
      <div className="flex w-full flex-wrap gap-1 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 p-1 text-xs sm:inline-flex sm:w-auto">
        <button
          id="reviews-tab-priority"
          type="button"
          onClick={() => setViewTab('priority')}
          className={`flex-1 rounded-lg px-2.5 py-2 text-center font-medium transition tabular-nums sm:flex-none sm:px-3.5 ${
            viewTab === 'priority'
              ? 'bg-white shadow-xs dark:bg-zinc-800 text-slate-900 dark:text-zinc-50'
              : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
          }`}
        >
          Fila Prioritária ({priorityQueue.length})
        </button>
        <button
          id="reviews-tab-upcoming"
          type="button"
          onClick={() => setViewTab('upcoming')}
          className={`flex-1 rounded-lg px-2.5 py-2 text-center font-medium transition tabular-nums sm:flex-none sm:px-3.5 ${
            viewTab === 'upcoming'
              ? 'bg-white shadow-xs dark:bg-zinc-800 text-slate-900 dark:text-zinc-50'
              : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
          }`}
        >
          Próximas ({upcomingQueue.length})
        </button>
        <button
          id="reviews-tab-history"
          type="button"
          onClick={() => setViewTab('history')}
          className={`flex-1 rounded-lg px-2.5 py-2 text-center font-medium transition tabular-nums sm:flex-none sm:px-3.5 ${
            viewTab === 'history'
              ? 'bg-white shadow-xs dark:bg-zinc-800 text-slate-900 dark:text-zinc-50'
              : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
          }`}
        >
          Histórico ({historyList.length})
        </button>
      </div>

      {/* TAB 1: PRIORITY QUEUE (Overdue + Today) */}
      {viewTab === 'priority' && (
        <>
          {priorityQueue.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/30 p-10 text-center">
              <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-500/80" />
              <h2 className="mt-3 text-sm font-semibold text-slate-800 dark:text-zinc-200">
                Tudo em dia por hoje!
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-zinc-500">
                Novas revisões são agendadas automaticamente ao registrar sessões com assuntos selecionados.
              </p>
            </div>
          ) : (
            <ul className="space-y-3">
              {priorityQueue.map((item) => {
                const { review, overdueDays, historicalMetrics, historicalAccuracyPct } = item;
                const topic = topicMap.get(review.topic_id);
                const subject = topic ? subjectMap.get(topic.subject_id) : undefined;
                const topicPath = buildTopicPath(review.topic_id, topicMap);

                return (
                  <li
                    key={review.id}
                    className="min-w-0 rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-4 transition hover:border-slate-300 dark:hover:border-zinc-700/90"
                  >
                    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 py-0.5 text-xs font-semibold text-slate-900 dark:text-zinc-100">
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: subject?.color_hex ?? '#64748b' }}
                            />
                            <span className="min-w-0 truncate">
                              {subject?.name ?? 'Disciplina'}
                            </span>
                          </span>

                          {overdueDays > 0 ? (
                            <span className="rounded-full bg-rose-50 dark:bg-rose-500/15 px-2.5 py-0.5 font-mono-tabular text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                              Atrasada há {overdueDays}d ({formatDateBr(review.scheduled_for_date)})
                            </span>
                          ) : (
                            <span className="rounded-full bg-amber-50 dark:bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                              Para hoje
                            </span>
                          )}

                          <span className="rounded-md bg-slate-200/90 dark:bg-zinc-800/90 px-2 py-0.5 font-mono-tabular text-[11px] text-slate-700 dark:text-zinc-300">
                            Revisão #{review.step_index + 1} • {review.interval_days}d
                          </span>
                        </div>

                        <div className="break-words text-sm font-medium text-slate-900 dark:text-zinc-100">
                          {topicPath}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                          <span
                            className={`rounded-lg border px-2 py-0.5 font-medium ${accuracyPillClass(
                              historicalAccuracyPct,
                            )}`}
                          >
                            {historicalMetrics.total > 0
                              ? `${formatPercent(historicalMetrics.grossPercent)} Bruto | ${formatPercent(
                                  historicalMetrics.netPercent,
                                )} Líq. (${historicalMetrics.total}q)`
                              : 'Sem questões individuais'}
                          </span>
                          {review.last_accuracy_pct !== null && (
                            <span className="text-slate-500 dark:text-zinc-500">
                              Última revisão: {formatPercent(review.last_accuracy_pct)}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Quick Actions */}
                      <div className="flex w-full flex-wrap items-center justify-end gap-2 lg:w-auto">
                        <button
                          type="button"
                          onClick={() => void handleReviewNow(review)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 dark:bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-white dark:text-zinc-950 transition hover:bg-emerald-500 dark:hover:bg-emerald-400"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" />
                          Revisar Agora
                        </button>

                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => {
                              setOpenCompleteMenuId(
                                openCompleteMenuId === review.id ? null : review.id,
                              );
                              setOpenSkipMenuId(null);
                            }}
                            className="inline-flex items-center gap-1 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-medium text-slate-800 dark:text-zinc-200 transition hover:bg-slate-200/80 dark:hover:bg-zinc-800"
                          >
                            <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                            Concluir
                          </button>

                          {openCompleteMenuId === review.id && (
                            <div className="absolute right-0 z-20 mt-1.5 w-52 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-1.5 shadow-2xl">
                              <button
                                type="button"
                                onClick={() => void handleQuickComplete(review)}
                                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-slate-800 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-900"
                              >
                                <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                                Concluir rápido (sem sessão)
                              </button>
                              <button
                                type="button"
                                onClick={() => handleManualReviewSession(review)}
                                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-slate-800 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-900"
                              >
                                <PlusCircle className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                                Registrar sessão retroativa
                              </button>
                            </div>
                          )}
                        </div>

                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => {
                              setOpenSkipMenuId(openSkipMenuId === review.id ? null : review.id);
                              setOpenCompleteMenuId(null);
                            }}
                            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs font-medium text-slate-600 dark:text-zinc-400 transition hover:border-slate-300 dark:hover:border-zinc-700 hover:text-slate-900 dark:hover:text-zinc-200"
                          >
                            <FastForward className="h-3.5 w-3.5" />
                            Pular
                          </button>

                          {openSkipMenuId === review.id && (
                            <div className="absolute right-0 z-20 mt-1.5 w-44 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-1.5 shadow-2xl">
                              {[1, 3, 7].map((days) => (
                                <button
                                  key={days}
                                  type="button"
                                  onClick={() => void handleSkipOrPostpone(review, days)}
                                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-800 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-900"
                                >
                                  <span>Adiar +{days}d</span>
                                  <span className="font-mono-tabular text-[10px] text-slate-500 dark:text-zinc-500">
                                    {formatDateBr(addDaysToDateKey(todayKey, days)).slice(0, 5)}
                                  </span>
                                </button>
                              ))}
                              <div className="my-1 border-t border-slate-200 dark:border-zinc-800" />
                              <button
                                type="button"
                                onClick={() => void handleSkipOrPostpone(review, null)}
                                className="w-full rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                              >
                                Pular sem reagendar
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {/* TAB 2: UPCOMING */}
      {viewTab === 'upcoming' && (
        <>
          {upcomingQueue.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/30 p-10 text-center text-xs text-slate-500 dark:text-zinc-500">
              Nenhuma revisão futura agendada ainda.
            </div>
          ) : (
            <ul className="space-y-2.5">
              {upcomingQueue.map(({ review, metrics }) => {
                const topic = topicMap.get(review.topic_id);
                const subject = topic ? subjectMap.get(topic.subject_id) : undefined;
                return (
                  <li
                    key={review.id}
                    className="flex min-w-0 flex-col gap-3 rounded-2xl border border-slate-200 dark:border-zinc-800/80 bg-slate-50 dark:bg-zinc-900/40 p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="font-mono-tabular shrink-0 rounded-md bg-sky-50 dark:bg-sky-500/15 px-2 py-0.5 text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                          {formatDateBr(review.scheduled_for_date)}
                        </span>
                        <span className="inline-flex max-w-full items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-zinc-300">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: subject?.color_hex ?? '#64748b' }}
                          />
                          <span className="min-w-0 truncate">{subject?.name ?? 'Disciplina'}</span>
                        </span>
                        <span className="font-mono-tabular text-[11px] text-slate-500 dark:text-zinc-500">
                          Revisão #{review.step_index + 1} • {review.interval_days}d
                        </span>
                      </div>
                      <div className="break-words text-sm font-medium text-slate-900 dark:text-zinc-100">
                        {buildTopicPath(review.topic_id, topicMap)}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 self-end sm:self-center">
                      {metrics && metrics.total > 0 && (
                        <span className="font-mono-tabular text-xs text-slate-600 dark:text-zinc-400">
                          {formatPercent(metrics.grossPercent)} Bruto ({metrics.total}q)
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleReviewNow(review)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-zinc-200 hover:border-emerald-400 dark:hover:border-emerald-500/40 hover:text-emerald-700 dark:hover:text-emerald-300"
                      >
                        <Play className="h-3 w-3" />
                        Antecipar
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {/* TAB 3: HISTORY */}
      {viewTab === 'history' && (
        <>
          {historyList.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/30 p-10 text-center text-xs text-slate-500 dark:text-zinc-500">
              Nenhuma revisão concluída ou pulada ainda.
            </div>
          ) : (
            <ul className="space-y-2">
              {historyList.map((review) => {
                const topic = topicMap.get(review.topic_id);
                const subject = topic ? subjectMap.get(topic.subject_id) : undefined;
                const parsedCompleted = review.completed_at_utc
                  ? new Date(review.completed_at_utc)
                  : null;
                const completedDt =
                  parsedCompleted && !Number.isNaN(parsedCompleted.getTime())
                    ? parsedCompleted.toLocaleString('pt-BR', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : formatDateBr(review.scheduled_for_date);

                return (
                  <li
                    key={review.id}
                    className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-zinc-800/80 bg-slate-50 dark:bg-zinc-900/35 px-4 py-3 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            review.status === 'completed'
                              ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-200/75 dark:bg-zinc-800 text-slate-700 dark:text-zinc-400'
                          }`}
                        >
                          {review.status === 'completed' ? 'Concluída' : 'Pulada'}
                        </span>
                        <span className="inline-flex max-w-full items-center gap-1.5 font-medium text-slate-700 dark:text-zinc-300">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: subject?.color_hex ?? '#64748b' }}
                          />
                          <span className="min-w-0 truncate">
                            {subject?.name ?? 'Disciplina removida'}
                          </span>
                        </span>
                        <span className="font-mono-tabular text-slate-500 dark:text-zinc-500">
                          Revisão #{review.step_index + 1} • {review.interval_days}d
                        </span>
                      </div>
                      <div className="break-words font-medium text-slate-800 dark:text-zinc-200">
                        {buildTopicPath(review.topic_id, topicMap)}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-3 font-mono-tabular text-slate-600 dark:text-zinc-400">
                      {review.last_accuracy_pct !== null && (
                        <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                          {formatPercent(review.last_accuracy_pct)}
                        </span>
                      )}
                      <span>{completedDt}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {/* Batch Reschedule Overdue Modal */}
      {batchModalOpen && (
        <ModalBackdrop
          onClose={() => setBatchModalOpen(false)}
          ariaLabelledBy="batch-reschedule-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-4"
        >
          <div className="flex max-h-[90dvh] w-[calc(100vw-1.5rem)] max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shadow-2xl sm:w-full">
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 dark:border-zinc-800 px-4 py-3.5 sm:px-5 sm:py-4">
              <h2
                id="batch-reschedule-title"
                className="min-w-0 truncate text-base font-semibold text-slate-900 dark:text-zinc-100"
              >
                Reagendar Atrasadas em Lote
              </h2>
              <button
                type="button"
                onClick={() => setBatchModalOpen(false)}
                aria-label="Fechar modal de reagendamento"
                className="shrink-0 rounded-lg p-1 text-slate-600 dark:text-zinc-400 hover:bg-slate-200/80 dark:hover:bg-zinc-800 hover:text-slate-900 dark:hover:text-zinc-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-x-hidden overflow-y-auto p-4 sm:p-5">
              <p className="text-xs leading-relaxed text-slate-600 dark:text-zinc-400">
                Distribui <strong className="text-slate-800 dark:text-zinc-200">{overdueQueue.length}</strong> revisão(ões) atrasada(s) uniformemente a partir de hoje, mantendo os tópicos de{' '}
                <strong className="text-slate-800 dark:text-zinc-200">pior acurácia nos primeiros dias</strong>.
              </p>

              <div>
                <span className="mb-2 block text-xs font-medium text-slate-700 dark:text-zinc-300">
                  Distribuir em quantos dias?
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {[3, 5, 7, 14].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setSpreadDays(d)}
                      className={`font-mono-tabular rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                        spreadDays === d
                          ? 'border-emerald-500 dark:border-emerald-500/60 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      {d} dias
                    </button>
                  ))}
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={60}
                    value={spreadDays}
                    onChange={(e) =>
                      setSpreadDays(Math.max(1, Math.min(60, Math.floor(Number(e.target.value) || 1))))
                    }
                    aria-label="Dias personalizados"
                    className="font-mono-tabular w-20 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-3.5">
                <div className="mb-2 text-[11px] font-semibold tracking-wider text-slate-600 dark:text-zinc-400 uppercase">
                  Prévia da Distribuição
                </div>
                <ul className="max-h-44 space-y-1.5 overflow-y-auto text-xs tabular-nums">
                  {batchPreview.buckets.map(([dateKey, count]) => (
                    <li
                      key={dateKey}
                      className="flex items-center justify-between rounded-lg bg-slate-50 dark:bg-zinc-950/70 px-3 py-1.5"
                    >
                      <span className="text-slate-700 dark:text-zinc-300">
                        {dateKey === todayKey ? `Hoje (${formatDateBr(dateKey)})` : formatDateBr(dateKey)}
                      </span>
                      <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                        {count} {count === 1 ? 'revisão' : 'revisões'}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/40 px-4 py-3 sm:px-5 sm:py-3.5">
              <button
                type="button"
                onClick={() => setBatchModalOpen(false)}
                className="rounded-xl border border-slate-200 dark:border-zinc-800 px-4 py-2 text-xs font-medium text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-900"
              >
                Cancelar
              </button>
              <button
                id="btn-confirm-batch-reschedule"
                type="button"
                onClick={() => void handleConfirmBatchReschedule()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 dark:bg-emerald-500 px-4 py-2 text-xs font-semibold text-white dark:text-zinc-950 hover:bg-emerald-500 dark:hover:bg-emerald-400"
              >
                <Check className="h-4 w-4" />
                Confirmar Reagendamento
              </button>
            </div>
          </div>
        </ModalBackdrop>
      )}
    </div>
  );
}
