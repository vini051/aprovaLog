import { useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Bell,
  BellOff,
  CheckSquare,
  Coffee,
  Flame,
  Pause,
  Play,
  PlusCircle,
  RotateCcw,
  Sun,
  Volume2,
} from 'lucide-react';
import { db } from '../db/db';
import { formatClockMs } from '../domain/metrics';
import { STUDY_TYPE_LABELS, type StudyType } from '../types/domain';
import { playPomodoroChime } from '../workers/sound';
import { useAppContext } from '../components/AppContext';
import { TopicTreeSelector } from '../components/TopicTreeSelector';

const STUDY_TYPES = Object.keys(STUDY_TYPE_LABELS) as StudyType[];

export function StudyPage() {
  const {
    settings,
    activeTimer,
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
    openFinishTimerModal,
    openManualSessionModal,
  } = useAppContext();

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

  const primaryClockDisplay =
    isPomodoro && displayRemainingMs !== null
      ? formatClockMs(displayRemainingMs)
      : formatClockMs(displayElapsedMs);

  const pomodoroProgress =
    isPomodoro && activeTimer.phase_target_ms > 0
      ? Math.min(100, (displayElapsedMs / activeTimer.phase_target_ms) * 100)
      : 0;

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
                  Pomodoro ({settings.pomodoro_work_minutes}/{settings.pomodoro_break_minutes}m)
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
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                    activeTimer.pomodoro_phase === 'work'
                      ? 'border-emerald-300 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950/60 text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <Flame className="h-3.5 w-3.5" />
                  Foco ({settings.pomodoro_work_minutes}m)
                </button>
                <button
                  type="button"
                  onClick={() => void switchPomodoroPhase('break')}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                    activeTimer.pomodoro_phase === 'break'
                      ? 'border-sky-300 dark:border-sky-500/40 bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300'
                      : 'border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950/60 text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <Coffee className="h-3.5 w-3.5" />
                  Pausa ({settings.pomodoro_break_minutes}m)
                </button>
              </div>
            )}

            {/* Giant Tabular Clock */}
            <div className="my-8 flex flex-col items-center justify-center text-center sm:my-10">
              <div
                id="timer-clock-display"
                className="font-mono-tabular max-w-full text-5xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50 sm:text-7xl"
              >
                {primaryClockDisplay}
              </div>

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
                    <span>Alvo: {formatClockMs(activeTimer.phase_target_ms)}</span>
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
    </div>
  );
}
