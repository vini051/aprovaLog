import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  CalendarDays,
  CalendarRange,
  CheckCircle2,
  Clock,
  Flame,
  GitBranch,
  Grid2x2,
  Play,
  PlusCircle,
  Target,
  TrendingUp,
  Upload,
} from 'lucide-react';
import { db } from '../db/db';
import {
  computeDailyHoursSeries,
  computeDashboardKpis,
  computeSubjectBreakdown,
  filterActiveSessions,
  type DashboardPeriodDays,
} from '../domain/dashboard';
import {
  formatDurationCompact,
  formatHoursDecimal,
  formatPercent,
} from '../domain/metrics';
import { importLocalBackupJson } from '../services/backup';
import type { ScoringView } from '../types/domain';
import type { NavTab } from '../types/navigation';
import { useAppContext } from '../components/AppContext';
import { TopicHeatmapTab } from '../components/TopicHeatmapTab';
import { TemporalEvolutionTab } from '../components/TemporalEvolutionTab';
import { TimelineTab } from '../components/TimelineTab';

interface DashboardPageProps {
  onNavigate: (tab: NavTab) => void;
  onOpenSyncSettings: () => void;
}

type DashboardSubTab = 'overview' | 'timeline' | 'heatmap' | 'evolution';

function accuracyColorClass(pct: number | null): string {
  if (pct === null) return 'text-slate-400 dark:text-zinc-500';
  if (pct >= 80) return 'text-emerald-600 dark:text-emerald-400';
  if (pct >= 60) return 'text-amber-600 dark:text-amber-400';
  return 'text-rose-600 dark:text-rose-400';
}

