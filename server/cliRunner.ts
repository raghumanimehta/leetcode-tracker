import { spawn, type ChildProcess } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  CLI_PROVIDERS,
  type CliProviderId,
  type CliProviderStatus,
  type CliRunRequest,
  type CliStreamEvent,
  type CliTaskMode,
  type ProblemsMap,
  type ProposedFreeformActions,
  type ProposedStudyPlan,
} from '../shared/types';
import {
  applyFreeformActionsProposal,
  applyStudyPlanProposal,
  FREEFORM_ACTIONS_JSON_SCHEMA,
  STUDY_PLAN_JSON_SCHEMA,
} from './planApplier';
import { LocalStore, StoreError } from './store';

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

interface CliProviderConfig {
  id: CliProviderId;
  label: string;
  binary: string;
  route: string;
  buildArgs: (prompt: string, mode?: CliTaskMode) => string[];
}

const ENV_BIN_KEYS: Record<CliProviderId, string> = {
  antigravity: 'AGY_CLI_BIN',
  codex: 'CODEX_CLI_BIN',
  claude: 'CLAUDE_CLI_BIN',
};

export const CLI_ROUTE_MAP: Record<string, CliProviderId> = Object.fromEntries(
  CLI_PROVIDERS.map((p) => [p.route, p.id]),
);

export function getCliProviderConfigs(): Record<CliProviderId, CliProviderConfig> {
  return {
    antigravity: {
      id: 'antigravity',
      label: 'Antigravity CLI',
      binary: process.env[ENV_BIN_KEYS.antigravity]?.trim() || 'agy',
      route: '/api/cli/antigravity',
      buildArgs: (prompt, mode = 'study-plan') => [
        '-p',
        prompt,
        '--disable-slash-commands',
        '--output-format',
        'stream-json',
        '--json-schema',
        JSON.stringify(
          mode === 'freeform'
            ? FREEFORM_ACTIONS_JSON_SCHEMA
            : STUDY_PLAN_JSON_SCHEMA,
        ),
        '--print-timeout',
        '5m',
      ],
    },
    codex: {
      id: 'codex',
      label: 'Codex CLI',
      binary: process.env[ENV_BIN_KEYS.codex]?.trim() || 'codex',
      route: '/api/cli/codex',
      buildArgs: (prompt) => [
        'exec',
        '--sandbox',
        'workspace-write',
        '--color',
        'never',
        '--ephemeral',
        '-c',
        'approval_policy="never"',
        prompt,
      ],
    },
    claude: {
      id: 'claude',
      label: 'Claude Code CLI',
      binary: process.env[ENV_BIN_KEYS.claude]?.trim() || 'claude',
      route: '/api/cli/claude',
      buildArgs: (prompt) => ['-p', prompt, '--permission-mode', 'acceptEdits'],
    },
  };
}

