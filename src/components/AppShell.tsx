import type { ReactNode } from 'react';
import {
  BarChart3,
  BookOpen,
  CalendarClock,
  Clock,
  Cloud,
  CloudOff,
  History,
  ListChecks,
  RefreshCw,
  Repeat,
  Settings,
  Timer,
} from 'lucide-react';
import { formatClockMs } from '../domain/metrics';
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

interface AppShellProps {
  activeTab: NavTab;
  onNavigate: (tab: NavTab) => void;
  children: ReactNode;
}

export function AppShell({ activeTab, onNavigate, children }: AppShellProps) {
  const {
    isOnline,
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

  const syncDotClass = !isOnline
    ? 'bg-zinc-500'
    : syncStatus === 'syncing'
      ? 'bg-sky-400 animate-pulse'
      : syncStatus === 'error'
        ? 'bg-rose-400'
        : dirtyCount > 0
          ? 'bg-amber-400'
          : 'bg-emerald-400';

  const syncLabel = !isOnline
    ? 'Offline'
    : syncStatus === 'syncing'
      ? 'Sincronizando...'
      : syncStatus === 'error'
        ? 'Erro no sync'
        : dirtyCount > 0
          ? `${dirtyCount} pendente${dirtyCount === 1 ? '' : 's'}`
          : 'Sincronizado';

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      {/* Desktop Fixed Sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-zinc-800/80 bg-zinc-950 lg:flex">
        <div className="flex h-16 items-center gap-3 border-b border-zinc-800/80 px-5">
          <img
            src="./favicon.svg"
            alt="AprovaLog"
            className="h-8 w-8 rounded-lg"
          />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold tracking-tight text-zinc-100">
              AprovaLog
            </div>
            <div className="truncate text-[11px] text-zinc-500">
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
                    ? 'bg-zinc-900 text-zinc-50 shadow-sm ring-1 ring-zinc-800'
                    : 'text-zinc-400 hover:bg-zinc-900/50 hover:text-zinc-200'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    isActive ? 'text-emerald-400' : 'text-zinc-500'
                  }`}
                />
                <span className="truncate">{item.label}</span>
                {item.id === 'study' && timerIsActive && (
                  <span
                    className={`ml-auto font-mono-tabular rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${
                      activeTimer.status === 'running'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {liveClockLabel}
                  </span>
                )}
                {item.id === 'reviews' && totalDueReviews > 0 && (
                  <span
                    className={`ml-auto font-mono-tabular rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                      dueReviewsBadge.overdue > 0
                        ? 'bg-rose-500/20 text-rose-300'
                        : 'bg-amber-500/20 text-amber-300'
                    }`}
                  >
                    {totalDueReviews}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-zinc-800/80 p-3">
          <button
            type="button"
            onClick={() => setSyncLogModalOpen(true)}
            className="flex w-full items-center justify-between rounded-xl border border-zinc-800/80 bg-zinc-900/50 px-3 py-2.5 text-left text-xs transition hover:bg-zinc-900"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className={`h-2 w-2 shrink-0 rounded-full ${syncDotClass}`} />
              <span className="truncate font-medium text-zinc-300 tabular-nums">
                {syncLabel}
              </span>
            </div>
            <ListChecks className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          </button>
        </div>
      </aside>

      {/* Main Content Wrapper */}
      <div className="flex min-h-screen flex-col lg:pl-64">
        {/* Sticky Top Sync & Status Bar */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-zinc-800/80 bg-zinc-950/90 px-4 backdrop-blur-md sm:px-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="./favicon.svg"
              alt="AprovaLog"
              className="h-7 w-7 rounded-md lg:hidden"
            />
            <span className="truncate text-sm font-semibold text-zinc-100 lg:hidden">
              AprovaLog
            </span>
            {timerIsActive && activeTab !== 'study' && (
              <button
                type="button"
                onClick={() => onNavigate('study')}
                className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition ${
                  activeTimer.status === 'running'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                }`}
              >
                <Clock className="h-3.5 w-3.5" />
                <span className="font-mono-tabular font-semibold">{liveClockLabel}</span>
                <span className="hidden sm:inline">
                  {activeTimer.status === 'running' ? 'Em estudo' : 'Pausado'}
                </span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              id="btn-sync-logs"
              type="button"
              onClick={() => setSyncLogModalOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-900 hover:text-zinc-100"
              title="Abrir log de sincronização e backup"
            >
              {isOnline ? (
                <Cloud className="h-3.5 w-3.5 text-zinc-400" />
              ) : (
                <CloudOff className="h-3.5 w-3.5 text-zinc-500" />
              )}
              <span className={`h-2 w-2 rounded-full ${syncDotClass}`} />
              <span className="tabular-nums">{syncLabel}</span>
            </button>

            <button
              id="btn-sync-now"
              type="button"
              disabled={syncStatus === 'syncing' || !isOnline}
              onClick={() => void triggerSync()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-45"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`}
              />
              <span className="hidden sm:inline">Sincronizar Agora</span>
              <span className="sm:hidden">Sync</span>
            </button>
          </div>
        </header>

        {/* Main Workspace */}
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-5 pb-[calc(5.5rem+env(safe-area-inset-bottom))] sm:px-6 lg:py-7 lg:pb-10">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Navegação inferior"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-zinc-800/90 bg-zinc-950/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden"
      >
        <div className="grid grid-cols-7">
          {NAV_ITEMS.map((item) => {
            const Icon = TAB_ICONS[item.id];
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                id={`nav-mobile-${item.id}`}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`flex min-w-0 flex-col items-center justify-center gap-0.5 px-0.5 py-2 text-[10px] font-medium transition ${
                  isActive ? 'text-emerald-400' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                <div className="relative">
                  <Icon className="h-[18px] w-[18px]" />
                  {item.id === 'study' && timerIsActive && (
                    <span
                      className={`absolute -top-0.5 -right-1 h-2 w-2 rounded-full ${
                        activeTimer.status === 'running' ? 'bg-emerald-400' : 'bg-amber-400'
                      }`}
                    />
                  )}
                  {item.id === 'reviews' && totalDueReviews > 0 && (
                    <span
                      className={`absolute -top-1 -right-2 flex h-3.5 min-w-[14px] items-center justify-center rounded-full px-1 font-mono-tabular text-[9px] font-bold text-zinc-950 ${
                        dueReviewsBadge.overdue > 0 ? 'bg-rose-400' : 'bg-amber-400'
                      }`}
                    >
                      {totalDueReviews > 9 ? '9+' : totalDueReviews}
                    </span>
                  )}
                </div>
                <span className="max-w-full truncate">{item.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
