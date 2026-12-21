import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliStreamEvent } from '../shared/types';
import { buildCliPrompt, CliRunner, getCliProviderConfigs } from '../server/cliRunner';
import { deterministicUuid } from '../server/planApplier';
import { LocalStore } from '../server/store';

interface MockChild extends EventEmitter {
  stdout: PassThrough;
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
}

function createMockChild(emitCloseOnKill = true): MockChild {
  const child = new EventEmitter() as MockChild;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = vi.fn((signal?: NodeJS.Signals) => {
    if (emitCloseOnKill) {
      queueMicrotask(() => child.emit('close', null, signal ?? 'SIGTERM'));
    }
    return true;
  });
  return child;
}

describe('buildCliPrompt & getCliProviderConfigs', () => {
  it('builds unified read-only study-plan and freeform prompts for antigravity and codex', () => {
    const input = {
      mode: 'study-plan' as const,
      targetCompany: 'Stripe',
      roleTitle: 'SWE Intern',
      dueDate: '2027-02-01',
      onlyUnsolved: true,
      customInstructions: 'Max 10 problems',
    };
    const existingProblems = {
      '11111111-1111-4111-8111-111111111111': {
        id: '11111111-1111-4111-8111-111111111111',
        leetcodeNumber: 1,
        title: 'Two Sum',
        url: 'https://leetcode.com/problems/two-sum/',
        difficulty: 'Easy' as const,
        topics: ['Array'],
        companies: [],
        solved: true,
        revise: false,
        notes: '',
        updatedAt: '',
      },
    };

    const agyPrompt = buildCliPrompt(input, { provider: 'antigravity', existingProblems });
    const codexPrompt = buildCliPrompt(input, { provider: 'codex', existingProblems });
    expect(codexPrompt).toBe(agyPrompt);
    expect(agyPrompt).toContain('Target Company: Stripe');
    expect(agyPrompt).toContain('Do NOT edit files or run shell commands');
    expect(agyPrompt).not.toContain('AGENT.md');
    expect(agyPrompt).toContain('NOT solved yet');
    expect(agyPrompt).toContain('Max 10 problems');
    expect(agyPrompt).toContain('LC #1 Two Sum [Easy] (solved)');

    const free = buildCliPrompt(
      { mode: 'freeform', prompt: 'Add 5 DP problems', customInstructions: '  ' },
      { provider: 'codex' },
    );
    expect(free).toContain('Add 5 DP problems');
    expect(free).toContain('Do NOT edit files or run shell commands');
    expect(free).toContain('"unchanged"');
    expect(free).not.toContain('study plan');
    expect(free).not.toContain('Additional custom instructions');
  });

  it('throws 400 on missing required fields and exposes expected provider configs', () => {
    expect(() => buildCliPrompt({ mode: 'study-plan' })).toThrow(/Provide at least/);
    expect(() => buildCliPrompt({ mode: 'freeform', prompt: '  ' })).toThrow(/Prompt is required/);

    const configs = getCliProviderConfigs();
    expect(Object.keys(configs)).toEqual(['antigravity', 'codex']);
    expect(configs.antigravity.route).toBe('/api/cli/antigravity');
    expect(configs.antigravity.buildArgs('hi')).toEqual(
      expect.arrayContaining([
        '-p',
        'hi',
        '--disable-slash-commands',
        '--output-format',
        'stream-json',
        '--json-schema',
        '--print-timeout',
      ]),
    );
    expect(configs.codex.route).toBe('/api/cli/codex');
    expect(configs.codex.buildArgs('hi', 'study-plan', '/tmp/schema.json')).toEqual([
      'exec',
      '--sandbox',
      'read-only',
      '--color',
      'never',
      '--ephemeral',
      '--skip-git-repo-check',
      '-c',
      'approval_policy="never"',
      '-c',
      'web_search="live"',
      '--json',
      '--output-schema',
      '/tmp/schema.json',
      'hi',
    ]);
  });
});

