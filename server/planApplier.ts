import crypto from 'node:crypto';
import type {
  ApplyProposalResult,
  Problem,
  ProblemsMap,
  ProposedFreeformActions,
  ProposedProblem,
  ProposedStudyPlan,
  StudyPlanItemInput,
} from '../shared/types';
import {
  isValidDifficulty,
  isValidLeetCodeNumber,
  LocalStore,
  StoreError,
} from './store';

// Fixed RFC 4122 URL namespace UUID: 6ba7b811-9dad-11d1-80b4-00c04fd430c8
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
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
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
  if (isValidLeetCodeNumber(problem.leetcodeNumber)) {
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

  if (isValidLeetCodeNumber(candidate.leetcodeNumber)) {
    const byNumber = list.find(
      (p) => p.leetcodeNumber === candidate.leetcodeNumber,
    );
    if (byNumber) return byNumber;
  }

  const normalizedUrl =
    typeof candidate.url === 'string' ? normalizeLeetCodeUrl(candidate.url) : '';
  if (normalizedUrl) {
    const byUrl = list.find(
      (p) => p.url && normalizeLeetCodeUrl(p.url) === normalizedUrl,
    );
    if (byUrl) return byUrl;
  }

  const normalizedTitle =
    typeof candidate.title === 'string'
      ? candidate.title.trim().toLowerCase()
      : '';
  if (normalizedTitle) {
    const byTitle = list.find(
      (p) => p.title.trim().toLowerCase() === normalizedTitle,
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
  required: ['title', 'why', 'researchSummary', 'problems', 'otherItems'],
  properties: {
    title: { type: 'string' },
    targetCompany: { type: 'string' },
    why: { type: 'string' },
    researchSummary: { type: 'string' },
    dueDate: { type: ['string', 'null'] },
    problems: { type: 'array', items: PROPOSED_PROBLEM_SCHEMA },
    otherItems: { type: 'array', items: PROPOSED_STUDY_PLAN_ITEM_SCHEMA },
  },
};

export const FREEFORM_ACTIONS_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  required: ['summary', 'researchSummary'],
  properties: {
    summary: { type: 'string' },
    researchSummary: { type: 'string' },
    addProblems: { type: 'array', items: PROPOSED_PROBLEM_SCHEMA },
    updateProblems: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          leetcodeNumber: { type: ['integer', 'null'] },
          title: { type: 'string' },
          url: { type: 'string' },
          difficulty: { type: 'string', enum: ['Easy', 'Medium', 'Hard'] },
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

function mergeStringList(...lists: ReadonlyArray<readonly string[]>): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const item of list) {
      const trimmed = typeof item === 'string' ? item.trim() : '';
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        result.push(trimmed);
      }
    }
  }
  return result;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function pushUnique(target: string[], id: string): void {
  if (!target.includes(id)) target.push(id);
}

interface ReconcileTracking {
  createdProblemIds: string[];
  reusedProblemIds: string[];
  solvedBeforeProblemIds: string[];
}

function reconcileProblemInMap(
  problems: ProblemsMap,
  item: ProposedProblem,
  tracking: ReconcileTracking,
  now: string,
  onlyUnsolved: boolean,
): { id: string | null; changed: boolean; skippedSolved: boolean } {
  const title = typeof item?.title === 'string' ? item.title.trim() : '';
  const url = typeof item?.url === 'string' ? item.url.trim() : '';
  if (!title || !url) {
    return { id: null, changed: false, skippedSolved: false };
  }

  const validLcNumber = isValidLeetCodeNumber(item.leetcodeNumber)
    ? item.leetcodeNumber
    : undefined;
  const validDifficulty = isValidDifficulty(item.difficulty)
    ? item.difficulty
    : undefined;
  const itemTopics = Array.isArray(item.topics) ? item.topics : [];
  const itemCompanies = Array.isArray(item.companies) ? item.companies : [];

  const candidateId = deterministicUuid(
    canonicalProblemKey({ leetcodeNumber: validLcNumber, title, url }),
  );
  const existing =
    findExistingProblem(problems, {
      leetcodeNumber: validLcNumber,
      title,
      url,
    }) ?? problems[candidateId];

  if (existing) {
    if (onlyUnsolved && existing.solved) {
      return { id: null, changed: false, skippedSolved: true };
    }

    let changed = false;
    const updated: Problem = { ...existing };
    const mergedCompanies = mergeStringList(existing.companies, itemCompanies);
    const mergedTopics = mergeStringList(existing.topics, itemTopics);

    if (!arraysEqual(existing.companies, mergedCompanies)) {
      updated.companies = mergedCompanies;
      changed = true;
    }
    if (!arraysEqual(existing.topics, mergedTopics)) {
      updated.topics = mergedTopics;
      changed = true;
    }
    if (existing.leetcodeNumber === undefined && validLcNumber !== undefined) {
      updated.leetcodeNumber = validLcNumber;
      changed = true;
    }
    if (existing.difficulty === undefined && validDifficulty !== undefined) {
      updated.difficulty = validDifficulty;
      changed = true;
    }

    if (changed) {
      updated.updatedAt = now;
      problems[existing.id] = updated;
    }

    if (!tracking.createdProblemIds.includes(existing.id)) {
      pushUnique(tracking.reusedProblemIds, existing.id);
    }
    if (existing.solved) {
      pushUnique(tracking.solvedBeforeProblemIds, existing.id);
    }
    return { id: existing.id, changed, skippedSolved: false };
  }

  const created: Problem = {
    id: candidateId,
    title,
    url,
    topics: mergeStringList(itemTopics),
    companies: mergeStringList(itemCompanies),
    solved: false,
    revise: false,
    notes: '',
    updatedAt: now,
    ...(validLcNumber !== undefined ? { leetcodeNumber: validLcNumber } : {}),
    ...(validDifficulty !== undefined ? { difficulty: validDifficulty } : {}),
  };

  problems[candidateId] = created;
  pushUnique(tracking.createdProblemIds, candidateId);
  return { id: candidateId, changed: true, skippedSolved: false };
}

