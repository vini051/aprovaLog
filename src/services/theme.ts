import { readNamespacedItem, STORAGE_KEYS, writeNamespacedItem } from './localStore';

export type ThemePreference = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

export const THEME_COLOR_DARK = '#09090b';
export const THEME_COLOR_LIGHT = '#f8fafc';

const FALLBACK_TRANSITION_CLASS = 'theme-transitioning';
const FALLBACK_TRANSITION_MS = 260;

let fallbackTimerId: ReturnType<typeof setTimeout> | null = null;

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'dark' || value === 'light' || value === 'system';
}

export function resolveThemePreference(
  preference: ThemePreference,
  systemPrefersDark: boolean,
): ResolvedTheme {
  if (preference === 'system') {
    return systemPrefersDark ? 'dark' : 'light';
  }
  return preference;
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function loadThemePreference(storageOverride?: Storage): ThemePreference {
  const raw = readNamespacedItem(STORAGE_KEYS.theme, storageOverride);
  return isThemePreference(raw) ? raw : 'dark';
}

export function saveThemePreference(
  preference: ThemePreference,
  storageOverride?: Storage,
): void {
  writeNamespacedItem(STORAGE_KEYS.theme, preference, storageOverride);
}

export function getNextThemePreference(current: ThemePreference): ThemePreference {
  if (current === 'dark') return 'light';
  if (current === 'light') return 'system';
  return 'dark';
}

export function applyResolvedThemeToDom(resolved: ResolvedTheme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (resolved === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  root.style.colorScheme = resolved;

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', resolved === 'dark' ? THEME_COLOR_DARK : THEME_COLOR_LIGHT);
  }
}

/**
 * Persists the user's theme preference locally and applies the resolved theme with a clean cross-fade:
 * 1. Instant swap when `prefers-reduced-motion: reduce` is enabled.
 * 2. View Transitions API (`document.startViewTransition`) when available (Chrome Desktop/Android).
 * 3. Temporary `.theme-transitioning` class removed after 260ms as a safe fallback.
 */
export function applyThemeWithFade(
  nextTheme: ThemePreference,
  options?: { persist?: boolean; storageOverride?: Storage; skipAnimation?: boolean },
): ResolvedTheme {
  const persist = options?.persist ?? true;
  if (persist) {
    saveThemePreference(nextTheme, options?.storageOverride);
  }

  const resolved = resolveThemePreference(nextTheme, getSystemPrefersDark());
  if (typeof document === 'undefined') {
    return resolved;
  }

  const root = document.documentElement;
  const currentlyDark = root.classList.contains('dark');
  const nextIsDark = resolved === 'dark';

  // Skip animation when reduced motion is preferred, explicitly requested, or visual state is unchanged
  if (options?.skipAnimation || prefersReducedMotion() || currentlyDark === nextIsDark) {
    applyResolvedThemeToDom(resolved);
    return resolved;
  }

  if (typeof document.startViewTransition === 'function') {
    try {
      document.startViewTransition(() => {
        applyResolvedThemeToDom(resolved);
      });
      return resolved;
    } catch {
      // Fall through to CSS transition fallback if View Transition fails
    }
  }

  if (fallbackTimerId !== null) {
    clearTimeout(fallbackTimerId);
    fallbackTimerId = null;
  }

  root.classList.add(FALLBACK_TRANSITION_CLASS);
  applyResolvedThemeToDom(resolved);

  fallbackTimerId = setTimeout(() => {
    root.classList.remove(FALLBACK_TRANSITION_CLASS);
    fallbackTimerId = null;
  }, FALLBACK_TRANSITION_MS);

  return resolved;
}
