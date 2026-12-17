import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Problem, ProblemsMap, StudyPlan } from '../shared/types';
import { localApiPlugin } from './apiPlugin';
import { CliRunner } from './cliRunner';
import { deterministicUuid } from './planApplier';
import { LocalStore } from './store';

interface TestResponse {
  status: number;
  headers: Record<string, string>;
  rawBody: string;
  body: unknown;
}

type AnySseEvent = Record<string, unknown> & { type: string };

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
          headers,
          rawBody: raw,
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

function parseSseEvents(raw: string): AnySseEvent[] {
  return raw
    .split('\n\n')
    .map((frame) => frame.trim())
    .filter((frame) => frame.startsWith('data:'))
    .map((frame) => JSON.parse(frame.slice(5).trim()) as AnySseEvent);
}

async function findStudyPlanFile(
  dir: string,
  planId: string,
): Promise<string | null> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await findStudyPlanFile(fullPath, planId);
      if (nested) return nested;
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.json') &&
      entry.name !== 'problems.json'
    ) {
      try {
        const parsed = JSON.parse(await fs.readFile(fullPath, 'utf8')) as {
          id?: string;
        };
        if (parsed.id === planId) {
          return fullPath;
        }
      } catch {
        // Ignore non-matching/corrupt JSON while searching
      }
    }
  }
  return null;
}

describe('localApiPlugin HTTP routes', () => {
  let tempDir: string;
  let server: ViteDevServer;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lc-tracker-api-'));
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

  it('handles full CRUD for /api/problems and /api/study-plans', async () => {
    // 1. Create problem
    const createdProb = await dispatch(server, 'POST', '/api/problems', {
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
      companies: ['Google'],
    });
    expect(createdProb.status).toBe(201);
    const problemId = (createdProb.body as { id: string }).id;

    // 2. Read problems
    const listProbs = await dispatch(server, 'GET', '/api/problems');
    expect(listProbs.status).toBe(200);
    expect(
      (listProbs.body as Record<string, { title: string }>)[problemId].title,
    ).toBe('Two Sum');

    // 3. Create study plan referencing the problem
    const createdPlan = await dispatch(server, 'POST', '/api/study-plans', {
      title: 'Google Prep',
      targetCompany: 'Google',
      why: 'Core interview prep',
      dueDate: '2027-02-01',
      problemIds: [problemId],
    });
    expect(createdPlan.status).toBe(201);
    const planId = (createdPlan.body as { id: string }).id;

    // 4. Read single study plan & list study plans
    const getPlan = await dispatch(server, 'GET', `/api/study-plans/${planId}`);
    expect(getPlan.status).toBe(200);
    expect((getPlan.body as { problemIds: string[] }).problemIds).toEqual([
      problemId,
    ]);

    const listPlans = await dispatch(server, 'GET', '/api/study-plans');
    expect(listPlans.status).toBe(200);
    expect((listPlans.body as unknown[]).length).toBe(1);

    // 5. Update study plan why + remove problem
    const patchedPlan = await dispatch(
      server,
      'PATCH',
      `/api/study-plans/${planId}`,
      { why: 'Focus on graphs and DP', removeProblemId: problemId },
    );
    expect(patchedPlan.status).toBe(200);
    expect(
      patchedPlan.body as { why: string; problemIds: string[] },
    ).toMatchObject({
      why: 'Focus on graphs and DP',
      problemIds: [],
    });

    // 6. Update problem solved state
    const patchedProb = await dispatch(
      server,
      'PATCH',
      `/api/problems/${problemId}`,
      { solved: true, revise: true },
    );
    expect(patchedProb.status).toBe(200);
    expect(patchedProb.body).toMatchObject({ solved: true, revise: true });

    // 7. Delete both
    const delPlan = await dispatch(
      server,
      'DELETE',
      `/api/study-plans/${planId}`,
    );
    expect(delPlan.status).toBe(204);

    const delProb = await dispatch(
      server,
      'DELETE',
      `/api/problems/${problemId}`,
    );
    expect(delProb.status).toBe(204);
  });

  it('defensively normalizes study plan files missing otherItems/why and skips corrupt JSON files', async () => {
    const createdPlan = await dispatch(server, 'POST', '/api/study-plans', {
      title: 'Legacy Plan',
      targetCompany: 'Meta',
      why: 'Original why',
      dueDate: '2027-03-01',
      problemIds: [],
    });
    expect(createdPlan.status).toBe(201);
    const plan = createdPlan.body as StudyPlan;

    const planFilePath = await findStudyPlanFile(tempDir, plan.id);
    expect(planFilePath).not.toBeNull();

    // Overwrite plan file on disk omitting `otherItems` and `why`
    await fs.writeFile(
      planFilePath!,
      JSON.stringify({
        id: plan.id,
        title: 'Legacy Plan',
        targetCompany: 'Meta',
        dueDate: '2027-03-01',
        problemIds: [],
        updatedAt: plan.updatedAt,
      }),
      'utf8',
    );

    // Add a sibling corrupt JSON file in the same study plans directory
    const corruptPath = path.join(path.dirname(planFilePath!), 'corrupt.json');
    await fs.writeFile(corruptPath, '{not valid json!!!', 'utf8');

    const res = await dispatch(server, 'GET', '/api/study-plans');
    expect(res.status).toBe(200);
    const plans = res.body as StudyPlan[];
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      id: plan.id,
      title: 'Legacy Plan',
      targetCompany: 'Meta',
      why: '',
      problemIds: [],
      otherItems: [],
    });
  });

  it('returns 400 on invalid JSON and 404 on unknown routes', async () => {
    const badJson = await dispatch(server, 'POST', '/api/problems', '{bad json');
    expect(badJson.status).toBe(400);

    const unknown = await dispatch(server, 'GET', '/api/does-not-exist');
    expect(unknown.status).toBe(404);
  });
});

