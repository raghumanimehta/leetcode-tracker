import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  CliProviderId,
  CliProviderStatus,
  CliRunRequest,
  CliStreamEvent,
} from '../shared/types';
import { StoreError } from './store';

export interface CliProviderConfig {
  id: CliProviderId;
  label: string;
  binary: string;
  route: string;
  buildArgs: (prompt: string) => string[];
}

export const CLI_PROVIDER_ORDER: CliProviderId[] = [
  'antigravity',
  'codex',
  'claude',
];

export function getCliProviderConfigs(): Record<CliProviderId, CliProviderConfig> {
  return {
    antigravity: {
      id: 'antigravity',
      label: 'Antigravity CLI',
      binary: process.env.AGY_CLI_BIN?.trim() || 'agy',
      route: '/api/cli/antigravity',
      buildArgs: (prompt) => ['-p', prompt, '--mode', 'accept-edits'],
    },
    codex: {
      id: 'codex',
      label: 'Codex CLI',
      binary: process.env.CODEX_CLI_BIN?.trim() || 'codex',
      route: '/api/cli/codex',
      buildArgs: (prompt) => [
        'exec',
        '--sandbox',
        'workspace-write',
        '--ask-for-approval',
        'never',
        prompt,
      ],
    },
    claude: {
      id: 'claude',
      label: 'Claude Code CLI',
      binary: process.env.CLAUDE_CLI_BIN?.trim() || 'claude',
      route: '/api/cli/claude',
      buildArgs: (prompt) => ['-p', prompt, '--permission-mode', 'acceptEdits'],
    },
  };
}

export const CLI_ROUTE_MAP: Record<string, CliProviderId> = {
  '/api/cli/antigravity': 'antigravity',
  '/api/cli/codex': 'codex',
  '/api/cli/claude': 'claude',
};

