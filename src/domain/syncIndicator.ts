import type { SyncStatusState } from '../types/sync';

export type SyncIndicatorKind =
  | 'unconfigured'
  | 'offline'
  | 'syncing'
  | 'error'
  | 'dirty'
  | 'synced';

export interface SyncIndicatorInput {
  isConfigured: boolean;
  isOnline: boolean;
  syncStatus: SyncStatusState;
  dirtyCount: number;
}

export interface SyncIndicatorState {
  kind: SyncIndicatorKind;
  label: string;
  tooltip: string;
  dotClass: string;
  actionLabel: string;
  actionShortLabel: string;
  isConfigured: boolean;
}

export const LOCAL_ONLY_TOOLTIP =
  'Dados salvos apenas neste navegador. Configure o GitHub Sync ou exporte backups JSON em Configurações.';

/**
 * Pure resolver for the global sync status indicator and primary top-bar action.
 * Never reports "Sincronizado" or a green status dot when GitHub Sync credentials
 * are not configured.
 */
export function resolveSyncIndicatorState(input: SyncIndicatorInput): SyncIndicatorState {
  const safeDirtyCount =
    Number.isFinite(input.dirtyCount) && input.dirtyCount > 0 ? Math.floor(input.dirtyCount) : 0;

  if (!input.isConfigured) {
    return {
      kind: 'unconfigured',
      label: 'Somente local',
      tooltip: LOCAL_ONLY_TOOLTIP,
      dotClass: 'bg-slate-400 dark:bg-zinc-500',
      actionLabel: 'Configurar Sync',
      actionShortLabel: 'Configurar',
      isConfigured: false,
    };
  }

  if (!input.isOnline) {
    return {
      kind: 'offline',
      label: 'Offline',
      tooltip:
        'Sem conexão com a internet. Suas alterações ficam salvas localmente e serão sincronizadas ao reconectar.',
      dotClass: 'bg-slate-400 dark:bg-zinc-500',
      actionLabel: 'Sincronizar Agora',
      actionShortLabel: 'Sync',
      isConfigured: true,
    };
  }

  if (input.syncStatus === 'syncing') {
    return {
      kind: 'syncing',
      label: 'Sincronizando...',
      tooltip: 'Sincronizando alterações com o repositório GitHub.',
      dotClass: 'bg-sky-500 dark:bg-sky-400 animate-pulse',
      actionLabel: 'Sincronizando...',
      actionShortLabel: 'Sync',
      isConfigured: true,
    };
  }

  if (input.syncStatus === 'error') {
    return {
      kind: 'error',
      label: 'Erro no sync',
      tooltip: 'Falha na última sincronização. Clique para abrir o log e ver detalhes.',
      dotClass: 'bg-rose-500 dark:bg-rose-400',
      actionLabel: 'Sincronizar Agora',
      actionShortLabel: 'Sync',
      isConfigured: true,
    };
  }

  if (safeDirtyCount > 0) {
    return {
      kind: 'dirty',
      label: `${safeDirtyCount} pendente${safeDirtyCount === 1 ? '' : 's'}`,
      tooltip:
        'Há alterações locais pendentes de envio ao GitHub. Clique para ver o log ou sincronize agora.',
      dotClass: 'bg-amber-500 dark:bg-amber-400',
      actionLabel: 'Sincronizar Agora',
      actionShortLabel: 'Sync',
      isConfigured: true,
    };
  }

  return {
    kind: 'synced',
    label: 'Sincronizado',
    tooltip: 'Tudo sincronizado com o GitHub. Clique para abrir o log de sincronização e backup.',
    dotClass: 'bg-emerald-500 dark:bg-emerald-400',
    actionLabel: 'Sincronizar Agora',
    actionShortLabel: 'Sync',
    isConfigured: true,
  };
}
