import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Clock,
  Filter,
  Layers,
  X,
} from 'lucide-react';
import { toLocalDateKey } from '../domain/streak';
import {
  computeTimeline,
  formatSecondsAsHhMm,
  formatSecondsAsHoursMinutes,
  type TimelineBucket,
  type TimelineGranularity,
  type TimelineGroupBy,
  type TimelineRangeMode,
} from '../domain/timelineEngine';
import type { StudySession, Subject, Topic } from '../types/domain';

interface TimelineTabProps {
  selectedExamId: string | 'all';
  subjects: readonly Subject[];
  topics: readonly Topic[];
  sessions: readonly StudySession[];
}

const RANGE_OPTIONS: Array<{ id: TimelineRangeMode; label: string }> = [
  { id: 'week', label: 'Semana' },
  { id: 'month', label: 'Mês' },
  { id: 'year', label: 'Ano' },
  { id: 'total', label: 'Total' },
  { id: 'custom', label: 'Personalizado' },
];

const GRANULARITY_LABELS: Record<TimelineGranularity, string> = {
  day: 'Diária',
  week: 'Semanal',
  month: 'Mensal',
  year: 'Anual',
};

function formatYAxisHours(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0h';
  if (Number.isInteger(value)) return `${value}h`;
  return `${value.toFixed(1).replace('.', ',')}h`;
}

function formatSharePct(pct: number): string {
  return `${pct.toFixed(1).replace('.', ',')}%`;
}

