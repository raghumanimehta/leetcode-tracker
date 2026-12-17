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
  CliTaskMode,
  ProblemsMap,
  ProposedFreeformActions,
  ProposedStudyPlan,
} from '../shared/types';
import {
  applyFreeformActionsProposal,
  applyStudyPlanProposal,
  FREEFORM_ACTIONS_JSON_SCHEMA,
  STUDY_PLAN_JSON_SCHEMA,
} from './planApplier';
import { LocalStore, StoreError } from './store';

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

export interface CliProviderConfig {
  id: CliProviderId;
  label: string;
  binary: string;
  route: string;
  buildArgs: (prompt: string, mode?: CliTaskMode) => string[];
  displayCommand: string;
}

export const CLI_PROVIDER_ORDER: CliProviderId[] = [
  'antigravity',
  'codex',
  'claude',
];

export function getCliProviderConfigs(): Record<CliProviderId, CliProviderConfig> {
  const antigravityBin = process.env.AGY_CLI_BIN?.trim() || 'agy';
  const codexBin = process.env.CODEX_CLI_BIN?.trim() || 'codex';
  const claudeBin = process.env.CLAUDE_CLI_BIN?.trim() || 'claude';

  return {
    antigravity: {
      id: 'antigravity',
      label: 'Antigravity CLI',
      binary: antigravityBin,
      route: '/api/cli/antigravity',
      buildArgs: (prompt, mode = 'study-plan') => {
        const schema =
          mode === 'freeform'
            ? FREEFORM_ACTIONS_JSON_SCHEMA
            : STUDY_PLAN_JSON_SCHEMA;
        return [
          '-p',
          prompt,
          '--disable-slash-commands',
          '--output-format',
          'stream-json',
          '--json-schema',
          JSON.stringify(schema),
          '--print-timeout',
          '5m',
        ];
      },
      displayCommand: `${antigravityBin} -p <prompt> --disable-slash-commands --output-format stream-json --json-schema <schema> --print-timeout 5m`,
    },
    codex: {
      id: 'codex',
      label: 'Codex CLI',
      binary: codexBin,
      route: '/api/cli/codex',
      buildArgs: (prompt) => [
        '--ask-for-approval',
        'never',
        'exec',
        '--sandbox',
        'workspace-write',
        '--color',
        'never',
        prompt,
      ],
      displayCommand: `${codexBin} --ask-for-approval never exec --sandbox workspace-write --color never <prompt>`,
    },
    claude: {
      id: 'claude',
      label: 'Claude Code CLI',
      binary: claudeBin,
      route: '/api/cli/claude',
      buildArgs: (prompt) => ['-p', prompt, '--permission-mode', 'acceptEdits'],
      displayCommand: `${claudeBin} -p <prompt> --permission-mode acceptEdits`,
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

export interface BuildCliPromptOptions {
  provider?: CliProviderId;
  existingProblems?: ProblemsMap;
}

function formatExistingProblemsContext(problems?: ProblemsMap): string {
  if (!problems) return '';
  const entries = Object.values(problems);
  if (entries.length === 0) return '';

  const lines = entries.map((p) => {
    const num = p.leetcodeNumber ? `#${p.leetcodeNumber} ` : '';
    const diff = p.difficulty ? ` [${p.difficulty}]` : '';
    const flags: string[] = [];
    if (p.solved) flags.push('solved');
    if (p.revise) flags.push('revise');
    const status = flags.length > 0 ? ` (${flags.join(', ')})` : '';
    const topics =
      p.topics.length > 0 ? ` — topics: ${p.topics.join(', ')}` : '';
    return `- ${num}${p.title}${diff}${status}${topics}`;
  });

  return [
    'Existing tracked problems (context only — include only if genuinely relevant, especially revise items; prioritize discovering the best problems for this role):',
    ...lines,
  ].join('\n');
}

export function buildCliPrompt(
  input: CliRunRequest,
  options?: BuildCliPromptOptions,
): string {
  if (!input || (input.mode !== 'study-plan' && input.mode !== 'freeform')) {
    throw new StoreError(400, 'mode must be "study-plan" or "freeform"');
  }

  const customInstructions =
    typeof input.customInstructions === 'string'
      ? input.customInstructions.trim()
      : '';

  if (options?.provider === 'antigravity') {
    const sections: string[] = [];

    if (input.mode === 'study-plan') {
      const targetCompany =
        typeof input.targetCompany === 'string'
          ? input.targetCompany.trim()
          : '';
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
          '- Include accurate LeetCode problem numbers, titles, canonical https://leetcode.com/problems/<slug>/ URLs, difficulties (Easy/Medium/Hard), topics, companies, and concise study notes.',
          '- Provide a clear, actionable `why` explaining the prep strategy and relevant non-LeetCode `otherItems` (e.g., system design, behavioral, language fundamentals).',
        ].join('\n'),
      );
    } else {
      const prompt =
        typeof input.prompt === 'string' ? input.prompt.trim() : '';
      if (!prompt) {
        throw new StoreError(400, 'Prompt is required for freeform mode');
      }

      sections.push(
        [
          'You are a technical interview prep assistant helping manage a LeetCode tracker.',
          'Research and explore high-signal LeetCode problems as needed (use search_web if helpful to verify problem numbers, canonical LeetCode URLs, topics, and patterns). Do NOT limit yourself to already-tracked problems when the request asks to discover or add problems.',
          '',
          'Do NOT edit files or run shell commands. Return only the structured JSON matching the provided schema — the application backend will deterministically reconcile problems, generate UUIDs, and save changes.',
          '',
          'User request:',
          prompt,
        ].join('\n'),
      );
    }

    if (customInstructions) {
      sections.push(
        `Additional custom instructions from the user (follow these carefully):\n${customInstructions}`,
      );
    }

    const existingContext = formatExistingProblemsContext(
      options.existingProblems,
    );
    if (existingContext) {
      sections.push(existingContext);
    }

    return sections.join('\n\n');
  }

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
    detached?: boolean;
  },
) => ChildProcess;

