import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  CliProviderId,
  CliProviderStatus,
  CliRunRequest,
  CliTaskMode,
} from '../../shared/types';
import { api, CLI_ROUTES } from '../api';

const CUSTOM_INSTRUCTIONS_KEY = 'lc-tracker.custom-instructions';

const QUICK_PROMPTS = [
  'Add the top 10 most-asked Graph & Tree LeetCode problems I have not tracked yet.',
  'Fill in missing topics and difficulties for my existing problems in data/problems.json.',
  'Review my problems marked Revise and add concise pattern & complexity tips in their notes.',
];

interface ConsoleEntry {
  id: number;
  stream: 'stdout' | 'stderr' | 'info';
  text: string;
}

interface AgentCliModalProps {
  initialMode: CliTaskMode;
  selectedCli: CliProviderId;
  cliStatuses: CliProviderStatus[];
  onSelectCli: (cli: CliProviderId) => void;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}

const ANSI_REGEX = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[a-zA-Z]`, 'g');

function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, '');
}

function readSavedInstructions(): string {
  try {
    return window.localStorage.getItem(CUSTOM_INSTRUCTIONS_KEY) ?? '';
  } catch {
    return '';
  }
}

export function AgentCliModal({
  initialMode,
  selectedCli,
  cliStatuses,
  onSelectCli,
  onClose,
  onSuccess,
}: AgentCliModalProps) {
  const [mode, setMode] = useState<CliTaskMode>(initialMode);
  const [targetCompany, setTargetCompany] = useState('');
  const [roleTitle, setRoleTitle] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [jobDescription, setJobDescription] = useState('');
  const [freeformPrompt, setFreeformPrompt] = useState('');

  const [customInstructions, setCustomInstructions] = useState<string>(
    readSavedInstructions,
  );
  const [showCustomInstructions, setShowCustomInstructions] = useState<boolean>(
    () => readSavedInstructions().trim().length > 0,
  );

  const [running, setRunning] = useState(false);
  const [runCommandPreview, setRunCommandPreview] = useState<string | null>(
    null,
  );
  const [consoleEntries, setConsoleEntries] = useState<ConsoleEntry[]>([]);
  const [statusMessage, setStatusMessage] = useState<{
    kind: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const entryIdRef = useRef(0);
  const consoleEndRef = useRef<HTMLDivElement | null>(null);

  const activeStatus = cliStatuses.find((s) => s.id === selectedCli);
  const activeRoute = CLI_ROUTES[selectedCli];

  useEffect(() => {
    try {
      window.localStorage.setItem(CUSTOM_INSTRUCTIONS_KEY, customInstructions);
    } catch {
      // ignore storage errors
    }
  }, [customInstructions]);

  useEffect(() => {
    consoleEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [consoleEntries]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  function appendEntry(stream: ConsoleEntry['stream'], text: string) {
    const cleaned = stripAnsi(text);
    if (!cleaned) return;
    setConsoleEntries((prev) => [
      ...prev,
      { id: ++entryIdRef.current, stream, text: cleaned },
    ]);
  }

  function handleCancelRun() {
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
    setStatusMessage({ kind: 'info', text: 'Run cancelled.' });
  }

  function handleModalClose() {
    if (running) {
      abortRef.current?.abort();
      abortRef.current = null;
    }
    onClose();
  }

  function handleBackdropClick() {
    if (running) return;
    handleModalClose();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (running) return;

    const payload: CliRunRequest =
      mode === 'study-plan'
        ? {
            mode: 'study-plan',
            targetCompany: targetCompany.trim() || undefined,
            roleTitle: roleTitle.trim() || undefined,
            dueDate: dueDate.trim() || undefined,
            jobDescription: jobDescription.trim() || undefined,
            customInstructions: customInstructions.trim() || undefined,
          }
        : {
            mode: 'freeform',
            prompt: freeformPrompt.trim(),
            customInstructions: customInstructions.trim() || undefined,
          };

    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setConsoleEntries([]);
    setRunCommandPreview(null);
    setStatusMessage(null);

    let exitCode: number | null = null;
    let streamError: string | null = null;
    let appliedSummary: string | null = null;

    try {
      await api.runCli(
        selectedCli,
        payload,
        (event) => {
          if (event.type === 'start') {
            setRunCommandPreview(event.displayCommand || event.command);
          } else if (event.type === 'stdout') {
            appendEntry('stdout', event.chunk);
          } else if (event.type === 'stderr') {
            appendEntry('stderr', event.chunk);
          } else if (event.type === 'applied') {
            appliedSummary = event.summary;
          } else if (event.type === 'error') {
            streamError = event.message;
            appendEntry('stderr', `\n[error] ${event.message}\n`);
          } else if (event.type === 'done') {
            exitCode = event.exitCode;
          }
        },
        controller.signal,
      );

      if (streamError) {
        setStatusMessage({ kind: 'error', text: streamError });
      } else if (exitCode === 0) {
        await onSuccess();
        setStatusMessage({
          kind: 'success',
          text:
            appliedSummary ??
            'Completed! Problems and study plans were reloaded from disk.',
        });
      } else {
        setStatusMessage({
          kind: 'error',
          text: `CLI exited with code ${exitCode ?? 'unknown'}.`,
        });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStatusMessage({ kind: 'info', text: 'Run cancelled.' });
      } else {
        setStatusMessage({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Failed to run CLI',
        });
      }
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  }

  const cliUnavailable = Boolean(activeStatus && !activeStatus.available);

  const canSubmit =
    !running &&
    !cliUnavailable &&
    (mode === 'study-plan'
      ? Boolean(
          targetCompany.trim() || roleTitle.trim() || jobDescription.trim(),
        )
      : Boolean(freeformPrompt.trim()));

  return (
    <div className="modal-backdrop" onClick={handleBackdropClick}>
      <div
        className="modal modal-lg"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Run AI CLI Agent"
      >
        <div className="modal-header">
          <div>
            <h2>Run AI CLI Agent</h2>
            <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
              Route: <code>POST {activeRoute}</code>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={handleModalClose}
          >
            ✕
          </button>
        </div>

        {/* Active CLI switcher */}
        <div className="cli-banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <label htmlFor="modal-cli-select" className="muted" style={{ fontSize: 12, fontWeight: 500 }}>
              CLI Provider
            </label>
            <select
              id="modal-cli-select"
              className="select"
              disabled={running}
              value={selectedCli}
              onChange={(e) => onSelectCli(e.target.value as CliProviderId)}
            >
              {(cliStatuses.length > 0
                ? cliStatuses
                : [
                    { id: 'antigravity' as const, label: 'Antigravity CLI', binary: 'agy', route: '/api/cli/antigravity', available: true },
                    { id: 'codex' as const, label: 'Codex CLI', binary: 'codex', route: '/api/cli/codex', available: true },
                    { id: 'claude' as const, label: 'Claude Code CLI', binary: 'claude', route: '/api/cli/claude', available: true },
                  ]
              ).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label} ({s.binary}){s.available ? '' : ' — not found'}
                </option>
              ))}
            </select>
          </div>

          {activeStatus && (
            <span
              className={`badge ${activeStatus.available ? 'badge-easy' : 'badge-hard'}`}
            >
              {activeStatus.available
                ? `Ready (${activeStatus.binary})`
                : `${activeStatus.binary} not found`}
            </span>
          )}
        </div>

        {cliUnavailable && activeStatus && (
          <div className="error-banner" role="alert">
            <span>
              {activeStatus.label} (<code>{activeStatus.binary}</code>) is not
              installed or not found on PATH. Install it or choose another CLI
              provider above.
            </span>
          </div>
        )}

        {/* Mode Tabs */}
        <div className="mode-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'study-plan'}
            className={`tab-btn ${mode === 'study-plan' ? 'active' : ''}`}
            disabled={running}
            onClick={() => setMode('study-plan')}
          >
            Generate Study Plan
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'freeform'}
            className={`tab-btn ${mode === 'freeform' ? 'active' : ''}`}
            disabled={running}
            onClick={() => setMode('freeform')}
          >
            Freeform Prompt
          </button>
        </div>

        <form className="form-grid" onSubmit={handleSubmit}>
          {mode === 'study-plan' ? (
            <>
              <div className="form-row">
                <div className="field">
                  <label htmlFor="cli-company">Target Company</label>
                  <input
                    id="cli-company"
                    className="input"
                    disabled={running}
                    placeholder="e.g. Google, Stripe, Amazon"
                    value={targetCompany}
                    onChange={(e) => setTargetCompany(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="cli-role">Role / Level</label>
                  <input
                    id="cli-role"
                    className="input"
                    disabled={running}
                    placeholder="e.g. SWE Intern, New Grad"
                    value={roleTitle}
                    onChange={(e) => setRoleTitle(e.target.value)}
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor="cli-due">Target Due Date (optional)</label>
                <input
                  id="cli-due"
                  className="input"
                  type="date"
                  disabled={running}
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="cli-jd">
                  Job Description / Focus Areas
                </label>
                <textarea
                  id="cli-jd"
                  className="textarea"
                  rows={4}
                  disabled={running}
                  placeholder="Paste the job description, interview rounds, or weak topics you want to focus on..."
                  value={jobDescription}
                  onChange={(e) => setJobDescription(e.target.value)}
                />
              </div>
            </>
          ) : (
            <>
              <div className="field">
                <label htmlFor="cli-freeform">Prompt for Agent *</label>
                <textarea
                  id="cli-freeform"
                  className="textarea"
                  rows={4}
                  disabled={running}
                  placeholder="Describe what you want the CLI to add, update, or organize in your tracker..."
                  value={freeformPrompt}
                  onChange={(e) => setFreeformPrompt(e.target.value)}
                />
              </div>
              <div className="chip-list">
                {QUICK_PROMPTS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="chip-btn"
                    disabled={running}
                    onClick={() => setFreeformPrompt(preset)}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </>
          )}

          {/* Custom Instructions */}
          <div className="custom-instructions-box">
            <div className="custom-instructions-header">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ paddingLeft: 0, color: 'var(--text)' }}
                onClick={() => setShowCustomInstructions((v) => !v)}
              >
                {showCustomInstructions ? '▾' : '▸'} Custom Instructions
                {customInstructions.trim() && (
                  <span className="badge badge-revise" style={{ marginLeft: 6 }}>
                    Active
                  </span>
                )}
              </button>
              {customInstructions.trim() && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={running}
                  onClick={() => setCustomInstructions('')}
                >
                  Clear
                </button>
              )}
            </div>

            {showCustomInstructions && (
              <div className="field" style={{ marginTop: 8 }}>
                <textarea
                  id="cli-custom-instructions"
                  className="textarea"
                  rows={3}
                  disabled={running}
                  placeholder="Optional standing rules appended to every run (saved automatically). E.g. Keep plans under 15 problems, write Python notes, prioritize Medium difficulty, include 2 System Design items..."
                  value={customInstructions}
                  onChange={(e) => setCustomInstructions(e.target.value)}
                />
              </div>
            )}
          </div>

          {statusMessage && (
            <div
              className={
                statusMessage.kind === 'error'
                  ? 'error-banner'
                  : statusMessage.kind === 'success'
                    ? 'success-banner'
                    : 'info-banner'
              }
              style={{ marginBottom: 0 }}
            >
              <span>{statusMessage.text}</span>
            </div>
          )}

          {(running || consoleEntries.length > 0 || runCommandPreview) && (
            <div className="cli-console-wrap">
              <div className="cli-console-header">
                <span>
                  {running ? '● Running…' : 'Output'}
                  {runCommandPreview ? ` — ${runCommandPreview}` : ''}
                </span>
              </div>
              <pre className="cli-console">
                {consoleEntries.length === 0 && running ? (
                  <span className="muted">Waiting for output from {activeStatus?.binary ?? selectedCli}…</span>
                ) : (
                  consoleEntries.map((entry) => (
                    <span
                      key={entry.id}
                      className={entry.stream === 'stderr' ? 'cli-stderr' : undefined}
                    >
                      {entry.text}
                    </span>
                  ))
                )}
                <div ref={consoleEndRef} />
              </pre>
            </div>
          )}

          <div className="form-actions">
            {running ? (
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleCancelRun}
              >
                Cancel Run
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={handleModalClose}
                >
                  Close
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!canSubmit}
                >
                  Run with {activeStatus?.label ?? selectedCli}
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
