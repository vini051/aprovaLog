import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  FileSpreadsheet,
  FileUp,
  ListTree,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import { applyBulkSyllabusImport } from '../db/repositories';
import {
  parseSyllabusText,
  type ParsedSyllabusResult,
  type ParsedTopicNode,
  type SyllabusImportMode,
} from '../domain/syllabusParser';
import type { Exam, Subject, Topic } from '../types/domain';
import { useAppContext } from './AppContext';
import { ModalBackdrop } from './ModalBackdrop';

interface BulkImportModalProps {
  open: boolean;
  onClose: () => void;
  exams: readonly Exam[];
  subjects: readonly Subject[];
  topics: readonly Topic[];
  defaultSubjectId?: string | null;
  defaultExamId?: string | null;
}

const PREVIEW_MAX_NODES = 120;

const SAMPLE_INDENTED = `Direito Administrativo:
  1 Organização Administrativa
    1.1 Administração Direta e Indireta
    1.2 Autarquias, Fundações e Empresas Estatais
  2 Licitações e Contratos (Lei 14.133/2021)
    2.1 Princípios e Modalidades
      2.1.1 Pregão e Diálogo Competitivo
    2.2 Dispensa e Inexigibilidade`;

const SAMPLE_DELIMITED = `Disciplina > Assunto > Subassunto
Direito Constitucional > 1 Direitos Fundamentais > 1.1 Remédios Constitucionais
Direito Constitucional > 1 Direitos Fundamentais > 1.2 Nacionalidade
Direito Constitucional > 2 Organização do Estado > 2.1 Repartição de Competências
Língua Portuguesa > 1 Morfossintaxe > 1.1 Crase e Regência`;

interface PreviewFlatTopicRow {
  tempId: string;
  name: string;
  syllabusCode: string | null;
  isNew: boolean;
  depth: number;
}

interface PreviewSubjectSlice {
  tempId: string;
  name: string;
  isNew: boolean;
  totalTopicCount: number;
  rows: PreviewFlatTopicRow[];
}

function readFileAsUtf8(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Não foi possível ler o arquivo selecionado.'));
    reader.readAsText(file, 'UTF-8');
  });
}

function buildBoundedPreview(
  parsed: ParsedSyllabusResult,
  maxNodes: number,
): { subjects: PreviewSubjectSlice[]; renderedCount: number; hiddenCount: number } {
  const subjects: PreviewSubjectSlice[] = [];
  let renderedCount = 0;

  for (const subj of parsed.subjects) {
    const rows: PreviewFlatTopicRow[] = [];
    // Iterative DFS to collect bounded preview rows without recursion depth risk
    const stack: Array<{ node: ParsedTopicNode; depth: number }> = [];
    for (let i = subj.topics.length - 1; i >= 0; i -= 1) {
      stack.push({ node: subj.topics[i], depth: 0 });
    }

    let subjectTopicCount = 0;
    while (stack.length > 0) {
      const current = stack.pop()!;
      subjectTopicCount += 1;

      if (renderedCount < maxNodes) {
        rows.push({
          tempId: current.node.tempId,
          name: current.node.name,
          syllabusCode: current.node.syllabusCode,
          isNew: current.node.isNew,
          depth: current.depth,
        });
        renderedCount += 1;
      }

      for (let i = current.node.children.length - 1; i >= 0; i -= 1) {
        stack.push({ node: current.node.children[i], depth: current.depth + 1 });
      }
    }

    if (rows.length > 0 || subj.topics.length === 0) {
      if (renderedCount <= maxNodes || rows.length > 0 || subjects.length === 0) {
        subjects.push({
          tempId: subj.tempId,
          name: subj.name,
          isNew: subj.isNew,
          totalTopicCount: subjectTopicCount,
          rows,
        });
      }
    }
  }

  const hiddenCount = Math.max(0, parsed.stats.totalTopics - renderedCount);
  return { subjects, renderedCount, hiddenCount };
}

