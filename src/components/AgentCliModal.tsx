import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  ApplyProposalResult,
  CliProviderId,
  CliProviderStatus,
  CliRunRequest,
  CliTaskMode,
} from '../../shared/types';
import { api } from '../api';
import { ResearchSummary } from './ResearchSummary';

const CUSTOM_INSTRUCTIONS_KEY = 'lc-tracker.custom-instructions';
const QUICK_PROMPTS = [
  'Add the top 10 most-asked Graph & Tree LeetCode problems I have not tracked yet.',
  'Fill in missing topics and difficulties for my existing problems.',
  'Add concise pattern & complexity notes for my problems marked Revise.',
];
const ANSI_REGEX = new RegExp(
  `${String.fromCharCode(27)}(?:\\[[0-9;]*[a-zA-Z]|\\][^\\x07]*\\x07)`,
  'g',
);

interface AgentCliModalProps {
  initialMode: CliTaskMode;
  selectedCli: CliProviderId;
  cliStatuses: CliProviderStatus[];
  onSelectCli: (cli: CliProviderId) => void;
  onClose: () => void;
  onSuccess: () => Promise<void>;
  onPlanCreated?: (planId: string, summary: string) => void;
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
  onPlanCreated,
}: AgentCliModalProps) {
  const [mode, setMode] = useState<CliTaskMode>(initialMode);
  const [targetCompany, setTargetCompany] = useState('');
  const [roleTitle, setRoleTitle] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [jobDescription, setJobDescription] = useState('');
  const [onlyUnsolved, setOnlyUnsolved] = useState(false);
  const [freeformPrompt, setFreeformPrompt] = useState('');
  const [customInstructions, setCustomInstructions] = useState(readSavedInstructions);
  const [showCustom, setShowCustom] = useState(() => customInstructions.trim().length > 0);

  const [running, setRunning] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [progressMessage, setProgressMessage] = useState('');
  const [outcome, setOutcome] = useState<ApplyProposalResult | null>(null);
  const [errorLogs, setErrorLogs] = useState('');
  const [statusMessage, setStatusMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const activeStatus = cliStatuses.find((s) => s.id === selectedCli);
  const providerLabel = activeStatus?.label ?? selectedCli;
  const cliUnavailable = Boolean(activeStatus && !activeStatus.available);

  useEffect(() => {
    try {
      window.localStorage.setItem(CUSTOM_INSTRUCTIONS_KEY, customInstructions);
    } catch {
      // ignore storage errors
    }
  }, [customInstructions]);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [running]);

  useEffect(() => () => abortRef.current?.abort(), []);

  function closeModal() {
    abortRef.current?.abort();
    abortRef.current = null;
    onClose();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (running || cliUnavailable) return;

    const payload: CliRunRequest =
      mode === 'study-plan'
        ? {
            mode: 'study-plan',
            targetCompany: targetCompany.trim() || undefined,
            roleTitle: roleTitle.trim() || undefined,
            dueDate: dueDate.trim() || undefined,
            jobDescription: jobDescription.trim() || undefined,
            onlyUnsolved: onlyUnsolved || undefined,
            customInstructions: customInstructions.trim() || undefined,
          }
        : {
            mode: 'freeform',
            prompt: freeformPrompt.trim(),
            customInstructions: customInstructions.trim() || undefined,
          };

    const controller = new AbortController();
    abortRef.current = controller;
    setElapsedSec(0);
    setRunning(true);
    setOutcome(null);
    setErrorLogs('');
    setStatusMessage(null);
    setProgressMessage(
      mode === 'study-plan'
        ? 'Researching interview patterns and selecting problems…'
        : 'Analyzing your request…',
    );

    let doneSeen = false;
    let exitCode: number | null = null;
    let streamError: string | null = null;
    const appliedRef: { current: ApplyProposalResult | null } = { current: null };
    const liveQueries: string[] = [];
    let logs = '';

    try {
      await api.runCli(
        selectedCli,
        payload,
        (ev) => {
          if (ev.type === 'progress') {
            setProgressMessage(ev.message);
            if (ev.searchQuery && !liveQueries.includes(ev.searchQuery)) {
              liveQueries.push(ev.searchQuery);
            }
          } else if (ev.type === 'stderr' || (ev.type === 'stdout' && selectedCli !== 'antigravity')) {
            logs += ev.chunk.replace(ANSI_REGEX, '');
          } else if (ev.type === 'applied') {
            const { type: _, ...res } = ev;
            appliedRef.current = { ...res, searchQueries: res.searchQueries ?? liveQueries };
          } else if (ev.type === 'error') {
            streamError = ev.message;
          } else if (ev.type === 'done') {
            doneSeen = true;
            exitCode = ev.exitCode;
          }
        },
        controller.signal,
      );

      if (streamError || !doneSeen || exitCode !== 0) {
        setErrorLogs(logs.trim());
        setStatusMessage({
          kind: 'error',
          text:
            streamError ??
            (!doneSeen
              ? 'Connection to the CLI stream was interrupted before completion.'
              : `CLI exited with code ${exitCode ?? 'unknown'}.`),
        });
        return;
      }

      await onSuccess();
      const result = appliedRef.current;
      if (result?.studyPlanId && onPlanCreated) {
        onPlanCreated(result.studyPlanId, result.summary);
        onClose();
        return;
      }
      setOutcome(
        result ?? {
          summary: 'Completed! Problems and study plans were reloaded from disk.',
          createdProblemIds: [],
          reusedProblemIds: [],
          solvedBeforeProblemIds: [],
          updatedProblemIds: [],
          researchSummary: logs.trim() || undefined,
          searchQueries: liveQueries,
        },
      );
    } catch (err) {
      setStatusMessage(
        err instanceof DOMException && err.name === 'AbortError'
          ? { kind: 'info', text: 'Generation cancelled.' }
          : { kind: 'error', text: err instanceof Error ? err.message : 'Failed to run CLI' },
      );
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  }

  const canSubmit =
    !running &&
    !cliUnavailable &&
    (mode === 'study-plan'
      ? Boolean(targetCompany.trim() || roleTitle.trim() || jobDescription.trim())
      : Boolean(freeformPrompt.trim()));

  return (
    <div className="modal-backdrop" onClick={() => !running && closeModal()}>
      <div
        className="modal modal-md"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="AI Study Plan Generator"
      >
        <div className="modal-header">
          <div className="modal-title-group">
            <h2>
              {running
                ? mode === 'study-plan'
                  ? 'Generating Study Plan'
                  : 'Running Agent'
                : outcome
                  ? 'Agent Complete'
                  : mode === 'study-plan'
                    ? 'Generate Study Plan'
                    : 'Run Freeform Prompt'}
            </h2>
            {!running && !outcome && (
              <span className={`badge ${cliUnavailable ? 'badge-hard' : ''}`}>{providerLabel}</span>
            )}
          </div>
          {!running && (
            <button type="button" className="btn btn-ghost" onClick={closeModal}>
              ✕
            </button>
          )}
        </div>

        {running ? (
          <div className="agent-loading-screen" role="status" aria-live="polite">
            <div className="agent-spinner" aria-hidden="true" />
            <h3 className="agent-loading-title">
              {mode === 'study-plan'
                ? targetCompany.trim()
                  ? `Generating your ${targetCompany.trim()} study plan…`
                  : 'Generating your study plan…'
                : 'Working on your request…'}
            </h3>
            <p className="agent-loading-subtitle">{progressMessage}</p>
            <div className="agent-loading-meta">
              <span>{providerLabel}</span>
              <span>·</span>
              <span>{elapsedSec}s elapsed</span>
            </div>
            <div className="agent-loading-actions">
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  abortRef.current?.abort();
                  abortRef.current = null;
                  setRunning(false);
                  setStatusMessage({ kind: 'info', text: 'Generation cancelled.' });
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : outcome ? (
          <div className="agent-summary-screen">
            <div className="banner success-banner banner-tight">
              <strong>✓ {outcome.summary}</strong>
            </div>

            {(outcome.createdProblemIds.length > 0 ||
              outcome.reusedProblemIds.length > 0 ||
              outcome.updatedProblemIds.length > 0) && (
              <div className="summary-pills">
                {outcome.createdProblemIds.length > 0 && (
                  <span className="badge badge-easy">+{outcome.createdProblemIds.length} new</span>
                )}
                {outcome.reusedProblemIds.length > 0 && (
                  <span className="badge badge-revise">{outcome.reusedProblemIds.length} reused</span>
                )}
                {outcome.solvedBeforeProblemIds.length > 0 && (
                  <span className="badge badge-solved">
                    {outcome.solvedBeforeProblemIds.length} already solved
                  </span>
                )}
                {outcome.updatedProblemIds.length > 0 && (
                  <span className="badge">{outcome.updatedProblemIds.length} updated</span>
                )}
              </div>
            )}

            <div className="summary-card">
              <ResearchSummary
                researchSummary={outcome.researchSummary}
                searchQueries={outcome.searchQueries}
                emptyText="Completed based on your prompt and tracked problems."
              />
            </div>

            <div className="form-actions">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setOutcome(null);
                  setErrorLogs('');
                  setStatusMessage(null);
                }}
              >
                Run Another
              </button>
              <button type="button" className="btn btn-primary" onClick={closeModal}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <>
            {cliUnavailable && activeStatus && (
              <div className="banner error-banner" role="alert">
                <span>
                  {activeStatus.label} (<code>{activeStatus.binary}</code>) was not found on PATH.
                </span>
                <select
                  aria-label="Switch CLI provider"
                  className="select"
                  value={selectedCli}
                  onChange={(e) => onSelectCli(e.target.value as CliProviderId)}
                >
                  {cliStatuses.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                      {s.available ? '' : ' (not found)'}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="mode-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'study-plan'}
                className={`tab-btn ${mode === 'study-plan' ? 'active' : ''}`}
                onClick={() => setMode('study-plan')}
              >
                Study Plan
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'freeform'}
                className={`tab-btn ${mode === 'freeform' ? 'active' : ''}`}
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
                      <label htmlFor="cli-company">Company</label>
                      <input
                        id="cli-company"
                        className="input"
                        autoFocus
                        placeholder="e.g. Stripe, Google, Capital One"
                        value={targetCompany}
                        onChange={(e) => setTargetCompany(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="cli-role">Role</label>
                      <input
                        id="cli-role"
                        className="input"
                        placeholder="e.g. SWE Intern, New Grad"
                        value={roleTitle}
                        onChange={(e) => setRoleTitle(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="field">
                    <label htmlFor="cli-jd">
                      Job description or focus areas <span className="muted">(optional)</span>
                    </label>
                    <textarea
                      id="cli-jd"
                      className="textarea"
                      rows={3}
                      placeholder="Paste a JD, interview round details, or topics to focus on…"
                      value={jobDescription}
                      onChange={(e) => setJobDescription(e.target.value)}
                    />
                  </div>

                  <div className="compact-options-row">
                    <label className="checkbox-option">
                      <input
                        id="cli-only-unsolved"
                        type="checkbox"
                        className="checkbox"
                        checked={onlyUnsolved}
                        onChange={(e) => setOnlyUnsolved(e.target.checked)}
                      />
                      <span>Only problems I haven&apos;t solved yet</span>
                    </label>
                    <div className="inline-date-field">
                      <label htmlFor="cli-due" className="muted" style={{ fontSize: 12 }}>
                        Due
                      </label>
                      <input
                        id="cli-due"
                        className="input"
                        type="date"
                        value={dueDate}
                        onChange={(e) => setDueDate(e.target.value)}
                      />
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="field">
                    <label htmlFor="cli-freeform">What should the agent do?</label>
                    <textarea
                      id="cli-freeform"
                      className="textarea"
                      autoFocus
                      rows={4}
                      placeholder="Describe problems to add, notes to enrich, or updates to make…"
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
                        onClick={() => setFreeformPrompt(preset)}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </>
              )}

              <div className="custom-instructions-box">
                <div className="custom-instructions-header">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm custom-instructions-toggle"
                    onClick={() => setShowCustom((v) => !v)}
                  >
                    {showCustom ? '▾' : '▸'} Custom instructions
                    {customInstructions.trim() && (
                      <span className="badge badge-revise">Active</span>
                    )}
                  </button>
                  {customInstructions.trim() && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setCustomInstructions('')}
                    >
                      Clear
                    </button>
                  )}
                </div>
                {showCustom && (
                  <div className="field" style={{ marginTop: 8 }}>
                    <textarea
                      id="cli-custom-instructions"
                      className="textarea"
                      rows={3}
                      placeholder="Saved automatically. E.g. Keep plans under 12 problems, prioritize Medium difficulty…"
                      value={customInstructions}
                      onChange={(e) => setCustomInstructions(e.target.value)}
                    />
                  </div>
                )}
              </div>

              {statusMessage && (
                <div
                  className={`banner banner-tight ${
                    statusMessage.kind === 'error' ? 'error-banner' : 'info-banner'
                  }`}
                >
                  <span>{statusMessage.text}</span>
                </div>
              )}

              {statusMessage?.kind === 'error' && errorLogs && (
                <details className="debug-details">
                  <summary className="debug-summary">Show error details</summary>
                  <pre className="cli-console">{errorLogs}</pre>
                </details>
              )}

              <div className="form-actions">
                <button type="button" className="btn" onClick={closeModal}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
                  {mode === 'study-plan' ? '✦ Generate Study Plan' : '✦ Run Agent'}
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
