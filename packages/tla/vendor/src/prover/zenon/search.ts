import { TlaZenonError } from "../../errors";
import { difference, IN_ID, isApp, isDisjoint, isMeta, isRelation, union, type Expr } from "./expr";
import { getLimitFailure, type Limits } from "./limits";
import { cloneQueue, EMPTY_QUEUE, getQueueHead, removeNode, type Node, type Queue } from "./node";
import type { Definition } from "./parse";
import type { Hypothesis } from "./phrase";
import type { Proof, Rule } from "./proof";
import { addNodes, type SearchContext } from "./rules";

const EMPTY_BRANCH: Expr[] = [];

const isTrivial = (context: SearchContext, formula: Expr) =>
  formula.kind === "true" ||
  (formula.kind === "not" && formula.args[0].kind === "false") ||
  (isRelation(formula) &&
    formula.args[0] === formula.args[1] &&
    context.relations.isReflexiveById(formula.symbolId));

const reduceBranch = (context: SearchContext, branch: Expr[], emptysetId: number) => {
  const length = branch.length;
  const exprs = context.exprs;
  const index = context.index;
  const relations = context.relations;
  if (length === 1) {
    const formula = branch[0];
    if (
      isTrivial(context, formula) ||
      (formula.kind === "not" &&
        formula.args[0].kind === "app" &&
        formula.args[0].symbolId === IN_ID &&
        formula.args[0].args.length === 2 &&
        formula.args[0].args[1].kind === "var" &&
        formula.args[0].args[1].symbolId === emptysetId) ||
      index.isMember(formula)
    ) {
      return EMPTY_BRANCH;
    }
    const isNeg = formula.kind === "not";
    const atom = isNeg ? formula.args[0] : formula;
    if (isRelation(atom) && relations.isSymmetricById(atom.symbolId)) {
      const swapped = exprs.peekApp2ById(atom.symbolId, atom.args[1], atom.args[0]);
      if (swapped === undefined) return branch;
      const reversed = isNeg ? exprs.peekNot(swapped) : swapped;
      return reversed !== undefined && index.isMember(reversed) ? EMPTY_BRANCH : branch;
    }
    return branch;
  }
  const kept: Expr[] = [];
  for (let position = 0; position < length; position++) {
    const formula = branch[position];
    if (
      isTrivial(context, formula) ||
      (formula.kind === "not" &&
        formula.args[0].kind === "app" &&
        formula.args[0].symbolId === IN_ID &&
        formula.args[0].args.length === 2 &&
        formula.args[0].args[1].kind === "var" &&
        formula.args[0].args[1].symbolId === emptysetId)
    )
      continue;
    if (index.isMember(formula) || kept.includes(formula)) continue;
    const isNeg = formula.kind === "not";
    const atom = isNeg ? formula.args[0] : formula;
    if (isRelation(atom) && relations.isSymmetricById(atom.symbolId)) {
      const swapped = exprs.peekApp2ById(atom.symbolId, atom.args[1], atom.args[0]);
      if (swapped === undefined) {
        kept.push(formula);
        continue;
      }
      const reversed = isNeg ? exprs.peekNot(swapped) : swapped;
      if (reversed === undefined || (!index.isMember(reversed) && !kept.includes(reversed))) {
        kept.push(formula);
      }
      continue;
    }
    kept.push(formula);
  }
  if (kept.length > 1) kept.reverse();
  return kept;
};

const isNotMetaEquality = (formula: Expr): boolean => {
  if (formula.kind === "app" && formula.args.length === 2 && formula.symbol === "=")
    return !isMeta(formula.args[0]) && !isMeta(formula.args[1]);
  if (formula.kind === "app" && formula.args.length === 3 && formula.args[0].kind === "var")
    return !(formula.args[0].symbol === "_" && isMeta(formula.args[1]));
  if (formula.kind === "app" && formula.args.length === 2) return !isMeta(formula.args[1]);
  if (formula.kind === "and" || formula.kind === "or")
    return isNotMetaEquality(formula.args[0]) || isNotMetaEquality(formula.args[1]);
  return true;
};

