import { useCallback, useState } from 'react';
import { AppProvider } from './components/AppContext';
import { AppShell } from './components/AppShell';
import { SessionFormModal } from './components/SessionFormModal';
import { SyncLogModal } from './components/SyncLogModal';
import { ToastContainer } from './components/ToastContainer';
import { useHashRoute } from './hooks/useHashRoute';
import { DashboardPage } from './pages/DashboardPage';
import { HistoryPage } from './pages/HistoryPage';
import { SettingsPage } from './pages/SettingsPage';
import { SpacedReviewsPage } from './pages/SpacedReviewsPage';
import { StudyCyclePage } from './pages/StudyCyclePage';
import { StudyPage } from './pages/StudyPage';
import { TaxonomyPage } from './pages/TaxonomyPage';

function AppContent() {
  const [activeTab, navigate] = useHashRoute();
  const [settingsFocusRequest, setSettingsFocusRequest] = useState<{
    section: 'github-sync';
    nonce: number;
  } | null>(null);

  const openSyncSettings = useCallback(() => {
    setSettingsFocusRequest({ section: 'github-sync', nonce: Date.now() });
    navigate('settings');
  }, [navigate]);

  const clearSettingsFocusRequest = useCallback(() => {
    setSettingsFocusRequest(null);
  }, []);

  return (
    <AppShell
      activeTab={activeTab}
      onNavigate={navigate}
      onOpenSyncSettings={openSyncSettings}
    >
      {activeTab === 'dashboard' && (
        <DashboardPage onNavigate={navigate} onOpenSyncSettings={openSyncSettings} />
      )}
      {activeTab === 'cycle' && <StudyCyclePage onNavigate={navigate} />}
      {activeTab === 'study' && <StudyPage />}
      {activeTab === 'reviews' && <SpacedReviewsPage onNavigate={navigate} />}
      {activeTab === 'history' && <HistoryPage />}
      {activeTab === 'taxonomy' && <TaxonomyPage />}
      {activeTab === 'settings' && (
        <SettingsPage
          focusSection={settingsFocusRequest}
          onClearFocusSection={clearSettingsFocusRequest}
        />
      )}

      <SessionFormModal />
      <SyncLogModal />
      <ToastContainer />
    </AppShell>
  );
}

export function App() {
  return (
    <AppProvider>
      <AppContent />
    </AppProvider>
  );
}

export default App;
