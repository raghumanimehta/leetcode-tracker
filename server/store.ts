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

export function isValidDifficulty(value: unknown): value is Difficulty {
  return value === 'Easy' || value === 'Medium' || value === 'Hard';
}

export function isValidLeetCodeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

export function normalizeStringArray(values?: unknown): string[] {
  if (values === undefined || values === null) return [];
  if (!Array.isArray(values)) {
    throw new StoreError(400, 'Expected an array of strings');
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    if (typeof v !== 'string') continue;
    const trimmed = v.trim();
    if (!trimmed) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function normalizeDueDate(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new StoreError(400, 'dueDate must be a string or null');
  }
  const trimmed = value.trim();
  return trimmed || null;
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function normalizeStudyPlanItems(items?: unknown): StudyPlanItem[] {
  if (items === undefined || items === null) return [];
  if (!Array.isArray(items)) {
    throw new StoreError(400, 'otherItems must be an array');
  }
  return items.map((rawItem) => {
    const item = rawItem as StudyPlanItemInput;
    const title = typeof item?.title === 'string' ? item.title.trim() : '';
    if (!title) {
      throw new StoreError(
        400,
        'Each study plan item must have a non-empty title',
      );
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
    const url = normalizeOptionalString(item.url);
    const category = normalizeOptionalString(item.category);
    const notes = normalizeOptionalString(item.notes);
    if (url) normalized.url = url;
    if (category) normalized.category = category;
    if (notes) normalized.notes = notes;
    return normalized;
  });
}

function normalizeProblemRecord(
  fallbackId: string,
  raw: Partial<Problem>,
): Problem {
  const normalized: Problem = {
    id:
      typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : fallbackId,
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
    normalized.leetcodeNumber = raw.leetcodeNumber;
  }
  if (isValidDifficulty(raw.difficulty)) {
    normalized.difficulty = raw.difficulty;
  }
  return normalized;
}

function normalizeStudyPlanRecord(
  raw: Partial<StudyPlan>,
  fallbackId: string,
): StudyPlan {
  const researchSummary = normalizeOptionalString(raw.researchSummary);
  const searchQueries = Array.isArray(raw.searchQueries)
    ? normalizeStringArray(raw.searchQueries)
    : [];

  return {
    id:
      typeof raw.id === 'string' && UUID_REGEX.test(raw.id)
        ? raw.id
        : fallbackId,
    title: typeof raw.title === 'string' ? raw.title : '',
    targetCompany:
      typeof raw.targetCompany === 'string' ? raw.targetCompany : '',
    why: typeof raw.why === 'string' ? raw.why : '',
    ...(researchSummary ? { researchSummary } : {}),
    ...(searchQueries.length > 0 ? { searchQueries } : {}),
    dueDate:
      typeof raw.dueDate === 'string' && raw.dueDate.trim()
        ? raw.dueDate.trim()
        : null,
    problemIds: Array.isArray(raw.problemIds)
      ? raw.problemIds.filter((v): v is string => typeof v === 'string')
      : [],
    otherItems: Array.isArray(raw.otherItems)
      ? raw.otherItems.map((item) => {
          const itemId =
            typeof item?.id === 'string' && UUID_REGEX.test(item.id)
              ? item.id
              : crypto.randomUUID();
          const url = normalizeOptionalString(item?.url);
          const category = normalizeOptionalString(item?.category);
          const notes = normalizeOptionalString(item?.notes);
          return {
            id: itemId,
            title: typeof item?.title === 'string' ? item.title : '',
            ...(url ? { url } : {}),
            ...(category ? { category } : {}),
            ...(notes ? { notes } : {}),
            done: Boolean(item?.done),
          };
        })
      : [],
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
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
    const result = (async () => {
      await prev;
      return task();
    })();
    this.writeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async readProblemsFile(): Promise<ProblemsMap> {
    await this.ensureInitialized();
    const raw = await fs.readFile(this.problemsFile, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, Partial<Problem>>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const normalized: ProblemsMap = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!value || typeof value !== 'object') continue;
      normalized[key] = normalizeProblemRecord(key, value);
    }
    return normalized;
  }

  private async writeProblemsFile(problems: ProblemsMap): Promise<void> {
    await this.ensureInitialized();
    await writeJsonAtomic(this.problemsFile, problems);
  }

  private studyPlanPath(id: string): string {
    assertUuid(id, 'study plan ID');
    return path.join(this.studyPlansDir, `${id}.json`);
  }

  private validateProblemIds(ids: unknown): string[] {
    const normalized = normalizeStringArray(ids);
    for (const pid of normalized) {
      assertUuid(pid, 'problem ID in problemIds');
    }
    return normalized;
  }

  // --- Problems ---

  async getProblems(): Promise<ProblemsMap> {
    return this.readProblemsFile();
  }

  async applyProblemsBatch<T>(
    mutator: (problems: ProblemsMap) => { changed: boolean; result: T },
  ): Promise<T> {
    return this.enqueueWrite(async () => {
      const problems = await this.readProblemsFile();
      const { changed, result } = mutator(problems);
      if (changed) {
        await this.writeProblemsFile(problems);
      }
      return result;
    });
  }

  async createProblem(input: CreateProblemInput): Promise<Problem> {
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    const url = typeof input.url === 'string' ? input.url.trim() : '';

    if (!title) {
      throw new StoreError(400, 'Problem title is required');
    }
    if (!url) {
      throw new StoreError(400, 'Problem url is required');
    }
    if (input.id !== undefined) {
      assertUuid(input.id, 'problem ID');
    }
    if (
      input.leetcodeNumber !== undefined &&
      !isValidLeetCodeNumber(input.leetcodeNumber)
    ) {
      throw new StoreError(400, 'leetcodeNumber must be a positive integer');
    }
    if (
      input.difficulty !== undefined &&
      !isValidDifficulty(input.difficulty)
    ) {
      throw new StoreError(
        400,
        'difficulty must be "Easy", "Medium", or "Hard"',
      );
    }
    if (input.notes !== undefined && typeof input.notes !== 'string') {
      throw new StoreError(400, 'notes must be a string');
    }

    const topics = normalizeStringArray(input.topics);
    const companies = normalizeStringArray(input.companies);

    return this.enqueueWrite(async () => {
      const problems = await this.readProblemsFile();
      const id = input.id ?? crypto.randomUUID();
      if (problems[id]) {
        throw new StoreError(409, `Problem already exists: ${id}`);
      }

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
        ...(input.leetcodeNumber !== undefined
          ? { leetcodeNumber: input.leetcodeNumber }
          : {}),
        ...(input.difficulty !== undefined
          ? { difficulty: input.difficulty }
          : {}),
      };

      problems[id] = problem;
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
        if (typeof patch.title !== 'string' || !patch.title.trim()) {
          throw new StoreError(400, 'Problem title cannot be empty');
        }
        updated.title = patch.title.trim();
      }
      if (patch.url !== undefined) {
        if (typeof patch.url !== 'string' || !patch.url.trim()) {
          throw new StoreError(400, 'Problem url cannot be empty');
        }
        updated.url = patch.url.trim();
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
          throw new StoreError(
            400,
            'difficulty must be "Easy", "Medium", or "Hard"',
          );
        }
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
        if (typeof patch.notes !== 'string') {
          throw new StoreError(400, 'notes must be a string');
        }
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

      // Cascade-remove dangling references from study plans
      const entries = await fs.readdir(this.studyPlansDir);
      for (const file of entries.filter((name) => name.endsWith('.json'))) {
        const filePath = path.join(this.studyPlansDir, file);
        try {
          const raw = await fs.readFile(filePath, 'utf-8');
          const parsed = JSON.parse(raw) as Partial<StudyPlan>;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            continue;
          }
          const plan = normalizeStudyPlanRecord(
            parsed,
            file.slice(0, -'.json'.length),
          );
          if (plan.problemIds.includes(id)) {
            plan.problemIds = plan.problemIds.filter((pid) => pid !== id);
            plan.updatedAt = new Date().toISOString();
            await writeJsonAtomic(filePath, plan);
          }
        } catch {
          // ignore malformed plan files during cascade cleanup
        }
      }
    });
  }

  // --- Study Plans ---

  async listStudyPlans(): Promise<StudyPlan[]> {
    await this.ensureInitialized();
    const entries = await fs.readdir(this.studyPlansDir);
    const jsonFiles = entries.filter((name) => name.endsWith('.json'));

    const loaded = await Promise.all(
      jsonFiles.map(async (file): Promise<StudyPlan | null> => {
        try {
          const raw = await fs.readFile(
            path.join(this.studyPlansDir, file),
            'utf-8',
          );
          const parsed = JSON.parse(raw) as Partial<StudyPlan>;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return null;
          }
          return normalizeStudyPlanRecord(
            parsed,
            file.slice(0, -'.json'.length),
          );
        } catch {
          return null;
        }
      }),
    );

    return loaded
      .filter((plan): plan is StudyPlan => plan !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getStudyPlan(id: string): Promise<StudyPlan> {
    const filePath = this.studyPlanPath(id);
    try {
      const raw = await fs.readFile(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<StudyPlan>;
      return normalizeStudyPlanRecord(parsed, id);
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

    const problemIds = this.validateProblemIds(input.problemIds);
    const researchSummary = normalizeOptionalString(input.researchSummary);
    const searchQueries = normalizeStringArray(input.searchQueries);

    const plan: StudyPlan = {
      id: crypto.randomUUID(),
      title,
      targetCompany:
        typeof input.targetCompany === 'string' ? input.targetCompany.trim() : '',
      why: typeof input.why === 'string' ? input.why : '',
      ...(researchSummary ? { researchSummary } : {}),
      ...(searchQueries.length > 0 ? { searchQueries } : {}),
      dueDate: normalizeDueDate(input.dueDate),
      problemIds,
      otherItems: normalizeStudyPlanItems(input.otherItems),
      updatedAt: new Date().toISOString(),
    };

    return this.enqueueWrite(async () => {
      await this.ensureInitialized();
      await writeJsonAtomic(this.studyPlanPath(plan.id), plan);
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
        if (typeof patch.title !== 'string' || !patch.title.trim()) {
          throw new StoreError(400, 'Study plan title cannot be empty');
        }
        updated.title = patch.title.trim();
      }
      if (patch.targetCompany !== undefined) {
        if (typeof patch.targetCompany !== 'string') {
          throw new StoreError(400, 'targetCompany must be a string');
        }
        updated.targetCompany = patch.targetCompany.trim();
      }
      if (patch.why !== undefined) {
        if (typeof patch.why !== 'string') {
          throw new StoreError(400, 'why must be a string');
        }
        updated.why = patch.why;
      }
      if (patch.dueDate !== undefined) {
        updated.dueDate = normalizeDueDate(patch.dueDate);
      }
      if (patch.problemIds !== undefined) {
        updated.problemIds = this.validateProblemIds(patch.problemIds);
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
