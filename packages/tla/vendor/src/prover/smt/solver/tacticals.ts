import { SmtTacticError, SmtCanceledError } from "../../../errors";
import { type Goal, type Dependency, joinDependencies } from "./goal";
import type { Probe } from "./probes";

export interface Tactic {
  (goal: Goal): Goal[];
  cleanup?: () => void;
}

export const withCleanup = (
  run: (goal: Goal) => Goal[],
  cleanup: (() => void) | undefined,
): Tactic => (cleanup === undefined ? run : Object.assign(run, { cleanup }));

const hasCleanup = (tactics: Tactic[]) => tactics.some((tactic) => tactic.cleanup !== undefined);

export const withGuardedCleanup = (run: (goal: Goal) => Goal[], children: Tactic[]) => {
  if (!hasCleanup(children)) return run;
  let isClean = true;
  return withCleanup(
    (goal) => {
      isClean = false;
      return run(goal);
    },
    () => {
      if (isClean) return;
      for (const child of children) child.cleanup?.();
      isClean = true;
    },
  );
};

export const inPlace = (run: (goal: Goal) => void) => (goal: Goal) => {
  run(goal);
  return [goal];
};

export const isDecidedSat = (goals: Goal[]) => goals.length === 1 && goals[0].isDecidedSat();

export const isDecidedUnsat = (goals: Goal[]) => goals.length === 1 && goals[0].isDecidedUnsat();

// Deviation from Z3: and_then and repeat join the subgoals' cores, where Z3 answers an empty core.
const assertUnsat = (goal: Goal, unsatGoals: Goal[]) => {
  goal.resetAll();
  goal.assert(
    goal.manager.falseExpr,
    unsatGoals.reduce<Dependency | undefined>(
      (core, unsatGoal) => joinDependencies(unsatGoal.getDependency(0), core),
      undefined,
    ),
  );
  return [goal];
};

export const runAndThen = (first: Tactic, second: Tactic) =>
  withGuardedCleanup(
    (goal) => {
      const goals = first(goal);
      if (goals.length === 1) {
        const subgoal = goals[0];
        if (subgoal.isDecided()) return goals;
        let subresults: Goal[] = [];
        try {
          subresults = second(subgoal);
          return subresults;
        } finally {
          if (subgoal !== goal && !subresults.includes(subgoal)) subgoal.release();
        }
      }
      const results: Goal[] = [];
      const unsatGoals: Goal[] = [];
      try {
        for (const subgoal of goals) {
          const subresults = second(subgoal);
          if (isDecidedSat(subresults)) return subresults;
          (isDecidedUnsat(subresults) ? unsatGoals : results).push(...subresults);
        }
      } catch (error) {
        for (const subgoal of goals) if (!results.includes(subgoal)) subgoal.release();
        for (const result of results) result.release();
        throw error;
      }
      return results.length > 0 ? results : assertUnsat(goal, unsatGoals);
    },
    [first, second],
  );

export const runOrElse = (tactics: Tactic[]) =>
  withCleanup(
    (goal) => {
      const original = goal.copy();
      try {
        for (const tactic of tactics.slice(0, -1)) {
          try {
            return tactic(goal);
          } catch (error) {
            if (!(error instanceof SmtTacticError || error instanceof SmtCanceledError))
              throw error;
          }
          goal.resetAll();
          goal.copyFrom(original);
        }
        return tactics[tactics.length - 1](goal);
      } finally {
        original.release();
      }
    },
    hasCleanup(tactics)
      ? () => {
          for (const tactic of tactics) tactic.cleanup?.();
        }
      : undefined,
  );

const isEqualGoal = (first: Goal, second: Goal) => {
  if (first.forms.size !== second.forms.size) return false;
  const firstForms = new Set(first.forms.items);
  const secondForms = new Set(second.forms.items);
  return (
    firstForms.size === secondForms.size && [...secondForms].every((form) => firstForms.has(form))
  );
};

export const runRepeat = (tactic: Tactic, maxDepth: number) => {
  const run = (depth: number, goal: Goal): Goal[] => {
    if (depth > maxDepth) return [goal];
    const original = goal.copy();
    const step = (() => {
      try {
        const results = tactic(goal);
        return { results, isEqual: results.length === 1 && isEqualGoal(original, results[0]) };
      } finally {
        original.release();
      }
    })();
    const goals = step.results;
    if (step.isEqual) return goals;
    if (goals.length === 1) return goals[0].isDecided() ? goals : run(depth + 1, goals[0]);
    const results: Goal[] = [];
    const unsatGoals: Goal[] = [];
    for (const subgoal of goals) {
      const subresults = run(depth + 1, subgoal);
      if (isDecidedSat(subresults)) return subresults;
      (isDecidedUnsat(subresults) ? unsatGoals : results).push(...subresults);
    }
    return results.length > 0 ? results : assertUnsat(goal, unsatGoals);
  };
  return (goal: Goal) => run(0, goal);
};

export const runCond = (probe: Probe, onTrue: Tactic, onFalse: Tactic) =>
  withGuardedCleanup(
    (goal) => (probe(goal) === 0 ? onFalse(goal) : onTrue(goal)),
    [onTrue, onFalse],
  );