export interface CliRunnerOptions {
  workspaceDir?: string;
  store?: LocalStore;
  timeoutMs?: number;
  spawnFn?: SpawnFn;
  resolveBinaryFn?: (binary: string) => Promise<string | undefined>;
}

export interface CliRunHandle {
  cancel: () => void;
  finished: Promise<void>;
}

function extractToolQuery(ev: Record<string, unknown>): string | undefined {
  const toolInfo =
    ev.tool_info && typeof ev.tool_info === 'object'
      ? (ev.tool_info as Record<string, unknown>)
      : null;
  if (toolInfo) {
    const params = toolInfo.parameters;
    if (params && typeof params === 'object') {
      const q = (params as Record<string, unknown>).query;
      if (typeof q === 'string' && q.trim()) return q.trim();
    }
  }

  for (const key of ['args', 'tool_args', 'input', 'arguments', 'parameters']) {
    const raw = ev[key];
    if (raw && typeof raw === 'object') {
      const q = (raw as Record<string, unknown>).query;
      if (typeof q === 'string' && q.trim()) return q.trim();
    } else if (typeof raw === 'string' && raw.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (typeof parsed.query === 'string' && parsed.query.trim()) {
          return parsed.query.trim();
        }
      } catch {
        // ignore unparseable args string
      }
    }
  }
  if (typeof ev.query === 'string' && ev.query.trim()) {
    return ev.query.trim();
  }
  return undefined;
}

