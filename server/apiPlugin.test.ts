import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { localApiPlugin } from './apiPlugin';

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
    const req = new EventEmitter() as IncomingMessage;
    req.method = method;
    req.url = url;
    req.headers = { 'content-type': 'application/json' };

    const chunks: string[] = [];
    const mockRes = {
      statusCode: 200,
      setHeader: () => undefined,
      end(chunk?: string) {
        if (chunk) chunks.push(String(chunk));
        const raw = chunks.join('');
        resolve({
          status: mockRes.statusCode,
          body: raw ? JSON.parse(raw) : null,
        });
      },
    };
    const res = mockRes as unknown as ServerResponse;

    server.middlewares(req, res, (err?: unknown) => {
      if (err) reject(err);
    });

    queueMicrotask(() => {
      if (payload !== undefined) {
        req.emit(
          'data',
          typeof payload === 'string' ? payload : JSON.stringify(payload),
        );
      }
      req.emit('end');
    });
  });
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
    expect((listProbs.body as Record<string, { title: string }>)[problemId].title).toBe(
      'Two Sum',
    );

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
    expect((patchedPlan.body as { why: string; problemIds: string[] })).toMatchObject({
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
    const delPlan = await dispatch(server, 'DELETE', `/api/study-plans/${planId}`);
    expect(delPlan.status).toBe(204);

    const delProb = await dispatch(server, 'DELETE', `/api/problems/${problemId}`);
    expect(delProb.status).toBe(204);
  });

  it('returns 400 on invalid JSON and 404 on unknown routes', async () => {
    const badJson = await dispatch(server, 'POST', '/api/problems', '{bad json');
    expect(badJson.status).toBe(400);

    const unknown = await dispatch(server, 'GET', '/api/does-not-exist');
    expect(unknown.status).toBe(404);
  });
});
