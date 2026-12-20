import type { Relations } from "./eqrel";
import {
  addCongruence,
  addMatches,
  addPreunification,
  addReflexivity,
  addStringEqualities,
  addSymmetricMatches,
  addTransitivity,
} from "./equality-rules";
import type { Expr, Expressions } from "./expr";
import type { Index } from "./index-table";
import type { Queue } from "./node";
import {
  addAbsurd,
  addAlpha,
  addBeta,
  addClosure,
  addDelta,
  addGamma,
  addJunctionTree,
  addUnfold,
  addUseless,
} from "./propositional-rules";
import { addExtensionNodes } from "./tla/tla";

export interface SearchContext {
  index: Index;
  relations: Relations;
  exprs: Expressions;
}

export type SearchRule = (
  context: SearchContext,
  queue: Queue,
  formula: Expr,
  goalness: number,
) => boolean;

const RULES: SearchRule[] = [
  addAbsurd,
  addClosure,
  addExtensionNodes,
  addJunctionTree,
  addAlpha,
  addBeta,
  addStringEqualities,
  addDelta,
  addGamma,
  addUnfold,
  addReflexivity,
  addPreunification,
  addCongruence,
  addTransitivity,
  addSymmetricMatches,
  addMatches,
  addUseless,
];

export const addNodes = (context: SearchContext, queue: Queue, formula: Expr, goalness: number) => {
  for (let index = 0; index < RULES.length; index++) {
    if (RULES[index](context, queue, formula, goalness)) break;
  }
};
