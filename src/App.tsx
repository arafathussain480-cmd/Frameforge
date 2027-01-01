import { useCallback, useEffect, useState } from 'react';
import { AppShell } from './components/AppShell';
import { AuthGate } from './components/AuthGate';
import { CharacterLibraryPanel } from './components/CharacterLibraryPanel';
import { EngineTestLabPage } from './components/EngineTestLabPage';
import { JobQueuePage } from './components/JobQueuePage';
import { OverviewPage } from './components/OverviewPage';
import { ProductionHistoryPage } from './components/ProductionHistoryPage';
import { ProductionModesPage } from './components/ProductionModesPage';
import { ProductionStudioPage } from './components/ProductionStudioPage';
import { RenderHistoryPage } from './components/RenderHistoryPage';
import { SettingsPage } from './components/SettingsPage';
import { SettingsErrorBoundary } from './components/SettingsErrorBoundary';
import { StoragePage } from './components/StoragePage';
import { ThumbnailStudioPanel } from './components/ThumbnailStudioPanel';
import { api, onUnauthorized, type AuthUser } from './lib/api';
import type {
  NavSection,
  ProviderEvaluation,
  RenderArtifact,
  RenderJob,
  StorageStats,
  SystemStatus,
} from './types';

export default function App() {
  const [section, setSection] = useState<NavSection>('studio');
  const [selectedProductionId, setSelectedProductionId] = useState<string | null>(null);
  const [testLabTab, setTestLabTab] = useState<'2d' | 'realistic'>('2d');

  const [authChecked, setAuthChecked] = useState(false);
  const [setupRequired, setSetupRequired] = useState(false);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);

  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [jobs, setJobs] = useState<RenderJob[]>([]);
  const [artifacts, setArtifacts] = useState<RenderArtifact[]>([]);
  const [storage, setStorage] = useState<StorageStats | null>(null);
  const [providers, setProviders] = useState<ProviderEvaluation[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const resetSessionState = useCallback(() => {
    setCurrentUser(null);
    setStatus(null);
    setJobs([]);
    setArtifacts([]);
    setStorage(null);
    setProviders([]);
    setLoadError(null);
  }, []);

  const checkSession = useCallback(async () => {
    try {
      const session = await api.getSession();
      setSetupRequired(session.setupRequired);
      setCurrentUser(session.authenticated ? session.user : null);
    } catch {
      setCurrentUser(null);
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    onUnauthorized(() => {
      resetSessionState();
      void checkSession();
    });
    void checkSession();
    return () => onUnauthorized(null);
  }, [checkSession, resetSessionState]);

  const loadAll = useCallback(async (isInitial = false) => {
    if (!currentUser) return;
    if (isInitial) setLoading(true);
    else setRefreshing(true);
    setLoadError(null);
    try {
      const [sysRes, jobsRes, artRes, provRes] = await Promise.all([
        api.getSystemStatus(),
        api.getJobs(),
        api.getArtifacts(),
        api.getProviders(),
      ]);
      setStatus(sysRes);
      setJobs(jobsRes.jobs);
      setArtifacts(artRes.artifacts);
      setStorage(artRes.storage);
      setProviders(provRes.providers);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : 'Unable to reach platform backend server.',
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [currentUser]);

  useEffect(() => {
    if (currentUser) {
      void loadAll(true);
    }
  }, [currentUser, loadAll]);

  const handleSignOut = async () => {
    try {
      await api.logout();
    } catch {
      // Clear client state regardless of server logout response.
    }
    resetSessionState();
    await checkSession();
  };

  const handleOpenTestLab = (tab: '2d' | 'realistic') => {
    setTestLabTab(tab);
    setSection('test-lab');
  };

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-[#0B0D10] text-[#94A3B8] flex items-center justify-center text-sm">
        Checking session...
      </div>
    );
  }

  if (!currentUser) {
    return (
      <AuthGate
        setupRequired={setupRequired}
        onAuthenticated={(user) => {
          setSetupRequired(false);
          setCurrentUser(user);
        }}
      />
    );
  }

  return (
    <AppShell
      activeSection={section}
      onNavigate={setSection}
      onRefresh={() => void loadAll(false)}
      refreshing={refreshing}
      currentUser={currentUser}
      onSignOut={() => void handleSignOut()}
    >
      {loadError && (
        <div className="mb-6 px-4 py-3 rounded-lg bg-[#231416] border border-[#5C2328] text-sm text-[#FCA5A5]">
          {loadError}
        </div>
      )}

      {section === 'studio' && (
        <ProductionStudioPage
          currentUser={currentUser}
          onNavigate={setSection}
          onInspectInHistory={(runId) => {
            setSelectedProductionId(runId);
            setSection('productions');
          }}
        />
      )}

      {section === 'productions' && (
        <ProductionHistoryPage
          currentUser={currentUser}
          selectedRunId={selectedProductionId}
          onSelectRunId={setSelectedProductionId}
        />
      )}

      {section === 'characters' && <CharacterLibraryPanel currentUser={currentUser} />}

      {section === 'thumbnails' && <ThumbnailStudioPanel currentUser={currentUser} />}

      {section === 'overview' && (
        <OverviewPage
          status={status}
          recentJobs={jobs}
          loading={loading}
          onNavigate={setSection}
        />
      )}

      {section === 'modes' && (
        <ProductionModesPage
          status={status}
          onOpenTestLab={handleOpenTestLab}
          onNavigate={setSection}
        />
      )}

      {section === 'test-lab' && (
        <EngineTestLabPage
          initialTab={testLabTab}
          onTabChange={setTestLabTab}
          status={status}
          jobs={jobs}
          artifacts={artifacts}
          providers={providers}
          onDataChanged={() => loadAll(false)}
        />
      )}

      {section === 'jobs' && (
        <JobQueuePage jobs={jobs} onDataChanged={() => loadAll(false)} />
      )}

      {section === 'history' && (
        <RenderHistoryPage jobs={jobs} artifacts={artifacts} />
      )}

      {section === 'storage' && (
        <StoragePage
          status={status}
          storage={storage}
          artifacts={artifacts}
          currentUser={currentUser}
        />
      )}

      {section === 'settings' && (
        <SettingsErrorBoundary>
          <SettingsPage
            status={status}
            currentUser={currentUser}
            onDataChanged={() => loadAll(false)}
          />
        </SettingsErrorBoundary>
      )}
    </AppShell>
  );
}
