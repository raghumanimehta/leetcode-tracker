import { useState } from 'react';
import type {
  CreateStudyPlanInput,
  ProblemsMap,
  StudyPlan,
  UpdateProblemInput,
  UpdateStudyPlanInput,
} from '../../shared/types';
import { StudyPlanDetail } from './StudyPlanDetail';
import { StudyPlanModal } from './StudyPlanModal';

interface StudyPlansViewProps {
  plans: StudyPlan[];
  problems: ProblemsMap;
  onCreatePlan: (input: CreateStudyPlanInput) => Promise<void>;
  onUpdatePlan: (id: string, patch: UpdateStudyPlanInput) => Promise<void>;
  onDeletePlan: (id: string) => Promise<void>;
  onUpdateProblem: (id: string, patch: UpdateProblemInput) => Promise<void>;
  onOpenAiGenerator: () => void;
}

const AGENT_PROMPT_TEMPLATE = `Read AGENT.md and data/problems.json in this repo.
I am preparing for the following role/interview:
[PASTE JOB DESCRIPTION, TARGET COMPANY, AND DUE DATE HERE]

Please create a tailored study plan in data/study-plans/, reusing existing UUIDs from data/problems.json (so solved ones show as "Solved before") and adding any new recommended problems to data/problems.json.`;

export function StudyPlansView({
  plans,
  problems,
  onCreatePlan,
  onUpdatePlan,
  onDeletePlan,
  onUpdateProblem,
  onOpenAiGenerator,
}: StudyPlansViewProps) {
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [copied, setCopied] = useState(false);

  const activePlan = plans.find((p) => p.id === selectedPlanId) ?? null;

  async function handleCopyAgentPrompt() {
    try {
      await navigator.clipboard.writeText(AGENT_PROMPT_TEMPLATE);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors in unsupported contexts
    }
  }

  if (activePlan) {
    return (
      <StudyPlanDetail
        plan={activePlan}
        problems={problems}
        onBack={() => setSelectedPlanId(null)}
        onUpdatePlan={onUpdatePlan}
        onDeletePlan={onDeletePlan}
        onUpdateProblem={onUpdateProblem}
      />
    );
  }

  return (
    <section>
      <div className="toolbar">
        <div className="muted" style={{ fontSize: 13 }}>
          {plans.length} {plans.length === 1 ? 'study plan' : 'study plans'}
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn"
            onClick={onOpenAiGenerator}
          >
            ✦ Generate with AI
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void handleCopyAgentPrompt()}
          >
            {copied ? 'Copied Prompt ✓' : 'Copy Prompt'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setCreating(true)}
          >
            + New Study Plan
          </button>
        </div>
      </div>

      {plans.length === 0 ? (
        <div className="card empty-state">
          No study plans yet. Create one manually or copy the agent prompt to
          have your AI agent build one for a target job.
        </div>
      ) : (
        <div className="plans-grid">
          {plans.map((plan) => {
            const solvedProbs = plan.problemIds.filter(
              (id) => problems[id]?.solved,
            ).length;
            const doneOther = plan.otherItems.filter((i) => i.done).length;
            const total = plan.problemIds.length + plan.otherItems.length;
            const done = solvedProbs + doneOther;
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;

            return (
              <div
                key={plan.id}
                className="card plan-card"
                onClick={() => setSelectedPlanId(plan.id)}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: 8,
                  }}
                >
                  <h3>{plan.title}</h3>
                  {plan.targetCompany && (
                    <span className="badge">{plan.targetCompany}</span>
                  )}
                </div>

                {plan.why && (
                  <p
                    className="muted"
                    style={{
                      margin: 0,
                      fontSize: 13,
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }}
                  >
                    {plan.why}
                  </p>
                )}

                <div style={{ marginTop: 'auto' }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 12,
                      marginBottom: 6,
                    }}
                    className="muted"
                  >
                    <span>
                      {done}/{total} done ({plan.problemIds.length} LC
                      {plan.otherItems.length > 0
                        ? ` · ${plan.otherItems.length} other`
                        : ''}
                      )
                    </span>
                    <span>{plan.dueDate ? `Due ${plan.dueDate}` : 'No due date'}</span>
                  </div>
                  <div className="progress-bar">
                    <div
                      className="progress-fill"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {creating && (
        <StudyPlanModal
          onClose={() => setCreating(false)}
          onCreate={onCreatePlan}
          onUpdate={onUpdatePlan}
        />
      )}
    </section>
  );
}
