import { useMemo, useState, type FormEvent } from 'react';
import type {
  ProblemsMap,
  StudyPlan,
  UpdateProblemInput,
  UpdateStudyPlanInput,
} from '../../shared/types';
import { MarkdownView } from '../utils/markdown';
import { computePlanProgress, difficultyClass } from '../utils/ui';
import { ResearchSummary } from './ResearchSummary';
import { StudyPlanModal } from './StudyPlanModal';

interface StudyPlanDetailProps {
  plan: StudyPlan;
  problems: ProblemsMap;
  justCreatedSummary?: string | null;
  onDismissBanner?: () => void;
  onBack: () => void;
  onUpdatePlan: (id: string, patch: UpdateStudyPlanInput) => Promise<void>;
  onDeletePlan: (id: string) => Promise<void>;
  onUpdateProblem: (id: string, patch: UpdateProblemInput) => Promise<void>;
}

export function StudyPlanDetail({
  plan,
  problems,
  justCreatedSummary,
  onDismissBanner,
  onBack,
  onUpdatePlan,
  onDeletePlan,
  onUpdateProblem,
}: StudyPlanDetailProps) {
  const [editingMeta, setEditingMeta] = useState(false);
  const [selectedProblemId, setSelectedProblemId] = useState('');
  const [itemTitle, setItemTitle] = useState('');
  const [itemCategory, setItemCategory] = useState('');
  const [itemUrl, setItemUrl] = useState('');

  const availableProblems = useMemo(() => {
    const existing = new Set(plan.problemIds);
    return Object.values(problems)
      .filter((p) => !existing.has(p.id))
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [problems, plan.problemIds]);

  const linkedProblems = plan.problemIds.map((id) => ({
    id,
    problem: problems[id],
  }));

  const {
    existingProblemCount,
    solvedProblems,
    doneOther,
    total: totalCount,
    done: doneCount,
    pct,
  } = computePlanProgress(plan, problems);

  async function handleAddProblem(e: FormEvent) {
    e.preventDefault();
    if (!selectedProblemId) return;
    try {
      await onUpdatePlan(plan.id, { addProblemId: selectedProblemId });
      setSelectedProblemId('');
    } catch {
      // error is shown in the top-level banner
    }
  }

  async function handleAddOtherItem(e: FormEvent) {
    e.preventDefault();
    if (!itemTitle.trim()) return;
    try {
      await onUpdatePlan(plan.id, {
        otherItems: [
          ...plan.otherItems,
          {
            title: itemTitle.trim(),
            category: itemCategory.trim() || undefined,
            url: itemUrl.trim() || undefined,
            done: false,
          },
        ],
      });
      setItemTitle('');
      setItemCategory('');
      setItemUrl('');
    } catch {
      // error is shown in the top-level banner
    }
  }

  async function handleToggleOtherItem(itemId: string) {
    try {
      await onUpdatePlan(plan.id, {
        otherItems: plan.otherItems.map((item) =>
          item.id === itemId ? { ...item, done: !item.done } : item,
        ),
      });
    } catch {
      // error is shown in the top-level banner
    }
  }

  async function handleDeleteOtherItem(itemId: string) {
    try {
      await onUpdatePlan(plan.id, {
        otherItems: plan.otherItems.filter((item) => item.id !== itemId),
      });
    } catch {
      // error is shown in the top-level banner
    }
  }

  const hasResearch = Boolean(
    plan.researchSummary?.trim() ||
      (plan.searchQueries && plan.searchQueries.length > 0),
  );

  return (
    <section>
      <div style={{ marginBottom: 14 }}>
        <button type="button" className="btn btn-ghost" onClick={onBack}>
          ← Back to Study Plans
        </button>
      </div>

      {justCreatedSummary && (
        <div className="banner success-banner">
          <span>✓ {justCreatedSummary}</span>
          {onDismissBanner && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onDismissBanner}
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      <div className="plan-detail-header">
        <div>
          <div className="modal-title-group">
            <h2 style={{ margin: 0, fontSize: 20 }}>{plan.title}</h2>
            {plan.targetCompany && (
              <span className="badge">{plan.targetCompany}</span>
            )}
            {plan.dueDate && (
              <span className="badge">Due {plan.dueDate}</span>
            )}
          </div>
          <div className="muted" style={{ marginTop: 6, fontSize: 13 }}>
            {doneCount} of {totalCount} completed ({pct}%)
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="btn"
            onClick={() => setEditingMeta(true)}
          >
            Edit Plan
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              if (window.confirm(`Delete study plan "${plan.title}"?`)) {
                onDeletePlan(plan.id);
              }
            }}
          >
            Delete
          </button>
        </div>
      </div>

      <div className="progress-bar" style={{ marginBottom: 20 }}>
        <div className="progress-fill" style={{ width: `${pct}%` }} />
      </div>

      <div className="card plan-section">
        <h3>About &amp; Why</h3>
        {plan.why.trim() ? (
          <MarkdownView text={plan.why} />
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            No notes yet. Click &ldquo;Edit Plan&rdquo; to add goals or focus
            areas.
          </p>
        )}
      </div>

      {hasResearch && (
        <div className="card plan-section">
          <h3>Agent Research &amp; Reasoning</h3>
          <ResearchSummary
            researchSummary={plan.researchSummary}
            searchQueries={plan.searchQueries}
          />
        </div>
      )}

      <div className="card plan-section">
        <h3>
          LeetCode Problems ({solvedProblems}/{existingProblemCount} solved)
        </h3>

        {linkedProblems.length === 0 ? (
          <p className="muted" style={{ margin: '0 0 8px' }}>
            No problems linked to this study plan yet.
          </p>
        ) : (
          <div>
            {linkedProblems.map(({ id, problem }) => {
              if (!problem) {
                return (
                  <div key={id} className="plan-problem-row">
                    <span className="muted">Deleted or unavailable problem</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm btn-danger"
                      onClick={() => {
                        onUpdatePlan(plan.id, { removeProblemId: id }).catch(() => {});
                      }}
                    >
                      Remove
                    </button>
                  </div>
                );
              }

              return (
                <div
                  key={id}
                  className={`plan-problem-row ${problem.solved ? 'row-solved' : ''}`}
                  style={{ paddingLeft: 6, paddingRight: 6, borderRadius: 6 }}
                >
                  <div className="plan-problem-left">
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={problem.solved}
                      aria-label={`Mark ${problem.title} solved`}
                      onChange={() => {
                        onUpdateProblem(problem.id, {
                          solved: !problem.solved,
                        }).catch(() => {});
                      }}
                    />
                    <a
                      className="problem-link"
                      href={problem.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {problem.leetcodeNumber !== undefined && (
                        <span className="lc-num">
                          LC #{problem.leetcodeNumber}
                        </span>
                      )}
                      {problem.title}
                    </a>
                    {problem.solved && (
                      <span className="badge badge-solved">Solved before</span>
                    )}
                    {problem.difficulty && (
                      <span className={difficultyClass(problem.difficulty)}>
                        {problem.difficulty}
                      </span>
                    )}
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      gap: 10,
                      alignItems: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <label
                      className={`revise-check ${problem.revise ? 'active' : ''}`}
                      title="Mark for future revision"
                    >
                      <input
                        type="checkbox"
                        className="checkbox checkbox-revise"
                        checked={problem.revise}
                        aria-label={`Mark ${problem.title} for revision`}
                        onChange={() => {
                          onUpdateProblem(problem.id, {
                            revise: !problem.revise,
                          }).catch(() => {});
                        }}
                      />
                      <span>Revise</span>
                    </label>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm btn-danger"
                      onClick={() => {
                        onUpdatePlan(plan.id, { removeProblemId: id }).catch(() => {});
                      }}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <form className="inline-add" onSubmit={handleAddProblem}>
          <select
            className="select"
            style={{ flex: 1, minWidth: 220 }}
            value={selectedProblemId}
            onChange={(e) => setSelectedProblemId(e.target.value)}
          >
            <option value="">
              {availableProblems.length > 0
                ? 'Add an existing problem to this plan…'
                : 'No unlinked problems available'}
            </option>
            {availableProblems.map((p) => (
              <option key={p.id} value={p.id}>
                {p.leetcodeNumber !== undefined ? `LC #${p.leetcodeNumber} ` : ''}
                {p.title}
                {p.solved ? ' (Solved before)' : ''}
              </option>
            ))}
          </select>
          <button type="submit" className="btn" disabled={!selectedProblemId}>
            Add Problem
          </button>
        </form>
      </div>

      <div className="card plan-section">
        <h3>
          Other Prep Items ({doneOther}/{plan.otherItems.length} done)
        </h3>

        {plan.otherItems.length === 0 ? (
          <p className="muted" style={{ margin: '0 0 8px' }}>
            Add non-LeetCode prep like system design, OOD, behavioral stories, or
            reading links.
          </p>
        ) : (
          <div>
            {plan.otherItems.map((item) => (
              <div key={item.id} className="plan-problem-row">
                <div className="plan-problem-left">
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={item.done}
                    onChange={() => handleToggleOtherItem(item.id)}
                  />
                  {item.url ? (
                    <a
                      className="problem-link"
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {item.title}
                    </a>
                  ) : (
                    <span style={{ fontWeight: 500 }}>{item.title}</span>
                  )}
                  {item.category && (
                    <span className="badge">{item.category}</span>
                  )}
                  {item.notes && (
                    <span className="muted" style={{ fontSize: 12 }}>
                      — {item.notes}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  className="btn btn-ghost btn-sm btn-danger"
                  onClick={() => handleDeleteOtherItem(item.id)}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}

        <form className="inline-add" onSubmit={handleAddOtherItem}>
          <input
            className="input"
            style={{ flex: 2, minWidth: 180 }}
            placeholder="Prep item title (e.g. Design a URL shortener)"
            value={itemTitle}
            onChange={(e) => setItemTitle(e.target.value)}
          />
          <input
            className="input"
            style={{ flex: 1, minWidth: 120 }}
            placeholder="Category (optional)"
            value={itemCategory}
            onChange={(e) => setItemCategory(e.target.value)}
          />
          <input
            className="input"
            style={{ flex: 1, minWidth: 160 }}
            type="url"
            placeholder="Link (optional)"
            value={itemUrl}
            onChange={(e) => setItemUrl(e.target.value)}
          />
          <button type="submit" className="btn" disabled={!itemTitle.trim()}>
            Add Item
          </button>
        </form>
      </div>

      {editingMeta && (
        <StudyPlanModal
          initial={plan}
          onClose={() => setEditingMeta(false)}
          onSubmit={(payload) => onUpdatePlan(plan.id, payload)}
        />
      )}
    </section>
  );
}
