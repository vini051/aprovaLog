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
  let opVersion = 0;

  const isSupported =
    typeof navigator !== 'undefined' &&
    'wakeLock' in navigator &&
    typeof navigator.wakeLock?.request === 'function';

  const acquire = async (): Promise<boolean> => {
    if (!isSupported) return false;
    const myVersion = ++opVersion;
    try {
      if (sentinel && !sentinel.released) return true;
      const requested = await navigator.wakeLock.request('screen');
      if (myVersion !== opVersion) {
        // release() or a newer acquire() superseded this in-flight request
        try {
          if (!requested.released) await requested.release();
        } catch {
          // Ignore silent release failures
        }
        return false;
      }
      sentinel = requested;
      requested.addEventListener('release', () => {
        if (sentinel === requested) {
          sentinel = null;
        }
      });
      return true;
    } catch {
      return false;
    }
  };

  const release = async (): Promise<void> => {
    opVersion += 1;
    const current = sentinel;
    sentinel = null;
    try {
      if (current && !current.released) {
        await current.release();
      }
    } catch {
      // Ignore silent release failures
    }
  };

  return {
    isSupported,
    acquire,
    release,
  };
}