const isNotTrivial = (formula: Expr): boolean => {
  if (formula.kind === "not" && isApp(formula.args[0], "=", 2)) {
    const atom = formula.args[0];
    return !isMeta(atom.args[0]) && !isMeta(atom.args[1]);
  }
  if (formula.kind === "not" && isApp(formula.args[0], "TLA.in", 2)) {
    const atom = formula.args[0];
    if (isMeta(atom.args[0]) && atom.args[1].kind === "var")
      return atom.args[1].symbol === "TLA.emptyset";
    return true;
  }
  if (formula.kind === "and" || formula.kind === "or")
    return isNotTrivial(formula.args[0]) || isNotTrivial(formula.args[1]);
  return true;
};

const countMetas = (formulas: Expr[]) => {
  let seenSingle: Expr | undefined;
  let seenSet: Set<Expr> | undefined;
  let count = 0;
  for (let position = 0; position < formulas.length; position++) {
    const formula = formulas[position];
    const metas = formula.metas;
    if (metas.length === 0 || !isNotMetaEquality(formula)) continue;
    for (let metaIndex = 0; metaIndex < metas.length; metaIndex++) {
      const meta = metas[metaIndex];
      if (meta.metas.length !== 0) continue;
      if (seenSet !== undefined) {
        if (!seenSet.has(meta)) {
          seenSet.add(meta);
          count++;
        }
      } else if (seenSingle === undefined) {
        seenSingle = meta;
        count = 1;
      } else if (seenSingle !== meta) {
        seenSet = new Set([seenSingle, meta]);
        count = 2;
      }
    }
  }
  return count;
};

type BranchState = "open" | Proof;

const findOpenBranch = (searchNode: Node, states: BranchState[]) => {
  const last = states.length - 1;
  if (last < 0) return undefined;
  const branches = searchNode.branches;
  if (states[last] === "open") {
    const lastBranch = branches[last];
    for (let position = 0; position < lastBranch.length; position++) {
      if (isNotMetaEquality(lastBranch[position])) return last;
    }
  }
  let openCount = 0;
  let firstOpen = -1;
  for (let index = last; index >= 0; index--) {
    if (states[index] === "open") {
      if (firstOpen === -1) firstOpen = index;
      openCount++;
    }
  }
  if (openCount === 0) return undefined;
  if (openCount === 1) return firstOpen;
  let bestIndex = -1;
  let bestNontrivial = 0;
  let bestMetas = 0;
  let bestSize = 0;
  for (let index = last; index >= 0; index--) {
    if (states[index] !== "open") continue;
    const formulas = branches[index];
    let nontrivial = 0;
    let size = 0;
    for (let position = 0; position < formulas.length; position++) {
      const formula = formulas[position];
      size += formula.size;
      if (isNotTrivial(formula)) nontrivial++;
    }
    const metas = countMetas(formulas);
    if (bestIndex === -1 || bestNontrivial === 0) {
      bestIndex = index;
      bestNontrivial = nontrivial;
      bestMetas = metas;
      bestSize = size;
      continue;
    }
    if (nontrivial > 0 && (metas > bestMetas || (metas === bestMetas && size < bestSize))) {
      bestIndex = index;
      bestNontrivial = nontrivial;
      bestMetas = metas;
      bestSize = size;
    }
  }
  return bestIndex;
};

const isGoodLemma = (rule: Rule) =>
  rule.name !== "close" &&
  rule.name !== "close_refl" &&
  rule.name !== "close_sym" &&
  rule.name !== "false" &&
  rule.name !== "not_true";

interface Frame {
  node: Node;
  queue: Queue;
  states: BranchState[];
  current: number;
}

interface SearchStatistics {
  inferences: number;
  proofNodes: number;
  reusedProofs: Set<Proof>;
}

