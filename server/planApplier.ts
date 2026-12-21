import crypto from 'node:crypto';
import {
  defaultDueDate,
  type ApplyProposalResult,
  type Difficulty,
  type Problem,
  type ProblemsMap,
} from '../shared/types';
import {
  isValidDifficulty,
  isValidLeetCodeNumber,
  LocalStore,
  StoreError,
  trimOrUndefined,
} from './store';

export type TriStateBoolean = 'true' | 'false' | 'unchanged';
export type DifficultyUpdate = Difficulty | 'unchanged';

export interface ProposedProblem {
  leetcodeNumber: number;
  title: string;
  url: string;
  difficulty: Difficulty;
  topics: string[];
  companies: string[];
}

export interface ProposedStudyPlan {
  title: string;
  targetCompany: string;
  why: string;
  researchSummary: string;
  dueDate: string;
  problems: ProposedProblem[];
  agentChecklist: string[];
}

export interface ProposedProblemUpdate {
  leetcodeNumber: number;
  title: string;
  url: string;
  difficulty: DifficultyUpdate;
  addTopics: string[];
  addCompanies: string[];
  solved: TriStateBoolean;
  revise: TriStateBoolean;
  appendNotes: string;
}

export interface ProposedFreeformActions {
  summary: string;
  researchSummary: string;
  addProblems: ProposedProblem[];
  updateProblems: ProposedProblemUpdate[];
}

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
    leetcodeNumber?: number;
    url?: string;
    title?: string;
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
    leetcodeNumber: { type: 'integer' },
    title: { type: 'string' },
    url: { type: 'string' },
    difficulty: { type: 'string', enum: ['Easy', 'Medium', 'Hard'] },
    topics: { type: 'array', items: { type: 'string' } },
    companies: { type: 'array', items: { type: 'string' } },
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
    'agentChecklist',
  ],
  properties: {
    title: { type: 'string' },
    targetCompany: { type: 'string' },
    why: { type: 'string' },
    researchSummary: { type: 'string' },
    dueDate: { type: 'string' },
    problems: { type: 'array', items: PROPOSED_PROBLEM_SCHEMA },
    agentChecklist: { type: 'array', items: { type: 'string' } },
  },
};

export const FREEFORM_ACTIONS_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'researchSummary', 'addProblems', 'updateProblems'],
  properties: {
    summary: { type: 'string' },
    researchSummary: { type: 'string' },
    addProblems: { type: 'array', items: PROPOSED_PROBLEM_SCHEMA },
    updateProblems: {
      type: 'array',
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
          leetcodeNumber: { type: 'integer' },
          title: { type: 'string' },
          url: { type: 'string' },
          difficulty: { type: 'string', enum: ['Easy', 'Medium', 'Hard', 'unchanged'] },
          addTopics: { type: 'array', items: { type: 'string' } },
          addCompanies: { type: 'array', items: { type: 'string' } },
          solved: { type: 'string', enum: ['true', 'false', 'unchanged'] },
          revise: { type: 'string', enum: ['true', 'false', 'unchanged'] },
          appendNotes: { type: 'string' },
        },
      },
    },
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
): { id?: string; skippedSolved: boolean } {
  const title = trimOrUndefined(item?.title);
  const url = trimOrUndefined(item?.url);
  if (!title || !url || !isValidLeetCodeNumber(item.leetcodeNumber) || !isValidDifficulty(item.difficulty)) {
    return { skippedSolved: false };
  }

  const topics = Array.isArray(item.topics) ? item.topics : [];
  const companies = Array.isArray(item.companies) ? item.companies : [];

  const candidateId = deterministicUuid(
    canonicalProblemKey({ leetcodeNumber: item.leetcodeNumber, title, url }),
  );
  const existing =
    findExistingProblem(problems, { leetcodeNumber: item.leetcodeNumber, title, url }) ??
    problems[candidateId];

  if (existing) {
    if (onlyUnsolved && existing.solved) {
      return { skippedSolved: true };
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
    leetcodeNumber: item.leetcodeNumber,
    title,
    url,
    difficulty: item.difficulty,
    topics: mergeStrings(topics),
    companies: mergeStrings(companies),
    solved: false,
    revise: false,
    notes: '',
    updatedAt: now,
  };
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

  const agentChecklist = Array.isArray(proposal.agentChecklist)
    ? mergeStrings(proposal.agentChecklist)
    : [];
  const dueDate =
    trimOrUndefined(proposal.dueDate) ?? trimOrUndefined(fallbackDueDate) ?? defaultDueDate();

  const studyPlan = await store.createStudyPlan({
    title,
    targetCompany: trimOrUndefined(proposal.targetCompany) ?? '',
    why: trimOrUndefined(proposal.why) ?? '',
    researchSummary: trimOrUndefined(proposal.researchSummary),
    searchQueries,
    dueDate,
    problemIds: batch.resolvedProblemIds,
    agentChecklist,
  });

  const problemStats = [
    `${batch.createdProblemIds.length} new`,
    `${batch.reusedProblemIds.length} reused`,
    `${batch.solvedBeforeProblemIds.length} already solved before`,
  ];
  if (batch.skippedSolvedCount > 0) {
    problemStats.push(`filtered out ${batch.skippedSolvedCount} already solved`);
  }
  const checklistSuffix =
    agentChecklist.length > 0 ? ` and ${agentChecklist.length} checklist items` : '';
  const summary = `Created study plan "${studyPlan.title}" with ${batch.resolvedProblemIds.length} problems (${problemStats.join(', ')})${checklistSuffix}.`;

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
        if (upd.solved === 'true' || upd.solved === 'false') {
          const nextSolved = upd.solved === 'true';
          if (nextSolved !== existing.solved) {
            next.solved = nextSolved;
            rowChanged = true;
          }
        }
        if (upd.revise === 'true' || upd.revise === 'false') {
          const nextRevise = upd.revise === 'true';
          if (nextRevise !== existing.revise) {
            next.revise = nextRevise;
            rowChanged = true;
          }
        }
        if (
          upd.difficulty !== 'unchanged' &&
          isValidDifficulty(upd.difficulty) &&
          upd.difficulty !== existing.difficulty
        ) {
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

  const researchSummary = trimOrUndefined(proposal.researchSummary);
  const cleanedQueries = Array.isArray(searchQueries) ? mergeStrings(searchQueries) : [];

  const stats: string[] = [];
  if (batch.createdProblemIds.length) stats.push(`${batch.createdProblemIds.length} new`);
  if (batch.reusedProblemIds.length) stats.push(`${batch.reusedProblemIds.length} reused`);
  if (batch.updatedProblemIds.length) stats.push(`${batch.updatedProblemIds.length} updated`);

  const summary =
    trimOrUndefined(proposal.summary) ??
    (stats.length ? `Applied changes (${stats.join(', ')}).` : 'Completed with no data changes.');

  const result: ApplyProposalResult = {
    summary,
    ...batch,
  };
  if (researchSummary) result.researchSummary = researchSummary;
  if (cleanedQueries.length > 0) result.searchQueries = cleanedQueries;
  return result;
}