function parseJsonResponseText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      try {
        return JSON.parse(fenceMatch[1].trim());
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

function formatDeniedActionsMessage(deniedActions: unknown[]): string {
  const details = deniedActions
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      if (entry && typeof entry === 'object') {
        const rec = entry as Record<string, unknown>;
        const tool =
          rec.display_name ?? rec.tool_name ?? rec.tool ?? rec.action ?? rec.name;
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

    let existingProblems: ProblemsMap | undefined;
    if (provider === 'antigravity' && this.store) {
      try {
        existingProblems = await this.store.getProblems();
      } catch {
        existingProblems = undefined;
      }
    }

    const prompt = buildCliPrompt(input, { provider, existingProblems });
    const configs = getCliProviderConfigs();
    const config = configs[provider];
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

    const args = config.buildArgs(prompt, input.mode);
    const useDetached = process.platform !== 'win32';
    const child = this.spawnFn(resolvedPath, args, {
      cwd: this.workspaceDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      env: process.env,
      detached: useDetached,
    });

    this.activeChild = child;

    onEvent({
      type: 'start',
      provider,
      command: config.binary,
      args,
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
    let denialError: string | null = null;
    const seenActiveStepIds = new Set<string>();

    const terminateChild = (signal: NodeJS.Signals) => {
      if (useDetached && typeof child.pid === 'number' && child.pid > 0) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch {
          // fall back to direct child.kill below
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
        if (!childExited) {
          terminateChild('SIGKILL');
        }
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
        onEvent({
          type: 'done',
          exitCode: null,
          signal: 'SIGTERM',
        });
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
        return;
      }
      if (!parsed || typeof parsed !== 'object') return;

      const ev = parsed as Record<string, unknown>;
      const eventKind =
        typeof ev.event === 'string'
          ? ev.event
          : typeof ev.type === 'string'
            ? ev.type
            : '';

      if (eventKind === 'step_update') {
        const step =
          ev.step_update && typeof ev.step_update === 'object'
            ? (ev.step_update as Record<string, unknown>)
            : ev;

        if (step.step_type === 'tool' && step.state === 'ACTIVE') {
          const stepKeyRaw = step.step_index ?? step.step_id;
          const stepId =
            typeof stepKeyRaw === 'string' || typeof stepKeyRaw === 'number'
              ? String(stepKeyRaw)
              : null;
          if (stepId) {
            if (seenActiveStepIds.has(stepId)) return;
            seenActiveStepIds.add(stepId);
          }

          const toolInfoName =
            step.tool_info && typeof step.tool_info === 'object'
              ? (step.tool_info as Record<string, unknown>).name
              : undefined;
          const toolName =
            typeof step.tool_name === 'string'
              ? step.tool_name
              : typeof step.toolName === 'string'
                ? step.toolName
                : typeof toolInfoName === 'string'
                  ? toolInfoName
                  : typeof step.name === 'string'
                    ? step.name
                    : 'tool';

          if (toolName === 'search_web') {
            const query = extractToolQuery(step);
            onEvent({
              type: 'stdout',
              chunk: query ? `Searching web: ${query}\n` : 'Searching web...\n',
            });
          } else {
            onEvent({
              type: 'stdout',
              chunk: `Using ${toolName}...\n`,
            });
          }
        }
        return;
      }

      if (eventKind === 'result') {
        const resultPayload =
          ev.result && typeof ev.result === 'object'
            ? (ev.result as Record<string, unknown>)
            : ev;

        if (
          Array.isArray(resultPayload.denied_actions) &&
          resultPayload.denied_actions.length > 0
        ) {
          denialError = formatDeniedActionsMessage(resultPayload.denied_actions);
          onEvent({ type: 'error', message: denialError });
          return;
        }

        if (
          resultPayload.structured_output !== undefined &&
          resultPayload.structured_output !== null
        ) {
          structuredOutput = resultPayload.structured_output;
        } else if (
          typeof resultPayload.response === 'string' &&
          resultPayload.response.trim()
        ) {
          structuredOutput = parseJsonResponseText(resultPayload.response);
        }
      }
    };

    const flushNdjsonBuffer = () => {
      if (!ndjsonBuffer.trim()) {
        ndjsonBuffer = '';
        return;
      }
      const trailing = ndjsonBuffer;
      ndjsonBuffer = '';
      handleAntigravityLine(trailing);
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
          for (const line of lines) {
            handleAntigravityLine(line);
          }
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
              flushNdjsonBuffer();

              if (!timedOut && exitCode === 0 && !denialError) {
                if (structuredOutput !== undefined) {
                  if (this.store) {
                    try {
                      const applyResult =
                        input.mode === 'study-plan'
                          ? await applyStudyPlanProposal(
                              this.store,
                              structuredOutput as ProposedStudyPlan,
                              input.dueDate,
                            )
                          : await applyFreeformActionsProposal(
                              this.store,
                              structuredOutput as ProposedFreeformActions,
                            );
                      onEvent({
                        type: 'stdout',
                        chunk: `${applyResult.summary}\n`,
                      });
                      onEvent({
                        type: 'applied',
                        ...applyResult,
                      });
                    } catch (err) {
                      const message =
                        err instanceof Error
                          ? err.message
                          : 'Failed to apply Antigravity CLI output.';
                      onEvent({ type: 'error', message });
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
            cleanup();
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
