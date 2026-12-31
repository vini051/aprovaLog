import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Bell,
  BellOff,
  CheckSquare,
  Coffee,
  Flame,
  Pause,
  Pencil,
  Play,
  Plus,
  PlusCircle,
  RotateCcw,
  Sun,
  Volume2,
  X,
} from 'lucide-react';
import { db } from '../db/db';
import { formatClockMs } from '../domain/metrics';
import {
  POMODORO_BREAK_MAX_MINUTES,
  POMODORO_BREAK_MIN_MINUTES,
  POMODORO_EXTEND_STEP_MINUTES,
  POMODORO_MAX_PHASE_TARGET_MS,
  POMODORO_PRESETS,
  POMODORO_WORK_MAX_MINUTES,
  POMODORO_WORK_MIN_MINUTES,
  getPomodoroPhaseTargetMs,
  parseStrictMinutesInput,
} from '../domain/pomodoro';
import { STUDY_TYPE_LABELS, type StudyType } from '../types/domain';
import { playPomodoroChime } from '../workers/sound';
import { useAppContext } from '../components/AppContext';
import { ModalBackdrop } from '../components/ModalBackdrop';
import { TopicTreeSelector } from '../components/TopicTreeSelector';

const STUDY_TYPES = Object.keys(STUDY_TYPE_LABELS) as StudyType[];

