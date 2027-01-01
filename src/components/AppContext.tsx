import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import {
  applyPomodoroSessionOverride,
  countDirtyEntities,
  ensureInitialRecords,
  extendActivePomodoroPhase,
  resetActiveTimer,
  saveActiveTimer,
} from '../db/repositories';
import { requestPersistentStorage } from '../db/initStorage';
import {
  POMODORO_EXTEND_STEP_MINUTES,
  applyStudyTimerPreset,
  getPomodoroPhaseTargetMs,
  resolvePomodoroMinutes,
  shouldClearOptimisticTimer,
  type ResolvedPomodoroDurations,
} from '../domain/pomodoro';
import { filterReviewsWithActiveTopics } from '../domain/reviewEngine';
import { toLocalDateKey } from '../domain/streak';
import {
  formatSyncResultMessage,
  getLastSyncedAt,
  getSyncLogs,
  hydrateGitHubConfigFromStorage,
  isGitHubConfigured,
  loadGitHubConfig,
  saveGitHubConfigPersisted,
  syncWithGitHub,
} from '../services/githubSync';
import {
  loadAutoSyncEnabled,
  loadLastAutoSyncAt,
  saveAutoSyncEnabled,
} from '../services/localStore';
import { notifySwUpdaterTimerStatus } from '../services/pwaUpdater';
import {
  applyThemeWithFade,
  getNextThemePreference,
  getSystemPrefersDark,
  loadThemePreference,
  resolveThemePreference,
  type ResolvedTheme,
  type ThemePreference,
} from '../services/theme';
import {
  DEFAULT_ACTIVE_TIMER,
  normalizeAppSettings,
  type ActiveTimer,
  type PomodoroPhase,
  type ResolvedAppSettings,
  type StudySession,
  type StudyType,
  type TimerMode,
} from '../types/domain';
import type { GitHubSyncConfig, SyncLogEntry, SyncStatusState } from '../types/sync';
import type { TimerWorkerCommand, TimerWorkerEvent } from '../workers/timer.worker';
import {
  playPomodoroChime,
  requestBrowserNotificationPermission,
  showPomodoroNotification,
  unlockAudioContext,
} from '../workers/sound';
import { createWakeLockController, type WakeLockController } from '../workers/wakeLock';

const AUTO_SYNC_MIN_INTERVAL_MS = 5 * 60 * 1000;

export interface ToastItem {
  id: string;
  message: string;
  tone: 'info' | 'success' | 'warning' | 'error';
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
  durationMs: number;
}

export interface SessionModalDraft {
  mode: 'create_manual' | 'finish_timer' | 'edit';
  editingSession?: StudySession;
  initialExamId?: string | null;
  initialSubjectId?: string | null;
  initialTopicIds?: string[];
  initialStudyType?: StudyType;
  initialStartedAtUtc?: string;
  initialDurationSeconds?: number;
  targetReviewId?: string | null;
}

export interface StudyTimerPreset {
  examId?: string | null;
  subjectId?: string | null;
  topicIds?: string[];
  studyType?: StudyType;
  targetReviewId?: string | null;
}

interface AppContextValue {
  settings: ResolvedAppSettings;
  activeTimer: ActiveTimer;
  pomodoroDurations: ResolvedPomodoroDurations;
  displayElapsedMs: number;
  displayRemainingMs: number | null;
  pomodoroPhaseCompleted: boolean;
  wakeLockSupported: boolean;
  wakeLockEnabled: boolean;
  setWakeLockEnabled: (enabled: boolean) => void;
  notificationPermission: NotificationPermission | 'unsupported';
  requestNotifications: () => Promise<void>;

  // Due reviews badge counts
  dueReviewsBadge: { overdue: number; today: number };

  // Timer actions
  startTimer: () => Promise<void>;
  pauseTimer: () => Promise<void>;
  discardTimer: () => Promise<void>;
  updateTimerSetup: (patch: Partial<Omit<ActiveTimer, 'id'>>) => Promise<void>;
  prepareStudyTimerPreset: (preset: StudyTimerPreset) => boolean;
  switchTimerMode: (mode: TimerMode) => Promise<void>;
  switchPomodoroPhase: (phase: PomodoroPhase) => Promise<void>;
  setPomodoroOverride: (workMinutes: number | null, breakMinutes: number | null) => Promise<void>;
  extendPomodoroPhase: (incrementMinutes?: number) => Promise<void>;
  openFinishTimerModal: () => void;

