import { useCallback, useEffect, useState } from 'react';
import {
  CLI_PROVIDERS,
  type CliProviderId,
  type CliProviderStatus,
  type CliTaskMode,
  type CreateProblemInput,
  type CreateStudyPlanInput,
  type ProblemsMap,
  type StudyPlan,
  type UpdateProblemInput,
  type UpdateStudyPlanInput,
} from '../shared/types';
import { api } from './api';
import { AgentCliModal } from './components/AgentCliModal';
import { ProblemsView } from './components/ProblemsView';
import { StudyPlansView } from './components/StudyPlansView';

type Tab = 'problems' | 'plans';

const SELECTED_CLI_KEY = 'lc-tracker.selected-cli';

function readSavedCli(): CliProviderId | null {
  try {
    const saved = window.localStorage.getItem(SELECTED_CLI_KEY);
    if (saved === 'antigravity' || saved === 'codex' || saved === 'claude') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

const FALLBACK_CLI_STATUSES: CliProviderStatus[] = CLI_PROVIDERS.map((p) => ({
  id: p.id,
  label: p.label,
  binary: p.defaultBinary,
  route: p.route,
  available: true,
}));

export function App() {
  const [tab, setTab] = useState<Tab>('problems');
  const [problems, setProblems] = useState<ProblemsMap>({});
  const [plans, setPlans] = useState<StudyPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedCli, setSelectedCli] = useState<CliProviderId>(
    () => readSavedCli() ?? 'antigravity',
  );
  const [cliStatuses, setCliStatuses] = useState<CliProviderStatus[]>([]);
  const [agentModal, setAgentModal] = useState<{
    open: boolean;
    mode: CliTaskMode;
  }>({ open: false, mode: 'study-plan' });
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [planBanner, setPlanBanner] = useState<{
    planId: string;
    summary: string;
  } | null>(null);

  const loadAll = useCallback(async () => {
    try {
      setError(null);
      const [fetchedProblems, fetchedPlans] = await Promise.all([
        api.getProblems(),
        api.listStudyPlans(),
      ]);
      setProblems(fetchedProblems);
      setPlans(fetchedPlans);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load data');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadCliStatus = useCallback(async () => {
    try {
      const statuses = await api.getCliStatus();
      setCliStatuses(statuses);
      if (!readSavedCli()) {
        const firstAvailable = statuses.find((s) => s.available);
        if (firstAvailable) setSelectedCli(firstAvailable.id);
      }
    } catch {
      // keep UI functional even if CLI status check fails
    }
  }, []);

  useEffect(() => {
    void loadAll();
    void loadCliStatus();
  }, [loadAll, loadCliStatus]);

  function handleSelectCli(cli: CliProviderId) {
    setSelectedCli(cli);
    try {
      window.localStorage.setItem(SELECTED_CLI_KEY, cli);
    } catch {
      // ignore storage errors
    }
  }

  async function runMutation(
    task: () => Promise<void>,
    fallbackMessage: string,
    rethrow = false,
  ): Promise<void> {
    try {
      setError(null);
      await task();
    } catch (err) {
      const message = err instanceof Error ? err.message : fallbackMessage;
      setError(message);
      if (rethrow) throw err;
    }
  }

  const handleCreateProblem = (input: CreateProblemInput) =>
    runMutation(
      async () => {
        const created = await api.createProblem(input);
        setProblems((prev) => ({ ...prev, [created.id]: created }));
      },
      'Failed to create problem',
      true,
    );

  const handleUpdateProblem = (id: string, patch: UpdateProblemInput) =>
    runMutation(
      async () => {
        const updated = await api.updateProblem(id, patch);
        setProblems((prev) => ({ ...prev, [id]: updated }));
      },
      'Failed to update problem',
      true,
    );

  const handleDeleteProblem = (id: string) =>
    runMutation(async () => {
      await api.deleteProblem(id);
      setProblems((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setPlans((prev) =>
        prev.map((p) =>
          p.problemIds.includes(id)
            ? { ...p, problemIds: p.problemIds.filter((pid) => pid !== id) }
            : p,
        ),
      );
    }, 'Failed to delete problem');

  const handleCreatePlan = (input: CreateStudyPlanInput) =>
    runMutation(
      async () => {
        const created = await api.createStudyPlan(input);
        setPlans((prev) => [created, ...prev]);
      },
      'Failed to create study plan',
      true,
    );

  const handleUpdatePlan = (id: string, patch: UpdateStudyPlanInput) =>
    runMutation(
      async () => {
        const updated = await api.updateStudyPlan(id, patch);
        setPlans((prev) => prev.map((p) => (p.id === id ? updated : p)));
      },
      'Failed to update study plan',
      true,
    );

  const handleDeletePlan = (id: string) =>
    runMutation(async () => {
      await api.deleteStudyPlan(id);
      setPlans((prev) => prev.filter((p) => p.id !== id));
      setSelectedPlanId((cur) => (cur === id ? null : cur));
    }, 'Failed to delete study plan');

  const totalProblems = Object.keys(problems).length;
  const solvedProblems = Object.values(problems).filter((p) => p.solved).length;
  const activeCliStatus = cliStatuses.find((s) => s.id === selectedCli);
  const cliOptions =
    cliStatuses.length > 0 ? cliStatuses : FALLBACK_CLI_STATUSES;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <h1>LeetCode Tracker</h1>
          <div className="stats-strip">
            <span>
              <strong>{solvedProblems}</strong>/{totalProblems} solved
            </span>
            <span>
              <strong>{plans.length}</strong> plans
            </span>
          </div>
        </div>

        <div className="topbar-controls">
          <nav className="nav-tabs" aria-label="Primary">
            <button
              type="button"
              className={`tab-btn ${tab === 'problems' ? 'active' : ''}`}
              onClick={() => setTab('problems')}
            >
              Problems
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === 'plans' ? 'active' : ''}`}
              onClick={() => {
                setTab('plans');
                setSelectedPlanId(null);
                setPlanBanner(null);
              }}
            >
              Study Plans
            </button>
          </nav>

          <div className="cli-picker" title="Select local AI CLI provider">
            <span
              className={`cli-status-dot ${
                activeCliStatus === undefined
                  ? 'unknown'
                  : activeCliStatus.available
                    ? 'available'
                    : 'missing'
              }`}
              aria-hidden="true"
            />
            <select
              aria-label="AI CLI Provider"
              className="select select-sm"
              value={selectedCli}
              onChange={(e) => handleSelectCli(e.target.value as CliProviderId)}
            >
              {cliOptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                  {cliStatuses.length > 0 && !s.available ? ' (not found)' : ''}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() =>
                setAgentModal({
                  open: true,
                  mode: tab === 'plans' ? 'study-plan' : 'freeform',
                })
              }
            >
              ✦ Run Agent
            </button>
          </div>

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            title="Reload from disk (useful after agent edits)"
            onClick={() => {
              void loadAll();
              void loadCliStatus();
            }}
          >
            ↻ Reload
          </button>
        </div>
      </header>

      {error && (
        <div className="banner error-banner">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {loading ? (
        <div className="empty-state">Loading…</div>
      ) : tab === 'problems' ? (
        <ProblemsView
          problems={problems}
          onCreate={handleCreateProblem}
          onUpdate={handleUpdateProblem}
          onDelete={handleDeleteProblem}
        />
      ) : (
        <StudyPlansView
          plans={plans}
          problems={problems}
          selectedPlanId={selectedPlanId}
          onSelectPlan={(id) => {
            setSelectedPlanId(id);
            if (!id || planBanner?.planId !== id) setPlanBanner(null);
          }}
          justCreatedSummary={
            planBanner && planBanner.planId === selectedPlanId
              ? planBanner.summary
              : null
          }
          onDismissBanner={() => setPlanBanner(null)}
          onCreatePlan={handleCreatePlan}
          onUpdatePlan={handleUpdatePlan}
          onDeletePlan={handleDeletePlan}
          onUpdateProblem={handleUpdateProblem}
          onOpenAiGenerator={() =>
            setAgentModal({ open: true, mode: 'study-plan' })
          }
        />
      )}

      {agentModal.open && (
        <AgentCliModal
          initialMode={agentModal.mode}
          selectedCli={selectedCli}
          cliStatuses={cliStatuses}
          onSelectCli={handleSelectCli}
          onClose={() => setAgentModal((prev) => ({ ...prev, open: false }))}
          onSuccess={loadAll}
          onPlanCreated={(planId, summary) => {
            setTab('plans');
            setSelectedPlanId(planId);
            setPlanBanner({ planId, summary });
          }}
        />
      )}
    </div>
  );
}
