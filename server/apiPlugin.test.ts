import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliStreamEvent } from '../shared/types';
import { localApiPlugin } from './apiPlugin';
import { CliRunner } from './cliRunner';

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

function parseSseEvents(raw: string): CliStreamEvent[] {
  return raw
    .split('\n\n')
    .map((frame) => frame.trim())
    .filter((frame) => frame.startsWith('data:'))
    .map((frame) => JSON.parse(frame.slice(5).trim()) as CliStreamEvent);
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

describe('localApiPlugin CLI routes', () => {
  let tempDir: string;
  let server: ViteDevServer;
  let spawnedCalls: Array<{ command: string; args: readonly string[] }>;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lc-tracker-cli-'));
    spawnedCalls = [];

    const cliRunner = new CliRunner({
      workspaceDir: tempDir,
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

        queueMicrotask(() => {
          child.stdout.write(`ran ${path.basename(command)}\n`);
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

  it('lists all CLI providers on GET /api/cli/status', async () => {
    const res = await dispatch(server, 'GET', '/api/cli/status');
    expect(res.status).toBe(200);
    const list = res.body as Array<{ id: string; route: string; available: boolean }>;
    expect(list.map((s) => s.id)).toEqual(['antigravity', 'codex', 'claude']);
    expect(list.map((s) => s.route)).toEqual([
      '/api/cli/antigravity',
      '/api/cli/codex',
      '/api/cli/claude',
    ]);
    expect(list.every((s) => s.available)).toBe(true);
  });

  it('routes POST /api/cli/antigravity, /api/cli/codex, and /api/cli/claude to the matching CLI binary', async () => {
    const cases = [
      { route: '/api/cli/antigravity', provider: 'antigravity', bin: 'agy' },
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
      'agy',
      'codex',
      'claude',
    ]);
    expect(spawnedCalls[1].args.join(' ')).toContain('Prefer Python solutions');
  });

  it('rejects invalid methods and missing prompt fields cleanly', async () => {
    const wrongMethod = await dispatch(server, 'GET', '/api/cli/codex');
    expect(wrongMethod.status).toBe(405);

    const missingPrompt = await dispatch(server, 'POST', '/api/cli/claude', {
      mode: 'freeform',
      prompt: '   ',
    });
    expect(missingPrompt.status).toBe(400);
  });
});