  // Session modal
  sessionModalDraft: SessionModalDraft | null;
  openManualSessionModal: (defaults?: {
    examId?: string | null;
    subjectId?: string | null;
    topicIds?: string[];
    studyType?: StudyType;
    targetReviewId?: string | null;
  }) => void;
  openEditSessionModal: (session: StudySession) => void;
  closeSessionModal: () => void;
  completeTimerAfterSave: () => Promise<void>;

  // Theme (local-only per device)
  themePreference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setThemePreference: (next: ThemePreference) => void;
  cycleTheme: () => void;

  // Sync & Credentials (local-only per device)
  isOnline: boolean;
  githubConfig: GitHubSyncConfig;
  githubConfigHydrated: boolean;
  updateGitHubCredentials: (config: GitHubSyncConfig) => Promise<GitHubSyncConfig>;
  autoSyncEnabled: boolean;
  setAutoSyncEnabled: (enabled: boolean) => void;
  syncStatus: SyncStatusState;
  dirtyCount: number;
  lastSyncedAt: string | null;
  syncLogs: SyncLogEntry[];
  syncLogModalOpen: boolean;
  setSyncLogModalOpen: (open: boolean) => void;
  refreshSyncMeta: () => Promise<void>;
  triggerSync: (options?: {
    silent?: boolean;
    configOverride?: GitHubSyncConfig;
  }) => Promise<boolean>;

  // Toasts
  toasts: ToastItem[];
  pushToast: (toast: Omit<ToastItem, 'id' | 'durationMs'> & { durationMs?: number }) => string;
  dismissToast: (id: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function computeLiveElapsedMs(timer: ActiveTimer): number {
  const safePaused =
    Number.isFinite(timer.paused_accumulated_ms) && timer.paused_accumulated_ms > 0
      ? timer.paused_accumulated_ms
      : 0;
  if (timer.status === 'running' && timer.started_at_utc) {
    const startedMs = Date.parse(timer.started_at_utc);
    if (!Number.isNaN(startedMs)) {
      return safePaused + Math.max(0, Date.now() - startedMs);
    }
  }
  return safePaused;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [themePreference, setThemePreferenceState] = useState<ThemePreference>(() =>
    loadThemePreference(),
  );
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    resolveThemePreference(loadThemePreference(), getSystemPrefersDark()),
  );

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [githubConfig, setGithubConfig] = useState<GitHubSyncConfig>(() => loadGitHubConfig());
  const [githubConfigHydrated, setGithubConfigHydrated] = useState(false);
  const [autoSyncEnabled, setAutoSyncEnabledState] = useState<boolean>(() =>
    loadAutoSyncEnabled(),
  );

  const [syncStatus, setSyncStatus] = useState<SyncStatusState>('idle');
  const syncInFlightRef = useRef(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(() => loadLastAutoSyncAt());
  const [syncLogs, setSyncLogs] = useState<SyncLogEntry[]>(() => getSyncLogs());
  const [syncLogModalOpen, setSyncLogModalOpen] = useState(false);
  const [currentDayKey, setCurrentDayKey] = useState<string>(() => toLocalDateKey(new Date()));

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const [sessionModalDraft, setSessionModalDraft] = useState<SessionModalDraft | null>(null);

  const [displayElapsedMs, setDisplayElapsedMs] = useState(0);
  const [displayRemainingMs, setDisplayRemainingMs] = useState<number | null>(null);
  const [pomodoroPhaseCompleted, setPomodoroPhaseCompleted] = useState(false);

  const [wakeLockEnabled, setWakeLockEnabledState] = useState(false);
  const wakeLockRef = useRef<WakeLockController | null>(null);
  if (!wakeLockRef.current) {
    wakeLockRef.current = createWakeLockController();
  }

  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });

  const workerRef = useRef<Worker | null>(null);

  // Live IndexedDB queries
  const dbSettings = useLiveQuery(() => db.app_settings.get('global'), []);
  const dbTimer = useLiveQuery(() => db.active_timer.get('current'), []);
  const dirtyCount = useLiveQuery(() => countDirtyEntities(), [], 0) ?? 0;
  const pendingReviews =
    useLiveQuery(
      () =>
        db.spaced_reviews
          .filter((r) => r.deleted_at === null && r.status === 'pending')
          .toArray(),
      [],
      [],
    ) ?? [];
  const activeTopics =
    useLiveQuery(
      () => db.topics.filter((t) => t.deleted_at === null).toArray(),
      [],
      [],
    ) ?? [];
  const activeSubjects =
    useLiveQuery(
      () => db.subjects.filter((s) => s.deleted_at === null).toArray(),
      [],
      [],
    ) ?? [];

  const [optimisticTimer, setOptimisticTimer] = useState<ActiveTimer | null>(null);
  const optimisticTimerSeqRef = useRef(0);

