import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  Database,
  Download,
  Eye,
  EyeOff,
  GitBranch,
  HardDrive,
  ListChecks,
  RefreshCw,
  Save,
  ShieldAlert,
  Upload,
  Wifi,
} from 'lucide-react';
import { getStorageStatus, requestPersistentStorage, type StorageStatus } from '../db/initStorage';
import { updateAppSettings } from '../db/repositories';
import { parseFixedIntervalsInput } from '../domain/reviewEngine';
import { downloadLocalBackupJson, importLocalBackupJson } from '../services/backup';
import {
  loadGitHubConfig,
  saveGitHubConfig,
  testGitHubConnection,
  type ConnectionTestResult,
} from '../services/githubSync';
import type { ReviewStrategy, ScoringView } from '../types/domain';
import type { GitHubSyncConfig } from '../types/sync';
import { useAppContext } from '../components/AppContext';

function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SettingsPage() {
  const {
    settings,
    syncStatus,
    dirtyCount,
    triggerSync,
    setSyncLogModalOpen,
    refreshSyncMeta,
    pushToast,
  } = useAppContext();

  // Goals & Pomodoro form
  const [weeklyGoalHours, setWeeklyGoalHours] = useState<string>(
    String((settings.weekly_hours_goal_minutes / 60).toFixed(1)),
  );
  const [pomoWork, setPomoWork] = useState<string>(String(settings.pomodoro_work_minutes));
  const [pomoBreak, setPomoBreak] = useState<string>(String(settings.pomodoro_break_minutes));
  const [defaultScoringView, setDefaultScoringView] = useState<ScoringView>(
    settings.default_scoring_view,
  );

  // Phase 2 Spaced Reviews settings form
  const [reviewStrategy, setReviewStrategy] = useState<ReviewStrategy>(settings.review_strategy);
  const [fixedIntervalsText, setFixedIntervalsText] = useState<string>(
    settings.review_fixed_intervals.join(', '),
  );
  const [adaptiveLowPct, setAdaptiveLowPct] = useState<string>(
    String(settings.review_adaptive_low_pct),
  );
  const [adaptiveHighPct, setAdaptiveHighPct] = useState<string>(
    String(settings.review_adaptive_high_pct),
  );
  const [adaptiveLowMult, setAdaptiveLowMult] = useState<string>(
    String(settings.review_adaptive_low_multiplier),
  );
  const [adaptiveHighMult, setAdaptiveHighMult] = useState<string>(
    String(settings.review_adaptive_high_multiplier),
  );
  const [reviewMinDays, setReviewMinDays] = useState<string>(String(settings.review_min_days));
  const [reviewMaxDays, setReviewMaxDays] = useState<string>(String(settings.review_max_days));
  const [reviewScoringBasis, setReviewScoringBasis] = useState<ScoringView>(
    settings.review_scoring_basis,
  );
  const [autoScheduleReviews, setAutoScheduleReviews] = useState<boolean>(
    settings.auto_schedule_reviews,
  );
  const [intervalsError, setIntervalsError] = useState<string | null>(null);

  // GitHub Sync config (localStorage only)
  const [ghConfig, setGhConfig] = useState<GitHubSyncConfig>(() => loadGitHubConfig());
  const [showPat, setShowPat] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [connResult, setConnResult] = useState<ConnectionTestResult | null>(null);

  // Backup import state
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Persistent storage info
  const [storageStatus, setStorageStatus] = useState<StorageStatus | null>(null);

  useEffect(() => {
    setWeeklyGoalHours(String(Number((settings.weekly_hours_goal_minutes / 60).toFixed(2))));
    setPomoWork(String(settings.pomodoro_work_minutes));
    setPomoBreak(String(settings.pomodoro_break_minutes));
    setDefaultScoringView(settings.default_scoring_view);

    setReviewStrategy(settings.review_strategy);
    setFixedIntervalsText(settings.review_fixed_intervals.join(', '));
    setAdaptiveLowPct(String(settings.review_adaptive_low_pct));
    setAdaptiveHighPct(String(settings.review_adaptive_high_pct));
    setAdaptiveLowMult(String(settings.review_adaptive_low_multiplier));
    setAdaptiveHighMult(String(settings.review_adaptive_high_multiplier));
    setReviewMinDays(String(settings.review_min_days));
    setReviewMaxDays(String(settings.review_max_days));
    setReviewScoringBasis(settings.review_scoring_basis);
    setAutoScheduleReviews(settings.auto_schedule_reviews);
  }, [settings]);

  useEffect(() => {
    void getStorageStatus().then(setStorageStatus);
  }, []);

  const handleSaveStudySettings = async (e: FormEvent) => {
    e.preventDefault();
    const hours = Math.max(0.5, Number(weeklyGoalHours.replace(',', '.')) || 14);
    const work = Math.max(5, Math.min(180, Math.floor(Number(pomoWork) || 50)));
    const brk = Math.max(1, Math.min(60, Math.floor(Number(pomoBreak) || 10)));

    await updateAppSettings({
      weekly_hours_goal_minutes: Math.round(hours * 60),
      pomodoro_work_minutes: work,
      pomodoro_break_minutes: brk,
      default_scoring_view: defaultScoringView,
    });
    pushToast({ tone: 'success', message: 'Preferências de estudo salvas!' });
  };

  const handleSaveReviewSettings = async (e: FormEvent) => {
    e.preventDefault();
    const parsedIntervals = parseFixedIntervalsInput(fixedIntervalsText);
    if (!parsedIntervals) {
      setIntervalsError(
        'Informe inteiros positivos em ordem estritamente crescente separados por vírgula (ex.: 1, 7, 15, 30, 60).',
      );
      return;
    }
    setIntervalsError(null);

    const lowPct = Math.max(0, Math.min(99, Number(adaptiveLowPct.replace(',', '.')) || 70));
    const highPctRaw = Math.max(1, Math.min(100, Number(adaptiveHighPct.replace(',', '.')) || 85));
    const highPct = Math.max(lowPct + 1, highPctRaw);

    const lowMult = Math.max(0.1, Math.min(1, Number(adaptiveLowMult.replace(',', '.')) || 0.5));
    const highMult = Math.max(1, Math.min(5, Number(adaptiveHighMult.replace(',', '.')) || 1.5));

    const minD = Math.max(1, Math.floor(Number(reviewMinDays) || 1));
    const maxD = Math.max(minD, Math.floor(Number(reviewMaxDays) || 90));

    await updateAppSettings({
      review_strategy: reviewStrategy,
      review_fixed_intervals: parsedIntervals,
      review_adaptive_low_pct: lowPct,
      review_adaptive_high_pct: highPct,
      review_adaptive_low_multiplier: lowMult,
      review_adaptive_high_multiplier: highMult,
      review_min_days: minD,
      review_max_days: maxD,
      review_scoring_basis: reviewScoringBasis,
      auto_schedule_reviews: autoScheduleReviews,
    });

    pushToast({ tone: 'success', message: 'Configurações de revisões espaçadas salvas!' });
  };

  const handleSaveGitHubConfig = (e: FormEvent) => {
    e.preventDefault();
    saveGitHubConfig(ghConfig);
    setConnResult(null);
    pushToast({
      tone: 'success',
      message: 'Credenciais GitHub salvas exclusivamente no localStorage deste dispositivo.',
    });
  };

  const handleTestConnection = async () => {
    saveGitHubConfig(ghConfig);
    setTestingConn(true);
    setConnResult(null);
    const result = await testGitHubConnection(ghConfig);
    setConnResult(result);
    await refreshSyncMeta();
    setTestingConn(false);
  };

  const handleExportBackup = async () => {
    const filename = await downloadLocalBackupJson();
    pushToast({ tone: 'success', message: `Backup exportado: ${filename}` });
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      if (restoreMode === 'replace') {
        const confirmed = window.confirm(
          'Substituir todos os dados locais pelos dados do arquivo de backup? Esta ação sobrescreve o IndexedDB local.',
        );
        if (!confirmed) return;
      }
      const text = await file.text();
      const summary = await importLocalBackupJson(text, restoreMode);
      pushToast({
        tone: 'success',
        message: `Backup restaurado: ${summary.subjects} disciplina(s), ${summary.topics} assunto(s), ${summary.sessions} sessão(ões), ${summary.cycles} ciclo(s), ${summary.reviews} revisão(ões).`,
      });
    } catch (error) {
      pushToast({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Erro ao importar arquivo JSON.',
      });
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleRequestPersist = async () => {
    const granted = await requestPersistentStorage();
    const updated = await getStorageStatus();
    setStorageStatus(updated);
    pushToast({
      tone: granted ? 'success' : 'info',
      message: granted
        ? 'Armazenamento persistente confirmado pelo navegador.'
        : 'O navegador mantém gerenciamento automático de armazenamento para esta origem.',
    });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">Configurações</h1>
        <p className="mt-1 text-sm text-zinc-400">
          Metas semanais, ciclos Pomodoro, motor de revisões espaçadas, sync via GitHub e backup local.
        </p>
      </div>

      {/* 1. Study Preferences */}
      <section className="rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-5">
        <h2 className="text-sm font-semibold text-zinc-100">Metas e Cronômetro</h2>
        <p className="mt-0.5 text-xs text-zinc-400">
          Sincronizadas em <code className="text-zinc-300">data/settings.json</code>.
        </p>

        <form onSubmit={handleSaveStudySettings} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label
                htmlFor="settings-weekly-goal"
                className="mb-1.5 block text-xs font-medium text-zinc-400"
              >
                Meta Semanal (horas)
              </label>
              <input
                id="settings-weekly-goal"
                type="number"
                inputMode="decimal"
                step="0.5"
                min="0.5"
                max="120"
                value={weeklyGoalHours}
                onChange={(e) => setWeeklyGoalHours(e.target.value)}
                className="font-mono-tabular w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="settings-pomo-work"
                className="mb-1.5 block text-xs font-medium text-zinc-400"
              >
                Pomodoro — Foco (min)
              </label>
              <input
                id="settings-pomo-work"
                type="number"
                inputMode="numeric"
                min="5"
                max="180"
                value={pomoWork}
                onChange={(e) => setPomoWork(e.target.value)}
                className="font-mono-tabular w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="settings-pomo-break"
                className="mb-1.5 block text-xs font-medium text-zinc-400"
              >
                Pomodoro — Pausa (min)
              </label>
              <input
                id="settings-pomo-break"
                type="number"
                inputMode="numeric"
                min="1"
                max="60"
                value={pomoBreak}
                onChange={(e) => setPomoBreak(e.target.value)}
                className="font-mono-tabular w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="settings-scoring-view"
                className="mb-1.5 block text-xs font-medium text-zinc-400"
              >
                Métrica Padrão (Dashboard)
              </label>
              <select
                id="settings-scoring-view"
                value={defaultScoringView}
                onChange={(e) => setDefaultScoringView(e.target.value as ScoringView)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="gross">% Bruto (Acertos / Total)</option>
                <option value="net">% Líquido ((C - E) / Total)</option>
              </select>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              id="btn-save-study-settings"
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
            >
              <Save className="h-3.5 w-3.5" />
              Salvar Preferências
            </button>
          </div>
        </form>
      </section>

      {/* 2. Phase 2 Spaced Reviews Configuration */}
      <section className="rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-5">
        <div className="flex items-center gap-2">
          <CalendarClock className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-zinc-100">Revisões Espaçadas (SRS)</h2>
        </div>
        <p className="mt-0.5 text-xs text-zinc-400">
          Configure a estratégia de intervalos (Fixa ou Adaptativa por desempenho individual de questões).
        </p>

        <form onSubmit={handleSaveReviewSettings} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <span className="mb-1.5 block text-xs font-medium text-zinc-400">Estratégia</span>
              <div className="grid grid-cols-2 rounded-xl border border-zinc-800 bg-zinc-950 p-0.5 text-xs">
                <button
                  id="settings-review-adaptive"
                  type="button"
                  onClick={() => setReviewStrategy('adaptive')}
                  className={`rounded-lg py-1.5 font-medium transition ${
                    reviewStrategy === 'adaptive'
                      ? 'bg-zinc-800 text-zinc-50'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Adaptativa
                </button>
                <button
                  id="settings-review-fixed"
                  type="button"
                  onClick={() => setReviewStrategy('fixed')}
                  className={`rounded-lg py-1.5 font-medium transition ${
                    reviewStrategy === 'fixed'
                      ? 'bg-zinc-800 text-zinc-50'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Fixa
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="settings-fixed-intervals"
                className="mb-1.5 block text-xs font-medium text-zinc-400"
              >
                Escada de Intervalos (dias)
              </label>
              <input
                id="settings-fixed-intervals"
                type="text"
                value={fixedIntervalsText}
                onChange={(e) => {
                  setFixedIntervalsText(e.target.value);
                  setIntervalsError(null);
                }}
                placeholder="1, 7, 15, 30, 60"
                className="font-mono-tabular w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="settings-review-basis"
                className="mb-1.5 block text-xs font-medium text-zinc-400"
              >
                Base de Cálculo da Acurácia
              </label>
              <select
                id="settings-review-basis"
                value={reviewScoringBasis}
                onChange={(e) => setReviewScoringBasis(e.target.value as ScoringView)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="gross">% Bruto</option>
                <option value="net">% Líquido</option>
              </select>
            </div>
          </div>

          {intervalsError && (
            <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {intervalsError}
            </p>
          )}

          {reviewStrategy === 'adaptive' && (
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-4 sm:grid-cols-3 lg:grid-cols-6">
              <div>
                <label
                  htmlFor="settings-low-pct"
                  className="mb-1 block text-[11px] text-zinc-400"
                >
                  Limiar Baixo (%)
                </label>
                <input
                  id="settings-low-pct"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={99}
                  value={adaptiveLowPct}
                  onChange={(e) => setAdaptiveLowPct(e.target.value)}
                  className="font-mono-tabular w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-high-pct"
                  className="mb-1 block text-[11px] text-zinc-400"
                >
                  Limiar Alto (%)
                </label>
                <input
                  id="settings-high-pct"
                  type="number"
                  inputMode="numeric"
                  min={2}
                  max={100}
                  value={adaptiveHighPct}
                  onChange={(e) => setAdaptiveHighPct(e.target.value)}
                  className="font-mono-tabular w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-low-mult"
                  className="mb-1 block text-[11px] text-zinc-400"
                >
                  Mult. Baixo (×)
                </label>
                <input
                  id="settings-low-mult"
                  type="number"
                  inputMode="decimal"
                  step="0.1"
                  min="0.1"
                  max="1"
                  value={adaptiveLowMult}
                  onChange={(e) => setAdaptiveLowMult(e.target.value)}
                  className="font-mono-tabular w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-high-mult"
                  className="mb-1 block text-[11px] text-zinc-400"
                >
                  Mult. Alto (×)
                </label>
                <input
                  id="settings-high-mult"
                  type="number"
                  inputMode="decimal"
                  step="0.1"
                  min="1"
                  max="5"
                  value={adaptiveHighMult}
                  onChange={(e) => setAdaptiveHighMult(e.target.value)}
                  className="font-mono-tabular w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-min-days"
                  className="mb-1 block text-[11px] text-zinc-400"
                >
                  Mínimo (dias)
                </label>
                <input
                  id="settings-min-days"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={365}
                  value={reviewMinDays}
                  onChange={(e) => setReviewMinDays(e.target.value)}
                  className="font-mono-tabular w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-max-days"
                  className="mb-1 block text-[11px] text-zinc-400"
                >
                  Máximo (dias)
                </label>
                <input
                  id="settings-max-days"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={365}
                  value={reviewMaxDays}
                  onChange={(e) => setReviewMaxDays(e.target.value)}
                  className="font-mono-tabular w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2.5 text-xs text-zinc-300">
              <input
                id="settings-auto-schedule-reviews"
                type="checkbox"
                checked={autoScheduleReviews}
                onChange={(e) => setAutoScheduleReviews(e.target.checked)}
                className="h-4 w-4 accent-emerald-500"
              />
              Agendar revisão espaçada automaticamente ao salvar sessões com novos assuntos
            </label>

            <button
              id="btn-save-review-settings"
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
            >
              <Save className="h-3.5 w-3.5" />
              Salvar Revisões
            </button>
          </div>
        </form>
      </section>

      {/* 3. GitHub Sync Configuration */}
      <section className="rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <GitBranch className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Sincronização via GitHub REST API (Zero Backend)
              </h2>
              <p className="mt-0.5 text-xs text-zinc-400">
                Particionamento automático em <code className="text-zinc-300">data/taxonomy.json</code>,{' '}
                <code className="text-zinc-300">data/settings.json</code>,{' '}
                <code className="text-zinc-300">data/cycles.json</code>,{' '}
                <code className="text-zinc-300">data/reviews.json</code> e{' '}
                <code className="text-zinc-300">sessions/YYYY-MM.json</code> com merge LWW e retry HTTP 409.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSyncLogModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800"
          >
            <ListChecks className="h-3.5 w-3.5" />
            Ver Logs ({dirtyCount} pendente{dirtyCount === 1 ? '' : 's'})
          </button>
        </div>

        {/* Security Notice for Fine-Grained PAT */}
        <div className="mt-4 flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div className="space-y-1 leading-relaxed">
            <p className="font-semibold text-amber-300">
              Recomendação de Segurança — Use um Fine-Grained PAT
            </p>
            <p className="text-amber-200/85">
              Crie um <strong>Fine-Grained Personal Access Token</strong> no GitHub restrito a{' '}
              <strong>um único repositório privado</strong> com permissão exclusivamente de{' '}
              <code className="rounded bg-amber-950/60 px-1 py-0.5 text-amber-200">
                Contents: Read and Write
              </code>
              . As credenciais ficam armazenadas apenas no <code className="text-amber-100">localStorage</code> deste navegador e nunca são gravadas nos arquivos JSON sincronizados.
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveGitHubConfig} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label
                htmlFor="gh-owner"
                className="mb-1.5 block text-xs font-medium text-zinc-400"
              >
                Usuário / Organização (owner)
              </label>
              <input
                id="gh-owner"
                type="text"
                autoComplete="off"
                placeholder="seu-usuario"
                value={ghConfig.owner}
                onChange={(e) => setGhConfig((c) => ({ ...c, owner: e.target.value }))}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="gh-repo"
                className="mb-1.5 block text-xs font-medium text-zinc-400"
              >
                Repositório Privado (repo)
              </label>
              <input
                id="gh-repo"
                type="text"
                autoComplete="off"
                placeholder="meus-estudos-dados"
                value={ghConfig.repo}
                onChange={(e) => setGhConfig((c) => ({ ...c, repo: e.target.value }))}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="gh-branch"
                className="mb-1.5 block text-xs font-medium text-zinc-400"
              >
                Branch
              </label>
              <input
                id="gh-branch"
                type="text"
                autoComplete="off"
                placeholder="main"
                value={ghConfig.branch}
                onChange={(e) => setGhConfig((c) => ({ ...c, branch: e.target.value }))}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="gh-pat" className="mb-1.5 block text-xs font-medium text-zinc-400">
              Fine-Grained Personal Access Token (PAT)
            </label>
            <div className="relative">
              <input
                id="gh-pat"
                type={showPat ? 'text' : 'password'}
                autoComplete="off"
                placeholder="github_pat_..."
                value={ghConfig.pat}
                onChange={(e) => setGhConfig((c) => ({ ...c, pat: e.target.value }))}
                className="font-mono-tabular w-full rounded-xl border border-zinc-800 bg-zinc-950 py-2 pr-10 pl-3 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPat((v) => !v)}
                aria-label={showPat ? 'Ocultar PAT' : 'Mostrar PAT'}
                className="absolute inset-y-0 right-0 flex items-center px-3 text-zinc-500 hover:text-zinc-200"
              >
                {showPat ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {connResult && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                connResult.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
              }`}
            >
              {connResult.ok ? (
                <div className="flex flex-wrap items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>
                    Conectado a <strong>{connResult.fullName}</strong> (
                    {connResult.isPrivate ? 'Privado' : 'PÚBLICO — recomenda-se tornar privado'} •
                    branch padrão: {connResult.defaultBranch}).
                  </span>
                </div>
              ) : (
                <span>{connResult.error}</span>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2.5">
            <button
              id="btn-test-github"
              type="button"
              disabled={testingConn}
              onClick={() => void handleTestConnection()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-50"
            >
              <Wifi className="h-3.5 w-3.5" />
              {testingConn ? 'Testando...' : 'Testar Conexão'}
            </button>

            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800 px-4 py-2 text-xs font-semibold text-zinc-100 transition hover:bg-zinc-700"
            >
              <Save className="h-3.5 w-3.5" />
              Salvar Credenciais
            </button>

            <button
              type="button"
              disabled={syncStatus === 'syncing'}
              onClick={() => {
                saveGitHubConfig(ghConfig);
                void triggerSync();
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`} />
              Sincronizar Agora
            </button>
          </div>
        </form>
      </section>

      {/* 4. Local Backup & Storage Persistence */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <section className="rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-5">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-zinc-100">Backup e Restore JSON Local</h2>
          </div>
          <p className="mt-1 text-xs text-zinc-400">
            Exporte editais, disciplinas, assuntos, sessões, ciclos, revisões e preferências (compatível com backups da Fase 1; sem tokens/PAT).
          </p>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              id="btn-export-backup"
              type="button"
              onClick={() => void handleExportBackup()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white"
            >
              <Download className="h-3.5 w-3.5" />
              Exportar Backup JSON
            </button>

            <div className="flex items-center gap-2">
              <select
                aria-label="Modo de restauração do backup"
                value={restoreMode}
                onChange={(e) => setRestoreMode(e.target.value as 'merge' | 'replace')}
                className="rounded-xl border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-200 focus:border-emerald-500 focus:outline-none"
              >
                <option value="merge">Mesclar (LWW)</option>
                <option value="replace">Substituir tudo</option>
              </select>

              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                onChange={(e) => void handleImportFile(e)}
                className="hidden"
              />
              <button
                id="btn-import-backup"
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
              >
                <Upload className="h-3.5 w-3.5" />
                Importar Backup
              </button>
            </div>
          </div>
        </section>

        <section className="rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-5">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-zinc-100">Armazenamento Local (IndexedDB)</h2>
          </div>
          <p className="mt-1 text-xs text-zinc-400">
            Persistência protegida contra limpeza automática do navegador via StorageManager API.
          </p>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5 text-xs tabular-nums">
            <div className="space-y-1">
              <div className="text-zinc-300">
                Persistência:{' '}
                <strong
                  className={storageStatus?.persisted ? 'text-emerald-400' : 'text-amber-300'}
                >
                  {storageStatus?.persisted ? 'Persistente (Ativa)' : 'Gerenciada pelo navegador'}
                </strong>
              </div>
              <div className="text-zinc-500">
                Uso estimado: {formatBytes(storageStatus?.usageBytes ?? null)} /{' '}
                {formatBytes(storageStatus?.quotaBytes ?? null)}
              </div>
            </div>
            {storageStatus?.supported && !storageStatus.persisted && (
              <button
                type="button"
                onClick={() => void handleRequestPersist()}
                className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
              >
                Solicitar Persistência
              </button>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