export function TimelineTab({
  selectedExamId,
  subjects,
  topics,
  sessions,
}: TimelineTabProps) {
  const [groupBy, setGroupBy] = useState<TimelineGroupBy>('subject');
  const [rangeMode, setRangeMode] = useState<TimelineRangeMode>('year');
  const [periodOffset, setPeriodOffset] = useState<number>(0);

  const [customStartDate, setCustomStartDate] = useState<string>(() => {
    const now = new Date();
    return `${now.getFullYear()}-01-01`;
  });
  const [customEndDate, setCustomEndDate] = useState<string>(() => toLocalDateKey(new Date()));

  const [selectedTopicSubjectId, setSelectedTopicSubjectId] = useState<string>('');
  const [isolatedCategoryId, setIsolatedCategoryId] = useState<string | null>(null);
  const [showAllSeries, setShowAllSeries] = useState<boolean>(false);

  // Ordered subjects for the topic-mode selector (most-studied active subjects first)
  const orderedSubjects = useMemo(() => {
    const totals = new Map<string, number>();
    for (const s of sessions) {
      if (s.deleted_at !== null) continue;
      if (selectedExamId !== 'all' && s.exam_id !== selectedExamId) continue;
      totals.set(s.subject_id, (totals.get(s.subject_id) ?? 0) + (s.duration_seconds || 0));
    }
    return [...subjects]
      .filter((s) => s.deleted_at === null)
      .sort(
        (a, b) =>
          (totals.get(b.id) ?? 0) - (totals.get(a.id) ?? 0) ||
          Number(a.is_archived) - Number(b.is_archived) ||
          a.name.localeCompare(b.name, 'pt-BR'),
      );
  }, [subjects, sessions, selectedExamId]);

  const effectiveTopicSubjectId = useMemo(() => {
    if (selectedTopicSubjectId && orderedSubjects.some((s) => s.id === selectedTopicSubjectId)) {
      return selectedTopicSubjectId;
    }
    return orderedSubjects[0]?.id ?? '';
  }, [selectedTopicSubjectId, orderedSubjects]);

  const activeTopicSubject = useMemo(
    () => orderedSubjects.find((s) => s.id === effectiveTopicSubjectId) ?? null,
    [orderedSubjects, effectiveTopicSubjectId],
  );

  const timeline = useMemo(
    () =>
      computeTimeline(sessions, subjects, topics, {
        groupBy,
        rangeMode,
        examId: selectedExamId,
        subjectId: groupBy === 'topic' ? effectiveTopicSubjectId || null : null,
        periodOffset,
        customStartDate,
        customEndDate,
        isolatedCategoryId,
        showAllSeries,
      }),
    [
      sessions,
      subjects,
      topics,
      groupBy,
      rangeMode,
      selectedExamId,
      effectiveTopicSubjectId,
      periodOffset,
      customStartDate,
      customEndDate,
      isolatedCategoryId,
      showAllSeries,
    ],
  );

  const bucketByKey = useMemo(
    () => new Map<string, TimelineBucket>(timeline.buckets.map((b) => [b.key, b])),
    [timeline.buckets],
  );

  const chartData = useMemo(
    () => timeline.buckets.map((b) => b.chartRow),
    [timeline.buckets],
  );

  const maxBucketHours = useMemo(
    () => timeline.buckets.reduce((max, b) => Math.max(max, b.totalSeconds / 3600), 0),
    [timeline.buckets],
  );

  const isolatedCategory = useMemo(
    () =>
      timeline.effectiveIsolatedId
        ? timeline.categories.find((c) => c.id === timeline.effectiveIsolatedId) ?? null
        : null,
    [timeline.effectiveIsolatedId, timeline.categories],
  );

  const canNavigatePeriod = rangeMode === 'week' || rangeMode === 'month' || rangeMode === 'year';
  const hasStudyData = timeline.grandTotalSeconds > 0 && timeline.buckets.length > 0;

  const handleRangeChange = (next: TimelineRangeMode) => {
    setRangeMode(next);
    setPeriodOffset(0);
  };

  const handleGroupByChange = (next: TimelineGroupBy) => {
    setGroupBy(next);
    setIsolatedCategoryId(null);
    setShowAllSeries(false);
  };

  const handleToggleIsolate = (categoryId: string) => {
    setIsolatedCategoryId((prev) => (prev === categoryId ? null : categoryId));
  };

  const maxBarSize = timeline.buckets.length > 24 ? 16 : timeline.buckets.length > 14 ? 24 : 38;

  return (
    <div className="min-w-0 space-y-4">
      {/* Top Controls Bar */}
      <section className="min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          {/* Grouping Controls */}
          <div className="flex w-full min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2.5 lg:w-auto">
            <div
              role="group"
              aria-label="Agrupamento da linha do tempo"
              className="grid w-full grid-cols-2 rounded-xl border border-slate-200 bg-slate-100 p-0.5 text-xs dark:border-zinc-800 dark:bg-zinc-950 sm:inline-flex sm:w-auto"
            >
              <button
                id="timeline-group-subject"
                type="button"
                onClick={() => handleGroupByChange('subject')}
                className={`rounded-lg px-3 py-1.5 font-medium transition ${
                  groupBy === 'subject'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                    : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                Disciplinas
              </button>
              <button
                id="timeline-group-topic"
                type="button"
                onClick={() => handleGroupByChange('topic')}
                className={`rounded-lg px-3 py-1.5 font-medium transition ${
                  groupBy === 'topic'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                    : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                Assuntos
              </button>
            </div>

            {groupBy === 'topic' && (
              <select
                id="timeline-topic-subject-select"
                aria-label="Selecionar disciplina para agrupar por assuntos"
                value={effectiveTopicSubjectId}
                onChange={(e) => {
                  setSelectedTopicSubjectId(e.target.value);
                  setIsolatedCategoryId(null);
                  setShowAllSeries(false);
                }}
                className="w-full min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 sm:w-auto sm:max-w-[260px] sm:py-1.5"
              >
                {orderedSubjects.length === 0 ? (
                  <option value="">Nenhuma disciplina cadastrada</option>
                ) : (
                  orderedSubjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))
                )}
              </select>
            )}
          </div>

          {/* Horizon / Range Selector */}
          <div
            role="group"
            aria-label="Horizonte de tempo"
            className="flex w-full max-w-full flex-wrap gap-0.5 rounded-xl border border-slate-200 bg-slate-100 p-0.5 text-xs dark:border-zinc-800 dark:bg-zinc-950 sm:inline-flex sm:w-auto"
          >
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                id={`timeline-range-${opt.id}`}
                type="button"
                onClick={() => handleRangeChange(opt.id)}
                className={`flex-1 rounded-lg px-2 py-1.5 text-center font-medium transition sm:flex-none sm:px-3 ${
                  rangeMode === opt.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                    : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Period Navigation / Custom Date Pickers Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 dark:border-zinc-800/70">
          {canNavigatePeriod && (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <button
                id="timeline-prev-period"
                type="button"
                onClick={() => setPeriodOffset((o) => o - 1)}
                aria-label="Período anterior"
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 hover:text-slate-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Anterior</span>
              </button>

              <span className="font-mono-tabular min-w-0 px-1 text-center text-xs font-semibold text-slate-900 dark:text-zinc-100 sm:min-w-[7rem] sm:text-sm">
                {timeline.periodTitle}
              </span>

              <button
                id="timeline-next-period"
                type="button"
                onClick={() => setPeriodOffset((o) => o + 1)}
                aria-label="Próximo período"
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 hover:text-slate-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <span className="hidden sm:inline">Próximo</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>

              {periodOffset !== 0 && (
                <button
                  type="button"
                  onClick={() => setPeriodOffset(0)}
                  className="rounded-lg px-2 py-1 text-[11px] font-medium text-emerald-700 transition hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-500/10"
                >
                  Atual
                </button>
              )}
            </div>
          )}

          {rangeMode === 'total' && (
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-zinc-400">
              <CalendarRange className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span className="font-semibold text-slate-900 dark:text-zinc-100">
                {timeline.periodTitle}
              </span>
              <span className="font-mono-tabular text-slate-500 dark:text-zinc-500">
                • {timeline.rangeLabel}
              </span>
            </div>
          )}

          {rangeMode === 'custom' && (
            <div className="grid w-full grid-cols-1 gap-2 text-xs sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:gap-2.5">
              <label className="flex min-w-0 items-center justify-between gap-2 text-slate-600 dark:text-zinc-400 sm:justify-start sm:gap-1.5">
                <span className="shrink-0">Início</span>
                <input
                  id="timeline-custom-start"
                  type="date"
                  value={customStartDate}
                  onChange={(e) => setCustomStartDate(e.target.value)}
                  className="font-mono-tabular w-full min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 sm:w-auto sm:flex-none"
                />
              </label>
              <label className="flex min-w-0 items-center justify-between gap-2 text-slate-600 dark:text-zinc-400 sm:justify-start sm:gap-1.5">
                <span className="shrink-0">Fim</span>
                <input
                  id="timeline-custom-end"
                  type="date"
                  value={customEndDate}
                  onChange={(e) => setCustomEndDate(e.target.value)}
                  className="font-mono-tabular w-full min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 sm:w-auto sm:flex-none"
                />
              </label>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-zinc-400">
            <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-medium text-slate-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
              Granularidade: {GRANULARITY_LABELS[timeline.granularity]}
            </span>

            {timeline.hasOtherBucket && !isolatedCategory && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-medium text-slate-700 transition hover:border-slate-300 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-zinc-700">
                <input
                  id="timeline-show-all-toggle"
                  type="checkbox"
                  checked={showAllSeries}
                  onChange={(e) => setShowAllSeries(e.target.checked)}
                  className="h-3 w-3 rounded accent-emerald-500"
                />
                <span>Mostrar todas no gráfico</span>
              </label>
            )}
          </div>
        </div>
      </section>

      {/* Main 12-column Layout: Stacked Bar Chart (8 cols) + Synchronized Side Panel (4 cols) */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Stacked Bar Chart */}
        <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none sm:p-5 lg:col-span-8">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="break-words text-sm font-semibold text-slate-900 dark:text-zinc-100">
                {groupBy === 'subject'
                  ? 'Jornada de Estudos por Disciplina'
                  : activeTopicSubject
                    ? `Assuntos de ${activeTopicSubject.name}`
                    : 'Jornada de Estudos por Assunto'}
              </h2>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400">
                {isolatedCategory
                  ? 'Série isolada diretamente na linha de base (y = 0) para comparação exata entre períodos.'
                  : timeline.hasOtherBucket && !showAllSeries
                    ? `Exibindo Top 7 + Outras (${timeline.otherCategoriesCount} agrupadas) • clique em um item ao lado para isolar.`
                    : 'Barras empilhadas por horas líquidas • clique em um item ao lado para isolar na linha de base.'}
              </p>
            </div>

            {isolatedCategory && (
              <button
                id="timeline-clear-isolation"
                type="button"
                onClick={() => setIsolatedCategoryId(null)}
                className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800 transition hover:bg-emerald-100 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25"
              >
                <Filter className="h-3 w-3 shrink-0" />
                <span className="max-w-[12rem] truncate sm:max-w-[14rem]">
                  Filtrado: {isolatedCategory.name}
                </span>
                <X className="h-3.5 w-3.5 shrink-0" />
              </button>
            )}
          </div>

          {!hasStudyData ? (
            <div className="flex h-72 flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center dark:border-zinc-800 dark:bg-zinc-950/40">
              <Layers className="mb-2.5 h-7 w-7 text-slate-400 dark:text-zinc-600" />
              <p className="text-sm font-medium text-slate-700 dark:text-zinc-300">
                Nenhuma sessão registrada neste período
              </p>
              <p className="mt-1 max-w-sm text-xs text-slate-500 dark:text-zinc-500">
                {groupBy === 'topic' && !activeTopicSubject
                  ? 'Cadastre ou selecione uma disciplina para visualizar a distribuição por assuntos.'
                  : 'Navegue para outro período ou registre sessões de estudo para acompanhar sua jornada.'}
              </p>
            </div>
          ) : (
            <>
              <div className="h-80 w-full min-w-0 sm:h-96">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={chartData}
                    margin={{ top: 10, right: 8, left: -12, bottom: 2 }}
                  >
                    <CartesianGrid
                      stroke="var(--chart-grid)"
                      strokeDasharray="3 3"
                      vertical={false}
                    />
                    <XAxis
                      dataKey="label"
                      stroke="var(--chart-axis)"
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                      minTickGap={10}
                    />
                    <YAxis
                      stroke="var(--chart-axis)"
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                      allowDecimals={maxBucketHours < 2}
                      tickFormatter={formatYAxisHours}
                    />
                    <Tooltip
                      cursor={{ fill: 'var(--chart-cursor)' }}
                      content={({ active, payload }) => {
                        if (!active || !payload || payload.length === 0) return null;
                        const row = payload[0].payload as Record<string, string | number>;
                        const bucketKey = String(row.key ?? '');
                        const bucket = bucketByKey.get(bucketKey);
                        if (!bucket) return null;

                        const nonZeroItems = timeline.chartSeries
                          .map((s) => ({
                            id: s.id,
                            name: s.isOther ? `Outras (${s.groupedCount})` : s.name,
                            color: s.color_hex,
                            seconds: bucket.valuesSeconds[s.id] ?? 0,
                          }))
                          .filter((item) => item.seconds > 0)
                          .sort((a, b) => b.seconds - a.seconds);

                        return (
                          <div className="chart-tooltip-box max-w-[calc(100vw-2rem)] min-w-[11rem] rounded-xl border px-3.5 py-2.5 text-xs shadow-xl tabular-nums">
                            <div className="flex items-center justify-between gap-4 border-b border-slate-200/80 pb-1.5 dark:border-zinc-800">
                              <span className="font-semibold text-slate-900 dark:text-zinc-100">
                                {bucket.tooltipTitle}
                              </span>
                              <span className="font-mono-tabular font-semibold text-emerald-600 dark:text-emerald-400">
                                {formatSecondsAsHhMm(bucket.totalSeconds)}
                              </span>
                            </div>

                            {nonZeroItems.length === 0 ? (
                              <div className="pt-1.5 text-[11px] text-slate-500 dark:text-zinc-500">
                                Sem horas registradas
                              </div>
                            ) : (
                              <ul className="mt-1.5 space-y-1">
                                {nonZeroItems.map((item) => (
                                  <li
                                    key={item.id}
                                    className="flex items-center justify-between gap-4"
                                  >
                                    <span className="flex min-w-0 items-center gap-1.5">
                                      <span
                                        className="h-2 w-2 shrink-0 rounded-full"
                                        style={{ backgroundColor: item.color }}
                                      />
                                      <span className="max-w-[10rem] truncate text-slate-700 dark:text-zinc-300">
                                        {item.name}
                                      </span>
                                    </span>
                                    <span className="font-mono-tabular shrink-0 font-medium text-slate-900 dark:text-zinc-100">
                                      {formatSecondsAsHhMm(item.seconds)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        );
                      }}
                    />

                    {timeline.chartSeries.map((series) => (
                      <Bar
                        key={series.id}
                        dataKey={series.dataKey}
                        name={series.isOther ? `Outras (${series.groupedCount})` : series.name}
                        stackId="timeline"
                        fill={series.color_hex}
                        maxBarSize={maxBarSize}
                        radius={timeline.chartSeries.length === 1 ? [5, 5, 0, 0] : [0, 0, 0, 0]}
                        isAnimationActive={false}
                      />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              </div>

              {/* Interactive Compact Legend */}
              <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3 dark:border-zinc-800/70">
                {timeline.chartSeries.map((series) => {
                  const isIsolated = isolatedCategory?.id === series.id;
                  if (series.isOther) {
                    return (
                      <button
                        key={series.id}
                        type="button"
                        onClick={() => setShowAllSeries(true)}
                        title="Expandir todas as categorias no gráfico"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-2 py-1 text-[11px] text-slate-600 transition hover:border-slate-400 hover:text-slate-900 dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-400 dark:hover:border-zinc-600 dark:hover:text-zinc-200"
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: series.color_hex }}
                        />
                        <span>Outras ({series.groupedCount})</span>
                      </button>
                    );
                  }
                  return (
                    <button
                      key={series.id}
                      type="button"
                      onClick={() => handleToggleIsolate(series.id)}
                      className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition ${
                        isIsolated
                          ? 'border-emerald-400 bg-emerald-50 font-medium text-emerald-900 dark:border-emerald-500/50 dark:bg-emerald-500/15 dark:text-emerald-200'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:text-slate-900 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-300 dark:hover:border-zinc-700 dark:hover:text-zinc-100'
                      }`}
                    >
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: series.color_hex }}
                      />
                      <span className="max-w-[10rem] truncate">{series.name}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </section>

        {/* Right: Synchronized Side Panel (Full Distribution + Isolation Control) */}
        <aside className="flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none sm:p-5 lg:col-span-4">
          <div className="border-b border-slate-200 pb-4 dark:border-zinc-800">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-zinc-400">
              <span>Tempo Total no Período</span>
              <Clock className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            <div className="font-mono-tabular mt-1.5 text-3xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
              {formatSecondsAsHoursMinutes(timeline.grandTotalSeconds)}
            </div>
            <p className="font-mono-tabular mt-1 text-xs text-slate-500 dark:text-zinc-400">
              {timeline.rangeLabel}
            </p>

            {isolatedCategory && (
              <div className="mt-2.5 flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50/80 px-3 py-1.5 text-xs dark:border-emerald-500/30 dark:bg-emerald-500/10">
                <span className="truncate font-medium text-emerald-800 dark:text-emerald-300">
                  {isolatedCategory.name}
                </span>
                <span className="font-mono-tabular ml-2 shrink-0 font-semibold text-emerald-900 dark:text-emerald-200">
                  {formatSecondsAsHoursMinutes(isolatedCategory.totalSeconds)} (
                  {formatSharePct(isolatedCategory.sharePct)})
                </span>
              </div>
            )}
          </div>

          <div className="mt-3 flex items-center justify-between text-[11px] text-slate-500 dark:text-zinc-400">
            <span className="font-semibold tracking-wide uppercase">
              Participação ({timeline.categories.length})
            </span>
            {timeline.categories.length > 0 && (
              <span>Clique para isolar</span>
            )}
          </div>

          {timeline.categories.length === 0 ? (
            <div className="mt-3 flex flex-1 items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500 dark:border-zinc-800 dark:bg-zinc-950/40 dark:text-zinc-500">
              Sem horas contabilizadas para este recorte.
            </div>
          ) : (
            <ul className="mt-2.5 max-h-[24rem] flex-1 space-y-1.5 overflow-y-auto pr-1">
              {timeline.categories.map((cat) => {
                const isSelected = isolatedCategory?.id === cat.id;
                const isDimmed = isolatedCategory !== null && !isSelected;

                return (
                  <li key={cat.id}>
                    <button
                      type="button"
                      onClick={() => handleToggleIsolate(cat.id)}
                      aria-pressed={isSelected}
                      className={`group w-full rounded-xl border px-3 py-2 text-left transition ${
                        isSelected
                          ? 'border-emerald-400 bg-emerald-50/70 dark:border-emerald-500/50 dark:bg-emerald-500/10'
                          : 'border-slate-200/80 bg-slate-50/60 hover:border-slate-300 hover:bg-slate-100/80 dark:border-zinc-800/80 dark:bg-zinc-950/50 dark:hover:border-zinc-700 dark:hover:bg-zinc-900'
                      } ${isDimmed ? 'opacity-55 hover:opacity-100' : ''}`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: cat.color_hex }}
                          />
                          <span
                            title={cat.name}
                            className="truncate font-medium text-slate-800 dark:text-zinc-200"
                          >
                            {cat.name}
                          </span>
                        </span>
                        <span className="font-mono-tabular shrink-0 text-right">
                          <strong className="font-semibold text-slate-900 dark:text-zinc-100">
                            {formatSecondsAsHoursMinutes(cat.totalSeconds)}
                          </strong>
                          <span className="ml-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
                            {formatSharePct(cat.sharePct)}
                          </span>
                        </span>
                      </div>

                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/90 dark:bg-zinc-800">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${Math.min(100, Math.max(1.5, cat.sharePct))}%`,
                            backgroundColor: cat.color_hex,
                          }}
                        />
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}
