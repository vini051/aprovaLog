import type { ReactNode } from 'react';
import {
  BarChart3,
  BookOpen,
  CalendarClock,
  Clock,
  Cloud,
  CloudOff,
  HardDrive,
  History,
  Monitor,
  Moon,
  RefreshCw,
  Repeat,
  Settings,
  Sun,
  Timer,
} from 'lucide-react';
import { formatClockMs } from '../domain/metrics';
import { resolveSyncIndicatorState } from '../domain/syncIndicator';
import { isGitHubConfigured } from '../services/githubSync';
import type { ThemePreference } from '../services/theme';
import { NAV_ITEMS, type NavTab } from '../types/navigation';
import { useAppContext } from './AppContext';

const TAB_ICONS: Record<NavTab, typeof BarChart3> = {
  dashboard: BarChart3,
  cycle: Repeat,
  study: Timer,
  reviews: CalendarClock,
  history: History,
  taxonomy: BookOpen,
  settings: Settings,
};

const THEME_LABELS: Record<ThemePreference, string> = {
  dark: 'Escuro',
  light: 'Claro',
  system: 'Sistema',
};

function ThemeIcon({ preference, className }: { preference: ThemePreference; className?: string }) {
  if (preference === 'light') return <Sun className={className} />;
  if (preference === 'system') return <Monitor className={className} />;
  return <Moon className={className} />;
}

interface AppShellProps {
  activeTab: NavTab;
  onNavigate: (tab: NavTab) => void;
  onOpenSyncSettings: () => void;
  children: ReactNode;
}

