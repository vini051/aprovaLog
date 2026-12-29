import { useMemo, useState } from 'react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  computeTemporalEvolution,
  type EvolutionGranularity,
} from '../domain/analyticsEngine';
import {
  calculateQuestionMetrics,
  formatDurationCompact,
  formatPercent,
} from '../domain/metrics';
import type { StudySession, Subject } from '../types/domain';

interface TemporalEvolutionTabProps {
  selectedExamId: string | 'all';
  subjects: readonly Subject[];
  sessions: readonly StudySession[];
}

export function TemporalEvolutionTab({
  selectedExamId,
  subjects,
  sessions,
}: TemporalEvolutionTabProps) {
  const [granularity, setGranularity] = useState<EvolutionGranularity>('weekly');
  const [subjectFilter, setSubjectFilter] = useState<string>('all');

  const effectiveSubjectFilter = useMemo(
    () =>
      subjectFilter !== 'all' && subjects.some((s) => s.id === subjectFilter)
        ? subjectFilter
        : 'all',
    [subjectFilter, subjects],
  );

  const series = useMemo(
    () =>
      computeTemporalEvolution(sessions, {
        granularity,
        examId: selectedExamId,
        subjectId: effectiveSubjectFilter,
        periodsCount: 12,
      }),
    [sessions, granularity, selectedExamId, effectiveSubjectFilter],
  );

  const summary = useMemo(() => {
    let correct = 0;
    let wrong = 0;
    let blank = 0;
    let seconds = 0;
    for (const pt of series) {
      correct += pt.correct;
      wrong += pt.wrong;
      blank += pt.blank;
      seconds += pt.seconds_studied;
    }
    return {
      metrics: calculateQuestionMetrics(correct, wrong, blank),
      seconds,
    };
  }, [series]);

  const hasData = series.some((pt) => pt.total_questions > 0 || pt.seconds_studied > 0);

  return (
    <div className="min-w-0 space-y-4">
      {/* Controls & Summary */}
      <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none sm:flex-row sm:items-center sm:justify-between">
        <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:gap-2.5">
          <div
            role="group"
            aria-label="Granularidade temporal"
            className="grid w-full grid-cols-2 rounded-xl border border-slate-200 bg-slate-100 p-0.5 text-xs dark:border-zinc-800 dark:bg-zinc-950 sm:inline-flex sm:w-auto"
          >
            <button
              id="evolution-weekly"
              type="button"
              onClick={() => setGranularity('weekly')}
              className={`rounded-lg px-3 py-1.5 font-medium transition ${
                granularity === 'weekly'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                  : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              Semanal
            </button>
            <button
              id="evolution-monthly"
              type="button"
              onClick={() => setGranularity('monthly')}
              className={`rounded-lg px-3 py-1.5 font-medium transition ${
                granularity === 'monthly'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                  : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              Mensal
            </button>
          </div>

          <select
            id="evolution-subject-filter"
            aria-label="Filtrar evolução por disciplina"
            value={effectiveSubjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            className="w-full min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 sm:w-auto sm:max-w-[260px]"
          >
            <option value="all">Todas as Disciplinas</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 tabular-nums dark:text-zinc-400">
          <span>
            Horas:{' '}
            <strong className="text-slate-900 dark:text-zinc-100">
              {formatDurationCompact(summary.seconds)}
            </strong>
          </span>
          <span>
            Questões:{' '}
            <strong className="text-slate-900 dark:text-zinc-100">{summary.metrics.total}</strong>
          </span>
          <span>
            Bruto:{' '}
            <strong className="text-emerald-600 dark:text-emerald-400">
              {formatPercent(summary.metrics.grossPercent)}
            </strong>
          </span>
          <span>
            Líq.:{' '}
            <strong className="text-sky-600 dark:text-sky-400">
              {formatPercent(summary.metrics.netPercent)}
            </strong>
          </span>
        </div>
      </section>

      {/* Recharts ComposedChart powered by CSS Custom Properties */}
      <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none sm:p-5">
        <div className="mb-4">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
            Evolução de Rendimento (% Bruto vs. % Líquido) e Volume de Questões
          </h2>
          <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400">
            Últimos 12 {granularity === 'weekly' ? 'períodos semanais' : 'meses'} — barras discretas indicam volume de questões resolvidas.
          </p>
        </div>

        {!hasData ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-10 text-center text-xs text-slate-500 dark:border-zinc-800 dark:bg-zinc-950/40 dark:text-zinc-500">
            Nenhuma sessão ou questão registrada para o recorte selecionado.
          </div>
        ) : (
          <div className="h-80 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={series} margin={{ top: 10, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid
                  stroke="var(--chart-grid)"
                  strokeDasharray="3 3"
                  vertical={false}
                />
                <XAxis
                  dataKey="period_label"
                  stroke="var(--chart-axis)"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  yAxisId="left"
                  domain={[0, 100]}
                  stroke="var(--chart-axis)"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v: number) => `${v}%`}
                />
                <YAxis
                  yAxisId="right"
                  orientation="right"
                  stroke="var(--chart-axis-muted)"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  allowDecimals={false}
                />
                <Tooltip
                  cursor={{ fill: 'var(--chart-cursor)' }}
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const pt = payload[0].payload as (typeof series)[number];
                    return (
                      <div className="chart-tooltip-box rounded-xl border px-3.5 py-2.5 text-xs shadow-xl tabular-nums">
                        <div className="font-semibold text-slate-900 dark:text-zinc-100">
                          {granularity === 'weekly' ? `Semana de ${pt.period_label}` : pt.period_label}
                        </div>
                        <div className="mt-1.5 space-y-1">
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-slate-500 dark:text-zinc-400">% Bruto</span>
                            <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                              {formatPercent(pt.gross_pct)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-slate-500 dark:text-zinc-400">% Líquido</span>
                            <span className="font-semibold text-sky-600 dark:text-sky-400">
                              {formatPercent(pt.net_pct)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-slate-500 dark:text-zinc-400">Questões</span>
                            <span className="text-slate-800 dark:text-zinc-200">
                              {pt.total_questions}{' '}
                              {pt.total_questions > 0
                                ? `(${pt.correct}C/${pt.wrong}E/${pt.blank}B)`
                                : ''}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-slate-500 dark:text-zinc-400">Horas estudadas</span>
                            <span className="text-slate-800 dark:text-zinc-200">
                              {formatDurationCompact(pt.seconds_studied)}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  }}
                />
                <Legend
                  wrapperStyle={{ fontSize: '12px', paddingTop: '10px', color: 'var(--chart-axis)' }}
                />
                <Bar
                  yAxisId="right"
                  dataKey="total_questions"
                  name="Volume de Questões"
                  fill="var(--chart-bar-questions)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={28}
                />
                <Line
                  yAxisId="left"
                  type="monotone"
                  dataKey="gross_pct"
                  name="% Bruto"
                  stroke="var(--chart-line-gross)"
                  strokeWidth={2.5}
                  dot={{ r: 3.5, fill: 'var(--chart-line-gross)', strokeWidth: 0 }}
                  activeDot={{ r: 5 }}
                  connectNulls
                />
                <Line
                  yAxisId="left"
                  type="monotone"
                  dataKey="net_pct"
                  name="% Líquido"
                  stroke="var(--chart-line-net)"
                  strokeWidth={2.5}
                  dot={{ r: 3.5, fill: 'var(--chart-line-net)', strokeWidth: 0 }}
                  activeDot={{ r: 5 }}
                  connectNulls
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>
    </div>
  );
}
