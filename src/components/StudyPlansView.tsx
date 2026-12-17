import { useState } from 'react';
import type {
  CreateStudyPlanInput,
  ProblemsMap,
  StudyPlan,
  UpdateProblemInput,
  UpdateStudyPlanInput,
} from '../../shared/types';
import { computePlanProgress } from '../utils/ui';
import { StudyPlanDetail } from './StudyPlanDetail';
import { StudyPlanModal } from './StudyPlanModal';

interface StudyPlansViewProps {
  plans: StudyPlan[];
  problems: ProblemsMap;
  selectedPlanId: string | null;
  onSelectPlan: (id: string | null) => void;
  justCreatedSummary?: string | null;
  onDismissBanner?: () => void;
  onCreatePlan: (input: CreateStudyPlanInput) => Promise<void>;
  onUpdatePlan: (id: string, patch: UpdateStudyPlanInput) => Promise<void>;
  onDeletePlan: (id: string) => Promise<void>;
  onUpdateProblem: (id: string, patch: UpdateProblemInput) => Promise<void>;
  onOpenAiGenerator: () => void;
}

export function StudyPlansView({
  plans,
  problems,
  selectedPlanId,
  onSelectPlan,
  justCreatedSummary,
  onDismissBanner,
  onCreatePlan,
  onUpdatePlan,
  onDeletePlan,
  onUpdateProblem,
  onOpenAiGenerator,
}: StudyPlansViewProps) {
  const [creating, setCreating] = useState(false);

  const activePlan = plans.find((p) => p.id === selectedPlanId) ?? null;

  if (activePlan) {
    return (
      <StudyPlanDetail
        plan={activePlan}
        problems={problems}
        justCreatedSummary={justCreatedSummary}
        onDismissBanner={onDismissBanner}
        onBack={() => onSelectPlan(null)}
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
            onClick={() => setCreating(true)}
          >
            + Manual Plan
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={onOpenAiGenerator}
          >
            ✦ Generate Study Plan
          </button>
        </div>
      </div>

      {plans.length === 0 ? (
        <div className="card empty-state">
          No study plans yet. Click <strong>✦ Generate Study Plan</strong> to
          build one with AI, or create one manually.
        </div>
      ) : (
        <div className="plans-grid">
          {plans.map((plan) => {
            const { existingProblemCount, total, done, pct } =
              computePlanProgress(plan, problems);

            return (
              <div
                key={plan.id}
                className="card plan-card"
                onClick={() => onSelectPlan(plan.id)}
              >
                <div className="plan-card-header">
                  <h3>{plan.title}</h3>
                  {plan.targetCompany && (
                    <span className="badge">{plan.targetCompany}</span>
                  )}
                </div>

                {plan.why && <p className="muted plan-card-why">{plan.why}</p>}

                <div style={{ marginTop: 'auto' }}>
                  <div className="muted plan-card-meta">
                    <span>
                      {done}/{total} done ({existingProblemCount} LC
                      {plan.otherItems.length > 0
                        ? ` · ${plan.otherItems.length} other`
                        : ''}
                      )
                    </span>
                    <span>
                      {plan.dueDate ? `Due ${plan.dueDate}` : 'No due date'}
                    </span>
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
          onSubmit={onCreatePlan}
        />
      )}
    </section>
  );
}
