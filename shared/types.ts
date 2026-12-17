export type Difficulty = 'Easy' | 'Medium' | 'Hard';

export interface Problem {
  id: string;
  leetcodeNumber?: number;
  title: string;
  url: string;
  difficulty?: Difficulty;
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
  leetcodeNumber?: number;
  title: string;
  url: string;
  difficulty?: Difficulty;
  topics?: string[];
  companies?: string[];
  solved?: boolean;
  revise?: boolean;
  notes?: string;
}

export interface UpdateProblemInput {
  leetcodeNumber?: number | null;
  title?: string;
  url?: string;
  difficulty?: Difficulty | null;
  topics?: string[];
  companies?: string[];
  solved?: boolean;
  revise?: boolean;
  notes?: string;
}

export interface StudyPlanItem {
  id: string;
  title: string;
  url?: string;
  category?: string;
  notes?: string;
  done: boolean;
}

export type StudyPlanItemInput = Omit<StudyPlanItem, 'id' | 'done'> & {
  id?: string;
  done?: boolean;
};

export interface StudyPlan {
  id: string;
  title: string;
  targetCompany: string;
  why: string;
  dueDate: string | null;
  problemIds: string[];
  otherItems: StudyPlanItem[];
  updatedAt: string;
}

export interface CreateStudyPlanInput {
  title: string;
  targetCompany?: string;
  why?: string;
  dueDate?: string | null;
  problemIds?: string[];
  otherItems?: StudyPlanItemInput[];
}

export interface UpdateStudyPlanInput {
  title?: string;
  targetCompany?: string;
  why?: string;
  dueDate?: string | null;
  problemIds?: string[];
  addProblemId?: string;
  removeProblemId?: string;
  otherItems?: StudyPlanItemInput[];
}

export type CliProviderId = 'antigravity' | 'codex' | 'claude';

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
  customInstructions?: string;
}

export type CliStreamEvent =
  | {
      type: 'start';
      provider: CliProviderId;
      command: string;
      args: string[];
      displayCommand: string;
    }
  | { type: 'stdout'; chunk: string }
  | { type: 'stderr'; chunk: string }
  | {
      type: 'applied';
      summary: string;
      createdProblemIds: string[];
      reusedProblemIds: string[];
      solvedBeforeProblemIds: string[];
      updatedProblemIds: string[];
      studyPlanId?: string;
      studyPlanTitle?: string;
    }
  | { type: 'done'; exitCode: number | null; signal: string | null }
  | { type: 'error'; message: string };

export interface ProposedProblem {
  leetcodeNumber?: number | null;
  title: string;
  url: string;
  difficulty?: Difficulty | null;
  topics?: string[];
  companies?: string[];
  notes?: string;
}

export interface ProposedStudyPlanItem {
  title: string;
  url?: string | null;
  category?: string | null;
  notes?: string | null;
}

export interface ProposedStudyPlan {
  title: string;
  targetCompany?: string;
  why: string;
  dueDate?: string | null;
  problems: ProposedProblem[];
  otherItems: ProposedStudyPlanItem[];
}

export interface ProposedProblemUpdate {
  leetcodeNumber?: number | null;
  title?: string;
  url?: string;
  difficulty?: Difficulty | null;
  addTopics?: string[];
  addCompanies?: string[];
  solved?: boolean;
  revise?: boolean;
  appendNotes?: string;
}

export interface ProposedFreeformActions {
  summary: string;
  addProblems?: ProposedProblem[];
  updateProblems?: ProposedProblemUpdate[];
  createStudyPlan?: ProposedStudyPlan | null;
}

export interface ApplyProposalResult {
  summary: string;
  createdProblemIds: string[];
  reusedProblemIds: string[];
  solvedBeforeProblemIds: string[];
  updatedProblemIds: string[];
  studyPlanId?: string;
  studyPlanTitle?: string;
}
