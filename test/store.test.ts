import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultDueDate } from '../shared/types';
import { LocalStore, StoreError } from '../server/store';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe('LocalStore', () => {
  let tempDir: string;
  let store: LocalStore;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lc-tracker-test-'));
    store = new LocalStore(tempDir);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('initializes an empty problems map and study-plans folder', async () => {
    const problems = await store.getProblems();
    const plans = await store.listStudyPlans();
    expect(problems).toEqual({});
    expect(plans).toEqual([]);
  });

  it('creates, reads, updates, and deletes problems with required leetcodeNumber and difficulty', async () => {
    const created = await store.createProblem({
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
      topics: ['Array', 'Hash Table', 'Array'],
      companies: ['Google', 'Amazon'],
      revise: true,
      notes: '- Use a hash map for O(n) time.',
    });

    expect(created.id).toMatch(UUID_REGEX);
    expect(created.leetcodeNumber).toBe(1);
    expect(created.difficulty).toBe('Easy');
    expect(created.topics).toEqual(['Array', 'Hash Table']);
    expect(created.solved).toBe(false);
    expect(created.revise).toBe(true);

    const all = await store.getProblems();
    expect(all[created.id]).toEqual(created);

    const updated = await store.updateProblem(created.id, {
      solved: true,
      revise: false,
      notes: 'Updated notes',
    });
    expect(updated.solved).toBe(true);
    expect(updated.revise).toBe(false);
    expect(updated.notes).toBe('Updated notes');

    await store.deleteProblem(created.id);
    const afterDelete = await store.getProblems();
    expect(afterDelete[created.id]).toBeUndefined();
  });

  it('rejects missing leetcodeNumber/difficulty on create and empty dueDate on update', async () => {
    await expect(
      store.createProblem({
        leetcodeNumber: 0,
        title: 'Invalid',
        url: 'https://leetcode.com/problems/invalid/',
        difficulty: 'Easy',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    await expect(
      store.createProblem({
        leetcodeNumber: 1,
        title: 'Invalid',
        url: 'https://leetcode.com/problems/invalid/',
        difficulty: 'Invalid' as 'Easy',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const plan = await store.createStudyPlan({ title: 'Default Due Date Plan' });
    expect(plan.dueDate).toBe(defaultDueDate());

    await expect(
      store.updateStudyPlan(plan.id, { dueDate: '   ' }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('stores each study plan in its own file with agentChecklist and supports updates', async () => {
    const p1 = await store.createProblem({
      leetcodeNumber: 146,
      title: 'LRU Cache',
      url: 'https://leetcode.com/problems/lru-cache/',
      difficulty: 'Medium',
    });
    const p2 = await store.createProblem({
      leetcodeNumber: 200,
      title: 'Number of Islands',
      url: 'https://leetcode.com/problems/number-of-islands/',
      difficulty: 'Medium',
    });

    const plan = await store.createStudyPlan({
      title: 'Google SWE Intern Prep',
      targetCompany: 'Google',
      why: 'Focus on graphs, design, and high-frequency medium problems.',
      dueDate: '2027-01-15',
      problemIds: [p1.id],
      agentChecklist: ['Review distributed caching — https://example.com/caching'],
    });

    expect(plan.id).toMatch(UUID_REGEX);
    expect(plan.agentChecklist).toEqual([
      'Review distributed caching — https://example.com/caching',
    ]);

    const planFile = path.join(tempDir, 'study-plans', `${plan.id}.json`);
    const rawFile = await fs.readFile(planFile, 'utf-8');
    expect(JSON.parse(rawFile).title).toBe('Google SWE Intern Prep');

    const withP2 = await store.updateStudyPlan(plan.id, {
      addProblemId: p2.id,
      why: 'Updated focus: graphs + BFS/DFS',
      dueDate: '2027-01-20',
    });
    expect(withP2.problemIds).toEqual([p1.id, p2.id]);
    expect(withP2.why).toBe('Updated focus: graphs + BFS/DFS');
    expect(withP2.dueDate).toBe('2027-01-20');

    const withoutP1 = await store.updateStudyPlan(plan.id, {
      removeProblemId: p1.id,
    });
    expect(withoutP1.problemIds).toEqual([p2.id]);

    await store.updateProblem(p2.id, { solved: true });
    const problems = await store.getProblems();
    const fetchedPlan = await store.getStudyPlan(plan.id);
    expect(problems[fetchedPlan.problemIds[0]].solved).toBe(true);

    await store.deleteStudyPlan(plan.id);
    await expect(store.getStudyPlan(plan.id)).rejects.toThrow(StoreError);
  });

  it('rejects invalid or unsafe IDs to prevent path traversal', async () => {
    await expect(store.getStudyPlan('../problems')).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(
      store.updateProblem('not-a-uuid', { solved: true }),
    ).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('returns 404 when updating or deleting non-existent UUIDs', async () => {
    const missingId = '00000000-0000-4000-8000-000000000000';
    await expect(
      store.updateProblem(missingId, { solved: true }),
    ).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(store.deleteStudyPlan(missingId)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('cascade-removes deleted problem IDs from study plans and rejects duplicate explicit IDs with 409', async () => {
    const fixedId = '11111111-1111-5111-8111-111111111111';
    const p1 = await store.createProblem({
      id: fixedId,
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
    });
    await expect(
      store.createProblem({
        id: fixedId,
        leetcodeNumber: 2,
        title: 'Overwrite Attempt',
        url: 'https://leetcode.com/problems/other/',
        difficulty: 'Medium',
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    const plan = await store.createStudyPlan({
      title: 'Cascade Test Plan',
      problemIds: [p1.id],
    });
    await store.deleteProblem(p1.id);

    const refreshed = await store.getStudyPlan(plan.id);
    expect(refreshed.problemIds).toEqual([]);
  });
});
