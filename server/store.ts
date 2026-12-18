import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  CreateProblemInput,
  CreateStudyPlanInput,
  Difficulty,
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

export function assertUuid(id: string, label = 'ID'): void {
  if (typeof id !== 'string' || !UUID_REGEX.test(id)) {
    throw new StoreError(400, `Invalid ${label}: expected a UUID`);
  }
}

export const isValidDifficulty = (v: unknown): v is Difficulty =>
  v === 'Easy' || v === 'Medium' || v === 'Hard';

export const isValidLeetCodeNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v > 0;

export function normalizeStringArray(values?: unknown): string[] {
  if (values == null) return [];
  if (!Array.isArray(values)) {
    throw new StoreError(400, 'Expected an array of strings');
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    if (typeof v !== 'string') continue;
    const t = v.trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

function normalizeDueDate(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') {
    throw new StoreError(400, 'dueDate must be a string or null');
  }
  return value.trim() || null;
}

export function trimOrUndefined(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function normalizeStudyPlanItems(items?: unknown): StudyPlanItem[] {
  if (items == null) return [];
  if (!Array.isArray(items)) {
    throw new StoreError(400, 'otherItems must be an array');
  }
  return items.map((raw) => {
    const item = raw as StudyPlanItemInput;
    const title = trimOrUndefined(item?.title);
    if (!title) {
      throw new StoreError(400, 'Each study plan item must have a non-empty title');
    }
    if (item.id) assertUuid(item.id, 'study plan item ID');

    const normalized: StudyPlanItem = {
      id: item.id ?? crypto.randomUUID(),
      title,
      done: Boolean(item.done),
    };
    const url = trimOrUndefined(item.url);
    const category = trimOrUndefined(item.category);
    const notes = trimOrUndefined(item.notes);
    if (url) normalized.url = url;
    if (category) normalized.category = category;
    if (notes) normalized.notes = notes;
    return normalized;
  });
}

function normalizeProblemRecord(fallbackId: string, raw: Partial<Problem>): Problem {
  const problem: Problem = {
    id: trimOrUndefined(raw.id) ?? fallbackId,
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
  if (isValidLeetCodeNumber(raw.leetcodeNumber)) {
    problem.leetcodeNumber = raw.leetcodeNumber;
  }
  if (isValidDifficulty(raw.difficulty)) {
    problem.difficulty = raw.difficulty;
  }
  return problem;
}

function normalizeStudyPlanRecord(raw: Partial<StudyPlan>, fallbackId: string): StudyPlan {
  const otherItems: StudyPlanItem[] = [];
  if (Array.isArray(raw.otherItems)) {
    for (const item of raw.otherItems) {
      const normalized: StudyPlanItem = {
        id:
          typeof item?.id === 'string' && UUID_REGEX.test(item.id)
            ? item.id
            : crypto.randomUUID(),
        title: typeof item?.title === 'string' ? item.title : '',
        done: Boolean(item?.done),
      };
      const url = trimOrUndefined(item?.url);
      const category = trimOrUndefined(item?.category);
      const notes = trimOrUndefined(item?.notes);
      if (url) normalized.url = url;
      if (category) normalized.category = category;
      if (notes) normalized.notes = notes;
      otherItems.push(normalized);
    }
  }

  const plan: StudyPlan = {
    id: typeof raw.id === 'string' && UUID_REGEX.test(raw.id) ? raw.id : fallbackId,
    title: typeof raw.title === 'string' ? raw.title : '',
    targetCompany: typeof raw.targetCompany === 'string' ? raw.targetCompany : '',
    why: typeof raw.why === 'string' ? raw.why : '',
    dueDate: trimOrUndefined(raw.dueDate) ?? null,
    problemIds: Array.isArray(raw.problemIds)
      ? raw.problemIds.filter((v): v is string => typeof v === 'string')
      : [],
    otherItems,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
  const researchSummary = trimOrUndefined(raw.researchSummary);
  if (researchSummary) plan.researchSummary = researchSummary;
  if (Array.isArray(raw.searchQueries)) {
    const searchQueries = normalizeStringArray(raw.searchQueries);
    if (searchQueries.length > 0) plan.searchQueries = searchQueries;
  }
  return plan;
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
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
      await writeJsonAtomic(this.problemsFile, {});
    }
  }

  private enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const prev = this.writeQueue;
    const result = prev.then(task);
    this.writeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async readProblemsFile(): Promise<ProblemsMap> {
    await this.ensureInitialized();
    const parsed = JSON.parse(await fs.readFile(this.problemsFile, 'utf-8')) as Record<
      string,
      Partial<Problem>
    >;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: ProblemsMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v === 'object') out[k] = normalizeProblemRecord(k, v);
    }
    return out;
  }

  private studyPlanPath(id: string): string {
    assertUuid(id, 'study plan ID');
    return path.join(this.studyPlansDir, `${id}.json`);
  }

  private validateProblemIds(ids: unknown): string[] {
    const normalized = normalizeStringArray(ids);
    for (const pid of normalized) assertUuid(pid, 'problem ID in problemIds');
    return normalized;
  }

  async getProblems(): Promise<ProblemsMap> {
    return this.readProblemsFile();
  }

  async updateProblems<T>(updater: (problems: ProblemsMap) => T): Promise<T> {
    return this.enqueueWrite(async () => {
      const problems = await this.readProblemsFile();
      const before = JSON.stringify(problems);
      const result = updater(problems);
      if (JSON.stringify(problems) !== before) {
        await writeJsonAtomic(this.problemsFile, problems);
      }
      return result;
    });
  }

  async createProblem(input: CreateProblemInput): Promise<Problem> {
    const title = trimOrUndefined(input.title);
    const url = trimOrUndefined(input.url);
    if (!title) throw new StoreError(400, 'Problem title is required');
    if (!url) throw new StoreError(400, 'Problem url is required');
    if (input.id !== undefined) assertUuid(input.id, 'problem ID');
    if (input.leetcodeNumber !== undefined && !isValidLeetCodeNumber(input.leetcodeNumber)) {
      throw new StoreError(400, 'leetcodeNumber must be a positive integer');
    }
    if (input.difficulty !== undefined && !isValidDifficulty(input.difficulty)) {
      throw new StoreError(400, 'difficulty must be "Easy", "Medium", or "Hard"');
    }
    if (input.notes !== undefined && typeof input.notes !== 'string') {
      throw new StoreError(400, 'notes must be a string');
    }

    const topics = normalizeStringArray(input.topics);
    const companies = normalizeStringArray(input.companies);

    return this.enqueueWrite(async () => {
      const problems = await this.readProblemsFile();
      const id = input.id ?? crypto.randomUUID();
      if (problems[id]) throw new StoreError(409, `Problem already exists: ${id}`);

      const problem: Problem = {
        id,
        title,
        url,
        topics,
        companies,
        solved: Boolean(input.solved),
        revise: Boolean(input.revise),
        notes: input.notes ?? '',
        updatedAt: new Date().toISOString(),
      };
      if (input.leetcodeNumber !== undefined) {
        problem.leetcodeNumber = input.leetcodeNumber;
      }
      if (input.difficulty !== undefined) {
        problem.difficulty = input.difficulty;
      }
      problems[id] = problem;
      await writeJsonAtomic(this.problemsFile, problems);
      return problem;
    });
  }

  async updateProblem(id: string, patch: UpdateProblemInput): Promise<Problem> {
    assertUuid(id, 'problem ID');
    return this.enqueueWrite(async () => {
      const problems = await this.readProblemsFile();
      const existing = problems[id];
      if (!existing) throw new StoreError(404, `Problem not found: ${id}`);

      const updated: Problem = { ...existing };
      if (patch.title !== undefined) {
        const title = trimOrUndefined(patch.title);
        if (!title) throw new StoreError(400, 'Problem title cannot be empty');
        updated.title = title;
      }
      if (patch.url !== undefined) {
        const url = trimOrUndefined(patch.url);
        if (!url) throw new StoreError(400, 'Problem url cannot be empty');
        updated.url = url;
      }
      if (patch.leetcodeNumber === null) {
        delete updated.leetcodeNumber;
      } else if (patch.leetcodeNumber !== undefined) {
        if (!isValidLeetCodeNumber(patch.leetcodeNumber)) {
          throw new StoreError(400, 'leetcodeNumber must be a positive integer');
        }
        updated.leetcodeNumber = patch.leetcodeNumber;
      }
      if (patch.difficulty === null) {
        delete updated.difficulty;
      } else if (patch.difficulty !== undefined) {
        if (!isValidDifficulty(patch.difficulty)) {
          throw new StoreError(400, 'difficulty must be "Easy", "Medium", or "Hard"');
        }
        updated.difficulty = patch.difficulty;
      }
      if (patch.topics !== undefined) updated.topics = normalizeStringArray(patch.topics);
      if (patch.companies !== undefined) updated.companies = normalizeStringArray(patch.companies);
      if (patch.solved !== undefined) updated.solved = Boolean(patch.solved);
      if (patch.revise !== undefined) updated.revise = Boolean(patch.revise);
      if (patch.notes !== undefined) {
        if (typeof patch.notes !== 'string') throw new StoreError(400, 'notes must be a string');
        updated.notes = patch.notes;
      }

      updated.updatedAt = new Date().toISOString();
      problems[id] = updated;
      await writeJsonAtomic(this.problemsFile, problems);
      return updated;
    });
  }

  async deleteProblem(id: string): Promise<void> {
    assertUuid(id, 'problem ID');
    return this.enqueueWrite(async () => {
      const problems = await this.readProblemsFile();
      if (!problems[id]) throw new StoreError(404, `Problem not found: ${id}`);
      delete problems[id];
      await writeJsonAtomic(this.problemsFile, problems);

      const entries = await fs.readdir(this.studyPlansDir);
      for (const file of entries.filter((name) => name.endsWith('.json'))) {
        const filePath = path.join(this.studyPlansDir, file);
        try {
          const parsed = JSON.parse(await fs.readFile(filePath, 'utf-8')) as Partial<StudyPlan>;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
          const plan = normalizeStudyPlanRecord(parsed, file.slice(0, -5));
          if (plan.problemIds.includes(id)) {
            plan.problemIds = plan.problemIds.filter((pid) => pid !== id);
            plan.updatedAt = new Date().toISOString();
            await writeJsonAtomic(filePath, plan);
          }
        } catch {
          // ignore malformed plan files
        }
      }
    });
  }

  async listStudyPlans(): Promise<StudyPlan[]> {
    await this.ensureInitialized();
    const files = (await fs.readdir(this.studyPlansDir)).filter((n) => n.endsWith('.json'));
    const loaded = await Promise.all(
      files.map(async (file): Promise<StudyPlan | null> => {
        try {
          const parsed = JSON.parse(
            await fs.readFile(path.join(this.studyPlansDir, file), 'utf-8'),
          ) as Partial<StudyPlan>;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
          return normalizeStudyPlanRecord(parsed, file.slice(0, -5));
        } catch {
          return null;
        }
      }),
    );
    return loaded
      .filter((p): p is StudyPlan => p !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getStudyPlan(id: string): Promise<StudyPlan> {
    try {
      const parsed = JSON.parse(
        await fs.readFile(this.studyPlanPath(id), 'utf-8'),
      ) as Partial<StudyPlan>;
      return normalizeStudyPlanRecord(parsed, id);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new StoreError(404, `Study plan not found: ${id}`);
      }
      throw err;
    }
  }

  async createStudyPlan(input: CreateStudyPlanInput): Promise<StudyPlan> {
    const title = trimOrUndefined(input.title);
    if (!title) throw new StoreError(400, 'Study plan title is required');
    const researchSummary = trimOrUndefined(input.researchSummary);
    const searchQueries = normalizeStringArray(input.searchQueries);

    const plan: StudyPlan = {
      id: crypto.randomUUID(),
      title,
      targetCompany: trimOrUndefined(input.targetCompany) ?? '',
      why: typeof input.why === 'string' ? input.why : '',
      dueDate: normalizeDueDate(input.dueDate),
      problemIds: this.validateProblemIds(input.problemIds),
      otherItems: normalizeStudyPlanItems(input.otherItems),
      updatedAt: new Date().toISOString(),
    };
    if (researchSummary) plan.researchSummary = researchSummary;
    if (searchQueries.length > 0) plan.searchQueries = searchQueries;

    return this.enqueueWrite(async () => {
      await this.ensureInitialized();
      await writeJsonAtomic(this.studyPlanPath(plan.id), plan);
      return plan;
    });
  }

  async updateStudyPlan(id: string, patch: UpdateStudyPlanInput): Promise<StudyPlan> {
    assertUuid(id, 'study plan ID');
    return this.enqueueWrite(async () => {
      const updated: StudyPlan = { ...(await this.getStudyPlan(id)) };
      if (patch.title !== undefined) {
        const title = trimOrUndefined(patch.title);
        if (!title) throw new StoreError(400, 'Study plan title cannot be empty');
        updated.title = title;
      }
      if (patch.targetCompany !== undefined) {
        if (typeof patch.targetCompany !== 'string') {
          throw new StoreError(400, 'targetCompany must be a string');
        }
        updated.targetCompany = patch.targetCompany.trim();
      }
      if (patch.why !== undefined) {
        if (typeof patch.why !== 'string') throw new StoreError(400, 'why must be a string');
        updated.why = patch.why;
      }
      if (patch.dueDate !== undefined) updated.dueDate = normalizeDueDate(patch.dueDate);
      if (patch.problemIds !== undefined) updated.problemIds = this.validateProblemIds(patch.problemIds);
      if (patch.addProblemId !== undefined) {
        assertUuid(patch.addProblemId, 'addProblemId');
        if (!updated.problemIds.includes(patch.addProblemId)) {
          updated.problemIds = [...updated.problemIds, patch.addProblemId];
        }
      }
      if (patch.removeProblemId !== undefined) {
        assertUuid(patch.removeProblemId, 'removeProblemId');
        updated.problemIds = updated.problemIds.filter((pid) => pid !== patch.removeProblemId);
      }
      if (patch.otherItems !== undefined) {
        updated.otherItems = normalizeStudyPlanItems(patch.otherItems);
      }

      updated.updatedAt = new Date().toISOString();
      await writeJsonAtomic(this.studyPlanPath(id), updated);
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
