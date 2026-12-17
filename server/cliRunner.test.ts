import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CliStreamEvent,
  Problem,
  ProblemsMap,
  StudyPlan,
} from '../shared/types';
import { localApiPlugin } from './apiPlugin';
import {
  CliRunner,
  buildCliPrompt,
  getCliProviderConfigs,
} from './cliRunner';
import { deterministicUuid } from './planApplier';
import { LocalStore } from './store';

interface MockChild extends EventEmitter {
  stdout: PassThrough;
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
}

function createMockChild(options?: { emitCloseOnKill?: boolean }): MockChild {
  const child = new EventEmitter() as MockChild;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = vi.fn((signal?: NodeJS.Signals | number) => {
    if (options?.emitCloseOnKill) {
      queueMicrotask(() => {
        child.emit('close', null, typeof signal === 'string' ? signal : 'SIGTERM');
      });
    }
    return true;
  });
  return child;
}

type AnyEvent = Record<string, unknown> & { type: string };

function createEventCollector() {
  const events: AnyEvent[] = [];
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const onEvent = (event: CliStreamEvent) => {
    const record = event as unknown as AnyEvent;
    events.push(record);
    if (record.type === 'done') {
      resolveDone();
    }
  };

  return { events, onEvent, done };
}

type ProviderConfigLike = {
  id?: string;
  route: string;
  binary: string;
  buildArgs: (prompt: string) => readonly string[];
};

function indexProviderConfigs(
  configs: ReturnType<typeof getCliProviderConfigs>,
): Record<string, ProviderConfigLike> {
  if (Array.isArray(configs)) {
    return Object.fromEntries(
      configs.map((cfg: ProviderConfigLike) => [cfg.id ?? cfg.binary, cfg]),
    );
  }
  return configs as unknown as Record<string, ProviderConfigLike>;
}

function dispatch(
  server: ViteDevServer,
  method: string,
  url: string,
  payload?: unknown,
): Promise<{ status: number; body: unknown }> {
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
        resolve({ status: mockRes.statusCode, body: parsed });
      },
    };
    const res = mockRes as unknown as ServerResponse;

    server.middlewares(req, res, (err?: unknown) => {
      if (err) reject(err);
    });
  });
}