async function isExecutableFile(candidate: string): Promise<boolean> {
  try {
    const stat = await fs.stat(candidate);
    if (!stat.isFile()) return false;
    await fs.access(candidate, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function resolveExecutable(binary: string): Promise<string | undefined> {
  if (binary.includes('/') || binary.includes('\\')) {
    return (await isExecutableFile(binary)) ? binary : undefined;
  }
  const home = os.homedir();
  const dirs = new Set([
    ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean),
    path.join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.npm-global', 'bin'),
  ]);
  for (const dir of dirs) {
    const candidate = path.join(dir, binary);
    if (await isExecutableFile(candidate)) return candidate;
  }
  return undefined;
}

function formatExistingProblemsContext(problems?: ProblemsMap): string {
  const entries = problems ? Object.values(problems) : [];
  if (entries.length === 0) return '';

  const lines = entries.map((p) => {
    const num = p.leetcodeNumber ? `LC #${p.leetcodeNumber} ` : '';
    const diff = p.difficulty ? ` [${p.difficulty}]` : '';
    const flags = [p.solved && 'solved', p.revise && 'revise'].filter(Boolean);
    const status = flags.length ? ` (${flags.join(', ')})` : '';
    const topics = p.topics.length ? ` — topics: ${p.topics.join(', ')}` : '';
    return `- ${num}${p.title}${diff}${status}${topics}`;
  });
  return [
    'Existing tracked problems (context only — include only if genuinely relevant, especially revise items; prioritize discovering the best problems for this role):',
    ...lines,
  ].join('\n');
}

export function buildCliPrompt(
  input: CliRunRequest,
  options?: { provider?: CliProviderId; existingProblems?: ProblemsMap },
): string {
  if (!input || (input.mode !== 'study-plan' && input.mode !== 'freeform')) {
    throw new StoreError(400, 'mode must be "study-plan" or "freeform"');
  }

  const isAgy = options?.provider === 'antigravity';
  const customInstructions =
    typeof input.customInstructions === 'string'
      ? input.customInstructions.trim()
      : '';
  const sections: string[] = [];

  if (input.mode === 'study-plan') {
    const company =
      typeof input.targetCompany === 'string' ? input.targetCompany.trim() : '';
    const role =
      typeof input.roleTitle === 'string' ? input.roleTitle.trim() : '';
    const due = typeof input.dueDate === 'string' ? input.dueDate.trim() : '';
    const jd =
      typeof input.jobDescription === 'string'
        ? input.jobDescription.trim()
        : '';

    if (!company && !role && !jd) {
      throw new StoreError(
        400,
        'Provide at least a target company, role title, or job description',
      );
    }

    const details: string[] = [];
    if (company) details.push(`- Target Company: ${company}`);
    if (role) details.push(`- Role / Level: ${role}`);
    if (due) details.push(`- Due Date: ${due}`);
    if (input.onlyUnsolved) {
      details.push(
        '- Filter: ONLY include problems the user has NOT solved yet (exclude every problem marked `solved`).',
      );
    }
    if (jd) details.push(`- Job Description / Context:\n${jd}`);

    if (isAgy) {
      sections.push(
        [
          'You are a technical interview prep advisor creating a tailored LeetCode study plan.',
          'Research and explore high-signal LeetCode problems for this target company and role (use search_web if helpful to verify current interview trends, problem numbers, and canonical LeetCode URLs). Do NOT limit your recommendations to already-tracked problems — prioritize discovering the highest-value problems for this interview.',
          '',
          'Do NOT edit files or run shell commands. Return only the structured JSON matching the provided schema — the application backend will deterministically reconcile problems, generate UUIDs, and save changes.',
          '',
          'Target interview details:',
          ...details,
          '',
          'Guidelines:',
          '- Include accurate LeetCode problem numbers, titles, canonical https://leetcode.com/problems/<slug>/ URLs, difficulties (Easy/Medium/Hard), topics, and actual known companies that ask each problem. Do NOT add default notes on LeetCode problems — leave problem notes empty for the user.',
          '- Provide a clear, actionable `why` explaining the prep strategy and relevant non-LeetCode `otherItems` (e.g., system design, behavioral, language fundamentals).',
          '- In `researchSummary`, concisely summarize what you researched and found about this company/role interview process and coding patterns, and explain how you arrived at this specific set of problems and prep items. Refer to problems as `LC #<number>` and title — never mention internal UUIDs.',
        ].join('\n'),
      );
    } else {
      sections.push(
        [
          'Read AGENT.md and data/problems.json in this repository.',
          'I am preparing for the following role/interview:',
          ...details,
          '',
          'Follow AGENT.md: reuse existing problem UUIDs without overwriting solved/notes, add new problems with empty notes and valid UUID v4 IDs, create data/study-plans/<plan-uuid>.json, and print a summary.',
        ].join('\n'),
      );
    }
  } else {
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
    if (!prompt) {
      throw new StoreError(400, 'Prompt is required for freeform mode');
    }

    if (isAgy) {
      sections.push(
        [
          'You are a technical interview prep assistant helping manage a LeetCode tracker.',
          'Research and explore high-signal LeetCode problems as needed (use search_web if helpful). Do NOT limit yourself to already-tracked problems when asked to discover or add problems.',
          '',
          'Do NOT edit files or run shell commands. Return only the structured JSON matching the provided schema — the backend will deterministically reconcile problems, generate UUIDs, and save changes.',
          'In `researchSummary`, briefly explain what you researched and how you arrived at your chosen additions, updates, or study plan.',
          '',
          'User request:',
          prompt,
        ].join('\n'),
      );
    } else {
      sections.push(
        [
          'Read AGENT.md in this repository and preserve all JSON schemas and UUID v4 invariants in data/problems.json and data/study-plans/.',
          '',
          'User request:',
          prompt,
        ].join('\n'),
      );
    }
  }

  if (customInstructions) {
    sections.push(
      `Additional custom instructions from the user (follow these carefully):\n${customInstructions}`,
    );
  }
  if (isAgy) {
    const ctx = formatExistingProblemsContext(options?.existingProblems);
    if (ctx) sections.push(ctx);
  }

  return sections.join('\n\n');
}

type SpawnFn = (
  command: string,
  args: readonly string[],
  options: {
    cwd: string;
    stdio: ['ignore', 'pipe', 'pipe'];
    shell: false;
    env: NodeJS.ProcessEnv;
    detached?: boolean;
  },
) => ChildProcess;

interface CliRunnerOptions {
  workspaceDir?: string;
  store?: LocalStore;
  timeoutMs?: number;
  spawnFn?: SpawnFn;
  resolveBinaryFn?: (binary: string) => Promise<string | undefined>;
}

interface CliRunHandle {
  cancel: () => void;
  finished: Promise<void>;
}

function parseJsonText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (!fence?.[1]) return undefined;
    try {
      return JSON.parse(fence[1].trim());
    } catch {
      return undefined;
    }
  }
}

