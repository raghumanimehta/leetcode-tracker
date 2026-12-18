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

const UUID_V5_NAMESPACE = Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex');

export function deterministicUuid(key: string): string {
  const bytes = Buffer.from(
    crypto.createHash('sha1').update(UUID_V5_NAMESPACE).update(key, 'utf8').digest().subarray(0, 16),
  );
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = bytes.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export const normalizeLeetCodeUrl = (url: string): string =>
  url.trim().toLowerCase().split('#')[0].split('?')[0].replace(/\/+$/, '');

export function canonicalProblemKey(
  p: Pick<ProposedProblem, 'leetcodeNumber' | 'url' | 'title'>,
): string {
  if (isValidLeetCodeNumber(p.leetcodeNumber)) return `problem:lc:${p.leetcodeNumber}`;
  if (typeof p.url === 'string' && p.url.trim()) return `problem:url:${normalizeLeetCodeUrl(p.url)}`;
  return `problem:title:${p.title.trim().toLowerCase()}`;
}

export function findExistingProblem(
  problems: ProblemsMap,
  candidate: Partial<Pick<ProposedProblem, 'leetcodeNumber' | 'url' | 'title'>>,
): Problem | undefined {
  const list = Object.values(problems);
  if (isValidLeetCodeNumber(candidate.leetcodeNumber)) {
    const match = list.find((p) => p.leetcodeNumber === candidate.leetcodeNumber);
    if (match) return match;
  }
  const url = typeof candidate.url === 'string' ? normalizeLeetCodeUrl(candidate.url) : '';
  if (url) {
    const match = list.find((p) => p.url && normalizeLeetCodeUrl(p.url) === url);
    if (match) return match;
  }
  const title = typeof candidate.title === 'string' ? candidate.title.trim().toLowerCase() : '';
  if (title) {
    return list.find((p) => p.title.trim().toLowerCase() === title);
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
    difficulty: { type: ['string', 'null'], enum: ['Easy', 'Medium', 'Hard', null] },
    topics: { type: 'array', items: { type: 'string' } },
    companies: { type: 'array', items: { type: 'string' } },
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
    otherItems: {
      type: 'array',
      items: {
        type: 'object',
        required: ['title'],
        properties: {
          title: { type: 'string' },
          url: { type: ['string', 'null'] },
          category: { type: ['string', 'null'] },
          notes: { type: ['string', 'null'] },
        },
      },
    },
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
    createStudyPlan: { anyOf: [STUDY_PLAN_JSON_SCHEMA, { type: 'null' }] },
  },
};

function mergeStrings(...lists: ReadonlyArray<readonly string[]>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const raw of list) {
      const t = typeof raw === 'string' ? raw.trim() : '';
      if (!t) continue;
      const k = t.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        out.push(t);
      }
    }
  }
  return out;
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

const pushUnique = (arr: string[], id: string) => {
  if (!arr.includes(id)) arr.push(id);
};

interface Tracking {
  createdProblemIds: string[];
  reusedProblemIds: string[];
  solvedBeforeProblemIds: string[];
}

