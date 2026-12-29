import { useMemo, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Pencil,
  Play,
  Plus,
  Repeat,
  RotateCw,
  Trash2,
} from 'lucide-react';
import { db } from '../db/db';
import {
  addCycleItem,
  advanceStudyCycleRound,
  createStudyCycle,
  reorderCycleItems,
  setActiveStudyCycle,
  softDeleteCycleItem,
  softDeleteStudyCycle,
  updateCycleItem,
  updateStudyCycle,
} from '../db/repositories';
import { evaluateStudyCycle } from '../domain/cycleEngine';
import { formatDurationCompact } from '../domain/metrics';
import {
  formatLocalDateTimeBr,
  getStartOfLocalDayIsoUtc,
  parseLocalDateTimeInput,
  toLocalDateTimeInputValue,
} from '../domain/streak';
import { CYCLE_MODE_LABELS, type CycleMode, type StudyCycle } from '../types/domain';
import type { NavTab } from '../types/navigation';
import { useAppContext } from '../components/AppContext';

interface StudyCyclePageProps {
  onNavigate: (tab: NavTab) => void;
}

const DEFICIT_WINDOW_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 7, label: '7 dias' },
  { value: 14, label: '14 dias' },
  { value: 30, label: '30 dias' },
  { value: 0, label: 'Todo o histórico' },
];

