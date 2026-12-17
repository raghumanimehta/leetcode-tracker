import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Problem, ProblemsMap, StudyPlan } from '../shared/types';
import { localApiPlugin } from './apiPlugin';
import {
  FREEFORM_ACTIONS_JSON_SCHEMA,
  STUDY_PLAN_JSON_SCHEMA,
  applyFreeformActionsProposal,
  applyStudyPlanProposal,
  canonicalProblemKey,
  deterministicUuid,
  findExistingProblem,
  normalizeLeetCodeUrl,
} from './planApplier';
import { LocalStore, StoreError } from './store';

const UUID_V5_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ANY_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface TestResponse {
  status: number;
  body: unknown;
}

function dispatch(
  server: ViteDevServer,
  method: string,
  url: string,
  payload?: unknown,
): Promise<TestResponse> {
  return new Promise((resolve, reject) => {
    const bodyChunks =
      payload === undefined
        ? []
        : [typeof payload === 'string' ? payload : JSON.stringify(payload)];
    const req = Readable.from(bodyChunks) as IncomingMessage;
    req.method = method;
    req.url = url;
    req.headers = { 'content-type': 'application/json' };

    const chunks: string[] = [];
    const headers: Record<string, string> = {};
    const emitter = new EventEmitter();
    const mockRes = {
      statusCode: 200,
      writableEnded: false,
      setHeader(name: string, value: string | number | readonly string[]) {
        headers[name.toLowerCase()] = Array.isArray(value)
          ? value.join(', ')
          : String(value);
      },
      flushHeaders: () => undefined,
      write(chunk: string | Buffer) {
        chunks.push(String(chunk));
        return true;
      },
      on(event: string, listener: (...args: unknown[]) => void) {
        emitter.on(event, listener);
        return mockRes;
      },
      end(chunk?: string) {
        if (chunk) chunks.push(String(chunk));
        mockRes.writableEnded = true;
        const raw = chunks.join('');
        let parsed: unknown = null;
        if (raw && headers['content-type']?.includes('application/json')) {
          parsed = JSON.parse(raw);
        }
        resolve({
          status: mockRes.statusCode,
          body: parsed,
        });
      },
    };
    const res = mockRes as unknown as ServerResponse;

    server.middlewares(req, res, (err?: unknown) => {
      if (err) reject(err);
    });
  });
}

