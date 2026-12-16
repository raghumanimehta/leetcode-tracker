import type {
  CreateProblemInput,
  CreateStudyPlanInput,
  Problem,
  ProblemsMap,
  StudyPlan,
  UpdateProblemInput,
  UpdateStudyPlanInput,
} from '../shared/types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // ignore non-JSON error bodies
    }
    throw new Error(message);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

export const api = {
  getProblems: () => request<ProblemsMap>('/api/problems'),

  createProblem: (input: CreateProblemInput) =>
    request<Problem>('/api/problems', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateProblem: (id: string, patch: UpdateProblemInput) =>
    request<Problem>(`/api/problems/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteProblem: (id: string) =>
    request<void>(`/api/problems/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listStudyPlans: () => request<StudyPlan[]>('/api/study-plans'),

  getStudyPlan: (id: string) =>
    request<StudyPlan>(`/api/study-plans/${encodeURIComponent(id)}`),

  createStudyPlan: (input: CreateStudyPlanInput) =>
    request<StudyPlan>('/api/study-plans', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateStudyPlan: (id: string, patch: UpdateStudyPlanInput) =>
    request<StudyPlan>(`/api/study-plans/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteStudyPlan: (id: string) =>
    request<void>(`/api/study-plans/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