  // Clear optimistic overlay strictly when useLiveQuery observes the exact persisted snapshot
  useEffect(() => {
    if (shouldClearOptimisticTimer(optimisticTimer, dbTimer)) {
      setOptimisticTimer(null);
    }
  }, [dbTimer, optimisticTimer]);

  const settings = useMemo(() => normalizeAppSettings(dbSettings), [dbSettings]);
  const activeTimer = optimisticTimer ?? dbTimer ?? DEFAULT_ACTIVE_TIMER;
  const pomodoroDurations = useMemo(
    () => resolvePomodoroMinutes(activeTimer, settings),
    [activeTimer, settings],
  );

  const dueReviewsBadge = useMemo(() => {
    const validPending = filterReviewsWithActiveTopics(
      pendingReviews,
      activeTopics,
      activeSubjects,
    );
    let overdue = 0;
    let today = 0;
    for (const r of validPending) {
      if (r.scheduled_for_date < currentDayKey) overdue += 1;
      else if (r.scheduled_for_date === currentDayKey) today += 1;
    }
    return { overdue, today };
  }, [pendingReviews, activeTopics, activeSubjects, currentDayKey]);

  // Keep local calendar day key fresh across midnight when returning to the app
  useEffect(() => {
    const refreshDayKey = () => {
      const nextKey = toLocalDateKey(new Date());
      setCurrentDayKey((prev) => (prev === nextKey ? prev : nextKey));
    };
    document.addEventListener('visibilitychange', refreshDayKey);
    return () => document.removeEventListener('visibilitychange', refreshDayKey);
  }, []);

  // Flush any deferred Service Worker update only once the study timer stops running
  useEffect(() => {
    notifySwUpdaterTimerStatus(activeTimer.status);
  }, [activeTimer.status]);

