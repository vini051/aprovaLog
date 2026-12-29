import { registerSW } from 'virtual:pwa-register';
import { db } from '../db/db';
import type { TimerStatus } from '../types/domain';

export interface SwUpdateGuard {
  onNeedRefresh: (applyUpdate: () => Promise<void>) => Promise<boolean>;
  onTimerStatusChange: (status: TimerStatus) => Promise<boolean>;
  hasPendingUpdate: () => boolean;
}

/**
 * Pure guard preventing Service Worker activation/reload while `active_timer.status === 'running'`.
 * When a new SW arrives during an active study session, the update is queued and applied only
 * once the timer stops running.
 */
export function createSwUpdateGuard(
  getTimerStatus: () => Promise<TimerStatus>,
): SwUpdateGuard {
  let pendingApply: (() => Promise<void>) | null = null;

  return {
    async onNeedRefresh(applyUpdate) {
      const status = await getTimerStatus();
      if (status === 'running') {
        pendingApply = applyUpdate;
        return false;
      }
      pendingApply = null;
      await applyUpdate();
      return true;
    },

    async onTimerStatusChange(status) {
      if (status !== 'running' && pendingApply !== null) {
        const fn = pendingApply;
        pendingApply = null;
        await fn();
        return true;
      }
      return false;
    },

    hasPendingUpdate() {
      return pendingApply !== null;
    },
  };
}

let initialized = false;

const appSwGuard = createSwUpdateGuard(async () => {
  try {
    const timer = await db.active_timer.get('current');
    return timer?.status ?? 'idle';
  } catch {
    return 'idle';
  }
});

/**
 * Registers the PWA Service Worker with timer-safe automatic updates.
 * Guarantees no reload is forced while `active_timer.status === 'running'`.
 */
export function initPwaUpdater(): void {
  if (initialized || typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  initialized = true;

  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      void appSwGuard
        .onNeedRefresh(async () => {
          await updateSW(true);
        })
        .catch(() => {
          // Ignore transient SW reload errors; next navigation/check will retry
        });
    },
  });
}

export function notifySwUpdaterTimerStatus(status: TimerStatus): void {
  void appSwGuard.onTimerStatusChange(status).catch(() => {
    // Ignore transient SW reload errors
  });
}
