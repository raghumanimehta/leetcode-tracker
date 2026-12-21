export type Difficulty = 'Easy' | 'Medium' | 'Hard';

export function defaultDueDate(from: Date = new Date()): string {
  const d = new Date(from);
  d.setDate(d.getDate() + 7);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export interface Problem {
  id: string;
  leetcodeNumber: number;
  title: string;
  url: string;
  difficulty: Difficulty;
  topics: string[];
  companies: string[];
  solved: boolean;
  revise: boolean;
  notes: string;
  updatedAt: string;
}

export type ProblemsMap = Record<string, Problem>;

export interface CreateProblemInput {
  id?: string;
  leetcodeNumber: number;
  title: string;
  url: string;
  difficulty: Difficulty;
  topics?: string[];
  companies?: string[];
  solved?: boolean;
  revise?: boolean;
  notes?: string;
}

export type UpdateProblemInput = Partial<Omit<Problem, 'id' | 'updatedAt'>>;

export interface StudyPlan {
  id: string;
  title: string;
  targetCompany: string;
  why: string;
  researchSummary?: string;
  searchQueries?: string[];
  dueDate: string;
  problemIds: string[];
  agentChecklist: string[];
  updatedAt: string;
}

export interface CreateStudyPlanInput {
  title: string;
  targetCompany?: string;
  why?: string;
  researchSummary?: string;
  searchQueries?: string[];
  dueDate?: string;
  problemIds?: string[];
  agentChecklist?: string[];
}

export interface UpdateStudyPlanInput {
  title?: string;
  targetCompany?: string;
  why?: string;
  dueDate?: string;
  problemIds?: string[];
  addProblemId?: string;
  removeProblemId?: string;
  agentChecklist?: string[];
}

export type CliProviderId = 'antigravity' | 'codex';

export interface CliProviderMeta {
  id: CliProviderId;
  label: string;
  defaultBinary: string;
  route: string;
}

export const CLI_PROVIDERS: readonly CliProviderMeta[] = [
  {
    id: 'antigravity',
    label: 'Antigravity CLI',
    defaultBinary: 'agy',
    route: '/api/cli/antigravity',
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    defaultBinary: 'codex',
    route: '/api/cli/codex',
  },
] as const;

export interface CliProviderStatus {
  id: CliProviderId;
  label: string;
  binary: string;
  route: string;
  available: boolean;
  resolvedPath?: string;
}

export type CliTaskMode = 'study-plan' | 'freeform';

export interface CliRunRequest {
  mode: CliTaskMode;
  prompt?: string;
  targetCompany?: string;
  roleTitle?: string;
  dueDate?: string;
  jobDescription?: string;
  onlyUnsolved?: boolean;
  customInstructions?: string;
}

export interface ApplyProposalResult {
  summary: string;
  createdProblemIds: string[];
  reusedProblemIds: string[];
  solvedBeforeProblemIds: string[];
  updatedProblemIds: string[];
  studyPlanId?: string;
  studyPlanTitle?: string;
  researchSummary?: string;
  searchQueries?: string[];
}

export type CliStreamEvent =
  | { type: 'start'; provider: CliProviderId; command: string }
  | { type: 'progress'; message: string; searchQuery?: string }
  | { type: 'stdout'; chunk: string }
  | { type: 'stderr'; chunk: string }
  | ({ type: 'applied' } & ApplyProposalResult)
  | { type: 'done'; exitCode?: number; signal?: string }
  | { type: 'error'; message: string };
