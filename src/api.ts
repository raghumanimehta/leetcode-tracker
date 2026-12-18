import {
  CLI_PROVIDERS,
  type CliProviderId,
  type CliProviderStatus,
  type CliRunRequest,
  type CliStreamEvent,
  type CreateProblemInput,
  type CreateStudyPlanInput,
  type Problem,
  type ProblemsMap,
  type StudyPlan,
  type UpdateProblemInput,
  type UpdateStudyPlanInput,
} from '../shared/types';

function getCliRoute(provider: CliProviderId): string {
  const match = CLI_PROVIDERS.find((p) => p.id === provider);
  return match ? match.route : `/api/cli/${provider}`;
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error) return body.error;
  } catch {
    // ignore non-JSON error bodies
  }
  return `Request failed (${res.status})`;
}

function emitSseLines(
  lines: string[],
  onEvent: (event: CliStreamEvent) => void,
): void {
  for (const line of lines) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    try {
      onEvent(JSON.parse(payload) as CliStreamEvent);
    } catch {
      // ignore malformed SSE payload
    }
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...init, headers });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res));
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

  getCliStatus: () => request<CliProviderStatus[]>('/api/cli/status'),

  runCli: async (
    provider: CliProviderId,
    input: CliRunRequest,
    onEvent: (event: CliStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> => {
    const res = await fetch(getCliRoute(provider), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal,
    });

    if (!res.ok) {
      throw new Error(await readErrorMessage(res));
    }
    if (!res.body) {
      throw new Error('Streaming response body unavailable');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          emitSseLines(frame.split(/\r?\n/), onEvent);
        }
      }

      buffer += decoder.decode();
      emitSseLines(buffer.split(/\r?\n/), onEvent);
    } finally {
      reader.releaseLock();
    }
  },
};
