import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliStreamEvent, Problem, ProblemsMap, StudyPlan } from '../shared/types';
import { localApiPlugin } from '../server/apiPlugin';
import { CliRunner } from '../server/cliRunner';
import { deterministicUuid } from '../server/planApplier';
import { LocalStore } from '../server/store';

interface TestResponse {
  status: number;
  headers: Record<string, string>;
  rawBody: string;
  body: unknown;
}

function dispatch(
  server: ViteDevServer,
  method: string,
  url: string,
  payload?: unknown,
): Promise<TestResponse> {
  return new Promise((resolve, reject) => {
    const chunksIn =
      payload === undefined
        ? []
        : [Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload))];
    const req = Readable.from(chunksIn) as IncomingMessage;
    req.method = method;
    req.url = url;
    req.headers = { 'content-type': 'application/json' };

    const out: string[] = [];
    const headers: Record<string, string> = {};
    const emitter = new EventEmitter();
    const mockRes = {
      statusCode: 200,
      headersSent: false,
      writableEnded: false,
      setHeader(name: string, value: string | number | readonly string[]) {
        headers[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
      },
      flushHeaders() {
        mockRes.headersSent = true;
      },
      write(chunk: string | Buffer) {
        out.push(String(chunk));
        return true;
      },
      on(event: string, listener: (...args: unknown[]) => void) {
        emitter.on(event, listener);
        return mockRes;
      },
      end(chunk?: string) {
        if (chunk) out.push(String(chunk));
        mockRes.writableEnded = true;
        const rawBody = out.join('');
        const body =
          rawBody && headers['content-type']?.includes('application/json')
            ? JSON.parse(rawBody)
            : null;
        resolve({ status: mockRes.statusCode, headers, rawBody, body });
      },
    };
    server.middlewares(req, mockRes as unknown as ServerResponse, (err?: unknown) => {
      if (err) reject(err);
    });
  });
}

function parseSse(raw: string): CliStreamEvent[] {
  return raw
    .split(/\r?\n\r?\n/)
    .map((f) => f.trim())
    .filter((f) => f.startsWith('data:'))
    .map((f) => JSON.parse(f.slice(5).trim()) as CliStreamEvent);
}

