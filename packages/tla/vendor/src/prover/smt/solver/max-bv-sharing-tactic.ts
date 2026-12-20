import type { AstManager } from "./ast";
import { runSimplifier } from "./dependent-expr-state";
import type { Goal } from "./goal";
import { MaxBvSharing } from "./maximize-ac-sharing";

// Z3 never pushes a scope of the simplifier, so its rewriter leaves every formula as it is.
export const runMaxBvSharing = (manager: AstManager) => (goal: Goal) => {
  runSimplifier(goal, false, (state) => {
    const rewriter = new MaxBvSharing(manager);
    return {
      reduce: () => state.rewriteEach((form) => rewriter.rewrite(form)),
      release: () => rewriter.release(),
    };
  });
  return [goal];
};