describe('CliRunner', () => {
  let tempDir: string;
  let store: LocalStore;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lc-runner-'));
    store = new LocalStore(tempDir);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('reports availability for antigravity and codex only', async () => {
    const runner = new CliRunner({
      resolveBinaryFn: async (bin) => (bin === 'agy' ? '/usr/local/bin/agy' : undefined),
    });
    const statuses = await runner.getStatuses();
    expect(statuses.map((s) => [s.id, s.available])).toEqual([
      ['antigravity', true],
      ['codex', false],
    ]);
  });

  it('parses split real agy NDJSON chunks, tracks searches, applies to store, and emits applied before done', async () => {
    const solved = await store.createProblem({
      leetcodeNumber: 200,
      title: 'Number of Islands',
      url: 'https://leetcode.com/problems/number-of-islands/',
      difficulty: 'Medium',
      solved: true,
    });

    const child = createMockChild();
    const runner = new CliRunner({
      workspaceDir: tempDir,
      store,
      resolveBinaryFn: async (bin) => `/fake/${bin}`,
      spawnFn: () => child as unknown as ChildProcess,
    });

    const events: CliStreamEvent[] = [];
    const handle = await runner.startRun(
      'antigravity',
      { mode: 'study-plan', targetCompany: 'Stripe' },
      (ev) => events.push(ev),
    );

    const searchLine = JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 2,
        state: 'ACTIVE',
        step_type: 'tool',
        tool_name: 'search_web',
        tool_info: { parameters: { query: 'Stripe top LeetCode questions' } },
      },
    });
    const resultLine = JSON.stringify({
      event: 'result',
      result: {
        status: 'SUCCESS',
        structured_output: {
          title: 'Stripe Sprint',
          targetCompany: 'Stripe',
          why: 'Core patterns',
          researchSummary: 'Found emphasis on parsing and graphs.',
          dueDate: '2027-02-01',
          problems: [
            {
              leetcodeNumber: 200,
              title: 'Number of Islands',
              url: 'https://leetcode.com/problems/number-of-islands/',
              difficulty: 'Medium',
              topics: ['BFS'],
              companies: ['Stripe'],
            },
            {
              leetcodeNumber: 2483,
              title: 'Minimum Penalty for a Shop',
              url: 'https://leetcode.com/problems/minimum-penalty-for-a-shop/',
              difficulty: 'Medium',
              topics: ['Prefix Sum'],
              companies: ['Stripe'],
            },
          ],
          agentChecklist: [],
        },
      },
    });

    // Split NDJSON mid-line across chunks
    const mid = Math.floor(searchLine.length / 2);
    child.stdout.write(searchLine.slice(0, mid));
    child.stdout.write(`${searchLine.slice(mid)}\n${resultLine}\n`);
    child.emit('close', 0, null);
    await handle.finished;

    expect(events.some((e) => e.type === 'progress' && e.searchQuery === 'Stripe top LeetCode questions')).toBe(true);
    const appliedIdx = events.findIndex((e) => e.type === 'applied');
    const doneIdx = events.findIndex((e) => e.type === 'done');
    expect(appliedIdx).toBeGreaterThan(-1);
    expect(appliedIdx).toBeLessThan(doneIdx);

    const applied = events[appliedIdx];
    expect(applied.type === 'applied' && applied).toMatchObject({
      reusedProblemIds: [solved.id],
      solvedBeforeProblemIds: [solved.id],
      createdProblemIds: [deterministicUuid('problem:lc:2483')],
      researchSummary: 'Found emphasis on parsing and graphs.',
      searchQueries: ['Stripe top LeetCode questions'],
    });
    const savedPlan = await store.getStudyPlan(applied.type === 'applied' ? applied.studyPlanId! : '');
    expect(savedPlan.searchQueries).toEqual(['Stripe top LeetCode questions']);
  });

  it('runs codex in read-only JSON schema mode, parses web_search + final agent_message, applies to store, and cleans up temp schema', async () => {
    const solved = await store.createProblem({
      leetcodeNumber: 1,
      title: 'Two Sum',
      url: 'https://leetcode.com/problems/two-sum/',
      difficulty: 'Easy',
      solved: true,
    });

    const child = createMockChild();
    let capturedArgs: readonly string[] = [];
    let schemaExistedDuringSpawn = false;
    let schemaFilePath = '';

    const runner = new CliRunner({
      workspaceDir: tempDir,
      store,
      resolveBinaryFn: async (bin) => `/fake/${bin}`,
      spawnFn: (_command, args) => {
        capturedArgs = args;
        const idx = args.indexOf('--output-schema');
        schemaFilePath = idx >= 0 ? args[idx + 1] : '';
        return child as unknown as ChildProcess;
      },
    });

    const events: CliStreamEvent[] = [];
    const handle = await runner.startRun(
      'codex',
      { mode: 'study-plan', targetCompany: 'Stripe' },
      (ev) => events.push(ev),
    );

    expect(capturedArgs).toEqual(
      expect.arrayContaining([
        'exec',
        '--sandbox',
        'read-only',
        '--skip-git-repo-check',
        '-c',
        'approval_policy="never"',
        '-c',
        'web_search="live"',
        '--json',
        '--output-schema',
      ]),
    );
    expect(schemaFilePath).toBeTruthy();
    const schemaJson = JSON.parse(await fs.readFile(schemaFilePath, 'utf-8')) as Record<string, unknown>;
    schemaExistedDuringSpawn = schemaJson.additionalProperties === false;
    expect(schemaExistedDuringSpawn).toBe(true);

    const lines = [
      JSON.stringify({ type: 'item.started', item: { id: 'ws_1', type: 'web_search' } }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'ws_1',
          type: 'web_search',
          action: { queries: ['Stripe LeetCode questions', 'Stripe OA patterns'] },
        },
      }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'ws_2',
          type: 'web_search',
          action: { query: 'Stripe LeetCode questions' },
        },
      }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'ws_3',
          type: 'web_search',
          action: { query: 'Stripe SWE coding round' },
        },
      }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'msg_1',
          type: 'agent_message',
          text: 'I researched Stripe interview trends and will now output the structured JSON plan.',
        },
      }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'msg_2',
          type: 'agent_message',
          text: JSON.stringify({
            title: 'Stripe Codex Plan',
            targetCompany: 'Stripe',
            why: 'Practical string & state problems',
            researchSummary: 'Stripe emphasizes practical parsing and clean APIs.',
            dueDate: '',
            problems: [
              {
                leetcodeNumber: 1,
                title: 'Two Sum',
                url: 'https://leetcode.com/problems/two-sum/',
                difficulty: 'Easy',
                topics: ['Array'],
                companies: ['Stripe'],
              },
              {
                leetcodeNumber: 2483,
                title: 'Minimum Penalty for a Shop',
                url: 'https://leetcode.com/problems/minimum-penalty-for-a-shop/',
                difficulty: 'Medium',
                topics: [],
                companies: ['Stripe'],
              },
            ],
            agentChecklist: ['HTTP log parser drill'],
          }),
        },
      }),
    ];

    child.stdout.write(`${lines.join('\n')}\n`);
    child.emit('close', 0, null);
    await handle.finished;

    // Temp schema file must be cleaned up after completion
    await expect(fs.access(schemaFilePath)).rejects.toThrow();

    expect(events.some((e) => e.type === 'progress' && e.searchQuery === 'Stripe OA patterns')).toBe(true);
    expect(events.some((e) => e.type === 'progress' && e.searchQuery === 'Stripe SWE coding round')).toBe(true);

    const appliedIdx = events.findIndex((e) => e.type === 'applied');
    const doneIdx = events.findIndex((e) => e.type === 'done');
    expect(appliedIdx).toBeGreaterThan(-1);
    expect(appliedIdx).toBeLessThan(doneIdx);

    const applied = events[appliedIdx];
    expect(applied.type === 'applied' && applied).toMatchObject({
      reusedProblemIds: [solved.id],
      solvedBeforeProblemIds: [solved.id],
      createdProblemIds: [deterministicUuid('problem:lc:2483')],
      searchQueries: [
        'Stripe LeetCode questions',
        'Stripe OA patterns',
        'Stripe SWE coding round',
      ],
    });
    const savedPlan = await store.getStudyPlan(applied.type === 'applied' ? applied.studyPlanId! : '');
    expect(savedPlan.searchQueries).toEqual([
      'Stripe LeetCode questions',
      'Stripe OA patterns',
      'Stripe SWE coding round',
    ]);
  });

  it('handles codex turn.failed / error JSON unwrapping and cleans up temp schema file', async () => {
    const queue: Array<{ child: MockChild; schemaPath: string }> = [];
    const runner = new CliRunner({
      workspaceDir: tempDir,
      store,
      resolveBinaryFn: async (bin) => `/fake/${bin}`,
      spawnFn: (_cmd, args) => {
        const child = createMockChild();
        const idx = args.indexOf('--output-schema');
        queue.push({ child, schemaPath: idx >= 0 ? args[idx + 1] : '' });
        return child as unknown as ChildProcess;
      },
    });

    // 1) turn.failed with nested JSON error string
    const ev1: CliStreamEvent[] = [];
    const h1 = await runner.startRun('codex', { mode: 'freeform', prompt: 'x' }, (e) => ev1.push(e));
    queue[0].child.stdout.write(
      `${JSON.stringify({
        type: 'turn.failed',
        error: { message: JSON.stringify({ error: { message: 'Rate limit exceeded' } }) },
      })}\n`,
    );
    queue[0].child.emit('close', 1, null);
    await h1.finished;
    expect(ev1.some((e) => e.type === 'error' && e.message === 'Rate limit exceeded')).toBe(true);
    expect(ev1.some((e) => e.type === 'applied')).toBe(false);
    await expect(fs.access(queue[0].schemaPath)).rejects.toThrow();

    // 2) error event with plain message
    const ev2: CliStreamEvent[] = [];
    const h2 = await runner.startRun('codex', { mode: 'freeform', prompt: 'x' }, (e) => ev2.push(e));
    queue[1].child.stdout.write(`${JSON.stringify({ type: 'error', message: 'Auth token expired' })}\n`);
    queue[1].child.emit('close', 1, null);
    await h2.finished;
    expect(ev2.some((e) => e.type === 'error' && e.message === 'Auth token expired')).toBe(true);
    await expect(fs.access(queue[1].schemaPath)).rejects.toThrow();
  });

  it('emits error on denied_actions, result ERROR status, or missing structured_output even on exit 0', async () => {
    const queue: MockChild[] = [];
    const runner = new CliRunner({
      workspaceDir: tempDir,
      store,
      resolveBinaryFn: async (bin) => `/fake/${bin}`,
      spawnFn: () => {
        const c = createMockChild();
        queue.push(c);
        return c as unknown as ChildProcess;
      },
    });

    // 1) denied_actions
    const ev1: CliStreamEvent[] = [];
    const h1 = await runner.startRun('antigravity', { mode: 'freeform', prompt: 'x' }, (e) => ev1.push(e));
    queue[0].stdout.write(`${JSON.stringify({ event: 'result', result: { status: 'SUCCESS', denied_actions: [{ action: 'command', display_name: 'Bash' }] } })}\n`);
    queue[0].emit('close', 0, null);
    await h1.finished;
    expect(ev1.some((e) => e.type === 'error' && /Bash/i.test(e.message))).toBe(true);
    expect(ev1.some((e) => e.type === 'applied')).toBe(false);

    // 2) status ERROR
    const ev2: CliStreamEvent[] = [];
    const h2 = await runner.startRun('antigravity', { mode: 'freeform', prompt: 'x' }, (e) => ev2.push(e));
    queue[1].stdout.write(`${JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'Quota exceeded' } })}\n`);
    queue[1].emit('close', 0, null);
    await h2.finished;
    expect(ev2.some((e) => e.type === 'error' && e.message.includes('Quota exceeded'))).toBe(true);

    // 3) exit 0 with no structured_output
    const ev3: CliStreamEvent[] = [];
    const h3 = await runner.startRun('antigravity', { mode: 'freeform', prompt: 'x' }, (e) => ev3.push(e));
    queue[2].emit('close', 0, null);
    await h3.finished;
    expect(ev3.some((e) => e.type === 'error' && /structured JSON/i.test(e.message))).toBe(true);
  });

  it('enforces 409 lock, cancel, timeoutMs, child error -> done, and 400 on missing binary', async () => {
    const children: MockChild[] = [];
    let emitCloseOnKill = true;
    const runner = new CliRunner({
      workspaceDir: tempDir,
      store,
      timeoutMs: 40,
      resolveBinaryFn: async (bin) => `/fake/${bin}`,
      spawnFn: () => {
        const c = createMockChild(emitCloseOnKill);
        children.push(c);
        return c as unknown as ChildProcess;
      },
    });

    // Lock + cancel
    const h1 = await runner.startRun('codex', { mode: 'freeform', prompt: 'run' }, () => {});
    await expect(runner.startRun('antigravity', { mode: 'freeform', prompt: 'run2' }, () => {})).rejects.toMatchObject({ statusCode: 409 });
    h1.cancel();
    await h1.finished;
    expect(children[0].kill).toHaveBeenCalledWith('SIGTERM');

    // Timeout on hung child that never emits close
    emitCloseOnKill = false;
    const timeoutEvents: CliStreamEvent[] = [];
    const h2 = await runner.startRun('antigravity', { mode: 'study-plan', targetCompany: 'Apple' }, (e) => timeoutEvents.push(e));
    await h2.finished;
    expect(children[1].kill).toHaveBeenCalled();
    expect(timeoutEvents.some((e) => e.type === 'error' && /timed out/i.test(e.message))).toBe(true);
    expect(timeoutEvents.some((e) => e.type === 'done')).toBe(true);

    // Spawn error emits error + done
    const errEvents: CliStreamEvent[] = [];
    const h3 = await runner.startRun('codex', { mode: 'freeform', prompt: 'err' }, (e) => errEvents.push(e));
    children[2].emit('error', new Error('ENOENT'));
    await h3.finished;
    expect(errEvents.some((e) => e.type === 'error' && e.message === 'ENOENT')).toBe(true);
    expect(errEvents.some((e) => e.type === 'done')).toBe(true);

    // Missing binary throws 400
    const missingRunner = new CliRunner({ resolveBinaryFn: async () => undefined });
    await expect(missingRunner.startRun('antigravity', { mode: 'freeform', prompt: 'hi' }, () => {})).rejects.toMatchObject({ statusCode: 400 });
  });
});
