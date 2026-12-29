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

  return (
    <AppShell activeTab={activeTab} onNavigate={navigate}>
      {activeTab === 'dashboard' && <DashboardPage onNavigate={navigate} />}
      {activeTab === 'cycle' && <StudyCyclePage onNavigate={navigate} />}
      {activeTab === 'study' && <StudyPage />}
      {activeTab === 'reviews' && <SpacedReviewsPage onNavigate={navigate} />}
      {activeTab === 'history' && <HistoryPage />}
      {activeTab === 'taxonomy' && <TaxonomyPage />}
      {activeTab === 'settings' && <SettingsPage />}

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
