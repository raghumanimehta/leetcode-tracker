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
  displayCommand: string;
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
  const resolveBin = (id: CliProviderId, fallback: string) =>
    process.env[ENV_BIN_KEYS[id]]?.trim() || fallback;

  const agy = resolveBin('antigravity', 'agy');
  const codex = resolveBin('codex', 'codex');
  const claude = resolveBin('claude', 'claude');

  return {
    antigravity: {
      id: 'antigravity',
      label: 'Antigravity CLI',
      binary: agy,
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
      displayCommand: `${agy} -p <prompt> --disable-slash-commands --output-format stream-json --json-schema <schema> --print-timeout 5m`,
    },
    codex: {
      id: 'codex',
      label: 'Codex CLI',
      binary: codex,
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
      displayCommand: `${codex} exec --sandbox workspace-write --color never --ephemeral -c 'approval_policy="never"' <prompt>`,
    },
    claude: {
      id: 'claude',
      label: 'Claude Code CLI',
      binary: claude,
      route: '/api/cli/claude',
      buildArgs: (prompt) => ['-p', prompt, '--permission-mode', 'acceptEdits'],
      displayCommand: `${claude} -p <prompt> --permission-mode acceptEdits`,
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
  const dirs = Array.from(
    new Set([
      ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean),
      path.join(home, '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      path.join(home, '.npm-global', 'bin'),
    ]),
  );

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
    if (input.onlyUnsolved) {
      details.push(
        '- Filter: ONLY include problems the user has NOT solved yet (exclude every problem marked `solved`).',
      );
    }
    if (jobDescription) {
      details.push(`- Job Description / Context:\n${jobDescription}`);
    }

    if (isAgy) {
      sections.push(
        [
          'You are a technical interview prep advisor creating a tailored LeetCode study plan.',
          'Research and explore high-signal LeetCode problems for this target company and role (use search_web if helpful to verify current interview trends, problem numbers, and canonical LeetCode URLs). Do NOT limit your recommendations to already-tracked problems — prioritize discovering the highest-value problems for this interview.',
          '',
          'Do NOT edit files or run shell commands. Return only the structured JSON matching the provided schema — the application backend will deterministically reconcile problems, generate UUIDs, and save changes.',
          '',
          'Target interview details:',
          details.join('\n'),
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
          details.join('\n'),
          '',
          'Follow the workflow in AGENT.md carefully:',
          '1. Inspect data/problems.json first and reuse existing problem UUIDs wherever a problem already exists (never duplicate problems or overwrite solved/notes).',
          '2. Add any new recommended problems to data/problems.json with valid UUID v4 IDs and empty notes.',
          '3. Create a tailored study plan file at data/study-plans/<plan-uuid>.json with valid UUID v4 IDs and relevant non-LeetCode prep items.',
          '4. Print a clear summary of the plan created, noting which problems were already solved before vs. new.',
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
          'Research and explore high-signal LeetCode problems as needed (use search_web if helpful to verify problem numbers, canonical LeetCode URLs, topics, and patterns). Do NOT limit yourself to already-tracked problems when the request asks to discover or add problems.',
          '',
          'Do NOT edit files or run shell commands. Return only the structured JSON matching the provided schema — the application backend will deterministically reconcile problems, generate UUIDs, and save changes.',
          'In `researchSummary`, briefly explain what you researched and how you arrived at your chosen additions, updates, or study plan.',
          '',
          'User request:',
          prompt,
        ].join('\n'),
      );
    } else {
      sections.push(
        [
          'Read AGENT.md in this repository and inspect data/problems.json and data/study-plans/ as needed.',
          'Preserve all JSON schemas, 2-space formatting, and UUID v4 invariants documented in AGENT.md and shared/types.ts.',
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
    const existingContext = formatExistingProblemsContext(
      options?.existingProblems,
    );
    if (existingContext) sections.push(existingContext);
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

function extractSearchQuery(step: Record<string, unknown>): string | undefined {
  const toolInfo = step.tool_info as Record<string, unknown> | undefined;
  const nestedQuery = (toolInfo?.parameters as Record<string, unknown> | undefined)
    ?.query;
  if (typeof nestedQuery === 'string' && nestedQuery.trim()) {
    return nestedQuery.trim();
  }
  const directArgs = (step.args ?? step.input) as
    | Record<string, unknown>
    | undefined;
  if (typeof directArgs?.query === 'string' && directArgs.query.trim()) {
    return directArgs.query.trim();
  }
  return undefined;
}

function parseJsonResponseText(text: string): unknown {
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

function formatDeniedActionsMessage(deniedActions: unknown[]): string {
  const details = deniedActions
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      if (entry && typeof entry === 'object') {
        const rec = entry as Record<string, unknown>;
        const tool = rec.display_name ?? rec.action ?? rec.tool_name ?? rec.name;
        const reason = rec.reason ?? rec.message;
        if (tool && reason) return `${String(tool)} (${String(reason)})`;
        if (tool) return String(tool);
      }
      return JSON.stringify(entry);
    })
    .join(', ');
  return `Antigravity CLI denied action(s): ${details}`;
}

export class CliRunner {
  private readonly workspaceDir: string;
  private readonly store?: LocalStore;
  private readonly timeoutMs: number;
  private readonly spawnFn: SpawnFn;
  private readonly resolveBinaryFn: (
    binary: string,
  ) => Promise<string | undefined>;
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

    let existingProblems: ProblemsMap | undefined;
    if (provider === 'antigravity' && this.store) {
      existingProblems = await this.store.getProblems().catch(() => undefined);
    }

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

    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    if (provider === 'claude') {
      delete childEnv.CLAUDECODE;
    }

    const args = config.buildArgs(prompt, input.mode);
    const useDetached = process.platform !== 'win32';
    const child = this.spawnFn(resolvedPath, args, {
      cwd: this.workspaceDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      env: childEnv,
      detached: useDetached,
    });

    this.activeChild = child;

    onEvent({
      type: 'start',
      provider,
      command: config.binary,
      displayCommand: config.displayCommand,
    });

    let settled = false;
    let timedOut = false;
    let childExited = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    let runTimeout: ReturnType<typeof setTimeout> | null = null;
    let resolveFinished: (() => void) | null = null;

    let ndjsonBuffer = '';
    let structuredOutput: unknown = undefined;
    let resultError: string | null = null;
    const seenStepIds = new Set<string>();
    const searchQueries: string[] = [];

    const terminateChild = (signal: NodeJS.Signals) => {
      if (useDetached && typeof child.pid === 'number' && child.pid > 0) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch {
          // fall back to direct kill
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
      if (this.activeChild === child) {
        this.activeChild = null;
      }
    };

    const scheduleForceKill = () => {
      if (killTimer) return;
      killTimer = setTimeout(() => {
        if (!childExited) terminateChild('SIGKILL');
      }, 3000);
      killTimer.unref?.();
    };

    if (this.timeoutMs > 0) {
      runTimeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        timedOut = true;
        onEvent({
          type: 'error',
          message: `CLI run timed out after ${Math.max(1, Math.round(this.timeoutMs / 1000))}s.`,
        });
        terminateChild('SIGTERM');
        scheduleForceKill();
        cleanup(false);
        onEvent({ type: 'done', exitCode: null, signal: 'SIGTERM' });
        resolveFinished?.();
      }, this.timeoutMs);
      runTimeout.unref?.();
    }

    const handleAntigravityLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;

      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        // Preserve plain-text diagnostic lines so error details aren't blank
        onEvent({ type: 'stderr', chunk: `${line}\n` });
        return;
      }
      if (!parsed || typeof parsed !== 'object') return;

      const ev = parsed as Record<string, unknown>;
      const kind =
        typeof ev.event === 'string'
          ? ev.event
          : typeof ev.type === 'string'
            ? ev.type
            : '';

      if (kind === 'step_update') {
        const step =
          ev.step_update && typeof ev.step_update === 'object'
            ? (ev.step_update as Record<string, unknown>)
            : ev;

        if (step.step_type !== 'tool' || step.state !== 'ACTIVE') return;

        const rawKey = step.step_index ?? step.step_id;
        if (typeof rawKey === 'string' || typeof rawKey === 'number') {
          const key = String(rawKey);
          if (seenStepIds.has(key)) return;
          seenStepIds.add(key);
        }

        const toolName =
          typeof step.tool_name === 'string' ? step.tool_name : 'tool';

        if (toolName === 'search_web') {
          const query = extractSearchQuery(step);
          if (query && !searchQueries.includes(query)) {
            searchQueries.push(query);
          }
          onEvent({
            type: 'progress',
            stage: 'searching',
            message:
              searchQueries.length > 0
                ? `Researching interview patterns (${searchQueries.length} ${searchQueries.length === 1 ? 'search' : 'searches'})…`
                : 'Researching interview patterns…',
            ...(query ? { searchQuery: query } : {}),
          });
          onEvent({
            type: 'stdout',
            chunk: query ? `Searching web: ${query}\n` : 'Searching web...\n',
          });
        } else {
          onEvent({
            type: 'progress',
            stage: 'researching',
            message: 'Analyzing requirements…',
          });
          onEvent({ type: 'stdout', chunk: `Using ${toolName}...\n` });
        }
        return;
      }

      if (kind === 'result') {
        const res =
          ev.result && typeof ev.result === 'object'
            ? (ev.result as Record<string, unknown>)
            : ev;

        if (Array.isArray(res.denied_actions) && res.denied_actions.length > 0) {
          resultError = formatDeniedActionsMessage(res.denied_actions);
          onEvent({ type: 'error', message: resultError });
          return;
        }

        if (res.status === 'ERROR' || res.is_error === true) {
          const errMsg =
            typeof res.error === 'string'
              ? res.error
              : typeof res.response === 'string' && res.response.trim()
                ? res.response.trim()
                : 'Antigravity CLI returned an error result.';
          resultError = errMsg;
          onEvent({ type: 'error', message: resultError });
          return;
        }

        if (res.structured_output !== undefined && res.structured_output !== null) {
          structuredOutput = res.structured_output;
        } else if (typeof res.response === 'string' && res.response.trim()) {
          structuredOutput = parseJsonResponseText(res.response);
        }
      }
    };

    const finished = new Promise<void>((resolve) => {
      resolveFinished = resolve;

      child.stdout?.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        const text = chunk.toString();
        if (provider === 'antigravity') {
          ndjsonBuffer += text;
          const lines = ndjsonBuffer.split(/\r?\n/);
          ndjsonBuffer = lines.pop() ?? '';
          for (const line of lines) handleAntigravityLine(line);
          return;
        }
        onEvent({ type: 'stdout', chunk: text });
      });

      child.stderr?.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        onEvent({ type: 'stderr', chunk: chunk.toString() });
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

      child.on('close', (exitCode, signal) => {
        childExited = true;
        if (settled) {
          cleanup(true);
          return;
        }
        settled = true;

        void (async () => {
          try {
            if (provider === 'antigravity') {
              if (ndjsonBuffer.trim()) {
                handleAntigravityLine(ndjsonBuffer);
                ndjsonBuffer = '';
              }

              if (!timedOut && exitCode === 0 && !resultError) {
                if (structuredOutput !== undefined) {
                  if (this.store) {
                    try {
                      onEvent({
                        type: 'progress',
                        stage: 'applying',
                        message:
                          input.mode === 'study-plan'
                            ? 'Saving problems and creating your study plan…'
                            : 'Applying tracker updates…',
                      });
                      const applyResult =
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
                      onEvent({
                        type: 'stdout',
                        chunk: `${applyResult.summary}\n`,
                      });
                      onEvent({
                        type: 'applied',
                        ...applyResult,
                        ...(searchQueries.length > 0 ? { searchQueries } : {}),
                      });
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
                } else {
                  onEvent({
                    type: 'error',
                    message:
                      'Antigravity CLI finished without returning structured JSON output.',
                  });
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
        })();
      });
    });

    const cancel = () => {
      if (settled) return;
      terminateChild('SIGTERM');
      scheduleForceKill();
    };

    return { cancel, finished };
  }
}
