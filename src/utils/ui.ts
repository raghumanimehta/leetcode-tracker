import type { Difficulty, ProblemsMap, StudyPlan } from '../../shared/types';

export function difficultyClass(diff: Difficulty): string {
  if (diff === 'Easy') return 'badge badge-easy';
  if (diff === 'Medium') return 'badge badge-medium';
  return 'badge badge-hard';
}

export function computePlanProgress(plan: StudyPlan, problems: ProblemsMap) {
  const existingProblemIds = plan.problemIds.filter((id) => Boolean(problems[id]));
  const solvedProblems = existingProblemIds.filter((id) => problems[id].solved).length;
  const total = existingProblemIds.length;
  const pct = total > 0 ? Math.round((solvedProblems / total) * 100) : 0;

  return {
    total,
    solved: solvedProblems,
    pct,
  };
}
