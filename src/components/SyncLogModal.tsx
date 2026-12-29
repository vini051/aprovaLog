import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Info,
  RefreshCw,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { clearSyncLogs } from '../services/githubSync';
import { downloadLocalBackupJson } from '../services/backup';
import { useAppContext } from './AppContext';
import { ModalBackdrop } from './ModalBackdrop';

function formatLogTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function SyncLogModal() {
  const {
    syncLogModalOpen,
    setSyncLogModalOpen,
    syncLogs,
    dirtyCount,
    lastSyncedAt,
    syncStatus,
    triggerSync,
    refreshSyncMeta,
    pushToast,
  } = useAppContext();

  if (!syncLogModalOpen) return null;

  const handleClear = async () => {
    clearSyncLogs();
    await refreshSyncMeta();
  };

  const handleExportBackup = async () => {
    try {
      const filename = await downloadLocalBackupJson();
      pushToast({
        tone: 'success',
        message: `Backup exportado: ${filename}`,
      });
    } catch (error) {
      pushToast({
        tone: 'error',
        message: error instanceof Error ? error.message : 'Erro ao exportar backup JSON.',
      });
    }
  };

  return (
    <ModalBackdrop
      onClose={() => setSyncLogModalOpen(false)}
      ariaLabelledBy="sync-log-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm sm:p-4"
    >
      <div className="flex max-h-[90dvh] w-[calc(100vw-1.5rem)] max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950 sm:w-full">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-4 py-3.5 dark:border-zinc-800 sm:px-5 sm:py-4">
          <div className="min-w-0">
            <h2
              id="sync-log-modal-title"
              className="text-base font-semibold text-slate-900 dark:text-zinc-100"
            >
              Log de Sincronização (Últimos 10 Eventos)
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 tabular-nums dark:text-zinc-400">
              Alterações locais pendentes:{' '}
              <strong className="text-slate-900 dark:text-zinc-200">{dirtyCount}</strong>
              {lastSyncedAt
                ? ` • Último sync: ${formatLogTime(lastSyncedAt)}`
                : ' • Ainda não sincronizado'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSyncLogModalOpen(false)}
            aria-label="Fechar modal de logs"
            className="shrink-0 rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-x-hidden overflow-y-auto p-4 sm:p-5">
          {syncLogs.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center dark:border-zinc-800 dark:bg-zinc-900/40">
              <p className="text-sm font-medium text-slate-700 dark:text-zinc-300">
                Nenhum evento de sincronização registrado
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-zinc-500">
                Configure seu repositório privado na aba Configurações e clique em Sincronizar Agora.
              </p>
            </div>
          ) : (
            <ul className="space-y-2.5">
              {syncLogs.map((log) => {
                const badge =
                  log.level === 'success' ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : log.level === 'error' ? (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                  ) : log.level === 'warning' ? (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  ) : (
                    <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
                  );

                return (
                  <li
                    key={log.id}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-zinc-800/90 dark:bg-zinc-900/70"
                  >
                    <div className="flex items-start gap-3">
                      {badge}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="break-words text-sm font-medium text-slate-900 dark:text-zinc-100">
                            {log.message}
                          </span>
                          <span className="font-mono-tabular shrink-0 text-xs text-slate-500 dark:text-zinc-500">
                            {formatLogTime(log.timestamp)}
                          </span>
                        </div>
                        {log.details && (
                          <p className="mt-1 break-words text-xs text-slate-600 dark:text-zinc-400">
                            {log.details}
                          </p>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3.5 dark:border-zinc-800 dark:bg-zinc-900/50 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportBackup}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              Exportar Backup JSON
            </button>
            {syncLogs.length > 0 && (
              <button
                type="button"
                onClick={handleClear}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-200 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                Limpar log
              </button>
            )}
          </div>
          <button
            type="button"
            disabled={syncStatus === 'syncing'}
            onClick={() => void triggerSync()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
          >
            <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`} />
            {syncStatus === 'syncing' ? 'Sincronizando...' : 'Sincronizar Agora'}
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
}