export async function applyStudyPlanProposal(
  store: LocalStore,
  proposal: ProposedStudyPlan,
  fallbackDueDate?: string,
  searchQueries?: string[],
  onlyUnsolved = false,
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
  const now = new Date().toISOString();

  const {
    createdProblemIds,
    reusedProblemIds,
    solvedBeforeProblemIds,
    resolvedProblemIds,
    skippedSolvedCount,
  } = await store.applyProblemsBatch((problems) => {
    const tracking: ReconcileTracking = {
      createdProblemIds: [],
      reusedProblemIds: [],
      solvedBeforeProblemIds: [],
    };
    const resolved: string[] = [];
    let anyChanged = false;
    let skipped = 0;

    for (const item of proposal.problems) {
      const outcome = reconcileProblemInMap(
        problems,
        item,
        tracking,
        now,
        onlyUnsolved,
      );
      if (outcome.changed) anyChanged = true;
      if (outcome.skippedSolved) skipped += 1;
      if (outcome.id) pushUnique(resolved, outcome.id);
    }

    return {
      changed: anyChanged,
      result: {
        ...tracking,
        resolvedProblemIds: resolved,
        skippedSolvedCount: skipped,
      },
    };
  });

  const rawOtherItems = Array.isArray(proposal.otherItems)
    ? proposal.otherItems
    : [];
  const otherItems: StudyPlanItemInput[] = rawOtherItems
    .filter(
      (item) => typeof item?.title === 'string' && item.title.trim().length > 0,
    )
    .map((item, idx) => {
      const itemTitle = item.title.trim();
      return {
        id: deterministicUuid(
          `plan-item:${title.toLowerCase()}:${itemTitle.toLowerCase()}:${idx}`,
        ),
        title: itemTitle,
        done: false,
        ...(typeof item.category === 'string' && item.category.trim()
          ? { category: item.category.trim() }
          : {}),
        ...(typeof item.url === 'string' && item.url.trim()
          ? { url: item.url.trim() }
          : {}),
        ...(typeof item.notes === 'string' && item.notes.trim()
          ? { notes: item.notes.trim() }
          : {}),
      };
    });

  const dueDate =
    (typeof proposal.dueDate === 'string' && proposal.dueDate.trim()) ||
    (typeof fallbackDueDate === 'string' && fallbackDueDate.trim()) ||
    null;

  const studyPlan = await store.createStudyPlan({
    title,
    targetCompany,
    why: typeof proposal.why === 'string' ? proposal.why.trim() : '',
    researchSummary: proposal.researchSummary,
    searchQueries,
    dueDate,
    problemIds: resolvedProblemIds,
    otherItems,
  });

  const skippedNote =
    skippedSolvedCount > 0
      ? `, filtered out ${skippedSolvedCount} already solved`
      : '';
  const summary = `Created study plan "${studyPlan.title}" with ${resolvedProblemIds.length} problems (${createdProblemIds.length} new, ${reusedProblemIds.length} reused, ${solvedBeforeProblemIds.length} already solved before${skippedNote})${otherItems.length > 0 ? ` and ${otherItems.length} non-LeetCode prep items` : ''}.`;

  return {
    summary,
    createdProblemIds,
    reusedProblemIds,
    solvedBeforeProblemIds,
    updatedProblemIds: [],
    studyPlanId: studyPlan.id,
    studyPlanTitle: studyPlan.title,
    ...(studyPlan.researchSummary
      ? { researchSummary: studyPlan.researchSummary }
      : {}),
    ...(studyPlan.searchQueries
      ? { searchQueries: studyPlan.searchQueries }
      : {}),
  };
}

