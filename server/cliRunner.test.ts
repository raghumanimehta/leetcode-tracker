import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliStreamEvent } from '../shared/types';
import { buildCliPrompt, CliRunner, getCliProviderConfigs } from './cliRunner';
import { deterministicUuid } from './planApplier';
import { LocalStore } from './store';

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
  it('builds antigravity study-plan and freeform prompts with guardrails, onlyUnsolved, and customInstructions', () => {
    const prompt = buildCliPrompt(
      {
        mode: 'study-plan',
        targetCompany: 'Stripe',
        roleTitle: 'SWE Intern',
        dueDate: '2027-02-01',
        onlyUnsolved: true,
        customInstructions: 'Max 10 problems',
      },
      {
        provider: 'antigravity',
        existingProblems: {
          '11111111-1111-4111-8111-111111111111': {
            id: '11111111-1111-4111-8111-111111111111',
            leetcodeNumber: 1,
            title: 'Two Sum',
            url: 'https://leetcode.com/problems/two-sum/',
            topics: ['Array'],
            companies: [],
            solved: true,
            revise: false,
            notes: '',
            updatedAt: '',
          },
        },
      },
    );

    expect(prompt).toContain('Target Company: Stripe');
    expect(prompt).toContain('Do NOT edit files or run shell commands');
    expect(prompt).toContain('NOT solved yet');
    expect(prompt).toContain('Max 10 problems');
    expect(prompt).toContain('LC #1 Two Sum (solved)');

    const free = buildCliPrompt(
      { mode: 'freeform', prompt: 'Add 5 DP problems', customInstructions: '  ' },
      { provider: 'antigravity' },
    );
    expect(free).toContain('Add 5 DP problems');
    expect(free).not.toContain('Additional custom instructions');
  });

  it('throws 400 on missing required fields and exposes expected provider configs', () => {
    expect(() => buildCliPrompt({ mode: 'study-plan' })).toThrow(/Provide at least/);
    expect(() => buildCliPrompt({ mode: 'freeform', prompt: '  ' })).toThrow(/Prompt is required/);

    const configs = getCliProviderConfigs();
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
    expect(configs.codex.buildArgs('hi')).toEqual(
      expect.arrayContaining(['exec', '--sandbox', 'workspace-write', '-c', 'approval_policy="never"']),
    );
    expect(configs.claude.route).toBe('/api/cli/claude');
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

  it('reports availability for all 3 providers', async () => {
    const runner = new CliRunner({
      resolveBinaryFn: async (bin) => (bin === 'agy' ? '/usr/local/bin/agy' : undefined),
    });
    const statuses = await runner.getStatuses();
    expect(statuses.map((s) => [s.id, s.available])).toEqual([
      ['antigravity', true],
      ['codex', false],
      ['claude', false],
    ]);
  });

  it('parses split real agy NDJSON chunks, tracks searches, applies to store, and emits applied before done', async () => {
    const solved = await store.createProblem({
      leetcodeNumber: 200,
      title: 'Number of Islands',
      url: 'https://leetcode.com/problems/number-of-islands/',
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
            { leetcodeNumber: 200, title: 'Number of Islands', url: 'https://leetcode.com/problems/number-of-islands/' },
            { leetcodeNumber: 2483, title: 'Minimum Penalty for a Shop', url: 'https://leetcode.com/problems/minimum-penalty-for-a-shop/', difficulty: 'Medium' },
          ],
          otherItems: [],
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
    await expect(runner.startRun('claude', { mode: 'freeform', prompt: 'run2' }, () => {})).rejects.toMatchObject({ statusCode: 409 });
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