  // Warn before closing/reloading if timer is running or unsynced changes exist with GitHub Sync configured
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      const timerRunning = activeTimer.status === 'running';
      const hasUnsyncedGitHubChanges =
        dirtyCount > 0 && (isGitHubConfigured(githubConfig) || isGitHubConfigured(loadGitHubConfig()));
      if (timerRunning || hasUnsyncedGitHubChanges) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [activeTimer.status, dirtyCount, githubConfig]);

  // Clean up pending toast dismissal timers on unmount
  useEffect(() => {
    const timersMap = toastTimersRef.current;
    return () => {
      for (const timer of timersMap.values()) {
        clearTimeout(timer);
      }
      timersMap.clear();
    };
  }, []);

  const dismissToast = useCallback((id: string) => {
    const existingTimer = toastTimersRef.current.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<ToastItem, 'id' | 'durationMs'> & { durationMs?: number }) => {
      const id = crypto.randomUUID();
      const durationMs = toast.durationMs ?? 4000;
      const item: ToastItem = {
        ...toast,
        id,
        durationMs,
      };
      setToasts((prev) => [...prev.slice(-3), item]);

      const timeout = setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, durationMs);
      toastTimersRef.current.set(id, timeout);
      return id;
    },
    [],
  );

  const setThemePreference = useCallback((next: ThemePreference) => {
    setThemePreferenceState(next);
    const nextResolved = applyThemeWithFade(next, { persist: true });
    setResolvedTheme(nextResolved);
  }, []);

  const cycleTheme = useCallback(() => {
    setThemePreference(getNextThemePreference(themePreference));
  }, [setThemePreference, themePreference]);

  // Keep DOM synchronized on mount and listen to OS theme changes when preference === 'system'
  useEffect(() => {
    const currentResolved = applyThemeWithFade(themePreference, {
      persist: false,
      skipAnimation: true,
    });
    setResolvedTheme(currentResolved);

    if (
      themePreference !== 'system' ||
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return;
    }

    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSystemThemeChange = () => {
      const updated = applyThemeWithFade('system', { persist: false });
      setResolvedTheme(updated);
    };

    mq.addEventListener('change', handleSystemThemeChange);
    return () => mq.removeEventListener('change', handleSystemThemeChange);
  }, [themePreference]);

  const updateGitHubCredentials = useCallback(async (config: GitHubSyncConfig) => {
    const saved = await saveGitHubConfigPersisted(config);
    setGithubConfig(saved);
    return saved;
  }, []);

  const setAutoSyncEnabled = useCallback((enabled: boolean) => {
    saveAutoSyncEnabled(enabled);
    setAutoSyncEnabledState(enabled);
  }, []);

  // Initialize Dexie singletons, persistent storage, and hydrate redundant GitHub credentials on mount
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await ensureInitialRecords();
      void requestPersistentStorage();
      const [hydratedConfig, metaLastSync] = await Promise.all([
        hydrateGitHubConfigFromStorage(),
        getLastSyncedAt(),
      ]);
      if (cancelled) return;
      setGithubConfig(hydratedConfig);
      setGithubConfigHydrated(true);
      const localAutoSync = loadLastAutoSyncAt();
      const latest =
        metaLastSync && localAutoSync
          ? metaLastSync > localAutoSync
            ? metaLastSync
            : localAutoSync
          : metaLastSync ?? localAutoSync;
      setLastSyncedAt(latest);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Online / Offline listener
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      setSyncStatus((prev) => (prev === 'offline' ? 'idle' : prev));
    };
    const handleOffline = () => {
      setIsOnline(false);
      setSyncStatus('offline');
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const handlePomodoroPhaseComplete = useCallback(
    (phase: PomodoroPhase) => {
      setPomodoroPhaseCompleted(true);
      playPomodoroChime(phase);
      showPomodoroNotification(phase);
      pushToast({
        tone: 'success',
        message:
          phase === 'work'
            ? 'Bloco Pomodoro concluído! Faça uma pausa ou finalize a sessão.'
            : 'Intervalo concluído! Pronto para voltar ao foco.',
        durationMs: 7000,
      });
    },
    [pushToast],
  );

  // Dedicated Web Worker lifecycle for drift-free background ticking
  useEffect(() => {
    let worker: Worker | null = null;
    try {
      worker = new Worker(new URL('../workers/timer.worker.ts', import.meta.url), {
        type: 'module',
      });
      workerRef.current = worker;

      worker.onmessage = (event: MessageEvent<TimerWorkerEvent>) => {
        const msg = event.data;
        if (msg.type === 'TICK') {
          setDisplayElapsedMs(msg.elapsedMs);
          setDisplayRemainingMs(msg.remainingMs);
        } else if (msg.type === 'PHASE_COMPLETE') {
          handlePomodoroPhaseComplete(msg.pomodoroPhase);
        }
      };
    } catch {
      workerRef.current = null;
    }

    return () => {
      worker?.postMessage({ type: 'STOP' } satisfies TimerWorkerCommand);
      worker?.terminate();
      workerRef.current = null;
    };
  }, [handlePomodoroPhaseComplete]);

  // Synchronize Web Worker with persisted active_timer state
  useEffect(() => {
    const worker = workerRef.current;

    if (activeTimer.status === 'running' && activeTimer.started_at_utc) {
      const startedAtMs = Date.parse(activeTimer.started_at_utc);
      if (!Number.isNaN(startedAtMs)) {
        const live = computeLiveElapsedMs(activeTimer);
        setDisplayElapsedMs(live);
        setDisplayRemainingMs(
          activeTimer.mode === 'pomodoro'
            ? Math.max(0, activeTimer.phase_target_ms - live)
            : null,
        );

        if (worker) {
          worker.postMessage({
            type: 'START',
            mode: activeTimer.mode,
            pomodoroPhase: activeTimer.pomodoro_phase,
            startedAtMs,
            pausedAccumulatedMs: activeTimer.paused_accumulated_ms,
            phaseTargetMs: activeTimer.phase_target_ms,
          } satisfies TimerWorkerCommand);
        } else {
          let fallbackEmitted = false;
          const fallback = setInterval(() => {
            const elapsed = computeLiveElapsedMs(activeTimer);
            setDisplayElapsedMs(elapsed);
            setDisplayRemainingMs(
              activeTimer.mode === 'pomodoro'
                ? Math.max(0, activeTimer.phase_target_ms - elapsed)
                : null,
            );
            if (
              activeTimer.mode === 'pomodoro' &&
              activeTimer.phase_target_ms > 0 &&
              elapsed >= activeTimer.phase_target_ms &&
              !fallbackEmitted
            ) {
              fallbackEmitted = true;
              handlePomodoroPhaseComplete(activeTimer.pomodoro_phase);
            }
          }, 500);
          return () => clearInterval(fallback);
        }
        return;
      }
    }

    worker?.postMessage({ type: 'STOP' } satisfies TimerWorkerCommand);
    const pausedMs =
      Number.isFinite(activeTimer.paused_accumulated_ms) && activeTimer.paused_accumulated_ms > 0
        ? activeTimer.paused_accumulated_ms
        : 0;
    const effectiveIdleTargetMs = getPomodoroPhaseTargetMs(
      activeTimer.pomodoro_phase,
      pomodoroDurations,
    );
    const targetForDisplay =
      activeTimer.status === 'idle' ? effectiveIdleTargetMs : activeTimer.phase_target_ms;
    setDisplayElapsedMs(pausedMs);
    setDisplayRemainingMs(
      activeTimer.mode === 'pomodoro'
        ? Math.max(0, targetForDisplay - pausedMs)
        : null,
    );
    if (activeTimer.status === 'idle') {
      setPomodoroPhaseCompleted(false);
    }
  }, [
    activeTimer.status,
    activeTimer.started_at_utc,
    activeTimer.paused_accumulated_ms,
    activeTimer.mode,
    activeTimer.pomodoro_phase,
    activeTimer.phase_target_ms,
    pomodoroDurations,
    handlePomodoroPhaseComplete,
  ]);

  // Manage Screen Wake Lock while enabled and timer is running
  useEffect(() => {
    const controller = wakeLockRef.current;
    if (!controller) return;

    const shouldHold = wakeLockEnabled && activeTimer.status === 'running';
    if (shouldHold) {
      void controller.acquire();
    } else {
      void controller.release();
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && shouldHold) {
        void controller.acquire();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      void controller.release();
    };
  }, [wakeLockEnabled, activeTimer.status]);

  const setWakeLockEnabled = useCallback((enabled: boolean) => {
    setWakeLockEnabledState(enabled);
  }, []);

  const requestNotifications = useCallback(async () => {
    const perm = await requestBrowserNotificationPermission();
    setNotificationPermission(perm);
    if (perm === 'granted') {
      pushToast({ tone: 'success', message: 'Notificações de Pomodoro ativadas.' });
    } else if (perm === 'denied') {
      pushToast({
        tone: 'warning',
        message: 'Permissão de notificação negada no navegador. O aviso sonoro continua ativo.',
      });
    }
  }, [pushToast]);

  const persistTimerAndSyncOptimistic = useCallback(async (next: ActiveTimer) => {
    const normalized: ActiveTimer = { ...next, id: 'current' };
    const seq = ++optimisticTimerSeqRef.current;
    setOptimisticTimer(normalized);
    try {
      await saveActiveTimer(normalized);
    } catch (error) {
      if (optimisticTimerSeqRef.current === seq) {
        setOptimisticTimer(null);
      }
      throw error;
    }
  }, []);

  // Timer actions
  const startTimer = useCallback(async () => {
    // Unlock Web Audio API synchronously inside the user gesture for reliable Pomodoro chimes
    unlockAudioContext();
    setPomodoroPhaseCompleted(false);
    const resolvedTargetMs = getPomodoroPhaseTargetMs(
      activeTimer.pomodoro_phase,
      pomodoroDurations,
    );
    // Preserve any in-session +5 min extensions when resuming from paused
    const targetMs =
      activeTimer.mode === 'pomodoro'
        ? activeTimer.status === 'paused' &&
          Number.isFinite(activeTimer.phase_target_ms) &&
          activeTimer.phase_target_ms > 0
          ? activeTimer.phase_target_ms
          : resolvedTargetMs
        : activeTimer.phase_target_ms;

    await persistTimerAndSyncOptimistic({
      ...activeTimer,
      status: 'running',
      started_at_utc: new Date().toISOString(),
      phase_target_ms: targetMs,
    });
  }, [activeTimer, persistTimerAndSyncOptimistic, pomodoroDurations]);

  const pauseTimer = useCallback(async () => {
    if (activeTimer.status !== 'running') return;
    const elapsed = computeLiveElapsedMs(activeTimer);
    await persistTimerAndSyncOptimistic({
      ...activeTimer,
      status: 'paused',
      started_at_utc: null,
      paused_accumulated_ms: elapsed,
    });
  }, [activeTimer, persistTimerAndSyncOptimistic]);

  const discardTimer = useCallback(async () => {
    setPomodoroPhaseCompleted(false);
    const defaultDurations = resolvePomodoroMinutes(
      { custom_work_minutes: null, custom_break_minutes: null },
      settings,
    );
    await persistTimerAndSyncOptimistic({
      ...activeTimer,
      status: 'idle',
      started_at_utc: null,
      paused_accumulated_ms: 0,
      target_review_id: null,
      custom_work_minutes: null,
      custom_break_minutes: null,
      phase_target_ms: getPomodoroPhaseTargetMs(activeTimer.pomodoro_phase, defaultDurations),
    });
  }, [activeTimer, persistTimerAndSyncOptimistic, settings]);

  const updateTimerSetup = useCallback(
    async (patch: Partial<Omit<ActiveTimer, 'id'>>) => {
      await persistTimerAndSyncOptimistic({
        ...activeTimer,
        ...patch,
      });
    },
    [activeTimer, persistTimerAndSyncOptimistic],
  );

  const prepareStudyTimerPreset = useCallback(
    (preset: StudyTimerPreset): boolean => {
      const outcome = applyStudyTimerPreset(activeTimer, preset);
      if (!outcome.ok) {
        pushToast({
          tone: 'info',
          message: 'Há um cronômetro em andamento. Pause/finalize ou zere para trocar a disciplina.',
        });
        return false;
      }

      const normalized: ActiveTimer = { ...outcome.next, id: 'current' };
      const seq = ++optimisticTimerSeqRef.current;
      setOptimisticTimer(normalized);

      void (async () => {
        try {
          await saveActiveTimer(normalized);
        } catch (error) {
          if (optimisticTimerSeqRef.current === seq) {
            setOptimisticTimer(null);
          }
          pushToast({
            tone: 'error',
            message:
              error instanceof Error
                ? error.message
                : 'Erro ao salvar contexto do cronômetro localmente.',
          });
        }
      })();

      return true;
    },
    [activeTimer, pushToast],
  );

  const switchTimerMode = useCallback(
    async (mode: TimerMode) => {
      if (activeTimer.status !== 'idle') {
        pushToast({
          tone: 'warning',
          message: 'Pause e zere ou finalize o cronômetro atual antes de trocar o modo.',
        });
        return;
      }
      setPomodoroPhaseCompleted(false);
      await persistTimerAndSyncOptimistic({
        ...activeTimer,
        mode,
        pomodoro_phase: 'work',
        phase_target_ms: getPomodoroPhaseTargetMs('work', pomodoroDurations),
      });
    },
    [activeTimer, persistTimerAndSyncOptimistic, pomodoroDurations, pushToast],
  );

  const switchPomodoroPhase = useCallback(
    async (phase: PomodoroPhase) => {
      setPomodoroPhaseCompleted(false);
      await persistTimerAndSyncOptimistic({
        ...activeTimer,
        status: 'idle',
        mode: 'pomodoro',
        pomodoro_phase: phase,
        started_at_utc: null,
        paused_accumulated_ms: 0,
        phase_target_ms: getPomodoroPhaseTargetMs(phase, pomodoroDurations),
      });
    },
    [activeTimer, persistTimerAndSyncOptimistic, pomodoroDurations],
  );

  const setPomodoroOverride = useCallback(
    async (workMinutes: number | null, breakMinutes: number | null) => {
      if (activeTimer.status !== 'idle') return;
      setPomodoroPhaseCompleted(false);
      const updated = await applyPomodoroSessionOverride(workMinutes, breakMinutes);
      const normalized: ActiveTimer = { ...updated, id: 'current' };
      const hasEffectiveChange =
        normalized.custom_work_minutes !== activeTimer.custom_work_minutes ||
        normalized.custom_break_minutes !== activeTimer.custom_break_minutes ||
        normalized.phase_target_ms !== activeTimer.phase_target_ms;
      if (hasEffectiveChange) {
        optimisticTimerSeqRef.current += 1;
        setOptimisticTimer(normalized);
      }
    },
    [
      activeTimer.custom_break_minutes,
      activeTimer.custom_work_minutes,
      activeTimer.phase_target_ms,
      activeTimer.status,
    ],
  );

  const extendPomodoroPhase = useCallback(
    async (incrementMinutes = POMODORO_EXTEND_STEP_MINUTES) => {
      if (activeTimer.mode !== 'pomodoro' || activeTimer.status === 'idle') return;
      const { timer, remainingMs, capped } = await extendActivePomodoroPhase(
        incrementMinutes * 60 * 1000,
      );
      if (capped) {
        pushToast({
          tone: 'info',
          message: 'Limite máximo de 240 minutos por bloco atingido.',
        });
        return;
      }
      if (timer.phase_target_ms !== activeTimer.phase_target_ms) {
        optimisticTimerSeqRef.current += 1;
        setOptimisticTimer({ ...timer, id: 'current' });
      }
      if (remainingMs > 0) {
        setPomodoroPhaseCompleted(false);
      }
      if (timer.status === 'running' && workerRef.current) {
        workerRef.current.postMessage({
          type: 'UPDATE_TARGET',
          phaseTargetMs: timer.phase_target_ms,
        } satisfies TimerWorkerCommand);
      }
    },
    [activeTimer.mode, activeTimer.phase_target_ms, activeTimer.status, pushToast],
  );

  const openFinishTimerModal = useCallback(() => {
    const elapsedMs = computeLiveElapsedMs(activeTimer);
    const durationSeconds = Math.max(60, Math.round(elapsedMs / 1000));
    const approxStartUtc = new Date(Date.now() - elapsedMs).toISOString();

    if (activeTimer.status === 'running') {
      void persistTimerAndSyncOptimistic({
        ...activeTimer,
        status: 'paused',
        started_at_utc: null,
        paused_accumulated_ms: elapsedMs,
      });
    }

    setSessionModalDraft({
      mode: 'finish_timer',
      initialExamId: activeTimer.exam_id,
      initialSubjectId: activeTimer.subject_id,
      initialTopicIds: activeTimer.selected_topic_ids,
      initialStudyType: activeTimer.study_type,
      initialStartedAtUtc: approxStartUtc,
      initialDurationSeconds: durationSeconds,
      targetReviewId: activeTimer.target_review_id ?? null,
    });
  }, [activeTimer, persistTimerAndSyncOptimistic]);

  const openManualSessionModal = useCallback(
    (defaults?: {
      examId?: string | null;
      subjectId?: string | null;
      topicIds?: string[];
      studyType?: StudyType;
      targetReviewId?: string | null;
    }) => {
      setSessionModalDraft({
        mode: 'create_manual',
        initialExamId: defaults?.examId,
        initialSubjectId: defaults?.subjectId,
        initialTopicIds: defaults?.topicIds ?? [],
        initialStudyType: defaults?.studyType ?? 'theory_pdf',
        initialStartedAtUtc: new Date().toISOString(),
        initialDurationSeconds: 3600,
        targetReviewId: defaults?.targetReviewId ?? null,
      });
    },
    [],
  );

  const openEditSessionModal = useCallback((session: StudySession) => {
    setSessionModalDraft({
      mode: 'edit',
      editingSession: session,
    });
  }, []);

  const closeSessionModal = useCallback(() => {
    setSessionModalDraft(null);
  }, []);

  const completeTimerAfterSave = useCallback(async () => {
    setPomodoroPhaseCompleted(false);
    const preserved = {
      exam_id: activeTimer.exam_id,
      subject_id: activeTimer.subject_id,
      selected_topic_ids: activeTimer.selected_topic_ids,
      study_type: activeTimer.study_type,
      mode: activeTimer.mode,
    };
    const defaultDurations = resolvePomodoroMinutes(
      { custom_work_minutes: null, custom_break_minutes: null },
      settings,
    );
    const reset = await resetActiveTimer(defaultDurations.defaultWorkMinutes);
    await persistTimerAndSyncOptimistic({
      ...reset,
      ...preserved,
      pomodoro_phase: 'work',
      phase_target_ms: defaultDurations.defaultWorkMinutes * 60 * 1000,
      target_review_id: null,
      custom_work_minutes: null,
      custom_break_minutes: null,
    });
  }, [activeTimer, persistTimerAndSyncOptimistic, settings]);

  // Sync trigger
  const refreshSyncMeta = useCallback(async () => {
    const latestMeta = await getLastSyncedAt();
    const latestAuto = loadLastAutoSyncAt();
    const latest =
      latestMeta && latestAuto
        ? latestMeta > latestAuto
          ? latestMeta
          : latestAuto
        : latestMeta ?? latestAuto;
    setLastSyncedAt(latest);
    setSyncLogs(getSyncLogs());
  }, []);

  const triggerSync = useCallback(
    async (options?: { silent?: boolean; configOverride?: GitHubSyncConfig }): Promise<boolean> => {
      const silent = options?.silent ?? false;
      if (syncInFlightRef.current) return false;

      const onlineNow = typeof navigator !== 'undefined' ? navigator.onLine : isOnline;
      if (!onlineNow) {
        setSyncStatus('offline');
        if (!silent) {
          pushToast({
            tone: 'warning',
            message: 'Você está offline. As alterações estão seguras no IndexedDB local.',
          });
        }
        return false;
      }

      const cfg = options?.configOverride ?? loadGitHubConfig();
      if (!isGitHubConfigured(cfg)) {
        if (!silent) {
          pushToast({
            tone: 'warning',
            message: 'Configure seu repositório GitHub e PAT em Configurações para sincronizar.',
          });
        }
        return false;
      }

      syncInFlightRef.current = true;
      setSyncStatus('syncing');
      try {
        const result = await syncWithGitHub(cfg);
        await refreshSyncMeta();

        if (result.ok) {
          setSyncStatus('success');
          if (!silent) {
            pushToast({
              tone: 'success',
              message: formatSyncResultMessage(result),
            });
          }
          return true;
        }

        const stillOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
        setSyncStatus(stillOnline ? 'error' : 'offline');
        if (!silent) {
          pushToast({
            tone: 'error',
            message: result.error ?? 'Erro ao sincronizar com o GitHub.',
            durationMs: 6000,
          });
        }
        return false;
      } finally {
        syncInFlightRef.current = false;
      }
    },
    [isOnline, pushToast, refreshSyncMeta],
  );

  // Silent auto-sync once after initial local hydration on app open (never blocks offline rendering)
  const startupAutoSyncRanRef = useRef(false);
  useEffect(() => {
    if (!githubConfigHydrated || startupAutoSyncRanRef.current) return;

    if (!autoSyncEnabled || !isGitHubConfigured(githubConfig)) {
      startupAutoSyncRanRef.current = true;
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      startupAutoSyncRanRef.current = true;
      return;
    }

    const timerId = setTimeout(() => {
      if (startupAutoSyncRanRef.current) return;
      startupAutoSyncRanRef.current = true;
      void triggerSync({ silent: true, configOverride: githubConfig });
    }, 350);
    return () => clearTimeout(timerId);
  }, [autoSyncEnabled, githubConfig, githubConfigHydrated, triggerSync]);

  // Silent auto-sync when returning to the app via visibilitychange after >= 5 minutes
  useEffect(() => {
    if (!githubConfigHydrated || !autoSyncEnabled || !isGitHubConfigured(githubConfig)) {
      return;
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (syncInFlightRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      const lastSuccessIso = loadLastAutoSyncAt() ?? lastSyncedAt;
      const lastSuccessMs = lastSuccessIso ? Date.parse(lastSuccessIso) : 0;
      const elapsedMs = Number.isNaN(lastSuccessMs) ? Infinity : Date.now() - lastSuccessMs;

      if (elapsedMs >= AUTO_SYNC_MIN_INTERVAL_MS) {
        void triggerSync({ silent: true, configOverride: githubConfig });
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [autoSyncEnabled, githubConfig, githubConfigHydrated, lastSyncedAt, triggerSync]);

  const value = useMemo<AppContextValue>(
    () => ({
      settings,
      activeTimer,
      pomodoroDurations,
      displayElapsedMs,
      displayRemainingMs,
      pomodoroPhaseCompleted,
      wakeLockSupported: wakeLockRef.current?.isSupported ?? false,
      wakeLockEnabled,
      setWakeLockEnabled,
      notificationPermission,
      requestNotifications,
      dueReviewsBadge,
      startTimer,
      pauseTimer,
      discardTimer,
      updateTimerSetup,
      prepareStudyTimerPreset,
      switchTimerMode,
      switchPomodoroPhase,
      setPomodoroOverride,
      extendPomodoroPhase,
      openFinishTimerModal,
      sessionModalDraft,
      openManualSessionModal,
      openEditSessionModal,
      closeSessionModal,
      completeTimerAfterSave,
      themePreference,
      resolvedTheme,
      setThemePreference,
      cycleTheme,
      isOnline,
      githubConfig,
      githubConfigHydrated,
      updateGitHubCredentials,
      autoSyncEnabled,
      setAutoSyncEnabled,
      syncStatus,
      dirtyCount,
      lastSyncedAt,
      syncLogs,
      syncLogModalOpen,
      setSyncLogModalOpen,
      refreshSyncMeta,
      triggerSync,
      toasts,
      pushToast,
      dismissToast,
    }),
    [
      settings,
      activeTimer,
      pomodoroDurations,
      displayElapsedMs,
      displayRemainingMs,
      pomodoroPhaseCompleted,
      wakeLockEnabled,
      setWakeLockEnabled,
      notificationPermission,
      requestNotifications,
      dueReviewsBadge,
      startTimer,
      pauseTimer,
      discardTimer,
      updateTimerSetup,
      prepareStudyTimerPreset,
      switchTimerMode,
      switchPomodoroPhase,
      setPomodoroOverride,
      extendPomodoroPhase,
      openFinishTimerModal,
      sessionModalDraft,
      openManualSessionModal,
      openEditSessionModal,
      closeSessionModal,
      completeTimerAfterSave,
      themePreference,
      resolvedTheme,
      setThemePreference,
      cycleTheme,
      isOnline,
      githubConfig,
      githubConfigHydrated,
      updateGitHubCredentials,
      autoSyncEnabled,
      setAutoSyncEnabled,
      syncStatus,
      dirtyCount,
      lastSyncedAt,
      syncLogs,
      syncLogModalOpen,
      refreshSyncMeta,
      triggerSync,
      toasts,
      pushToast,
      dismissToast,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useAppContext(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useAppContext must be used inside AppProvider.');
  }
  return ctx;
}