export function StudyCyclePage({ onNavigate }: StudyCyclePageProps) {
  const { prepareStudyTimerPreset, pushToast } = useAppContext();

  const cycles =
    useLiveQuery(
      () => db.study_cycles.filter((c) => c.deleted_at === null).toArray(),
      [],
      [],
    ) ?? [];
  const allItems =
    useLiveQuery(
      () => db.cycle_items.filter((i) => i.deleted_at === null).toArray(),
      [],
      [],
    ) ?? [];
  const exams =
    useLiveQuery(() => db.exams.filter((e) => e.deleted_at === null).toArray(), [], []) ?? [];
  const subjects =
    useLiveQuery(
      () => db.subjects.filter((s) => s.deleted_at === null && !s.is_archived).toArray(),
      [],
      [],
    ) ?? [];
  const allSubjects =
    useLiveQuery(() => db.subjects.filter((s) => s.deleted_at === null).toArray(), [], []) ?? [];
  const sessions =
    useLiveQuery(
      () => db.study_sessions.filter((s) => s.deleted_at === null).toArray(),
      [],
      [],
    ) ?? [];

  const [selectedCycleId, setSelectedCycleId] = useState<string>('');
  const [showCycleForm, setShowCycleForm] = useState(false);
  const [editingCycle, setEditingCycle] = useState<StudyCycle | null>(null);
  const [cycleName, setCycleName] = useState('');
  const [cycleExamId, setCycleExamId] = useState('');
  const [cycleMode, setCycleMode] = useState<CycleMode>('rounds');
  const [cycleWindowDays, setCycleWindowDays] = useState<number>(14);
  const [cycleRoundStartedLocal, setCycleRoundStartedLocal] = useState<string>(() =>
    toLocalDateTimeInputValue(getStartOfLocalDayIsoUtc()),
  );

  // Add item form
  const [newSubjectId, setNewSubjectId] = useState<string>('');
  const [newTargetMinutes, setNewTargetMinutes] = useState<string>('60');

  const sortedCycles = useMemo(
    () =>
      [...cycles].sort(
        (a, b) => Number(b.is_active) - Number(a.is_active) || a.name.localeCompare(b.name, 'pt-BR'),
      ),
    [cycles],
  );

  const activeCycle = useMemo(() => {
    if (selectedCycleId && cycles.some((c) => c.id === selectedCycleId)) {
      return cycles.find((c) => c.id === selectedCycleId) ?? null;
    }
    return cycles.find((c) => c.is_active) ?? sortedCycles[0] ?? null;
  }, [selectedCycleId, cycles, sortedCycles]);

  const evaluated = useMemo(() => {
    if (!activeCycle) return null;
    return evaluateStudyCycle(activeCycle, allItems, sessions, allSubjects);
  }, [activeCycle, allItems, sessions, allSubjects]);

  const examMap = useMemo(() => new Map(exams.map((e) => [e.id, e])), [exams]);

  // Block index metadata for repeated subjects in Rounds mode (e.g. "Bloco 1/2")
  const blockBadgeByItemId = useMemo(() => {
    const map = new Map<string, string>();
    if (!evaluated) return map;
    const totals = new Map<string, number>();
    for (const row of evaluated.items) {
      totals.set(row.item.subject_id, (totals.get(row.item.subject_id) ?? 0) + 1);
    }
    const seen = new Map<string, number>();
    for (const row of evaluated.items) {
      const total = totals.get(row.item.subject_id) ?? 1;
      if (total > 1) {
        const nextNum = (seen.get(row.item.subject_id) ?? 0) + 1;
        seen.set(row.item.subject_id, nextNum);
        map.set(row.item.id, `Bloco ${nextNum}/${total}`);
      }
    }
    return map;
  }, [evaluated]);

  const openCreateCycle = () => {
    setEditingCycle(null);
    setCycleName('');
    setCycleExamId(exams.find((e) => e.is_active)?.id ?? '');
    setCycleMode('rounds');
    setCycleWindowDays(14);
    setCycleRoundStartedLocal(toLocalDateTimeInputValue(getStartOfLocalDayIsoUtc()));
    setShowCycleForm(true);
  };

  const openEditCycle = (c: StudyCycle) => {
    setEditingCycle(c);
    setCycleName(c.name);
    setCycleExamId(c.exam_id ?? '');
    setCycleMode(c.mode);
    setCycleWindowDays(c.deficit_window_days);
    setCycleRoundStartedLocal(toLocalDateTimeInputValue(c.round_started_at_utc));
    setShowCycleForm(true);
  };

  const handleSaveCycle = async (e: FormEvent) => {
    e.preventDefault();
    if (!cycleName.trim()) return;

    const parsedRoundStart = parseLocalDateTimeInput(cycleRoundStartedLocal);
    const roundStartedIso = parsedRoundStart
      ? parsedRoundStart.toISOString()
      : editingCycle?.round_started_at_utc ?? getStartOfLocalDayIsoUtc();

    if (editingCycle) {
      await updateStudyCycle(editingCycle.id, {
        name: cycleName,
        exam_id: cycleExamId || null,
        mode: cycleMode,
        deficit_window_days: cycleWindowDays,
        round_started_at_utc: roundStartedIso,
      });
      pushToast({ tone: 'success', message: 'Ciclo atualizado e rodada recalculada.' });
    } else {
      const created = await createStudyCycle({
        name: cycleName,
        exam_id: cycleExamId || null,
        mode: cycleMode,
        deficit_window_days: cycleWindowDays,
        round_started_at_utc: roundStartedIso,
        is_active: true,
      });
      setSelectedCycleId(created.id);
      pushToast({ tone: 'success', message: `Ciclo "${created.name}" criado e ativado.` });
    }
    setShowCycleForm(false);
  };

  const handleDeleteCycle = async (c: StudyCycle) => {
    const ok = window.confirm(`Excluir o ciclo "${c.name}" e todos os seus blocos de disciplinas?`);
    if (!ok) return;
    await softDeleteStudyCycle(c.id);
    setSelectedCycleId('');
    pushToast({ tone: 'info', message: `Ciclo "${c.name}" excluído.` });
  };

  const handleAddItem = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeCycle) return;
    const subjId = newSubjectId || subjects[0]?.id;
    if (!subjId) {
      pushToast({
        tone: 'warning',
        message: 'Cadastre ao menos uma disciplina em Editais & Matérias primeiro.',
      });
      return;
    }
    const mins = Math.max(5, Math.min(600, Math.round(Number(newTargetMinutes) || 60)));
    await addCycleItem({
      cycle_id: activeCycle.id,
      subject_id: subjId,
      target_minutes: mins,
    });
    pushToast({ tone: 'success', message: 'Disciplina adicionada ao ciclo.' });
  };

  const handleMoveItem = async (index: number, direction: -1 | 1) => {
    if (!evaluated || !activeCycle) return;
    const nextIdx = index + direction;
    if (nextIdx < 0 || nextIdx >= evaluated.items.length) return;
    const ids = evaluated.items.map((row) => row.item.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(nextIdx, 0, moved);
    await reorderCycleItems(activeCycle.id, ids);
  };

  const handleStartNextRound = async (confirmIfIncomplete: boolean) => {
    if (!activeCycle || !evaluated) return;
    if (confirmIfIncomplete && !evaluated.isRoundCompleted) {
      const ok = window.confirm(
        `A Rodada ${activeCycle.current_round} ainda tem blocos pendentes. Deseja avançar para a Rodada ${activeCycle.current_round + 1} a partir de agora?`,
      );
      if (!ok) return;
    }
    const updated = await advanceStudyCycleRound(activeCycle.id);
    if (updated) {
      pushToast({
        tone: 'success',
        message: `Rodada ${updated.current_round} iniciada! Progresso zerado a partir de agora.`,
      });
    }
  };

  const handleStudySubjectNow = async (subjectId: string) => {
    if (!activeCycle) return;
    await prepareStudyTimerPreset({
      examId: activeCycle.exam_id,
      subjectId,
      topicIds: [],
      targetReviewId: null,
    });
    onNavigate('study');
  };

  const linkedExam = activeCycle?.exam_id ? examMap.get(activeCycle.exam_id) : undefined;
  const roundCutoffFormatted = activeCycle
    ? formatLocalDateTimeBr(activeCycle.round_started_at_utc)
    : '';

  return (
    <div className="min-w-0 space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            Ciclo de Estudos
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-zinc-400">
            Alterne livremente entre Rodada em Blocos e Déficit Percentual sem perder sua estrutura.
          </p>
        </div>

        <button
          id="btn-new-cycle"
          type="button"
          onClick={openCreateCycle}
          className="inline-flex w-full shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 dark:bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-white dark:text-zinc-950 transition hover:bg-emerald-500 dark:hover:bg-emerald-400 sm:w-auto"
        >
          <Plus className="h-4 w-4" />
          Novo Ciclo
        </button>
      </div>

      {/* Create / Edit Cycle Card */}
      {showCycleForm && (
        <form
          onSubmit={handleSaveCycle}
          className="min-w-0 space-y-4 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-100/80 dark:bg-zinc-900/70 p-4 sm:p-5"
        >
          <div className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
            {editingCycle ? 'Editar Ciclo de Estudos' : 'Criar Novo Ciclo de Estudos'}
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="min-w-0">
              <label htmlFor="cycle-name" className="mb-1.5 block text-xs text-slate-600 dark:text-zinc-400">
                Nome do Ciclo *
              </label>
              <input
                id="cycle-name"
                type="text"
                required
                placeholder="Ex.: Ciclo Pré-Edital RFB"
                value={cycleName}
                onChange={(e) => setCycleName(e.target.value)}
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="min-w-0">
              <label htmlFor="cycle-exam" className="mb-1.5 block text-xs text-slate-600 dark:text-zinc-400">
                Edital Vinculado (Opcional)
              </label>
              <select
                id="cycle-exam"
                value={cycleExamId}
                onChange={(e) => setCycleExamId(e.target.value)}
                className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="">Todas as sessões da disciplina</option>
                {exams.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.name} {ex.board ? `(${ex.board})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0">
              <label htmlFor="cycle-round-started" className="mb-1.5 block text-xs text-slate-600 dark:text-zinc-400">
                Início da rodada atual
              </label>
              <input
                id="cycle-round-started"
                type="datetime-local"
                required
                value={cycleRoundStartedLocal}
                onChange={(e) => setCycleRoundStartedLocal(e.target.value)}
                className="font-mono-tabular w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-500">
                Sessões registradas a partir desta data/hora entram na rodada atual.
              </p>
            </div>

            <div className="min-w-0">
              <label htmlFor="cycle-mode" className="mb-1.5 block text-xs text-slate-600 dark:text-zinc-400">
                Modo do Ciclo
              </label>
              <select
                id="cycle-mode"
                value={cycleMode}
                onChange={(e) => setCycleMode(e.target.value as CycleMode)}
                className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                {(Object.keys(CYCLE_MODE_LABELS) as CycleMode[]).map((m) => (
                  <option key={m} value={m}>
                    {CYCLE_MODE_LABELS[m]}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0">
              <label htmlFor="cycle-window" className="mb-1.5 block text-xs text-slate-600 dark:text-zinc-400">
                Janela (Modo Déficit)
              </label>
              <select
                id="cycle-window"
                value={cycleWindowDays}
                onChange={(e) => setCycleWindowDays(Number(e.target.value))}
                className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                {DEFICIT_WINDOW_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCycleForm(false)}
              className="rounded-xl border border-slate-200 dark:border-zinc-800 px-3.5 py-2 text-xs font-medium text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200"
            >
              Cancelar
            </button>
            <button
              id="btn-save-cycle"
              type="submit"
              className="rounded-xl bg-emerald-600 dark:bg-emerald-500 px-4 py-2 text-xs font-semibold text-white dark:text-zinc-950 hover:bg-emerald-500 dark:hover:bg-emerald-400"
            >
              Salvar Ciclo
            </button>
          </div>
        </form>
      )}

      {/* Empty State when no cycles exist */}
      {!activeCycle ? (
        <div className="rounded-2xl border border-dashed border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/30 p-10 text-center">
          <Repeat className="mx-auto h-8 w-8 text-slate-400 dark:text-zinc-600" />
          <h2 className="mt-3 text-base font-semibold text-slate-800 dark:text-zinc-200">
            Nenhum ciclo de estudos criado ainda
          </h2>
          <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-600 dark:text-zinc-400">
            Crie um ciclo com suas disciplinas e metas em minutos. O motor deriva o progresso automaticamente a partir das suas sessões reais — sem perda de sincronia.
          </p>
          <button
            type="button"
            onClick={openCreateCycle}
            className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 dark:bg-emerald-500 px-4 py-2 text-xs font-semibold text-white dark:text-zinc-950 hover:bg-emerald-500 dark:hover:bg-emerald-400"
          >
            <Plus className="h-4 w-4" />
            Criar Primeiro Ciclo
          </button>
        </div>
      ) : (
        <>
          {/* Cycle Selector & Mode Controls Bar (Single Horizontal Row on Desktop) */}
          <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-zinc-800/90 dark:bg-zinc-900/50 dark:shadow-none lg:flex-row lg:items-center lg:justify-between">
            {/* Left Group: Cycle Selector + Exam Badge (truncated) + Indivisible Edit/Delete Icons */}
            <div className="flex min-w-0 flex-wrap items-center gap-2 lg:flex-nowrap">
              <select
                id="cycle-selector"
                aria-label="Selecionar ciclo de estudos"
                value={activeCycle.id}
                onChange={(e) => setSelectedCycleId(e.target.value)}
                className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 sm:w-auto sm:max-w-[240px]"
              >
                {sortedCycles.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} {c.is_active ? '★ (Ativo)' : ''}
                  </option>
                ))}
              </select>

              {!activeCycle.is_active && (
                <button
                  type="button"
                  onClick={() => {
                    void setActiveStudyCycle(activeCycle.id);
                    pushToast({ tone: 'success', message: `"${activeCycle.name}" definido como ativo.` });
                  }}
                  className="shrink-0 rounded-lg border border-emerald-300 bg-emerald-50/80 px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20"
                >
                  Ativar Ciclo
                </button>
              )}

              {linkedExam && (
                <span
                  title={`Edital: ${linkedExam.name}`}
                  className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 sm:max-w-[260px]"
                >
                  <span className="shrink-0">Edital:</span>
                  <strong className="truncate text-slate-800 dark:text-zinc-200">
                    {linkedExam.name}
                  </strong>
                </span>
              )}

              {/* Indivisible action button group so delete icon never wraps onto its own line */}
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  id="btn-edit-cycle"
                  type="button"
                  title="Editar ciclo"
                  aria-label="Editar ciclo"
                  onClick={() => openEditCycle(activeCycle)}
                  className="rounded-lg border border-slate-200 bg-white p-2 text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  id="btn-delete-cycle"
                  type="button"
                  title="Excluir ciclo"
                  aria-label="Excluir ciclo"
                  onClick={() => void handleDeleteCycle(activeCycle)}
                  className="rounded-lg border border-slate-200 bg-white p-2 text-slate-600 transition hover:border-rose-400 hover:bg-rose-50 hover:text-rose-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-rose-500/40 dark:hover:bg-rose-500/10 dark:hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Right Group: Mode Segmented Control + Deficit Window Selector */}
            <div className="flex min-w-0 max-w-full flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center lg:shrink-0 lg:flex-nowrap">
              <div
                role="group"
                aria-label="Modo do ciclo"
                className="grid w-full grid-cols-2 rounded-xl border border-slate-200 bg-slate-100 p-0.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-950 sm:inline-flex sm:w-auto sm:shrink-0 sm:text-xs"
              >
                <button
                  id="cycle-mode-rounds"
                  type="button"
                  onClick={() => void updateStudyCycle(activeCycle.id, { mode: 'rounds' })}
                  className={`truncate rounded-lg px-2 py-1.5 text-center font-medium transition sm:whitespace-nowrap sm:px-3 ${
                    activeCycle.mode === 'rounds'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                      : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  Rodada em Blocos
                </button>
                <button
                  id="cycle-mode-deficit"
                  type="button"
                  onClick={() => void updateStudyCycle(activeCycle.id, { mode: 'deficit' })}
                  className={`truncate rounded-lg px-2 py-1.5 text-center font-medium transition sm:whitespace-nowrap sm:px-3 ${
                    activeCycle.mode === 'deficit'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                      : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  Déficit Percentual
                </button>
              </div>

              {activeCycle.mode === 'deficit' && (
                <select
                  id="cycle-deficit-window"
                  aria-label="Janela de tempo do modo déficit"
                  value={activeCycle.deficit_window_days}
                  onChange={(e) =>
                    void updateStudyCycle(activeCycle.id, {
                      deficit_window_days: Number(e.target.value),
                    })
                  }
                  className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 sm:w-auto sm:shrink-0"
                >
                  {DEFICIT_WINDOW_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      Janela: {opt.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </section>

          {/* Hero Card: Next Suggested Subject OR Round Completed */}
          {evaluated && evaluated.items.length > 0 && (
            <section className="min-w-0 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-100/70 dark:bg-zinc-900/60 p-4 sm:p-5">
              {activeCycle.mode === 'rounds' && evaluated.isRoundCompleted ? (
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-start gap-3">
                    <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-semibold tracking-wider text-emerald-600 dark:text-emerald-400 uppercase">
                          Rodada Concluída
                        </span>
                        <span className="rounded-md bg-slate-200/85 dark:bg-zinc-800 px-2 py-0.5 font-mono-tabular text-[11px] text-slate-700 dark:text-zinc-300">
                          Rodada {activeCycle.current_round} • desde {roundCutoffFormatted}
                        </span>
                      </div>
                      <h2 className="mt-0.5 text-lg font-semibold text-slate-900 dark:text-zinc-50 tabular-nums">
                        Você completou 100% da Rodada {activeCycle.current_round}!
                      </h2>
                      <p className="mt-1 text-xs text-slate-600 dark:text-zinc-400 tabular-nums">
                        Total da rodada: {formatDurationCompact(evaluated.totalTargetMinutes * 60)} cumpridos em {evaluated.items.length} blocos.
                      </p>
                    </div>
                  </div>

                  <button
                    id="btn-start-next-round"
                    type="button"
                    onClick={() => void handleStartNextRound(false)}
                    className="inline-flex w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-emerald-600 dark:bg-emerald-500 px-5 py-3 text-xs font-semibold text-white dark:text-zinc-950 transition hover:bg-emerald-500 dark:hover:bg-emerald-400 sm:w-auto"
                  >
                    <RotateCw className="h-4 w-4" />
                    Iniciar Rodada {activeCycle.current_round + 1}
                  </button>
                </div>
              ) : evaluated.suggestedNext ? (
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-semibold tracking-wider text-emerald-600 dark:text-emerald-400 uppercase">
                        Próxima Matéria do Ciclo
                      </span>
                      {activeCycle.mode === 'rounds' && (
                        <>
                          <span className="rounded-md bg-slate-200/85 dark:bg-zinc-800 px-2 py-0.5 font-mono-tabular text-[11px] text-slate-700 dark:text-zinc-300">
                            Rodada {activeCycle.current_round} • desde {roundCutoffFormatted}
                          </span>
                          <span className="rounded-md bg-emerald-50 dark:bg-emerald-500/15 px-2 py-0.5 font-mono-tabular text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                            {Math.round(evaluated.roundOverallProgressPct)}%
                          </span>
                        </>
                      )}
                    </div>
                    <div className="mt-1.5 flex min-w-0 items-center gap-2.5">
                      <span
                        className="h-3.5 w-3.5 shrink-0 rounded-full"
                        style={{ backgroundColor: evaluated.suggestedNext.subjectColorHex }}
                      />
                      <h2 className="min-w-0 break-words text-xl font-semibold text-slate-900 dark:text-zinc-50">
                        {evaluated.suggestedNext.subjectName}
                      </h2>
                    </div>
                    {evaluated.suggestedReason && (
                      <p className="mt-1 text-xs text-slate-600 dark:text-zinc-400 tabular-nums">
                        {evaluated.suggestedReason}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {activeCycle.mode === 'rounds' && (
                      <button
                        type="button"
                        onClick={() => void handleStartNextRound(true)}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2.5 text-xs font-medium text-slate-700 dark:text-zinc-300 transition hover:bg-slate-200/80 dark:hover:bg-zinc-800 sm:flex-none"
                      >
                        <RotateCw className="h-3.5 w-3.5" />
                        Avançar Rodada
                      </button>
                    )}
                    <button
                      id="btn-cycle-study-now"
                      type="button"
                      onClick={() =>
                        void handleStudySubjectNow(evaluated.suggestedNext!.item.subject_id)
                      }
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-600 dark:bg-emerald-500 px-5 py-2.5 text-xs font-semibold text-white dark:text-zinc-950 transition hover:bg-emerald-500 dark:hover:bg-emerald-400 sm:flex-none"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                      Estudar Agora
                    </button>
                  </div>
                </div>
              ) : null}
            </section>
          )}

          {/* Ordered Items List + Add Item Form */}
          <section className="min-w-0 rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-4 sm:p-5">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  {activeCycle.mode === 'rounds'
                    ? `Blocos do Ciclo (${evaluated?.items.length ?? 0})`
                    : `Disciplinas Consolidadas (${evaluated?.deficitSubjects.length ?? 0})`}
                </h2>
                <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400 tabular-nums">
                  Carga total do ciclo:{' '}
                  <strong className="text-slate-800 dark:text-zinc-200">
                    {formatDurationCompact((evaluated?.totalTargetMinutes ?? 0) * 60)}
                  </strong>
                  {activeCycle.mode === 'deficit' && evaluated
                    ? ` • Estudado na janela: ${formatDurationCompact(
                        Math.round(evaluated.totalWindowStudiedMinutes * 60),
                      )}`
                    : ''}
                </p>
              </div>

              {/* Add Discipline to Cycle */}
              <form
                onSubmit={handleAddItem}
                className="flex w-full min-w-0 flex-col items-stretch gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center"
              >
                <select
                  aria-label="Escolher disciplina para adicionar ao ciclo"
                  value={newSubjectId || subjects[0]?.id || ''}
                  onChange={(e) => setNewSubjectId(e.target.value)}
                  className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-3 py-2 text-xs text-slate-800 dark:text-zinc-200 focus:border-emerald-500 focus:outline-none sm:w-auto sm:max-w-[240px]"
                >
                  {subjects.length === 0 ? (
                    <option value="">Sem disciplinas cadastradas</option>
                  ) : (
                    subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))
                  )}
                </select>

                <div className="flex items-center gap-2">
                  <div className="flex flex-1 items-center justify-between rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 py-1.5 sm:flex-none">
                    <input
                      id="cycle-item-target-minutes"
                      type="number"
                      inputMode="numeric"
                      min={5}
                      max={600}
                      step={5}
                      value={newTargetMinutes}
                      onChange={(e) => setNewTargetMinutes(e.target.value)}
                      aria-label="Minutos alvo"
                      className="font-mono-tabular w-14 bg-transparent text-right text-xs font-semibold text-slate-900 dark:text-zinc-100 focus:outline-none"
                    />
                    <span className="ml-1 text-[11px] text-slate-500 dark:text-zinc-500">min</span>
                  </div>

                  <button
                    id="btn-add-cycle-item"
                    type="submit"
                    disabled={subjects.length === 0}
                    className="inline-flex shrink-0 items-center justify-center gap-1 rounded-xl bg-slate-900 dark:bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-white dark:text-zinc-950 transition hover:bg-slate-800 dark:hover:bg-white disabled:opacity-45"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Adicionar
                  </button>
                </div>
              </form>
            </div>

            {!evaluated || evaluated.items.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950/40 p-8 text-center text-xs text-slate-500 dark:text-zinc-500">
                Adicione disciplinas acima para montar seu ciclo de estudos.
              </div>
            ) : activeCycle.mode === 'rounds' ? (
              <ul className="space-y-2.5">
                {evaluated.items.map((row, idx) => {
                  const isSuggested = evaluated.suggestedNext?.item.id === row.item.id;
                  const blockBadge = blockBadgeByItemId.get(row.item.id);

                  return (
                    <li
                      key={row.item.id}
                      className={`rounded-xl border p-3.5 transition ${
                        isSuggested
                          ? 'border-slate-300 dark:border-zinc-700 bg-slate-100 dark:bg-zinc-900/90'
                          : 'border-slate-200 dark:border-zinc-800/80 bg-slate-50 dark:bg-zinc-950/50 hover:bg-slate-100 dark:hover:bg-zinc-900/50'
                      }`}
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        {/* Left: Reorder + Subject info */}
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex flex-col gap-0.5">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => void handleMoveItem(idx, -1)}
                              aria-label="Mover para cima"
                              className="rounded p-0.5 text-slate-500 dark:text-zinc-500 hover:bg-slate-200/80 dark:hover:bg-zinc-800 hover:text-slate-900 dark:hover:text-zinc-200 disabled:opacity-25"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === evaluated.items.length - 1}
                              onClick={() => void handleMoveItem(idx, 1)}
                              aria-label="Mover para baixo"
                              className="rounded p-0.5 text-slate-500 dark:text-zinc-500 hover:bg-slate-200/80 dark:hover:bg-zinc-800 hover:text-slate-900 dark:hover:text-zinc-200 disabled:opacity-25"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          <span
                            className="h-3 w-3 shrink-0 rounded-full"
                            style={{ backgroundColor: row.subjectColorHex }}
                          />

                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-sm font-medium text-slate-900 dark:text-zinc-100">
                                {row.subjectName}
                              </span>
                              <span className="rounded bg-slate-200/85 dark:bg-zinc-800 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-zinc-400">
                                {row.subjectShortName}
                              </span>
                              {blockBadge && (
                                <span className="rounded bg-sky-50 dark:bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300">
                                  {blockBadge}
                                </span>
                              )}
                              {isSuggested && (
                                <span className="rounded-full bg-emerald-50 dark:bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                                  Sugerida
                                </span>
                              )}
                            </div>

                            <div className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-slate-600 dark:text-zinc-400 tabular-nums">
                              <span>
                                Estudado:{' '}
                                <strong className="text-slate-800 dark:text-zinc-200">
                                  {Math.round(row.roundStudiedMinutes)}m
                                </strong>{' '}
                                / {row.item.target_minutes}m
                              </span>
                              <span>
                                {row.remainingMinutes <= 0
                                  ? 'Bloco concluído'
                                  : `Faltam ${Math.ceil(row.remainingMinutes)}m`}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Right: Target input + Quick study + Delete */}
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <div className="flex items-center rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2 py-1">
                            <input
                              key={`${row.item.id}-${row.item.target_minutes}`}
                              type="number"
                              inputMode="numeric"
                              min={5}
                              max={600}
                              step={5}
                              defaultValue={row.item.target_minutes}
                              aria-label={`Meta em minutos de ${row.subjectName}`}
                              onBlur={(e) => {
                                const parsed = Number(e.target.value);
                                const val = Math.max(
                                  5,
                                  Math.min(600, Math.round(Number.isFinite(parsed) && parsed > 0 ? parsed : 60)),
                                );
                                if (val !== row.item.target_minutes) {
                                  void updateCycleItem(row.item.id, { target_minutes: val });
                                }
                              }}
                              className="font-mono-tabular w-12 bg-transparent text-right text-xs font-semibold text-slate-800 dark:text-zinc-200 focus:outline-none"
                            />
                            <span className="ml-1 text-[10px] text-slate-500 dark:text-zinc-500">m</span>
                          </div>

                          <button
                            type="button"
                            onClick={() => void handleStudySubjectNow(row.item.subject_id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-[11px] font-medium text-slate-800 dark:text-zinc-200 transition hover:border-emerald-400 dark:hover:border-emerald-500/40 hover:text-emerald-700 dark:hover:text-emerald-300"
                          >
                            <Play className="h-3 w-3" />
                            Estudar
                          </button>

                          <button
                            type="button"
                            title="Remover do ciclo"
                            onClick={() => void softDeleteCycleItem(row.item.id)}
                            className="rounded-lg p-1.5 text-slate-500 dark:text-zinc-500 hover:bg-rose-50 dark:hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Rounds Progress Bar */}
                      <div className="mt-3 flex items-center gap-3">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200/85 dark:bg-zinc-800">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              row.progressPct >= 100 ? 'bg-emerald-400' : 'bg-emerald-500'
                            }`}
                            style={{ width: `${row.progressPct}%` }}
                          />
                        </div>
                        <span className="font-mono-tabular w-10 text-right text-[11px] font-semibold text-slate-700 dark:text-zinc-300">
                          {Math.round(row.progressPct)}%
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              /* Deficit Mode: 1 consolidated row per subject_id summing repeated blocks */
              <ul className="space-y-2.5">
                {evaluated.deficitSubjects.map((row) => {
                  const isSuggested = evaluated.suggestedDeficitSubject?.subjectId === row.subjectId;
                  const deficitTone =
                    row.deficitPct > 1
                      ? 'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30'
                      : row.deficitPct < -1
                        ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
                        : 'bg-slate-200/85 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300 border-slate-300 dark:border-zinc-700';

                  return (
                    <li
                      key={row.subjectId}
                      className={`rounded-xl border p-3.5 transition ${
                        isSuggested
                          ? 'border-slate-300 dark:border-zinc-700 bg-slate-100 dark:bg-zinc-900/90'
                          : 'border-slate-200 dark:border-zinc-800/80 bg-slate-50 dark:bg-zinc-950/50 hover:bg-slate-100 dark:hover:bg-zinc-900/50'
                      }`}
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        {/* Left: Consolidated Subject Info */}
                        <div className="flex min-w-0 items-center gap-3">
                          <span
                            className="h-3 w-3 shrink-0 rounded-full"
                            style={{ backgroundColor: row.subjectColorHex }}
                          />

                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-sm font-medium text-slate-900 dark:text-zinc-100">
                                {row.subjectName}
                              </span>
                              <span className="rounded bg-slate-200/85 dark:bg-zinc-800 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-zinc-400">
                                {row.subjectShortName}
                              </span>
                              {row.blockCount > 1 && (
                                <span
                                  title="Blocos consolidados desta disciplina; edite ou reordene cada bloco no modo Rodada em Blocos"
                                  className="rounded bg-sky-50 dark:bg-sky-500/15 px-1.5 py-0.5 font-mono-tabular text-[10px] font-medium text-sky-700 dark:text-sky-300"
                                >
                                  {row.blockCount} blocos
                                </span>
                              )}
                              {isSuggested && (
                                <span className="rounded-full bg-emerald-50 dark:bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                                  Sugerida
                                </span>
                              )}
                            </div>

                            <div className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-slate-600 dark:text-zinc-400 tabular-nums">
                              <span>
                                Alvo:{' '}
                                <strong className="text-slate-800 dark:text-zinc-200">
                                  {row.targetPct.toFixed(1).replace('.', ',')}%
                                </strong>{' '}
                                ({row.totalTargetMinutes}m)
                              </span>
                              <span>
                                Realizado:{' '}
                                <strong className="text-slate-800 dark:text-zinc-200">
                                  {row.actualPct.toFixed(1).replace('.', ',')}%
                                </strong>{' '}
                                ({Math.round(row.windowStudiedMinutes)}m)
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Right: Deficit badge + Target summary/input + Quick study */}
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <span
                            className={`font-mono-tabular rounded-lg border px-2 py-1 text-[11px] font-semibold ${deficitTone}`}
                          >
                            {row.deficitPct >= 0
                              ? `Déficit -${row.deficitPct.toFixed(1).replace('.', ',')}%`
                              : `Superávit +${Math.abs(row.deficitPct).toFixed(1).replace('.', ',')}%`}
                          </span>

                          {row.blockCount === 1 ? (
                            <div className="flex items-center rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2 py-1">
                              <input
                                key={`${row.primaryItem.id}-${row.primaryItem.target_minutes}`}
                                type="number"
                                inputMode="numeric"
                                min={5}
                                max={600}
                                step={5}
                                defaultValue={row.primaryItem.target_minutes}
                                aria-label={`Meta em minutos de ${row.subjectName}`}
                                onBlur={(e) => {
                                  const parsed = Number(e.target.value);
                                  const val = Math.max(
                                    5,
                                    Math.min(600, Math.round(Number.isFinite(parsed) && parsed > 0 ? parsed : 60)),
                                  );
                                  if (val !== row.primaryItem.target_minutes) {
                                    void updateCycleItem(row.primaryItem.id, { target_minutes: val });
                                  }
                                }}
                                className="font-mono-tabular w-12 bg-transparent text-right text-xs font-semibold text-slate-800 dark:text-zinc-200 focus:outline-none"
                              />
                              <span className="ml-1 text-[10px] text-slate-500 dark:text-zinc-500">m</span>
                            </div>
                          ) : (
                            <span
                              title="Soma dos blocos desta disciplina — alterne para Rodada em Blocos para editar cada bloco"
                              className="font-mono-tabular rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 py-1 text-xs font-semibold text-slate-700 dark:text-zinc-300"
                            >
                              {row.totalTargetMinutes}m
                            </span>
                          )}

                          <button
                            type="button"
                            onClick={() => void handleStudySubjectNow(row.subjectId)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-[11px] font-medium text-slate-800 dark:text-zinc-200 transition hover:border-emerald-400 dark:hover:border-emerald-500/40 hover:text-emerald-700 dark:hover:text-emerald-300"
                          >
                            <Play className="h-3 w-3" />
                            Estudar
                          </button>
                        </div>
                      </div>

                      {/* Deficit Comparison Bar */}
                      <div className="mt-3 space-y-1">
                        <div className="relative h-2 w-full overflow-hidden rounded-full bg-slate-200/85 dark:bg-zinc-800">
                          <div
                            className="absolute inset-y-0 z-10 w-0.5 bg-slate-700 dark:bg-zinc-200"
                            style={{ left: `${Math.min(100, row.targetPct)}%` }}
                            title={`Alvo: ${row.targetPct.toFixed(1)}%`}
                          />
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              row.deficitPct > 1 ? 'bg-rose-400/80' : 'bg-emerald-500'
                            }`}
                            style={{ width: `${Math.min(100, row.actualPct)}%` }}
                          />
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
