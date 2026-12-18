import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Problem, ProblemsMap } from '../shared/types';
import {
  applyFreeformActionsProposal,
  applyStudyPlanProposal,
  canonicalProblemKey,
  deterministicUuid,
  findExistingProblem,
  FREEFORM_ACTIONS_JSON_SCHEMA,
  normalizeLeetCodeUrl,
  STUDY_PLAN_JSON_SCHEMA,
} from './planApplier';
import { LocalStore } from './store';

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
      canonicalProblemKey({ leetcodeNumber: null, url: '  ', title: '  Two Sum  ' }),
    ).toBe('problem:title:two sum');
  });

  it('findExistingProblem matches by number, normalized URL, then case-insensitive title', () => {
    const p1: Problem = {
      id: '11111111-1111-4111-8111-111111111111',
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      topics: [],
      companies: [],
      solved: true,
      revise: false,
      notes: '',
      updatedAt: '',
    };
    const p2: Problem = {
      id: '22222222-2222-4222-8222-222222222222',
      title: 'LRU Cache',
      url: 'https://leetcode.com/problems/lru-cache/',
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

  it('exports OpenAI/Codex strict JSON schemas (additionalProperties: false, all properties required)', () => {
    const assertStrictSchema = (node: unknown, pathLabel = 'root'): void => {
      if (!node || typeof node !== 'object') return;
      const schema = node as Record<string, unknown>;
      if (schema.type === 'object') {
        expect(schema.additionalProperties, `${pathLabel}.additionalProperties`).toBe(false);
        const props = (schema.properties ?? {}) as Record<string, unknown>;
        const propKeys = Object.keys(props);
        expect(schema.required, `${pathLabel}.required`).toEqual(expect.arrayContaining(propKeys));
        expect((schema.required as unknown[]).length, `${pathLabel}.required.length`).toBe(propKeys.length);
        for (const [k, v] of Object.entries(props)) {
          assertStrictSchema(v, `${pathLabel}.${k}`);
        }
      }
      if (schema.items) assertStrictSchema(schema.items, `${pathLabel}[]`);
      if (Array.isArray(schema.anyOf)) {
        schema.anyOf.forEach((branch, i) => assertStrictSchema(branch, `${pathLabel}.anyOf[${i}]`));
      }
    };

    assertStrictSchema(STUDY_PLAN_JSON_SCHEMA, 'STUDY_PLAN_JSON_SCHEMA');
    assertStrictSchema(FREEFORM_ACTIONS_JSON_SCHEMA, 'FREEFORM_ACTIONS_JSON_SCHEMA');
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

  it('creates new problems with deterministic UUIDs, empty notes, no forced targetCompany, and creates plan', async () => {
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
            notes: 'Should be ignored',
          },
          {
            title: 'Header Parser',
            url: 'https://example.com/header-parser/',
            difficulty: 'Medium',
            topics: ['String'],
            companies: [],
          },
        ],
        otherItems: [{ title: 'API integration practice', category: 'Practical' }],
      },
      undefined,
      ['Stripe SWE interview'],
    );

    const lruId = deterministicUuid('problem:lc:146');
    const customId = deterministicUuid('problem:url:https://example.com/header-parser');
    expect(res.createdProblemIds).toEqual([lruId, customId]);
    expect(res.reusedProblemIds).toEqual([]);

    const problems = await store.getProblems();
    expect(problems[lruId]).toMatchObject({
      id: lruId,
      solved: false,
      revise: false,
      notes: '',
      companies: ['Meta'],
    });
    expect(problems[customId].companies).toEqual([]);

    const plan = await store.getStudyPlan(res.studyPlanId!);
    expect(plan).toMatchObject({
      title: 'Stripe Sprint',
      targetCompany: 'Stripe',
      dueDate: '2027-05-15',
      problemIds: [lruId, customId],
      researchSummary: 'Researched Stripe rounds.',
      searchQueries: ['Stripe SWE interview'],
    });
    expect(plan.otherItems[0]).toMatchObject({ title: 'API integration practice', done: false });
  });

  it('reuses existing problems by number/URL/title without overwriting solved/revise/notes or stamping targetCompany', async () => {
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
      title: 'Legacy LRU',
      url: 'https://leetcode.com/problems/lru-cache/',
      topics: ['Design'],
      companies: ['Amazon'],
      solved: false,
      revise: true,
      notes: 'Review pointers',
    });
    const byTitle = await store.createProblem({
      title: 'Word Ladder',
      url: 'https://example.com/custom-word-ladder',
      topics: ['BFS'],
      companies: ['Uber'],
      solved: true,
      notes: 'Bidirectional BFS',
    });

    const res = await applyStudyPlanProposal(store, {
      title: 'Google Prep',
      targetCompany: 'Google',
      why: 'Classics',
      problems: [
        {
          leetcodeNumber: 1,
          title: 'Two Sum Renamed',
          url: 'https://leetcode.com/problems/two-sum/',
          topics: ['Hash Table', 'Array'],
          companies: ['Apple'],
          notes: 'IGNORE',
        },
        {
          title: 'LRU Cache',
          url: 'HTTPS://leetcode.com/problems/lru-cache?tab=1',
          topics: ['Linked List'],
        },
        {
          title: '  word ladder ',
          url: 'https://leetcode.com/problems/word-ladder/',
          topics: ['Graph'],
          companies: ['Google'],
        },
        {
          leetcodeNumber: 200,
          title: 'Number of Islands',
          url: 'https://leetcode.com/problems/number-of-islands/',
          difficulty: 'Medium',
          topics: ['BFS'],
        },
      ],
      otherItems: [],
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

  it('deduplicates duplicates within one proposal, handles fallbackDueDate, and rejects empty title', async () => {
    const res = await applyStudyPlanProposal(
      store,
      {
        title: 'Dedup Plan',
        why: 'Test',
        dueDate: null,
        problems: [
          { leetcodeNumber: 200, title: 'Number of Islands', url: 'https://leetcode.com/problems/number-of-islands/' },
          { leetcodeNumber: 200, title: 'Number of Islands', url: 'https://leetcode.com/problems/number-of-islands/' },
        ],
        otherItems: [],
      },
      '2027-09-01',
    );
    const plan = await store.getStudyPlan(res.studyPlanId!);
    expect(plan.problemIds).toEqual([deterministicUuid('problem:lc:200')]);
    expect(plan.dueDate).toBe('2027-09-01');

    await expect(
      applyStudyPlanProposal(store, { title: '   ', why: '', problems: [], otherItems: [] }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('excludes already-solved problems when onlyUnsolved is true', async () => {
    const solved = await store.createProblem({
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      solved: true,
    });
    const unsolved = await store.createProblem({
      leetcodeNumber: 146,
      title: 'LRU Cache',
      url: 'https://leetcode.com/problems/lru-cache/',
      solved: false,
    });

    const res = await applyStudyPlanProposal(
      store,
      {
        title: 'Unsolved Only',
        why: 'Fresh practice',
        problems: [
          { leetcodeNumber: 1, title: 'Two Sum', url: 'https://leetcode.com/problems/two-sum/' },
          { leetcodeNumber: 146, title: 'LRU Cache', url: 'https://leetcode.com/problems/lru-cache/' },
          { leetcodeNumber: 200, title: 'Number of Islands', url: 'https://leetcode.com/problems/number-of-islands/' },
        ],
        otherItems: [],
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

  it('protects edited problems on deterministic UUID collision and handles freeform actions safely', async () => {
    const detId = deterministicUuid('problem:lc:146');
    await store.createProblem({
      id: detId,
      leetcodeNumber: 146,
      title: 'LRU Cache',
      url: 'https://leetcode.com/problems/lru-cache/',
      difficulty: 'Medium',
      solved: true,
      notes: 'Original O(1) note',
    });
    await store.updateProblem(detId, {
      leetcodeNumber: null,
      title: 'Custom Cache',
      url: 'https://example.com/custom-cache',
    });

    const planRes = await applyStudyPlanProposal(store, {
      title: 'Collision Guard',
      why: 'Preserve user edits',
      problems: [
        { leetcodeNumber: 146, title: 'LRU Cache', url: 'https://leetcode.com/problems/lru-cache/' },
      ],
      otherItems: [],
    });
    expect(planRes.reusedProblemIds).toEqual([detId]);
    expect(planRes.createdProblemIds).toEqual([]);

    const freeRes = await applyFreeformActionsProposal(
      store,
      {
        summary: 'Enriched cache & added Merge Intervals',
        addProblems: [
          { leetcodeNumber: 56, title: 'Merge Intervals', url: 'https://leetcode.com/problems/merge-intervals/', difficulty: 'Medium' },
        ],
        updateProblems: [
          {
            leetcodeNumber: 146,
            difficulty: null,
            addTopics: ['Hash Table'],
            addCompanies: ['Google'],
            revise: true,
            appendNotes: 'Revisit edge cases',
          },
        ],
      },
      ['interval problems'],
    );

    expect(freeRes.createdProblemIds).toEqual([deterministicUuid('problem:lc:56')]);
    expect(freeRes.updatedProblemIds).toEqual([detId]);
    expect(freeRes.searchQueries).toEqual(['interval problems']);

    const problems = await store.getProblems();
    expect(problems[detId]).toMatchObject({
      solved: true,
      revise: true,
      difficulty: 'Medium',
    });
    expect(problems[detId].notes).toBe('Original O(1) note\nRevisit edge cases');
  });

  it('handles explicit null values across all nullable schema fields cleanly', async () => {
    const existing = await store.createProblem({
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
      topics: ['Array'],
      companies: ['Google'],
      solved: true,
      revise: false,
      notes: 'Keep me',
    });

    const planRes = await applyStudyPlanProposal(store, {
      title: 'Nullable Plan',
      targetCompany: null,
      why: 'Test nulls',
      researchSummary: null,
      dueDate: null,
      problems: [
        {
          leetcodeNumber: 217,
          title: 'Contains Duplicate',
          url: 'https://leetcode.com/problems/contains-duplicate/',
          difficulty: null,
          topics: null,
          companies: null,
        },
      ],
      otherItems: [{ title: 'Mock Interview', url: null, category: null, notes: null }],
    });
    const plan = await store.getStudyPlan(planRes.studyPlanId!);
    expect(plan.targetCompany).toBe('');
    expect(plan.dueDate).toBeNull();
    expect(plan.otherItems[0]).toMatchObject({ title: 'Mock Interview', done: false });

    const freeRes = await applyFreeformActionsProposal(store, {
      summary: 'No-op null update',
      researchSummary: null,
      addProblems: null,
      updateProblems: [
        {
          leetcodeNumber: 1,
          title: null,
          url: null,
          difficulty: null,
          addTopics: null,
          addCompanies: null,
          solved: null,
          revise: null,
          appendNotes: null,
        },
      ],
      createStudyPlan: null,
    });
    expect(freeRes.updatedProblemIds).toEqual([]);
    const probs = await store.getProblems();
    expect(probs[existing.id]).toMatchObject({
      solved: true,
      revise: false,
      notes: 'Keep me',
    });
  });
});