export function BulkImportModal({
  open,
  onClose,
  exams,
  subjects,
  topics,
  defaultSubjectId = null,
  defaultExamId = null,
}: BulkImportModalProps) {
  const { pushToast } = useAppContext();
  const [mode, setMode] = useState<SyllabusImportMode>('indented');
  const [targetSubjectId, setTargetSubjectId] = useState<string>(defaultSubjectId ?? '');
  const [targetExamId, setTargetExamId] = useState<string>(defaultExamId ?? '');
  const [rawText, setRawText] = useState<string>('');
  const [loadedFileName, setLoadedFileName] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const importingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Defer preview computation so pasting or typing 1.000+ lines never blocks the UI thread
  const deferredRawText = useDeferredValue(rawText);
  const isPreviewPending = deferredRawText !== rawText;

  useEffect(() => {
    if (!open) return;
    setTargetSubjectId(defaultSubjectId ?? '');
    setTargetExamId(defaultExamId ?? '');
    setImportError(null);
  }, [open, defaultSubjectId, defaultExamId]);

  const preview = useMemo<ParsedSyllabusResult>(() => {
    try {
      return parseSyllabusText(deferredRawText, {
        mode,
        targetSubjectId: targetSubjectId || null,
        existingSubjects: subjects,
        existingTopics: topics,
      });
    } catch {
      return {
        subjects: [],
        stats: {
          newSubjects: 0,
          existingSubjects: 0,
          newTopics: 0,
          existingTopics: 0,
          totalTopics: 0,
        },
        warnings: ['Não foi possível interpretar o texto fornecido. Verifique a formatação.'],
      };
    }
  }, [deferredRawText, mode, targetSubjectId, subjects, topics]);

  const boundedPreview = useMemo(
    () => buildBoundedPreview(preview, PREVIEW_MAX_NODES),
    [preview],
  );

  if (!open) return null;

  const handleSafeClose = () => {
    if (importingRef.current) return;
    onClose();
  };

  const handleLoadSample = () => {
    setImportError(null);
    setLoadedFileName(null);
    if (mode === 'indented') {
      if (targetSubjectId) {
        setRawText(
          `1 Organização Administrativa\n  1.1 Administração Direta e Indireta\n  1.2 Autarquias e Fundações\n2 Licitações e Contratos\n  2.1 Princípios\n    2.1.1 Modalidades`,
        );
      } else {
        setRawText(SAMPLE_INDENTED);
      }
    } else {
      setRawText(SAMPLE_DELIMITED);
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) return;

    setImportError(null);
    try {
      const content = await readFileAsUtf8(file);
      const lowerName = file.name.toLowerCase();
      if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv')) {
        setMode('delimited');
      }
      setRawText(content);
      setLoadedFileName(file.name);
      pushToast({
        tone: 'info',
        message: `Arquivo "${file.name}" carregado (${content.split(/\r?\n/).length} linhas).`,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Erro ao ler o arquivo selecionado.';
      setImportError(message);
      pushToast({ tone: 'error', message });
    } finally {
      input.value = '';
    }
  };

  const handleConfirmImport = async () => {
    if (importingRef.current || isImporting) return;
    if (!rawText.trim()) return;

    importingRef.current = true;
    setIsImporting(true);
    setImportError(null);

    try {
      // Always parse from the live rawText so 100% of pasted/uploaded content is imported
      // even if the deferred preview has not caught up yet.
      const toImport =
        deferredRawText === rawText
          ? preview
          : parseSyllabusText(rawText, {
              mode,
              targetSubjectId: targetSubjectId || null,
              existingSubjects: subjects,
              existingTopics: topics,
            });

      if (toImport.subjects.length === 0) {
        setImportError(
          'Nenhuma disciplina ou assunto válido encontrado no texto. Verifique o modo de leitura selecionado.',
        );
        return;
      }

      const res = await applyBulkSyllabusImport(toImport, targetExamId || null);
      pushToast({
        tone: 'success',
        message: `Importação concluída: +${res.createdSubjects} disciplina(s), +${res.createdTopics} assunto(s)${
          res.linkedExamTopics > 0 ? `, ${res.linkedExamTopics} vínculo(s) no edital` : ''
        }.`,
      });
      setRawText('');
      setLoadedFileName(null);
      onClose();
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Erro inesperado ao salvar os dados no banco local.';
      setImportError(message);
      pushToast({
        tone: 'error',
        message,
        durationMs: 6000,
      });
    } finally {
      importingRef.current = false;
      setIsImporting(false);
    }
  };

  return (
    <ModalBackdrop
      onClose={handleSafeClose}
      ariaLabelledBy="bulk-import-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-4"
    >
      <div className="flex max-h-[90dvh] w-[calc(100vw-1.5rem)] max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950 sm:w-full">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3.5 dark:border-zinc-800 sm:px-5 sm:py-4">
          <div className="min-w-0">
            <h2
              id="bulk-import-title"
              className="text-base font-semibold text-slate-900 dark:text-zinc-100"
            >
              Importador em Massa de Edital (Determinístico)
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400">
              Cole o texto ou carregue um arquivo com deduplicação automática contra o catálogo canônico (sem acentos / case-insensitive).
            </p>
          </div>
          <button
            type="button"
            disabled={isImporting}
            onClick={handleSafeClose}
            aria-label="Fechar importador"
            className="shrink-0 rounded-lg p-1.5 text-slate-600 transition hover:bg-slate-200/80 hover:text-slate-900 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-x-hidden overflow-y-auto p-4 sm:p-5">
          {importError && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-500/35 dark:bg-rose-500/10 dark:text-rose-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
              <div className="min-w-0 flex-1 break-words">{importError}</div>
            </div>
          )}

          {/* Controls row */}
          <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="min-w-0">
              <span className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400">
                Modo de Leitura
              </span>
              <div className="grid grid-cols-2 rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-zinc-800 dark:bg-zinc-900">
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={() => setMode('indented')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
                    mode === 'indented'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  <ListTree className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Indentada</span>
                </button>
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={() => setMode('delimited')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
                    mode === 'delimited'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  <FileSpreadsheet className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Planilha / &gt;</span>
                </button>
              </div>
            </div>

            <div className="min-w-0">
              <label
                htmlFor="import-subject"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Disciplina Alvo
              </label>
              <select
                id="import-subject"
                disabled={isImporting}
                value={targetSubjectId}
                onChange={(e) => setTargetSubjectId(e.target.value)}
                className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 bg-slate-100 px-3 py-2 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
              >
                <option value="">Detectar automaticamente do texto</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0">
              <label
                htmlFor="import-exam"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Vincular ao Edital (Opcional)
              </label>
              <select
                id="import-exam"
                disabled={isImporting}
                value={targetExamId}
                onChange={(e) => setTargetExamId(e.target.value)}
                className="w-full min-w-0 max-w-full rounded-xl border border-slate-200 bg-slate-100 px-3 py-2 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
              >
                <option value="">Apenas catálogo global</option>
                {exams.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Input Area */}
            <div className="flex min-w-0 flex-col">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="bulk-import-textarea"
                  className="min-w-0 text-xs font-medium text-slate-600 dark:text-zinc-400"
                >
                  {mode === 'indented'
                    ? 'Cole lista indentada (2 espaços ou TAB; prefixos 1.2.1 extraem o código)'
                    : 'Cole caminhos (Disciplina > Assunto > Subassunto) ou TSV/CSV do Excel'}
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={fileInputRef}
                    id="bulk-import-file-input"
                    type="file"
                    accept=".txt,.md,.csv,.tsv,text/plain,text/markdown,text/csv"
                    onChange={(e) => void handleFileChange(e)}
                    className="hidden"
                  />
                  <button
                    id="btn-bulk-import-upload"
                    type="button"
                    disabled={isImporting}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <FileUp className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                    Carregar arquivo (.txt, .md, .csv)
                  </button>

                  <button
                    type="button"
                    disabled={isImporting}
                    onClick={handleLoadSample}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-emerald-600 hover:text-emerald-700 disabled:opacity-50 dark:text-emerald-400 dark:hover:text-emerald-300"
                  >
                    <Sparkles className="h-3 w-3" />
                    Inserir exemplo
                  </button>
                </div>
              </div>

              {loadedFileName && (
                <div className="mb-1.5 flex items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-2.5 py-1 text-[11px] text-sky-800 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-200">
                  <span className="min-w-0 truncate">Arquivo carregado: {loadedFileName}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setLoadedFileName(null);
                      setRawText('');
                    }}
                    className="shrink-0 font-medium underline hover:no-underline"
                  >
                    Limpar
                  </button>
                </div>
              )}

              <textarea
                id="bulk-import-textarea"
                rows={12}
                disabled={isImporting}
                value={rawText}
                onChange={(e) => {
                  setRawText(e.target.value);
                  setImportError(null);
                }}
                placeholder={
                  mode === 'indented'
                    ? 'Direito Constitucional:\n  1 Princípios Fundamentais\n    1.1 Fundamentos da República'
                    : 'Direito Constitucional > 1 Direitos Fundamentais > 1.1 Remédios Constitucionais'
                }
                className="font-mono-tabular w-full min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-100 p-3 text-xs leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-600"
              />

              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500 dark:text-zinc-500">
                No celular, para editais muito extensos, prefira carregar como arquivo .txt ou .md para evitar corte do teclado.
              </p>
            </div>

            {/* Live Tree Preview (bounded to first 120 DOM nodes for mobile smoothness) */}
            <div className="flex min-w-0 flex-col">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-xs font-medium text-slate-600 dark:text-zinc-400">
                  Preview em Árvore {isPreviewPending ? '(atualizando...)' : '(antes de salvar)'}
                </span>
              </div>

              <div className="flex h-[290px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-100/70 dark:border-zinc-800 dark:bg-zinc-900/60">
                {/* Fixed summary header inside preview */}
                <div
                  id="bulk-import-preview-summary"
                  className="shrink-0 border-b border-slate-200 bg-white/90 px-3 py-2 text-[11px] font-medium text-slate-700 tabular-nums dark:border-zinc-800 dark:bg-zinc-950/90 dark:text-zinc-300"
                >
                  {preview.subjects.length}{' '}
                  {preview.subjects.length === 1 ? 'disciplina' : 'disciplinas'} •{' '}
                  {preview.stats.totalTopics}{' '}
                  {preview.stats.totalTopics === 1 ? 'assunto' : 'assuntos'} (
                  <span className="text-emerald-700 dark:text-emerald-400">
                    {preview.stats.newTopics}{' '}
                    {preview.stats.newTopics === 1 ? 'novo' : 'novos'}
                  </span>
                  ,{' '}
                  <span className="text-slate-600 dark:text-zinc-400">
                    {preview.stats.existingTopics} já{' '}
                    {preview.stats.existingTopics === 1 ? 'existente' : 'existentes'}
                  </span>
                  )
                </div>

                <div className="flex-1 overflow-x-hidden overflow-y-auto p-3">
                  {preview.subjects.length === 0 ? (
                    <div className="flex h-full items-center justify-center text-center text-xs text-slate-500 dark:text-zinc-500">
                      Cole seu texto ou carregue um arquivo ao lado para visualizar a árvore hierárquica e a deduplicação em tempo real.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {boundedPreview.subjects.map((subj) => (
                        <div
                          key={subj.tempId}
                          className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-2.5 dark:border-zinc-800/80 dark:bg-zinc-950/70"
                        >
                          <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-slate-200/80 pb-1.5 dark:border-zinc-800/70">
                            <span className="min-w-0 flex-1 truncate text-xs font-semibold text-slate-900 dark:text-zinc-100">
                              {subj.name}
                            </span>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                subj.isNew
                                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                                  : 'bg-slate-200/75 text-slate-700 dark:bg-zinc-800 dark:text-zinc-400'
                              }`}
                            >
                              {subj.isNew ? 'Nova Disciplina' : 'Disciplina Existente'}
                            </span>
                          </div>
                          {subj.rows.length === 0 ? (
                            <p className="px-2 py-1 text-[11px] text-slate-500 dark:text-zinc-500">
                              Nenhum assunto abaixo desta disciplina.
                            </p>
                          ) : (
                            <div>
                              {subj.rows.map((row) => (
                                <div
                                  key={row.tempId}
                                  className="flex min-w-0 items-center gap-2 py-1 text-xs"
                                  style={{ paddingLeft: `${Math.min(row.depth, 6) * 14 + 6}px` }}
                                >
                                  <span className="shrink-0 text-slate-400 dark:text-zinc-600">
                                    {row.depth > 0 ? '└' : '•'}
                                  </span>
                                  {row.syllabusCode && (
                                    <span className="font-mono-tabular shrink-0 rounded bg-slate-200/85 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:bg-zinc-800 dark:text-sky-300">
                                      {row.syllabusCode}
                                    </span>
                                  )}
                                  <span className="min-w-0 flex-1 truncate text-slate-800 dark:text-zinc-200">
                                    {row.name}
                                  </span>
                                  <span
                                    className={`ml-auto shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                      row.isNew
                                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                                        : 'bg-slate-200/75 text-slate-700 dark:bg-zinc-800 dark:text-zinc-400'
                                    }`}
                                  >
                                    {row.isNew ? 'Novo' : 'Existente'}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}

                      {boundedPreview.hiddenCount > 0 && (
                        <div
                          id="bulk-import-preview-truncated"
                          className="rounded-lg border border-dashed border-slate-300 bg-white/80 px-3 py-2 text-center text-[11px] font-medium text-slate-600 tabular-nums dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-400"
                        >
                          ... e mais {boundedPreview.hiddenCount}{' '}
                          {boundedPreview.hiddenCount === 1 ? 'item' : 'itens'} (todos serão importados)
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {preview.warnings.length > 0 && (
                <div className="mt-2.5 rounded-xl border border-amber-200 bg-amber-50/80 p-2.5 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                  <div className="flex items-center gap-1.5 font-medium">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    Avisos do parser
                  </div>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-amber-800 dark:text-amber-200/80">
                    {preview.warnings.slice(0, 4).map((w, idx) => (
                      <li key={idx} className="break-words">
                        {w}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-200 bg-slate-50 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900/40 sm:px-5 sm:py-3.5">
          <div className="text-xs text-slate-600 tabular-nums dark:text-zinc-400">
            Total na prévia:{' '}
            <strong className="text-slate-800 dark:text-zinc-200">
              {preview.stats.totalTopics}
            </strong>{' '}
            assunto(s)
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isImporting}
              onClick={handleSafeClose}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-40 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
            >
              Cancelar
            </button>
            <button
              id="btn-confirm-bulk-import"
              type="button"
              disabled={isImporting || !rawText.trim() || (!isPreviewPending && preview.subjects.length === 0)}
              onClick={() => void handleConfirmImport()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
            >
              {isImporting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Check className="h-4 w-4" />
              )}
              {isImporting ? 'Importando...' : 'Importar para o Catálogo'}
            </button>
          </div>
        </div>
      </div>
    </ModalBackdrop>
  );
}