describe('planApplier pure helpers and schemas', () => {
  it('deterministicUuid returns valid deterministic lowercase UUID v5 values', () => {
    const u1 = deterministicUuid('problem:lc:1');
    const u1Again = deterministicUuid('problem:lc:1');
    const u2 = deterministicUuid('problem:lc:2');
    const uUrl = deterministicUuid(
      'problem:url:https://leetcode.com/problems/two-sum',
    );

    expect(u1).toMatch(UUID_V5_REGEX);
    expect(u2).toMatch(UUID_V5_REGEX);
    expect(uUrl).toMatch(UUID_V5_REGEX);
    expect(u1).toBe(u1Again);
    expect(u1).not.toBe(u2);
    expect(u1).not.toBe(uUrl);
  });

  it('normalizeLeetCodeUrl trims, lowercases, and strips query, hash, and trailing slashes', () => {
    expect(
      normalizeLeetCodeUrl(
        '  HTTPS://LeetCode.com/Problems/Two-Sum///?envType=company&envId=google#description  ',
      ),
    ).toBe('https://leetcode.com/problems/two-sum');

    expect(
      normalizeLeetCodeUrl('https://leetcode.com/problems/lru-cache/'),
    ).toBe('https://leetcode.com/problems/lru-cache');

    expect(
      normalizeLeetCodeUrl('https://leetcode.com/problems/word-ladder#hints'),
    ).toBe('https://leetcode.com/problems/word-ladder');

    expect(normalizeLeetCodeUrl('   ')).toBe('');
  });

  it('canonicalProblemKey prefers positive integer leetcodeNumber, then normalized url, then trimmed lowercase title', () => {
    expect(
      canonicalProblemKey({
        leetcodeNumber: 146,
        url: 'https://leetcode.com/problems/lru-cache/',
        title: 'LRU Cache',
      }),
    ).toBe('problem:lc:146');

    expect(
      canonicalProblemKey({
        leetcodeNumber: null,
        url: '  HTTPS://LeetCode.com/Problems/Custom-Graph/?ref=abc#top ',
        title: 'Custom Graph',
      }),
    ).toBe('problem:url:https://leetcode.com/problems/custom-graph');

    expect(
      canonicalProblemKey({
        leetcodeNumber: 0,
        url: 'https://leetcode.com/problems/zero-test/',
        title: 'Zero Test',
      }),
    ).toBe('problem:url:https://leetcode.com/problems/zero-test');

    expect(
      canonicalProblemKey({
        leetcodeNumber: -5,
        url: '   ',
        title: '  Design Rate Limiter  ',
      }),
    ).toBe('problem:title:design rate limiter');
  });

  it('findExistingProblem matches by leetcodeNumber, normalized url, or case-insensitive trimmed title', () => {
    const p1: Problem = {
      id: 'id-1',
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
      topics: ['Array'],
      companies: ['Google'],
      solved: true,
      revise: false,
      notes: 'Hash map',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const p2: Problem = {
      id: 'id-2',
      title: 'Design Hit Counter',
      url: 'https://leetcode.com/problems/design-hit-counter/',
      difficulty: 'Medium',
      topics: ['Queue'],
      companies: ['Dropbox'],
      solved: false,
      revise: true,
      notes: '',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const p3: Problem = {
      id: 'id-3',
      title: 'Word Ladder',
      url: '',
      difficulty: 'Hard',
      topics: ['BFS'],
      companies: ['Amazon'],
      solved: true,
      revise: false,
      notes: '',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const map: ProblemsMap = { [p1.id]: p1, [p2.id]: p2, [p3.id]: p3 };

    // 1. Exact leetcodeNumber match even with different title/url
    expect(
      findExistingProblem(map, {
        leetcodeNumber: 1,
        url: 'https://leetcode.com/problems/different-slug/',
        title: 'Different Title',
      }),
    ).toEqual(p1);

    // 2. Normalized URL match (casing, query string, hash, trailing slash)
    expect(
      findExistingProblem(map, {
        leetcodeNumber: null,
        url: ' HTTPS://LeetCode.com/problems/design-hit-counter?tab=solution#top ',
        title: 'Something Else',
      }),
    ).toEqual(p2);

    // 3. Case-insensitive trimmed title match
    expect(
      findExistingProblem(map, {
        leetcodeNumber: null,
        url: 'https://leetcode.com/problems/other-url/',
        title: '  word ladder  ',
      }),
    ).toEqual(p3);

    // 4. No match
    expect(
      findExistingProblem(map, {
        leetcodeNumber: 9999,
        url: 'https://leetcode.com/problems/nonexistent/',
        title: 'Nonexistent Problem',
      }),
    ).toBeUndefined();
  });

  it('exports valid JSON schemas for study plans and freeform actions', () => {
    expect(STUDY_PLAN_JSON_SCHEMA).toMatchObject({
      type: 'object',
    });
    expect(STUDY_PLAN_JSON_SCHEMA.properties).toBeDefined();
    expect(typeof STUDY_PLAN_JSON_SCHEMA.properties).toBe('object');

    expect(FREEFORM_ACTIONS_JSON_SCHEMA).toMatchObject({
      type: 'object',
    });
    expect(FREEFORM_ACTIONS_JSON_SCHEMA.properties).toBeDefined();
    expect(typeof FREEFORM_ACTIONS_JSON_SCHEMA.properties).toBe('object');
  });
});

describe('applyStudyPlanProposal & applyFreeformActionsProposal', () => {
  let tempDir: string;
  let store: LocalStore;
  let server: ViteDevServer;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lc-tracker-applier-'));
    store = new LocalStore(tempDir);
    server = await createServer({
      configFile: false,
      logLevel: 'silent',
      server: { middlewareMode: true },
      plugins: [localApiPlugin(tempDir)],
    });
  });

  afterEach(async () => {
    await server.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  async function seedProblem(input: Record<string, unknown>): Promise<Problem> {
    const res = await dispatch(server, 'POST', '/api/problems', input);
    expect(res.status).toBe(201);
    return res.body as Problem;
  }

  async function readProblems(): Promise<ProblemsMap> {
    const res = await dispatch(server, 'GET', '/api/problems');
    expect(res.status).toBe(200);
    return res.body as ProblemsMap;
  }

  async function readStudyPlan(id: string): Promise<StudyPlan> {
    const res = await dispatch(server, 'GET', `/api/study-plans/${id}`);
    expect(res.status).toBe(200);
    return res.body as StudyPlan;
  }

  it('creates brand-new problems with deterministic UUIDs and creates the study plan', async () => {
    const result = await applyStudyPlanProposal(store, {
      title: 'Stripe Backend Loop',
      targetCompany: 'Stripe',
      why: 'Focus on parsing, graphs, and concurrency',
      dueDate: '2027-05-15',
      problems: [
        {
          leetcodeNumber: 146,
          title: 'LRU Cache',
          url: 'https://leetcode.com/problems/lru-cache/',
          difficulty: 'Medium',
          topics: ['Design', 'Hash Table'],
          companies: ['Meta'],
          notes: 'Use doubly linked list + map',
        },
        {
          title: 'Custom HTTP Header Parser',
          url: 'https://example.com/stripe-header-parser/',
          difficulty: 'Medium',
          topics: ['String'],
          companies: [],
        },
      ],
      otherItems: [
        {
          title: 'Practice Stripe API integration exercise',
          url: 'https://stripe.com/docs',
          category: 'Practical Coding',
          notes: 'Focus on clean error handling',
        },
      ],
    });

    const expectedLruId = deterministicUuid('problem:lc:146');
    const expectedCustomId = deterministicUuid(
      'problem:url:https://example.com/stripe-header-parser',
    );

    expect(result.createdProblemIds).toEqual([expectedLruId, expectedCustomId]);
    expect(result.reusedProblemIds).toEqual([]);
    expect(result.solvedBeforeProblemIds).toEqual([]);
    expect(result.studyPlanId).toBeTruthy();

    const problems = await readProblems();
    expect(problems[expectedLruId]).toMatchObject({
      id: expectedLruId,
      leetcodeNumber: 146,
      title: 'LRU Cache',
      solved: false,
      revise: false,
      notes: '',
    });
    expect(problems[expectedLruId].topics).toEqual(
      expect.arrayContaining(['Design', 'Hash Table']),
    );
    expect(problems[expectedLruId].companies).toEqual(['Meta']);

    expect(problems[expectedCustomId]).toMatchObject({
      id: expectedCustomId,
      title: 'Custom HTTP Header Parser',
      solved: false,
      revise: false,
    });
    expect(problems[expectedCustomId].companies).toEqual([]);

    const plan = await readStudyPlan(result.studyPlanId!);
    expect(plan).toMatchObject({
      id: result.studyPlanId,
      title: 'Stripe Backend Loop',
      targetCompany: 'Stripe',
      why: 'Focus on parsing, graphs, and concurrency',
      dueDate: '2027-05-15',
      problemIds: [expectedLruId, expectedCustomId],
    });
    expect(plan.otherItems).toHaveLength(1);
    expect(plan.otherItems[0]).toMatchObject({
      title: 'Practice Stripe API integration exercise',
      done: false,
    });
    expect(plan.otherItems[0].id).toMatch(ANY_UUID_REGEX);
  });

  it('reuses existing problems matched by leetcodeNumber, normalized URL, or title without overwriting solved, revise, or notes', async () => {
    const byNumber = await seedProblem({
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
      topics: ['Array'],
      companies: ['Meta'],
      solved: true,
      revise: true,
      notes: 'Keep my original Two Sum notes',
    });

    const byUrl = await seedProblem({
      title: 'LRU Cache (Legacy Title)',
      url: 'https://leetcode.com/problems/lru-cache/',
      difficulty: 'Medium',
      topics: ['Design'],
      companies: ['Amazon'],
      solved: false,
      revise: true,
      notes: 'Review pointer updates',
    });

    const byTitle = await seedProblem({
      title: 'Word Ladder',
      url: 'https://example.com/custom-word-ladder-link',
      difficulty: 'Hard',
      topics: ['BFS'],
      companies: ['Uber'],
      solved: true,
      revise: false,
      notes: 'Bidirectional BFS works well',
    });

    const result = await applyStudyPlanProposal(store, {
      title: 'Google Onsite Prep',
      targetCompany: 'Google',
      why: 'Mix of classics and new graph problems',
      dueDate: '2027-06-01',
      problems: [
        {
          leetcodeNumber: 1,
          title: 'Two Sum Updated Name',
          url: 'https://leetcode.com/problems/two-sum/',
          difficulty: 'Easy',
          topics: ['Hash Table', 'Array'],
          companies: ['Apple'],
          notes: 'SHOULD NOT OVERWRITE',
        },
        {
          title: 'LRU Cache',
          url: 'HTTPS://LeetCode.com/Problems/LRU-Cache/?envType=company#desc',
          difficulty: 'Medium',
          topics: ['Linked List'],
          companies: [],
          notes: 'SHOULD NOT OVERWRITE',
        },
        {
          title: '  word ladder  ',
          url: 'https://leetcode.com/problems/word-ladder/',
          difficulty: 'Hard',
          topics: ['Graph'],
          companies: ['Google'],
          notes: 'SHOULD NOT OVERWRITE',
        },
        {
          leetcodeNumber: 200,
          title: 'Number of Islands',
          url: 'https://leetcode.com/problems/number-of-islands/',
          difficulty: 'Medium',
          topics: ['DFS'],
          companies: [],
        },
      ],
      otherItems: [],
    });

    const expectedNewId = deterministicUuid('problem:lc:200');
    expect(result.createdProblemIds).toEqual([expectedNewId]);
    expect(result.reusedProblemIds).toEqual([byNumber.id, byUrl.id, byTitle.id]);
    expect(result.solvedBeforeProblemIds).toEqual([byNumber.id, byTitle.id]);

    const problems = await readProblems();

    // Existing random UUIDs preserved, solved/revise/notes untouched, topics/companies merged
    expect(problems[byNumber.id]).toMatchObject({
      id: byNumber.id,
      solved: true,
      revise: true,
      notes: 'Keep my original Two Sum notes',
    });
    expect(problems[byNumber.id].topics).toEqual(
      expect.arrayContaining(['Array', 'Hash Table']),
    );
    expect(
      problems[byNumber.id].topics.filter((t) => t === 'Array'),
    ).toHaveLength(1);
    expect(problems[byNumber.id].companies).toEqual(
      expect.arrayContaining(['Meta', 'Apple']),
    );
    expect(problems[byNumber.id].companies).not.toContain('Google');

    expect(problems[byUrl.id]).toMatchObject({
      id: byUrl.id,
      solved: false,
      revise: true,
      notes: 'Review pointer updates',
    });
    expect(problems[byUrl.id].topics).toEqual(
      expect.arrayContaining(['Design', 'Linked List']),
    );
    expect(problems[byUrl.id].companies).toEqual(['Amazon']);

    expect(problems[byTitle.id]).toMatchObject({
      id: byTitle.id,
      solved: true,
      revise: false,
      notes: 'Bidirectional BFS works well',
    });
    expect(problems[byTitle.id].topics).toEqual(
      expect.arrayContaining(['BFS', 'Graph']),
    );
    expect(problems[byTitle.id].companies).toEqual(['Uber', 'Google']);

    const plan = await readStudyPlan(result.studyPlanId!);
    expect(plan.problemIds).toEqual([
      byNumber.id,
      byUrl.id,
      byTitle.id,
      expectedNewId,
    ]);
  });

  it('deduplicates duplicate problems within the same proposal', async () => {
    const result = await applyStudyPlanProposal(store, {
      title: 'Dedup Plan',
      targetCompany: 'Meta',
      why: 'Ensure duplicates are collapsed',
      dueDate: null,
      problems: [
        {
          leetcodeNumber: 200,
          title: 'Number of Islands',
          url: 'https://leetcode.com/problems/number-of-islands/',
          difficulty: 'Medium',
          topics: ['DFS'],
          companies: [],
        },
        {
          leetcodeNumber: 200,
          title: 'Number of Islands',
          url: 'https://leetcode.com/problems/number-of-islands/?envType=company',
          difficulty: 'Medium',
          topics: ['BFS'],
          companies: ['Meta'],
        },
      ],
      otherItems: [],
    });

    const expectedId = deterministicUuid('problem:lc:200');
    expect(result.createdProblemIds).toEqual([expectedId]);

    const plan = await readStudyPlan(result.studyPlanId!);
    expect(plan.problemIds).toEqual([expectedId]);
  });

  it('uses fallbackDueDate when proposal.dueDate is null and defaults to null otherwise', async () => {
    const withFallback = await applyStudyPlanProposal(
      store,
      {
        title: 'Fallback Due Date Plan',
        targetCompany: 'Netflix',
        why: 'Test fallback date',
        dueDate: null,
        problems: [],
        otherItems: [],
      },
      '2027-08-20',
    );
    const planWithFallback = await readStudyPlan(withFallback.studyPlanId!);
    expect(planWithFallback.dueDate).toBe('2027-08-20');

    const withoutFallback = await applyStudyPlanProposal(store, {
      title: 'No Due Date Plan',
      targetCompany: 'Netflix',
      why: 'Test null date',
      dueDate: null,
      problems: [],
      otherItems: [],
    });
    const planWithoutFallback = await readStudyPlan(withoutFallback.studyPlanId!);
    expect(planWithoutFallback.dueDate).toBeNull();
  });

  it('throws StoreError with statusCode 400 if proposal.title is empty', async () => {
    try {
      await applyStudyPlanProposal(store, {
        title: '   ',
        targetCompany: 'Google',
        why: 'Invalid empty title',
        dueDate: null,
        problems: [],
        otherItems: [],
      });
      expect.unreachable('Expected applyStudyPlanProposal to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(StoreError);
      expect((err as StoreError).statusCode).toBe(400);
    }
  });

  it('applyFreeformActionsProposal adds new problems, reuses existing ones safely, updates existing problems, and creates study plans', async () => {
    const alreadySolved = await seedProblem({
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
      topics: ['Array'],
      companies: ['Google'],
      solved: true,
      revise: false,
      notes: 'Original solved note',
    });

    const toUpdate = await seedProblem({
      leetcodeNumber: 42,
      title: 'Trapping Rain Water',
      url: 'https://leetcode.com/problems/trapping-rain-water/',
      difficulty: 'Hard',
      topics: ['Two Pointers'],
      companies: ['Amazon'],
      solved: false,
      revise: false,
      notes: 'First pass notes',
    });

    const updateEntry = {
      id: toUpdate.id,
      leetcodeNumber: 42,
      title: 'Trapping Rain Water',
      url: 'https://leetcode.com/problems/trapping-rain-water/',
      addTopics: ['Monotonic Stack', 'Two Pointers'],
      addCompanies: ['Google'],
      solved: true,
      revise: true,
      appendNotes: 'Also mastered O(1) space two-pointer invariant',
    };

    const result = await applyFreeformActionsProposal(store, {
      summary: 'Added Merge Intervals, updated Trapping Rain Water, and created plan',
      addProblems: [
        {
          leetcodeNumber: 1,
          title: 'Two Sum',
          url: 'https://leetcode.com/problems/two-sum/',
          difficulty: 'Easy',
          topics: ['Hash Table'],
          companies: ['Meta'],
          notes: 'Should not wipe original note',
        },
        {
          leetcodeNumber: 56,
          title: 'Merge Intervals',
          url: 'https://leetcode.com/problems/merge-intervals/',
          difficulty: 'Medium',
          topics: ['Sorting', 'Intervals'],
          companies: ['Meta'],
        },
      ],
      updateProblems: [updateEntry],
      createStudyPlan: {
        title: 'Freeform Generated Plan',
        targetCompany: 'Meta',
        why: 'Created from freeform prompt',
        dueDate: '2027-07-01',
        problems: [
          {
            leetcodeNumber: 56,
            title: 'Merge Intervals',
            url: 'https://leetcode.com/problems/merge-intervals/',
            difficulty: 'Medium',
            topics: ['Intervals'],
            companies: ['Meta'],
          },
        ],
        otherItems: [
          {
            title: 'Review interval sweep-line patterns',
            category: 'Patterns',
          },
        ],
      },
    });

    const expectedMergeIntervalsId = deterministicUuid('problem:lc:56');

    expect(result.createdProblemIds).toContain(expectedMergeIntervalsId);
    expect(result.reusedProblemIds).toContain(alreadySolved.id);
    expect(result.solvedBeforeProblemIds).toContain(alreadySolved.id);
    expect(result.updatedProblemIds).toContain(toUpdate.id);
    expect(result.studyPlanId).toBeTruthy();

    const problems = await readProblems();

    // Existing problem in addProblems was not overwritten
    expect(problems[alreadySolved.id]).toMatchObject({
      solved: true,
      notes: 'Original solved note',
    });

    // Updated problem has merged topics/companies, updated flags, and appended notes
    expect(problems[toUpdate.id]).toMatchObject({
      solved: true,
      revise: true,
    });
    expect(problems[toUpdate.id].topics).toEqual(
      expect.arrayContaining(['Two Pointers', 'Monotonic Stack']),
    );
    expect(
      problems[toUpdate.id].topics.filter((t) => t === 'Two Pointers'),
    ).toHaveLength(1);
    expect(problems[toUpdate.id].companies).toEqual(
      expect.arrayContaining(['Amazon', 'Google']),
    );
    expect(problems[toUpdate.id].notes).toContain('First pass notes');
    expect(problems[toUpdate.id].notes).toContain(
      'Also mastered O(1) space two-pointer invariant',
    );

    // Brand-new problem exists with deterministic UUID
    expect(problems[expectedMergeIntervalsId]).toMatchObject({
      id: expectedMergeIntervalsId,
      leetcodeNumber: 56,
      title: 'Merge Intervals',
      solved: false,
    });

    // Study plan created
    const plan = await readStudyPlan(result.studyPlanId!);
    expect(plan).toMatchObject({
      title: 'Freeform Generated Plan',
      targetCompany: 'Meta',
      dueDate: '2027-07-01',
    });
    expect(plan.problemIds).toContain(expectedMergeIntervalsId);
    expect(plan.otherItems).toHaveLength(1);
    expect(plan.otherItems[0].done).toBe(false);
  });

  it('deterministically excludes already-solved problems when onlyUnsolved is true', async () => {
    const solvedProb = await seedProblem({
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
      topics: ['Array'],
      companies: ['Google'],
      solved: true,
      revise: false,
      notes: 'Already solved',
    });

    const unsolvedExisting = await seedProblem({
      leetcodeNumber: 146,
      title: 'LRU Cache',
      url: 'https://leetcode.com/problems/lru-cache/',
      difficulty: 'Medium',
      topics: ['Design'],
      companies: ['Google'],
      solved: false,
      revise: true,
      notes: 'Still unsolved',
    });

    const result = await applyStudyPlanProposal(
      store,
      {
        title: 'Fresh Unsolved Sprint',
        targetCompany: 'Google',
        why: 'Only brand-new and unsolved practice',
        researchSummary: 'Excluded solved problems and picked fresh medium questions.',
        dueDate: '2027-08-01',
        problems: [
          {
            leetcodeNumber: 1,
            title: 'Two Sum',
            url: 'https://leetcode.com/problems/two-sum/',
            difficulty: 'Easy',
            topics: ['Array'],
          },
          {
            leetcodeNumber: 146,
            title: 'LRU Cache',
            url: 'https://leetcode.com/problems/lru-cache/',
            difficulty: 'Medium',
            topics: ['Design'],
          },
          {
            leetcodeNumber: 200,
            title: 'Number of Islands',
            url: 'https://leetcode.com/problems/number-of-islands/',
            difficulty: 'Medium',
            topics: ['BFS', 'DFS'],
          },
        ],
        otherItems: [],
      },
      undefined,
      ['Google SWE fresh LeetCode questions'],
      true,
    );

    const plan = await readStudyPlan(result.studyPlanId!);
    expect(plan.problemIds).not.toContain(solvedProb.id);
    expect(plan.problemIds).toContain(unsolvedExisting.id);
    expect(plan.problemIds).toContain(deterministicUuid('problem:lc:200'));
    expect(plan.problemIds).toHaveLength(2);
    expect(result.solvedBeforeProblemIds).toEqual([]);
    expect(result.summary).toContain('filtered out 1 already solved');
    expect(plan.researchSummary).toContain('Excluded solved problems');
    expect(plan.searchQueries).toEqual(['Google SWE fresh LeetCode questions']);
  });

  it('preserves solved/notes on deterministic UUID collision after user edits and ignores difficulty:null on freeform update', async () => {
    const detId = deterministicUuid('problem:lc:146');
    await store.createProblem({
      id: detId,
      leetcodeNumber: 146,
      title: 'LRU Cache',
      url: 'https://leetcode.com/problems/lru-cache/',
      difficulty: 'Medium',
      solved: true,
      notes: 'My custom O(1) notes',
    });
    // User edits title, url, and clears leetcodeNumber — deterministic ID remains detId
    await store.updateProblem(detId, {
      leetcodeNumber: null,
      title: 'My Custom Cache',
      url: 'https://example.com/custom-cache',
    });

    const result = await applyStudyPlanProposal(store, {
      title: 'Collision Guard Test',
      why: 'Verify user edits are not overwritten',
      problems: [
        {
          leetcodeNumber: 146,
          title: 'LRU Cache',
          url: 'https://leetcode.com/problems/lru-cache/',
          difficulty: 'Medium',
          topics: ['Design'],
        },
      ],
      otherItems: [],
    });

    expect(result.reusedProblemIds).toEqual([detId]);
    expect(result.createdProblemIds).toEqual([]);
    const afterPlan = await readProblems();
    expect(afterPlan[detId].solved).toBe(true);
    expect(afterPlan[detId].notes).toBe('My custom O(1) notes');

    // Freeform update with difficulty: null must NOT wipe difficulty
    await applyFreeformActionsProposal(store, {
      summary: 'Update topics only',
      updateProblems: [
        {
          leetcodeNumber: 146,
          difficulty: null,
          addTopics: ['Hash Table'],
        },
      ],
    });
    const afterUpdate = await readProblems();
    expect(afterUpdate[detId].difficulty).toBe('Medium');
    expect(afterUpdate[detId].topics).toContain('Hash Table');
  });
});