describe('localApiPlugin HTTP & CLI routes', () => {
  let tempDir: string;
  let server: ViteDevServer;
  let spawned: Array<{ command: string; args: readonly string[] }>;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lc-api-'));
    spawned = [];
    const store = new LocalStore(tempDir);

    const cliRunner = new CliRunner({
      workspaceDir: tempDir,
      store,
      resolveBinaryFn: async (bin) => `/fake/bin/${bin}`,
      spawnFn: (command, args) => {
        spawned.push({ command, args });
        const child = new EventEmitter() as EventEmitter & {
          stdout: PassThrough;
          stderr: PassThrough;
          kill: ReturnType<typeof vi.fn>;
        };
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = vi.fn(() => true);

        queueMicrotask(() => {
          const bin = path.basename(command);
          if (bin === 'agy') {
            child.stdout.write(
              `${JSON.stringify({
                event: 'step_update',
                step_update: {
                  step_index: 1,
                  state: 'ACTIVE',
                  step_type: 'tool',
                  tool_name: 'search_web',
                  tool_info: { parameters: { query: 'Google top coding questions' } },
                },
              })}\n`,
            );
            child.stdout.write(
              `${JSON.stringify({
                event: 'result',
                result: {
                  status: 'SUCCESS',
                  structured_output: {
                    title: 'Google AI Plan',
                    targetCompany: 'Google',
                    why: 'Graphs and DP',
                    researchSummary: 'Researched Google rounds.',
                    dueDate: '2027-03-01',
                    problems: [
                      {
                        leetcodeNumber: 1,
                        title: 'Two Sum',
                        url: 'https://leetcode.com/problems/two-sum/',
                        difficulty: 'Easy',
                        topics: ['Array'],
                        companies: ['Google'],
                      },
                      {
                        leetcodeNumber: 200,
                        title: 'Number of Islands',
                        url: 'https://leetcode.com/problems/number-of-islands/',
                        difficulty: 'Medium',
                        topics: ['BFS'],
                        companies: ['Google'],
                      },
                    ],
                    agentChecklist: ['STAR behavioral prep'],
                  },
                },
              })}\n`,
            );
          } else if (bin === 'codex') {
            child.stdout.write(
              `${JSON.stringify({
                type: 'item.completed',
                item: {
                  id: 'ws_1',
                  type: 'web_search',
                  action: { query: 'Meta coding interview questions' },
                },
              })}\n`,
            );
            child.stdout.write(
              `${JSON.stringify({
                type: 'item.completed',
                item: {
                  id: 'msg_1',
                  type: 'agent_message',
                  text: JSON.stringify({
                    summary: 'Added LRU Cache for Meta prep',
                    researchSummary: 'Checked recent Meta coding rounds.',
                    addProblems: [
                      {
                        leetcodeNumber: 146,
                        title: 'LRU Cache',
                        url: 'https://leetcode.com/problems/lru-cache/',
                        difficulty: 'Medium',
                        topics: ['Design'],
                        companies: ['Meta'],
                      },
                    ],
                    updateProblems: [],
                  }),
                },
              })}\n`,
            );
          } else {
            child.stdout.write(`ran ${bin}\n`);
          }
          child.emit('close', 0, null);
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

  it('handles full CRUD for /api/problems and /api/study-plans and rejects bad JSON / unknown routes', async () => {
    const createdProb = await dispatch(server, 'POST', '/api/problems', {
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
    });
    expect(createdProb.status).toBe(201);
    const pid = (createdProb.body as Problem).id;

    const createdPlan = await dispatch(server, 'POST', '/api/study-plans', {
      title: 'Google Prep',
      problemIds: [pid],
    });
    expect(createdPlan.status).toBe(201);
    const planId = (createdPlan.body as StudyPlan).id;

    const patched = await dispatch(server, 'PATCH', `/api/study-plans/${planId}`, {
      why: 'Focus on graphs',
      removeProblemId: pid,
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ why: 'Focus on graphs', problemIds: [] });

    expect((await dispatch(server, 'DELETE', `/api/study-plans/${planId}`)).status).toBe(204);
    expect((await dispatch(server, 'DELETE', `/api/problems/${pid}`)).status).toBe(204);
    expect((await dispatch(server, 'POST', '/api/problems', '{bad')).status).toBe(400);
    expect((await dispatch(server, 'POST', '/api/problems', '[]')).status).toBe(400);
    expect((await dispatch(server, 'GET', '/api/does-not-exist')).status).toBe(404);
  });

  it('normalizes partial study plans and skips corrupt JSON files on GET /api/study-plans', async () => {
    const dir = path.join(tempDir, 'study-plans');
    await fs.mkdir(dir, { recursive: true });
    const validId = '11111111-1111-4111-8111-111111111111';
    await fs.writeFile(
      path.join(dir, `${validId}.json`),
      JSON.stringify({ title: 'Partial Plan', problemIds: [], updatedAt: '2026-01-01T00:00:00.000Z' }),
    );
    await fs.writeFile(path.join(dir, 'corrupt.json'), '{not valid json');

    const res = await dispatch(server, 'GET', '/api/study-plans');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      expect.objectContaining({ id: validId, title: 'Partial Plan', why: '', agentChecklist: [] }),
    ]);
  });

  it('lists CLI status, routes antigravity and codex with reconciliation, and returns 404 for claude', async () => {
    const status = await dispatch(server, 'GET', '/api/cli/status');
    expect(status.status).toBe(200);
    expect((status.body as Array<{ id: string }>).map((s) => s.id)).toEqual([
      'antigravity',
      'codex',
    ]);

    // Seed solved Two Sum before running antigravity
    const seeded = await dispatch(server, 'POST', '/api/problems', {
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
      solved: true,
    });
    const twoSumId = (seeded.body as Problem).id;

    const agyRes = await dispatch(server, 'POST', '/api/cli/antigravity', {
      mode: 'study-plan',
      targetCompany: 'Google',
    });
    expect(agyRes.status).toBe(200);
    expect(agyRes.headers['content-type']).toContain('text/event-stream');

    const events = parseSse(agyRes.rawBody);
    expect(events.some((e) => e.type === 'progress' && e.searchQuery === 'Google top coding questions')).toBe(true);
    const applied = events.find((e) => e.type === 'applied');
    expect(applied?.type === 'applied' && applied).toMatchObject({
      reusedProblemIds: [twoSumId],
      solvedBeforeProblemIds: [twoSumId],
      createdProblemIds: [deterministicUuid('problem:lc:200')],
    });

    const probs = (await dispatch(server, 'GET', '/api/problems')).body as ProblemsMap;
    expect(probs[twoSumId].solved).toBe(true);
    expect(probs[deterministicUuid('problem:lc:200')].title).toBe('Number of Islands');

    const plans = (await dispatch(server, 'GET', '/api/study-plans')).body as StudyPlan[];
    expect(plans[0]).toMatchObject({
      title: 'Google AI Plan',
      researchSummary: 'Researched Google rounds.',
      searchQueries: ['Google top coding questions'],
    });

    // Codex end-to-end SSE + reconciliation
    const codexRes = await dispatch(server, 'POST', '/api/cli/codex', {
      mode: 'freeform',
      prompt: 'Add LRU Cache',
    });
    expect(codexRes.status).toBe(200);
    const codexEvents = parseSse(codexRes.rawBody);
    expect(codexEvents.some((e) => e.type === 'progress' && e.searchQuery === 'Meta coding interview questions')).toBe(true);
    expect(codexEvents.find((e) => e.type === 'applied')).toMatchObject({
      type: 'applied',
      createdProblemIds: [deterministicUuid('problem:lc:146')],
      searchQueries: ['Meta coding interview questions'],
    });
    const probsAfterCodex = (await dispatch(server, 'GET', '/api/problems')).body as ProblemsMap;
    expect(probsAfterCodex[deterministicUuid('problem:lc:146')].title).toBe('LRU Cache');

    // Claude route removed -> 404
    expect((await dispatch(server, 'POST', '/api/cli/claude', { mode: 'freeform', prompt: 'hi' })).status).toBe(404);
    expect(spawned.map((s) => path.basename(s.command))).toEqual(['agy', 'codex']);

    expect((await dispatch(server, 'GET', '/api/cli/antigravity')).status).toBe(405);
    expect((await dispatch(server, 'POST', '/api/cli/antigravity', { mode: 'freeform', prompt: ' ' })).status).toBe(400);
  });
});