export async function applyFreeformActionsProposal(
  store: LocalStore,
  proposal: ProposedFreeformActions,
  searchQueries?: string[],
): Promise<ApplyProposalResult> {
  if (!proposal || typeof proposal !== 'object') {
    throw new StoreError(400, 'Freeform actions proposal must be an object');
  }

  const now = new Date().toISOString();

  const {
    createdProblemIds,
    reusedProblemIds,
    solvedBeforeProblemIds,
    updatedProblemIds,
  } = await store.applyProblemsBatch((problems) => {
    const tracking: ReconcileTracking = {
      createdProblemIds: [],
      reusedProblemIds: [],
      solvedBeforeProblemIds: [],
    };
    const updatedIds: string[] = [];
    let anyChanged = false;

    if (Array.isArray(proposal.addProblems)) {
      for (const item of proposal.addProblems) {
        const outcome = reconcileProblemInMap(
          problems,
          item,
          tracking,
          now,
          false,
        );
        if (outcome.changed) anyChanged = true;
      }
    }

    if (Array.isArray(proposal.updateProblems)) {
      for (const upd of proposal.updateProblems) {
        if (!upd || typeof upd !== 'object') continue;
        const existing = findExistingProblem(problems, {
          leetcodeNumber: isValidLeetCodeNumber(upd.leetcodeNumber)
            ? upd.leetcodeNumber
            : undefined,
          title: upd.title,
          url: upd.url,
        });
        if (!existing) continue;

        let changed = false;
        const next: Problem = { ...existing };

        if (Array.isArray(upd.addTopics) && upd.addTopics.length > 0) {
          const merged = mergeStringList(existing.topics, upd.addTopics);
          if (!arraysEqual(existing.topics, merged)) {
            next.topics = merged;
            changed = true;
          }
        }
        if (Array.isArray(upd.addCompanies) && upd.addCompanies.length > 0) {
          const merged = mergeStringList(existing.companies, upd.addCompanies);
          if (!arraysEqual(existing.companies, merged)) {
            next.companies = merged;
            changed = true;
          }
        }
        if (typeof upd.solved === 'boolean' && upd.solved !== existing.solved) {
          next.solved = upd.solved;
          changed = true;
        }
        if (typeof upd.revise === 'boolean' && upd.revise !== existing.revise) {
          next.revise = upd.revise;
          changed = true;
        }
        if (
          isValidDifficulty(upd.difficulty) &&
          upd.difficulty !== existing.difficulty
        ) {
          next.difficulty = upd.difficulty;
          changed = true;
        }
        if (typeof upd.appendNotes === 'string' && upd.appendNotes.trim()) {
          const addition = upd.appendNotes.trim();
          next.notes = existing.notes.trim()
            ? `${existing.notes.trimEnd()}\n${addition}`
            : addition;
          changed = true;
        }

        if (changed) {
          next.updatedAt = now;
          problems[existing.id] = next;
          pushUnique(updatedIds, existing.id);
          anyChanged = true;
        }
      }
    }

    return {
      changed: anyChanged,
      result: { ...tracking, updatedProblemIds: updatedIds },
    };
  });

  let studyPlanId: string | undefined;
  let studyPlanTitle: string | undefined;
  let planResearchSummary: string | undefined;

  if (proposal.createStudyPlan && typeof proposal.createStudyPlan === 'object') {
    const planResult = await applyStudyPlanProposal(
      store,
      proposal.createStudyPlan,
      undefined,
      searchQueries,
    );
    for (const id of planResult.createdProblemIds) {
      pushUnique(createdProblemIds, id);
    }
    for (const id of planResult.reusedProblemIds) {
      if (!createdProblemIds.includes(id)) pushUnique(reusedProblemIds, id);
    }
    for (const id of planResult.solvedBeforeProblemIds) {
      pushUnique(solvedBeforeProblemIds, id);
    }
    studyPlanId = planResult.studyPlanId;
    studyPlanTitle = planResult.studyPlanTitle;
    planResearchSummary = planResult.researchSummary;
  }

  const baseSummary =
    typeof proposal.summary === 'string' ? proposal.summary.trim() : '';
  const researchSummary =
    (typeof proposal.researchSummary === 'string' &&
      proposal.researchSummary.trim()) ||
    planResearchSummary ||
    undefined;
  const cleanedQueries = Array.isArray(searchQueries)
    ? mergeStringList(searchQueries)
    : [];

  const stats: string[] = [];
  if (createdProblemIds.length) stats.push(`${createdProblemIds.length} new`);
  if (reusedProblemIds.length) stats.push(`${reusedProblemIds.length} reused`);
  if (updatedProblemIds.length) stats.push(`${updatedProblemIds.length} updated`);
  if (studyPlanTitle) stats.push(`created plan "${studyPlanTitle}"`);

  const summary =
    baseSummary ||
    (stats.length > 0
      ? `Applied changes (${stats.join(', ')}).`
      : 'Completed with no data changes.');

  return {
    summary,
    createdProblemIds,
    reusedProblemIds,
    solvedBeforeProblemIds,
    updatedProblemIds,
    ...(studyPlanId ? { studyPlanId } : {}),
    ...(studyPlanTitle ? { studyPlanTitle } : {}),
    ...(researchSummary ? { researchSummary } : {}),
    ...(cleanedQueries.length > 0 ? { searchQueries: cleanedQueries } : {}),
  };
}
