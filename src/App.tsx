import { useCallback, useEffect, useState } from 'react';
import type {
  CreateProblemInput,
  CreateStudyPlanInput,
  ProblemsMap,
  StudyPlan,
  UpdateProblemInput,
  UpdateStudyPlanInput,
} from '../shared/types';
import { api } from './api';
import { ProblemsView } from './components/ProblemsView';
import { StudyPlansView } from './components/StudyPlansView';

type Tab = 'problems' | 'plans';

export function App() {
  const [tab, setTab] = useState<Tab>('problems');
  const [problems, setProblems] = useState<ProblemsMap>({});
  const [plans, setPlans] = useState<StudyPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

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

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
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

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            title="Reload from disk (useful after agent edits)"
            onClick={() => void loadAll()}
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
        />
      )}
    </div>
  );
}
