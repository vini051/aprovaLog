import { useMemo, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Archive,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  GraduationCap,
  Link2,
  Pencil,
  Plus,
  Trash2,
  Unlink,
  Upload,
} from 'lucide-react';
import { db } from '../db/db';
import {
  createExam,
  createSubject,
  createTopic,
  deriveShortName,
  linkTopicToExam,
  softDeleteExam,
  softDeleteSubject,
  softDeleteTopic,
  unlinkExamTopic,
  updateExam,
  updateExamTopic,
  updateSubject,
  updateTopic,
} from '../db/repositories';
import {
  pickNextUnusedSubjectColor,
  SCORING_MODE_LABELS,
  SUBJECT_COLOR_PALETTE,
  type Exam,
  type ExamTopic,
  type ScoringMode,
  type Subject,
  type Topic,
} from '../types/domain';
import { buildTopicTree } from '../components/TopicTreeSelector';
import { BulkImportModal } from '../components/BulkImportModal';
import { useAppContext } from '../components/AppContext';

type SubTab = 'subjects' | 'exams';

function isLightHexColor(hex: string): boolean {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return true;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  // Perceived luminance (ITU-R BT.601)
  return 0.299 * r + 0.587 * g + 0.114 * b > 155;
}

function daysUntilDate(dateStr: string | null): number | null {
  if (!dateStr) return null;
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const target = new Date(parts[0], parts[1] - 1, parts[2]);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

export function TaxonomyPage() {
  const { pushToast } = useAppContext();

  const [subTab, setSubTab] = useState<SubTab>('subjects');
  const [bulkImportOpen, setBulkImportOpen] = useState(false);

  const exams =
    useLiveQuery(() => db.exams.filter((e) => e.deleted_at === null).toArray(), [], []) ?? [];
  const subjects =
    useLiveQuery(() => db.subjects.filter((s) => s.deleted_at === null).toArray(), [], []) ?? [];
  const topics =
    useLiveQuery(() => db.topics.filter((t) => t.deleted_at === null).toArray(), [], []) ?? [];
  const examTopics =
    useLiveQuery(() => db.exam_topics.filter((et) => et.deleted_at === null).toArray(), [], []) ??
    [];

  // Subject CRUD state
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');
  const [showSubjectForm, setShowSubjectForm] = useState(false);
  const [editingSubject, setEditingSubject] = useState<Subject | null>(null);
  const [subjName, setSubjName] = useState('');
  const [subjShort, setSubjShort] = useState('');
  const [subjColor, setSubjColor] = useState<string>(SUBJECT_COLOR_PALETTE[0]);

  // Topic tree state
  const [collapsedTopics, setCollapsedTopics] = useState<Record<string, boolean>>({});
  const [addingParentId, setAddingParentId] = useState<string | null | undefined>(undefined);
  const [newTopicName, setNewTopicName] = useState('');
  const [editingTopicId, setEditingTopicId] = useState<string | null>(null);
  const [editingTopicName, setEditingTopicName] = useState('');

  // Exam CRUD state
  const [selectedExamId, setSelectedExamId] = useState<string>('');
  const [showExamForm, setShowExamForm] = useState(false);
  const [editingExam, setEditingExam] = useState<Exam | null>(null);
  const [examName, setExamName] = useState('');
  const [examBoard, setExamBoard] = useState('');
  const [examScoring, setExamScoring] = useState<ScoringMode>('standard');
  const [examDate, setExamDate] = useState('');
  const [examActive, setExamActive] = useState(true);

  // Exam linking UI state
  const [linkSubjectFilter, setLinkSubjectFilter] = useState<string>('');

  const sortedSubjects = useMemo(
    () =>
      [...subjects].sort(
        (a, b) => Number(a.is_archived) - Number(b.is_archived) || a.name.localeCompare(b.name, 'pt-BR'),
      ),
    [subjects],
  );

  const effectiveSelectedSubjectId = useMemo(() => {
    if (selectedSubjectId && subjects.some((s) => s.id === selectedSubjectId)) {
      return selectedSubjectId;
    }
    return sortedSubjects[0]?.id ?? '';
  }, [selectedSubjectId, subjects, sortedSubjects]);

  const effectiveSelectedExamId = useMemo(() => {
    if (selectedExamId && exams.some((e) => e.id === selectedExamId)) {
      return selectedExamId;
    }
    return exams[0]?.id ?? '';
  }, [selectedExamId, exams]);

  const activeSubject = subjects.find((s) => s.id === effectiveSelectedSubjectId) ?? null;
  const activeExam = exams.find((e) => e.id === effectiveSelectedExamId) ?? null;

  const activeSubjectTopics = useMemo(
    () => topics.filter((t) => t.subject_id === effectiveSelectedSubjectId),
    [topics, effectiveSelectedSubjectId],
  );

  const topicTree = useMemo(() => buildTopicTree(activeSubjectTopics), [activeSubjectTopics]);

  const topicCountBySubject = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of topics) {
      map.set(t.subject_id, (map.get(t.subject_id) ?? 0) + 1);
    }
    return map;
  }, [topics]);

  const subjectById = useMemo(() => new Map(subjects.map((s) => [s.id, s])), [subjects]);
  const topicById = useMemo(() => new Map(topics.map((t) => [t.id, t])), [topics]);

  const activeExamLinks = useMemo(
    () => examTopics.filter((et) => et.exam_id === effectiveSelectedExamId),
    [examTopics, effectiveSelectedExamId],
  );

  const activeExamLinkByTopicId = useMemo(() => {
    const map = new Map<string, ExamTopic>();
    for (const link of activeExamLinks) {
      map.set(link.topic_id, link);
    }
    return map;
  }, [activeExamLinks]);

  const activeExamStats = useMemo(() => {
    const total = activeExamLinks.length;
    const completed = activeExamLinks.filter((l) => l.theory_completed).length;
    return {
      total,
      completed,
      percent: total > 0 ? (completed / total) * 100 : 0,
    };
  }, [activeExamLinks]);

  // Subject form handlers
  const openCreateSubject = () => {
    setEditingSubject(null);
    setSubjName('');
    setSubjShort('');
    setSubjColor(pickNextUnusedSubjectColor(subjects));
    setShowSubjectForm(true);
  };

  const openEditSubject = (subj: Subject) => {
    setEditingSubject(subj);
    setSubjName(subj.name);
    setSubjShort(subj.short_name);
    setSubjColor(subj.color_hex);
    setShowSubjectForm(true);
  };

  const handleSaveSubject = async (e: FormEvent) => {
    e.preventDefault();
    if (!subjName.trim()) return;
    if (editingSubject) {
      await updateSubject(editingSubject.id, {
        name: subjName,
        short_name: subjShort || deriveShortName(subjName),
        color_hex: subjColor,
      });
      pushToast({ tone: 'success', message: 'Disciplina atualizada.' });
    } else {
      const created = await createSubject({
        name: subjName,
        short_name: subjShort || deriveShortName(subjName),
        color_hex: subjColor,
        is_archived: false,
      });
      setSelectedSubjectId(created.id);
      pushToast({ tone: 'success', message: `Disciplina "${created.name}" criada.` });
    }
    setShowSubjectForm(false);
  };

  const handleDeleteSubject = async (subj: Subject) => {
    const ok = window.confirm(
      `Excluir a disciplina "${subj.name}" e todos os seus assuntos do catálogo? Sessões já registradas continuam preservadas.`,
    );
    if (!ok) return;
    await softDeleteSubject(subj.id);
    pushToast({ tone: 'info', message: `Disciplina "${subj.name}" excluída.` });
  };

  // Topic CRUD handlers
  const handleAddTopicSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!effectiveSelectedSubjectId || !newTopicName.trim() || addingParentId === undefined) return;
    await createTopic({
      subject_id: effectiveSelectedSubjectId,
      parent_topic_id: addingParentId,
      name: newTopicName,
    });
    setNewTopicName('');
    setAddingParentId(undefined);
    pushToast({ tone: 'success', message: 'Assunto adicionado.' });
  };

  const handleRenameTopicSubmit = async (topicId: string) => {
    if (!editingTopicName.trim()) return;
    await updateTopic(topicId, { name: editingTopicName });
    setEditingTopicId(null);
    setEditingTopicName('');
  };

  const handleDeleteTopic = async (topic: Topic) => {
    const ok = window.confirm(
      `Excluir "${topic.name}" e eventuais subassuntos filhos?`,
    );
    if (!ok) return;
    await softDeleteTopic(topic.id);
    pushToast({ tone: 'info', message: 'Assunto removido.' });
  };

  // Exam form handlers
  const openCreateExam = () => {
    setEditingExam(null);
    setExamName('');
    setExamBoard('');
    setExamScoring('standard');
    setExamDate('');
    setExamActive(true);
    setShowExamForm(true);
  };

  const openEditExam = (exam: Exam) => {
    setEditingExam(exam);
    setExamName(exam.name);
    setExamBoard(exam.board);
    setExamScoring(exam.scoring_mode);
    setExamDate(exam.exam_date ?? '');
    setExamActive(exam.is_active);
    setShowExamForm(true);
  };

  const handleSaveExam = async (e: FormEvent) => {
    e.preventDefault();
    if (!examName.trim()) return;
    if (editingExam) {
      await updateExam(editingExam.id, {
        name: examName,
        board: examBoard,
        scoring_mode: examScoring,
        exam_date: examDate || null,
        is_active: examActive,
      });
      pushToast({ tone: 'success', message: 'Edital atualizado.' });
    } else {
      const created = await createExam({
        name: examName,
        board: examBoard,
        scoring_mode: examScoring,
        exam_date: examDate || null,
        is_active: examActive,
      });
      setSelectedExamId(created.id);
      pushToast({ tone: 'success', message: `Edital "${created.name}" criado.` });
    }
    setShowExamForm(false);
  };

  const handleDeleteExam = async (exam: Exam) => {
    const ok = window.confirm(`Excluir o edital "${exam.name}" e seus vínculos de assuntos?`);
    if (!ok) return;
    await softDeleteExam(exam.id);
    pushToast({ tone: 'info', message: `Edital "${exam.name}" excluído.` });
  };

  const handleLinkAllSubjectTopics = async (subjectId: string) => {
    if (!activeExam || !subjectId) return;
    const subjectTopicList = topics.filter((t) => t.subject_id === subjectId);
    let added = 0;
    for (const t of subjectTopicList) {
      if (!activeExamLinkByTopicId.has(t.id)) {
        await linkTopicToExam({ exam_id: activeExam.id, topic_id: t.id });
        added += 1;
      }
    }
    pushToast({
      tone: 'success',
      message:
        added > 0
          ? `${added} assunto(s) vinculados ao edital.`
          : 'Todos os assuntos dessa disciplina já estavam vinculados.',
    });
  };

  const linkableTopics = useMemo(() => {
    const targetSubj = linkSubjectFilter || sortedSubjects[0]?.id || '';
    if (!targetSubj) return [];
    return buildTopicTree(topics.filter((t) => t.subject_id === targetSubj));
  }, [linkSubjectFilter, sortedSubjects, topics]);

  const renderCatalogTopicTree = (
    nodes: ReturnType<typeof buildTopicTree>,
    depth: number,
  ) =>
    nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const isCollapsed = Boolean(collapsedTopics[node.topic.id]);
      const isEditing = editingTopicId === node.topic.id;

      return (
        <div key={node.topic.id} className="min-w-0">
          <div
            className="group flex min-w-0 items-center gap-2 rounded-xl px-2 py-2 text-xs transition hover:bg-slate-100 dark:hover:bg-zinc-900/90"
            style={{ paddingLeft: `${Math.min(depth, 5) * 16 + 8}px` }}
          >
            {hasChildren ? (
              <button
                type="button"
                onClick={() =>
                  setCollapsedTopics((prev) => ({
                    ...prev,
                    [node.topic.id]: !prev[node.topic.id],
                  }))
                }
                className="shrink-0 rounded p-0.5 text-slate-500 dark:text-zinc-500 hover:bg-slate-200/80 dark:hover:bg-zinc-800 hover:text-slate-900 dark:hover:text-zinc-200"
              >
                {isCollapsed ? (
                  <ChevronRight className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
            ) : (
              <span className="inline-block w-4 shrink-0 text-center text-slate-400 dark:text-zinc-700">•</span>
            )}

            {isEditing ? (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 sm:flex-nowrap">
                <input
                  type="text"
                  autoFocus
                  value={editingTopicName}
                  onChange={(e) => setEditingTopicName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleRenameTopicSubmit(node.topic.id);
                    if (e.key === 'Escape') setEditingTopicId(null);
                  }}
                  className="min-w-0 flex-1 rounded-lg border border-emerald-500 dark:border-emerald-500/60 bg-white dark:bg-zinc-950 px-2 py-1 text-xs text-slate-900 dark:text-zinc-100 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleRenameTopicSubmit(node.topic.id)}
                  className="shrink-0 rounded-lg bg-emerald-600 dark:bg-emerald-500 px-2 py-1 text-[11px] font-semibold text-white dark:text-zinc-950"
                >
                  Salvar
                </button>
              </div>
            ) : (
              <>
                <span className="min-w-0 flex-1 break-words font-medium text-slate-800 dark:text-zinc-200">
                  {node.topic.name}
                </span>
                <div className="flex shrink-0 items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                  <button
                    type="button"
                    title="Adicionar subassunto"
                    onClick={() => {
                      setAddingParentId(node.topic.id);
                      setNewTopicName('');
                    }}
                    className="rounded-md p-1 text-slate-600 dark:text-zinc-400 transition hover:bg-slate-200/80 dark:hover:bg-zinc-800 hover:text-emerald-700 dark:hover:text-emerald-300"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Renomear assunto"
                    onClick={() => {
                      setEditingTopicId(node.topic.id);
                      setEditingTopicName(node.topic.name);
                    }}
                    className="rounded-md p-1 text-slate-600 dark:text-zinc-400 transition hover:bg-slate-200/80 dark:hover:bg-zinc-800 hover:text-slate-900 dark:hover:text-zinc-100"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Excluir assunto"
                    onClick={() => void handleDeleteTopic(node.topic)}
                    className="rounded-md p-1 text-slate-600 dark:text-zinc-400 transition hover:bg-rose-50 dark:hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </>
            )}
          </div>

          {addingParentId === node.topic.id && (
            <form
              onSubmit={handleAddTopicSubmit}
              className="my-1.5 flex min-w-0 flex-wrap items-center gap-2 pr-2 sm:flex-nowrap"
              style={{ paddingLeft: `${Math.min(depth + 1, 5) * 16 + 12}px` }}
            >
              <input
                type="text"
                autoFocus
                placeholder={`Subassunto de "${node.topic.name}"...`}
                value={newTopicName}
                onChange={(e) => setNewTopicName(e.target.value)}
                className="w-full min-w-0 flex-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none sm:w-auto"
              />
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="submit"
                  className="rounded-lg bg-emerald-600 dark:bg-emerald-500 px-2.5 py-1.5 text-xs font-semibold text-white dark:text-zinc-950"
                >
                  Adicionar
                </button>
                <button
                  type="button"
                  onClick={() => setAddingParentId(undefined)}
                  className="rounded-lg px-2 py-1.5 text-xs text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200"
                >
                  Cancelar
                </button>
              </div>
            </form>
          )}

          {hasChildren && !isCollapsed && renderCatalogTopicTree(node.children, depth + 1)}
        </div>
      );
    });

  const renderExamLinkPickerTree = (
    nodes: ReturnType<typeof buildTopicTree>,
    depth: number,
  ) =>
    nodes.map((node) => {
      const link = activeExamLinkByTopicId.get(node.topic.id);
      return (
        <div key={node.topic.id} className="min-w-0">
          <div
            className="flex min-w-0 items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs hover:bg-slate-100 dark:hover:bg-zinc-900/70"
            style={{ paddingLeft: `${Math.min(depth, 5) * 14 + 8}px` }}
          >
            <span
              title={node.topic.name}
              className="min-w-0 flex-1 break-words line-clamp-2 text-slate-700 dark:text-zinc-300"
            >
              {node.topic.name}
            </span>
            {link ? (
              <button
                type="button"
                onClick={() => void unlinkExamTopic(link.id)}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2 py-1 text-[11px] text-slate-600 dark:text-zinc-400 transition hover:border-rose-400 dark:hover:border-rose-500/40 hover:text-rose-700 dark:hover:text-rose-300"
              >
                <Unlink className="h-3 w-3 shrink-0" />
                Desvincular
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  activeExam &&
                  void linkTopicToExam({ exam_id: activeExam.id, topic_id: node.topic.id })
                }
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-emerald-50 dark:bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 transition hover:bg-emerald-100 dark:hover:bg-emerald-500/25"
              >
                <Link2 className="h-3 w-3 shrink-0" />
                Vincular
              </button>
            )}
          </div>
          {node.children.length > 0 && renderExamLinkPickerTree(node.children, depth + 1)}
        </div>
      );
    });

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
            Editais & Matérias
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-zinc-400">
            Catálogo canônico global de disciplinas e assuntos multinível reutilizáveis entre editais.
          </p>
        </div>

        <button
          id="btn-open-bulk-import"
          type="button"
          onClick={() => setBulkImportOpen(true)}
          className="inline-flex w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-emerald-600 dark:bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-white dark:text-zinc-950 transition hover:bg-emerald-500 dark:hover:bg-emerald-400 sm:w-auto"
        >
          <Upload className="h-4 w-4" />
          Importar Edital em Massa
        </button>
      </div>

      {/* Sub-tab Switcher */}
      <div className="flex w-full flex-wrap gap-1 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 p-1 text-xs sm:inline-flex sm:w-auto">
        <button
          id="subtab-subjects"
          type="button"
          onClick={() => setSubTab('subjects')}
          className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 font-medium transition sm:flex-none sm:px-3.5 ${
            subTab === 'subjects'
              ? 'bg-white shadow-xs dark:bg-zinc-800 text-slate-900 dark:text-zinc-50'
              : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
          }`}
        >
          <BookOpen className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Disciplinas & Assuntos ({subjects.length})</span>
        </button>
        <button
          id="subtab-exams"
          type="button"
          onClick={() => setSubTab('exams')}
          className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 font-medium transition sm:flex-none sm:px-3.5 ${
            subTab === 'exams'
              ? 'bg-white shadow-xs dark:bg-zinc-800 text-slate-900 dark:text-zinc-50'
              : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
          }`}
        >
          <GraduationCap className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Editais ({exams.length})</span>
        </button>
      </div>

      {/* SUBJECTS & TOPICS VIEW */}
      {subTab === 'subjects' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Subjects List */}
          <section className="min-w-0 rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-4 lg:col-span-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="min-w-0 truncate text-sm font-semibold text-slate-900 dark:text-zinc-100">
                Disciplinas Canônicas
              </h2>
              <button
                id="btn-new-subject"
                type="button"
                onClick={openCreateSubject}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-slate-200/85 dark:bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-slate-900 dark:text-zinc-100 transition hover:bg-slate-300/80 dark:hover:bg-zinc-700"
              >
                <Plus className="h-3.5 w-3.5" />
                Nova
              </button>
            </div>

            {showSubjectForm && (
              <form
                onSubmit={handleSaveSubject}
                className="mb-4 space-y-3 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-3.5"
              >
                <div className="text-xs font-semibold text-slate-800 dark:text-zinc-200">
                  {editingSubject ? 'Editar Disciplina' : 'Nova Disciplina'}
                </div>
                <input
                  id="input-subject-name"
                  type="text"
                  required
                  placeholder="Ex.: Direito Constitucional"
                  value={subjName}
                  onChange={(e) => setSubjName(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
                />
                <input
                  id="input-subject-short"
                  type="text"
                  maxLength={8}
                  placeholder="Sigla (ex.: DCON) — opcional"
                  value={subjShort}
                  onChange={(e) => setSubjShort(e.target.value.toUpperCase())}
                  className="w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
                />
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] text-slate-500 dark:text-zinc-500">
                      Cor da Disciplina
                    </span>
                    <span className="font-mono-tabular text-[10px] text-slate-400 uppercase dark:text-zinc-500">
                      {subjColor}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {SUBJECT_COLOR_PALETTE.map((hex) => {
                      const isSelected = subjColor.toLowerCase() === hex.toLowerCase();
                      return (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => setSubjColor(hex)}
                          aria-label={`Cor ${hex}`}
                          aria-pressed={isSelected}
                          className={`flex h-6 w-6 items-center justify-center rounded-full transition ${
                            isSelected
                              ? 'ring-2 ring-slate-900 ring-offset-2 ring-offset-white dark:ring-zinc-100 dark:ring-offset-zinc-950'
                              : 'hover:scale-110'
                          }`}
                          style={{ backgroundColor: hex }}
                        >
                          {isSelected && (
                            <Check
                              className={`h-3.5 w-3.5 ${
                                isLightHexColor(hex) ? 'text-zinc-950' : 'text-white'
                              }`}
                            />
                          )}
                        </button>
                      );
                    })}

                    {/* Custom color swatch if user picked a hex outside the 20-color palette */}
                    {!SUBJECT_COLOR_PALETTE.some(
                      (c) => c.toLowerCase() === subjColor.trim().toLowerCase(),
                    ) && (
                      <label
                        title={`Cor personalizada selecionada (${subjColor}) — clique para alterar`}
                        className="relative flex h-6 w-6 cursor-pointer items-center justify-center rounded-full ring-2 ring-slate-900 ring-offset-2 ring-offset-white transition dark:ring-zinc-100 dark:ring-offset-zinc-950"
                        style={{ backgroundColor: subjColor }}
                      >
                        <Check
                          className={`h-3.5 w-3.5 ${
                            isLightHexColor(subjColor) ? 'text-zinc-950' : 'text-white'
                          }`}
                        />
                        <input
                          type="color"
                          aria-label="Alterar cor personalizada"
                          value={/^#[0-9a-fA-F]{6}$/.test(subjColor) ? subjColor : '#10b981'}
                          onChange={(e) => setSubjColor(e.target.value.toLowerCase())}
                          className="sr-only"
                        />
                      </label>
                    )}

                    {/* Discrete '+' custom color picker trigger */}
                    <label
                      title="Escolher cor personalizada"
                      className="relative flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border border-dashed border-slate-400 bg-slate-100 text-slate-600 transition hover:border-slate-600 hover:bg-slate-200 hover:text-slate-900 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <input
                        id="input-subject-custom-color"
                        type="color"
                        aria-label="Escolher cor personalizada"
                        value={/^#[0-9a-fA-F]{6}$/.test(subjColor) ? subjColor : '#10b981'}
                        onChange={(e) => setSubjColor(e.target.value.toLowerCase())}
                        className="sr-only"
                      />
                    </label>
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setShowSubjectForm(false)}
                    className="rounded-lg px-3 py-1.5 text-xs text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200"
                  >
                    Cancelar
                  </button>
                  <button
                    id="btn-save-subject"
                    type="submit"
                    className="rounded-lg bg-emerald-600 dark:bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-white dark:text-zinc-950 hover:bg-emerald-500 dark:hover:bg-emerald-400"
                  >
                    Salvar
                  </button>
                </div>
              </form>
            )}

            {sortedSubjects.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950/40 p-6 text-center text-xs text-slate-500 dark:text-zinc-500">
                Nenhuma disciplina cadastrada ainda. Crie manualmente ou use o Importador em Massa.
              </div>
            ) : (
              <ul className="space-y-1.5">
                {sortedSubjects.map((subj) => {
                  const isSelected = subj.id === effectiveSelectedSubjectId;
                  const count = topicCountBySubject.get(subj.id) ?? 0;
                  return (
                    <li
                      key={subj.id}
                      className={`group flex min-w-0 items-center justify-between gap-2 rounded-xl border px-3 py-2.5 transition ${
                        isSelected
                          ? 'border-slate-300 dark:border-zinc-700 bg-slate-100 dark:bg-zinc-900 text-slate-900 dark:text-zinc-50'
                          : 'border-transparent bg-slate-50 dark:bg-zinc-950/40 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-900/60'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedSubjectId(subj.id)}
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        <span
                          className="h-3 w-3 shrink-0 rounded-full"
                          style={{ backgroundColor: subj.color_hex }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={`truncate text-xs font-semibold ${
                                subj.is_archived ? 'line-through text-slate-500 dark:text-zinc-500' : ''
                              }`}
                            >
                              {subj.name}
                            </span>
                            <span className="shrink-0 rounded bg-slate-200/85 dark:bg-zinc-800 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-zinc-400">
                              {subj.short_name}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-zinc-500 tabular-nums">
                            {count} assunto{count === 1 ? '' : 's'}
                            {subj.is_archived ? ' • Arquivada' : ''}
                          </div>
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          title={subj.is_archived ? 'Desarquivar' : 'Arquivar'}
                          onClick={() =>
                            void updateSubject(subj.id, { is_archived: !subj.is_archived })
                          }
                          className="rounded-md p-1.5 text-slate-500 dark:text-zinc-500 transition hover:bg-slate-200/80 dark:hover:bg-zinc-800 hover:text-slate-900 dark:hover:text-zinc-200"
                        >
                          <Archive className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Editar disciplina"
                          onClick={() => openEditSubject(subj)}
                          className="rounded-md p-1.5 text-slate-500 dark:text-zinc-500 transition hover:bg-slate-200/80 dark:hover:bg-zinc-800 hover:text-slate-900 dark:hover:text-zinc-200"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Excluir disciplina"
                          onClick={() => void handleDeleteSubject(subj)}
                          className="rounded-md p-1.5 text-slate-500 dark:text-zinc-500 transition hover:bg-rose-50 dark:hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* N-Level Topic Tree */}
          <section className="min-w-0 rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-4 lg:col-span-7">
            {activeSubject ? (
              <>
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-zinc-800/80 pb-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className="h-3 w-3 shrink-0 rounded-full"
                      style={{ backgroundColor: activeSubject.color_hex }}
                    />
                    <div className="min-w-0">
                      <h2 className="break-words text-sm font-semibold text-slate-900 dark:text-zinc-100">
                        Assuntos de {activeSubject.name}
                      </h2>
                      <p className="text-[11px] text-slate-500 dark:text-zinc-500">
                        Árvore multinível expansível — clique no ícone de pasta para adicionar subassuntos.
                      </p>
                    </div>
                  </div>
                  <button
                    id="btn-new-root-topic"
                    type="button"
                    onClick={() => {
                      setAddingParentId(null);
                      setNewTopicName('');
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-slate-200/85 dark:bg-zinc-800 px-3 py-1.5 text-xs font-medium text-slate-900 dark:text-zinc-100 transition hover:bg-slate-300/80 dark:hover:bg-zinc-700"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Novo Assunto Raiz
                  </button>
                </div>

                {addingParentId === null && (
                  <form
                    onSubmit={handleAddTopicSubmit}
                    className="mb-3 flex flex-col gap-2 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-2.5 sm:flex-row sm:items-center"
                  >
                    <input
                      id="input-root-topic-name"
                      type="text"
                      autoFocus
                      placeholder="Nome do assunto raiz (ex.: Controle de Constitucionalidade)"
                      value={newTopicName}
                      onChange={(e) => setNewTopicName(e.target.value)}
                      className="min-w-0 flex-1 bg-transparent text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-600 focus:outline-none"
                    />
                    <div className="flex shrink-0 items-center justify-end gap-1.5">
                      <button
                        type="submit"
                        className="rounded-lg bg-emerald-600 dark:bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-white dark:text-zinc-950"
                      >
                        Adicionar
                      </button>
                      <button
                        type="button"
                        onClick={() => setAddingParentId(undefined)}
                        className="rounded-lg px-2 py-1.5 text-xs text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200"
                      >
                        Cancelar
                      </button>
                    </div>
                  </form>
                )}

                {topicTree.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950/40 p-8 text-center text-xs text-slate-500 dark:text-zinc-500">
                    Nenhum assunto cadastrado para {activeSubject.name}. Adicione manualmente ou use o Importador em Massa.
                  </div>
                ) : (
                  <div className="min-w-0 space-y-0.5">{renderCatalogTopicTree(topicTree, 0)}</div>
                )}
              </>
            ) : (
              <div className="flex h-48 items-center justify-center text-xs text-slate-500 dark:text-zinc-500">
                Selecione ou crie uma disciplina para gerenciar seus assuntos.
              </div>
            )}
          </section>
        </div>
      )}

      {/* EXAMS VIEW */}
      {subTab === 'exams' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Exams List */}
          <section className="min-w-0 rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-4 lg:col-span-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="min-w-0 truncate text-sm font-semibold text-slate-900 dark:text-zinc-100">
                Editais / Concursos
              </h2>
              <button
                id="btn-new-exam"
                type="button"
                onClick={openCreateExam}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-slate-200/85 dark:bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-slate-900 dark:text-zinc-100 transition hover:bg-slate-300/80 dark:hover:bg-zinc-700"
              >
                <Plus className="h-3.5 w-3.5" />
                Novo Edital
              </button>
            </div>

            {showExamForm && (
              <form
                onSubmit={handleSaveExam}
                className="mb-4 space-y-3 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-3.5"
              >
                <div className="text-xs font-semibold text-slate-800 dark:text-zinc-200">
                  {editingExam ? 'Editar Edital' : 'Novo Edital'}
                </div>
                <input
                  id="input-exam-name"
                  type="text"
                  required
                  placeholder="Ex.: Auditor Fiscal RFB 2026"
                  value={examName}
                  onChange={(e) => setExamName(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
                />
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    id="input-exam-board"
                    type="text"
                    placeholder="Banca (CEBRASPE, FGV...)"
                    value={examBoard}
                    onChange={(e) => setExamBoard(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    id="input-exam-date"
                    type="date"
                    value={examDate}
                    onChange={(e) => setExamDate(e.target.value)}
                    className="font-mono-tabular w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <select
                  value={examScoring}
                  onChange={(e) => setExamScoring(e.target.value as ScoringMode)}
                  className="w-full min-w-0 max-w-full rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
                >
                  {(Object.keys(SCORING_MODE_LABELS) as ScoringMode[]).map((mode) => (
                    <option key={mode} value={mode}>
                      {SCORING_MODE_LABELS[mode]}
                    </option>
                  ))}
                </select>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-zinc-300">
                  <input
                    type="checkbox"
                    checked={examActive}
                    onChange={(e) => setExamActive(e.target.checked)}
                    className="h-3.5 w-3.5 accent-emerald-500"
                  />
                  Edital ativo no momento
                </label>
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setShowExamForm(false)}
                    className="rounded-lg px-3 py-1.5 text-xs text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200"
                  >
                    Cancelar
                  </button>
                  <button
                    id="btn-save-exam"
                    type="submit"
                    className="rounded-lg bg-emerald-600 dark:bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-white dark:text-zinc-950 hover:bg-emerald-500 dark:hover:bg-emerald-400"
                  >
                    Salvar
                  </button>
                </div>
              </form>
            )}

            {exams.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950/40 p-6 text-center text-xs text-slate-500 dark:text-zinc-500">
                Nenhum edital cadastrado. Crie um edital para acompanhar seu progresso de teoria e vincular assuntos.
              </div>
            ) : (
              <ul className="space-y-2">
                {exams.map((exam) => {
                  const isSelected = exam.id === effectiveSelectedExamId;
                  const daysLeft = daysUntilDate(exam.exam_date);
                  const linkedCount = examTopics.filter((et) => et.exam_id === exam.id).length;

                  return (
                    <li
                      key={exam.id}
                      className={`min-w-0 rounded-xl border p-3 transition ${
                        isSelected
                          ? 'border-slate-300 dark:border-zinc-700 bg-slate-100 dark:bg-zinc-900'
                          : 'border-slate-200/80 dark:border-zinc-800/70 bg-slate-50 dark:bg-zinc-950/50 hover:bg-slate-100 dark:hover:bg-zinc-900/60'
                      }`}
                    >
                      <div className="flex min-w-0 items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedExamId(exam.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="min-w-0 break-words text-xs font-semibold text-slate-900 dark:text-zinc-100">
                              {exam.name}
                            </span>
                            {exam.board && (
                              <span className="shrink-0 rounded bg-slate-200/85 dark:bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:text-zinc-300">
                                {exam.board}
                              </span>
                            )}
                            {exam.is_active && (
                              <span className="shrink-0 rounded-full bg-emerald-50 dark:bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                                Ativo
                              </span>
                            )}
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-zinc-500 tabular-nums">
                            <span>{linkedCount} tópico(s)</span>
                            <span>
                              {exam.scoring_mode === 'net_penalty' ? 'Líquido (-1)' : 'Padrão'}
                            </span>
                            {exam.exam_date && (
                              <span className="inline-flex items-center gap-1 text-slate-600 dark:text-zinc-400">
                                <Calendar className="h-3 w-3 shrink-0" />
                                {exam.exam_date.split('-').reverse().join('/')}
                                {daysLeft !== null && daysLeft >= 0 && ` (${daysLeft}d)`}
                              </span>
                            )}
                          </div>
                        </button>

                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => openEditExam(exam)}
                            className="rounded-md p-1.5 text-slate-500 dark:text-zinc-500 hover:bg-slate-200/80 dark:hover:bg-zinc-800 hover:text-slate-900 dark:hover:text-zinc-200"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteExam(exam)}
                            className="rounded-md p-1.5 text-slate-500 dark:text-zinc-500 hover:bg-rose-50 dark:hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Exam Syllabus Topics & Linker */}
          <section className="min-w-0 space-y-4 rounded-2xl border border-slate-200 dark:border-zinc-800/90 bg-white shadow-xs dark:bg-zinc-900/50 dark:shadow-none p-4 lg:col-span-7">
            {activeExam ? (
              <>
                <div className="border-b border-slate-200 dark:border-zinc-800/80 pb-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="break-words text-sm font-semibold text-slate-900 dark:text-zinc-100">
                        Edital Verticalizado — {activeExam.name}
                      </h2>
                      <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400 tabular-nums">
                        Teoria concluída: {activeExamStats.completed} / {activeExamStats.total} tópicos (
                        {activeExamStats.percent.toFixed(1).replace('.', ',')}%)
                      </p>
                    </div>
                  </div>
                  <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/85 dark:bg-zinc-800">
                    <div
                      className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                      style={{ width: `${activeExamStats.percent}%` }}
                    />
                  </div>
                </div>

                {/* Linked Topics: Compact Zero-Overflow Rows on Mobile (< sm) + Full Table on >= sm */}
                {activeExamLinks.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950/40 p-6 text-center text-xs text-slate-500 dark:text-zinc-500">
                    Nenhum assunto vinculado a este edital. Vincule abaixo a partir do catálogo global ou use o Importador em Massa.
                  </div>
                ) : (
                  <>
                    {/* Mobile Compact Rows (zero horizontal scrolling, no clipped headers) */}
                    <div className="max-h-[26rem] overflow-y-auto rounded-xl border border-slate-200 dark:border-zinc-800/80 sm:hidden">
                      <ul className="divide-y divide-slate-200 bg-slate-50 pb-1 dark:divide-zinc-800/60 dark:bg-zinc-950/40">
                        {activeExamLinks.map((link) => {
                          const topic = topicById.get(link.topic_id);
                          const subj = topic ? subjectById.get(topic.subject_id) : undefined;
                          return (
                            <li key={link.id} className="min-w-0 space-y-2 p-3 text-xs">
                              <div className="flex min-w-0 items-start gap-2.5">
                                <input
                                  type="checkbox"
                                  aria-label={`Marcar teoria concluída para ${topic?.name ?? 'tópico'}`}
                                  checked={link.theory_completed}
                                  onChange={(e) =>
                                    void updateExamTopic(link.id, {
                                      theory_completed: e.target.checked,
                                    })
                                  }
                                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-emerald-500"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex min-w-0 items-start gap-1.5">
                                    {subj && (
                                      <span
                                        className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
                                        style={{ backgroundColor: subj.color_hex }}
                                        title={subj.name}
                                      />
                                    )}
                                    <span
                                      className={`min-w-0 flex-1 break-words leading-snug font-medium ${
                                        link.theory_completed
                                          ? 'text-slate-500 dark:text-zinc-500 line-through'
                                          : 'text-slate-800 dark:text-zinc-200'
                                      }`}
                                    >
                                      {topic?.name ?? 'Assunto removido'}
                                    </span>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  title="Desvincular do edital"
                                  aria-label={`Desvincular ${topic?.name ?? 'tópico'} do edital`}
                                  onClick={() => void unlinkExamTopic(link.id)}
                                  className="shrink-0 rounded p-1 text-slate-500 dark:text-zinc-500 hover:bg-rose-50 dark:hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300"
                                >
                                  <Unlink className="h-3.5 w-3.5" />
                                </button>
                              </div>

                              <div className="flex flex-wrap items-center gap-3 pl-6 text-[11px] text-slate-500 dark:text-zinc-400">
                                <label className="inline-flex items-center gap-1.5">
                                  <span>Cód.</span>
                                  <input
                                    key={`${link.id}-m-code-${link.syllabus_code ?? ''}`}
                                    type="text"
                                    defaultValue={link.syllabus_code ?? ''}
                                    placeholder="1.1"
                                    onBlur={(e) => {
                                      const next = e.target.value.trim() || null;
                                      if (next !== link.syllabus_code) {
                                        void updateExamTopic(link.id, { syllabus_code: next });
                                      }
                                    }}
                                    className="font-mono-tabular w-16 rounded border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-1.5 py-0.5 text-[11px] text-slate-800 dark:text-zinc-200 focus:border-emerald-500 focus:outline-none"
                                  />
                                </label>
                                <label className="inline-flex items-center gap-1.5">
                                  <span>Peso</span>
                                  <input
                                    key={`${link.id}-m-weight-${link.weight}`}
                                    type="number"
                                    inputMode="decimal"
                                    min={0.5}
                                    max={10}
                                    step={0.5}
                                    defaultValue={link.weight}
                                    onBlur={(e) => {
                                      const parsed = Number(e.target.value.replace(',', '.'));
                                      const val = Math.max(
                                        0.5,
                                        Math.min(10, Number.isFinite(parsed) && parsed > 0 ? parsed : 1),
                                      );
                                      if (val !== link.weight) {
                                        void updateExamTopic(link.id, { weight: val });
                                      }
                                    }}
                                    className="font-mono-tabular w-14 rounded border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-1.5 py-0.5 text-right text-[11px] text-slate-800 dark:text-zinc-200 focus:border-emerald-500 focus:outline-none"
                                  />
                                </label>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </div>

                    {/* Desktop/Tablet Table */}
                    <div className="hidden max-h-[26rem] w-full max-w-full overflow-x-auto overflow-y-auto rounded-xl border border-slate-200 dark:border-zinc-800/80 sm:block">
                      <table className="w-full min-w-[480px] border-collapse text-left text-xs">
                        <thead className="sticky top-0 z-10 bg-white dark:bg-zinc-950 text-[10px] font-semibold tracking-wider text-slate-600 dark:text-zinc-400 uppercase">
                          <tr className="border-b border-slate-200 dark:border-zinc-800">
                            <th className="w-12 px-3 py-2.5">Teoria</th>
                            <th className="w-20 px-3 py-2.5">Cód.</th>
                            <th className="px-3 py-2.5">Assunto</th>
                            <th className="w-20 px-3 py-2.5 text-right">Peso</th>
                            <th className="w-10 px-2 py-2.5" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 bg-slate-50 dark:divide-zinc-800/60 dark:bg-zinc-950/40">
                          {activeExamLinks.map((link) => {
                            const topic = topicById.get(link.topic_id);
                            const subj = topic ? subjectById.get(topic.subject_id) : undefined;
                            return (
                              <tr key={link.id} className="hover:bg-slate-100 dark:hover:bg-zinc-900/60">
                                <td className="px-3 py-2">
                                  <input
                                    type="checkbox"
                                    aria-label={`Marcar teoria concluída para ${topic?.name ?? 'tópico'}`}
                                    checked={link.theory_completed}
                                    onChange={(e) =>
                                      void updateExamTopic(link.id, {
                                        theory_completed: e.target.checked,
                                      })
                                    }
                                    className="h-4 w-4 cursor-pointer accent-emerald-500"
                                  />
                                </td>
                                <td className="px-3 py-2">
                                  <input
                                    key={`${link.id}-code-${link.syllabus_code ?? ''}`}
                                    type="text"
                                    defaultValue={link.syllabus_code ?? ''}
                                    placeholder="1.1"
                                    onBlur={(e) => {
                                      const next = e.target.value.trim() || null;
                                      if (next !== link.syllabus_code) {
                                        void updateExamTopic(link.id, { syllabus_code: next });
                                      }
                                    }}
                                    className="font-mono-tabular w-14 rounded border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-1.5 py-0.5 text-[11px] text-slate-800 dark:text-zinc-200 focus:border-emerald-500 focus:outline-none"
                                  />
                                </td>
                                <td className="px-3 py-2">
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    {subj && (
                                      <span
                                        className="h-2 w-2 shrink-0 rounded-full"
                                        style={{ backgroundColor: subj.color_hex }}
                                        title={subj.name}
                                      />
                                    )}
                                    <span
                                      className={`break-words ${
                                        link.theory_completed
                                          ? 'text-slate-500 dark:text-zinc-500 line-through'
                                          : 'text-slate-800 dark:text-zinc-200'
                                      }`}
                                    >
                                      {topic?.name ?? 'Assunto removido'}
                                    </span>
                                  </div>
                                </td>
                                <td className="px-3 py-2 text-right">
                                  <input
                                    key={`${link.id}-weight-${link.weight}`}
                                    type="number"
                                    inputMode="decimal"
                                    min={0.5}
                                    max={10}
                                    step={0.5}
                                    defaultValue={link.weight}
                                    onBlur={(e) => {
                                      const parsed = Number(e.target.value.replace(',', '.'));
                                      const val = Math.max(
                                        0.5,
                                        Math.min(10, Number.isFinite(parsed) && parsed > 0 ? parsed : 1),
                                      );
                                      if (val !== link.weight) {
                                        void updateExamTopic(link.id, { weight: val });
                                      }
                                    }}
                                    className="font-mono-tabular w-14 rounded border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-1.5 py-0.5 text-right text-[11px] text-slate-800 dark:text-zinc-200 focus:border-emerald-500 focus:outline-none"
                                  />
                                </td>
                                <td className="px-2 py-2 text-right">
                                  <button
                                    type="button"
                                    title="Desvincular do edital"
                                    onClick={() => void unlinkExamTopic(link.id)}
                                    className="rounded p-1 text-slate-500 dark:text-zinc-500 hover:bg-rose-50 dark:hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300"
                                  >
                                    <Unlink className="h-3.5 w-3.5" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}

                {/* Link Topics from Global Catalog */}
                {sortedSubjects.length > 0 && (
                  <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200 dark:border-zinc-800/80 bg-slate-50 dark:bg-zinc-950/60 p-3.5">
                    <div className="mb-3 space-y-2">
                      <span className="block text-xs font-semibold text-slate-800 dark:text-zinc-200">
                        Vincular Assuntos do Catálogo Global
                      </span>
                      <div className="flex min-w-0 w-full flex-col items-stretch gap-2 sm:flex-row sm:items-center">
                        <select
                          aria-label="Selecionar disciplina do catálogo global para vincular"
                          value={linkSubjectFilter || sortedSubjects[0]?.id || ''}
                          onChange={(e) => setLinkSubjectFilter(e.target.value)}
                          className="w-full min-w-0 max-w-full flex-1 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-2.5 py-2 text-xs text-slate-800 dark:text-zinc-200 focus:border-emerald-500 focus:outline-none sm:py-1.5"
                        >
                          {sortedSubjects.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            void handleLinkAllSubjectTopics(
                              linkSubjectFilter || sortedSubjects[0]?.id || '',
                            )
                          }
                          className="inline-flex w-full shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs font-medium text-slate-800 dark:text-zinc-200 transition hover:bg-slate-200/80 dark:hover:bg-zinc-800 sm:w-auto sm:py-1.5 sm:text-[11px]"
                        >
                          Vincular todos
                        </button>
                      </div>
                    </div>
                    <div className="max-h-56 min-w-0 overflow-x-hidden overflow-y-auto">
                      {linkableTopics.length === 0 ? (
                        <p className="py-4 text-center text-xs text-slate-500 dark:text-zinc-500">
                          Esta disciplina ainda não possui assuntos cadastrados.
                        </p>
                      ) : (
                        renderExamLinkPickerTree(linkableTopics, 0)
                      )}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="flex h-48 items-center justify-center text-xs text-slate-500 dark:text-zinc-500">
                Selecione ou crie um edital para vincular assuntos do catálogo global.
              </div>
            )}
          </section>
        </div>
      )}

      <BulkImportModal
        open={bulkImportOpen}
        onClose={() => setBulkImportOpen(false)}
        exams={exams}
        subjects={subjects}
        topics={topics}
        defaultSubjectId={subTab === 'subjects' ? effectiveSelectedSubjectId || null : null}
        defaultExamId={subTab === 'exams' ? effectiveSelectedExamId || null : null}
      />
    </div>
  );
}
