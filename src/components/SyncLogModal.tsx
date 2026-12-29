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
    const filename = await downloadLocalBackupJson();
    pushToast({
      tone: 'success',
      message: `Backup exportado: ${filename}`,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sync-log-modal-title"
    >
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div>
            <h2 id="sync-log-modal-title" className="text-base font-semibold text-zinc-100">
              Log de Sincronização (Últimos 10 Eventos)
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400 tabular-nums">
              Alterações locais pendentes: <strong className="text-zinc-200">{dirtyCount}</strong>
              {lastSyncedAt ? ` • Último sync: ${formatLogTime(lastSyncedAt)}` : ' • Ainda não sincronizado'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSyncLogModalOpen(false)}
            aria-label="Fechar modal de logs"
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {syncLogs.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/40 p-8 text-center">
              <p className="text-sm font-medium text-zinc-300">Nenhum evento de sincronização registrado</p>
              <p className="mt-1 text-xs text-zinc-500">
                Configure seu repositório privado na aba Configurações e clique em Sincronizar Agora.
              </p>
            </div>
          ) : (
            <ul className="space-y-2.5">
              {syncLogs.map((log) => {
                const badge =
                  log.level === 'success' ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  ) : log.level === 'error' ? (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                  ) : log.level === 'warning' ? (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  ) : (
                    <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                  );

                return (
                  <li
                    key={log.id}
                    className="rounded-xl border border-zinc-800/90 bg-zinc-900/70 p-3.5"
                  >
                    <div className="flex items-start gap-3">
                      {badge}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-medium text-zinc-100">{log.message}</span>
                          <span className="font-mono-tabular text-xs text-zinc-500">
                            {formatLogTime(log.timestamp)}
                          </span>
                        </div>
                        {log.details && (
                          <p className="mt-1 break-words text-xs text-zinc-400">{log.details}</p>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800 bg-zinc-900/50 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportBackup}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
            >
              <Download className="h-3.5 w-3.5" />
              Exportar Backup JSON
            </button>
            {syncLogs.length > 0 && (
              <button
                type="button"
                onClick={handleClear}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Limpar log
              </button>
            )}
          </div>
          <button
            type="button"
            disabled={syncStatus === 'syncing'}
            onClick={() => void triggerSync()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-500 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`} />
            {syncStatus === 'syncing' ? 'Sincronizando...' : 'Sincronizar Agora'}
          </button>
        </div>
      </div>
    </div>
  );
}
