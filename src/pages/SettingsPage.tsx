import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  ClipboardCopy,
  ClipboardPaste,
  Database,
  Download,
  Eye,
  EyeOff,
  GitBranch,
  HardDrive,
  KeyRound,
  ListChecks,
  Lock,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import { getStorageStatus, requestPersistentStorage, type StorageStatus } from '../db/initStorage';
import { updateAppSettings } from '../db/repositories';
import { parseFixedIntervalsInput } from '../domain/reviewEngine';
import { downloadLocalBackupJson, importLocalBackupJson } from '../services/backup';
import {
  isGitHubConfigured,
  testGitHubConnection,
  type ConnectionTestResult,
} from '../services/githubSync';
import {
  decodeSyncSetupBundle,
  encodeSyncSetupBundle,
  maskPatForDisplay,
} from '../services/syncSetupBundle';
import type { ThemePreference } from '../services/theme';
import type { ReviewStrategy, ScoringView } from '../types/domain';
import type { GitHubSyncConfig } from '../types/sync';
import { useAppContext } from '../components/AppContext';
import { ModalBackdrop } from '../components/ModalBackdrop';

function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function parseFiniteNumber(raw: string, fallback: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed.replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : fallback;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', 'true');
    el.style.position = 'fixed';
    el.style.left = '-9999px';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    el.remove();
    return ok;
  } catch {
    return false;
  }
}

const THEME_OPTIONS: Array<{
  id: ThemePreference;
  label: string;
  description: string;
  icon: typeof Moon;
}> = [
  {
    id: 'dark',
    label: 'Escuro',
    description: 'Alto contraste em grafite/zinco para sessões longas',
    icon: Moon,
  },
  {
    id: 'light',
    label: 'Claro',
    description: 'Fundo slate suave com cartões brancos de leitura nítida',
    icon: Sun,
  },
  {
    id: 'system',
    label: 'Automático (Sistema)',
    description: 'Acompanha automaticamente a preferência do sistema',
    icon: Monitor,
  },
];

interface SettingsPageProps {
  focusSection?: { section: 'github-sync'; nonce: number } | null;
  onClearFocusSection?: () => void;
}