describe('localApiPlugin CLI routes', () => {
  let tempDir: string;
  let server: ViteDevServer;
  let spawnedCalls: Array<{ command: string; args: readonly string[] }>;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lc-tracker-cli-'));
    spawnedCalls = [];

    const store = new LocalStore(tempDir);
    const cliRunner = new CliRunner({
      workspaceDir: tempDir,
      store,
      resolveBinaryFn: async (bin) => `/fake/bin/${bin}`,
      spawnFn: (command, args) => {
        spawnedCalls.push({ command, args });
        const child = new EventEmitter() as EventEmitter & {
          stdout: PassThrough;
          stderr: PassThrough;
          kill: ReturnType<typeof vi.fn>;
        };
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = vi.fn(() => true);

        const binName = path.basename(command);
        queueMicrotask(() => {
          if (binName === 'agy') {
            child.stdout.write(
              JSON.stringify({
                type: 'step_update',
                step_type: 'tool',
                state: 'ACTIVE',
                tool_name: 'search_web',
              }) + '\n',
            );
            child.stdout.write(
              JSON.stringify({
                type: 'result',
                status: 'SUCCESS',
                structured_output: {
                  title: 'Google Backend Interview Plan',
                  targetCompany: 'Google',
                  why: 'Core graph and hash-map interview loop',
                  dueDate: '2027-05-01',
                  problems: [
                    {
                      leetcodeNumber: 1,
                      title: 'Two Sum',
                      url: 'https://leetcode.com/problems/two-sum/?envType=company',
                      difficulty: 'Easy',
                      topics: ['Hash Table'],
                      companies: ['Google'],
                      notes: 'Should not overwrite existing notes',
                    },
                    {
                      leetcodeNumber: 200,
                      title: 'Number of Islands',
                      url: 'https://leetcode.com/problems/number-of-islands/',
                      difficulty: 'Medium',
                      topics: ['Graph', 'DFS'],
                      companies: ['Google'],
                      notes: 'Practice both BFS and DFS',
                    },
                  ],
                  otherItems: [
                    {
                      title: 'Review Google Distributed Systems notes',
                      category: 'System Design',
                      notes: 'Focus on replication and consensus',
                    },
                  ],
                },
              }) + '\n',
            );
            child.stdout.end();
            child.emit('close', 0, null);
          } else {
            child.stdout.write(`ran ${binName}\n`);
            child.stdout.end();
            child.emit('close', 0, null);
          }
        });

        return child as unknown as ChildProcess;
      },
    });

    server = await createServer({
      configFile: false,
      logLevel: 'silent',
      server: { middlewareMode: true },
      plugins: [localApiPlugin(tempDir, cliRunner)],
    });
  });

  afterEach(async () => {
    await server.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('lists all CLI providers on GET /api/cli/status', async () => {
    const res = await dispatch(server, 'GET', '/api/cli/status');
    expect(res.status).toBe(200);
    const list = res.body as Array<{
      id: string;
      route: string;
      available: boolean;
    }>;
    expect(list.map((s) => s.id)).toEqual(['antigravity', 'codex', 'claude']);
    expect(list.map((s) => s.route)).toEqual([
      '/api/cli/antigravity',
      '/api/cli/codex',
      '/api/cli/claude',
    ]);
    expect(list.every((s) => s.available)).toBe(true);
  });

  it('streams SSE events on POST /api/cli/antigravity and persists created/reused problems and study plan', async () => {
    // Seed 1 existing already-solved problem
    const seededRes = await dispatch(server, 'POST', '/api/problems', {
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
      topics: ['Array'],
      companies: ['Meta'],
      solved: true,
      revise: true,
      notes: 'Keep my solved notes',
    });
    expect(seededRes.status).toBe(201);
    const existingProblem = seededRes.body as Problem;

    const res = await dispatch(server, 'POST', '/api/cli/antigravity', {
      mode: 'study-plan',
      targetCompany: 'Google',
      roleTitle: 'Backend SWE',
      dueDate: '2027-05-01',
      jobDescription: 'UNIQUE_JD_MARKER_4455',
      customInstructions: 'Prefer Python solutions',
    });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');

    const events = parseSseEvents(res.rawBody);

    // 1. start event with displayCommand
    expect(events[0]).toMatchObject({
      type: 'start',
      provider: 'antigravity',
      command: 'agy',
    });
    expect(typeof events[0].displayCommand).toBe('string');
    expect((events[0].displayCommand as string).length).toBeGreaterThan(0);
    expect(events[0].displayCommand as string).not.toContain(
      'UNIQUE_JD_MARKER_4455',
    );

    // 2. stdout progress event from search_web step_update
    const stdoutText = events
      .filter((e) => e.type === 'stdout')
      .map((e) => String(e.chunk ?? ''))
      .join('\n');
    expect(stdoutText).toMatch(/search_web|search/i);

    // 3. applied event with reused, solvedBefore, created, and studyPlanId
    const expectedNewProblemId = deterministicUuid('problem:lc:200');
    const appliedIndex = events.findIndex((e) => e.type === 'applied');
    const doneIndex = events.findIndex((e) => e.type === 'done');
    expect(appliedIndex).toBeGreaterThan(0);
    expect(doneIndex).toBeGreaterThan(appliedIndex);

    const appliedEvent = events[appliedIndex];
    expect(appliedEvent.reusedProblemIds).toEqual([existingProblem.id]);
    expect(appliedEvent.solvedBeforeProblemIds).toEqual([existingProblem.id]);
    expect(appliedEvent.createdProblemIds).toEqual([expectedNewProblemId]);
    expect(typeof appliedEvent.studyPlanId).toBe('string');

    // 4. done event
    expect(events[doneIndex]).toEqual({
      type: 'done',
      exitCode: 0,
      signal: null,
    });

    // 5. Verify GET /api/problems reflects newly created problem & preserved solved: true on existing problem
    const problemsRes = await dispatch(server, 'GET', '/api/problems');
    expect(problemsRes.status).toBe(200);
    const problems = problemsRes.body as ProblemsMap;

    expect(problems[existingProblem.id]).toMatchObject({
      id: existingProblem.id,
      solved: true,
      revise: true,
      notes: 'Keep my solved notes',
    });
    expect(problems[existingProblem.id].companies).toEqual(
      expect.arrayContaining(['Meta', 'Google']),
    );
    expect(problems[existingProblem.id].topics).toEqual(
      expect.arrayContaining(['Array', 'Hash Table']),
    );

    expect(problems[expectedNewProblemId]).toMatchObject({
      id: expectedNewProblemId,
      leetcodeNumber: 200,
      title: 'Number of Islands',
      solved: false,
      revise: false,
    });

    // 6. Verify GET /api/study-plans reflects the newly created study plan
    const plansRes = await dispatch(server, 'GET', '/api/study-plans');
    expect(plansRes.status).toBe(200);
    const plans = plansRes.body as StudyPlan[];
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      id: appliedEvent.studyPlanId,
      title: 'Google Backend Interview Plan',
      targetCompany: 'Google',
      dueDate: '2027-05-01',
      problemIds: [existingProblem.id, expectedNewProblemId],
    });
    expect(plans[0].otherItems).toHaveLength(1);
    expect(plans[0].otherItems[0].done).toBe(false);
  });

  it('routes POST /api/cli/codex and POST /api/cli/claude to the matching CLI binary', async () => {
    const cases = [
      { route: '/api/cli/codex', provider: 'codex', bin: 'codex' },
      { route: '/api/cli/claude', provider: 'claude', bin: 'claude' },
    ] as const;

    for (const c of cases) {
      const res = await dispatch(server, 'POST', c.route, {
        mode: 'study-plan',
        targetCompany: 'Google',
        customInstructions: 'Prefer Python solutions',
      });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/event-stream');

      const events = parseSseEvents(res.rawBody);
      expect(events[0]).toMatchObject({
        type: 'start',
        provider: c.provider,
        command: c.bin,
      });
      expect(events).toContainEqual({
        type: 'stdout',
        chunk: `ran ${c.bin}\n`,
      });
      expect(events.at(-1)).toEqual({
        type: 'done',
        exitCode: 0,
        signal: null,
      });
    }

    expect(spawnedCalls.map((c) => path.basename(c.command))).toEqual([
      'codex',
      'claude',
    ]);
    expect(spawnedCalls[0].args.join(' ')).toContain('Prefer Python solutions');
    expect(spawnedCalls[1].args.join(' ')).toContain('Prefer Python solutions');
  });

  it('returns 405 on GET /api/cli/antigravity and 400 on empty freeform prompt', async () => {
    const wrongMethod = await dispatch(server, 'GET', '/api/cli/antigravity');
    expect(wrongMethod.status).toBe(405);

    const missingPrompt = await dispatch(server, 'POST', '/api/cli/antigravity', {
      mode: 'freeform',
      prompt: '   ',
    });
    expect(missingPrompt.status).toBe(400);
  });
});
