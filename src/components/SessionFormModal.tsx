import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { AlertTriangle, CalendarClock, Check, Layers, ListTree, X } from 'lucide-react';
import { db } from '../db/db';
import {
  applySessionReviewActions,
  createStudySession,
  updateStudySession,
} from '../db/repositories';
import { calculateQuestionMetrics, formatPercent } from '../domain/metrics';
import {
  buildInitialReviewPlan,
  calculateNextReview,
  extractTopicAccuracyFromSession,
} from '../domain/reviewEngine';
import {
  detectSessionBeforeActiveRound,
  resolveDefaultManualSessionExamId,
  resolveDefaultManualSessionSubjectId,
} from '../domain/sessionDefaults';
import {
  formatLocalDateTimeBr,
  parseLocalDateTimeInput,
  toLocalDateKey,
  toLocalDateTimeInputValue,
} from '../domain/streak';
import { loadLastExamId, saveLastExamId } from '../services/localStore';
import {
  STUDY_TYPE_LABELS,
  type QuestionsMode,
  type SpacedReview,
  type StudyType,
  type TopicEntry,
} from '../types/domain';
import { useAppContext, type SessionModalDraft } from './AppContext';
import { ModalBackdrop } from './ModalBackdrop';
import { TopicTreeSelector } from './TopicTreeSelector';

function secondsToHhMm(totalSeconds: number): { hours: string; minutes: string } {
  const safe = Math.max(0, Math.round(totalSeconds / 60));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return {
    hours: String(h).padStart(2, '0'),
    minutes: String(m).padStart(2, '0'),
  };
}