function formatDeniedActions(denied: unknown[]): string {
  const names = denied.map((entry) => {
    if (typeof entry === 'string') return entry;
    if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>;
      return String(rec.display_name ?? rec.action ?? rec.name ?? 'tool');
    }
    return String(entry);
  });
  return `Antigravity CLI denied action(s): ${names.join(', ')}`;
}

export class CliRunner {
  private readonly workspaceDir: string;
  private readonly store?: LocalStore;
  private readonly timeoutMs: number;
  private readonly spawnFn: SpawnFn;
  private readonly resolveBinaryFn: (b: string) => Promise<string | undefined>;
  private activeChild: ChildProcess | null = null;

  constructor(options: CliRunnerOptions = {}) {
    this.workspaceDir = options.workspaceDir ?? process.cwd();
    this.store = options.store;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.spawnFn =
      options.spawnFn ??
      ((command, args, spawnOptions) => spawn(command, args, spawnOptions));
    this.resolveBinaryFn = options.resolveBinaryFn ?? resolveExecutable;
  }

  async getStatuses(): Promise<CliProviderStatus[]> {
    const configs = getCliProviderConfigs();
    return Promise.all(
      CLI_PROVIDERS.map(async ({ id }) => {
        const config = configs[id];
        const resolvedPath = await this.resolveBinaryFn(config.binary);
        const status: CliProviderStatus = {
          id: config.id,
          label: config.label,
          binary: config.binary,
          route: config.route,
          available: Boolean(resolvedPath),
        };
        if (resolvedPath) status.resolvedPath = resolvedPath;
        return status;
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

    const existingProblems =
      provider === 'antigravity' && this.store
        ? await this.store.getProblems().catch(() => undefined)
        : undefined;

    const prompt = buildCliPrompt(input, { provider, existingProblems });
    const config = getCliProviderConfigs()[provider];
    const resolvedPath = await this.resolveBinaryFn(config.binary);

    if (!resolvedPath) {
      throw new StoreError(
        400,
        `${config.label} ('${config.binary}') was not found on PATH. Install it or choose another CLI.`,
      );
    }
    if (this.activeChild !== null) {
      throw new StoreError(
        409,
        'Another CLI run is already in progress. Cancel it or wait for it to finish.',
      );
    }

    const env: NodeJS.ProcessEnv = { ...process.env };
    if (provider === 'claude') delete env.CLAUDECODE;

    const useDetached = process.platform !== 'win32';
    const child = this.spawnFn(resolvedPath, config.buildArgs(prompt, input.mode), {
      cwd: this.workspaceDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      env,
      detached: useDetached,
    });
    this.activeChild = child;

    onEvent({ type: 'start', provider, command: config.binary });

    let settled = false;
    let timedOut = false;
    let childExited = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    let runTimeout: ReturnType<typeof setTimeout> | null = null;

    let ndjsonBuffer = '';
    let structuredOutput: unknown = undefined;
    let resultError: string | null = null;
    const seenSteps = new Set<string>();
    const searchQueries: string[] = [];

    const terminate = (signal: NodeJS.Signals) => {
      if (useDetached && typeof child.pid === 'number' && child.pid > 0) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch {
          // fall back to direct child kill
        }
      }
      try {
        child.kill(signal);
      } catch {
        // ignore if already exited
      }
    };

    const cleanup = (clearKillTimer = true) => {
      if (runTimeout) {
        clearTimeout(runTimeout);
        runTimeout = null;
      }
      if (clearKillTimer && killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      if (this.activeChild === child) this.activeChild = null;
    };

    const scheduleForceKill = () => {
      if (killTimer) return;
      killTimer = setTimeout(() => {
        if (!childExited) terminate('SIGKILL');
      }, 3000);
      killTimer.unref?.();
    };

    const handleAgyLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;

      let parsed: Record<string, unknown>;
      try {
        const obj = JSON.parse(line);
        if (!obj || typeof obj !== 'object') return;
        parsed = obj as Record<string, unknown>;
      } catch {
        onEvent({ type: 'stderr', chunk: `${line}\n` });
        return;
      }

      if (parsed.event === 'step_update' && parsed.step_update && typeof parsed.step_update === 'object') {
        const step = parsed.step_update as Record<string, unknown>;
        if (step.step_type !== 'tool' || step.state !== 'ACTIVE') return;

        if (step.step_index !== undefined) {
          const key = String(step.step_index);
          if (seenSteps.has(key)) return;
          seenSteps.add(key);
        }

        if (step.tool_name === 'search_web') {
          const toolInfo = step.tool_info as Record<string, unknown> | undefined;
          const rawQuery = (toolInfo?.parameters as Record<string, unknown> | undefined)?.query;
          const query = typeof rawQuery === 'string' && rawQuery.trim() ? rawQuery.trim() : undefined;
          if (query && !searchQueries.includes(query)) searchQueries.push(query);

          const message =
            searchQueries.length > 0
              ? `Researching interview patterns (${searchQueries.length} ${searchQueries.length === 1 ? 'search' : 'searches'})…`
              : 'Researching interview patterns…';
          const progressEvent: CliStreamEvent = { type: 'progress', message };
          if (query) progressEvent.searchQuery = query;
          onEvent(progressEvent);
        } else {
          onEvent({ type: 'progress', message: 'Analyzing requirements…' });
        }
        return;
      }

      if (parsed.event === 'result' && parsed.result && typeof parsed.result === 'object') {
        const res = parsed.result as Record<string, unknown>;
        if (Array.isArray(res.denied_actions) && res.denied_actions.length > 0) {
          resultError = formatDeniedActions(res.denied_actions);
          onEvent({ type: 'error', message: resultError });
          return;
        }
        if (res.status === 'ERROR' || res.is_error === true) {
          if (typeof res.error === 'string') {
            resultError = res.error;
          } else if (typeof res.response === 'string' && res.response.trim()) {
            resultError = res.response.trim();
          } else {
            resultError = 'Antigravity CLI returned an error result.';
          }
          onEvent({ type: 'error', message: resultError });
          return;
        }
        if (res.structured_output !== undefined && res.structured_output !== null) {
          structuredOutput = res.structured_output;
        } else if (typeof res.response === 'string' && res.response.trim()) {
          structuredOutput = parseJsonText(res.response);
        }
      }
    };

    const finished = new Promise<void>((resolve) => {
      if (this.timeoutMs > 0) {
        runTimeout = setTimeout(() => {
          if (settled) return;
          settled = true;
          timedOut = true;
          onEvent({
            type: 'error',
            message: `CLI run timed out after ${Math.max(1, Math.round(this.timeoutMs / 1000))}s.`,
          });
          terminate('SIGTERM');
          scheduleForceKill();
          cleanup(false);
          onEvent({ type: 'done', exitCode: null, signal: 'SIGTERM' });
          resolve();
        }, this.timeoutMs);
        runTimeout.unref?.();
      }

      child.stdout?.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        const text = chunk.toString();
        if (provider !== 'antigravity') {
          onEvent({ type: 'stdout', chunk: text });
          return;
        }
        ndjsonBuffer += text;
        const lines = ndjsonBuffer.split(/\r?\n/);
        ndjsonBuffer = lines.pop() ?? '';
        for (const line of lines) handleAgyLine(line);
      });

      child.stderr?.on('data', (chunk: Buffer | string) => {
        if (!settled) onEvent({ type: 'stderr', chunk: chunk.toString() });
      });

      child.on('error', (err: Error) => {
        childExited = true;
        if (settled) {
          cleanup(true);
          return;
        }
        settled = true;
        cleanup(true);
        onEvent({ type: 'error', message: err.message });
        onEvent({ type: 'done', exitCode: null, signal: null });
        resolve();
      });

      child.on('close', async (exitCode, signal) => {
        childExited = true;
        if (settled) {
          cleanup(true);
          return;
        }
        settled = true;

        try {
          if (provider === 'antigravity') {
            if (ndjsonBuffer.trim()) {
              handleAgyLine(ndjsonBuffer);
              ndjsonBuffer = '';
            }
            if (!timedOut && exitCode === 0 && !resultError) {
              if (structuredOutput === undefined) {
                onEvent({
                  type: 'error',
                  message:
                    'Antigravity CLI finished without returning structured JSON output.',
                });
              } else if (this.store) {
                try {
                  onEvent({
                    type: 'progress',
                    message:
                      input.mode === 'study-plan'
                        ? 'Saving problems and creating your study plan…'
                        : 'Applying tracker updates…',
                  });
                  const applied =
                    input.mode === 'study-plan'
                      ? await applyStudyPlanProposal(
                          this.store,
                          structuredOutput as ProposedStudyPlan,
                          input.dueDate,
                          searchQueries,
                          Boolean(input.onlyUnsolved),
                        )
                      : await applyFreeformActionsProposal(
                          this.store,
                          structuredOutput as ProposedFreeformActions,
                          searchQueries,
                        );
                  onEvent({ type: 'applied', ...applied });
                } catch (err) {
                  onEvent({
                    type: 'error',
                    message:
                      err instanceof Error
                        ? err.message
                        : 'Failed to apply Antigravity CLI output.',
                  });
                }
              }
            }
          }
        } finally {
          cleanup(true);
          onEvent({
            type: 'done',
            exitCode: exitCode ?? null,
            signal: signal ?? null,
          });
          resolve();
        }
      });
    });

    return {
      cancel: () => {
        if (settled) return;
        terminate('SIGTERM');
        scheduleForceKill();
      },
      finished,
    };
  }
}
