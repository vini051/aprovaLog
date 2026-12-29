import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, FileSpreadsheet, ListTree, Sparkles, X } from 'lucide-react';
import { applyBulkSyllabusImport } from '../db/repositories';
import {
  parseSyllabusText,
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
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTargetSubjectId(defaultSubjectId ?? '');
    setTargetExamId(defaultExamId ?? '');
  }, [open, defaultSubjectId, defaultExamId]);

  const preview = useMemo(
    () =>
      parseSyllabusText(rawText, {
        mode,
        targetSubjectId: targetSubjectId || null,
        existingSubjects: subjects,
        existingTopics: topics,
      }),
    [rawText, mode, targetSubjectId, subjects, topics],
  );

  if (!open) return null;

  const handleLoadSample = () => {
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

  const handleConfirmImport = async () => {
    if (preview.subjects.length === 0) return;
    setSaving(true);
    try {
      const res = await applyBulkSyllabusImport(preview, targetExamId || null);
      pushToast({
        tone: 'success',
        message: `Importação concluída: +${res.createdSubjects} disciplina(s), +${res.createdTopics} assunto(s)${
          res.linkedExamTopics > 0 ? `, ${res.linkedExamTopics} vínculo(s) no edital` : ''
        }.`,
      });
      setRawText('');
      onClose();
    } catch (error) {
      pushToast({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Erro ao importar edital.',
      });
    } finally {
      setSaving(false);
    }
  };

  const renderPreviewTopics = (nodes: readonly ParsedTopicNode[], depth: number) =>
    nodes.map((node) => (
      <div key={node.tempId}>
        <div
          className="flex items-center gap-2 py-1 text-xs"
          style={{ paddingLeft: `${depth * 18 + 8}px` }}
        >
          <span className="text-slate-400 dark:text-zinc-600">{depth > 0 ? '└' : '•'}</span>
          {node.syllabusCode && (
            <span className="font-mono-tabular rounded bg-slate-200/85 dark:bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300">
              {node.syllabusCode}
            </span>
          )}
          <span className="truncate text-slate-800 dark:text-zinc-200">{node.name}</span>
          <span
            className={`ml-auto shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
              node.isNew
                ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'bg-slate-200/75 dark:bg-zinc-800 text-slate-700 dark:text-zinc-400'
            }`}
          >
            {node.isNew ? 'Novo' : 'Existente'}
          </span>
        </div>
        {node.children.length > 0 && renderPreviewTopics(node.children, depth + 1)}
      </div>
    ));

  return (
    <ModalBackdrop
      onClose={onClose}
      ariaLabelledBy="bulk-import-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-4"
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-zinc-800 px-5 py-4">
          <div>
            <h2 id="bulk-import-title" className="text-base font-semibold text-slate-900 dark:text-zinc-100">
              Importador em Massa de Edital (Determinístico)
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400">
              Cole a estrutura do edital com deduplicação automática contra o catálogo canônico (sem acentos / case-insensitive).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar importador"
            className="rounded-lg p-1.5 text-slate-600 dark:text-zinc-400 transition hover:bg-slate-200/80 dark:hover:bg-zinc-800 hover:text-slate-900 dark:hover:text-zinc-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {/* Controls row */}
          <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <span className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400">
                Modo de Leitura
              </span>
              <div className="grid grid-cols-2 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 p-1">
                <button
                  type="button"
                  onClick={() => setMode('indented')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
                    mode === 'indented'
                      ? 'bg-white shadow-xs dark:bg-zinc-800 text-slate-900 dark:text-zinc-100'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <ListTree className="h-3.5 w-3.5" />
                  Indentada
                </button>
                <button
                  type="button"
                  onClick={() => setMode('delimited')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
                    mode === 'delimited'
                      ? 'bg-white shadow-xs dark:bg-zinc-800 text-slate-900 dark:text-zinc-100'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  Planilha / &gt;
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="import-subject"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Disciplina Alvo
              </label>
              <select
                id="import-subject"
                value={targetSubjectId}
                onChange={(e) => setTargetSubjectId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="">Detectar automaticamente do texto</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="import-exam"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400"
              >
                Vincular ao Edital (Opcional)
              </label>
              <select
                id="import-exam"
                value={targetExamId}
                onChange={(e) => setTargetExamId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 focus:border-emerald-500 focus:outline-none"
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
            <div className="flex flex-col">
              <div className="mb-1.5 flex items-center justify-between">
                <label
                  htmlFor="bulk-import-textarea"
                  className="text-xs font-medium text-slate-600 dark:text-zinc-400"
                >
                  {mode === 'indented'
                    ? 'Cole lista indentada (2 espaços ou TAB; prefixos 1.2.1 extraem o código)'
                    : 'Cole caminhos (Disciplina > Assunto > Subassunto) ou TSV/CSV do Excel'}
                </label>
                <button
                  type="button"
                  onClick={handleLoadSample}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300"
                >
                  <Sparkles className="h-3 w-3" />
                  Inserir exemplo
                </button>
              </div>
              <textarea
                id="bulk-import-textarea"
                rows={13}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder={
                  mode === 'indented'
                    ? 'Direito Constitucional:\n  1 Princípios Fundamentais\n    1.1 Fundamentos da República'
                    : 'Direito Constitucional > 1 Direitos Fundamentais > 1.1 Remédios Constitucionais'
                }
                className="font-mono-tabular flex-1 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900 p-3 text-xs leading-relaxed text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            {/* Live Tree Preview */}
            <div className="flex flex-col">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-xs font-medium text-slate-600 dark:text-zinc-400">
                  Preview em Árvore (antes de salvar)
                </span>
                <span className="tabular-nums text-[11px] text-slate-600 dark:text-zinc-400">
                  +{preview.stats.newSubjects} mat. • +{preview.stats.newTopics} novos •{' '}
                  {preview.stats.existingTopics} reaproveitados
                </span>
              </div>

              <div className="h-[290px] overflow-y-auto rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100/70 dark:bg-zinc-900/60 p-3">
                {preview.subjects.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-center text-xs text-slate-500 dark:text-zinc-500">
                    Cole seu texto ao lado para visualizar a árvore hierárquica e a deduplicação em tempo real.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {preview.subjects.map((subj) => (
                      <div
                        key={subj.tempId}
                        className="rounded-lg border border-slate-200 dark:border-zinc-800/80 bg-slate-50 dark:bg-zinc-950/70 p-2.5"
                      >
                        <div className="mb-1.5 flex items-center justify-between border-b border-slate-200/80 dark:border-zinc-800/70 pb-1.5">
                          <span className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                            {subj.name}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                              subj.isNew
                                ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'bg-slate-200/75 dark:bg-zinc-800 text-slate-700 dark:text-zinc-400'
                            }`}
                          >
                            {subj.isNew ? 'Nova Disciplina' : 'Disciplina Existente'}
                          </span>
                        </div>
                        {subj.topics.length === 0 ? (
                          <p className="px-2 py-1 text-[11px] text-slate-500 dark:text-zinc-500">
                            Nenhum assunto abaixo desta disciplina.
                          </p>
                        ) : (
                          renderPreviewTopics(subj.topics, 0)
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {preview.warnings.length > 0 && (
                <div className="mt-2.5 rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/80 dark:bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-300">
                  <div className="flex items-center gap-1.5 font-medium">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Avisos do parser
                  </div>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-amber-800 dark:text-amber-200/80">
                    {preview.warnings.slice(0, 4).map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/40 px-5 py-3.5">
          <div className="text-xs text-slate-600 dark:text-zinc-400 tabular-nums">
            Total na prévia: <strong className="text-slate-800 dark:text-zinc-200">{preview.stats.totalTopics}</strong> assunto(s)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 dark:border-zinc-800 px-4 py-2 text-xs font-medium text-slate-700 dark:text-zinc-300 transition hover:bg-slate-100 dark:hover:bg-zinc-900"
            >
              Cancelar
            </button>
            <button
              id="btn-confirm-bulk-import"
              type="button"
              disabled={saving || preview.subjects.length === 0}
              onClick={handleConfirmImport}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 dark:bg-emerald-500 px-4 py-2 text-xs font-semibold text-white dark:text-zinc-950 transition hover:bg-emerald-500 dark:hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Check className="h-4 w-4" />
              {saving ? 'Importando...' : 'Importar para o Catálogo'}
            </button>
          </div>
        </div>
      </div>
    </ModalBackdrop>
  );
}
