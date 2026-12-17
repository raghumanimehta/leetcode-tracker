import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  CreateProblemInput,
  CreateStudyPlanInput,
  Problem,
  ProblemsMap,
  StudyPlan,
  StudyPlanItem,
  StudyPlanItemInput,
  UpdateProblemInput,
  UpdateStudyPlanInput,
} from '../shared/types';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class StoreError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'StoreError';
    this.statusCode = statusCode;
  }
}

function assertUuid(id: string, label = 'ID'): void {
  if (!UUID_REGEX.test(id)) {
    throw new StoreError(400, `Invalid ${label}: expected a UUID`);
  }
}

function normalizeStringArray(values?: string[]): string[] {
  if (!values) return [];
  return Array.from(
    new Set(values.map((v) => v.trim()).filter((v) => v.length > 0)),
  );
}

function normalizeStudyPlanItems(items?: StudyPlanItemInput[]): StudyPlanItem[] {
  if (!items) return [];
  return items.map((item) => {
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    if (!title) {
      throw new StoreError(400, 'Each study plan item must have a non-empty title');
    }
    const id = item.id ? item.id : crypto.randomUUID();
    if (item.id) {
      assertUuid(item.id, 'study plan item ID');
    }
    const normalized: StudyPlanItem = {
      id,
      title,
      done: Boolean(item.done),
    };
    if (item.url?.trim()) normalized.url = item.url.trim();
    if (item.category?.trim()) normalized.category = item.category.trim();
    if (item.notes?.trim()) normalized.notes = item.notes.trim();
    return normalized;
  });
}