export async function resolveExecutable(
  binary: string,
): Promise<string | undefined> {
  const isPathLike = binary.includes('/') || binary.includes('\\');
  if (isPathLike) {
    try {
      const stat = await fs.stat(binary);
      if (stat.isFile()) {
        await fs.access(binary, fsConstants.X_OK);
        return binary;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  const home = os.homedir();
  const pathDirs = (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter(Boolean);
  const fallbackDirs = [
    path.join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.npm-global', 'bin'),
  ];
  const candidateDirs = Array.from(new Set([...pathDirs, ...fallbackDirs]));

  for (const dir of candidateDirs) {
    const candidate = path.join(dir, binary);
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile()) {
        await fs.access(candidate, fsConstants.X_OK);
        return candidate;
      }
    } catch {
      // continue searching
    }
  }

  return undefined;
}

export function buildCliPrompt(input: CliRunRequest): string {
  if (!input || (input.mode !== 'study-plan' && input.mode !== 'freeform')) {
    throw new StoreError(400, 'mode must be "study-plan" or "freeform"');
  }

  const customInstructions =
    typeof input.customInstructions === 'string'
      ? input.customInstructions.trim()
      : '';

  let basePrompt: string;

  if (input.mode === 'study-plan') {
    const targetCompany =
      typeof input.targetCompany === 'string' ? input.targetCompany.trim() : '';
    const roleTitle =
      typeof input.roleTitle === 'string' ? input.roleTitle.trim() : '';
    const dueDate =
      typeof input.dueDate === 'string' ? input.dueDate.trim() : '';
    const jobDescription =
      typeof input.jobDescription === 'string'
        ? input.jobDescription.trim()
        : '';

    if (!targetCompany && !roleTitle && !jobDescription) {
      throw new StoreError(
        400,
        'Provide at least a target company, role title, or job description',
      );
    }

    const details: string[] = [];
    if (targetCompany) details.push(`- Target Company: ${targetCompany}`);
    if (roleTitle) details.push(`- Role / Level: ${roleTitle}`);
    if (dueDate) details.push(`- Due Date: ${dueDate}`);
    if (jobDescription) {
      details.push(`- Job Description / Context:\n${jobDescription}`);
    }

    basePrompt = [
      'Read AGENT.md and data/problems.json in this repository.',
      'I am preparing for the following role/interview:',
      details.join('\n'),
      '',
      'Follow the workflow in AGENT.md carefully:',
      '1. Inspect data/problems.json first and reuse existing problem UUIDs wherever a problem already exists (never duplicate problems or overwrite solved/notes).',
      '2. Add any new recommended problems to data/problems.json with valid UUID v4 IDs.',
      '3. Create a tailored study plan file at data/study-plans/<plan-uuid>.json with valid UUID v4 IDs and relevant non-LeetCode prep items.',
      '4. Print a clear summary of the plan created, noting which problems were already solved before vs. new.',
    ].join('\n');
  } else {
    const prompt =
      typeof input.prompt === 'string' ? input.prompt.trim() : '';
    if (!prompt) {
      throw new StoreError(400, 'Prompt is required for freeform mode');
    }

    basePrompt = [
      'Read AGENT.md in this repository and inspect data/problems.json and data/study-plans/ as needed.',
      'Preserve all JSON schemas, 2-space formatting, and UUID v4 invariants documented in AGENT.md and shared/types.ts.',
      '',
      'User request:',
      prompt,
    ].join('\n');
  }

  if (customInstructions) {
    return `${basePrompt}\n\nAdditional custom instructions from the user (follow these carefully):\n${customInstructions}`;
  }

  return basePrompt;
}

export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: {
    cwd: string;
    stdio: ['ignore', 'pipe', 'pipe'];
    shell: false;
    env: NodeJS.ProcessEnv;
  },
) => ChildProcess;

export interface CliRunnerOptions {
  workspaceDir?: string;
  spawnFn?: SpawnFn;
  resolveBinaryFn?: (binary: string) => Promise<string | undefined>;
}

export interface CliRunHandle {
  cancel: () => void;
  finished: Promise<void>;
}

export class CliRunner {
  private readonly workspaceDir: string;
  private readonly spawnFn: SpawnFn;
  private readonly resolveBinaryFn: (
    binary: string,
  ) => Promise<string | undefined>;
  private activeChild: ChildProcess | null = null;

  constructor(options: CliRunnerOptions = {}) {
    this.workspaceDir = options.workspaceDir ?? process.cwd();
    this.spawnFn =
      options.spawnFn ??
      ((command, args, spawnOptions) => spawn(command, args, spawnOptions));
    this.resolveBinaryFn = options.resolveBinaryFn ?? resolveExecutable;
  }

  isBusy(): boolean {
    return this.activeChild !== null;
  }

  async getStatuses(): Promise<CliProviderStatus[]> {
    const configs = getCliProviderConfigs();
    return Promise.all(
      CLI_PROVIDER_ORDER.map(async (id) => {
        const config = configs[id];
        const resolvedPath = await this.resolveBinaryFn(config.binary);
        return {
          id: config.id,
          label: config.label,
          binary: config.binary,
          route: config.route,
          available: Boolean(resolvedPath),
          ...(resolvedPath ? { resolvedPath } : {}),
        };
      }),
    );
  }

  async startRun(
    provider: CliProviderId,
    input: CliRunRequest,
    onEvent: (event: CliStreamEvent) => void,
  ): Promise<CliRunHandle> {
    if (this.activeChild !== null) {
      throw new StoreError(
        409,
        'Another CLI run is already in progress. Cancel it or wait for it to finish.',
      );
    }

    const prompt = buildCliPrompt(input);
    const configs = getCliProviderConfigs();
    const config = configs[provider];
    const resolvedPath = await this.resolveBinaryFn(config.binary);

    if (!resolvedPath) {
      throw new StoreError(
        400,
        `${config.label} ('${config.binary}') was not found on PATH. Install it or choose another CLI.`,
      );
    }

    const args = config.buildArgs(prompt);
    const child = this.spawnFn(resolvedPath, args, {
      cwd: this.workspaceDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      env: process.env,
    });

    this.activeChild = child;

    onEvent({
      type: 'start',
      provider,
      command: config.binary,
      args,
    });

    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      if (this.activeChild === child) {
        this.activeChild = null;
      }
    };

    const finished = new Promise<void>((resolve) => {
      child.stdout?.on('data', (chunk: Buffer | string) => {
        onEvent({ type: 'stdout', chunk: chunk.toString() });
      });

      child.stderr?.on('data', (chunk: Buffer | string) => {
        onEvent({ type: 'stderr', chunk: chunk.toString() });
      });

      child.on('error', (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        onEvent({ type: 'error', message: err.message });
        resolve();
      });

      child.on('close', (exitCode, signal) => {
        if (settled) return;
        settled = true;
        cleanup();
        onEvent({
          type: 'done',
          exitCode: exitCode ?? null,
          signal: signal ?? null,
        });
        resolve();
      });
    });

    const cancel = () => {
      if (settled) return;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore if already exited
      }
      killTimer = setTimeout(() => {
        if (!settled) {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, 3000);
      killTimer.unref?.();
    };

    return { cancel, finished };
  }
}
