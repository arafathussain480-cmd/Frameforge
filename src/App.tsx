import { useCallback, useEffect, useState } from 'react';
import { AppShell } from './components/AppShell';
import { EngineTestLabPage } from './components/EngineTestLabPage';
import { JobQueuePage } from './components/JobQueuePage';
import { OverviewPage } from './components/OverviewPage';
import { ProductionModesPage } from './components/ProductionModesPage';
import { RenderHistoryPage } from './components/RenderHistoryPage';
import { SettingsPage } from './components/SettingsPage';
import { StoragePage } from './components/StoragePage';
import { api } from './lib/api';
import type {
  NavSection,
  ProviderEvaluation,
  RenderArtifact,
  RenderJob,
  StorageStats,
  SystemStatus,
} from './types';

export default function App() {
  const [section, setSection] = useState<NavSection>('overview');
  const [testLabTab, setTestLabTab] = useState<'2d' | 'realistic'>('2d');

  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [jobs, setJobs] = useState<RenderJob[]>([]);
  const [artifacts, setArtifacts] = useState<RenderArtifact[]>([]);
  const [storage, setStorage] = useState<StorageStats | null>(null);
  const [providers, setProviders] = useState<ProviderEvaluation[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadAll = useCallback(async (isInitial = false) => {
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
  }, []);

  useEffect(() => {
    void loadAll(true);
  }, [loadAll]);

  const handleOpenTestLab = (tab: '2d' | 'realistic') => {
    setTestLabTab(tab);
    setSection('test-lab');
  };

  return (
    <AppShell
      activeSection={section}
      onNavigate={setSection}
      onRefresh={() => void loadAll(false)}
      refreshing={refreshing}
    >
      {loadError && (
        <div className="mb-6 px-4 py-3 rounded-lg bg-[#231416] border border-[#5C2328] text-sm text-[#FCA5A5]">
          {loadError}
        </div>
      )}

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
        <StoragePage status={status} storage={storage} artifacts={artifacts} />
      )}

      {section === 'settings' && (
        <SettingsPage status={status} onDataChanged={() => loadAll(false)} />
      )}
    </AppShell>
  );
}
