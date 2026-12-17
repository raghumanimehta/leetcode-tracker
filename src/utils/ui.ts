import type { ProblemsMap, StudyPlan } from '../../shared/types';

export function difficultyClass(diff?: string): string {
  if (diff === 'Easy') return 'badge badge-easy';
  if (diff === 'Medium') return 'badge badge-medium';
  if (diff === 'Hard') return 'badge badge-hard';
  return 'badge';
}

export function computePlanProgress(plan: StudyPlan, problems: ProblemsMap) {
  const existingProblemIds = plan.problemIds.filter((id) => Boolean(problems[id]));
  const solvedProblems = existingProblemIds.filter(
    (id) => problems[id].solved,
  ).length;
  const doneOther = plan.otherItems.filter((item) => item.done).length;
  const total = existingProblemIds.length + plan.otherItems.length;
  const done = solvedProblems + doneOther;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  return {
    existingProblemCount: existingProblemIds.length,
    solvedProblems,
    doneOther,
    total,
    done,
    pct,
  };
}