function formatDateBr(dateKey: string): string {
  const parts = dateKey.split('-');
  if (parts.length !== 3) return dateKey;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

interface TopicQuestionDraft {
  correct: number;
  wrong: number;
  blank: number;
}

const STUDY_TYPES = Object.keys(STUDY_TYPE_LABELS) as StudyType[];

export function SessionFormModal() {
  const {
    settings,
    sessionModalDraft,
    closeSessionModal,
    completeTimerAfterSave,
    pushToast,
  } = useAppContext();

  const examsRaw = useLiveQuery(
    () => db.exams.filter((e) => e.deleted_at === null).toArray(),
    [],
  );
  const subjects =
    useLiveQuery(
      () => db.subjects.filter((s) => s.deleted_at === null && !s.is_archived).toArray(),
      [],
      [],
    ) ?? [];
  const allTopics =
    useLiveQuery(
      () => db.topics.filter((t) => t.deleted_at === null).toArray(),
      [],
      [],
    ) ?? [];
  const allExamTopics =
    useLiveQuery(
      () => db.exam_topics.filter((et) => et.deleted_at === null).toArray(),
      [],
      [],
    ) ?? [];
  const pendingReviews =
    useLiveQuery(
      () =>
        db.spaced_reviews
          .filter((r) => r.deleted_at === null && r.status === 'pending')
          .toArray(),
      [],
      [],
    ) ?? [];
  const allSessionsRaw = useLiveQuery(
    () => db.study_sessions.filter((s) => s.deleted_at === null).toArray(),
    [],
  );
  const studyCycles =
    useLiveQuery(
      () => db.study_cycles.filter((c) => c.deleted_at === null).toArray(),
      [],
      [],
    ) ?? [];
  const cycleItems =
    useLiveQuery(
      () => db.cycle_items.filter((i) => i.deleted_at === null).toArray(),
      [],
      [],
    ) ?? [];

  const exams = useMemo(() => examsRaw ?? [], [examsRaw]);
  const allSessions = useMemo(() => allSessionsRaw ?? [], [allSessionsRaw]);

  const [examId, setExamId] = useState<string>('');
  const [subjectId, setSubjectId] = useState<string>('');
  const [studyType, setStudyType] = useState<StudyType>('theory_pdf');
  const [startedLocal, setStartedLocal] = useState<string>('');
  const [durationHours, setDurationHours] = useState<string>('01');
  const [durationMinutes, setDurationMinutes] = useState<string>('00');
  const [pagesRead, setPagesRead] = useState<string>('');
  const [notes, setNotes] = useState<string>('');

  const [selectedTopicIds, setSelectedTopicIds] = useState<string[]>([]);
  const [questionsMode, setQuestionsMode] = useState<QuestionsMode>('by_topic');
  const [topicQuestions, setTopicQuestions] = useState<Record<string, TopicQuestionDraft>>({});
  const [aggCorrect, setAggCorrect] = useState<number>(0);
  const [aggWrong, setAggWrong] = useState<number>(0);
  const [aggBlank, setAggBlank] = useState<number>(0);

  // Phase 2 spaced reviews toggles on create
  const [completePendingReview, setCompletePendingReview] = useState<boolean>(false);
  const [scheduleNewReviews, setScheduleNewReviews] = useState<boolean>(
    settings.auto_schedule_reviews,
  );
  // Optional cycle round cutoff rewind for retroactive sessions
  const [rewindActiveCycleRound, setRewindActiveCycleRound] = useState<boolean>(false);
  const [saving, setSaving] = useState(false);

  const hydratedDraftRef = useRef<SessionModalDraft | null>(null);
  const userTouchedExamRef = useRef<boolean>(false);

  // Hydrate modal form strictly once per opened draft (prevents background sync from wiping user input)
  useEffect(() => {
    if (!sessionModalDraft) {
      hydratedDraftRef.current = null;
      userTouchedExamRef.current = false;
      return;
    }
    if (hydratedDraftRef.current === sessionModalDraft) {
      return;
    }
    hydratedDraftRef.current = sessionModalDraft;
    userTouchedExamRef.current = false;
    setRewindActiveCycleRound(false);

    if (sessionModalDraft.mode === 'edit' && sessionModalDraft.editingSession) {
      const s = sessionModalDraft.editingSession;
      setExamId(s.exam_id ?? '');
      setSubjectId(s.subject_id);
      setStudyType(s.study_type);
      setStartedLocal(toLocalDateTimeInputValue(s.started_at_utc));
      const hhmm = secondsToHhMm(s.duration_seconds);
      setDurationHours(hhmm.hours);
      setDurationMinutes(hhmm.minutes);
      setPagesRead(s.pages_read !== null ? String(s.pages_read) : '');
      setNotes(s.notes);

      const tIds = s.topic_entries.map((te) => te.topic_id);
      setSelectedTopicIds(tIds);
      setQuestionsMode(s.questions_mode);

      const map: Record<string, TopicQuestionDraft> = {};
      for (const te of s.topic_entries) {
        map[te.topic_id] = {
          correct: te.questions_correct,
          wrong: te.questions_wrong,
          blank: te.questions_blank,
        };
      }
      setTopicQuestions(map);
      setAggCorrect(s.aggregate_questions_correct);
      setAggWrong(s.aggregate_questions_wrong);
      setAggBlank(s.aggregate_questions_blank);
      setCompletePendingReview(false);
      setScheduleNewReviews(false);
      return;
    }

    const defaultExam = resolveDefaultManualSessionExamId({
      explicitExamId: sessionModalDraft.initialExamId,
      sessions: allSessions,
      exams,
      savedLastExamId: loadLastExamId(),
    });
    const defaultSubject = resolveDefaultManualSessionSubjectId(
      sessionModalDraft.initialSubjectId,
    );
    const initTopics = sessionModalDraft.initialTopicIds ?? [];
    const initType = sessionModalDraft.initialStudyType ?? 'theory_pdf';

    setExamId(defaultExam);
    setSubjectId(defaultSubject);
    setStudyType(initType);
    setStartedLocal(
      toLocalDateTimeInputValue(
        sessionModalDraft.initialStartedAtUtc ?? new Date().toISOString(),
      ),
    );
    const hhmm = secondsToHhMm(sessionModalDraft.initialDurationSeconds ?? 3600);
    setDurationHours(hhmm.hours);
    setDurationMinutes(hhmm.minutes);
    setPagesRead('');
    setNotes('');
    setSelectedTopicIds(initTopics);
    setQuestionsMode(initTopics.length === 0 ? 'aggregate' : 'by_topic');
    setTopicQuestions({});
    setAggCorrect(0);
    setAggWrong(0);
    setAggBlank(0);
    setCompletePendingReview(
      initType === 'review' || Boolean(sessionModalDraft.targetReviewId),
    );
    setScheduleNewReviews(settings.auto_schedule_reviews);
  }, [sessionModalDraft, exams, allSessions, settings.auto_schedule_reviews]);

  // Lazily fill default exam ONLY if liveQueries resolve right after opening and user hasn't touched Exam yet
  useEffect(() => {
    if (
      !sessionModalDraft ||
      sessionModalDraft.mode === 'edit' ||
      sessionModalDraft.initialExamId !== undefined ||
      userTouchedExamRef.current ||
      examId !== '' ||
      examsRaw === undefined ||
      allSessionsRaw === undefined
    ) {
      return;
    }
    const resolved = resolveDefaultManualSessionExamId({
      explicitExamId: undefined,
      sessions: allSessions,
      exams,
      savedLastExamId: loadLastExamId(),
    });
    if (resolved) {
      setExamId(resolved);
    }
  }, [sessionModalDraft, examId, examsRaw, allSessionsRaw, exams, allSessions]);

  // Auto-enable pending review completion when user switches studyType to 'review'
  useEffect(() => {
    if (sessionModalDraft && sessionModalDraft.mode !== 'edit' && studyType === 'review') {
      setCompletePendingReview(true);
    }
  }, [studyType, sessionModalDraft]);

  // Detect whether selected session date/time predates the active cycle's current round cutoff
  const sessionStartedIsoPreview = useMemo(() => {
    const dt = parseLocalDateTimeInput(startedLocal);
    return dt ? dt.toISOString() : null;
  }, [startedLocal]);

  const retroactiveRoundConflict = useMemo(
    () =>
      detectSessionBeforeActiveRound({
        cycles: studyCycles,
        cycleItems,
        subjectId,
        examId: examId || null,
        sessionStartedAtUtc: sessionStartedIsoPreview,
      }),
    [studyCycles, cycleItems, subjectId, examId, sessionStartedIsoPreview],
  );

  const subjectTopics = useMemo(
    () => allTopics.filter((t) => t.subject_id === subjectId),
    [allTopics, subjectId],
  );

  const examTopicsForExam = useMemo(
    () => (examId ? allExamTopics.filter((et) => et.exam_id === examId) : []),
    [allExamTopics, examId],
  );

  const topicNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of subjectTopics) {
      map.set(t.id, t.name);
    }
    return map;
  }, [subjectTopics]);

  const pendingByTopicId = useMemo(() => {
    const map = new Map<string, SpacedReview>();
    for (const r of pendingReviews) {
      if (!map.has(r.topic_id)) {
        map.set(r.topic_id, r);
      }
    }
    return map;
  }, [pendingReviews]);

  const effectiveQuestionsMode: QuestionsMode =
    selectedTopicIds.length === 0
      ? 'aggregate'
      : selectedTopicIds.length === 1
        ? 'by_topic'
        : questionsMode;

  const liveMetrics = useMemo(() => {
    if (effectiveQuestionsMode === 'aggregate') {
      return calculateQuestionMetrics(aggCorrect, aggWrong, aggBlank);
    }
    let c = 0;
    let w = 0;
    let b = 0;
    for (const id of selectedTopicIds) {
      const q = topicQuestions[id];
      if (q) {
        c += q.correct;
        w += q.wrong;
        b += q.blank;
      }
    }
    return calculateQuestionMetrics(c, w, b);
  }, [effectiveQuestionsMode, aggCorrect, aggWrong, aggBlank, selectedTopicIds, topicQuestions]);

  // Real-time Spaced Review preview for create/finish flows
  const sessionLocalDate = useMemo(() => {
    const dt = parseLocalDateTimeInput(startedLocal);
    return dt ? toLocalDateKey(dt) : toLocalDateKey(new Date());
  }, [startedLocal]);

  const reviewPreview = useMemo(() => {
    if (!sessionModalDraft || sessionModalDraft.mode === 'edit' || selectedTopicIds.length === 0) {
      return { withPending: [], withoutPending: [] };
    }

    const draftTopicEntries: TopicEntry[] = selectedTopicIds.map((tid) => {
      const q = topicQuestions[tid] ?? { correct: 0, wrong: 0, blank: 0 };
      return {
        topic_id: tid,
        questions_correct: effectiveQuestionsMode === 'by_topic' ? q.correct : 0,
        questions_wrong: effectiveQuestionsMode === 'by_topic' ? q.wrong : 0,
        questions_blank: effectiveQuestionsMode === 'by_topic' ? q.blank : 0,
      };
    });

    const withPending: Array<{
      topicId: string;
      topicName: string;
      review: SpacedReview;
      accuracyPct: number | null;
      nextDate: string;
      nextInterval: number;
    }> = [];

    const withoutPending: Array<{
      topicId: string;
      topicName: string;
      initialDate: string;
      initialInterval: number;
    }> = [];

    const initialPlan = buildInitialReviewPlan(sessionLocalDate, settings);

    for (const tid of selectedTopicIds) {
      const name = topicNameMap.get(tid) ?? 'Assunto selecionado';
      const pending = pendingByTopicId.get(tid);
      if (pending) {
        const { accuracyPct } = extractTopicAccuracyFromSession(
          {
            questions_mode: effectiveQuestionsMode,
            topic_entries: draftTopicEntries,
          },
          tid,
          settings.review_scoring_basis,
        );
        const plan = calculateNextReview(pending, sessionLocalDate, accuracyPct, settings);
        withPending.push({
          topicId: tid,
          topicName: name,
          review: pending,
          accuracyPct,
          nextDate: plan.scheduled_for_date,
          nextInterval: plan.interval_days,
        });
      } else {
        withoutPending.push({
          topicId: tid,
          topicName: name,
          initialDate: initialPlan.scheduled_for_date,
          initialInterval: initialPlan.interval_days,
        });
      }
    }

    return { withPending, withoutPending };
  }, [
    sessionModalDraft,
    selectedTopicIds,
    topicQuestions,
    effectiveQuestionsMode,
    sessionLocalDate,
    settings,
    topicNameMap,
    pendingByTopicId,
  ]);

  if (!sessionModalDraft) return null;

  const handleSubjectChange = (nextSubjectId: string) => {
    setSubjectId(nextSubjectId);
    setSelectedTopicIds([]);
    setTopicQuestions({});
  };

  const handleTopicsChange = (nextIds: string[]) => {
    if (selectedTopicIds.length === 0 && nextIds.length === 1 && (aggCorrect || aggWrong || aggBlank)) {
      setTopicQuestions({
        [nextIds[0]]: { correct: aggCorrect, wrong: aggWrong, blank: aggBlank },
      });
      setAggCorrect(0);
      setAggWrong(0);
      setAggBlank(0);
    }
    setSelectedTopicIds(nextIds);
    if (nextIds.length === 1) {
      setQuestionsMode('by_topic');
    } else if (nextIds.length === 0) {
      setQuestionsMode('aggregate');
    }
  };

  const updateTopicQuestion = (
    topicId: string,
    field: keyof TopicQuestionDraft,
    raw: string,
  ) => {
    const val = Math.max(0, Math.floor(Number(raw) || 0));
    setTopicQuestions((prev) => ({
      ...prev,
      [topicId]: {
        correct: prev[topicId]?.correct ?? 0,
        wrong: prev[topicId]?.wrong ?? 0,
        blank: prev[topicId]?.blank ?? 0,
        [field]: val,
      },
    }));
  };

  const applyQuickMinutes = (mins: number) => {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    setDurationHours(String(h).padStart(2, '0'));
    setDurationMinutes(String(m).padStart(2, '0'));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!subjectId) {
      pushToast({
        tone: 'warning',
        message: 'Selecione uma disciplina (ou cadastre uma em Editais & Matérias).',
      });
      return;
    }

    const h = Math.max(0, Math.floor(Number(durationHours) || 0));
    const m = Math.max(0, Math.min(59, Math.floor(Number(durationMinutes) || 0)));
    const totalSeconds =
      sessionModalDraft.mode === 'finish_timer' &&
      sessionModalDraft.initialDurationSeconds !== undefined &&
      h * 3600 + m * 60 === Math.round(sessionModalDraft.initialDurationSeconds / 60) * 60
        ? sessionModalDraft.initialDurationSeconds
        : h * 3600 + m * 60;

    if (totalSeconds <= 0) {
      pushToast({ tone: 'warning', message: 'Informe uma duração maior que zero.' });
      return;
    }

    const parsedDate = parseLocalDateTimeInput(startedLocal);
    const startedAtUtc = parsedDate ? parsedDate.toISOString() : new Date().toISOString();

    const parsedPages = pagesRead.trim() === '' ? null : Math.max(0, Math.floor(Number(pagesRead) || 0));

    const topicEntries: TopicEntry[] = selectedTopicIds.map((tid) => {
      if (effectiveQuestionsMode === 'by_topic') {
        const q = topicQuestions[tid] ?? { correct: 0, wrong: 0, blank: 0 };
        return {
          topic_id: tid,
          questions_correct: q.correct,
          questions_wrong: q.wrong,
          questions_blank: q.blank,
        };
      }
      return {
        topic_id: tid,
        questions_correct: 0,
        questions_wrong: 0,
        questions_blank: 0,
      };
    });

    const payload = {
      exam_id: examId || null,
      subject_id: subjectId,
      study_type: studyType,
      started_at_utc: startedAtUtc,
      duration_seconds: totalSeconds,
      pages_read: parsedPages,
      notes: notes.trim(),
      input_source:
        sessionModalDraft.mode === 'edit' && sessionModalDraft.editingSession
          ? sessionModalDraft.editingSession.input_source
          : sessionModalDraft.mode === 'finish_timer'
            ? ('timer' as const)
            : ('manual' as const),
      topic_entries: topicEntries,
      questions_mode: effectiveQuestionsMode,
      aggregate_questions_correct: effectiveQuestionsMode === 'aggregate' ? aggCorrect : 0,
      aggregate_questions_wrong: effectiveQuestionsMode === 'aggregate' ? aggWrong : 0,
      aggregate_questions_blank: effectiveQuestionsMode === 'aggregate' ? aggBlank : 0,
    };

    const rewindCycleId =
      retroactiveRoundConflict && rewindActiveCycleRound
        ? retroactiveRoundConflict.cycle.id
        : null;

    setSaving(true);
    try {
      if (sessionModalDraft.mode === 'edit' && sessionModalDraft.editingSession) {
        await updateStudySession(sessionModalDraft.editingSession.id, payload, { rewindCycleId });
        saveLastExamId(payload.exam_id);
        pushToast({
          tone: 'success',
          message: rewindCycleId
            ? `Sessão atualizada e início da Rodada ${retroactiveRoundConflict?.cycle.current_round} recuado.`
            : 'Sessão atualizada com sucesso.',
        });
      } else {
        const createdSession = await createStudySession(payload, { rewindCycleId });
        saveLastExamId(payload.exam_id);

        const completeIds = completePendingReview
          ? reviewPreview.withPending.map((item) => item.topicId)
          : [];
        const scheduleIds = scheduleNewReviews
          ? reviewPreview.withoutPending.map((item) => item.topicId)
          : [];

        const revRes = await applySessionReviewActions({
          session: createdSession,
          completePendingTopicIds: completeIds,
          scheduleNewTopicIds: scheduleIds,
          targetReviewId: sessionModalDraft.targetReviewId ?? null,
          settings,
        });

        if (sessionModalDraft.mode === 'finish_timer') {
          await completeTimerAfterSave();
        }

        const reviewSuffix =
          revRes.completedCount > 0 || revRes.scheduledCount > 0
            ? ` • ${
                revRes.completedCount > 0
                  ? `${revRes.completedCount} revisão concluída e reagendada`
                  : `${revRes.scheduledCount} revisão agendada`
              }`
            : '';
        const rewindSuffix = rewindCycleId
          ? ` • Início da Rodada ${retroactiveRoundConflict?.cycle.current_round} recuado`
          : '';

        pushToast({
          tone: 'success',
          message: `Sessão de estudo registrada!${reviewSuffix}${rewindSuffix}`,
        });
      }
      closeSessionModal();
    } catch (error) {
      pushToast({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Erro ao salvar sessão.',
      });
    } finally {
      setSaving(false);
    }
  };

  const title =
    sessionModalDraft.mode === 'finish_timer'
      ? 'Finalizar Sessão Cronometrada'
      : sessionModalDraft.mode === 'edit'
        ? 'Editar Sessão de Estudo'
        : 'Lançamento Manual Retroativo';

  return (
    <ModalBackdrop
      onClose={closeSessionModal}
      ariaLabelledBy="session-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-4"
    >
      <div className="flex max-h-[90dvh] w-[calc(100vw-1.5rem)] max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shadow-2xl sm:w-full">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 dark:border-zinc-800 px-4 py-3.5 sm:px-5 sm:py-4">
          <h2 id="session-modal-title" className="min-w-0 truncate text-base font-semibold text-slate-900 dark:text-zinc-100">
            {title}
          </h2>
          <button
            type="button"
            onClick={closeSessionModal}
            aria-label="Fechar modal"
            className="shrink-0 rounded-lg p-1.5 text-slate-600 dark:text-zinc-400 transition hover:bg-slate-200/80 dark:hover:bg-zinc-800 hover:text-slate-900 dark:hover:text-zinc-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 space-y-5 overflow-x-hidden overflow-y-auto p-4 sm:p-5">
          {/* Row 1: Date/Time + Duration (hh:mm) */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label
                htmlFor="session-started-at"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Data e Hora de Início
              </label>
              <input
                id="session-started-at"
                type="datetime-local"
                required
                value={startedLocal}
                onChange={(e) => setStartedLocal(e.target.value)}
                className="font-mono-tabular w-full min-w-0 max-w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-3 py-2 text-sm text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="min-w-0">
              <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400">
                Duração Líquida (hh:mm)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex shrink-0 items-center rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-2.5 py-1.5 focus-within:border-emerald-500">
                  <input
                    id="session-duration-hours"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={23}
                    value={durationHours}
                    onChange={(e) => setDurationHours(e.target.value)}
                    aria-label="Horas"
                    className="font-mono-tabular w-10 bg-transparent text-center text-sm font-semibold text-slate-900 dark:text-zinc-100 focus:outline-none"
                  />
                  <span className="text-xs font-medium text-slate-500 dark:text-zinc-500">h</span>
                  <span className="mx-1 text-slate-400 dark:text-zinc-600">:</span>
                  <input
                    id="session-duration-minutes"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={59}
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(e.target.value)}
                    aria-label="Minutos"
                    className="font-mono-tabular w-10 bg-transparent text-center text-sm font-semibold text-slate-900 dark:text-zinc-100 focus:outline-none"
                  />
                  <span className="text-xs font-medium text-slate-500 dark:text-zinc-500">m</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {[30, 50, 60, 90, 120].map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => applyQuickMinutes(mins)}
                      className="tabular-nums rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-100/80 dark:bg-zinc-900/70 px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-zinc-400 transition hover:border-slate-300 dark:hover:border-zinc-700 hover:text-slate-900 dark:hover:text-zinc-100"
                    >
                      {mins >= 60
                        ? `${Math.floor(mins / 60)}h${mins % 60 ? mins % 60 : ''}`
                        : `${mins}m`}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Row 2: Exam (optional) + Subject (required) */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label
                htmlFor="session-exam"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Edital (Opcional)
              </label>
              <select
                id="session-exam"
                value={examId}
                onChange={(e) => {
                  userTouchedExamRef.current = true;
                  setExamId(e.target.value);
                }}
                className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-3 py-2 text-sm text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="">Sem edital específico</option>
                {examId && !exams.some((e) => e.id === examId) && (
                  <option value={examId}>Edital removido</option>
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
                htmlFor="session-subject"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Disciplina *
              </label>
              <select
                id="session-subject"
                required
                value={subjectId}
                onChange={(e) => handleSubjectChange(e.target.value)}
                className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-3 py-2 text-sm text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="">Selecione uma disciplina...</option>
                {subjectId && !subjects.some((s) => s.id === subjectId) && (
                  <option value={subjectId}>Disciplina removida / arquivada</option>
                )}
                {subjects.map((subj) => (
                  <option key={subj.id} value={subj.id}>
                    {subj.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Preventive Alert: Retroactive session date precedes active cycle's round cutoff */}
          {retroactiveRoundConflict && (
            <div
              id="session-retroactive-round-alert"
              className="rounded-xl border border-amber-300/80 bg-amber-50/80 p-3.5 text-xs text-amber-900 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-200"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="min-w-0 space-y-2">
                  <p className="leading-relaxed">
                    Esta data é anterior ao início da{' '}
                    <strong>Rodada {retroactiveRoundConflict.cycle.current_round}</strong> (
                    <span className="font-mono-tabular">
                      {formatLocalDateTimeBr(retroactiveRoundConflict.cycle.round_started_at_utc)}
                    </span>
                    ) e não abaterá minutos da rodada atual.
                  </p>
                  <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-amber-950 dark:text-amber-100">
                    <input
                      id="session-rewind-cycle-round"
                      type="checkbox"
                      checked={rewindActiveCycleRound}
                      onChange={(e) => setRewindActiveCycleRound(e.target.checked)}
                      className="h-3.5 w-3.5 shrink-0 accent-amber-600 dark:accent-amber-400"
                    />
                    <span>
                      Recuar início da Rodada {retroactiveRoundConflict.cycle.current_round} para incluir esta sessão
                    </span>
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* Row 3: Study Type chips */}
          <div>
            <span className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400">
              Tipo de Estudo
            </span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {STUDY_TYPES.map((st) => {
                const active = studyType === st;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStudyType(st)}
                    className={`rounded-xl border px-3 py-2 text-xs font-medium transition ${
                      active
                        ? 'border-emerald-500 dark:border-emerald-500/60 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                        : 'border-slate-200 dark:border-zinc-800 bg-slate-100/70 dark:bg-zinc-900/60 text-slate-600 dark:text-zinc-400 hover:border-slate-300 dark:hover:border-zinc-700 hover:text-slate-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    {STUDY_TYPE_LABELS[st]}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Row 4: Topics selector */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-medium text-slate-600 dark:text-zinc-400">
                Assuntos Estudados
                {subjectId
                  ? ` (${selectedTopicIds.length} selecionado${selectedTopicIds.length === 1 ? '' : 's'})`
                  : ''}
              </span>
            </div>
            {subjectId ? (
              <TopicTreeSelector
                topics={subjectTopics}
                examTopics={examTopicsForExam}
                selectedTopicIds={selectedTopicIds}
                onChange={handleTopicsChange}
                maxHeightClass="max-h-44"
              />
            ) : (
              <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-3.5 py-4 text-center text-xs text-slate-500 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-500">
                Selecione uma disciplina para escolher os assuntos
              </div>
            )}
          </div>

          {/* Row 5: Frictionless Questions Flow */}
          <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/40 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold tracking-wide text-slate-700 dark:text-zinc-300 uppercase">
                Questões Resolvidas
              </span>

              {selectedTopicIds.length >= 2 && (
                <div className="inline-flex max-w-full flex-wrap rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-950">
                  <button
                    type="button"
                    onClick={() => setQuestionsMode('by_topic')}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                      effectiveQuestionsMode === 'by_topic'
                        ? 'bg-white shadow-xs dark:bg-zinc-800 text-slate-900 dark:text-zinc-100'
                        : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    <ListTree className="h-3.5 w-3.5 shrink-0" />
                    Detalhar por assunto
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuestionsMode('aggregate')}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                      effectiveQuestionsMode === 'aggregate'
                        ? 'bg-white shadow-xs dark:bg-zinc-800 text-slate-900 dark:text-zinc-100'
                        : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5 shrink-0" />
                    Total da disciplina
                  </button>
                </div>
              )}
            </div>

            {effectiveQuestionsMode === 'aggregate' ? (
              <div>
                <p className="mb-2.5 text-xs text-slate-500 dark:text-zinc-500">
                  {selectedTopicIds.length >= 2
                    ? 'As questões serão lançadas no nível da disciplina sem contaminar o desempenho individual de cada tópico.'
                    : 'Lançamento no nível da disciplina.'}
                </p>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor="q-agg-correct"
                      className="mb-1 block text-[11px] font-medium text-emerald-600 dark:text-emerald-400"
                    >
                      Acertos (C)
                    </label>
                    <input
                      id="q-agg-correct"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      value={aggCorrect}
                      onChange={(e) => setAggCorrect(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
                      className="font-mono-tabular w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-sm font-semibold text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="q-agg-wrong"
                      className="mb-1 block text-[11px] font-medium text-rose-600 dark:text-rose-400"
                    >
                      Erros (E)
                    </label>
                    <input
                      id="q-agg-wrong"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      value={aggWrong}
                      onChange={(e) => setAggWrong(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
                      className="font-mono-tabular w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-sm font-semibold text-slate-900 dark:text-zinc-100 focus:border-rose-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="q-agg-blank"
                      className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-zinc-400"
                    >
                      Em branco (B)
                    </label>
                    <input
                      id="q-agg-blank"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      value={aggBlank}
                      onChange={(e) => setAggBlank(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
                      className="font-mono-tabular w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-sm font-semibold text-slate-900 dark:text-zinc-100 focus:border-slate-400 dark:focus:border-zinc-500 focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                {selectedTopicIds.map((tid) => {
                  const q = topicQuestions[tid] ?? { correct: 0, wrong: 0, blank: 0 };
                  return (
                    <div
                      key={tid}
                      className="min-w-0 rounded-xl border border-slate-200 dark:border-zinc-800/80 bg-slate-50 dark:bg-zinc-950/70 p-3"
                    >
                      <div className="mb-2 break-words text-xs font-medium text-slate-800 dark:text-zinc-200">
                        {topicNameMap.get(tid) ?? 'Assunto selecionado'}
                      </div>
                      <div className="grid grid-cols-3 gap-2.5">
                        <div className="min-w-0">
                          <label className="mb-1 block text-[11px] text-emerald-600 dark:text-emerald-400">
                            Acertos
                          </label>
                          <input
                            type="number"
                            inputMode="numeric"
                            min={0}
                            value={q.correct}
                            onChange={(e) => updateTopicQuestion(tid, 'correct', e.target.value)}
                            className="font-mono-tabular w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-2.5 py-1.5 text-sm font-semibold text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
                          />
                        </div>
                        <div className="min-w-0">
                          <label className="mb-1 block text-[11px] text-rose-600 dark:text-rose-400">
                            Erros
                          </label>
                          <input
                            type="number"
                            inputMode="numeric"
                            min={0}
                            value={q.wrong}
                            onChange={(e) => updateTopicQuestion(tid, 'wrong', e.target.value)}
                            className="font-mono-tabular w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-2.5 py-1.5 text-sm font-semibold text-slate-900 dark:text-zinc-100 focus:border-rose-500 focus:outline-none"
                          />
                        </div>
                        <div className="min-w-0">
                          <label className="mb-1 block text-[11px] text-slate-600 dark:text-zinc-400">
                            Em branco
                          </label>
                          <input
                            type="number"
                            inputMode="numeric"
                            min={0}
                            value={q.blank}
                            onChange={(e) => updateTopicQuestion(tid, 'blank', e.target.value)}
                            className="font-mono-tabular w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-2.5 py-1.5 text-sm font-semibold text-slate-900 dark:text-zinc-100 focus:border-slate-400 dark:focus:border-zinc-500 focus:outline-none"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Instant exact metrics preview */}
            {liveMetrics.total > 0 && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-950 px-3 py-2 text-xs tabular-nums">
                <span className="text-slate-600 dark:text-zinc-400">
                  Total: <strong className="text-slate-900 dark:text-zinc-100">{liveMetrics.total}</strong> ({liveMetrics.correct}C / {liveMetrics.wrong}E / {liveMetrics.blank}B)
                </span>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-slate-700 dark:text-zinc-300">
                    Bruto:{' '}
                    <strong className="text-emerald-600 dark:text-emerald-400">
                      {formatPercent(liveMetrics.grossPercent)}
                    </strong>
                  </span>
                  <span className="text-slate-700 dark:text-zinc-300">
                    Líq.:{' '}
                    <strong className="text-sky-600 dark:text-sky-400">
                      {formatPercent(liveMetrics.netPercent)}
                    </strong>{' '}
                    <span className="text-slate-500 dark:text-zinc-500">({liveMetrics.netPoints} pts)</span>
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Row 5.5: Spaced Reviews Integration (Phase 2 — only on create/finish when topics selected) */}
          {sessionModalDraft.mode !== 'edit' &&
            (reviewPreview.withPending.length > 0 || reviewPreview.withoutPending.length > 0) && (
              <div className="space-y-2.5 rounded-xl border border-slate-200 dark:border-zinc-800/90 bg-slate-50 dark:bg-zinc-900/35 p-3.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-zinc-200">
                    <CalendarClock className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    Revisões Espaçadas ({settings.review_strategy === 'adaptive' ? 'Adaptativa' : 'Fixa'})
                  </div>
                </div>

                {reviewPreview.withPending.length > 0 && (
                  <div className="space-y-1.5 rounded-lg border border-slate-200 dark:border-zinc-800/80 bg-slate-50 dark:bg-zinc-950/70 p-2.5">
                    <label className="flex cursor-pointer items-center gap-2 font-medium text-slate-800 dark:text-zinc-200">
                      <input
                        id="chk-complete-pending-reviews"
                        type="checkbox"
                        checked={completePendingReview}
                        onChange={(e) => setCompletePendingReview(e.target.checked)}
                        className="h-3.5 w-3.5 shrink-0 accent-emerald-500"
                      />
                      <span>
                        Concluir revisão pendente e agendar próxima ({reviewPreview.withPending.length}{' '}
                        {reviewPreview.withPending.length === 1 ? 'tópico' : 'tópicos'})
                      </span>
                    </label>
                    {completePendingReview && (
                      <ul className="space-y-1 pl-5 text-[11px] text-slate-600 dark:text-zinc-400 tabular-nums">
                        {reviewPreview.withPending.map((item) => (
                          <li key={item.topicId} className="flex min-w-0 flex-wrap items-center justify-between gap-1">
                            <span className="min-w-0 break-words text-slate-700 dark:text-zinc-300">{item.topicName}</span>
                            <span className="shrink-0 text-emerald-600 dark:text-emerald-400">
                              Próxima: {formatDateBr(item.nextDate)} (+{item.nextInterval}d)
                              {item.accuracyPct !== null
                                ? ` • ${formatPercent(item.accuracyPct)}`
                                : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {reviewPreview.withoutPending.length > 0 && (
                  <div className="space-y-1.5 rounded-lg border border-slate-200 dark:border-zinc-800/80 bg-slate-50 dark:bg-zinc-950/70 p-2.5">
                    <label className="flex cursor-pointer items-center gap-2 font-medium text-slate-800 dark:text-zinc-200">
                      <input
                        id="chk-schedule-new-reviews"
                        type="checkbox"
                        checked={scheduleNewReviews}
                        onChange={(e) => setScheduleNewReviews(e.target.checked)}
                        className="h-3.5 w-3.5 shrink-0 accent-emerald-500"
                      />
                      <span>
                        Agendar revisão espaçada ({reviewPreview.withoutPending.length}{' '}
                        {reviewPreview.withoutPending.length === 1 ? 'novo tópico' : 'novos tópicos'})
                      </span>
                    </label>
                    {scheduleNewReviews && (
                      <p className="pl-5 text-[11px] text-slate-600 dark:text-zinc-400 tabular-nums">
                        1ª revisão programada para{' '}
                        <strong className="text-slate-800 dark:text-zinc-200">
                          {formatDateBr(reviewPreview.withoutPending[0].initialDate)}
                        </strong>{' '}
                        (+{reviewPreview.withoutPending[0].initialInterval}d).
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

          {/* Row 6: Pages & Notes */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="min-w-0">
              <label
                htmlFor="session-pages"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Páginas Lidas (Opcional)
              </label>
              <input
                id="session-pages"
                type="number"
                inputMode="numeric"
                min={0}
                placeholder="Ex.: 24"
                value={pagesRead}
                onChange={(e) => setPagesRead(e.target.value)}
                className="font-mono-tabular w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-3 py-2 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="min-w-0 sm:col-span-2">
              <label
                htmlFor="session-notes"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Observações / Anotações (Opcional)
              </label>
              <textarea
                id="session-notes"
                rows={2}
                placeholder="Ex.: PDF aula 03 — revisar jurisprudência do STF sobre responsabilidade objetiva"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-3 py-2 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-200 dark:border-zinc-800 pt-4">
            <span className="text-xs text-slate-500 dark:text-zinc-500">
              {!subjectId ? 'Selecione uma disciplina para habilitar o salvamento.' : ''}
            </span>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={closeSessionModal}
                className="rounded-xl border border-slate-200 dark:border-zinc-800 px-4 py-2 text-sm font-medium text-slate-700 dark:text-zinc-300 transition hover:bg-slate-100 dark:hover:bg-zinc-900"
              >
                Cancelar
              </button>
              <button
                id="btn-save-session"
                type="submit"
                disabled={saving || !subjectId}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 dark:bg-emerald-500 px-5 py-2 text-sm font-semibold text-white dark:text-zinc-950 transition hover:bg-emerald-500 dark:hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Check className="h-4 w-4 shrink-0" />
                {saving ? 'Salvando...' : 'Salvar Sessão'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </ModalBackdrop>
  );
}
