import { useEffect, useState } from 'react';
import type { ProblemsMap, StudyPlan } from '../shared/types';

export function App() {
  const [problemCount, setProblemCount] = useState<number | null>(null);
  const [planCount, setPlanCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      fetch('/api/problems').then((r) => r.json() as Promise<ProblemsMap>),
      fetch('/api/study-plans').then((r) => r.json() as Promise<StudyPlan[]>),
    ])
      .then(([problems, plans]) => {
        setProblemCount(Object.keys(problems).length);
        setPlanCount(plans.length);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Failed to reach API');
      });
  }, []);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: '2rem' }}>
      <h1>LeetCode Tracker</h1>
      {error ? (
        <p style={{ color: 'crimson' }}>API Error: {error}</p>
      ) : (
        <p>
          API connected — Problems: {problemCount ?? '…'} | Study Plans:{' '}
          {planCount ?? '…'}
        </p>
      )}
    </main>
  );
}
