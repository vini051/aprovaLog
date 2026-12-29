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
  countDirtyEntities,
  ensureInitialRecords,
  resetActiveTimer,
  saveActiveTimer,
} from '../db/repositories';
import { requestPersistentStorage } from '../db/initStorage';
import { filterReviewsWithActiveTopics } from '../domain/reviewEngine';
import { toLocalDateKey } from '../domain/streak';
import {
  getLastSyncedAt,
  getSyncLogs,
  isGitHubConfigured,
  loadGitHubConfig,
  syncWithGitHub,
} from '../services/githubSync';
import { notifySwUpdaterTimerStatus } from '../services/pwaUpdater';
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
import type { SyncLogEntry, SyncStatusState } from '../types/sync';
import type { TimerWorkerCommand, TimerWorkerEvent } from '../workers/timer.worker';
import {
  playPomodoroChime,
  requestBrowserNotificationPermission,
  showPomodoroNotification,
} from '../workers/sound';
import { createWakeLockController, type WakeLockController } from '../workers/wakeLock';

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
  prepareStudyTimerPreset: (preset: StudyTimerPreset) => Promise<void>;
  switchTimerMode: (mode: TimerMode) => Promise<void>;
  switchPomodoroPhase: (phase: PomodoroPhase) => Promise<void>;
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

  // Sync
  isOnline: boolean;
  syncStatus: SyncStatusState;
  dirtyCount: number;
  lastSyncedAt: string | null;
  syncLogs: SyncLogEntry[];
  syncLogModalOpen: boolean;
  setSyncLogModalOpen: (open: boolean) => void;
  refreshSyncMeta: () => Promise<void>;
  triggerSync: () => Promise<void>;

  // Toasts
  toasts: ToastItem[];
  pushToast: (toast: Omit<ToastItem, 'id' | 'durationMs'> & { durationMs?: number }) => string;
  dismissToast: (id: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function computeLiveElapsedMs(timer: ActiveTimer): number {
  if (timer.status === 'running' && timer.started_at_utc) {
    const startedMs = Date.parse(timer.started_at_utc);
    if (!Number.isNaN(startedMs)) {
      return timer.paused_accumulated_ms + Math.max(0, Date.now() - startedMs);
    }
  }
  return timer.paused_accumulated_ms;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [syncStatus, setSyncStatus] = useState<SyncStatusState>('idle');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncLogs, setSyncLogs] = useState<SyncLogEntry[]>(() => getSyncLogs());
  const [syncLogModalOpen, setSyncLogModalOpen] = useState(false);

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

  const settings = useMemo(() => normalizeAppSettings(dbSettings), [dbSettings]);
  const activeTimer = dbTimer ?? DEFAULT_ACTIVE_TIMER;

  const dueReviewsBadge = useMemo(() => {
    const validPending = filterReviewsWithActiveTopics(
      pendingReviews,
      activeTopics,
      activeSubjects,
    );
    const todayKey = toLocalDateKey(new Date());
    let overdue = 0;
    let today = 0;
    for (const r of validPending) {
      if (r.scheduled_for_date < todayKey) overdue += 1;
      else if (r.scheduled_for_date === todayKey) today += 1;
    }
    return { overdue, today };
  }, [pendingReviews, activeTopics, activeSubjects]);

  // Flush any deferred Service Worker update only once the study timer stops running
  useEffect(() => {
    notifySwUpdaterTimerStatus(activeTimer.status);
  }, [activeTimer.status]);

  // Warn before closing/reloading if timer is running or unsynced changes exist with GitHub Sync configured
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      const timerRunning = activeTimer.status === 'running';
      const hasUnsyncedGitHubChanges =
        dirtyCount > 0 && isGitHubConfigured(loadGitHubConfig());
      if (timerRunning || hasUnsyncedGitHubChanges) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [activeTimer.status, dirtyCount]);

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

  // Initialize Dexie singletons + persistent storage on mount
  useEffect(() => {
    void ensureInitialRecords();
    void requestPersistentStorage();
    void getLastSyncedAt().then(setLastSyncedAt);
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
          setPomodoroPhaseCompleted(true);
          playPomodoroChime(msg.pomodoroPhase);
          showPomodoroNotification(msg.pomodoroPhase);
          pushToast({
            tone: 'success',
            message:
              msg.pomodoroPhase === 'work'
                ? 'Bloco Pomodoro concluído! Faça uma pausa ou finalize a sessão.'
                : 'Intervalo concluído! Pronto para voltar ao foco.',
            durationMs: 7000,
          });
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
  }, [pushToast]);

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
          const fallback = setInterval(() => {
            const elapsed = computeLiveElapsedMs(activeTimer);
            setDisplayElapsedMs(elapsed);
            setDisplayRemainingMs(
              activeTimer.mode === 'pomodoro'
                ? Math.max(0, activeTimer.phase_target_ms - elapsed)
                : null,
            );
          }, 500);
          return () => clearInterval(fallback);
        }
        return;
      }
    }

    worker?.postMessage({ type: 'STOP' } satisfies TimerWorkerCommand);
    const pausedMs = activeTimer.paused_accumulated_ms;
    setDisplayElapsedMs(pausedMs);
    setDisplayRemainingMs(
      activeTimer.mode === 'pomodoro'
        ? Math.max(0, activeTimer.phase_target_ms - pausedMs)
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

  // Timer actions
  const startTimer = useCallback(async () => {
    setPomodoroPhaseCompleted(false);
    const targetMs =
      activeTimer.mode === 'pomodoro'
        ? activeTimer.pomodoro_phase === 'work'
          ? settings.pomodoro_work_minutes * 60 * 1000
          : settings.pomodoro_break_minutes * 60 * 1000
        : activeTimer.phase_target_ms;

    await saveActiveTimer({
      ...activeTimer,
      status: 'running',
      started_at_utc: new Date().toISOString(),
      phase_target_ms: targetMs,
    });
  }, [activeTimer, settings.pomodoro_break_minutes, settings.pomodoro_work_minutes]);

  const pauseTimer = useCallback(async () => {
    if (activeTimer.status !== 'running') return;
    const elapsed = computeLiveElapsedMs(activeTimer);
    await saveActiveTimer({
      ...activeTimer,
      status: 'paused',
      started_at_utc: null,
      paused_accumulated_ms: elapsed,
    });
  }, [activeTimer]);

  const discardTimer = useCallback(async () => {
    setPomodoroPhaseCompleted(false);
    await saveActiveTimer({
      ...activeTimer,
      status: 'idle',
      started_at_utc: null,
      paused_accumulated_ms: 0,
      target_review_id: null,
      phase_target_ms:
        activeTimer.pomodoro_phase === 'work'
          ? settings.pomodoro_work_minutes * 60 * 1000
          : settings.pomodoro_break_minutes * 60 * 1000,
    });
  }, [activeTimer, settings.pomodoro_break_minutes, settings.pomodoro_work_minutes]);

  const updateTimerSetup = useCallback(
    async (patch: Partial<Omit<ActiveTimer, 'id'>>) => {
      await saveActiveTimer({
        ...activeTimer,
        ...patch,
      });
    },
    [activeTimer],
  );

  const prepareStudyTimerPreset = useCallback(
    async (preset: StudyTimerPreset) => {
      const next: ActiveTimer = {
        ...activeTimer,
        exam_id: preset.examId !== undefined ? preset.examId : activeTimer.exam_id,
        subject_id: preset.subjectId !== undefined ? preset.subjectId : activeTimer.subject_id,
        selected_topic_ids: preset.topicIds ?? [],
        study_type: preset.studyType ?? activeTimer.study_type,
        target_review_id: preset.targetReviewId ?? null,
      };
      await saveActiveTimer(next);
    },
    [activeTimer],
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
      await saveActiveTimer({
        ...activeTimer,
        mode,
        pomodoro_phase: 'work',
        phase_target_ms: settings.pomodoro_work_minutes * 60 * 1000,
      });
    },
    [activeTimer, pushToast, settings.pomodoro_work_minutes],
  );

  const switchPomodoroPhase = useCallback(
    async (phase: PomodoroPhase) => {
      setPomodoroPhaseCompleted(false);
      await saveActiveTimer({
        ...activeTimer,
        status: 'idle',
        mode: 'pomodoro',
        pomodoro_phase: phase,
        started_at_utc: null,
        paused_accumulated_ms: 0,
        phase_target_ms:
          (phase === 'work'
            ? settings.pomodoro_work_minutes
            : settings.pomodoro_break_minutes) *
          60 *
          1000,
      });
    },
    [activeTimer, settings.pomodoro_break_minutes, settings.pomodoro_work_minutes],
  );

  const openFinishTimerModal = useCallback(() => {
    const elapsedMs = computeLiveElapsedMs(activeTimer);
    const durationSeconds = Math.max(60, Math.round(elapsedMs / 1000));
    const approxStartUtc = new Date(Date.now() - elapsedMs).toISOString();

    if (activeTimer.status === 'running') {
      void saveActiveTimer({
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
  }, [activeTimer]);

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
        initialExamId:
          defaults?.examId !== undefined ? defaults.examId : activeTimer.exam_id,
        initialSubjectId:
          defaults?.subjectId !== undefined ? defaults.subjectId : activeTimer.subject_id,
        initialTopicIds: defaults?.topicIds ?? [],
        initialStudyType: defaults?.studyType ?? 'theory_pdf',
        initialStartedAtUtc: new Date().toISOString(),
        initialDurationSeconds: 3600,
        targetReviewId: defaults?.targetReviewId ?? null,
      });
    },
    [activeTimer.exam_id, activeTimer.subject_id],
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
    const reset = await resetActiveTimer(settings.pomodoro_work_minutes);
    await saveActiveTimer({
      ...reset,
      ...preserved,
      pomodoro_phase: 'work',
      phase_target_ms: settings.pomodoro_work_minutes * 60 * 1000,
      target_review_id: null,
    });
  }, [activeTimer, settings.pomodoro_work_minutes]);

  // Sync trigger
  const refreshSyncMeta = useCallback(async () => {
    const latest = await getLastSyncedAt();
    setLastSyncedAt(latest);
    setSyncLogs(getSyncLogs());
  }, []);

  const triggerSync = useCallback(async () => {
    if (syncStatus === 'syncing') return;
    if (!isOnline) {
      setSyncStatus('offline');
      pushToast({
        tone: 'warning',
        message: 'Você está offline. As alterações estão seguras no IndexedDB local.',
      });
      return;
    }

    const cfg = loadGitHubConfig();
    if (!isGitHubConfigured(cfg)) {
      pushToast({
        tone: 'warning',
        message: 'Configure seu repositório GitHub e PAT em Configurações para sincronizar.',
      });
      return;
    }

    setSyncStatus('syncing');
    const result = await syncWithGitHub(cfg);
    await refreshSyncMeta();

    if (result.ok) {
      setSyncStatus('success');
      pushToast({
        tone: 'success',
        message: `Sync concluído (${result.filesPulled} baixado(s), ${result.filesPushed} enviado(s)).`,
      });
    } else {
      setSyncStatus('error');
      pushToast({
        tone: 'error',
        message: result.error ?? 'Erro ao sincronizar com o GitHub.',
        durationMs: 6000,
      });
    }
  }, [isOnline, pushToast, refreshSyncMeta, syncStatus]);

  const value = useMemo<AppContextValue>(
    () => ({
      settings,
      activeTimer,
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
      openFinishTimerModal,
      sessionModalDraft,
      openManualSessionModal,
      openEditSessionModal,
      closeSessionModal,
      completeTimerAfterSave,
      isOnline,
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
      openFinishTimerModal,
      sessionModalDraft,
      openManualSessionModal,
      openEditSessionModal,
      closeSessionModal,
      completeTimerAfterSave,
      isOnline,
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
