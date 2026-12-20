import type { AstManager } from "./ast";
import { ctxSimplify } from "./ctx-simplify";
import { collectUnconstrained, disableQuantified } from "./elim-uncnstr";
import { Goal } from "./goal";
import { propagateValues } from "./propagate-values";
import { applyQeLite } from "./qe-lite";
import { Rewriter } from "./rewriter";
import { type RewriterOptions, TACTIC_REWRITER_OPTIONS } from "./rewriter-options";
import { RefVector } from "./ref-vector";
import { RewriterTpl } from "./rewriter-tpl";

export const simplifyGoal = (manager: AstManager, goal: Goal, options: RewriterOptions) => {
  const rewriter = new Rewriter(manager, options);
  rewriteGoal(manager, goal, rewriter);
  rewriter.release();
};

export class SimplifyTactic {
  private rewriter: Rewriter;

  constructor(
    private readonly manager: AstManager,
    private readonly options: RewriterOptions,
  ) {
    this.rewriter = new Rewriter(manager, options);
  }

  run(goal: Goal) {
    rewriteGoal(this.manager, goal, this.rewriter);
    // Z3's mk_simplify_tactic wraps the tactic in clean, which rebuilds its rewriter after each run.
    this.rewriter.release();
    this.rewriter = new Rewriter(this.manager, this.options);
  }

  release() {
    this.rewriter.release();
  }
}

const rewriteGoal = (manager: AstManager, goal: Goal, rewriter: Rewriter) => {
  goal.depth++;
  if (goal.isInconsistent) return;
  const size = goal.forms.size;
  let rewritten = -1;
  for (let index = 0; index < size && !goal.isInconsistent; index++) {
    const result = rewriter.rewrite(goal.forms.get(index));
    if (rewritten !== -1) manager.decRef(rewritten);
    rewritten = result;
    goal.update(index, rewritten, goal.getDependency(index));
  }
  if (rewritten !== -1) manager.decRef(rewritten);
  goal.elimRedundancies();
};

// Z3's elim_uncnstr rewriter runs twice over the formulas and counts its steps, though the elimination is not ported.
const elimUncnstr = (manager: AstManager, goal: Goal) => {
  const isRewriting = collectUnconstrained(manager, goal).size > 0;
  disableQuantified(manager, goal, new RefVector(manager));
  if (!isRewriting) return;
  const rewriter = new RewriterTpl(manager);
  for (let round = 0; round < 2; round++) {
    for (const form of goal.forms.items) manager.decRef(rewriter.rewrite(form));
    rewriter.reset();
  }
  rewriter.release();
};

export const applyUfniaTactic = (manager: AstManager, assertions: number[]) => {
  const goal = new Goal(manager);
  for (const assertion of assertions) goal.assert(assertion);
  simplifyGoal(manager, goal, TACTIC_REWRITER_OPTIONS);
  const steps = [
    () => propagateValues(manager, goal),
    () => ctxSimplify(manager, goal, 30, 5000000),
    () => simplifyGoal(manager, goal, { ...TACTIC_REWRITER_OPTIONS, isPullingCheapIte: true }),
    () => elimUncnstr(manager, goal),
    () => simplifyGoal(manager, goal, TACTIC_REWRITER_OPTIONS),
    () => applyQeLite(manager, goal),
  ];
  for (const step of steps) {
    if (goal.isInconsistent || goal.forms.size === 0) break;
    step();
  }
  return goal;
};
