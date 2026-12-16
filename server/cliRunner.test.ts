import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { CliStreamEvent } from '../shared/types';
import {
  buildCliPrompt,
  CliRunner,
  getCliProviderConfigs,
} from './cliRunner';

interface FakeChild extends EventEmitter {
  stdout: PassThrough;
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
}

function createFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = vi.fn(() => {
    child.emit('close', null, 'SIGTERM');
    return true;
  });
  return child;
}

describe('buildCliPrompt', () => {
  it('builds a structured study-plan prompt with custom instructions', () => {
    const prompt = buildCliPrompt({
      mode: 'study-plan',
      targetCompany: 'Stripe',
      roleTitle: 'SWE Intern',
      dueDate: '2027-02-01',
      jobDescription: 'Focus on API design, graphs, and hash maps.',
      customInstructions: 'Keep it under 12 problems and prefer Python notes.',
    });

    expect(prompt).toContain('Read AGENT.md and data/problems.json');
    expect(prompt).toContain('Target Company: Stripe');
    expect(prompt).toContain('Role / Level: SWE Intern');
    expect(prompt).toContain('Due Date: 2027-02-01');
    expect(prompt).toContain('Focus on API design, graphs, and hash maps.');
    expect(prompt).toContain('Additional custom instructions from the user');
    expect(prompt).toContain('Keep it under 12 problems and prefer Python notes.');
  });

  it('builds a freeform prompt and omits custom instructions when blank', () => {
    const prompt = buildCliPrompt({
      mode: 'freeform',
      prompt: 'Add 5 binary search problems',
      customInstructions: '   ',
    });

    expect(prompt).toContain('Add 5 binary search problems');
    expect(prompt).not.toContain('Additional custom instructions');
  });

  it('throws 400 when required fields are empty', () => {
    expect(() =>
      buildCliPrompt({ mode: 'study-plan', targetCompany: '  ' }),
    ).toThrow(/Provide at least/);

    expect(() =>
      buildCliPrompt({ mode: 'freeform', prompt: '' }),
    ).toThrow(/Prompt is required/);
  });
});

describe('getCliProviderConfigs', () => {
  it('maps each provider to its expected binary, route, and non-interactive args', () => {
    const configs = getCliProviderConfigs();

    expect(configs.antigravity.route).toBe('/api/cli/antigravity');
    expect(configs.antigravity.buildArgs('hello')).toEqual([
      '-p',
      'hello',
      '--mode',
      'accept-edits',
    ]);

    expect(configs.codex.route).toBe('/api/cli/codex');
    expect(configs.codex.buildArgs('hello')).toEqual([
      'exec',
      '--sandbox',
      'workspace-write',
      '--ask-for-approval',
      'never',
      'hello',
    ]);

    expect(configs.claude.route).toBe('/api/cli/claude');
    expect(configs.claude.buildArgs('hello')).toEqual([
      '-p',
      'hello',
      '--permission-mode',
      'acceptEdits',
    ]);
  });
});

describe('CliRunner', () => {
  it('reports availability for all three providers', async () => {
    const runner = new CliRunner({
      resolveBinaryFn: async (bin) =>
        bin === 'agy' ? '/usr/local/bin/agy' : undefined,
    });

    const statuses = await runner.getStatuses();
    expect(statuses).toHaveLength(3);
    expect(statuses.find((s) => s.id === 'antigravity')).toMatchObject({
      available: true,
      resolvedPath: '/usr/local/bin/agy',
      route: '/api/cli/antigravity',
    });
    expect(statuses.find((s) => s.id === 'codex')?.available).toBe(false);
    expect(statuses.find((s) => s.id === 'claude')?.available).toBe(false);
  });

  it('streams stdout/stderr/done events and enforces single concurrent run', async () => {
    const fakeChild = createFakeChild();
    const spawnFn = vi.fn(() => fakeChild as unknown as ChildProcess);

    const runner = new CliRunner({
      workspaceDir: '/tmp/workspace',
      spawnFn,
      resolveBinaryFn: async (bin) => `/mock/bin/${bin}`,
    });

    const events: CliStreamEvent[] = [];
    const handle = await runner.startRun(
      'codex',
      {
        mode: 'freeform',
        prompt: 'Add Two Sum',
        customInstructions: 'Always add complexity notes',
      },
      (event) => events.push(event),
    );

    expect(runner.isBusy()).toBe(true);
    expect(spawnFn).toHaveBeenCalledWith(
      '/mock/bin/codex',
      expect.arrayContaining([
        'exec',
        '--sandbox',
        'workspace-write',
        '--ask-for-approval',
        'never',
      ]),
      expect.objectContaining({ cwd: '/tmp/workspace', shell: false }),
    );

    // Second concurrent run should fail with 409
    await expect(
      runner.startRun('claude', { mode: 'freeform', prompt: 'Hello' }, () => {}),
    ).rejects.toMatchObject({ statusCode: 409 });

    fakeChild.stdout.write('Created problem\n');
    fakeChild.stderr.write('minor warning\n');
    fakeChild.emit('close', 0, null);

    await handle.finished;
    expect(runner.isBusy()).toBe(false);
    expect(events[0]).toMatchObject({ type: 'start', provider: 'codex' });
    expect(events).toContainEqual({ type: 'stdout', chunk: 'Created problem\n' });
    expect(events).toContainEqual({ type: 'stderr', chunk: 'minor warning\n' });
    expect(events.at(-1)).toEqual({ type: 'done', exitCode: 0, signal: null });
  });

  it('cancels a running process with SIGTERM', async () => {
    const fakeChild = createFakeChild();
    const runner = new CliRunner({
      spawnFn: () => fakeChild as unknown as ChildProcess,
      resolveBinaryFn: async (bin) => `/mock/bin/${bin}`,
    });

    const events: CliStreamEvent[] = [];
    const handle = await runner.startRun(
      'claude',
      { mode: 'freeform', prompt: 'Long task' },
      (e) => events.push(e),
    );

    handle.cancel();
    await handle.finished;

    expect(fakeChild.kill).toHaveBeenCalledWith('SIGTERM');
    expect(runner.isBusy()).toBe(false);
    expect(events.at(-1)).toEqual({
      type: 'done',
      exitCode: null,
      signal: 'SIGTERM',
    });
  });

  it('throws 400 when requested CLI binary is missing', async () => {
    const runner = new CliRunner({
      resolveBinaryFn: async () => undefined,
    });

    await expect(
      runner.startRun('codex', { mode: 'freeform', prompt: 'Hi' }, () => {}),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});