function reconcileProblem(
  problems: ProblemsMap,
  item: ProposedProblem,
  tracking: Tracking,
  now: string,
  onlyUnsolved: boolean,
): { id: string | null; changed: boolean; skippedSolved: boolean } {
  const title = typeof item?.title === 'string' ? item.title.trim() : '';
  const url = typeof item?.url === 'string' ? item.url.trim() : '';
  if (!title || !url) return { id: null, changed: false, skippedSolved: false };

  const lcNum = isValidLeetCodeNumber(item.leetcodeNumber) ? item.leetcodeNumber : undefined;
  const diff = isValidDifficulty(item.difficulty) ? item.difficulty : undefined;
  const topics = Array.isArray(item.topics) ? item.topics : [];
  const companies = Array.isArray(item.companies) ? item.companies : [];

  const candidateId = deterministicUuid(canonicalProblemKey({ leetcodeNumber: lcNum, title, url }));
  const existing =
    findExistingProblem(problems, { leetcodeNumber: lcNum, title, url }) ?? problems[candidateId];

  if (existing) {
    if (onlyUnsolved && existing.solved) {
      return { id: null, changed: false, skippedSolved: true };
    }
    let changed = false;
    const next: Problem = { ...existing };
    const mergedCompanies = mergeStrings(existing.companies, companies);
    const mergedTopics = mergeStrings(existing.topics, topics);

    if (!sameList(existing.companies, mergedCompanies)) {
      next.companies = mergedCompanies;
      changed = true;
    }
    if (!sameList(existing.topics, mergedTopics)) {
      next.topics = mergedTopics;
      changed = true;
    }
    if (existing.leetcodeNumber === undefined && lcNum !== undefined) {
      next.leetcodeNumber = lcNum;
      changed = true;
    }
    if (existing.difficulty === undefined && diff !== undefined) {
      next.difficulty = diff;
      changed = true;
    }
    if (changed) {
      next.updatedAt = now;
      problems[existing.id] = next;
    }
    if (!tracking.createdProblemIds.includes(existing.id)) {
      pushUnique(tracking.reusedProblemIds, existing.id);
    }
    if (existing.solved) pushUnique(tracking.solvedBeforeProblemIds, existing.id);
    return { id: existing.id, changed, skippedSolved: false };
  }

  problems[candidateId] = {
    id: candidateId,
    title,
    url,
    topics: mergeStrings(topics),
    companies: mergeStrings(companies),
    solved: false,
    revise: false,
    notes: '',
    updatedAt: now,
    ...(lcNum !== undefined ? { leetcodeNumber: lcNum } : {}),
    ...(diff !== undefined ? { difficulty: diff } : {}),
  };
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
  if (!title) throw new StoreError(400, 'Study plan proposal title is required');
  if (!Array.isArray(proposal.problems)) {
    throw new StoreError(400, 'Study plan proposal problems must be an array');
  }

  const now = new Date().toISOString();
  const batch = await store.applyProblemsBatch((problems) => {
    const tracking: Tracking = {
      createdProblemIds: [],
      reusedProblemIds: [],
      solvedBeforeProblemIds: [],
    };
    const resolvedProblemIds: string[] = [];
    let changed = false;
    let skippedSolvedCount = 0;

    for (const item of proposal.problems) {
      const res = reconcileProblem(problems, item, tracking, now, onlyUnsolved);
      if (res.changed) changed = true;
      if (res.skippedSolved) skippedSolvedCount += 1;
      if (res.id) pushUnique(resolvedProblemIds, res.id);
    }
    return { changed, result: { ...tracking, resolvedProblemIds, skippedSolvedCount } };
  });

  const otherItems: StudyPlanItemInput[] = (
    Array.isArray(proposal.otherItems) ? proposal.otherItems : []
  )
    .filter((i) => typeof i?.title === 'string' && i.title.trim())
    .map((item, idx) => ({
      id: deterministicUuid(`plan-item:${title.toLowerCase()}:${item.title.trim().toLowerCase()}:${idx}`),
      title: item.title.trim(),
      done: false,
      ...(typeof item.category === 'string' && item.category.trim() ? { category: item.category.trim() } : {}),
      ...(typeof item.url === 'string' && item.url.trim() ? { url: item.url.trim() } : {}),
      ...(typeof item.notes === 'string' && item.notes.trim() ? { notes: item.notes.trim() } : {}),
    }));

  const dueDate =
    (typeof proposal.dueDate === 'string' && proposal.dueDate.trim()) ||
    (typeof fallbackDueDate === 'string' && fallbackDueDate.trim()) ||
    null;

  const studyPlan = await store.createStudyPlan({
    title,
    targetCompany: typeof proposal.targetCompany === 'string' ? proposal.targetCompany.trim() : '',
    why: typeof proposal.why === 'string' ? proposal.why.trim() : '',
    researchSummary: proposal.researchSummary,
    searchQueries,
    dueDate,
    problemIds: batch.resolvedProblemIds,
    otherItems,
  });

  const skippedNote =
    batch.skippedSolvedCount > 0 ? `, filtered out ${batch.skippedSolvedCount} already solved` : '';
  const summary = `Created study plan "${studyPlan.title}" with ${batch.resolvedProblemIds.length} problems (${batch.createdProblemIds.length} new, ${batch.reusedProblemIds.length} reused, ${batch.solvedBeforeProblemIds.length} already solved before${skippedNote})${otherItems.length ? ` and ${otherItems.length} non-LeetCode prep items` : ''}.`;

  return {
    summary,
    createdProblemIds: batch.createdProblemIds,
    reusedProblemIds: batch.reusedProblemIds,
    solvedBeforeProblemIds: batch.solvedBeforeProblemIds,
    updatedProblemIds: [],
    studyPlanId: studyPlan.id,
    studyPlanTitle: studyPlan.title,
    ...(studyPlan.researchSummary ? { researchSummary: studyPlan.researchSummary } : {}),
    ...(studyPlan.searchQueries ? { searchQueries: studyPlan.searchQueries } : {}),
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
  const batch = await store.applyProblemsBatch((problems) => {
    const tracking: Tracking = {
      createdProblemIds: [],
      reusedProblemIds: [],
      solvedBeforeProblemIds: [],
    };
    const updatedProblemIds: string[] = [];
    let changed = false;

    for (const item of Array.isArray(proposal.addProblems) ? proposal.addProblems : []) {
      if (reconcileProblem(problems, item, tracking, now, false).changed) changed = true;
    }

    for (const upd of Array.isArray(proposal.updateProblems) ? proposal.updateProblems : []) {
      if (!upd || typeof upd !== 'object') continue;
      const existing = findExistingProblem(problems, {
        leetcodeNumber: isValidLeetCodeNumber(upd.leetcodeNumber) ? upd.leetcodeNumber : undefined,
        title: upd.title,
        url: upd.url,
      });
      if (!existing) continue;

      let rowChanged = false;
      const next: Problem = { ...existing };

      if (Array.isArray(upd.addTopics) && upd.addTopics.length) {
        const merged = mergeStrings(existing.topics, upd.addTopics);
        if (!sameList(existing.topics, merged)) {
          next.topics = merged;
          rowChanged = true;
        }
      }
      if (Array.isArray(upd.addCompanies) && upd.addCompanies.length) {
        const merged = mergeStrings(existing.companies, upd.addCompanies);
        if (!sameList(existing.companies, merged)) {
          next.companies = merged;
          rowChanged = true;
        }
      }
      if (typeof upd.solved === 'boolean' && upd.solved !== existing.solved) {
        next.solved = upd.solved;
        rowChanged = true;
      }
      if (typeof upd.revise === 'boolean' && upd.revise !== existing.revise) {
        next.revise = upd.revise;
        rowChanged = true;
      }
      if (isValidDifficulty(upd.difficulty) && upd.difficulty !== existing.difficulty) {
        next.difficulty = upd.difficulty;
        rowChanged = true;
      }
      if (typeof upd.appendNotes === 'string' && upd.appendNotes.trim()) {
        const add = upd.appendNotes.trim();
        next.notes = existing.notes.trim() ? `${existing.notes.trimEnd()}\n${add}` : add;
        rowChanged = true;
      }
      if (rowChanged) {
        next.updatedAt = now;
        problems[existing.id] = next;
        pushUnique(updatedProblemIds, existing.id);
        changed = true;
      }
    }

    return { changed, result: { ...tracking, updatedProblemIds } };
  });

  let studyPlanId: string | undefined;
  let studyPlanTitle: string | undefined;
  let planResearchSummary: string | undefined;

  if (proposal.createStudyPlan && typeof proposal.createStudyPlan === 'object') {
    const planRes = await applyStudyPlanProposal(store, proposal.createStudyPlan, undefined, searchQueries);
    for (const id of planRes.createdProblemIds) pushUnique(batch.createdProblemIds, id);
    for (const id of planRes.reusedProblemIds) {
      if (!batch.createdProblemIds.includes(id)) pushUnique(batch.reusedProblemIds, id);
    }
    for (const id of planRes.solvedBeforeProblemIds) pushUnique(batch.solvedBeforeProblemIds, id);
    studyPlanId = planRes.studyPlanId;
    studyPlanTitle = planRes.studyPlanTitle;
    planResearchSummary = planRes.researchSummary;
  }

  const researchSummary =
    (typeof proposal.researchSummary === 'string' && proposal.researchSummary.trim()) ||
    planResearchSummary ||
    undefined;
  const cleanedQueries = Array.isArray(searchQueries) ? mergeStrings(searchQueries) : [];

  const stats = [
    batch.createdProblemIds.length && `${batch.createdProblemIds.length} new`,
    batch.reusedProblemIds.length && `${batch.reusedProblemIds.length} reused`,
    batch.updatedProblemIds.length && `${batch.updatedProblemIds.length} updated`,
    studyPlanTitle && `created plan "${studyPlanTitle}"`,
  ].filter(Boolean);

  const summary =
    (typeof proposal.summary === 'string' && proposal.summary.trim()) ||
    (stats.length ? `Applied changes (${stats.join(', ')}).` : 'Completed with no data changes.');

  return {
    summary,
    ...batch,
    ...(studyPlanId ? { studyPlanId } : {}),
    ...(studyPlanTitle ? { studyPlanTitle } : {}),
    ...(researchSummary ? { researchSummary } : {}),
    ...(cleanedQueries.length ? { searchQueries: cleanedQueries } : {}),
  };
}
