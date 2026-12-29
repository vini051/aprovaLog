import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  BookOpen,
  Clock,
  FileText,
  Filter,
  Pencil,
  PlusCircle,
  Trash2,
} from 'lucide-react';
import { db } from '../db/db';
import { restoreStudySession, softDeleteStudySession } from '../db/repositories';
import {
  aggregateSessionsQuestions,
  formatDurationCompact,
  formatPercent,
  formatSessionPerformanceSummary,
} from '../domain/metrics';
import { addLocalDays, toLocalDateKey } from '../domain/streak';
import { STUDY_TYPE_LABELS, type StudySession, type StudyType } from '../types/domain';
import { useAppContext } from '../components/AppContext';

type PeriodFilter = 'all' | 'today' | '7d' | '30d' | 'month' | 'custom';

const STUDY_TYPES = Object.keys(STUDY_TYPE_LABELS) as StudyType[];

function formatDateTimePt(isoUtc: string): string {
  const dt = new Date(isoUtc);
  if (Number.isNaN(dt.getTime())) return isoUtc;
  return dt.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function HistoryPage() {
  const { openManualSessionModal, openEditSessionModal, pushToast } = useAppContext();

  const [examFilter, setExamFilter] = useState<string>('all');
  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [periodFilter, setPeriodFilter] = useState<PeriodFilter>('all');
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');

  const exams =
    useLiveQuery(() => db.exams.filter((e) => e.deleted_at === null).toArray(), [], []) ?? [];
  const subjects =
    useLiveQuery(() => db.subjects.filter((s) => s.deleted_at === null).toArray(), [], []) ?? [];
  const topics =
    useLiveQuery(() => db.topics.filter((t) => t.deleted_at === null).toArray(), [], []) ?? [];
  const sessions =
    useLiveQuery(
      () => db.study_sessions.filter((s) => s.deleted_at === null).toArray(),
      [],
      [],
    ) ?? [];

  const examMap = useMemo(() => new Map(exams.map((e) => [e.id, e])), [exams]);
  const subjectMap = useMemo(() => new Map(subjects.map((s) => [s.id, s])), [subjects]);
  const topicMap = useMemo(() => new Map(topics.map((t) => [t.id, t])), [topics]);

  const effectiveExamFilter = useMemo(
    () => (examFilter !== 'all' && examMap.has(examFilter) ? examFilter : 'all'),
    [examFilter, examMap],
  );
  const effectiveSubjectFilter = useMemo(
    () => (subjectFilter !== 'all' && subjectMap.has(subjectFilter) ? subjectFilter : 'all'),
    [subjectFilter, subjectMap],
  );

  const filteredSessions = useMemo(() => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayKey = toLocalDateKey(todayStart);
    const start7d = addLocalDays(todayStart, -6);
    const start30d = addLocalDays(todayStart, -29);

    return sessions
      .filter((s) => {
        if (effectiveExamFilter !== 'all' && s.exam_id !== effectiveExamFilter) return false;
        if (effectiveSubjectFilter !== 'all' && s.subject_id !== effectiveSubjectFilter) return false;
        if (typeFilter !== 'all' && s.study_type !== typeFilter) return false;

        if (periodFilter !== 'all') {
          const dt = new Date(s.started_at_utc);
          if (Number.isNaN(dt.getTime())) return false;
          const dateKey = toLocalDateKey(dt);

          if (periodFilter === 'today' && dateKey !== todayKey) return false;
          if (periodFilter === '7d' && dt < start7d) return false;
          if (periodFilter === '30d' && dt < start30d) return false;
          if (
            periodFilter === 'month' &&
            (dt.getFullYear() !== now.getFullYear() || dt.getMonth() !== now.getMonth())
          ) {
            return false;
          }
          if (periodFilter === 'custom') {
            if (customFrom && dateKey < customFrom) return false;
            if (customTo && dateKey > customTo) return false;
          }
        }
        return true;
      })
      .sort((a, b) => (Date.parse(b.started_at_utc) || 0) - (Date.parse(a.started_at_utc) || 0));
  }, [
    sessions,
    effectiveExamFilter,
    effectiveSubjectFilter,
    typeFilter,
    periodFilter,
    customFrom,
    customTo,
  ]);

  const summary = useMemo(() => {
    const totalSeconds = filteredSessions.reduce(
      (acc, s) => acc + (Number.isFinite(s.duration_seconds) && s.duration_seconds > 0 ? s.duration_seconds : 0),
      0,
    );
    const questions = aggregateSessionsQuestions(filteredSessions);
    return {
      count: filteredSessions.length,
      totalSeconds,
      questions,
    };
  }, [filteredSessions]);

  const handleDeleteWithUndo = async (session: StudySession) => {
    await softDeleteStudySession(session.id);
    const subjectName = subjectMap.get(session.subject_id)?.name ?? 'Sessão';

    pushToast({
      tone: 'warning',
      message: `Sessão de ${subjectName} excluída.`,
      actionLabel: 'Desfazer',
      durationMs: 5000,
      onAction: async () => {
        await restoreStudySession(session.id);
        pushToast({ tone: 'success', message: 'Sessão restaurada.' });
      },
    });
  };

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            Histórico de Sessões
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-zinc-400">
            Consulte, filtre, edite ou lance sessões retroativas com proteção contra duplicação mensal.
          </p>
        </div>

        <button
          id="btn-history-manual-entry"
          type="button"
          onClick={() => openManualSessionModal()}
          className="inline-flex w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-emerald-600 dark:bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-white dark:text-zinc-950 transition hover:bg-emerald-500 dark:hover:bg-emerald-400 sm:w-auto"
        >
          <PlusCircle className="h-4 w-4" />
          Lançamento Manual
        </button>
      </div>

      {/* Filters */}
      <section className="min-w-0 rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-4">
        <div className="mb-3 flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-zinc-400">
          <Filter className="h-3.5 w-3.5" />
          Filtros
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <select
            aria-label="Filtrar histórico por edital"
            value={effectiveExamFilter}
            onChange={(e) => setExamFilter(e.target.value)}
            className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-800 dark:text-zinc-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="all">Todos os Editais</option>
            {exams.map((ex) => (
              <option key={ex.id} value={ex.id}>
                {ex.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar histórico por disciplina"
            value={effectiveSubjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-800 dark:text-zinc-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="all">Todas as Disciplinas</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar histórico por tipo de estudo"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-800 dark:text-zinc-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="all">Todos os Tipos</option>
            {STUDY_TYPES.map((st) => (
              <option key={st} value={st}>
                {STUDY_TYPE_LABELS[st]}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar histórico por período"
            value={periodFilter}
            onChange={(e) => setPeriodFilter(e.target.value as PeriodFilter)}
            className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-800 dark:text-zinc-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="all">Todo o Período</option>
            <option value="today">Hoje</option>
            <option value="7d">Últimos 7 dias</option>
            <option value="30d">Últimos 30 dias</option>
            <option value="month">Este Mês</option>
            <option value="custom">Período Personalizado</option>
          </select>
        </div>

        {periodFilter === 'custom' && (
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:max-w-md">
            <div className="min-w-0">
              <label className="mb-1 block text-[11px] text-slate-500 dark:text-zinc-500">De</label>
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="font-mono-tabular w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs text-slate-800 dark:text-zinc-200 focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <div className="min-w-0">
              <label className="mb-1 block text-[11px] text-slate-500 dark:text-zinc-500">Até</label>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="font-mono-tabular w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-1.5 text-xs text-slate-800 dark:text-zinc-200 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>
        )}

        {/* Filtered summary bar */}
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-slate-200 dark:border-zinc-800/80 pt-3 text-xs text-slate-600 dark:text-zinc-400 tabular-nums">
          <span>
            <strong className="text-slate-900 dark:text-zinc-100">{summary.count}</strong>{' '}
            {summary.count === 1 ? 'sessão' : 'sessões'}
          </span>
          <span>
            Tempo total:{' '}
            <strong className="text-slate-900 dark:text-zinc-100">
              {formatDurationCompact(summary.totalSeconds)}
            </strong>
          </span>
          {summary.questions.total > 0 && (
            <span>
              Questões: <strong className="text-slate-900 dark:text-zinc-100">{summary.questions.total}</strong> •{' '}
              <strong className="text-emerald-600 dark:text-emerald-400">
                {formatPercent(summary.questions.grossPercent)} Bruto
              </strong>{' '}
              |{' '}
              <strong className="text-sky-600 dark:text-sky-400">
                {formatPercent(summary.questions.netPercent)} Líq.
              </strong>
            </span>
          )}
        </div>
      </section>

      {/* Chronological List */}
      {filteredSessions.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/30 p-10 text-center">
          <p className="text-sm font-medium text-slate-700 dark:text-zinc-300">Nenhuma sessão encontrada</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-zinc-500">
            Ajuste os filtros ou registre uma nova sessão de estudo.
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {filteredSessions.map((session) => {
            const subject = subjectMap.get(session.subject_id);
            const exam = session.exam_id ? examMap.get(session.exam_id) : undefined;
            const perfSummary = formatSessionPerformanceSummary(session);
            const topicBadges = session.topic_entries
              .map((te) => {
                const name = topicMap.get(te.topic_id)?.name;
                return name ? { id: te.topic_id, name } : null;
              })
              .filter((item): item is { id: string; name: string } => item !== null);

            return (
              <li
                key={session.id}
                className="min-w-0 rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-4 transition hover:border-slate-300 dark:hover:border-zinc-700/90"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-2">
                    {/* Top row: Subject badge + Study Type + Exam + Date */}
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span
                        className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 py-1 text-xs font-semibold text-slate-900 dark:text-zinc-100"
                      >
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: subject?.color_hex ?? '#64748b' }}
                        />
                        <span className="min-w-0 truncate">
                          {subject?.name ?? 'Disciplina removida'}
                        </span>
                      </span>

                      <span className="shrink-0 rounded-lg bg-slate-200/90 dark:bg-zinc-800/90 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:text-zinc-300">
                        {STUDY_TYPE_LABELS[session.study_type]}
                      </span>

                      {exam && (
                        <span className="max-w-full truncate rounded-lg border border-slate-200 dark:border-zinc-800 px-2 py-0.5 text-[11px] text-slate-600 dark:text-zinc-400">
                          {exam.name}
                        </span>
                      )}

                      <span className="font-mono-tabular text-xs text-slate-500 dark:text-zinc-500">
                        {formatDateTimePt(session.started_at_utc)}
                      </span>
                    </div>

                    {/* Topics */}
                    {topicBadges.length > 0 && (
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        {topicBadges.map((item) => (
                          <span
                            key={`${session.id}-topic-${item.id}`}
                            className="inline-flex max-w-full items-center gap-1 rounded-md bg-white/95 dark:bg-zinc-950/90 px-2 py-0.5 text-[11px] text-slate-700 dark:text-zinc-300 ring-1 ring-slate-200 dark:ring-zinc-800/80"
                          >
                            <BookOpen className="h-3 w-3 shrink-0 text-slate-500 dark:text-zinc-500" />
                            <span className="min-w-0 break-words">{item.name}</span>
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Duration + Pages + Question Performance */}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-zinc-100">
                        <Clock className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        {formatDurationCompact(session.duration_seconds)}
                      </span>

                      {session.pages_read !== null && session.pages_read > 0 && (
                        <span className="inline-flex items-center gap-1 text-slate-600 dark:text-zinc-400">
                          <FileText className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-zinc-500" />
                          {session.pages_read} pág.
                        </span>
                      )}

                      {perfSummary && (
                        <span className="font-mono-tabular break-words text-slate-800 dark:text-zinc-200">
                          {perfSummary}
                        </span>
                      )}
                    </div>

                    {session.notes && (
                      <p className="break-words text-xs leading-relaxed text-slate-600 dark:text-zinc-400">
                        {session.notes}
                      </p>
                    )}
                  </div>

                  {/* Row Actions */}
                  <div className="flex shrink-0 items-center gap-1.5 self-end sm:self-start">
                    <button
                      type="button"
                      onClick={() => openEditSessionModal(session)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-zinc-300 transition hover:border-slate-300 dark:hover:border-zinc-700 hover:text-slate-900 dark:hover:text-zinc-100"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      Editar
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteWithUndo(session)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-zinc-400 transition hover:border-rose-400 dark:hover:border-rose-500/40 hover:bg-rose-50 dark:hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Excluir
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