export function StudyPage() {
  const {
    activeTimer,
    pomodoroDurations,
    displayElapsedMs,
    displayRemainingMs,
    pomodoroPhaseCompleted,
    wakeLockSupported,
    wakeLockEnabled,
    setWakeLockEnabled,
    notificationPermission,
    requestNotifications,
    startTimer,
    pauseTimer,
    discardTimer,
    updateTimerSetup,
    switchTimerMode,
    switchPomodoroPhase,
    setPomodoroOverride,
    extendPomodoroPhase,
    openFinishTimerModal,
    openManualSessionModal,
  } = useAppContext();

  const [editorOpen, setEditorOpen] = useState(false);
  const [workInput, setWorkInput] = useState(String(pomodoroDurations.workMinutes));
  const [breakInput, setBreakInput] = useState(String(pomodoroDurations.breakMinutes));
  const [editorError, setEditorError] = useState<string | null>(null);

  const exams =
    useLiveQuery(() => db.exams.filter((e) => e.deleted_at === null).toArray(), [], []) ?? [];
  const subjects =
    useLiveQuery(
      () => db.subjects.filter((s) => s.deleted_at === null && !s.is_archived).toArray(),
      [],
      [],
    ) ?? [];
  const allTopics =
    useLiveQuery(() => db.topics.filter((t) => t.deleted_at === null).toArray(), [], []) ?? [];
  const allExamTopics =
    useLiveQuery(() => db.exam_topics.filter((et) => et.deleted_at === null).toArray(), [], []) ??
    [];

  const subjectTopics = useMemo(
    () =>
      activeTimer.subject_id
        ? allTopics.filter((t) => t.subject_id === activeTimer.subject_id)
        : [],
    [allTopics, activeTimer.subject_id],
  );

  const examTopicsForExam = useMemo(
    () =>
      activeTimer.exam_id
        ? allExamTopics.filter((et) => et.exam_id === activeTimer.exam_id)
        : [],
    [allExamTopics, activeTimer.exam_id],
  );

  const isRunning = activeTimer.status === 'running';
  const isPaused = activeTimer.status === 'paused';
  const isIdle = activeTimer.status === 'idle';
  const isPomodoro = activeTimer.mode === 'pomodoro';

  // Ensure editor closes automatically if timer leaves idle or switches away from Pomodoro
  useEffect(() => {
    if ((!isIdle || !isPomodoro) && editorOpen) {
      setEditorOpen(false);
    }
  }, [isIdle, isPomodoro, editorOpen]);

  const effectiveTargetMs = isPomodoro
    ? isIdle
      ? getPomodoroPhaseTargetMs(activeTimer.pomodoro_phase, pomodoroDurations)
      : activeTimer.phase_target_ms
    : activeTimer.phase_target_ms;

  const isAtMaxTarget = effectiveTargetMs >= POMODORO_MAX_PHASE_TARGET_MS;

  const primaryClockDisplay =
    isPomodoro && displayRemainingMs !== null
      ? formatClockMs(displayRemainingMs)
      : formatClockMs(displayElapsedMs);

  const pomodoroProgress =
    isPomodoro && effectiveTargetMs > 0
      ? Math.min(100, (displayElapsedMs / effectiveTargetMs) * 100)
      : 0;

  const openPomodoroEditor = () => {
    if (!isPomodoro || !isIdle) return;
    setWorkInput(String(pomodoroDurations.workMinutes));
    setBreakInput(String(pomodoroDurations.breakMinutes));
    setEditorError(null);
    setEditorOpen(true);
  };

  const handleApplyPreset = async (workMinutes: number, breakMinutes: number) => {
    setWorkInput(String(workMinutes));
    setBreakInput(String(breakMinutes));
    setEditorError(null);
    await setPomodoroOverride(workMinutes, breakMinutes);
    setEditorOpen(false);
  };

  const handleApplyCustom = async (e: FormEvent) => {
    e.preventDefault();
    const parsedWork = parseStrictMinutesInput(
      workInput,
      POMODORO_WORK_MIN_MINUTES,
      POMODORO_WORK_MAX_MINUTES,
    );
    if (parsedWork === null) {
      setEditorError(
        `Informe um valor inteiro de foco entre ${POMODORO_WORK_MIN_MINUTES} e ${POMODORO_WORK_MAX_MINUTES} minutos.`,
      );
      return;
    }

    const parsedBreak = parseStrictMinutesInput(
      breakInput,
      POMODORO_BREAK_MIN_MINUTES,
      POMODORO_BREAK_MAX_MINUTES,
    );
    if (parsedBreak === null) {
      setEditorError(
        `Informe um valor inteiro de pausa entre ${POMODORO_BREAK_MIN_MINUTES} e ${POMODORO_BREAK_MAX_MINUTES} minutos.`,
      );
      return;
    }

    setEditorError(null);
    await setPomodoroOverride(parsedWork, parsedBreak);
    setEditorOpen(false);
  };

  const handleRestoreDefaults = async () => {
    setEditorError(null);
    await setPomodoroOverride(null, null);
    setEditorOpen(false);
  };

  const statusText = isRunning
    ? isPomodoro
      ? activeTimer.pomodoro_phase === 'work'
        ? 'Em foco (Pomodoro)'
        : 'Em intervalo (Pomodoro)'
      : 'Cronometrando (Livre)'
    : isPaused
      ? 'Pausado'
      : 'Pronto para iniciar';

  const statusTone = isRunning
    ? activeTimer.pomodoro_phase === 'break' && isPomodoro
      ? 'bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/30'
      : 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
    : isPaused
      ? 'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-500/30'
      : 'bg-slate-100 dark:bg-zinc-900 text-slate-600 dark:text-zinc-400 border-slate-200 dark:border-zinc-800';

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">Estudar</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-zinc-400">
            Cronômetro resiliente a recarregamento com Web Worker dedicado para Pomodoro em segundo plano.
          </p>
        </div>

        <button
          id="btn-study-manual-entry"
          type="button"
          onClick={() => openManualSessionModal()}
          className="inline-flex w-full shrink-0 items-center justify-center gap-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-slate-100 dark:bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-slate-900 dark:text-zinc-100 transition hover:bg-slate-200/80 dark:hover:bg-zinc-800 sm:w-auto"
        >
          <PlusCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          Lançamento Manual Retroativo
        </button>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Main Timer Panel */}
        <section className="flex min-w-0 flex-col justify-between rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-4 sm:p-6 lg:col-span-7">
          <div>
            {/* Mode Switcher & Phase Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="grid w-full grid-cols-2 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-950 p-1 text-xs sm:inline-flex sm:w-auto">
                <button
                  id="timer-mode-free"
                  type="button"
                  onClick={() => void switchTimerMode('free')}
                  className={`rounded-lg px-3 py-1.5 font-medium transition sm:px-3.5 ${
                    !isPomodoro
                      ? 'bg-white shadow-xs dark:bg-zinc-800 text-slate-900 dark:text-zinc-50'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                  }`}
                >
                  Modo Livre
                </button>
                <button
                  id="timer-mode-pomodoro"
                  type="button"
                  onClick={() => void switchTimerMode('pomodoro')}
                  className={`tabular-nums truncate rounded-lg px-2.5 py-1.5 font-medium transition sm:px-3.5 ${
                    isPomodoro
                      ? 'bg-white shadow-xs dark:bg-zinc-800 text-slate-900 dark:text-zinc-50'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                  }`}
                >
                  Pomodoro ({pomodoroDurations.workMinutes}/{pomodoroDurations.breakMinutes}m)
                </button>
              </div>

              <span
                className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-medium ${statusTone}`}
              >
                {statusText}
              </span>
            </div>

            {isPomodoro && (
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void switchPomodoroPhase('work')}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium tabular-nums transition ${
                    activeTimer.pomodoro_phase === 'work'
                      ? 'border-emerald-300 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950/60 text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <Flame className="h-3.5 w-3.5" />
                  Foco ({pomodoroDurations.workMinutes}m)
                </button>
                <button
                  type="button"
                  onClick={() => void switchPomodoroPhase('break')}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium tabular-nums transition ${
                    activeTimer.pomodoro_phase === 'break'
                      ? 'border-sky-300 dark:border-sky-500/40 bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300'
                      : 'border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950/60 text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <Coffee className="h-3.5 w-3.5" />
                  Pausa ({pomodoroDurations.breakMinutes}m)
                </button>
              </div>
            )}

            {/* Giant Tabular Clock */}
            <div className="my-8 flex flex-col items-center justify-center text-center sm:my-10">
              {isPomodoro && isIdle ? (
                <button
                  id="timer-clock-display"
                  type="button"
                  onClick={openPomodoroEditor}
                  title="Clique para ajustar a duração desta sessão"
                  aria-label={`Tempo do Pomodoro ${primaryClockDisplay}. Clique para ajustar a duração desta sessão`}
                  className="font-mono-tabular group max-w-full cursor-pointer rounded-2xl px-3 py-1 text-5xl font-semibold tracking-tight text-slate-900 transition hover:bg-slate-100/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:text-zinc-50 dark:hover:bg-zinc-800/60 sm:text-7xl"
                >
                  {primaryClockDisplay}
                </button>
              ) : (
                <div
                  id="timer-clock-display"
                  className="font-mono-tabular max-w-full text-5xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50 sm:text-7xl"
                >
                  {primaryClockDisplay}
                </div>
              )}

              {/* In-place Pomodoro Session Duration Pill (idle) or +5 min Extension (running/paused) */}
              {isPomodoro && isIdle && (
                <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2">
                  <button
                    id="btn-pomodoro-edit-duration"
                    type="button"
                    onClick={openPomodoroEditor}
                    className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-600 tabular-nums transition hover:border-emerald-400/70 hover:bg-emerald-50/70 hover:text-emerald-800 dark:border-zinc-800 dark:bg-zinc-950/70 dark:text-zinc-300 dark:hover:border-emerald-500/40 dark:hover:bg-emerald-500/10 dark:hover:text-emerald-200"
                  >
                    <span>
                      Foco {pomodoroDurations.workMinutes}m • Pausa {pomodoroDurations.breakMinutes}m
                    </span>
                    <Pencil className="h-3 w-3 shrink-0 opacity-70" />
                  </button>

                  {pomodoroDurations.isOverridden && (
                    <span
                      id="badge-pomodoro-custom"
                      className="inline-flex items-center rounded-full border border-amber-300/80 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-300"
                    >
                      Personalizado
                    </span>
                  )}
                </div>
              )}

              {isPomodoro && (isRunning || isPaused) && (
                <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2">
                  <button
                    id="btn-pomodoro-extend-5m"
                    type="button"
                    disabled={isAtMaxTarget}
                    onClick={() => void extendPomodoroPhase(POMODORO_EXTEND_STEP_MINUTES)}
                    title={
                      isAtMaxTarget
                        ? 'Limite máximo de 240 minutos atingido'
                        : 'Estender o bloco atual em +5 minutos'
                    }
                    className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700 tabular-nums transition hover:border-emerald-400/70 hover:bg-emerald-50/70 hover:text-emerald-800 disabled:cursor-not-allowed disabled:opacity-45 dark:border-zinc-800 dark:bg-zinc-950/70 dark:text-zinc-300 dark:hover:border-emerald-500/40 dark:hover:bg-emerald-500/10 dark:hover:text-emerald-200"
                  >
                    <Plus className="h-3 w-3 shrink-0" />
                    5 min
                  </button>

                  {pomodoroDurations.isOverridden && (
                    <span className="inline-flex items-center rounded-full border border-amber-300/80 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-300">
                      Personalizado
                    </span>
                  )}
                </div>
              )}

              {isPomodoro && (
                <div className="mt-4 w-full max-w-sm">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/85 dark:bg-zinc-800">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        activeTimer.pomodoro_phase === 'work'
                          ? 'bg-emerald-500'
                          : 'bg-sky-400'
                      }`}
                      style={{ width: `${pomodoroProgress}%` }}
                    />
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs text-slate-500 dark:text-zinc-500 tabular-nums">
                    <span>Decorrido: {formatClockMs(displayElapsedMs)}</span>
                    <span>Alvo: {formatClockMs(effectiveTargetMs)}</span>
                  </div>
                </div>
              )}

              {pomodoroPhaseCompleted && isPomodoro && (
                <div className="mt-4 rounded-xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/80 dark:bg-emerald-500/10 px-4 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  {activeTimer.pomodoro_phase === 'work'
                    ? 'Bloco de foco concluído! Inicie uma pausa ou finalize a sessão.'
                    : 'Pausa encerrada! Alterne para Foco para continuar estudando.'}
                </div>
              )}
            </div>

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center justify-center gap-3">
              {!isRunning ? (
                <button
                  id="btn-timer-start"
                  type="button"
                  onClick={() => void startTimer()}
                  className="inline-flex min-w-[148px] items-center justify-center gap-2 rounded-xl bg-emerald-600 dark:bg-emerald-500 px-6 py-3 text-sm font-semibold text-white dark:text-zinc-950 transition hover:bg-emerald-500 dark:hover:bg-emerald-400"
                >
                  <Play className="h-4 w-4 fill-current" />
                  {isPaused ? 'Retomar' : 'Iniciar'}
                </button>
              ) : (
                <button
                  id="btn-timer-pause"
                  type="button"
                  onClick={() => void pauseTimer()}
                  className="inline-flex min-w-[148px] items-center justify-center gap-2 rounded-xl bg-amber-500 dark:bg-amber-400 px-6 py-3 text-sm font-semibold text-white dark:text-zinc-950 transition hover:bg-amber-400 dark:hover:bg-amber-300"
                >
                  <Pause className="h-4 w-4 fill-current" />
                  Pausar
                </button>
              )}

              {(!isIdle || displayElapsedMs > 0) && (
                <>
                  <button
                    id="btn-timer-finish"
                    type="button"
                    onClick={openFinishTimerModal}
                    className="inline-flex items-center gap-2 rounded-xl border border-emerald-300 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-500/12 px-5 py-3 text-sm font-semibold text-emerald-700 dark:text-emerald-300 transition hover:bg-emerald-100 dark:hover:bg-emerald-500/20"
                  >
                    <CheckSquare className="h-4 w-4" />
                    Finalizar Sessão
                  </button>

                  <button
                    id="btn-timer-reset"
                    type="button"
                    onClick={() => void discardTimer()}
                    title="Zerar cronômetro"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-4 py-3 text-sm font-medium text-slate-600 dark:text-zinc-400 transition hover:border-slate-300 dark:hover:border-zinc-700 hover:text-slate-900 dark:hover:text-zinc-200"
                  >
                    <RotateCcw className="h-4 w-4" />
                    Zerar
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Utility toggles bar */}
          <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 dark:border-zinc-800/80 pt-4 text-xs">
            <label className="inline-flex cursor-pointer items-center gap-2 text-slate-700 dark:text-zinc-300">
              <input
                type="checkbox"
                checked={wakeLockEnabled}
                disabled={!wakeLockSupported}
                onChange={(e) => setWakeLockEnabled(e.target.checked)}
                className="h-4 w-4 shrink-0 rounded border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 accent-emerald-500 disabled:opacity-40"
              />
              <Sun className="h-3.5 w-3.5 shrink-0 text-slate-600 dark:text-zinc-400" />
              <span>
                Manter tela ativa
                {!wakeLockSupported && (
                  <span className="ml-1 text-slate-500 dark:text-zinc-500">(indisponível neste navegador)</span>
                )}
              </span>
            </label>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => playPomodoroChime('work')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-slate-600 dark:text-zinc-400 transition hover:text-slate-900 dark:hover:text-zinc-200"
                title="Testar alerta sonoro (Web Audio API)"
              >
                <Volume2 className="h-3.5 w-3.5" />
                Testar som
              </button>

              {notificationPermission !== 'unsupported' && (
                <button
                  type="button"
                  onClick={() => void requestNotifications()}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 transition ${
                    notificationPermission === 'granted'
                      ? 'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/80 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                  }`}
                >
                  {notificationPermission === 'granted' ? (
                    <Bell className="h-3.5 w-3.5" />
                  ) : (
                    <BellOff className="h-3.5 w-3.5" />
                  )}
                  {notificationPermission === 'granted'
                    ? 'Notificações ativas'
                    : 'Ativar notificações'}
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Session Context Configuration Panel */}
        <section className="min-w-0 space-y-4 rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-4 sm:p-5 lg:col-span-5">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">Contexto da Sessão Atual</h2>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400">
              Pré-preenchido automaticamente ao clicar em Finalizar Sessão.
            </p>
          </div>

          <div className="space-y-3.5">
            <div className="min-w-0">
              <label
                htmlFor="timer-exam-select"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Edital (Opcional)
              </label>
              <select
                id="timer-exam-select"
                value={activeTimer.exam_id ?? ''}
                onChange={(e) => void updateTimerSetup({ exam_id: e.target.value || null })}
                className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="">Sem edital específico</option>
                {activeTimer.exam_id && !exams.some((e) => e.id === activeTimer.exam_id) && (
                  <option value={activeTimer.exam_id}>Edital removido</option>
                )}
                {exams.map((exam) => (
                  <option key={exam.id} value={exam.id}>
                    {exam.name} {exam.board ? `(${exam.board})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0">
              <label
                htmlFor="timer-subject-select"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Disciplina
              </label>
              <select
                id="timer-subject-select"
                value={activeTimer.subject_id ?? ''}
                onChange={(e) =>
                  void updateTimerSetup({
                    subject_id: e.target.value || null,
                    selected_topic_ids: [],
                  })
                }
                className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="">Selecione uma disciplina...</option>
                {activeTimer.subject_id &&
                  !subjects.some((s) => s.id === activeTimer.subject_id) && (
                    <option value={activeTimer.subject_id}>Disciplina removida/arquivada</option>
                  )}
                {subjects.map((subj) => (
                  <option key={subj.id} value={subj.id}>
                    {subj.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400">
                Tipo de Estudo
              </span>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {STUDY_TYPES.map((st) => {
                  const active = activeTimer.study_type === st;
                  return (
                    <button
                      key={st}
                      type="button"
                      onClick={() => void updateTimerSetup({ study_type: st })}
                      className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                        active
                          ? 'border-emerald-500/50 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                          : 'border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950/70 text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      {STUDY_TYPE_LABELS[st]}
                    </button>
                  );
                })}
              </div>
            </div>

            {activeTimer.subject_id && (
              <div>
                <span className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400">
                  Assuntos ({activeTimer.selected_topic_ids.length} selecionado
                  {activeTimer.selected_topic_ids.length === 1 ? '' : 's'})
                </span>
                <TopicTreeSelector
                  topics={subjectTopics}
                  examTopics={examTopicsForExam}
                  selectedTopicIds={activeTimer.selected_topic_ids}
                  onChange={(nextIds) => void updateTimerSetup({ selected_topic_ids: nextIds })}
                  maxHeightClass="max-h-52"
                />
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Compact In-Place Pomodoro Session Duration Popover / Modal (idle only) */}
      {editorOpen && isPomodoro && isIdle && (
        <ModalBackdrop
          onClose={() => setEditorOpen(false)}
          ariaLabelledBy="pomodoro-override-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
        >
          <div className="flex max-h-[90dvh] w-full max-w-[min(22rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950">
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-4 py-3.5 dark:border-zinc-800">
              <div className="min-w-0">
                <h2
                  id="pomodoro-override-title"
                  className="text-sm font-semibold text-slate-900 dark:text-zinc-100"
                >
                  Duração desta sessão
                </h2>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-zinc-400">
                  Ajuste rápido apenas para esta sessão (não altera o padrão global).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                aria-label="Fechar ajuste de duração"
                className="shrink-0 rounded-lg p-1 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleApplyCustom(e)}
              className="flex-1 space-y-4 overflow-x-hidden overflow-y-auto p-4"
            >
              {/* 1-tap Presets */}
              <div>
                <span className="mb-1.5 block text-[11px] font-medium text-slate-600 dark:text-zinc-400">
                  Presets rápidos (foco/pausa)
                </span>
                <div className="grid grid-cols-4 gap-1.5">
                  {POMODORO_PRESETS.map((preset) => {
                    const isActivePreset =
                      pomodoroDurations.workMinutes === preset.workMinutes &&
                      pomodoroDurations.breakMinutes === preset.breakMinutes;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          void handleApplyPreset(preset.workMinutes, preset.breakMinutes)
                        }
                        className={`font-mono-tabular rounded-xl border px-2 py-2 text-xs font-semibold transition ${
                          isActivePreset
                            ? 'border-emerald-500 bg-emerald-50 text-emerald-800 dark:border-emerald-500/60 dark:bg-emerald-500/15 dark:text-emerald-200'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:bg-slate-100 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-300 dark:hover:border-zinc-700 dark:hover:text-zinc-100'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Custom numeric inputs */}
              <div className="grid grid-cols-2 gap-3">
                <div className="min-w-0">
                  <label
                    htmlFor="pomodoro-override-work"
                    className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
                  >
                    Foco (min)
                  </label>
                  <input
                    id="pomodoro-override-work"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={workInput}
                    onChange={(e) => {
                      setWorkInput(e.target.value.replace(/\D+/g, ''));
                      setEditorError(null);
                    }}
                    placeholder="50"
                    className="font-mono-tabular w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                  <span className="mt-1 block text-[10px] text-slate-400 dark:text-zinc-500 tabular-nums">
                    {POMODORO_WORK_MIN_MINUTES} a {POMODORO_WORK_MAX_MINUTES} min
                  </span>
                </div>

                <div className="min-w-0">
                  <label
                    htmlFor="pomodoro-override-break"
                    className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
                  >
                    Pausa (min)
                  </label>
                  <input
                    id="pomodoro-override-break"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={breakInput}
                    onChange={(e) => {
                      setBreakInput(e.target.value.replace(/\D+/g, ''));
                      setEditorError(null);
                    }}
                    placeholder="10"
                    className="font-mono-tabular w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                  <span className="mt-1 block text-[10px] text-slate-400 dark:text-zinc-500 tabular-nums">
                    {POMODORO_BREAK_MIN_MINUTES} a {POMODORO_BREAK_MAX_MINUTES} min
                  </span>
                </div>
              </div>

              {editorError && (
                <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                  {editorError}
                </p>
              )}

              <div className="flex flex-col gap-2 border-t border-slate-200 pt-3 dark:border-zinc-800">
                <button
                  id="btn-pomodoro-override-apply"
                  type="submit"
                  className="inline-flex w-full items-center justify-center rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                >
                  Aplicar
                </button>

                {pomodoroDurations.isOverridden && (
                  <button
                    id="btn-pomodoro-override-restore"
                    type="button"
                    onClick={() => void handleRestoreDefaults()}
                    className="inline-flex w-full items-center justify-center rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-600 tabular-nums transition hover:bg-slate-100 hover:text-slate-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                  >
                    Restaurar padrão ({pomodoroDurations.defaultWorkMinutes}m/
                    {pomodoroDurations.defaultBreakMinutes}m)
                  </button>
                )}
              </div>
            </form>
          </div>
        </ModalBackdrop>
      )}
    </div>
  );
}