export function DashboardPage({ onNavigate, onOpenSyncSettings }: DashboardPageProps) {
  const { settings, openManualSessionModal, pushToast } = useAppContext();

  const [subTab, setSubTab] = useState<DashboardSubTab>('overview');
  const [selectedExamId, setSelectedExamId] = useState<string | 'all'>('all');
  const [scoringView, setScoringView] = useState<ScoringView>(settings.default_scoring_view);
  const [periodDays, setPeriodDays] = useState<DashboardPeriodDays>(14);
  const [importingBackup, setImportingBackup] = useState(false);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setScoringView(settings.default_scoring_view);
  }, [settings.default_scoring_view]);

  const exams =
    useLiveQuery(() => db.exams.filter((e) => e.deleted_at === null).toArray(), [], []) ?? [];
  const subjectsRaw = useLiveQuery(
    () => db.subjects.filter((s) => s.deleted_at === null).toArray(),
    [],
  );
  const topics =
    useLiveQuery(() => db.topics.filter((t) => t.deleted_at === null).toArray(), [], []) ?? [];
  const examTopics =
    useLiveQuery(() => db.exam_topics.filter((et) => et.deleted_at === null).toArray(), [], []) ??
    [];
  const sessionsRaw = useLiveQuery(
    () => db.study_sessions.filter((s) => s.deleted_at === null).toArray(),
    [],
  );

  const isOverviewHydrating = subjectsRaw === undefined || sessionsRaw === undefined;
  const subjects = useMemo(() => subjectsRaw ?? [], [subjectsRaw]);
  const allSessions = useMemo(() => sessionsRaw ?? [], [sessionsRaw]);

  const activeSubjects = useMemo(
    () => subjects.filter((s) => !s.is_archived),
    [subjects],
  );
  const activeSessions = allSessions;

  const isFreshStart =
    !isOverviewHydrating && activeSubjects.length === 0 && activeSessions.length === 0;
  const isReadyForFirstSession =
    !isOverviewHydrating && activeSubjects.length > 0 && activeSessions.length === 0;

  const handleImportBackupFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportingBackup(true);
    try {
      const text = await file.text();
      const summary = await importLocalBackupJson(text, 'merge');
      pushToast({
        tone: 'success',
        message: `Backup restaurado: ${summary.subjects} disciplina(s), ${summary.topics} assunto(s), ${summary.sessions} sessão(ões).`,
      });
    } catch (error) {
      pushToast({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Erro ao importar arquivo JSON.',
      });
    } finally {
      setImportingBackup(false);
      if (backupFileInputRef.current) {
        backupFileInputRef.current.value = '';
      }
    }
  };

  const effectiveExamId = useMemo(
    () =>
      selectedExamId !== 'all' && exams.some((e) => e.id === selectedExamId)
        ? selectedExamId
        : 'all',
    [selectedExamId, exams],
  );

  const filteredSessions = useMemo(
    () => filterActiveSessions(allSessions, effectiveExamId),
    [allSessions, effectiveExamId],
  );

  const kpis = useMemo(
    () => computeDashboardKpis(filteredSessions, settings, periodDays),
    [filteredSessions, settings, periodDays],
  );

  const dailySeries = useMemo(
    () => computeDailyHoursSeries(filteredSessions, periodDays),
    [filteredSessions, periodDays],
  );

  const subjectBreakdown = useMemo(
    () => computeSubjectBreakdown(filteredSessions, subjects),
    [filteredSessions, subjects],
  );

  const consolidatedRate =
    scoringView === 'gross'
      ? kpis.periodQuestions.grossPercent
      : kpis.periodQuestions.netPercent;

  const weekGoalProgressClamped = Math.min(100, Math.max(0, kpis.weekGoalProgressPercent));

  return (
    <div className="min-w-0 space-y-6">
      {/* Header + Global Controls */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-zinc-400">
            Visão consolidada de horas líquidas, pontos fracos por tópico e evolução temporal.
          </p>
        </div>

        <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:gap-2.5">
          {/* Global Exam Filter */}
          <select
            id="dashboard-exam-filter"
            aria-label="Filtrar por edital"
            value={effectiveExamId}
            onChange={(e) => setSelectedExamId(e.target.value)}
            className="w-full min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 sm:w-auto sm:max-w-[260px]"
          >
            <option value="all">Todos os Editais</option>
            {exams.map((exam) => (
              <option key={exam.id} value={exam.id}>
                {exam.name}
                {exam.board ? ` (${exam.board})` : ''}
              </option>
            ))}
          </select>

          {/* Global Gross vs Net Metric Selector */}
          <div
            role="group"
            aria-label="Métrica de questões"
            className="grid w-full grid-cols-2 rounded-xl border border-slate-200 bg-slate-100 p-0.5 text-xs dark:border-zinc-800 dark:bg-zinc-900 sm:inline-flex sm:w-auto"
          >
            <button
              id="metric-toggle-gross"
              type="button"
              onClick={() => setScoringView('gross')}
              className={`rounded-lg px-3 py-1.5 font-medium transition ${
                scoringView === 'gross'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                  : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              % Bruto
            </button>
            <button
              id="metric-toggle-net"
              type="button"
              onClick={() => setScoringView('net')}
              className={`rounded-lg px-3 py-1.5 font-medium transition ${
                scoringView === 'net'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                  : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              % Líquido
            </button>
          </div>
        </div>
      </div>

      {/* Internal Dashboard Tabs (Fase 2) */}
      <div
        role="tablist"
        aria-label="Visualizações do Dashboard"
        className="grid w-full grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 text-xs dark:border-zinc-800 dark:bg-zinc-900 sm:inline-flex sm:w-auto sm:flex-wrap"
      >
        <button
          id="dashboard-tab-overview"
          role="tab"
          aria-selected={subTab === 'overview'}
          type="button"
          onClick={() => setSubTab('overview')}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 font-medium transition sm:px-3.5 ${
            subTab === 'overview'
              ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
              : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
          }`}
        >
          <BarChart3 className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Visão Geral</span>
        </button>
        <button
          id="dashboard-tab-timeline"
          role="tab"
          aria-selected={subTab === 'timeline'}
          type="button"
          onClick={() => setSubTab('timeline')}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 font-medium transition sm:px-3.5 ${
            subTab === 'timeline'
              ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
              : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
          }`}
        >
          <CalendarRange className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Linha do Tempo</span>
        </button>
        <button
          id="dashboard-tab-heatmap"
          role="tab"
          aria-selected={subTab === 'heatmap'}
          type="button"
          onClick={() => setSubTab('heatmap')}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 font-medium transition sm:px-3.5 ${
            subTab === 'heatmap'
              ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
              : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
          }`}
        >
          <Grid2x2 className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Mapa de Calor</span>
        </button>
        <button
          id="dashboard-tab-evolution"
          role="tab"
          aria-selected={subTab === 'evolution'}
          type="button"
          onClick={() => setSubTab('evolution')}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 font-medium transition sm:px-3.5 ${
            subTab === 'evolution'
              ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
              : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
          }`}
        >
          <TrendingUp className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Evolução</span>
        </button>
      </div>

      {/* TAB 1: VISÃO GERAL */}
      {subTab === 'overview' &&
        (isFreshStart ? (
          /* Caso A — Fresh Start (0 disciplinas ativas e 0 sessões): oculta KPIs, gráfico e tabela vazios */
          <section
            id="dashboard-fresh-start"
            aria-label="Boas-vindas ao AprovaLog"
            className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white px-6 py-10 text-center shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none sm:px-10 sm:py-12"
          >
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-emerald-200 bg-emerald-50 text-emerald-600 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400">
              <BookOpen className="h-6 w-6" />
            </div>

            <h2 className="mt-4 text-xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
              Comece a organizar seus estudos
            </h2>
            <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-slate-600 dark:text-zinc-400">
              Cadastre suas disciplinas ou importe um edital completo para acompanhar horas líquidas, rendimento em questões e revisões espaçadas. Tudo fica salvo automaticamente neste dispositivo, mesmo offline.
            </p>

            <input
              ref={backupFileInputRef}
              id="fresh-start-backup-file-input"
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleImportBackupFile(e)}
              className="hidden"
            />

            <div className="mt-6 flex flex-col items-center justify-center gap-2.5 sm:flex-row sm:flex-wrap">
              <button
                id="btn-fresh-start-taxonomy"
                type="button"
                onClick={() => onNavigate('taxonomy')}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400 sm:w-auto"
              >
                Cadastrar Editais &amp; Matérias
                <ArrowRight className="h-4 w-4" />
              </button>

              <button
                id="btn-fresh-start-import-backup"
                type="button"
                disabled={importingBackup}
                onClick={() => backupFileInputRef.current?.click()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-medium text-slate-800 transition hover:bg-slate-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800 sm:w-auto"
              >
                <Upload className="h-3.5 w-3.5" />
                {importingBackup ? 'Importando...' : 'Importar Backup (.json)'}
              </button>

              <button
                id="btn-fresh-start-github-sync"
                type="button"
                onClick={onOpenSyncSettings}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-800/80 dark:hover:text-zinc-100 sm:w-auto"
              >
                <GitBranch className="h-3.5 w-3.5" />
                Conectar GitHub Sync
              </button>
            </div>

            <p className="mx-auto mt-6 max-w-md border-t border-slate-100 pt-4 text-xs text-slate-500 dark:border-zinc-800/80 dark:text-zinc-500">
              O uso básico funciona 100% sem conta e sem GitHub — você pode exportar ou restaurar backups manuais em <code className="font-mono-tabular">.json</code> quando quiser.
            </p>
          </section>
        ) : (
          <>
            {/* Caso B — Estrutura criada, ainda sem sessões registradas */}
            {isReadyForFirstSession && (
              <section
                id="dashboard-next-step"
                aria-label="Próximo passo"
                className="rounded-2xl border border-emerald-200/80 bg-emerald-50/50 p-4 dark:border-emerald-500/25 dark:bg-emerald-500/5 sm:p-5"
              >
                <div className="flex flex-col gap-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                      Suas matérias estão prontas — registre sua primeira sessão
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400">
                      Inicie o cronômetro para estudar agora ou lance uma sessão anterior manualmente.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      id="btn-next-step-timer"
                      type="button"
                      onClick={() => onNavigate('study')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                    >
                      <Play className="h-3.5 w-3.5" />
                      Iniciar Cronômetro
                    </button>
                    <button
                      id="btn-next-step-manual"
                      type="button"
                      onClick={() => openManualSessionModal()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <PlusCircle className="h-3.5 w-3.5" />
                      + Lançar Sessão
                    </button>
                  </div>
                </div>
              </section>
            )}

            {/* KPI Cards */}
            <section
            aria-label="Indicadores principais"
            className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-5"
          >
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none">
              <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-zinc-400">
                <span>Hoje</span>
                <Clock className="h-4 w-4 text-slate-400 dark:text-zinc-500" />
              </div>
              <div className="mt-2.5 text-2xl font-semibold tracking-tight text-slate-900 tabular-nums dark:text-zinc-50">
                {formatDurationCompact(kpis.todaySeconds)}
              </div>
              <div className="mt-1.5 text-xs text-slate-500 tabular-nums dark:text-zinc-500">
                {formatHoursDecimal(kpis.todaySeconds)} líquidas
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none">
              <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-zinc-400">
                <span>Esta Semana</span>
                <Target className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div className="mt-2.5 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-semibold tracking-tight text-slate-900 tabular-nums dark:text-zinc-50">
                  {formatDurationCompact(kpis.weekSeconds)}
                </span>
                <span className="text-xs font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                  {Math.round(kpis.weekGoalProgressPercent)}%
                </span>
              </div>
              <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-zinc-800">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                  style={{ width: `${weekGoalProgressClamped}%` }}
                />
              </div>
              <div className="mt-1.5 text-[11px] text-slate-500 tabular-nums dark:text-zinc-500">
                Meta: {formatDurationCompact(kpis.weekGoalMinutes * 60)}/sem
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none">
              <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-zinc-400">
                <span>Este Mês</span>
                <CalendarDays className="h-4 w-4 text-slate-400 dark:text-zinc-500" />
              </div>
              <div className="mt-2.5 text-2xl font-semibold tracking-tight text-slate-900 tabular-nums dark:text-zinc-50">
                {formatDurationCompact(kpis.monthSeconds)}
              </div>
              <div className="mt-1.5 text-xs text-slate-500 tabular-nums dark:text-zinc-500">
                {formatHoursDecimal(kpis.monthSeconds)} acumuladas
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none">
              <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-zinc-400">
                <span>Constância</span>
                <Flame
                  className={`h-4 w-4 ${
                    kpis.streak.currentStreak > 0
                      ? 'text-amber-500 dark:text-amber-400'
                      : 'text-slate-300 dark:text-zinc-600'
                  }`}
                />
              </div>
              <div className="mt-2.5 flex items-baseline gap-1.5">
                <span className="text-2xl font-semibold tracking-tight text-slate-900 tabular-nums dark:text-zinc-50">
                  {kpis.streak.currentStreak}
                </span>
                <span className="text-xs font-medium text-slate-500 dark:text-zinc-400">
                  {kpis.streak.currentStreak === 1 ? 'dia' : 'dias'}
                </span>
              </div>
              <div className="mt-1.5 text-xs text-slate-500 tabular-nums dark:text-zinc-500">
                Recorde: {kpis.streak.longestStreak}d •{' '}
                {kpis.streak.studiedToday ? 'Estudou hoje' : 'Pendente hoje'}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none sm:col-span-2 xl:col-span-1">
              <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-zinc-400">
                <span>Questões ({periodDays}d)</span>
                <CheckCircle2 className="h-4 w-4 text-sky-600 dark:text-sky-400" />
              </div>
              <div className="mt-2.5 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-semibold tracking-tight text-slate-900 tabular-nums dark:text-zinc-50">
                  {kpis.periodQuestions.total}
                </span>
                <span
                  className={`text-sm font-semibold tabular-nums ${accuracyColorClass(consolidatedRate)}`}
                >
                  {formatPercent(consolidatedRate)}
                </span>
              </div>
              <div className="mt-1.5 text-xs text-slate-500 tabular-nums dark:text-zinc-500">
                {kpis.periodQuestions.total > 0
                  ? `${kpis.periodQuestions.correct}C / ${kpis.periodQuestions.wrong}E / ${kpis.periodQuestions.blank}B (${
                      scoringView === 'gross' ? 'Bruto' : 'Líq.'
                    })`
                  : 'Sem questões no período'}
              </div>
            </div>
          </section>

          {/* Daily Net Hours Bar Chart */}
          <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none sm:p-5">
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  Horas Líquidas por Dia
                </h2>
                <p className="mt-0.5 text-xs text-slate-600 tabular-nums dark:text-zinc-400">
                  Total nos últimos {periodDays} dias: {formatDurationCompact(kpis.periodSeconds)} ({kpis.periodSessionsCount}{' '}
                  {kpis.periodSessionsCount === 1 ? 'sessão' : 'sessões'})
                </p>
              </div>
              <div className="inline-flex shrink-0 rounded-xl border border-slate-200 bg-slate-100 p-0.5 text-xs dark:border-zinc-800 dark:bg-zinc-950">
                {([7, 14, 30] as const).map((days) => (
                  <button
                    key={days}
                    type="button"
                    onClick={() => setPeriodDays(days)}
                    className={`tabular-nums rounded-lg px-2.5 py-1 font-medium transition ${
                      periodDays === days
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                        : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                    }`}
                  >
                    {days}d
                  </button>
                ))}
              </div>
            </div>

            <div className="h-64 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dailySeries} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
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
                    interval={periodDays === 30 ? 3 : periodDays === 14 ? 1 : 0}
                  />
                  <YAxis
                    stroke="var(--chart-axis)"
                    fontSize={11}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v: number) => `${v}h`}
                  />
                  <Tooltip
                    cursor={{ fill: 'var(--chart-cursor)' }}
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const point = payload[0].payload as (typeof dailySeries)[number];
                      return (
                        <div className="chart-tooltip-box rounded-xl border px-3 py-2 text-xs shadow-xl tabular-nums">
                          <div className="font-semibold text-slate-900 dark:text-zinc-100">
                            {point.weekday}, {point.label}
                          </div>
                          <div className="mt-1 font-medium text-emerald-600 dark:text-emerald-400">
                            {formatDurationCompact(point.seconds)} ({point.hours.toFixed(2).replace('.', ',')}h)
                          </div>
                          <div className="text-slate-500 dark:text-zinc-400">
                            {point.sessionsCount}{' '}
                            {point.sessionsCount === 1 ? 'sessão' : 'sessões'}
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar dataKey="hours" radius={[6, 6, 0, 0]} maxBarSize={36}>
                    {dailySeries.map((entry) => (
                      <Cell
                        key={entry.dateKey}
                        fill={
                          entry.seconds > 0
                            ? 'var(--chart-line-gross)'
                            : 'var(--chart-bar-empty)'
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          {/* Performance & Hours by Subject */}
          <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none sm:p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  Desempenho e Horas por Disciplina
                </h2>
                <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400">
                  Tempo acumulado, volume de questões e taxas comparativas (% Bruto vs. % Líquido).
                </p>
              </div>
              <span className="shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
                Destaque: {scoringView === 'gross' ? '% Bruto' : '% Líquido'}
              </span>
            </div>

            {subjectBreakdown.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-sm text-slate-500 dark:border-zinc-800 dark:bg-zinc-950/40 dark:text-zinc-500">
                Nenhuma sessão registrada para este filtro ainda.
              </div>
            ) : (
              <div className="min-w-0 space-y-6">
                <div
                  className="w-full min-w-0"
                  style={{ height: `${Math.max(150, subjectBreakdown.length * 42 + 24)}px` }}
                >
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={subjectBreakdown}
                      layout="vertical"
                      margin={{ top: 4, right: 16, left: 4, bottom: 4 }}
                    >
                      <CartesianGrid
                        stroke="var(--chart-grid)"
                        strokeDasharray="3 3"
                        horizontal={false}
                      />
                      <XAxis
                        type="number"
                        stroke="var(--chart-axis)"
                        fontSize={11}
                        tickLine={false}
                        axisLine={false}
                        tickFormatter={(v: number) => `${v}h`}
                      />
                      <YAxis
                        type="category"
                        dataKey="name"
                        stroke="var(--chart-axis-strong)"
                        fontSize={11}
                        width={110}
                        tickLine={false}
                        axisLine={false}
                        tickFormatter={(value: string) =>
                          value.length > 15 ? `${value.slice(0, 14)}…` : value
                        }
                      />
                      <Tooltip
                        cursor={{ fill: 'var(--chart-cursor)' }}
                        content={({ active, payload }) => {
                          if (!active || !payload || payload.length === 0) return null;
                          const row = payload[0].payload as (typeof subjectBreakdown)[number];
                          return (
                            <div className="chart-tooltip-box rounded-xl border px-3 py-2 text-xs shadow-xl tabular-nums">
                              <div className="font-semibold text-slate-900 dark:text-zinc-100">
                                {row.name}
                              </div>
                              <div className="mt-1 text-slate-700 dark:text-zinc-300">
                                Tempo: <strong>{formatDurationCompact(row.totalSeconds)}</strong>
                              </div>
                              {row.questions.total > 0 && (
                                <div className="mt-0.5 text-slate-500 dark:text-zinc-400">
                                  Questões: {row.questions.total} • Bruto:{' '}
                                  {formatPercent(row.questions.grossPercent)} | Líq.:{' '}
                                  {formatPercent(row.questions.netPercent)}
                                </div>
                              )}
                            </div>
                          );
                        }}
                      />
                      <Bar dataKey="hours" radius={[0, 6, 6, 0]} barSize={20}>
                        {subjectBreakdown.map((row) => (
                          <Cell key={row.subjectId} fill={row.colorHex} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                <div className="w-full max-w-full overflow-x-auto rounded-xl border border-slate-200 dark:border-zinc-800/80">
                  <table className="w-full min-w-[600px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold tracking-wider text-slate-500 uppercase dark:border-zinc-800 dark:bg-zinc-950/80 dark:text-zinc-400">
                        <th className="px-4 py-3">Disciplina</th>
                        <th className="px-4 py-3 text-right">Tempo</th>
                        <th className="px-4 py-3 text-right">Sessões</th>
                        <th className="px-4 py-3 text-right">Questões</th>
                        <th
                          className={`px-4 py-3 text-right ${
                            scoringView === 'gross' ? 'text-slate-900 dark:text-zinc-100' : ''
                          }`}
                        >
                          % Bruto
                        </th>
                        <th
                          className={`px-4 py-3 text-right ${
                            scoringView === 'net' ? 'text-slate-900 dark:text-zinc-100' : ''
                          }`}
                        >
                          % Líquido
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/80 bg-white dark:divide-zinc-800/70 dark:bg-zinc-950/30">
                      {subjectBreakdown.map((row) => (
                        <tr
                          key={row.subjectId}
                          className="transition hover:bg-slate-50 dark:hover:bg-zinc-900/60"
                        >
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <span
                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: row.colorHex }}
                              />
                              <span className="font-medium text-slate-900 dark:text-zinc-100">
                                {row.name}
                              </span>
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-zinc-800 dark:text-zinc-400">
                                {row.shortName}
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right font-medium text-slate-800 tabular-nums dark:text-zinc-200">
                            {formatDurationCompact(row.totalSeconds)}
                          </td>
                          <td className="px-4 py-3 text-right text-slate-600 tabular-nums dark:text-zinc-400">
                            {row.sessionsCount}
                          </td>
                          <td className="px-4 py-3 text-right text-slate-700 tabular-nums dark:text-zinc-300">
                            {row.questions.total > 0 ? (
                              <span>
                                {row.questions.total}{' '}
                                <span className="text-slate-500 dark:text-zinc-500">
                                  ({row.questions.correct}C/{row.questions.wrong}E/{row.questions.blank}B)
                                </span>
                              </span>
                            ) : (
                              <span className="text-slate-400 dark:text-zinc-600">—</span>
                            )}
                          </td>
                          <td
                            className={`px-4 py-3 text-right tabular-nums ${
                              scoringView === 'gross'
                                ? `font-semibold ${accuracyColorClass(row.questions.grossPercent)}`
                                : 'text-slate-500 dark:text-zinc-400'
                            }`}
                          >
                            {formatPercent(row.questions.grossPercent)}
                          </td>
                          <td
                            className={`px-4 py-3 text-right tabular-nums ${
                              scoringView === 'net'
                                ? `font-semibold ${accuracyColorClass(row.questions.netPercent)}`
                                : 'text-slate-500 dark:text-zinc-400'
                            }`}
                          >
                            {formatPercent(row.questions.netPercent)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>
          </>
        ))}

      {/* TAB 2: LINHA DO TEMPO (Jornada de Longo Prazo) */}
      {subTab === 'timeline' && (
        <TimelineTab
          selectedExamId={effectiveExamId}
          subjects={subjects}
          topics={topics}
          sessions={allSessions}
        />
      )}

      {/* TAB 3: MAPA DE CALOR (Phase 2) */}
      {subTab === 'heatmap' && (
        <TopicHeatmapTab
          selectedExamId={effectiveExamId}
          scoringView={scoringView}
          subjects={subjects}
          topics={topics}
          examTopics={examTopics}
          sessions={allSessions}
          onNavigate={onNavigate}
        />
      )}

      {/* TAB 3: EVOLUÇÃO TEMPORAL (Phase 2) */}
      {subTab === 'evolution' && (
        <TemporalEvolutionTab
          selectedExamId={effectiveExamId}
          subjects={subjects}
          sessions={allSessions}
        />
      )}
    </div>
  );
}
