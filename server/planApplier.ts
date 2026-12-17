import crypto from 'node:crypto';
import type {
  ApplyProposalResult,
  Difficulty,
  Problem,
  ProblemsMap,
  ProposedFreeformActions,
  ProposedProblem,
  ProposedStudyPlan,
  StudyPlanItemInput,
  UpdateProblemInput,
} from '../shared/types';
import { LocalStore, StoreError } from './store';

// Fixed RFC 4122 namespace UUID (URL namespace: 6ba7b811-9dad-11d1-80b4-00c04fd430c8)
const UUID_V5_NAMESPACE_BYTES = Buffer.from(
  '6ba7b8119dad11d180b400c04fd430c8',
  'hex',
);

export function deterministicUuid(namespaceKey: string): string {
  const hash = crypto
    .createHash('sha1')
    .update(UUID_V5_NAMESPACE_BYTES)
    .update(namespaceKey, 'utf8')
    .digest();

  const bytes = Buffer.from(hash.subarray(0, 16));
  // RFC 4122 version 5
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  // RFC 4122 variant 10xx
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function normalizeLeetCodeUrl(url: string): string {
  return url
    .trim()
    .toLowerCase()
    .split('#')[0]
    .split('?')[0]
    .replace(/\/+$/, '');
}

export function canonicalProblemKey(
  problem: Pick<ProposedProblem, 'leetcodeNumber' | 'url' | 'title'>,
): string {
  if (
    typeof problem.leetcodeNumber === 'number' &&
    Number.isInteger(problem.leetcodeNumber) &&
    problem.leetcodeNumber > 0
  ) {
    return `problem:lc:${problem.leetcodeNumber}`;
  }

  if (typeof problem.url === 'string' && problem.url.trim()) {
    return `problem:url:${normalizeLeetCodeUrl(problem.url)}`;
  }

  return `problem:title:${problem.title.trim().toLowerCase()}`;
}

export function findExistingProblem(
  problems: ProblemsMap,
  candidate: Partial<Pick<ProposedProblem, 'leetcodeNumber' | 'url' | 'title'>>,
): Problem | undefined {
  const list = Object.values(problems);

  // 1. Exact positive integer leetcodeNumber match
  if (
    typeof candidate.leetcodeNumber === 'number' &&
    Number.isInteger(candidate.leetcodeNumber) &&
    candidate.leetcodeNumber > 0
  ) {
    const byNumber = list.find(
      (p) => p.leetcodeNumber === candidate.leetcodeNumber,
    );
    if (byNumber) return byNumber;
  }

  // 2. Normalized URL match
  const normalizedCandidateUrl =
    typeof candidate.url === 'string' ? normalizeLeetCodeUrl(candidate.url) : '';
  if (normalizedCandidateUrl) {
    const byUrl = list.find(
      (p) => p.url && normalizeLeetCodeUrl(p.url) === normalizedCandidateUrl,
    );
    if (byUrl) return byUrl;
  }

  // 3. Case-insensitive trimmed title match
  const normalizedCandidateTitle =
    typeof candidate.title === 'string'
      ? candidate.title.trim().toLowerCase()
      : '';
  if (normalizedCandidateTitle) {
    const byTitle = list.find(
      (p) => p.title.trim().toLowerCase() === normalizedCandidateTitle,
    );
    if (byTitle) return byTitle;
  }

  return undefined;
}

const PROPOSED_PROBLEM_SCHEMA: Record<string, unknown> = {
  type: 'object',
  required: ['title', 'url'],
  properties: {
    leetcodeNumber: { type: ['integer', 'null'] },
    title: { type: 'string' },
    url: { type: 'string' },
    difficulty: {
      type: ['string', 'null'],
      enum: ['Easy', 'Medium', 'Hard', null],
    },
    topics: { type: 'array', items: { type: 'string' } },
    companies: { type: 'array', items: { type: 'string' } },
    notes: { type: 'string' },
  },
};

const PROPOSED_STUDY_PLAN_ITEM_SCHEMA: Record<string, unknown> = {
  type: 'object',
  required: ['title'],
  properties: {
    title: { type: 'string' },
    url: { type: ['string', 'null'] },
    category: { type: ['string', 'null'] },
    notes: { type: ['string', 'null'] },
  },
};

export const STUDY_PLAN_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  required: ['title', 'why', 'problems', 'otherItems'],
  properties: {
    title: { type: 'string' },
    targetCompany: { type: 'string' },
    why: { type: 'string' },
    dueDate: { type: ['string', 'null'] },
    problems: {
      type: 'array',
      items: PROPOSED_PROBLEM_SCHEMA,
    },
    otherItems: {
      type: 'array',
      items: PROPOSED_STUDY_PLAN_ITEM_SCHEMA,
    },
  },
};

