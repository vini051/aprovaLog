export interface WakeLockController {
  isSupported: boolean;
  acquire: () => Promise<boolean>;
  release: () => Promise<void>;
}

/**
 * Screen Wake Lock wrapper with silent fallback when unsupported.
 */
export function createWakeLockController(): WakeLockController {
  let sentinel: WakeLockSentinel | null = null;
  const isSupported =
    typeof navigator !== 'undefined' &&
    'wakeLock' in navigator &&
    typeof navigator.wakeLock?.request === 'function';

  const acquire = async (): Promise<boolean> => {
    if (!isSupported) return false;
    try {
      if (sentinel && !sentinel.released) return true;
      sentinel = await navigator.wakeLock.request('screen');
      sentinel.addEventListener('release', () => {
        sentinel = null;
      });
      return true;
    } catch {
      return false;
    }
  };

  const release = async (): Promise<void> => {
    try {
      if (sentinel && !sentinel.released) {
        await sentinel.release();
      }
    } catch {
      // Ignore silent release failures
    } finally {
      sentinel = null;
    }
  };

  return {
    isSupported,
    acquire,
    release,
  };
}
