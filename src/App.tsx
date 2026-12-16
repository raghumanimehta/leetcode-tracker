import { useCallback, useEffect, useState } from 'react';
import type {
  CliProviderId,
  CliProviderStatus,
  CliTaskMode,
  CreateProblemInput,
  CreateStudyPlanInput,
  ProblemsMap,
  StudyPlan,
  UpdateProblemInput,
  UpdateStudyPlanInput,
} from '../shared/types';
import { api } from './api';
import { AgentCliModal } from './components/AgentCliModal';
import { ProblemsView } from './components/ProblemsView';
import { StudyPlansView } from './components/StudyPlansView';

type Tab = 'problems' | 'plans';

const SELECTED_CLI_KEY = 'lc-tracker.selected-cli';

function isCliProviderId(value: string | null): value is CliProviderId {
  return value === 'antigravity' || value === 'codex' || value === 'claude';
}

function readInitialCli(): CliProviderId {
  try {
    const saved = window.localStorage.getItem(SELECTED_CLI_KEY);
    if (isCliProviderId(saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return 'antigravity';
}

function hasSavedCli(): boolean {
  try {
    return isCliProviderId(window.localStorage.getItem(SELECTED_CLI_KEY));
  } catch {
    return false;
  }
}

export function App() {
  const [tab, setTab] = useState<Tab>('problems');
  const [problems, setProblems] = useState<ProblemsMap>({});
  const [plans, setPlans] = useState<StudyPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedCli, setSelectedCli] = useState<CliProviderId>(readInitialCli);
  const [cliStatuses, setCliStatuses] = useState<CliProviderStatus[]>([]);
  const [agentModal, setAgentModal] = useState<{
    open: boolean;
    mode: CliTaskMode;
  }>({ open: false, mode: 'study-plan' });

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
      if (!hasSavedCli()) {
        const firstAvailable = statuses.find((s) => s.available);
        if (firstAvailable) {
          setSelectedCli(firstAvailable.id);
        }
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

  async function handleCreateProblem(input: CreateProblemInput) {
    const created = await api.createProblem(input);
    setProblems((prev) => ({ ...prev, [created.id]: created }));
  }

  async function handleUpdateProblem(id: string, patch: UpdateProblemInput) {
    const updated = await api.updateProblem(id, patch);
    setProblems((prev) => ({ ...prev, [id]: updated }));
  }

  async function handleDeleteProblem(id: string) {
    await api.deleteProblem(id);
    setProblems((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  async function handleCreatePlan(input: CreateStudyPlanInput) {
    const created = await api.createStudyPlan(input);
    setPlans((prev) => [created, ...prev]);
  }

  async function handleUpdatePlan(id: string, patch: UpdateStudyPlanInput) {
    const updated = await api.updateStudyPlan(id, patch);
    setPlans((prev) => prev.map((p) => (p.id === id ? updated : p)));
  }

  async function handleDeletePlan(id: string) {
    await api.deleteStudyPlan(id);
    setPlans((prev) => prev.filter((p) => p.id !== id));
  }

  const totalProblems = Object.keys(problems).length;
  const solvedProblems = Object.values(problems).filter((p) => p.solved).length;
  const activeCliStatus = cliStatuses.find((s) => s.id === selectedCli);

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
              onClick={() => setTab('plans')}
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
              {(cliStatuses.length > 0
                ? cliStatuses
                : [
                    { id: 'antigravity' as const, label: 'Antigravity CLI', binary: 'agy', route: '/api/cli/antigravity', available: true },
                    { id: 'codex' as const, label: 'Codex CLI', binary: 'codex', route: '/api/cli/codex', available: true },
                    { id: 'claude' as const, label: 'Claude Code CLI', binary: 'claude', route: '/api/cli/claude', available: true },
                  ]
              ).map((s) => (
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
        <div className="error-banner">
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
        />
      )}
    </div>
  );
}
