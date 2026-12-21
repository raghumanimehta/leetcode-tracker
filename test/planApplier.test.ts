import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultDueDate, type Problem, type ProblemsMap } from '../shared/types';
import {
  applyFreeformActionsProposal,
  applyStudyPlanProposal,
  canonicalProblemKey,
  deterministicUuid,
  findExistingProblem,
  FREEFORM_ACTIONS_JSON_SCHEMA,
  normalizeLeetCodeUrl,
  STUDY_PLAN_JSON_SCHEMA,
} from '../server/planApplier';
import { LocalStore } from '../server/store';

const UUID_V5_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('planApplier helpers & schemas', () => {
  it('deterministicUuid generates deterministic lowercase UUID v5 strings', () => {
    const a = deterministicUuid('problem:lc:146');
    const b = deterministicUuid('problem:lc:146');
    const c = deterministicUuid('problem:lc:200');
    expect(a).toMatch(UUID_V5_REGEX);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('normalizeLeetCodeUrl trims, lowercases, and strips query, hash, and trailing slashes', () => {
    expect(
      normalizeLeetCodeUrl('  HTTPS://LeetCode.com/Problems/Two-Sum/?env=1#desc///  '),
    ).toBe('https://leetcode.com/problems/two-sum');
    expect(normalizeLeetCodeUrl('   ')).toBe('');
  });

  it('canonicalProblemKey follows leetcodeNumber -> url -> title priority', () => {
    expect(
      canonicalProblemKey({
        leetcodeNumber: 1,
        url: 'https://leetcode.com/problems/two-sum/',
        title: 'Two Sum',
      }),
    ).toBe('problem:lc:1');
    expect(
      canonicalProblemKey({
        leetcodeNumber: 0,
        url: 'https://leetcode.com/problems/two-sum/',
        title: 'Two Sum',
      }),
    ).toBe('problem:url:https://leetcode.com/problems/two-sum');
    expect(
      canonicalProblemKey({ leetcodeNumber: 0, url: '  ', title: '  Two Sum  ' }),
    ).toBe('problem:title:two sum');
  });

  it('findExistingProblem matches by number, normalized URL, then case-insensitive title', () => {
    const p1: Problem = {
      id: '11111111-1111-4111-8111-111111111111',
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
      topics: [],
      companies: [],
      solved: true,
      revise: false,
      notes: '',
      updatedAt: '',
    };
    const p2: Problem = {
      id: '22222222-2222-4222-8222-222222222222',
      leetcodeNumber: 146,
      title: 'LRU Cache',
      url: 'https://leetcode.com/problems/lru-cache/',
      difficulty: 'Medium',
      topics: [],
      companies: [],
      solved: false,
      revise: false,
      notes: '',
      updatedAt: '',
    };
    const map: ProblemsMap = { [p1.id]: p1, [p2.id]: p2 };

    expect(findExistingProblem(map, { leetcodeNumber: 1, title: 'Other', url: 'https://x.com' })).toEqual(p1);
    expect(findExistingProblem(map, { url: 'HTTPS://leetcode.com/problems/lru-cache?tab=1', title: 'X' })).toEqual(p2);
    expect(findExistingProblem(map, { url: 'https://other.com', title: '  lru cache ' })).toEqual(p2);
    expect(findExistingProblem(map, { leetcodeNumber: 999, url: 'https://none.com', title: 'None' })).toBeUndefined();
  });

  it('exports strict zero-null OpenAI/Codex JSON schemas and excludes createStudyPlan from freeform', () => {
    const assertStrictNonNullSchema = (node: unknown, pathLabel = 'root'): void => {
      if (!node || typeof node !== 'object') return;
      const schema = node as Record<string, unknown>;
      expect(schema.type, `${pathLabel}.type`).not.toBe('null');
      if (Array.isArray(schema.type)) {
        expect(schema.type, `${pathLabel}.type`).not.toContain('null');
      }
      if (Array.isArray(schema.enum)) {
        expect(schema.enum, `${pathLabel}.enum`).not.toContain(null);
      }
      if (schema.type === 'object') {
        expect(schema.additionalProperties, `${pathLabel}.additionalProperties`).toBe(false);
        const props = (schema.properties ?? {}) as Record<string, unknown>;
        const propKeys = Object.keys(props);
        expect(schema.required, `${pathLabel}.required`).toEqual(expect.arrayContaining(propKeys));
        expect((schema.required as unknown[]).length, `${pathLabel}.required.length`).toBe(propKeys.length);
        for (const [k, v] of Object.entries(props)) {
          assertStrictNonNullSchema(v, `${pathLabel}.${k}`);
        }
      }
      if (schema.items) assertStrictNonNullSchema(schema.items, `${pathLabel}[]`);
      if (Array.isArray(schema.anyOf)) {
        schema.anyOf.forEach((branch, i) => assertStrictNonNullSchema(branch, `${pathLabel}.anyOf[${i}]`));
      }
    };

    assertStrictNonNullSchema(STUDY_PLAN_JSON_SCHEMA, 'STUDY_PLAN_JSON_SCHEMA');
    assertStrictNonNullSchema(FREEFORM_ACTIONS_JSON_SCHEMA, 'FREEFORM_ACTIONS_JSON_SCHEMA');
    expect(Object.keys(FREEFORM_ACTIONS_JSON_SCHEMA.properties as Record<string, unknown>)).not.toContain(
      'createStudyPlan',
    );
    expect(Object.keys(STUDY_PLAN_JSON_SCHEMA.properties as Record<string, unknown>)).toContain(
      'agentChecklist',
    );
  });
});

describe('applyStudyPlanProposal & applyFreeformActionsProposal', () => {
  let tempDir: string;
  let store: LocalStore;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lc-applier-'));
    store = new LocalStore(tempDir);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('creates new problems with deterministic UUIDs, empty notes, and creates plan with agentChecklist', async () => {
    const res = await applyStudyPlanProposal(
      store,
      {
        title: 'Stripe Sprint',
        targetCompany: 'Stripe',
        why: 'Focus on parsing & design',
        researchSummary: 'Researched Stripe rounds.',
        dueDate: '2027-05-15',
        problems: [
          {
            leetcodeNumber: 146,
            title: 'LRU Cache',
            url: 'https://leetcode.com/problems/lru-cache/',
            difficulty: 'Medium',
            topics: ['Design'],
            companies: ['Meta'],
          },
          {
            leetcodeNumber: 2483,
            title: 'Minimum Penalty for a Shop',
            url: 'https://leetcode.com/problems/minimum-penalty-for-a-shop/',
            difficulty: 'Medium',
            topics: ['String'],
            companies: [],
          },
        ],
        agentChecklist: ['API integration practice — https://stripe.com/docs'],
      },
      undefined,
      ['Stripe SWE interview'],
    );

    const lruId = deterministicUuid('problem:lc:146');
    const penaltyId = deterministicUuid('problem:lc:2483');
    expect(res.createdProblemIds).toEqual([lruId, penaltyId]);
    expect(res.reusedProblemIds).toEqual([]);

    const problems = await store.getProblems();
    expect(problems[lruId]).toMatchObject({
      id: lruId,
      solved: false,
      revise: false,
      notes: '',
      companies: ['Meta'],
    });
    expect(problems[penaltyId].companies).toEqual([]);

    const plan = await store.getStudyPlan(res.studyPlanId!);
    expect(plan).toMatchObject({
      title: 'Stripe Sprint',
      targetCompany: 'Stripe',
      dueDate: '2027-05-15',
      problemIds: [lruId, penaltyId],
      agentChecklist: ['API integration practice — https://stripe.com/docs'],
      researchSummary: 'Researched Stripe rounds.',
      searchQueries: ['Stripe SWE interview'],
    });
  });

  it('reuses existing problems by number/URL/title without overwriting solved/revise/notes', async () => {
    const byNum = await store.createProblem({
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
      topics: ['Array'],
      companies: ['Meta'],
      solved: true,
      revise: true,
      notes: 'Keep original notes',
    });
    const byUrl = await store.createProblem({
      leetcodeNumber: 146,
      title: 'Legacy LRU',
      url: 'https://leetcode.com/problems/lru-cache/',
      difficulty: 'Medium',
      topics: ['Design'],
      companies: ['Amazon'],
      solved: false,
      revise: true,
      notes: 'Review pointers',
    });
    const byTitle = await store.createProblem({
      leetcodeNumber: 127,
      title: 'Word Ladder',
      url: 'https://example.com/custom-word-ladder',
      difficulty: 'Hard',
      topics: ['BFS'],
      companies: ['Uber'],
      solved: true,
      notes: 'Bidirectional BFS',
    });

    const res = await applyStudyPlanProposal(store, {
      title: 'Google Prep',
      targetCompany: 'Google',
      why: 'Classics',
      researchSummary: '',
      dueDate: '',
      problems: [
        {
          leetcodeNumber: 1,
          title: 'Two Sum Renamed',
          url: 'https://leetcode.com/problems/two-sum/',
          difficulty: 'Easy',
          topics: ['Hash Table', 'Array'],
          companies: ['Apple'],
        },
        {
          leetcodeNumber: 9999,
          title: 'LRU Cache',
          url: 'HTTPS://leetcode.com/problems/lru-cache?tab=1',
          difficulty: 'Medium',
          topics: ['Linked List'],
          companies: [],
        },
        {
          leetcodeNumber: 9998,
          title: '  word ladder ',
          url: 'https://leetcode.com/problems/word-ladder/',
          difficulty: 'Hard',
          topics: ['Graph'],
          companies: ['Google'],
        },
        {
          leetcodeNumber: 200,
          title: 'Number of Islands',
          url: 'https://leetcode.com/problems/number-of-islands/',
          difficulty: 'Medium',
          topics: ['BFS'],
          companies: [],
        },
      ],
      agentChecklist: [],
    });

    const newId = deterministicUuid('problem:lc:200');
    expect(res.reusedProblemIds).toEqual([byNum.id, byUrl.id, byTitle.id]);
    expect(res.solvedBeforeProblemIds).toEqual([byNum.id, byTitle.id]);
    expect(res.createdProblemIds).toEqual([newId]);

    const problems = await store.getProblems();
    expect(problems[byNum.id]).toMatchObject({
      solved: true,
      revise: true,
      notes: 'Keep original notes',
      topics: ['Array', 'Hash Table'],
      companies: ['Meta', 'Apple'],
    });
    expect(problems[byUrl.id].companies).toEqual(['Amazon']);
    expect(problems[byTitle.id].companies).toEqual(['Uber', 'Google']);
  });

  it('deduplicates duplicates within one proposal, defaults empty dueDate to +7 days, and rejects empty title', async () => {
    const withFallback = await applyStudyPlanProposal(
      store,
      {
        title: 'Dedup Plan',
        targetCompany: '',
        why: 'Test',
        researchSummary: '',
        dueDate: '',
        problems: [
          {
            leetcodeNumber: 200,
            title: 'Number of Islands',
            url: 'https://leetcode.com/problems/number-of-islands/',
            difficulty: 'Medium',
            topics: [],
            companies: [],
          },
          {
            leetcodeNumber: 200,
            title: 'Number of Islands',
            url: 'https://leetcode.com/problems/number-of-islands/',
            difficulty: 'Medium',
            topics: [],
            companies: [],
          },
        ],
        agentChecklist: [],
      },
      '2027-09-01',
    );
    const planWithFallback = await store.getStudyPlan(withFallback.studyPlanId!);
    expect(planWithFallback.problemIds).toEqual([deterministicUuid('problem:lc:200')]);
    expect(planWithFallback.dueDate).toBe('2027-09-01');

    const withDefault = await applyStudyPlanProposal(store, {
      title: 'Default Date Plan',
      targetCompany: '',
      why: 'Test',
      researchSummary: '',
      dueDate: '',
      problems: [],
      agentChecklist: [],
    });
    const planWithDefault = await store.getStudyPlan(withDefault.studyPlanId!);
    expect(planWithDefault.dueDate).toBe(defaultDueDate());

    await expect(
      applyStudyPlanProposal(store, {
        title: '   ',
        targetCompany: '',
        why: '',
        researchSummary: '',
        dueDate: '',
        problems: [],
        agentChecklist: [],
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('excludes already-solved problems when onlyUnsolved is true', async () => {
    const solved = await store.createProblem({
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
      solved: true,
    });
    const unsolved = await store.createProblem({
      leetcodeNumber: 146,
      title: 'LRU Cache',
      url: 'https://leetcode.com/problems/lru-cache/',
      difficulty: 'Medium',
      solved: false,
    });

    const res = await applyStudyPlanProposal(
      store,
      {
        title: 'Unsolved Only',
        targetCompany: '',
        why: 'Fresh practice',
        researchSummary: '',
        dueDate: '',
        problems: [
          { leetcodeNumber: 1, title: 'Two Sum', url: 'https://leetcode.com/problems/two-sum/', difficulty: 'Easy', topics: [], companies: [] },
          { leetcodeNumber: 146, title: 'LRU Cache', url: 'https://leetcode.com/problems/lru-cache/', difficulty: 'Medium', topics: [], companies: [] },
          { leetcodeNumber: 200, title: 'Number of Islands', url: 'https://leetcode.com/problems/number-of-islands/', difficulty: 'Medium', topics: [], companies: [] },
        ],
        agentChecklist: [],
      },
      undefined,
      undefined,
      true,
    );

    const plan = await store.getStudyPlan(res.studyPlanId!);
    expect(plan.problemIds).toEqual([unsolved.id, deterministicUuid('problem:lc:200')]);
    expect(plan.problemIds).not.toContain(solved.id);
    expect(res.summary).toContain('filtered out 1 already solved');
  });

  it('handles freeform problem additions and tri-state unchanged updates cleanly', async () => {
    const existing = await store.createProblem({
      leetcodeNumber: 146,
      title: 'LRU Cache',
      url: 'https://leetcode.com/problems/lru-cache/',
      difficulty: 'Medium',
      topics: ['Design'],
      companies: ['Amazon'],
      solved: true,
      revise: false,
      notes: 'Original O(1) note',
    });

    const freeRes = await applyFreeformActionsProposal(
      store,
      {
        summary: 'Enriched cache & added Merge Intervals',
        researchSummary: 'Quick update.',
        addProblems: [
          {
            leetcodeNumber: 56,
            title: 'Merge Intervals',
            url: 'https://leetcode.com/problems/merge-intervals/',
            difficulty: 'Medium',
            topics: ['Sorting'],
            companies: ['Google'],
          },
        ],
        updateProblems: [
          {
            leetcodeNumber: 146,
            title: '',
            url: '',
            difficulty: 'unchanged',
            addTopics: ['Hash Table'],
            addCompanies: ['Google'],
            solved: 'unchanged',
            revise: 'true',
            appendNotes: 'Revisit edge cases',
          },
        ],
      },
      ['interval problems'],
    );

    expect(freeRes.createdProblemIds).toEqual([deterministicUuid('problem:lc:56')]);
    expect(freeRes.updatedProblemIds).toEqual([existing.id]);
    expect(freeRes.searchQueries).toEqual(['interval problems']);

    const problems = await store.getProblems();
    expect(problems[existing.id]).toMatchObject({
      solved: true,
      revise: true,
      difficulty: 'Medium',
      topics: ['Design', 'Hash Table'],
      companies: ['Amazon', 'Google'],
      notes: 'Original O(1) note\nRevisit edge cases',
    });

    const noopRes = await applyFreeformActionsProposal(store, {
      summary: 'No-op unchanged update',
      researchSummary: '',
      addProblems: [],
      updateProblems: [
        {
          leetcodeNumber: 146,
          title: '',
          url: '',
          difficulty: 'unchanged',
          addTopics: [],
          addCompanies: [],
          solved: 'unchanged',
          revise: 'unchanged',
          appendNotes: '',
        },
      ],
    });
    expect(noopRes.updatedProblemIds).toEqual([]);
  });
});