export function SettingsPage({ focusSection, onClearFocusSection }: SettingsPageProps) {
  const {
    settings,
    themePreference,
    setThemePreference,
    githubConfig,
    updateGitHubCredentials,
    autoSyncEnabled,
    setAutoSyncEnabled,
    syncStatus,
    dirtyCount,
    triggerSync,
    setSyncLogModalOpen,
    refreshSyncMeta,
    pushToast,
  } = useAppContext();

  useEffect(() => {
    if (!focusSection || focusSection.section !== 'github-sync') return;
    const rafId = requestAnimationFrame(() => {
      const sectionEl = document.getElementById('settings-github-sync-section');
      sectionEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const ownerInput = document.getElementById('gh-owner') as HTMLInputElement | null;
      if (ownerInput && !ownerInput.value.trim()) {
        ownerInput.focus({ preventScroll: true });
      }
      onClearFocusSection?.();
    });
    return () => cancelAnimationFrame(rafId);
  }, [focusSection, onClearFocusSection]);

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

  // GitHub Sync config (localStorage + Dexie local_kv only — never wrapped in <form>, never type="password")
  const [ghDraft, setGhDraft] = useState<GitHubSyncConfig>(() => ({ ...githubConfig }));
  const [isEditingPat, setIsEditingPat] = useState<boolean>(() => !githubConfig.pat.trim());
  const [showPat, setShowPat] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [connResult, setConnResult] = useState<ConnectionTestResult | null>(null);
  const [copySecurityWarningVisible, setCopySecurityWarningVisible] = useState(false);

  // One-tap Onboarding ("Pacote de Conexão") import modal
  const [importBundleModalOpen, setImportBundleModalOpen] = useState(false);
  const [importBundleText, setImportBundleText] = useState('');
  const [importBundleError, setImportBundleError] = useState<string | null>(null);
  const [importingBundle, setImportingBundle] = useState(false);

  // Backup import state
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Persistent storage info
  const [storageStatus, setStorageStatus] = useState<StorageStatus | null>(null);

  // Keep draft synced when Dexie local_kv hydrates credentials on mount
  useEffect(() => {
    setGhDraft({ ...githubConfig });
    setIsEditingPat(!githubConfig.pat.trim());
  }, [githubConfig]);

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

  const savedConfigured = isGitHubConfigured(githubConfig);
  const hasSavedPat = Boolean(githubConfig.pat.trim());

  const buildEffectiveDraft = (): GitHubSyncConfig => ({
    owner: ghDraft.owner.trim(),
    repo: ghDraft.repo.trim(),
    branch: ghDraft.branch.trim() || 'main',
    pat: isEditingPat ? ghDraft.pat.trim() : githubConfig.pat.trim(),
  });

  const handleSaveStudySettings = async (e: FormEvent) => {
    e.preventDefault();
    const hours = Math.max(0.5, parseFiniteNumber(weeklyGoalHours, 14));
    const work = Math.max(5, Math.min(180, Math.floor(parseFiniteNumber(pomoWork, 50))));
    const brk = Math.max(1, Math.min(60, Math.floor(parseFiniteNumber(pomoBreak, 10))));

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

    const lowPct = Math.max(0, Math.min(99, parseFiniteNumber(adaptiveLowPct, 70)));
    const highPctRaw = Math.max(1, Math.min(100, parseFiniteNumber(adaptiveHighPct, 85)));
    const highPct = Math.max(lowPct + 1, highPctRaw);

    const lowMult = Math.max(0.1, Math.min(1, parseFiniteNumber(adaptiveLowMult, 0.5)));
    const highMult = Math.max(1, Math.min(5, parseFiniteNumber(adaptiveHighMult, 1.5)));

    const minD = Math.max(1, Math.floor(parseFiniteNumber(reviewMinDays, 1)));
    const maxD = Math.max(minD, Math.floor(parseFiniteNumber(reviewMaxDays, 90)));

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

  const handleSaveGitHubConfig = async () => {
    const effective = buildEffectiveDraft();
    const saved = await updateGitHubCredentials(effective);
    setConnResult(null);
    setShowPat(false);
    setIsEditingPat(!saved.pat.trim());
    pushToast({
      tone: 'success',
      message: 'Credenciais GitHub salvas localmente neste dispositivo (localStorage + IndexedDB).',
    });
  };

  const handleTestConnection = async () => {
    const effective = buildEffectiveDraft();
    const saved = await updateGitHubCredentials(effective);
    setShowPat(false);
    setIsEditingPat(!saved.pat.trim());
    setTestingConn(true);
    setConnResult(null);
    const result = await testGitHubConnection(saved);
    setConnResult(result);
    await refreshSyncMeta();
    setTestingConn(false);
  };

  const handleSyncNowFromCard = async () => {
    const effective = buildEffectiveDraft();
    const saved = await updateGitHubCredentials(effective);
    setShowPat(false);
    setIsEditingPat(!saved.pat.trim());
    await triggerSync({ configOverride: saved });
  };

  const handleCopyConnectionBundle = async () => {
    const effective = buildEffectiveDraft();
    try {
      const saved = await updateGitHubCredentials(effective);
      const code = encodeSyncSetupBundle(saved);
      const copied = await copyTextToClipboard(code);
      if (!copied) {
        pushToast({
          tone: 'error',
          message: 'Não foi possível copiar para a área de transferência neste navegador.',
        });
        return;
      }
      setCopySecurityWarningVisible(true);
      pushToast({
        tone: 'warning',
        message:
          'Código SYNCSETUP1 copiado! Contém seu token — apague a mensagem após colar no outro dispositivo.',
        durationMs: 7000,
      });
    } catch (error) {
      pushToast({
        tone: 'warning',
        message:
          error instanceof Error ? error.message : 'Configure as credenciais antes de copiar.',
      });
    }
  };

  const handleImportConnectionBundle = async () => {
    setImportBundleError(null);
    let decoded: GitHubSyncConfig;
    try {
      decoded = decodeSyncSetupBundle(importBundleText);
    } catch (error) {
      setImportBundleError(
        error instanceof Error ? error.message : 'Código de conexão inválido.',
      );
      return;
    }

    setImportingBundle(true);
    try {
      const saved = await updateGitHubCredentials(decoded);
      setGhDraft(saved);
      setShowPat(false);
      setIsEditingPat(false);
      setImportBundleText('');
      setImportBundleModalOpen(false);

      setTestingConn(true);
      const conn = await testGitHubConnection(saved);
      setConnResult(conn);
      setTestingConn(false);

      if (!conn.ok) {
        pushToast({
          tone: 'error',
          message: `Credenciais importadas, mas o teste falhou: ${conn.error ?? 'verifique o token.'}`,
          durationMs: 6000,
        });
        return;
      }

      pushToast({
        tone: 'success',
        message: `Conexão confirmada com ${conn.fullName ?? `${saved.owner}/${saved.repo}`}. Iniciando Pull inicial...`,
      });
      await triggerSync({ configOverride: saved });
    } finally {
      setImportingBundle(false);
      setTestingConn(false);
    }
  };

  const handleExportBackup = async () => {
    try {
      const filename = await downloadLocalBackupJson();
      pushToast({ tone: 'success', message: `Backup exportado: ${filename}` });
    } catch (error) {
      pushToast({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Erro ao exportar backup JSON.',
      });
    }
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

  const antiAutofillProps = {
    autoComplete: 'off',
    autoCorrect: 'off',
    autoCapitalize: 'off',
    spellCheck: false,
    'data-1p-ignore': 'true',
    'data-lpignore': 'true',
  } as const;

  return (
    <div className="min-w-0 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
          Configurações
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-zinc-400">
          Tema visual por dispositivo, metas semanais, Pomodoro, revisões espaçadas, sync GitHub e backup local.
        </p>
      </div>

      {/* 0. Appearance / Theme (Local-only per device) */}
      <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none">
        <div className="flex items-center gap-2">
          <Palette className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
            Aparência (Tema)
          </h2>
        </div>
        <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400">
          Preferência salva localmente neste dispositivo (não sincronizada com o GitHub).
        </p>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {THEME_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = themePreference === opt.id;
            return (
              <button
                key={opt.id}
                id={`settings-theme-${opt.id}`}
                type="button"
                onClick={() => setThemePreference(opt.id)}
                className={`flex min-w-0 items-start gap-3 rounded-xl border p-3.5 text-left transition ${
                  active
                    ? 'border-emerald-500 bg-emerald-50/70 ring-1 ring-emerald-500/30 dark:border-emerald-500/60 dark:bg-emerald-500/10'
                    : 'border-slate-200 bg-slate-50/70 hover:border-slate-300 hover:bg-slate-100/70 dark:border-zinc-800 dark:bg-zinc-950/60 dark:hover:border-zinc-700'
                }`}
              >
                <div
                  className={`mt-0.5 shrink-0 rounded-lg p-2 ${
                    active
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'bg-slate-200/70 text-slate-600 dark:bg-zinc-900 dark:text-zinc-400'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    {opt.label}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600 dark:text-zinc-400">
                    {opt.description}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 1. Study Preferences */}
      <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
          Metas e Cronômetro
        </h2>
        <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400">
          Sincronizadas em <code className="text-slate-800 dark:text-zinc-300">data/settings.json</code>.
        </p>

        <form onSubmit={handleSaveStudySettings} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0">
              <label
                htmlFor="settings-weekly-goal"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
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
                className="font-mono-tabular w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>

            <div className="min-w-0">
              <label
                htmlFor="settings-pomo-work"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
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
                className="font-mono-tabular w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>

            <div className="min-w-0">
              <label
                htmlFor="settings-pomo-break"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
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
                className="font-mono-tabular w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>

            <div className="min-w-0">
              <label
                htmlFor="settings-scoring-view"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Métrica Padrão (Dashboard)
              </label>
              <select
                id="settings-scoring-view"
                value={defaultScoringView}
                onChange={(e) => setDefaultScoringView(e.target.value as ScoringView)}
                className="w-full min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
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
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
            >
              <Save className="h-3.5 w-3.5" />
              Salvar Preferências
            </button>
          </div>
        </form>
      </section>

      {/* 2. Phase 2 Spaced Reviews Configuration */}
      <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none">
        <div className="flex items-center gap-2">
          <CalendarClock className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
            Revisões Espaçadas (SRS)
          </h2>
        </div>
        <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400">
          Configure a estratégia de intervalos (Fixa ou Adaptativa por desempenho individual de questões).
        </p>

        <form onSubmit={handleSaveReviewSettings} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="min-w-0">
              <span className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400">
                Estratégia
              </span>
              <div className="grid grid-cols-2 rounded-xl border border-slate-200 bg-slate-100 p-0.5 text-xs dark:border-zinc-800 dark:bg-zinc-950">
                <button
                  id="settings-review-adaptive"
                  type="button"
                  onClick={() => setReviewStrategy('adaptive')}
                  className={`rounded-lg py-1.5 font-medium transition ${
                    reviewStrategy === 'adaptive'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                      : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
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
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                      : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  Fixa
                </button>
              </div>
            </div>

            <div className="min-w-0">
              <label
                htmlFor="settings-fixed-intervals"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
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
                className="font-mono-tabular w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600"
              />
            </div>

            <div className="min-w-0">
              <label
                htmlFor="settings-review-basis"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Base de Cálculo da Acurácia
              </label>
              <select
                id="settings-review-basis"
                value={reviewScoringBasis}
                onChange={(e) => setReviewScoringBasis(e.target.value as ScoringView)}
                className="w-full min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="gross">% Bruto</option>
                <option value="net">% Líquido</option>
              </select>
            </div>
          </div>

          {intervalsError && (
            <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {intervalsError}
            </p>
          )}

          {reviewStrategy === 'adaptive' && (
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-zinc-800/80 dark:bg-zinc-950/60 sm:grid-cols-3 lg:grid-cols-6">
              <div>
                <label
                  htmlFor="settings-low-pct"
                  className="mb-1 block text-[11px] text-slate-600 dark:text-zinc-400"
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
                  className="font-mono-tabular w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-high-pct"
                  className="mb-1 block text-[11px] text-slate-600 dark:text-zinc-400"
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
                  className="font-mono-tabular w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-low-mult"
                  className="mb-1 block text-[11px] text-slate-600 dark:text-zinc-400"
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
                  className="font-mono-tabular w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-high-mult"
                  className="mb-1 block text-[11px] text-slate-600 dark:text-zinc-400"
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
                  className="font-mono-tabular w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-min-days"
                  className="mb-1 block text-[11px] text-slate-600 dark:text-zinc-400"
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
                  className="font-mono-tabular w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-max-days"
                  className="mb-1 block text-[11px] text-slate-600 dark:text-zinc-400"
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
                  className="font-mono-tabular w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2.5 text-xs text-slate-700 dark:text-zinc-300">
              <input
                id="settings-auto-schedule-reviews"
                type="checkbox"
                checked={autoScheduleReviews}
                onChange={(e) => setAutoScheduleReviews(e.target.checked)}
                className="h-4 w-4 accent-emerald-600 dark:accent-emerald-500"
              />
              Agendar revisão espaçada automaticamente ao salvar sessões com novos assuntos
            </label>

            <button
              id="btn-save-review-settings"
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
            >
              <Save className="h-3.5 w-3.5" />
              Salvar Revisões
            </button>
          </div>
        </form>
      </section>

      {/* 3. GitHub Sync Configuration (NO <form>, NO type="password", protected PAT + 1-tap onboarding) */}
      <section
        id="settings-github-sync-section"
        className="min-w-0 scroll-mt-20 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <GitBranch className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  Sincronização via GitHub REST API (Zero Backend)
                </h2>
                <span
                  id="gh-saved-status-badge"
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                    savedConfigured
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/35 dark:bg-emerald-500/15 dark:text-emerald-300'
                      : 'border-slate-200 bg-slate-100 text-slate-600 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-400'
                  }`}
                >
                  {savedConfigured ? (
                    <>
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                      Credenciais salvas neste dispositivo
                    </>
                  ) : (
                    'Não configurado'
                  )}
                </span>
              </div>
              <p className="mt-1 break-words text-xs text-slate-600 dark:text-zinc-400">
                {savedConfigured
                  ? 'Suas credenciais permanecem salvas localmente neste navegador/app instalado (com redundância em IndexedDB) e nunca entram nos JSONs sincronizados.'
                  : 'Particionamento automático em data/taxonomy.json, data/settings.json, data/cycles.json, data/reviews.json e sessions/YYYY-MM.json com merge LWW e retry HTTP 409.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setSyncLogModalOpen(true)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <ListChecks className="h-3.5 w-3.5 shrink-0" />
            Ver Logs ({dirtyCount} pendente{dirtyCount === 1 ? '' : 's'})
          </button>
        </div>

        {/* Security Notice for Fine-Grained PAT */}
        <div className="mt-4 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="min-w-0 space-y-1 leading-relaxed">
            <p className="font-semibold text-amber-800 dark:text-amber-300">
              Recomendação de Segurança — Use um Fine-Grained PAT
            </p>
            <p className="break-words text-amber-800/90 dark:text-amber-200/85">
              Crie um <strong>Fine-Grained Personal Access Token</strong> no GitHub restrito a{' '}
              <strong>um único repositório privado</strong> com permissão exclusivamente de{' '}
              <code className="rounded bg-amber-200/70 px-1 py-0.5 text-amber-950 dark:bg-amber-950/60 dark:text-amber-200">
                Contents: Read and Write
              </code>
              . Os dados ficam isolados no namespace <code className="font-mono-tabular">aprovalog_v1:</code> deste dispositivo.
            </p>
          </div>
        </div>

        {/* Credential fields container — intentionally NOT a <form> to avoid browser password manager heuristics */}
        <div className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="min-w-0">
              <label
                htmlFor="gh-owner"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Usuário / Organização (owner)
              </label>
              <input
                id="gh-owner"
                type="text"
                {...antiAutofillProps}
                placeholder="seu-usuario"
                value={ghDraft.owner}
                onChange={(e) => setGhDraft((c) => ({ ...c, owner: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600"
              />
            </div>

            <div className="min-w-0">
              <label
                htmlFor="gh-repo"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Repositório Privado (repo)
              </label>
              <input
                id="gh-repo"
                type="text"
                {...antiAutofillProps}
                placeholder="meus-estudos-dados"
                value={ghDraft.repo}
                onChange={(e) => setGhDraft((c) => ({ ...c, repo: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600"
              />
            </div>

            <div className="min-w-0">
              <label
                htmlFor="gh-branch"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Branch
              </label>
              <input
                id="gh-branch"
                type="text"
                {...antiAutofillProps}
                placeholder="main"
                value={ghDraft.branch}
                onChange={(e) => setGhDraft((c) => ({ ...c, branch: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600"
              />
            </div>
          </div>

          {/* Protected PAT field (read-only masked mode when saved, or CSS-masked text input when editing) */}
          <div className="min-w-0">
            <label
              htmlFor="gh-pat"
              className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
            >
              Fine-Grained Personal Access Token (PAT)
            </label>

            {hasSavedPat && !isEditingPat ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 dark:border-zinc-800 dark:bg-zinc-950">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Lock className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span
                    id="gh-pat-masked-display"
                    className="font-mono-tabular truncate text-sm font-medium text-slate-800 dark:text-zinc-200"
                  >
                    {maskPatForDisplay(githubConfig.pat)}
                  </span>
                </div>
                <button
                  id="btn-change-pat"
                  type="button"
                  onClick={() => {
                    setGhDraft((c) => ({ ...c, pat: '' }));
                    setShowPat(false);
                    setIsEditingPat(true);
                  }}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <KeyRound className="h-3.5 w-3.5 shrink-0" />
                  Alterar Token
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <div className="relative min-w-0 flex-1">
                  <input
                    id="gh-pat"
                    type="text"
                    {...antiAutofillProps}
                    placeholder="github_pat_..."
                    value={ghDraft.pat}
                    onChange={(e) => setGhDraft((c) => ({ ...c, pat: e.target.value }))}
                    className={`font-mono-tabular w-full rounded-xl border border-slate-300 bg-white py-2 pr-10 pl-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 ${
                      !showPat && ghDraft.pat.length > 0 ? 'pat-masked' : ''
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPat((v) => !v)}
                    aria-label={showPat ? 'Ocultar PAT' : 'Mostrar PAT'}
                    className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-700 dark:text-zinc-500 dark:hover:text-zinc-200"
                  >
                    {showPat ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>

                {hasSavedPat && (
                  <button
                    type="button"
                    onClick={() => {
                      setGhDraft((c) => ({ ...c, pat: githubConfig.pat }));
                      setShowPat(false);
                      setIsEditingPat(false);
                    }}
                    className="shrink-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    Cancelar
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Lightweight Auto-Sync Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/80 px-3.5 py-2.5 dark:border-zinc-800/80 dark:bg-zinc-950/60">
            <label
              htmlFor="settings-auto-sync-toggle"
              className="inline-flex cursor-pointer items-center gap-2.5 text-xs font-medium text-slate-800 dark:text-zinc-200"
            >
              <input
                id="settings-auto-sync-toggle"
                type="checkbox"
                checked={autoSyncEnabled}
                onChange={(e) => setAutoSyncEnabled(e.target.checked)}
                className="h-4 w-4 shrink-0 accent-emerald-600 dark:accent-emerald-500"
              />
              <span>Sincronizar automaticamente ao abrir o app</span>
            </label>
            <span className="text-[11px] text-slate-500 dark:text-zinc-500">
              Sync silencioso ao abrir e ao retornar após 5 min (nunca bloqueia offline).
            </span>
          </div>

          {/* Connection test feedback */}
          {connResult && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                connResult.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
                  : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300'
              }`}
            >
              {connResult.ok ? (
                <div className="flex flex-wrap items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span className="break-words">
                    Conectado a <strong>{connResult.fullName}</strong> (
                    {connResult.isPrivate ? 'Privado' : 'PÚBLICO — recomenda-se tornar privado'} •
                    branch padrão: {connResult.defaultBranch}).
                  </span>
                </div>
              ) : (
                <span className="break-words">{connResult.error}</span>
              )}
            </div>
          )}

          {/* Security warning shown right after copying connection bundle */}
          {copySecurityWarningVisible && (
            <div className="flex items-start justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              <div className="flex min-w-0 items-start gap-2">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <span className="break-words">
                  <strong>Pacote de conexão copiado.</strong> Contém seu token — apague a mensagem
                  após colar no outro dispositivo.
                </span>
              </div>
              <button
                type="button"
                onClick={() => setCopySecurityWarningVisible(false)}
                aria-label="Fechar aviso"
                className="shrink-0 rounded p-0.5 text-amber-700 hover:bg-amber-200/60 dark:text-amber-300 dark:hover:bg-amber-500/20"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Action rows: Primary Sync Actions + 1-Tap Device Onboarding */}
          <div className="flex flex-col gap-3 border-t border-slate-200 pt-4 dark:border-zinc-800/80 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              <button
                id="btn-copy-setup-bundle"
                type="button"
                onClick={() => void handleCopyConnectionBundle()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-center text-xs font-medium text-slate-700 transition hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800 sm:w-auto"
              >
                <ClipboardCopy className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>Copiar Configuração para Outro Dispositivo</span>
              </button>

              <button
                id="btn-open-import-setup-bundle"
                type="button"
                onClick={() => {
                  setImportBundleError(null);
                  setImportBundleModalOpen(true);
                }}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-center text-xs font-medium text-slate-700 transition hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800 sm:w-auto"
              >
                <ClipboardPaste className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                <span>Importar Configuração (Colar Código)</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                id="btn-test-github"
                type="button"
                disabled={testingConn}
                onClick={() => void handleTestConnection()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <Wifi className="h-3.5 w-3.5 shrink-0" />
                {testingConn ? 'Testando...' : 'Testar Conexão'}
              </button>

              <button
                id="btn-save-github"
                type="button"
                onClick={() => void handleSaveGitHubConfig()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-900 transition hover:bg-slate-200 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
              >
                <Save className="h-3.5 w-3.5 shrink-0" />
                Salvar Credenciais
              </button>

              <button
                id="btn-sync-from-settings"
                type="button"
                disabled={syncStatus === 'syncing'}
                onClick={() => void handleSyncNowFromCard()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
              >
                <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`} />
                Sincronizar Agora
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 4. Local Backup & Storage Persistence */}
      <div className="grid min-w-0 grid-cols-1 gap-5 lg:grid-cols-2">
        <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
              Backup e Restore JSON Local
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-600 dark:text-zinc-400">
            Exporte editais, disciplinas, assuntos, sessões, ciclos, revisões e preferências (compatível com backups da Fase 1; sem tokens/PAT).
          </p>

          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <button
              id="btn-export-backup"
              type="button"
              onClick={() => void handleExportBackup()}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-slate-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white sm:w-auto"
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              Exportar Backup JSON
            </button>

            <div className="flex min-w-0 flex-col items-stretch gap-2 sm:flex-row sm:items-center">
              <select
                aria-label="Modo de restauração do backup"
                value={restoreMode}
                onChange={(e) => setRestoreMode(e.target.value as 'merge' | 'replace')}
                className="w-full min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 sm:w-auto"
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
                className="inline-flex w-full shrink-0 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800 sm:w-auto"
              >
                <Upload className="h-3.5 w-3.5 shrink-0" />
                Importar Backup
              </button>
            </div>
          </div>
        </section>

        <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
              Armazenamento Local (IndexedDB)
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-600 dark:text-zinc-400">
            Persistência protegida contra limpeza automática do navegador via StorageManager API.
          </p>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs tabular-nums dark:border-zinc-800 dark:bg-zinc-950/70">
            <div className="min-w-0 space-y-1">
              <div className="text-slate-700 dark:text-zinc-300">
                Persistência:{' '}
                <strong
                  className={
                    storageStatus?.persisted
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-300'
                  }
                >
                  {storageStatus?.persisted ? 'Persistente (Ativa)' : 'Gerenciada pelo navegador'}
                </strong>
              </div>
              <div className="text-slate-500 dark:text-zinc-500">
                Uso estimado: {formatBytes(storageStatus?.usageBytes ?? null)} /{' '}
                {formatBytes(storageStatus?.quotaBytes ?? null)}
              </div>
            </div>
            {storageStatus?.supported && !storageStatus.persisted && (
              <button
                type="button"
                onClick={() => void handleRequestPersist()}
                className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                Solicitar Persistência
              </button>
            )}
          </div>
        </section>
      </div>

      {/* Import Connection Bundle Modal (1-Tap Onboarding) */}
      {importBundleModalOpen && (
        <ModalBackdrop
          onClose={() => setImportBundleModalOpen(false)}
          ariaLabelledBy="import-bundle-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm sm:p-4"
        >
          <div className="flex max-h-[90dvh] w-[calc(100vw-1.5rem)] max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950 sm:w-full">
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-4 py-3.5 dark:border-zinc-800 sm:px-5 sm:py-4">
              <div className="min-w-0">
                <h2
                  id="import-bundle-modal-title"
                  className="text-base font-semibold text-slate-900 dark:text-zinc-100"
                >
                  Importar Configuração (Pacote de Conexão)
                </h2>
                <p className="mt-0.5 break-words text-xs text-slate-600 dark:text-zinc-400">
                  Cole o código <code className="font-mono-tabular">SYNCSETUP1:...</code> copiado do outro dispositivo.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportBundleModalOpen(false)}
                aria-label="Fechar modal"
                className="shrink-0 rounded-lg p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-x-hidden overflow-y-auto p-4 sm:p-5">
              <div>
                <label
                  htmlFor="import-setup-bundle-textarea"
                  className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
                >
                  Código de Conexão
                </label>
                <textarea
                  id="import-setup-bundle-textarea"
                  rows={4}
                  {...antiAutofillProps}
                  placeholder="SYNCSETUP1:eyJ2IjoxLCJvd25lciI6..."
                  value={importBundleText}
                  onChange={(e) => {
                    setImportBundleText(e.target.value);
                    setImportBundleError(null);
                  }}
                  className="font-mono-tabular w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-600"
                />
              </div>

              {importBundleError && (
                <div className="break-words rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                  {importBundleError}
                </div>
              )}

              <p className="text-[11px] leading-relaxed text-slate-500 dark:text-zinc-400">
                Ao confirmar, o app salva usuário, repositório, branch e PAT localmente (com redundância em IndexedDB), testa a conexão e executa o primeiro Pull automaticamente.
              </p>

              <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-200 pt-4 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={() => setImportBundleModalOpen(false)}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  Cancelar
                </button>
                <button
                  id="btn-confirm-import-setup-bundle"
                  type="button"
                  disabled={importingBundle || !importBundleText.trim()}
                  onClick={() => void handleImportConnectionBundle()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                >
                  <ClipboardPaste className="h-3.5 w-3.5 shrink-0" />
                  {importingBundle ? 'Importando e conectando...' : 'Importar, Testar e Sincronizar'}
                </button>
              </div>
            </div>
          </div>
        </ModalBackdrop>
      )}

      <footer className="flex items-center justify-center border-t border-slate-200/80 pt-4 pb-1 dark:border-zinc-800/70">
        <span
          id="app-version-indicator"
          title={`Versão ${__APP_VERSION__} · Build ${__APP_BUILD__}`}
          className="font-mono-tabular text-[11px] tracking-wide text-slate-400 dark:text-zinc-500"
        >
          AprovaLog v{__APP_VERSION__} · build {__APP_BUILD__}
        </span>
      </footer>
    </div>
  );
}