describe('buildCliPrompt & getCliProviderConfigs', () => {
  it('builds a study-plan prompt for antigravity with metadata, customInstructions, guardrails, and existingProblems', () => {
    const existingProblems: ProblemsMap = {
      'prob-1': {
        id: 'prob-1',
        leetcodeNumber: 1,
        title: 'Two Sum',
        url: 'https://leetcode.com/problems/two-sum/',
        difficulty: 'Easy',
        topics: ['Array', 'Hash Table'],
        companies: ['Google'],
        solved: true,
        revise: false,
        notes: 'O(n) hash map',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    };

    const prompt = buildCliPrompt(
      {
        mode: 'study-plan',
        targetCompany: 'Stripe',
        roleTitle: 'Backend SWE',
        dueDate: '2027-04-15',
        jobDescription: 'Build distributed payments APIs in Go',
        customInstructions: 'Focus heavily on parsing and concurrency',
      },
      { provider: 'antigravity', existingProblems },
    );

    expect(prompt).toContain('Stripe');
    expect(prompt).toContain('Backend SWE');
    expect(prompt).toContain('2027-04-15');
    expect(prompt).toContain('Build distributed payments APIs in Go');
    expect(prompt).toContain('Focus heavily on parsing and concurrency');
    expect(prompt).toContain('Two Sum');

    // Guardrails: do not edit files / run shell commands, do not limit to existing problems
    expect(prompt).toMatch(/(do not|don't|never)[^.\n]*(edit|modify|write)[^.\n]*file/i);
    expect(prompt).toMatch(/(do not|don't|never)[^.\n]*(shell|command)/i);
    expect(prompt).toMatch(/(do not|don't|never)[^.\n]*(limit|restrict|only)[^.\n]*(existing|tracked|tracker|already)/i);

    const promptWithBlankInstructions = buildCliPrompt(
      {
        mode: 'study-plan',
        targetCompany: 'Stripe',
        customInstructions: '    ',
      },
      { provider: 'antigravity' },
    );
    expect(promptWithBlankInstructions).not.toContain(
      'Focus heavily on parsing and concurrency',
    );
    expect(promptWithBlankInstructions).not.toMatch(/custom instructions:\s*$/im);
  });

  it('builds a freeform prompt and appends customInstructions when provided', () => {
    const prompt = buildCliPrompt({
      mode: 'freeform',
      prompt: 'Add top 5 monotonic stack problems for Google',
      customInstructions: 'Prefer Medium and Hard difficulties',
    });

    expect(prompt).toContain('Add top 5 monotonic stack problems for Google');
    expect(prompt).toContain('Prefer Medium and Hard difficulties');
  });

  it('throws a 400 error on missing required fields', () => {
    try {
      buildCliPrompt({ mode: 'freeform', prompt: '   ' });
      expect.unreachable('Expected buildCliPrompt to throw on empty freeform prompt');
    } catch (err) {
      expect(err).toMatchObject({ statusCode: 400 });
    }

    try {
      buildCliPrompt({ mode: 'study-plan' });
      expect.unreachable('Expected buildCliPrompt to throw on empty study-plan request');
    } catch (err) {
      expect(err).toMatchObject({ statusCode: 400 });
    }
  });

  it('getCliProviderConfigs exposes antigravity, codex, and claude with expected routes, binaries, and antigravity flags', () => {
    const configs = indexProviderConfigs(getCliProviderConfigs());

    expect(configs.antigravity).toMatchObject({
      route: '/api/cli/antigravity',
      binary: 'agy',
    });
    const agyArgs = configs.antigravity.buildArgs('Generate study plan');
    expect(agyArgs).toEqual(
      expect.arrayContaining([
        '-p',
        '--disable-slash-commands',
        '--output-format',
        'stream-json',
        '--json-schema',
        '--print-timeout',
      ]),
    );

    expect(configs.codex).toMatchObject({
      route: '/api/cli/codex',
      binary: 'codex',
    });

    expect(configs.claude).toMatchObject({
      route: '/api/cli/claude',
      binary: 'claude',
    });
  });
});

describe('CliRunner', () => {
  let tempDir: string;
  let store: LocalStore;
  let server: ViteDevServer;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lc-tracker-runner-'));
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

  it('getStatuses reports availability for antigravity, codex, and claude', async () => {
    const runner = new CliRunner({
      workspaceDir: tempDir,
      store,
      resolveBinaryFn: async (bin) =>
        bin === 'agy' ? '/usr/local/bin/agy' : undefined,
    });

    const statuses = await runner.getStatuses();
    expect(statuses.map((s) => s.id)).toEqual(['antigravity', 'codex', 'claude']);

    const byId = Object.fromEntries(statuses.map((s) => [s.id, s]));
    expect(byId.antigravity).toMatchObject({
      binary: 'agy',
      route: '/api/cli/antigravity',
      available: true,
      resolvedPath: '/usr/local/bin/agy',
    });
    expect(byId.codex).toMatchObject({
      binary: 'codex',
      route: '/api/cli/codex',
      available: false,
    });
    expect(byId.claude).toMatchObject({
      binary: 'claude',
      route: '/api/cli/claude',
      available: false,
    });
  });

  it('parses split NDJSON stream-json chunks, emits progress, applies structured_output to store, emits applied before done, and uses clean displayCommand', async () => {
    const seededRes = await dispatch(server, 'POST', '/api/problems', {
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
      topics: ['Array'],
      companies: ['Meta'],
      solved: true,
      revise: true,
      notes: 'Mastered hash map approach',
    });
    expect(seededRes.status).toBe(201);
    const existingProblem = seededRes.body as Problem;

    const secretJd = 'SECRET_UNIQUE_JOB_DESCRIPTION_BODY_99182';

    const runner = new CliRunner({
      workspaceDir: tempDir,
      store,
      resolveBinaryFn: async (bin) => `/fake/bin/${bin}`,
      spawnFn: () => {
        const child = createMockChild();
        const stepLine =
          JSON.stringify({
            type: 'step_update',
            step_type: 'tool',
            state: 'ACTIVE',
            tool_name: 'search_web',
          }) + '\n';
        const resultLine =
          JSON.stringify({
            type: 'result',
            status: 'SUCCESS',
            structured_output: {
              title: 'Google SWE Study Plan',
              targetCompany: 'Google',
              why: 'Targeted graph and hash map loop prep',
              dueDate: '2027-06-01',
              problems: [
                {
                  leetcodeNumber: 1,
                  title: 'Two Sum',
                  url: 'https://leetcode.com/problems/two-sum/?envType=company',
                  difficulty: 'Easy',
                  topics: ['Hash Table'],
                  companies: ['Google'],
                  notes: 'Do not overwrite existing notes',
                },
                {
                  leetcodeNumber: 207,
                  title: 'Course Schedule',
                  url: 'https://leetcode.com/problems/course-schedule/',
                  difficulty: 'Medium',
                  topics: ['Graph', 'Topological Sort'],
                  companies: ['Google'],
                },
              ],
              otherItems: [
                {
                  title: 'Review Google scalability doc',
                  category: 'System Design',
                },
              ],
            },
          }) + '\n';

        setTimeout(() => {
          // Split both JSON lines across multiple data chunks
          child.stdout.write(stepLine.slice(0, 25));
          setTimeout(() => {
            child.stdout.write(stepLine.slice(25) + resultLine.slice(0, 60));
            setTimeout(() => {
              child.stdout.write(resultLine.slice(60));
              child.stdout.end();
              child.emit('close', 0, null);
            }, 5);
          }, 5);
        }, 5);

        return child as unknown as ChildProcess;
      },
    });

    const collector = createEventCollector();
    await runner.startRun(
      'antigravity',
      {
        mode: 'study-plan',
        targetCompany: 'Google',
        roleTitle: 'Backend SWE',
        jobDescription: secretJd,
      },
      collector.onEvent,
    );
    await collector.done;

    const { events } = collector;

    // 1. Start event has clean displayCommand without full prompt body
    expect(events[0].type).toBe('start');
    expect(typeof events[0].displayCommand).toBe('string');
    expect((events[0].displayCommand as string).length).toBeGreaterThan(0);
    expect(events[0].displayCommand as string).not.toContain(secretJd);

    // 2. Readable stdout progress emitted for search_web tool step_update
    const stdoutChunks = events
      .filter((e) => e.type === 'stdout')
      .map((e) => String(e.chunk ?? ''))
      .join('\n');
    expect(stdoutChunks).toMatch(/search_web|search/i);

    // 3. Applied event emitted BEFORE done with accurate IDs
    const appliedIndex = events.findIndex((e) => e.type === 'applied');
    const doneIndex = events.findIndex((e) => e.type === 'done');
    expect(appliedIndex).toBeGreaterThan(0);
    expect(doneIndex).toBeGreaterThan(appliedIndex);

    const expectedCourseScheduleId = deterministicUuid('problem:lc:207');
    const appliedEvent = events[appliedIndex];
    expect(appliedEvent.createdProblemIds).toEqual([expectedCourseScheduleId]);
    expect(appliedEvent.reusedProblemIds).toEqual([existingProblem.id]);
    expect(appliedEvent.solvedBeforeProblemIds).toEqual([existingProblem.id]);
    expect(typeof appliedEvent.studyPlanId).toBe('string');

    expect(events[doneIndex]).toMatchObject({
      type: 'done',
      exitCode: 0,
    });

    // 4. Verify persistence on disk via LocalStore/API
    const problemsRes = await dispatch(server, 'GET', '/api/problems');
    const problems = problemsRes.body as ProblemsMap;
    expect(problems[existingProblem.id]).toMatchObject({
      solved: true,
      revise: true,
      notes: 'Mastered hash map approach',
    });
    expect(problems[expectedCourseScheduleId]).toMatchObject({
      id: expectedCourseScheduleId,
      leetcodeNumber: 207,
      title: 'Course Schedule',
      solved: false,
    });

    const planRes = await dispatch(
      server,
      'GET',
      `/api/study-plans/${String(appliedEvent.studyPlanId)}`,
    );
    expect(planRes.status).toBe(200);
    const plan = planRes.body as StudyPlan;
    expect(plan.title).toBe('Google SWE Study Plan');
    expect(plan.problemIds).toEqual([
      existingProblem.id,
      expectedCourseScheduleId,
    ]);
  });

  it('emits error and does NOT emit applied when result has non-empty denied_actions even on exitCode 0 and status SUCCESS', async () => {
    const runner = new CliRunner({
      workspaceDir: tempDir,
      store,
      resolveBinaryFn: async (bin) => `/fake/bin/${bin}`,
      spawnFn: () => {
        const child = createMockChild();
        queueMicrotask(() => {
          child.stdout.write(
            JSON.stringify({
              type: 'result',
              status: 'SUCCESS',
              denied_actions: [
                {
                  tool_name: 'write_to_file',
                  reason: 'Permission denied by headless policy',
                },
              ],
            }) + '\n',
          );
          child.stdout.end();
          child.emit('close', 0, null);
        });
        return child as unknown as ChildProcess;
      },
    });

    const collector = createEventCollector();
    await runner.startRun(
      'antigravity',
      { mode: 'study-plan', targetCompany: 'Google' },
      collector.onEvent,
    );
    await collector.done;

    expect(collector.events.some((e) => e.type === 'applied')).toBe(false);
    const errorEvent = collector.events.find((e) => e.type === 'error');
    expect(errorEvent).toBeDefined();
    expect(String(errorEvent?.message ?? '')).toMatch(/denied|permission/i);
  });

  it('emits error when agy exits 0 without returning structured_output', async () => {
    const runner = new CliRunner({
      workspaceDir: tempDir,
      store,
      resolveBinaryFn: async (bin) => `/fake/bin/${bin}`,
      spawnFn: () => {
        const child = createMockChild();
        queueMicrotask(() => {
          child.stdout.write(
            JSON.stringify({
              type: 'result',
              status: 'SUCCESS',
            }) + '\n',
          );
          child.stdout.end();
          child.emit('close', 0, null);
        });
        return child as unknown as ChildProcess;
      },
    });

    const collector = createEventCollector();
    await runner.startRun(
      'antigravity',
      { mode: 'study-plan', targetCompany: 'Meta' },
      collector.onEvent,
    );
    await collector.done;

    expect(collector.events.some((e) => e.type === 'applied')).toBe(false);
    const errorEvent = collector.events.find((e) => e.type === 'error');
    expect(errorEvent).toBeDefined();
    expect(String(errorEvent?.message ?? '').length).toBeGreaterThan(0);
  });

  it('enforces single concurrent run (409 while busy) and releases lock after completion', async () => {
    const children: MockChild[] = [];
    const runner = new CliRunner({
      workspaceDir: tempDir,
      store,
      resolveBinaryFn: async (bin) => `/fake/bin/${bin}`,
      spawnFn: () => {
        const child = createMockChild();
        children.push(child);
        return child as unknown as ChildProcess;
      },
    });

    const first = createEventCollector();
    await runner.startRun(
      'codex',
      { mode: 'freeform', prompt: 'First run' },
      first.onEvent,
    );

    // Second run while first is active must reject with 409
    try {
      await runner.startRun(
        'codex',
        { mode: 'freeform', prompt: 'Concurrent run' },
        vi.fn(),
      );
      expect.unreachable('Expected 409 conflict while another run is active');
    } catch (err) {
      expect(err).toMatchObject({ statusCode: 409 });
    }

    // Finish first run
    children[0].stdout.write('finished first\n');
    children[0].stdout.end();
    children[0].emit('close', 0, null);
    await first.done;

    // Lock is released; subsequent run succeeds
    const second = createEventCollector();
    await runner.startRun(
      'codex',
      { mode: 'freeform', prompt: 'Second run after completion' },
      second.onEvent,
    );
    children[1].stdout.write('finished second\n');
    children[1].stdout.end();
    children[1].emit('close', 0, null);
    await second.done;

    expect(children).toHaveLength(2);
  });

  it('cancels a running process via handle.cancel(), calls kill, and releases lock', async () => {
    const children: MockChild[] = [];
    const runner = new CliRunner({
      workspaceDir: tempDir,
      store,
      resolveBinaryFn: async (bin) => `/fake/bin/${bin}`,
      spawnFn: () => {
        const child = createMockChild({ emitCloseOnKill: true });
        children.push(child);
        return child as unknown as ChildProcess;
      },
    });

    const first = createEventCollector();
    const handle = await runner.startRun(
      'antigravity',
      { mode: 'study-plan', targetCompany: 'Amazon' },
      first.onEvent,
    );

    handle.cancel();
    expect(children[0].kill).toHaveBeenCalled();
    await first.done;

    // Lock must be released after cancel
    const second = createEventCollector();
    await runner.startRun(
      'codex',
      { mode: 'freeform', prompt: 'Run after cancel' },
      second.onEvent,
    );
    children[1].emit('close', 0, null);
    await second.done;

    expect(children).toHaveLength(2);
  });

  it('enforces timeoutMs: kills hung child, emits timeout error and done, and releases lock', async () => {
    const children: MockChild[] = [];
    const runner = new CliRunner({
      workspaceDir: tempDir,
      store,
      timeoutMs: 50,
      resolveBinaryFn: async (bin) => `/fake/bin/${bin}`,
      spawnFn: () => {
        // Child ignores kill and never emits close on its own
        const child = createMockChild({ emitCloseOnKill: false });
        children.push(child);
        return child as unknown as ChildProcess;
      },
    });

    const first = createEventCollector();
    await runner.startRun(
      'antigravity',
      { mode: 'study-plan', targetCompany: 'Apple' },
      first.onEvent,
    );
    await first.done;

    expect(children[0].kill).toHaveBeenCalled();
    const errorEvent = first.events.find((e) => e.type === 'error');
    expect(errorEvent).toBeDefined();
    expect(String(errorEvent?.message ?? '')).toMatch(/timed?\s*out|timeout/i);
    expect(first.events.some((e) => e.type === 'done')).toBe(true);

    // Lock must be released after timeout
    const second = createEventCollector();
    await runner.startRun(
      'codex',
      { mode: 'freeform', prompt: 'Run after timeout' },
      second.onEvent,
    );
    children[1].emit('close', 0, null);
    await second.done;

    expect(children).toHaveLength(2);
  });

  it('throws 400 when the CLI binary is missing', async () => {
    const runner = new CliRunner({
      workspaceDir: tempDir,
      store,
      resolveBinaryFn: async () => undefined,
    });

    try {
      await runner.startRun(
        'antigravity',
        { mode: 'freeform', prompt: 'Find DP problems' },
        vi.fn(),
      );
      expect.unreachable('Expected missing binary to throw 400');
    } catch (err) {
      expect(err).toMatchObject({ statusCode: 400 });
    }
  });

  it('parses real nested agy stream-json envelopes for search_web, structured_output, and denied_actions', async () => {
    const children: MockChild[] = [];
    const runner = new CliRunner({
      workspaceDir: tempDir,
      store,
      resolveBinaryFn: async (bin) => `/fake/bin/${bin}`,
      spawnFn: () => {
        const child = createMockChild();
        children.push(child);
        return child as unknown as ChildProcess;
      },
    });

    const okRun = createEventCollector();
    await runner.startRun(
      'antigravity',
      { mode: 'study-plan', targetCompany: 'Stripe' },
      okRun.onEvent,
    );

    children[0].stdout.write(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 2,
          state: 'ACTIVE',
          step_type: 'tool',
          tool_name: 'search_web',
          tool_info: {
            name: 'search_web',
            parameters: { query: 'Stripe top LeetCode questions' },
          },
        },
      }) + '\n',
    );
    children[0].stdout.write(
      JSON.stringify({
        event: 'result',
        result: {
          status: 'SUCCESS',
          structured_output: {
            title: 'Stripe Sprint',
            targetCompany: 'Stripe',
            why: 'Focus on parsing and graphs',
            researchSummary:
              'Researched recent Stripe SWE interviews and found heavy emphasis on string parsing and multi-part simulations.',
            dueDate: null,
            problems: [
              {
                leetcodeNumber: 2483,
                title: 'Minimum Penalty for a Shop',
                url: 'https://leetcode.com/problems/minimum-penalty-for-a-shop/',
                difficulty: 'Medium',
                topics: ['String', 'Prefix Sum'],
              },
            ],
            otherItems: [],
          },
        },
      }) + '\n',
    );
    children[0].emit('close', 0, null);
    await okRun.done;

    expect(
      okRun.events.some(
        (e) =>
          e.type === 'progress' &&
          e.stage === 'searching' &&
          e.searchQuery === 'Stripe top LeetCode questions',
      ),
    ).toBe(true);
    expect(
      okRun.events.some(
        (e) =>
          e.type === 'stdout' &&
          String(e.chunk ?? '').includes('Stripe top LeetCode questions'),
      ),
    ).toBe(true);
    const applied = okRun.events.find((e) => e.type === 'applied');
    expect(applied).toBeDefined();
    expect(applied?.createdProblemIds).toHaveLength(1);
    expect(applied?.researchSummary).toContain('multi-part simulations');
    expect(applied?.searchQueries).toEqual(['Stripe top LeetCode questions']);

    const savedPlan = await store.getStudyPlan(String(applied?.studyPlanId));
    expect(savedPlan.researchSummary).toContain('multi-part simulations');
    expect(savedPlan.searchQueries).toEqual(['Stripe top LeetCode questions']);

    const deniedRun = createEventCollector();
    await runner.startRun(
      'antigravity',
      { mode: 'freeform', prompt: 'Run something' },
      deniedRun.onEvent,
    );
    children[1].stdout.write(
      JSON.stringify({
        event: 'result',
        result: {
          status: 'SUCCESS',
          response: '',
          denied_actions: [{ action: 'command', display_name: 'Bash' }],
        },
      }) + '\n',
    );
    children[1].emit('close', 0, null);
    await deniedRun.done;

    const deniedErr = deniedRun.events.find((e) => e.type === 'error');
    expect(String(deniedErr?.message ?? '')).toMatch(/Bash|denied/i);
    expect(deniedRun.events.some((e) => e.type === 'applied')).toBe(false);
  });

  it('includes onlyUnsolved filter in buildCliPrompt when enabled', () => {
    const prompt = buildCliPrompt(
      {
        mode: 'study-plan',
        targetCompany: 'Stripe',
        onlyUnsolved: true,
      },
      { provider: 'antigravity' },
    );
    expect(prompt).toMatch(/NOT solved yet/i);
  });
});
