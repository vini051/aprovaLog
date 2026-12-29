import { describe, expect, it } from 'vitest';
import {
  LOCAL_ONLY_TOOLTIP,
  resolveSyncIndicatorState,
} from './syncIndicator';

describe('resolveSyncIndicatorState', () => {
  it('always reports "Somente local" and "Configurar Sync" (never green/Sincronizado) when GitHub Sync is not configured', () => {
    const cases = [
      { isConfigured: false, isOnline: true, syncStatus: 'idle' as const, dirtyCount: 0 },
      { isConfigured: false, isOnline: true, syncStatus: 'success' as const, dirtyCount: 0 },
      { isConfigured: false, isOnline: true, syncStatus: 'idle' as const, dirtyCount: 5 },
      { isConfigured: false, isOnline: false, syncStatus: 'offline' as const, dirtyCount: 0 },
      { isConfigured: false, isOnline: true, syncStatus: 'error' as const, dirtyCount: 2 },
    ];

    for (const input of cases) {
      const state = resolveSyncIndicatorState(input);
      expect(state.kind).toBe('unconfigured');
      expect(state.label).toBe('Somente local');
      expect(state.tooltip).toBe(LOCAL_ONLY_TOOLTIP);
      expect(state.actionLabel).toBe('Configurar Sync');
      expect(state.isConfigured).toBe(false);
      expect(state.dotClass).not.toContain('emerald');
    }
  });

  it('reports pending local changes ("1 pendente" / "N pendentes") with amber dot when configured and dirtyCount > 0', () => {
    const single = resolveSyncIndicatorState({
      isConfigured: true,
      isOnline: true,
      syncStatus: 'idle',
      dirtyCount: 1,
    });
    expect(single.kind).toBe('dirty');
    expect(single.label).toBe('1 pendente');
    expect(single.dotClass).toContain('amber');
    expect(single.actionLabel).toBe('Sincronizar Agora');

    const plural = resolveSyncIndicatorState({
      isConfigured: true,
      isOnline: true,
      syncStatus: 'success',
      dirtyCount: 4,
    });
    expect(plural.kind).toBe('dirty');
    expect(plural.label).toBe('4 pendentes');
    expect(plural.dotClass).toContain('amber');
  });

  it('reports "Sincronizado" with green dot ONLY when configured, online, idle/success, and dirtyCount === 0', () => {
    const synced = resolveSyncIndicatorState({
      isConfigured: true,
      isOnline: true,
      syncStatus: 'success',
      dirtyCount: 0,
    });
    expect(synced.kind).toBe('synced');
    expect(synced.label).toBe('Sincronizado');
    expect(synced.dotClass).toContain('emerald');
    expect(synced.actionLabel).toBe('Sincronizar Agora');
  });

  it('reports syncing, error, and offline states accurately when configured', () => {
    const syncing = resolveSyncIndicatorState({
      isConfigured: true,
      isOnline: true,
      syncStatus: 'syncing',
      dirtyCount: 3,
    });
    expect(syncing.kind).toBe('syncing');
    expect(syncing.label).toBe('Sincronizando...');
    expect(syncing.dotClass).toContain('animate-pulse');

    const error = resolveSyncIndicatorState({
      isConfigured: true,
      isOnline: true,
      syncStatus: 'error',
      dirtyCount: 0,
    });
    expect(error.kind).toBe('error');
    expect(error.label).toBe('Erro no sync');
    expect(error.dotClass).toContain('rose');

    const offline = resolveSyncIndicatorState({
      isConfigured: true,
      isOnline: false,
      syncStatus: 'idle',
      dirtyCount: 2,
    });
    expect(offline.kind).toBe('offline');
    expect(offline.label).toBe('Offline');
    expect(offline.dotClass).not.toContain('emerald');
  });
});