export function AppShell({
  activeTab,
  onNavigate,
  onOpenSyncSettings,
  children,
}: AppShellProps) {
  const {
    themePreference,
    setThemePreference,
    cycleTheme,
    isOnline,
    githubConfig,
    syncStatus,
    dirtyCount,
    dueReviewsBadge,
    triggerSync,
    setSyncLogModalOpen,
    activeTimer,
    displayElapsedMs,
    displayRemainingMs,
  } = useAppContext();

  const timerIsActive = activeTimer.status === 'running' || activeTimer.status === 'paused';
  const liveClockLabel =
    activeTimer.mode === 'pomodoro' && displayRemainingMs !== null
      ? formatClockMs(displayRemainingMs)
      : formatClockMs(displayElapsedMs);

  const totalDueReviews = dueReviewsBadge.overdue + dueReviewsBadge.today;

  const syncConfigured = isGitHubConfigured(githubConfig);
  const syncIndicator = resolveSyncIndicatorState({
    isConfigured: syncConfigured,
    isOnline,
    syncStatus,
    dirtyCount,
  });

  return (
    <div className="min-h-screen w-full max-w-full bg-slate-50 text-slate-900 dark:bg-zinc-950 dark:text-zinc-100">
      {/* Desktop Fixed Sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-slate-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-950 lg:flex">
        <div className="flex h-16 items-center gap-3 border-b border-slate-200 px-5 dark:border-zinc-800/80">
          <img
            src="./favicon.svg"
            alt="AprovaLog"
            className="h-8 w-8 rounded-lg shadow-sm"
          />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
              AprovaLog
            </div>
            <div className="truncate text-[11px] text-slate-500 dark:text-zinc-500">
              Concursos • Local-First
            </div>
          </div>
        </div>

        <nav aria-label="Navegação principal" className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = TAB_ICONS[item.id];
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                id={`nav-desktop-${item.id}`}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                  isActive
                    ? 'bg-slate-100 text-slate-900 shadow-xs ring-1 ring-slate-200 dark:bg-zinc-900 dark:text-zinc-50 dark:shadow-sm dark:ring-zinc-800'
                    : 'text-slate-600 hover:bg-slate-100/70 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-900/50 dark:hover:text-zinc-200'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    isActive
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-slate-400 dark:text-zinc-500'
                  }`}
                />
                <span className="truncate">{item.label}</span>
                {item.id === 'study' && timerIsActive && (
                  <span
                    className={`ml-auto font-mono-tabular rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${
                      activeTimer.status === 'running'
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                        : 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                    }`}
                  >
                    {liveClockLabel}
                  </span>
                )}
                {item.id === 'reviews' && totalDueReviews > 0 && (
                  <span
                    className={`ml-auto font-mono-tabular rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                      dueReviewsBadge.overdue > 0
                        ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                        : 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                    }`}
                  >
                    {totalDueReviews}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Single Desktop Theme Control in Sidebar Footer (Sync lives exclusively in Header) */}
        <div className="border-t border-slate-200 p-3 dark:border-zinc-800/80">
          <div
            role="group"
            aria-label="Selecionar tema"
            className="grid grid-cols-3 rounded-xl border border-slate-200 bg-slate-100 p-0.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-900/70"
          >
            {(['dark', 'light', 'system'] as const).map((pref) => {
              const active = themePreference === pref;
              return (
                <button
                  key={pref}
                  id={`sidebar-theme-${pref}`}
                  type="button"
                  onClick={() => setThemePreference(pref)}
                  className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 font-medium transition ${
                    active
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                      : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  <ThemeIcon preference={pref} className="h-3 w-3" />
                  <span>{THEME_LABELS[pref]}</span>
                </button>
              );
            })}
          </div>
        </div>
      </aside>

      {/* Main Content Wrapper */}
      <div className="flex min-h-screen w-full max-w-full min-w-0 flex-1 flex-col lg:pl-64">
        {/* Sticky Top Sync & Status Bar */}
        <header className="sticky top-0 z-20 flex h-14 w-full max-w-full min-w-0 items-center justify-between gap-2 border-b border-slate-200 bg-white/90 px-3 backdrop-blur-md dark:border-zinc-800/80 dark:bg-zinc-950/90 sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <img
              src="./favicon.svg"
              alt="AprovaLog"
              className="h-7 w-7 shrink-0 rounded-md lg:hidden"
            />
            <span className="truncate text-sm font-semibold text-slate-900 dark:text-zinc-100 lg:hidden">
              AprovaLog
            </span>
            {timerIsActive && activeTab !== 'study' && (
              <button
                type="button"
                onClick={() => onNavigate('study')}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                  activeTimer.status === 'running'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20'
                    : 'border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300 dark:hover:bg-amber-500/20'
                }`}
              >
                <Clock className="h-3.5 w-3.5 shrink-0" />
                <span className="font-mono-tabular font-semibold">{liveClockLabel}</span>
                <span className="hidden sm:inline">
                  {activeTimer.status === 'running' ? 'Em estudo' : 'Pausado'}
                </span>
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {/* Compact Theme Cycle Button — Mobile/Tablet ONLY (Desktop uses Sidebar footer) */}
            <button
              id="btn-header-theme-toggle"
              type="button"
              onClick={cycleTheme}
              aria-label={`Tema atual: ${THEME_LABELS[themePreference]}. Clique para alternar`}
              title={`Tema: ${THEME_LABELS[themePreference]} (clique para alternar)`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-100/80 px-2 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-200/80 hover:text-slate-900 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-300 dark:hover:bg-zinc-900 dark:hover:text-zinc-100 sm:px-2.5 lg:hidden"
            >
              <ThemeIcon preference={themePreference} className="h-3.5 w-3.5" />
              <span className="hidden md:inline">{THEME_LABELS[themePreference]}</span>
            </button>

            <button
              id="btn-sync-logs"
              type="button"
              onClick={() => setSyncLogModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-100/80 px-2 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-200/80 hover:text-slate-900 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-300 dark:hover:bg-zinc-900 dark:hover:text-zinc-100 sm:px-2.5"
              title={syncIndicator.tooltip}
            >
              {!syncIndicator.isConfigured ? (
                <HardDrive className="h-3.5 w-3.5 text-slate-500 dark:text-zinc-400" />
              ) : isOnline ? (
                <Cloud className="h-3.5 w-3.5 text-slate-500 dark:text-zinc-400" />
              ) : (
                <CloudOff className="h-3.5 w-3.5 text-slate-400 dark:text-zinc-500" />
              )}
              <span className={`h-2 w-2 rounded-full ${syncIndicator.dotClass}`} />
              <span className="hidden sm:inline tabular-nums">{syncIndicator.label}</span>
            </button>

            {syncIndicator.isConfigured ? (
              <button
                id="btn-sync-now"
                type="button"
                disabled={syncStatus === 'syncing' || !isOnline}
                onClick={() => void triggerSync()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white sm:px-3"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`}
                />
                <span className="hidden sm:inline">{syncIndicator.actionLabel}</span>
                <span className="sm:hidden">{syncIndicator.actionShortLabel}</span>
              </button>
            ) : (
              <button
                id="btn-configure-sync"
                type="button"
                onClick={onOpenSyncSettings}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 transition hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800 sm:px-3"
              >
                <Settings className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{syncIndicator.actionLabel}</span>
                <span className="sm:hidden">{syncIndicator.actionShortLabel}</span>
              </button>
            )}
          </div>
        </header>

        {/* Main Workspace */}
        <main className="mx-auto w-full max-w-7xl min-w-0 flex-1 px-3.5 pt-5 pb-[calc(6rem+env(safe-area-inset-bottom))] sm:px-6 lg:py-7 lg:pb-10">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (7 items cleanly fitted for 360px+) */}
      <nav
        aria-label="Navegação inferior"
        className="fixed inset-x-0 bottom-0 z-30 w-full max-w-full overflow-hidden border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md dark:border-zinc-800/90 dark:bg-zinc-950/95 lg:hidden"
      >
        <div className="grid w-full grid-cols-7">
          {NAV_ITEMS.map((item) => {
            const Icon = TAB_ICONS[item.id];
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                id={`nav-mobile-${item.id}`}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 overflow-hidden px-0.5 py-2 text-[10px] leading-tight font-medium transition ${
                  isActive
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-500 hover:text-slate-800 dark:text-zinc-500 dark:hover:text-zinc-300'
                }`}
              >
                <div className="relative">
                  <Icon className="h-[18px] w-[18px]" />
                  {item.id === 'study' && timerIsActive && (
                    <span
                      className={`absolute -top-0.5 -right-1 h-2 w-2 rounded-full ${
                        activeTimer.status === 'running'
                          ? 'bg-emerald-500 dark:bg-emerald-400'
                          : 'bg-amber-500 dark:bg-amber-400'
                      }`}
                    />
                  )}
                  {item.id === 'reviews' && totalDueReviews > 0 && (
                    <span
                      className={`absolute -top-1 -right-2 flex h-3.5 min-w-[14px] items-center justify-center rounded-full px-1 font-mono-tabular text-[9px] font-bold text-white dark:text-zinc-950 ${
                        dueReviewsBadge.overdue > 0
                          ? 'bg-rose-500 dark:bg-rose-400'
                          : 'bg-amber-500 dark:bg-amber-400'
                      }`}
                    >
                      {totalDueReviews > 9 ? '9+' : totalDueReviews}
                    </span>
                  )}
                </div>
                <span className="w-full truncate text-center">{item.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
