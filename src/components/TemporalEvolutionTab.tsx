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

  const series = useMemo(
    () =>
      computeTemporalEvolution(sessions, {
        granularity,
        examId: selectedExamId,
        subjectId: subjectFilter,
        periodsCount: 12,
      }),
    [sessions, granularity, selectedExamId, subjectFilter],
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
    <div className="space-y-4">
      {/* Controls & Summary */}
      <section className="flex flex-col gap-3 rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2.5">
          <div
            role="group"
            aria-label="Granularidade temporal"
            className="inline-flex rounded-xl border border-zinc-800 bg-zinc-950 p-0.5 text-xs"
          >
            <button
              id="evolution-weekly"
              type="button"
              onClick={() => setGranularity('weekly')}
              className={`rounded-lg px-3 py-1.5 font-medium transition ${
                granularity === 'weekly'
                  ? 'bg-zinc-800 text-zinc-50'
                  : 'text-zinc-400 hover:text-zinc-200'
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
                  ? 'bg-zinc-800 text-zinc-50'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Mensal
            </button>
          </div>

          <select
            id="evolution-subject-filter"
            aria-label="Filtrar evolução por disciplina"
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="all">Todas as Disciplinas</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-400 tabular-nums">
          <span>
            Horas:{' '}
            <strong className="text-zinc-100">{formatDurationCompact(summary.seconds)}</strong>
          </span>
          <span>
            Questões:{' '}
            <strong className="text-zinc-100">{summary.metrics.total}</strong>
          </span>
          <span>
            Bruto:{' '}
            <strong className="text-emerald-400">
              {formatPercent(summary.metrics.grossPercent)}
            </strong>
          </span>
          <span>
            Líq.:{' '}
            <strong className="text-sky-400">
              {formatPercent(summary.metrics.netPercent)}
            </strong>
          </span>
        </div>
      </section>

      {/* Recharts ComposedChart */}
      <section className="rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-5">
        <div className="mb-4">
          <h2 className="text-sm font-semibold text-zinc-100">
            Evolução de Rendimento (% Bruto vs. % Líquido) e Volume de Questões
          </h2>
          <p className="mt-0.5 text-xs text-zinc-400">
            Últimos 12 {granularity === 'weekly' ? 'períodos semanais' : 'meses'} — barras discretas indicam volume de questões resolvidas.
          </p>
        </div>

        {!hasData ? (
          <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950/40 p-10 text-center text-xs text-zinc-500">
            Nenhuma sessão ou questão registrada para o recorte selecionado.
          </div>
        ) : (
          <div className="h-80 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={series} margin={{ top: 10, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid stroke="#27272a" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="period_label"
                  stroke="#71717a"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  yAxisId="left"
                  domain={[0, 100]}
                  stroke="#71717a"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v: number) => `${v}%`}
                />
                <YAxis
                  yAxisId="right"
                  orientation="right"
                  stroke="#52525b"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  allowDecimals={false}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(39, 39, 42, 0.35)' }}
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const pt = payload[0].payload as (typeof series)[number];
                    return (
                      <div className="rounded-xl border border-zinc-700 bg-zinc-950/95 px-3.5 py-2.5 text-xs shadow-xl tabular-nums">
                        <div className="font-semibold text-zinc-100">
                          {granularity === 'weekly' ? `Semana de ${pt.period_label}` : pt.period_label}
                        </div>
                        <div className="mt-1.5 space-y-1">
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-zinc-400">% Bruto</span>
                            <span className="font-semibold text-emerald-400">
                              {formatPercent(pt.gross_pct)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-zinc-400">% Líquido</span>
                            <span className="font-semibold text-sky-400">
                              {formatPercent(pt.net_pct)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-zinc-400">Questões</span>
                            <span className="text-zinc-200">
                              {pt.total_questions}{' '}
                              {pt.total_questions > 0
                                ? `(${pt.correct}C/${pt.wrong}E/${pt.blank}B)`
                                : ''}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-zinc-400">Horas estudadas</span>
                            <span className="text-zinc-200">
                              {formatDurationCompact(pt.seconds_studied)}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  }}
                />
                <Legend
                  wrapperStyle={{ fontSize: '12px', paddingTop: '10px' }}
                />
                <Bar
                  yAxisId="right"
                  dataKey="total_questions"
                  name="Volume de Questões"
                  fill="#27272a"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={28}
                />
                <Line
                  yAxisId="left"
                  type="monotone"
                  dataKey="gross_pct"
                  name="% Bruto"
                  stroke="#10b981"
                  strokeWidth={2.5}
                  dot={{ r: 3.5, fill: '#10b981', strokeWidth: 0 }}
                  activeDot={{ r: 5 }}
                  connectNulls
                />
                <Line
                  yAxisId="left"
                  type="monotone"
                  dataKey="net_pct"
                  name="% Líquido"
                  stroke="#38bdf8"
                  strokeWidth={2.5}
                  dot={{ r: 3.5, fill: '#38bdf8', strokeWidth: 0 }}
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