export type SearchFailure = "exhausted" | "time limit" | "memory limit" | "aborted";

// Zenon gives up once its heap passes 1 GB, which this estimate models.
const getHeapWords = (context: SearchContext, queue: Queue) =>
  2_000_000 + 20 * context.exprs.getCreatedCount() + 1.1 * queue.nodeWords;

const MAX_HEAP_WORDS = 1_000_000_000 / 8;

export const search = (
  context: SearchContext,
  definitions: Definition[],
  hypotheses: Hypothesis[],
  limits: Limits,
  statistics: SearchStatistics,
): Proof | SearchFailure => {
  const index = context.index;
  const emptysetId = context.exprs.getSymbolId("TLA.emptyset");
  for (let position = 0; position < definitions.length; position++)
    index.addDefinition(definitions[position]);
  const initialFormulas: Expr[] = [];
  const initialGoalnesses: number[] = [];
  for (let position = 0; position < hypotheses.length; position++) {
    const hypothesis = hypotheses[position];
    if (!initialFormulas.includes(hypothesis.formula)) {
      initialFormulas.push(hypothesis.formula);
      initialGoalnesses.push(hypothesis.goalness);
    }
  }
  initialFormulas.reverse();
  initialGoalnesses.reverse();

  const stack: Frame[] = [];
  let forms: Expr[] = initialFormulas;
  let formGoalnesses: number[] | undefined = initialGoalnesses;
  let formGoalness = 0;
  let formIndex = 0;
  let queue = cloneQueue(EMPTY_QUEUE);

  const makeResult = (searchNode: Node, states: BranchState[]): Proof => {
    let conclusions: Expr[] = [];
    const subproofs: Proof[] = [];
    for (let branchIndex = 0; branchIndex < states.length; branchIndex++) {
      const state = states[branchIndex];

      if (state === "open") throw new TlaZenonError("Zenon: an open branch in a closed node");
      subproofs.push(state);
      conclusions = union(
        difference(state.conclusions, searchNode.branches[branchIndex]),
        conclusions,
      );
    }
    statistics.proofNodes++;
    const proof: Proof = {
      conclusions: union(searchNode.conclusions, conclusions),
      rule: searchNode.rule,
      uses: searchNode.conclusions,
      subproofs,
    };
    if (isGoodLemma(searchNode.rule)) index.addLemma(proof);
    return proof;
  };

  const advance = (
    searchNode: Node,
    nodeQueue: Queue,
    states: BranchState[],
  ): Proof | undefined => {
    let currentNode = searchNode;
    let currentQueue = nodeQueue;
    let currentStates = states;
    for (;;) {
      const open = findOpenBranch(currentNode, currentStates);
      if (open !== undefined) {
        let hasOtherOpen = false;
        for (let branchIndex = 0; branchIndex < currentStates.length; branchIndex++) {
          if (branchIndex !== open && currentStates[branchIndex] === "open") {
            hasOtherOpen = true;
            break;
          }
        }
        stack.push({
          node: currentNode,
          queue: hasOtherOpen ? cloneQueue(currentQueue) : EMPTY_QUEUE,
          states: currentStates,
          current: open,
        });
        forms = currentNode.branches[open];
        formGoalnesses = undefined;
        formGoalness = currentNode.goalness;
        formIndex = 0;
        queue = currentQueue;
        return undefined;
      }
      const result = makeResult(currentNode, currentStates);
      const closed = unwind(result);
      if (closed !== undefined) return closed;
      const frame = stack[stack.length - 1];
      currentNode = frame.node;
      currentQueue = frame.queue;
      currentStates = frame.states;
      stack.pop();
    }
  };

  const unwind = (proof: Proof): Proof | undefined => {
    for (;;) {
      const frame = stack.pop();
      if (frame === undefined) return proof;
      const branch = frame.node.branches[frame.current];
      for (let position = branch.length - 1; position >= 0; position--)
        if (index.isMember(branch[position])) index.remove(branch[position]);
      if (isDisjoint(branch, proof.conclusions)) continue;
      frame.states[frame.current] = proof;
      stack.push(frame);
      return undefined;
    }
  };

  for (;;) {
    const limitFailure = getLimitFailure(limits);
    if (limitFailure !== undefined) return limitFailure;
    if (getHeapWords(context, queue) > MAX_HEAP_WORDS) return "memory limit";
    if (formIndex < forms.length) {
      const formula = forms[formIndex];
      const goalness = formGoalnesses !== undefined ? formGoalnesses[formIndex] : formGoalness;
      formIndex++;
      if (isTrivial(context, formula)) continue;
      index.add(formula, goalness);
      addNodes(context, queue, formula, goalness);
      continue;
    }
    if (index.hasPendingLemma()) {
      const head = getQueueHead(queue);
      const lemma = head === undefined || isGoodLemma(head.rule) ? index.searchLemma() : undefined;
      if (lemma !== undefined) {
        statistics.reusedProofs.add(lemma);
        const closed = unwind(lemma);
        if (closed !== undefined) return closed;
        const frame = stack[stack.length - 1];
        stack.pop();
        const result = advance(frame.node, frame.queue, frame.states);
        if (result !== undefined) return result;
        continue;
      }
    }
    for (;;) {
      statistics.inferences++;
      const popped = removeNode(queue);
      if (popped === undefined) return "exhausted";
      if (popped.materialize !== undefined) popped.materialize(popped);
      const branches = popped.branches;
      const branchCount = branches.length;
      if (branchCount === 0) {
        statistics.proofNodes++;
        const leafProof: Proof = {
          conclusions: popped.conclusions,
          rule: popped.rule,
          uses: popped.conclusions,
          subproofs: [],
        };
        if (isGoodLemma(popped.rule)) index.addLemma(leafProof);
        const closed = unwind(leafProof);
        if (closed !== undefined) return closed;
        const frame = stack[stack.length - 1];
        stack.pop();
        const result = advance(frame.node, frame.queue, frame.states);
        if (result !== undefined) return result;
        break;
      }
      if (branchCount === 1) {
        const reducedBranch = reduceBranch(context, branches[0], emptysetId);
        if (reducedBranch.length === 0) continue;
        const searchNode: Node = {
          conclusions: popped.conclusions,
          rule: popped.rule,
          priority: popped.priority,
          goalness: popped.goalness,
          branches: [reducedBranch],
        };
        stack.push({
          node: searchNode,
          queue: EMPTY_QUEUE,
          states: ["open"],
          current: 0,
        });
        forms = reducedBranch;
        formGoalnesses = undefined;
        formGoalness = popped.goalness;
        formIndex = 0;
        break;
      }
      let reduced: Expr[][];
      let states: BranchState[];
      if (branchCount === 2) {
        const branchZero = reduceBranch(context, branches[0], emptysetId);
        if (branchZero.length === 0) continue;
        const branchOne = reduceBranch(context, branches[1], emptysetId);
        if (branchOne.length === 0) continue;
        reduced = [branchZero, branchOne];
        states = ["open", "open"];
      } else {
        reduced = [];
        states = [];
        let isDead = false;
        for (let branchIndex = 0; branchIndex < branchCount; branchIndex++) {
          const reducedBranch = reduceBranch(context, branches[branchIndex], emptysetId);
          if (reducedBranch.length === 0) {
            isDead = true;
            break;
          }
          reduced.push(reducedBranch);
          states.push("open");
        }
        if (isDead) continue;
      }
      const searchNode: Node = {
        conclusions: popped.conclusions,
        rule: popped.rule,
        priority: popped.priority,
        goalness: popped.goalness,
        branches: reduced,
      };
      const result = advance(searchNode, queue, states);
      if (result !== undefined) return result;
      break;
    }
  }
};