function normalizeProblemRecord(key: string, raw: Partial<Problem>): Problem {
  const normalized: Problem = {
    id: typeof raw.id === 'string' && raw.id ? raw.id : key,
    title: typeof raw.title === 'string' ? raw.title : '',
    url: typeof raw.url === 'string' ? raw.url : '',
    topics: Array.isArray(raw.topics)
      ? raw.topics.filter((v): v is string => typeof v === 'string')
      : [],
    companies: Array.isArray(raw.companies)
      ? raw.companies.filter((v): v is string => typeof v === 'string')
      : [],
    solved: Boolean(raw.solved),
    revise: Boolean(raw.revise),
    notes: typeof raw.notes === 'string' ? raw.notes : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
  if (
    typeof raw.leetcodeNumber === 'number' &&
    Number.isInteger(raw.leetcodeNumber) &&
    raw.leetcodeNumber > 0
  ) {
    normalized.leetcodeNumber = raw.leetcodeNumber;
  }
  if (
    raw.difficulty === 'Easy' ||
    raw.difficulty === 'Medium' ||
    raw.difficulty === 'Hard'
  ) {
    normalized.difficulty = raw.difficulty;
  }
  return normalized;
}

function normalizeStudyPlanRecord(raw: Partial<StudyPlan>): StudyPlan {
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    title: typeof raw.title === 'string' ? raw.title : '',
    targetCompany:
      typeof raw.targetCompany === 'string' ? raw.targetCompany : '',
    why: typeof raw.why === 'string' ? raw.why : '',
    dueDate: typeof raw.dueDate === 'string' ? raw.dueDate : null,
    problemIds: Array.isArray(raw.problemIds)
      ? raw.problemIds.filter((v): v is string => typeof v === 'string')
      : [],
    otherItems: Array.isArray(raw.otherItems)
      ? raw.otherItems.map((item) => ({
          id: typeof item?.id === 'string' ? item.id : '',
          title: typeof item?.title === 'string' ? item.title : '',
          ...(typeof item?.url === 'string' ? { url: item.url } : {}),
          ...(typeof item?.category === 'string'
            ? { category: item.category }
            : {}),
          ...(typeof item?.notes === 'string' ? { notes: item.notes } : {}),
          done: Boolean(item?.done),
        }))
      : [],
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
}

export class LocalStore {
  private readonly problemsFile: string;
  private readonly studyPlansDir: string;
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string) {
    this.problemsFile = path.join(dataDir, 'problems.json');
    this.studyPlansDir = path.join(dataDir, 'study-plans');
  }

  async ensureInitialized(): Promise<void> {
    await fs.mkdir(this.studyPlansDir, { recursive: true });
    try {
      await fs.access(this.problemsFile);
    } catch {
      await fs.writeFile(this.problemsFile, '{}\n', 'utf-8');
    }
  }

  private enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const prev = this.writeQueue;
    const result = (async () => {
      await prev;
      return task();
    })();
    this.writeQueue = (async () => {
      try {
        await result;
      } catch {
        // Keep queue unblocked if a write fails
      }
    })();
    return result;
  }

  private async readProblemsFile(): Promise<ProblemsMap> {
    await this.ensureInitialized();
    const raw = await fs.readFile(this.problemsFile, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, Partial<Problem>> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const normalized: ProblemsMap = {};
    for (const [key, entry] of Object.entries(parsed)) {
      if (entry && typeof entry === 'object') {
        normalized[key] = normalizeProblemRecord(key, entry);
      }
    }
    return normalized;
  }

  private async writeProblemsFile(problems: ProblemsMap): Promise<void> {
    await this.ensureInitialized();
    await fs.writeFile(
      this.problemsFile,
      `${JSON.stringify(problems, null, 2)}\n`,
      'utf-8',
    );
  }

  private studyPlanPath(id: string): string {
    assertUuid(id, 'study plan ID');
    return path.join(this.studyPlansDir, `${id}.json`);
  }

  // --- Problems ---

  async getProblems(): Promise<ProblemsMap> {
    return this.readProblemsFile();
  }

  async createProblem(input: CreateProblemInput): Promise<Problem> {
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    const url = typeof input.url === 'string' ? input.url.trim() : '';

    if (input.id !== undefined) {
      assertUuid(input.id, 'problem ID');
    }
    if (!title) {
      throw new StoreError(400, 'Problem title is required');
    }
    if (!url) {
      throw new StoreError(400, 'Problem url is required');
    }
    if (
      input.leetcodeNumber !== undefined &&
      (!Number.isInteger(input.leetcodeNumber) || input.leetcodeNumber <= 0)
    ) {
      throw new StoreError(400, 'leetcodeNumber must be a positive integer');
    }

    return this.enqueueWrite(async () => {
      const problems = await this.readProblemsFile();
      const problem: Problem = {
        id: input.id ?? crypto.randomUUID(),
        title,
        url,
        topics: normalizeStringArray(input.topics),
        companies: normalizeStringArray(input.companies),
        solved: Boolean(input.solved),
        revise: Boolean(input.revise),
        notes: typeof input.notes === 'string' ? input.notes : '',
        updatedAt: new Date().toISOString(),
      };
      if (input.leetcodeNumber !== undefined) {
        problem.leetcodeNumber = input.leetcodeNumber;
      }
      if (input.difficulty !== undefined) {
        problem.difficulty = input.difficulty;
      }

      problems[problem.id] = problem;
      await this.writeProblemsFile(problems);
      return problem;
    });
  }

  async updateProblem(id: string, patch: UpdateProblemInput): Promise<Problem> {
    assertUuid(id, 'problem ID');

    return this.enqueueWrite(async () => {
      const problems = await this.readProblemsFile();
      const existing = problems[id];
      if (!existing) {
        throw new StoreError(404, `Problem not found: ${id}`);
      }

      const updated: Problem = { ...existing };

      if (patch.title !== undefined) {
        const title = patch.title.trim();
        if (!title) throw new StoreError(400, 'Problem title cannot be empty');
        updated.title = title;
      }
      if (patch.url !== undefined) {
        const url = patch.url.trim();
        if (!url) throw new StoreError(400, 'Problem url cannot be empty');
        updated.url = url;
      }
      if (patch.leetcodeNumber === null) {
        delete updated.leetcodeNumber;
      } else if (patch.leetcodeNumber !== undefined) {
        if (!Number.isInteger(patch.leetcodeNumber) || patch.leetcodeNumber <= 0) {
          throw new StoreError(400, 'leetcodeNumber must be a positive integer');
        }
        updated.leetcodeNumber = patch.leetcodeNumber;
      }
      if (patch.difficulty === null) {
        delete updated.difficulty;
      } else if (patch.difficulty !== undefined) {
        updated.difficulty = patch.difficulty;
      }
      if (patch.topics !== undefined) {
        updated.topics = normalizeStringArray(patch.topics);
      }
      if (patch.companies !== undefined) {
        updated.companies = normalizeStringArray(patch.companies);
      }
      if (patch.solved !== undefined) {
        updated.solved = Boolean(patch.solved);
      }
      if (patch.revise !== undefined) {
        updated.revise = Boolean(patch.revise);
      }
      if (patch.notes !== undefined) {
        updated.notes = patch.notes;
      }

      updated.updatedAt = new Date().toISOString();
      problems[id] = updated;
      await this.writeProblemsFile(problems);
      return updated;
    });
  }

  async deleteProblem(id: string): Promise<void> {
    assertUuid(id, 'problem ID');

    return this.enqueueWrite(async () => {
      const problems = await this.readProblemsFile();
      if (!problems[id]) {
        throw new StoreError(404, `Problem not found: ${id}`);
      }
      delete problems[id];
      await this.writeProblemsFile(problems);
    });
  }

  // --- Study Plans ---

  async listStudyPlans(): Promise<StudyPlan[]> {
    await this.ensureInitialized();
    const entries = await fs.readdir(this.studyPlansDir);
    const jsonFiles = entries.filter((name) => name.endsWith('.json'));

    const parsedPlans = await Promise.all(
      jsonFiles.map(async (file): Promise<StudyPlan | null> => {
        try {
          const raw = await fs.readFile(
            path.join(this.studyPlansDir, file),
            'utf-8',
          );
          const parsed = JSON.parse(raw) as Partial<StudyPlan> | null;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return null;
          }
          return normalizeStudyPlanRecord(parsed);
        } catch {
          return null;
        }
      }),
    );

    const plans = parsedPlans.filter((p): p is StudyPlan => p !== null);
    return plans.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getStudyPlan(id: string): Promise<StudyPlan> {
    const filePath = this.studyPlanPath(id);
    try {
      const raw = await fs.readFile(filePath, 'utf-8');
      return normalizeStudyPlanRecord(JSON.parse(raw) as Partial<StudyPlan>);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new StoreError(404, `Study plan not found: ${id}`);
      }
      throw err;
    }
  }

  async createStudyPlan(input: CreateStudyPlanInput): Promise<StudyPlan> {
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title) {
      throw new StoreError(400, 'Study plan title is required');
    }

    const problemIds = normalizeStringArray(input.problemIds);
    for (const pid of problemIds) {
      assertUuid(pid, 'problem ID in problemIds');
    }

    const plan: StudyPlan = {
      id: crypto.randomUUID(),
      title,
      targetCompany:
        typeof input.targetCompany === 'string' ? input.targetCompany.trim() : '',
      why: typeof input.why === 'string' ? input.why : '',
      dueDate: input.dueDate ? input.dueDate.trim() : null,
      problemIds,
      otherItems: normalizeStudyPlanItems(input.otherItems),
      updatedAt: new Date().toISOString(),
    };

    return this.enqueueWrite(async () => {
      await this.ensureInitialized();
      const filePath = this.studyPlanPath(plan.id);
      await fs.writeFile(filePath, `${JSON.stringify(plan, null, 2)}\n`, 'utf-8');
      return plan;
    });
  }

  async updateStudyPlan(
    id: string,
    patch: UpdateStudyPlanInput,
  ): Promise<StudyPlan> {
    assertUuid(id, 'study plan ID');

    return this.enqueueWrite(async () => {
      const existing = await this.getStudyPlan(id);
      const updated: StudyPlan = { ...existing };

      if (patch.title !== undefined) {
        const title = patch.title.trim();
        if (!title) throw new StoreError(400, 'Study plan title cannot be empty');
        updated.title = title;
      }
      if (patch.targetCompany !== undefined) {
        updated.targetCompany = patch.targetCompany.trim();
      }
      if (patch.why !== undefined) {
        updated.why = patch.why;
      }
      if (patch.dueDate !== undefined) {
        updated.dueDate = patch.dueDate ? patch.dueDate.trim() : null;
      }
      if (patch.problemIds !== undefined) {
        const ids = normalizeStringArray(patch.problemIds);
        for (const pid of ids) {
          assertUuid(pid, 'problem ID in problemIds');
        }
        updated.problemIds = ids;
      }
      if (patch.addProblemId !== undefined) {
        assertUuid(patch.addProblemId, 'addProblemId');
        if (!updated.problemIds.includes(patch.addProblemId)) {
          updated.problemIds = [...updated.problemIds, patch.addProblemId];
        }
      }
      if (patch.removeProblemId !== undefined) {
        assertUuid(patch.removeProblemId, 'removeProblemId');
        updated.problemIds = updated.problemIds.filter(
          (pid) => pid !== patch.removeProblemId,
        );
      }
      if (patch.otherItems !== undefined) {
        updated.otherItems = normalizeStudyPlanItems(patch.otherItems);
      }

      updated.updatedAt = new Date().toISOString();
      const filePath = this.studyPlanPath(id);
      await fs.writeFile(
        filePath,
        `${JSON.stringify(updated, null, 2)}\n`,
        'utf-8',
      );
      return updated;
    });
  }

  async deleteStudyPlan(id: string): Promise<void> {
    const filePath = this.studyPlanPath(id);
    return this.enqueueWrite(async () => {
      try {
        await fs.unlink(filePath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new StoreError(404, `Study plan not found: ${id}`);
        }
        throw err;
      }
    });
  }
}
