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
  trimOrUndefined,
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
  candidate: {
    leetcodeNumber?: number | null;
    url?: string | null;
    title?: string | null;
  },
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
  additionalProperties: false,
  required: ['leetcodeNumber', 'title', 'url', 'difficulty', 'topics', 'companies'],
  properties: {
    leetcodeNumber: { type: ['integer', 'null'] },
    title: { type: 'string' },
    url: { type: 'string' },
    difficulty: { type: ['string', 'null'], enum: ['Easy', 'Medium', 'Hard', null] },
    topics: { type: ['array', 'null'], items: { type: 'string' } },
    companies: { type: ['array', 'null'], items: { type: 'string' } },
  },
};

export const STUDY_PLAN_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'title',
    'targetCompany',
    'why',
    'researchSummary',
    'dueDate',
    'problems',
    'otherItems',
  ],
  properties: {
    title: { type: 'string' },
    targetCompany: { type: ['string', 'null'] },
    why: { type: 'string' },
    researchSummary: { type: 'string' },
    dueDate: { type: ['string', 'null'] },
    problems: { type: 'array', items: PROPOSED_PROBLEM_SCHEMA },
    otherItems: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'url', 'category', 'notes'],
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
  additionalProperties: false,
  required: [
    'summary',
    'researchSummary',
    'addProblems',
    'updateProblems',
    'createStudyPlan',
  ],
  properties: {
    summary: { type: 'string' },
    researchSummary: { type: 'string' },
    addProblems: { type: ['array', 'null'], items: PROPOSED_PROBLEM_SCHEMA },
    updateProblems: {
      type: ['array', 'null'],
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'leetcodeNumber',
          'title',
          'url',
          'difficulty',
          'addTopics',
          'addCompanies',
          'solved',
          'revise',
          'appendNotes',
        ],
        properties: {
          leetcodeNumber: { type: ['integer', 'null'] },
          title: { type: ['string', 'null'] },
          url: { type: ['string', 'null'] },
          difficulty: { type: ['string', 'null'], enum: ['Easy', 'Medium', 'Hard', null] },
          addTopics: { type: ['array', 'null'], items: { type: 'string' } },
          addCompanies: { type: ['array', 'null'], items: { type: 'string' } },
          solved: { type: ['boolean', 'null'] },
          revise: { type: ['boolean', 'null'] },
          appendNotes: { type: ['string', 'null'] },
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

function listsEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function addUnique(list: string[], id: string): void {
  if (!list.includes(id)) list.push(id);
}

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
): { id: string | null; skippedSolved: boolean } {
  const title = trimOrUndefined(item?.title);
  const url = trimOrUndefined(item?.url);
  if (!title || !url) return { id: null, skippedSolved: false };

  const lcNum = isValidLeetCodeNumber(item.leetcodeNumber) ? item.leetcodeNumber : undefined;
  const diff = isValidDifficulty(item.difficulty) ? item.difficulty : undefined;
  const topics = Array.isArray(item.topics) ? item.topics : [];
  const companies = Array.isArray(item.companies) ? item.companies : [];

  const candidateId = deterministicUuid(canonicalProblemKey({ leetcodeNumber: lcNum, title, url }));
  const existing =
    findExistingProblem(problems, { leetcodeNumber: lcNum, title, url }) ?? problems[candidateId];

  if (existing) {
    if (onlyUnsolved && existing.solved) {
      return { id: null, skippedSolved: true };
    }
    let changed = false;
    const next: Problem = { ...existing };
    const mergedCompanies = mergeStrings(existing.companies, companies);
    const mergedTopics = mergeStrings(existing.topics, topics);

    if (!listsEqual(existing.companies, mergedCompanies)) {
      next.companies = mergedCompanies;
      changed = true;
    }
    if (!listsEqual(existing.topics, mergedTopics)) {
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
      addUnique(tracking.reusedProblemIds, existing.id);
    }
    if (existing.solved) addUnique(tracking.solvedBeforeProblemIds, existing.id);
    return { id: existing.id, skippedSolved: false };
  }

  const created: Problem = {
    id: candidateId,
    title,
    url,
    topics: mergeStrings(topics),
    companies: mergeStrings(companies),
    solved: false,
    revise: false,
    notes: '',
    updatedAt: now,
  };
  if (lcNum !== undefined) created.leetcodeNumber = lcNum;
  if (diff !== undefined) created.difficulty = diff;
  problems[candidateId] = created;
  addUnique(tracking.createdProblemIds, candidateId);
  return { id: candidateId, skippedSolved: false };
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
  const title = trimOrUndefined(proposal.title);
  if (!title) throw new StoreError(400, 'Study plan proposal title is required');
  if (!Array.isArray(proposal.problems)) {
    throw new StoreError(400, 'Study plan proposal problems must be an array');
  }

  const now = new Date().toISOString();
  const batch = await store.updateProblems((problems) => {
    const tracking: Tracking = {
      createdProblemIds: [],
      reusedProblemIds: [],
      solvedBeforeProblemIds: [],
    };
    const resolvedProblemIds: string[] = [];
    let skippedSolvedCount = 0;

    for (const item of proposal.problems) {
      const res = reconcileProblem(problems, item, tracking, now, onlyUnsolved);
      if (res.skippedSolved) skippedSolvedCount += 1;
      if (res.id) addUnique(resolvedProblemIds, res.id);
    }
    return { ...tracking, resolvedProblemIds, skippedSolvedCount };
  });

  const otherItems: StudyPlanItemInput[] = [];
  if (Array.isArray(proposal.otherItems)) {
    for (const item of proposal.otherItems) {
      const itemTitle = trimOrUndefined(item?.title);
      if (!itemTitle) continue;
      const entry: StudyPlanItemInput = {
        id: deterministicUuid(
          `plan-item:${title.toLowerCase()}:${itemTitle.toLowerCase()}:${otherItems.length}`,
        ),
        title: itemTitle,
        done: false,
      };
      const category = trimOrUndefined(item.category);
      const url = trimOrUndefined(item.url);
      const notes = trimOrUndefined(item.notes);
      if (category) entry.category = category;
      if (url) entry.url = url;
      if (notes) entry.notes = notes;
      otherItems.push(entry);
    }
  }

  const dueDate =
    trimOrUndefined(proposal.dueDate) ?? trimOrUndefined(fallbackDueDate) ?? null;

  const studyPlan = await store.createStudyPlan({
    title,
    targetCompany: trimOrUndefined(proposal.targetCompany) ?? '',
    why: trimOrUndefined(proposal.why) ?? '',
    researchSummary: trimOrUndefined(proposal.researchSummary),
    searchQueries,
    dueDate,
    problemIds: batch.resolvedProblemIds,
    otherItems,
  });

  const problemStats = [
    `${batch.createdProblemIds.length} new`,
    `${batch.reusedProblemIds.length} reused`,
    `${batch.solvedBeforeProblemIds.length} already solved before`,
  ];
  if (batch.skippedSolvedCount > 0) {
    problemStats.push(`filtered out ${batch.skippedSolvedCount} already solved`);
  }
  const otherSuffix =
    otherItems.length > 0 ? ` and ${otherItems.length} non-LeetCode prep items` : '';
  const summary = `Created study plan "${studyPlan.title}" with ${batch.resolvedProblemIds.length} problems (${problemStats.join(', ')})${otherSuffix}.`;

  const result: ApplyProposalResult = {
    summary,
    createdProblemIds: batch.createdProblemIds,
    reusedProblemIds: batch.reusedProblemIds,
    solvedBeforeProblemIds: batch.solvedBeforeProblemIds,
    updatedProblemIds: [],
    studyPlanId: studyPlan.id,
    studyPlanTitle: studyPlan.title,
  };
  if (studyPlan.researchSummary) result.researchSummary = studyPlan.researchSummary;
  if (studyPlan.searchQueries) result.searchQueries = studyPlan.searchQueries;
  return result;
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
  const batch = await store.updateProblems((problems) => {
    const tracking: Tracking = {
      createdProblemIds: [],
      reusedProblemIds: [],
      solvedBeforeProblemIds: [],
    };
    const updatedProblemIds: string[] = [];

    if (Array.isArray(proposal.addProblems)) {
      for (const item of proposal.addProblems) {
        reconcileProblem(problems, item, tracking, now, false);
      }
    }

    if (Array.isArray(proposal.updateProblems)) {
      for (const upd of proposal.updateProblems) {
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
          if (!listsEqual(existing.topics, merged)) {
            next.topics = merged;
            rowChanged = true;
          }
        }
        if (Array.isArray(upd.addCompanies) && upd.addCompanies.length) {
          const merged = mergeStrings(existing.companies, upd.addCompanies);
          if (!listsEqual(existing.companies, merged)) {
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
        const appendedNotes = trimOrUndefined(upd.appendNotes);
        if (appendedNotes) {
          next.notes = existing.notes.trim()
            ? `${existing.notes.trimEnd()}\n${appendedNotes}`
            : appendedNotes;
          rowChanged = true;
        }
        if (rowChanged) {
          next.updatedAt = now;
          problems[existing.id] = next;
          addUnique(updatedProblemIds, existing.id);
        }
      }
    }

    return { ...tracking, updatedProblemIds };
  });

  let studyPlanId: string | undefined;
  let studyPlanTitle: string | undefined;
  let planResearchSummary: string | undefined;

  if (proposal.createStudyPlan && typeof proposal.createStudyPlan === 'object') {
    const planRes = await applyStudyPlanProposal(store, proposal.createStudyPlan, undefined, searchQueries);
    for (const id of planRes.createdProblemIds) addUnique(batch.createdProblemIds, id);
    for (const id of planRes.reusedProblemIds) {
      if (!batch.createdProblemIds.includes(id)) addUnique(batch.reusedProblemIds, id);
    }
    for (const id of planRes.solvedBeforeProblemIds) addUnique(batch.solvedBeforeProblemIds, id);
    studyPlanId = planRes.studyPlanId;
    studyPlanTitle = planRes.studyPlanTitle;
    planResearchSummary = planRes.researchSummary;
  }

  const researchSummary = trimOrUndefined(proposal.researchSummary) ?? planResearchSummary;
  const cleanedQueries = Array.isArray(searchQueries) ? mergeStrings(searchQueries) : [];

  const stats: string[] = [];
  if (batch.createdProblemIds.length) stats.push(`${batch.createdProblemIds.length} new`);
  if (batch.reusedProblemIds.length) stats.push(`${batch.reusedProblemIds.length} reused`);
  if (batch.updatedProblemIds.length) stats.push(`${batch.updatedProblemIds.length} updated`);
  if (studyPlanTitle) stats.push(`created plan "${studyPlanTitle}"`);

  const summary =
    trimOrUndefined(proposal.summary) ??
    (stats.length ? `Applied changes (${stats.join(', ')}).` : 'Completed with no data changes.');

  const result: ApplyProposalResult = {
    summary,
    ...batch,
  };
  if (studyPlanId) result.studyPlanId = studyPlanId;
  if (studyPlanTitle) result.studyPlanTitle = studyPlanTitle;
  if (researchSummary) result.researchSummary = researchSummary;
  if (cleanedQueries.length > 0) result.searchQueries = cleanedQueries;
  return result;
}
