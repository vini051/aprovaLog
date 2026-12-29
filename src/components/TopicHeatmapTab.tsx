import { useMemo, useState, type ReactNode } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Info,
  Play,
} from 'lucide-react';
import {
  computeTopicHeatmap,
  type HeatmapSortBy,
  type HeatmapTopicNode,
} from '../domain/analyticsEngine';
import { formatDurationCompact, formatPercent } from '../domain/metrics';
import type { ExamTopic, ScoringView, StudySession, Subject, Topic } from '../types/domain';
import type { NavTab } from '../types/navigation';
import { useAppContext } from './AppContext';

interface TopicHeatmapTabProps {
  selectedExamId: string | 'all';
  scoringView: ScoringView;
  subjects: readonly Subject[];
  topics: readonly Topic[];
  examTopics: readonly ExamTopic[];
  sessions: readonly StudySession[];
  onNavigate: (tab: NavTab) => void;
}

function heatCellClass(pct: number | null): string {
  if (pct === null) return 'heat-cell-empty';
  if (pct < 60) return 'heat-cell-low';
  if (pct < 75) return 'heat-cell-mid';
  if (pct < 85) return 'heat-cell-good';
  return 'heat-cell-high';
}

export function TopicHeatmapTab({
  selectedExamId,
  scoringView,
  subjects,
  topics,
  examTopics,
  sessions,
  onNavigate,
}: TopicHeatmapTabProps) {
  const { prepareStudyTimerPreset } = useAppContext();

  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [minQuestions, setMinQuestions] = useState<number>(0);
  const [sortBy, setSortBy] = useState<HeatmapSortBy>('worst_accuracy');
  const [collapsedNodes, setCollapsedNodes] = useState<Record<string, boolean>>({});
  const [collapsedSubjects, setCollapsedSubjects] = useState<Record<string, boolean>>({});

  const effectiveSubjectFilter = useMemo(
    () =>
      subjectFilter !== 'all' && subjects.some((s) => s.id === subjectFilter)
        ? subjectFilter
        : 'all',
    [subjectFilter, subjects],
  );

  const groups = useMemo(
    () =>
      computeTopicHeatmap(subjects, topics, examTopics, sessions, {
        examId: selectedExamId,
        subjectId: effectiveSubjectFilter,
        minQuestions,
        sortBy,
        scoringView,
      }),
    [subjects, topics, examTopics, sessions, selectedExamId, effectiveSubjectFilter, minQuestions, sortBy, scoringView],
  );

  const handleStudyTopic = async (topic: Topic) => {
    await prepareStudyTimerPreset({
      examId: selectedExamId !== 'all' ? selectedExamId : undefined,
      subjectId: topic.subject_id,
      topicIds: [topic.id],
      targetReviewId: null,
    });
    onNavigate('study');
  };

  const renderTopicRows = (nodes: readonly HeatmapTopicNode[]): ReactNode[] =>
    nodes.flatMap((node) => {
      const hasChildren = node.children.length > 0;
      const isCollapsed = Boolean(collapsedNodes[node.topic.id]);
      const activeRate =
        scoringView === 'gross'
          ? node.rolledUpMetrics.grossPercent
          : node.rolledUpMetrics.netPercent;

      const row = (
        <tr
          key={node.topic.id}
          className="border-t border-slate-200/80 transition hover:bg-slate-50 dark:border-zinc-800/60 dark:hover:bg-zinc-900/70"
        >
          {/* Topic name + hierarchy */}
          <td className="px-4 py-2.5">
            <div
              className="flex items-center gap-1.5"
              style={{ paddingLeft: `${node.depth * 18}px` }}
            >
              {hasChildren ? (
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedNodes((prev) => ({
                      ...prev,
                      [node.topic.id]: !prev[node.topic.id],
                    }))
                  }
                  aria-label={isCollapsed ? 'Expandir subassuntos' : 'Recolher subassuntos'}
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-800 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                >
                  {isCollapsed ? (
                    <ChevronRight className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </button>
              ) : (
                <span className="inline-block w-4 shrink-0 text-center text-slate-300 dark:text-zinc-700">
                  •
                </span>
              )}

              {node.syllabusCode && (
                <span className="font-mono-tabular shrink-0 rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:bg-zinc-800 dark:text-sky-300">
                  {node.syllabusCode}
                </span>
              )}

              <span className="break-words font-medium text-slate-800 dark:text-zinc-200">
                {node.topic.name}
              </span>

              {selectedExamId !== 'all' && node.isLinkedToExam && (
                <div className="flex shrink-0 items-center gap-1">
                  {node.weight !== null && node.weight !== 1 && (
                    <span className="font-mono-tabular rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-zinc-800/80 dark:text-zinc-400">
                      P{node.weight}
                    </span>
                  )}
                  {node.theoryCompleted && (
                    <span
                      title="Teoria concluída no edital"
                      className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                    >
                      <CheckCircle2 className="h-2.5 w-2.5" />
                      Teoria
                    </span>
                  )}
                  {node.isPending && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-zinc-800 dark:text-zinc-400">
                      Pendente
                    </span>
                  )}
                </div>
              )}
            </div>
          </td>

          {/* Time */}
          <td className="px-3 py-2.5 text-right font-mono-tabular text-slate-700 dark:text-zinc-300">
            {node.rolledUpSeconds > 0 ? formatDurationCompact(node.rolledUpSeconds) : '—'}
          </td>

          {/* Questions */}
          <td className="px-3 py-2.5 text-right font-mono-tabular text-slate-700 dark:text-zinc-300">
            {node.rolledUpMetrics.total > 0 ? (
              <span>
                {node.rolledUpMetrics.total}{' '}
                <span className="text-slate-500 dark:text-zinc-500">
                  ({node.rolledUpMetrics.correct}/{node.rolledUpMetrics.wrong}/{node.rolledUpMetrics.blank})
                </span>
              </span>
            ) : (
              <span className="text-slate-400 dark:text-zinc-600">—</span>
            )}
          </td>

          {/* Accuracy Heatmap Cell (CSS Custom Properties) */}
          <td className="px-3 py-2.5 text-right">
            <span
              className={`inline-block min-w-[64px] rounded-lg border px-2 py-1 text-center font-mono-tabular text-[11px] font-semibold ${heatCellClass(
                activeRate,
              )}`}
            >
              {formatPercent(activeRate)}
            </span>
          </td>

          {/* Days Since Last Study */}
          <td className="px-3 py-2.5 text-right font-mono-tabular text-slate-600 dark:text-zinc-400">
            {node.daysSinceLastStudy === null
              ? 'Nunca'
              : node.daysSinceLastStudy === 0
                ? 'Hoje'
                : `${node.daysSinceLastStudy}d`}
          </td>

          {/* Quick Study Button */}
          <td className="px-3 py-2.5 text-right">
            <button
              type="button"
              onClick={() => void handleStudyTopic(node.topic)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:border-emerald-400 hover:text-emerald-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-emerald-500/40 dark:hover:text-emerald-300"
            >
              <Play className="h-3 w-3" />
              Estudar
            </button>
          </td>
        </tr>
      );

      if (hasChildren && !isCollapsed) {
        return [row, ...renderTopicRows(node.children)];
      }
      return [row];
    });

  return (
    <div className="min-w-0 space-y-4">
      {/* Filter Controls & Color Legend */}
      <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="min-w-0">
            <label
              htmlFor="heatmap-subject"
              className="mb-1 block text-[11px] text-slate-500 dark:text-zinc-500"
            >
              Disciplina
            </label>
            <select
              id="heatmap-subject"
              value={effectiveSubjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              className="w-full min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
            >
              <option value="all">Todas as Disciplinas</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label
              htmlFor="heatmap-min-q"
              className="mb-1 block text-[11px] text-slate-500 dark:text-zinc-500"
            >
              Mínimo de Questões
            </label>
            <select
              id="heatmap-min-q"
              value={minQuestions}
              onChange={(e) => setMinQuestions(Number(e.target.value))}
              className="w-full min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
            >
              <option value={0}>Todos os tópicos</option>
              <option value={5}>≥ 5 questões</option>
              <option value={10}>≥ 10 questões</option>
              <option value={20}>≥ 20 questões</option>
            </select>
          </div>

          <div className="min-w-0">
            <label
              htmlFor="heatmap-sort"
              className="mb-1 block text-[11px] text-slate-500 dark:text-zinc-500"
            >
              Ordenar por
            </label>
            <select
              id="heatmap-sort"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as HeatmapSortBy)}
              className="w-full min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
            >
              <option value="worst_accuracy">Pior rendimento primeiro</option>
              <option value="longest_unstudied">Mais tempo sem estudar</option>
              <option value="syllabus_order">Ordem do edital</option>
            </select>
          </div>
        </div>

        {/* Color Legend (CSS Custom Properties) */}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3 text-[11px] text-slate-600 dark:border-zinc-800/80 dark:text-zinc-400">
          <span className="font-medium text-slate-500 dark:text-zinc-500">
            Legenda ({scoringView === 'gross' ? '% Bruto' : '% Líquido'}):
          </span>
          <span className="heat-cell-low rounded border px-2 py-0.5 font-medium tabular-nums">
            &lt; 60% Crítico
          </span>
          <span className="heat-cell-mid rounded border px-2 py-0.5 font-medium tabular-nums">
            60–74,9% Atenção
          </span>
          <span className="heat-cell-good rounded border px-2 py-0.5 font-medium tabular-nums">
            75–84,9% Bom
          </span>
          <span className="heat-cell-high rounded border px-2 py-0.5 font-medium tabular-nums">
            ≥ 85% Dominado
          </span>
          <span className="heat-cell-empty rounded border px-2 py-0.5 font-medium">
            Sem questões
          </span>
        </div>
      </section>

      {/* Subject Groups */}
      {groups.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-10 text-center text-xs text-slate-500 dark:border-zinc-800 dark:bg-zinc-900/30 dark:text-zinc-500">
          Nenhum assunto encontrado para os filtros selecionados.
        </div>
      ) : (
        <div className="min-w-0 space-y-4">
          {groups.map((group) => {
            const isSubjCollapsed = Boolean(collapsedSubjects[group.subject.id]);
            const subjRate =
              scoringView === 'gross'
                ? group.byTopicMetrics.grossPercent
                : group.byTopicMetrics.netPercent;

            return (
              <section
                key={group.subject.id}
                className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none"
              >
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedSubjects((prev) => ({
                      ...prev,
                      [group.subject.id]: !prev[group.subject.id],
                    }))
                  }
                  className="flex w-full min-w-0 flex-wrap items-center justify-between gap-3 px-4 py-3.5 text-left transition hover:bg-slate-50 dark:hover:bg-zinc-900"
                >
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    {isSubjCollapsed ? (
                      <ChevronRight className="h-4 w-4 shrink-0 text-slate-400 dark:text-zinc-500" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-slate-400 dark:text-zinc-500" />
                    )}
                    <span
                      className="h-3 w-3 shrink-0 rounded-full"
                      style={{ backgroundColor: group.subject.color_hex }}
                    />
                    <span className="min-w-0 break-words text-sm font-semibold text-slate-900 dark:text-zinc-100">
                      {group.subject.name}
                    </span>
                    {selectedExamId !== 'all' && group.examCoverage.linkedCount > 0 && (
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono-tabular text-[11px] text-slate-600 dark:bg-zinc-800 dark:text-zinc-400">
                        Cobertura: {group.examCoverage.studiedCount}/{group.examCoverage.linkedCount} • Teoria:{' '}
                        {group.examCoverage.theoryCompletedCount}/{group.examCoverage.linkedCount}
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-3 text-xs tabular-nums">
                    <span className="text-slate-600 dark:text-zinc-400">
                      {formatDurationCompact(group.totalSeconds)}
                    </span>
                    <span
                      className={`rounded-lg border px-2 py-0.5 font-mono-tabular font-semibold ${heatCellClass(
                        subjRate,
                      )}`}
                    >
                      {formatPercent(subjRate)}
                    </span>
                  </div>
                </button>

                {!isSubjCollapsed && (
                  <>
                    {/* Discreet aggregate-only statistical integrity notice */}
                    {group.aggregateOnlyQuestions > 0 && (
                      <div className="flex items-center gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2 text-[11px] text-slate-600 tabular-nums dark:border-zinc-800/80 dark:bg-zinc-950/70 dark:text-zinc-400">
                        <Info className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                        <span>
                          <strong className="text-slate-900 dark:text-zinc-200">
                            {group.aggregateOnlyQuestions}
                          </strong>{' '}
                          {group.aggregateOnlyQuestions === 1
                            ? 'questão lançada'
                            : 'questões lançadas'}{' '}
                          apenas no total da disciplina (modo agregado) — não rateadas entre tópicos individuais.
                        </span>
                      </div>
                    )}

                    {group.nodes.length === 0 ? (
                      <div className="border-t border-slate-200 px-4 py-5 text-center text-xs text-slate-500 dark:border-zinc-800/80 dark:text-zinc-500">
                        Nenhum tópico atende ao filtro mínimo de questões nesta disciplina.
                      </div>
                    ) : (
                      <div className="w-full max-w-full overflow-x-auto border-t border-slate-200 dark:border-zinc-800/80">
                        <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                          <thead>
                            <tr className="bg-slate-50 text-[10px] font-semibold tracking-wider text-slate-500 uppercase dark:bg-zinc-950/80 dark:text-zinc-500">
                              <th className="px-4 py-2.5">Assunto / Subassunto</th>
                              <th className="px-3 py-2.5 text-right">Tempo</th>
                              <th className="px-3 py-2.5 text-right">Questões (C/E/B)</th>
                              <th className="px-3 py-2.5 text-right">
                                {scoringView === 'gross' ? '% Bruto' : '% Líquido'}
                              </th>
                              <th className="px-3 py-2.5 text-right">Sem Estudar</th>
                              <th className="px-3 py-2.5 text-right">Ação</th>
                            </tr>
                          </thead>
                          <tbody className="bg-white dark:bg-zinc-950/30">
                            {renderTopicRows(group.nodes)}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
