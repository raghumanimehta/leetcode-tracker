import type {
  CliProviderId,
  CliProviderStatus,
  CliRunRequest,
  CliStreamEvent,
  CreateProblemInput,
  CreateStudyPlanInput,
  Problem,
  ProblemsMap,
  StudyPlan,
  UpdateProblemInput,
  UpdateStudyPlanInput,
} from '../shared/types';

export const CLI_ROUTES: Record<CliProviderId, string> = {
  antigravity: '/api/cli/antigravity',
  codex: '/api/cli/codex',
  claude: '/api/cli/claude',
};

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

  getCliStatus: () => request<CliProviderStatus[]>('/api/cli/status'),

  runCli: async (
    provider: CliProviderId,
    input: CliRunRequest,
    onEvent: (event: CliStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> => {
    const route = CLI_ROUTES[provider];
    const res = await fetch(route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal,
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

    if (!res.body) {
      throw new Error('Streaming response body unavailable');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';

      for (const frame of frames) {
        const lines = frame.split(/\r?\n/);
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          try {
            onEvent(JSON.parse(payload) as CliStreamEvent);
          } catch {
            // ignore malformed SSE event payload
          }
        }
      }
    }

    buffer += decoder.decode();
    for (const line of buffer.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      try {
        onEvent(JSON.parse(payload) as CliStreamEvent);
      } catch {
        // ignore malformed trailing SSE event payload
      }
    }
  },
};