export const FREEFORM_ACTIONS_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  required: ['summary'],
  properties: {
    summary: { type: 'string' },
    addProblems: {
      type: 'array',
      items: PROPOSED_PROBLEM_SCHEMA,
    },
    updateProblems: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          leetcodeNumber: { type: ['integer', 'null'] },
          title: { type: 'string' },
          url: { type: 'string' },
          difficulty: {
            type: ['string', 'null'],
            enum: ['Easy', 'Medium', 'Hard', null],
          },
          addTopics: { type: 'array', items: { type: 'string' } },
          addCompanies: { type: 'array', items: { type: 'string' } },
          solved: { type: 'boolean' },
          revise: { type: 'boolean' },
          appendNotes: { type: 'string' },
        },
      },
    },
    createStudyPlan: {
      anyOf: [STUDY_PLAN_JSON_SCHEMA, { type: 'null' }],
    },
  },
};

function parseValidLeetCodeNumber(value?: number | null): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value;
  }
  return undefined;
}

function parseValidDifficulty(value?: Difficulty | null | string): Difficulty | undefined {
  if (value === 'Easy' || value === 'Medium' || value === 'Hard') {
    return value;
  }
  return undefined;
}

function mergeStringList(existing: string[], additions: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  for (const item of existing) {
    const trimmed = typeof item === 'string' ? item.trim() : '';
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  }

  for (const item of additions) {
    const trimmed = typeof item === 'string' ? item.trim() : '';
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  }

  return result;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function pushUnique(target: string[], id: string): void {
  if (!target.includes(id)) {
    target.push(id);
  }
}

async function reconcileProposedProblem(
  store: LocalStore,
  currentProblems: ProblemsMap,
  item: ProposedProblem,
  extraCompanies: string[],
  tracking: {
    createdProblemIds: string[];
    reusedProblemIds: string[];
    solvedBeforeProblemIds: string[];
  },
): Promise<string | null> {
  const title = typeof item?.title === 'string' ? item.title.trim() : '';
  const url = typeof item?.url === 'string' ? item.url.trim() : '';
  if (!title || !url) {
    return null;
  }

  const validLcNumber = parseValidLeetCodeNumber(item.leetcodeNumber);
  const validDifficulty = parseValidDifficulty(item.difficulty);
  const itemTopics = Array.isArray(item.topics) ? item.topics : [];
  const itemCompanies = Array.isArray(item.companies) ? item.companies : [];
  const candidateCompanies = [...itemCompanies, ...extraCompanies];

  const existing = findExistingProblem(currentProblems, {
    leetcodeNumber: validLcNumber,
    title,
    url,
  });

  if (existing) {
    const mergedCompanies = mergeStringList(
      existing.companies,
      candidateCompanies,
    );
    const mergedTopics = mergeStringList(existing.topics, itemTopics);

    const patch: UpdateProblemInput = {};
    if (!arraysEqual(existing.companies, mergedCompanies)) {
      patch.companies = mergedCompanies;
    }
    if (!arraysEqual(existing.topics, mergedTopics)) {
      patch.topics = mergedTopics;
    }
    if (existing.leetcodeNumber === undefined && validLcNumber !== undefined) {
      patch.leetcodeNumber = validLcNumber;
    }
    if (existing.difficulty === undefined && validDifficulty !== undefined) {
      patch.difficulty = validDifficulty;
    }

    if (Object.keys(patch).length > 0) {
      const updated = await store.updateProblem(existing.id, patch);
      currentProblems[existing.id] = updated;
    }

    if (!tracking.createdProblemIds.includes(existing.id)) {
      pushUnique(tracking.reusedProblemIds, existing.id);
    }
    if (existing.solved) {
      pushUnique(tracking.solvedBeforeProblemIds, existing.id);
    }

    return existing.id;
  }

  const id = deterministicUuid(
    canonicalProblemKey({
      leetcodeNumber: validLcNumber,
      title,
      url,
    }),
  );

  const created = await store.createProblem({
    id,
    ...(validLcNumber !== undefined ? { leetcodeNumber: validLcNumber } : {}),
    title,
    url,
    ...(validDifficulty !== undefined ? { difficulty: validDifficulty } : {}),
    topics: mergeStringList([], itemTopics),
    companies: mergeStringList([], candidateCompanies),
    solved: false,
    revise: false,
    notes: typeof item.notes === 'string' ? item.notes : '',
  });

  currentProblems[created.id] = created;
  pushUnique(tracking.createdProblemIds, created.id);
  return created.id;
}

export async function applyStudyPlanProposal(
  store: LocalStore,
  proposal: ProposedStudyPlan,
  fallbackDueDate?: string,
): Promise<ApplyProposalResult> {
  if (!proposal || typeof proposal !== 'object') {
    throw new StoreError(400, 'Study plan proposal must be an object');
  }

  const title = typeof proposal.title === 'string' ? proposal.title.trim() : '';
  if (!title) {
    throw new StoreError(400, 'Study plan proposal title is required');
  }
  if (!Array.isArray(proposal.problems)) {
    throw new StoreError(400, 'Study plan proposal problems must be an array');
  }

  const targetCompany =
    typeof proposal.targetCompany === 'string'
      ? proposal.targetCompany.trim()
      : '';
  const extraCompanies = targetCompany ? [targetCompany] : [];

  const currentProblems: ProblemsMap = { ...(await store.getProblems()) };
  const createdProblemIds: string[] = [];
  const reusedProblemIds: string[] = [];
  const solvedBeforeProblemIds: string[] = [];
  const resolvedProblemIds: string[] = [];

  for (const item of proposal.problems) {
    const resolvedId = await reconcileProposedProblem(
      store,
      currentProblems,
      item,
      extraCompanies,
      {
        createdProblemIds,
        reusedProblemIds,
        solvedBeforeProblemIds,
      },
    );
    if (resolvedId) {
      pushUnique(resolvedProblemIds, resolvedId);
    }
  }

  const rawOtherItems = Array.isArray(proposal.otherItems)
    ? proposal.otherItems
    : [];
  const otherItems: StudyPlanItemInput[] = rawOtherItems
    .filter(
      (item) => typeof item?.title === 'string' && item.title.trim().length > 0,
    )
    .map((item, idx) => {
      const itemTitle = item.title.trim();
      const normalized: StudyPlanItemInput = {
        id: deterministicUuid(
          `plan-item:${title.toLowerCase()}:${itemTitle.toLowerCase()}:${idx}`,
        ),
        title: itemTitle,
        done: false,
      };
      if (typeof item.category === 'string' && item.category.trim()) {
        normalized.category = item.category.trim();
      }
      if (typeof item.url === 'string' && item.url.trim()) {
        normalized.url = item.url.trim();
      }
      if (typeof item.notes === 'string' && item.notes.trim()) {
        normalized.notes = item.notes.trim();
      }
      return normalized;
    });

  const dueDate =
    (typeof proposal.dueDate === 'string' && proposal.dueDate.trim()) ||
    (typeof fallbackDueDate === 'string' && fallbackDueDate.trim()) ||
    null;

  const studyPlan = await store.createStudyPlan({
    title,
    targetCompany,
    why: typeof proposal.why === 'string' ? proposal.why.trim() : '',
    dueDate,
    problemIds: resolvedProblemIds,
    otherItems,
  });

  const summary = `Created study plan "${studyPlan.title}" with ${resolvedProblemIds.length} problems (${createdProblemIds.length} new, ${reusedProblemIds.length} reused, ${solvedBeforeProblemIds.length} already solved before)${otherItems.length > 0 ? ` and ${otherItems.length} non-LeetCode prep items` : ''}.`;

  return {
    summary,
    createdProblemIds,
    reusedProblemIds,
    solvedBeforeProblemIds,
    updatedProblemIds: [],
    studyPlanId: studyPlan.id,
    studyPlanTitle: studyPlan.title,
  };
}

export async function applyFreeformActionsProposal(
  store: LocalStore,
  proposal: ProposedFreeformActions,
): Promise<ApplyProposalResult> {
  if (!proposal || typeof proposal !== 'object') {
    throw new StoreError(400, 'Freeform actions proposal must be an object');
  }

  const currentProblems: ProblemsMap = { ...(await store.getProblems()) };
  const createdProblemIds: string[] = [];
  const reusedProblemIds: string[] = [];
  const solvedBeforeProblemIds: string[] = [];
  const updatedProblemIds: string[] = [];

  if (Array.isArray(proposal.addProblems)) {
    for (const item of proposal.addProblems) {
      await reconcileProposedProblem(store, currentProblems, item, [], {
        createdProblemIds,
        reusedProblemIds,
        solvedBeforeProblemIds,
      });
    }
  }

  if (Array.isArray(proposal.updateProblems)) {
    for (const upd of proposal.updateProblems) {
      if (!upd || typeof upd !== 'object') continue;
      const existing = findExistingProblem(currentProblems, {
        leetcodeNumber: parseValidLeetCodeNumber(upd.leetcodeNumber),
        title: upd.title,
        url: upd.url,
      });
      if (!existing) continue;

      const patch: UpdateProblemInput = {};

      if (Array.isArray(upd.addTopics) && upd.addTopics.length > 0) {
        const mergedTopics = mergeStringList(existing.topics, upd.addTopics);
        if (!arraysEqual(existing.topics, mergedTopics)) {
          patch.topics = mergedTopics;
        }
      }

      if (Array.isArray(upd.addCompanies) && upd.addCompanies.length > 0) {
        const mergedCompanies = mergeStringList(
          existing.companies,
          upd.addCompanies,
        );
        if (!arraysEqual(existing.companies, mergedCompanies)) {
          patch.companies = mergedCompanies;
        }
      }

      if (typeof upd.solved === 'boolean' && upd.solved !== existing.solved) {
        patch.solved = upd.solved;
      }

      if (typeof upd.revise === 'boolean' && upd.revise !== existing.revise) {
        patch.revise = upd.revise;
      }

      if (upd.difficulty !== undefined) {
        if (upd.difficulty === null) {
          if (existing.difficulty !== undefined) {
            patch.difficulty = null;
          }
        } else {
          const validDiff = parseValidDifficulty(upd.difficulty);
          if (validDiff && validDiff !== existing.difficulty) {
            patch.difficulty = validDiff;
          }
        }
      }

      if (typeof upd.appendNotes === 'string' && upd.appendNotes.trim()) {
        const addition = upd.appendNotes.trim();
        patch.notes = existing.notes.trim()
          ? `${existing.notes.trimEnd()}\n${addition}`
          : addition;
      }

      if (Object.keys(patch).length > 0) {
        const updated = await store.updateProblem(existing.id, patch);
        currentProblems[existing.id] = updated;
        pushUnique(updatedProblemIds, existing.id);
      }
    }
  }

  let studyPlanId: string | undefined;
  let studyPlanTitle: string | undefined;

  if (proposal.createStudyPlan && typeof proposal.createStudyPlan === 'object') {
    const planResult = await applyStudyPlanProposal(
      store,
      proposal.createStudyPlan,
    );
    for (const id of planResult.createdProblemIds) {
      pushUnique(createdProblemIds, id);
    }
    for (const id of planResult.reusedProblemIds) {
      if (!createdProblemIds.includes(id)) {
        pushUnique(reusedProblemIds, id);
      }
    }
    for (const id of planResult.solvedBeforeProblemIds) {
      pushUnique(solvedBeforeProblemIds, id);
    }
    for (const id of planResult.updatedProblemIds) {
      pushUnique(updatedProblemIds, id);
    }
    studyPlanId = planResult.studyPlanId;
    studyPlanTitle = planResult.studyPlanTitle;
  }

  const baseSummary =
    typeof proposal.summary === 'string' ? proposal.summary.trim() : '';
  const statsParts: string[] = [];
  if (createdProblemIds.length > 0) {
    statsParts.push(`${createdProblemIds.length} new`);
  }
  if (reusedProblemIds.length > 0) {
    statsParts.push(`${reusedProblemIds.length} reused`);
  }
  if (updatedProblemIds.length > 0) {
    statsParts.push(`${updatedProblemIds.length} updated`);
  }
  if (studyPlanTitle) {
    statsParts.push(`created plan "${studyPlanTitle}"`);
  }

  const summary =
    baseSummary ||
    (statsParts.length > 0
      ? `Applied changes (${statsParts.join(', ')}).`
      : 'Completed with no data changes.');

  return {
    summary,
    createdProblemIds,
    reusedProblemIds,
    solvedBeforeProblemIds,
    updatedProblemIds,
    ...(studyPlanId ? { studyPlanId } : {}),
    ...(studyPlanTitle ? { studyPlanTitle } : {}),
  };
}
