import { Rational } from "../rational";
import {
  type Nex,
  type NexMul,
  type NexSum,
  containsVar,
  getPowersFromMul,
  getVarsOfExpr,
  isLinear,
} from "./nex";
import type { NexCreator } from "./nex-creator";

interface NexSlot {
  get(): Nex;
  set(value: Nex): void;
}

interface Limit {
  inc(): boolean;
}

const getMulChildSlot = (mul: NexMul, index: number): NexSlot => ({
  get: () => mul.children[index].expr,
  set: (value) => {
    mul.children[index] = { expr: value, power: mul.children[index].power };
  },
});

const getSumChildSlot = (sum: NexSum, index: number): NexSlot => ({
  get: () => sum.children[index],
  set: (value) => {
    sum.children[index] = value;
  },
});

const isDivisibleByVar = (expr: Nex, variable: number) =>
  (expr.kind === "mul" && containsVar(expr, variable)) ||
  (expr.kind === "var" && expr.variable === variable);

const hasCommonFactor = (expr: Nex) => {
  const children = expr.kind === "sum" ? expr.children : [expr];
  for (const variable of getVarsOfExpr(children[0]))
    if (children.slice(1).every((child) => containsVar(child, variable))) return true;
  return false;
};

export class CrossNested {
  private root: Nex = { kind: "sum", children: [] };
  private isDone = false;
  private isLimitExceeded = false;
  private reported = 0;

  constructor(
    private readonly callOnResult: (expr: Nex) => boolean,
    private readonly varIsFixed: (variable: number) => boolean,
    private readonly limit: Limit,
    private randomSeed: number,
    private readonly nexCreator: NexCreator,
  ) {}

  run(expr: Nex) {
    this.root = expr;
    const rootSlot: NexSlot = {
      get: () => this.root,
      set: (value) => {
        this.root = value;
      },
    };
    this.exploreExprOnFrontElem(rootSlot, []);
  }

  done() {
    return this.isDone;
  }

  private nextRandom() {
    this.randomSeed = (Math.imul(this.randomSeed, 214013) + 2531011) >>> 0;
    return (this.randomSeed >>> 16) & 0x7fff;
  }

  private report() {
    this.isDone = this.callOnResult(this.root) || ++this.reported > 100;
  }

  private extractCommonFactor(sum: NexSum) {
    const size = sum.children.length;
    const factors = [...this.nexCreator.occurencesMap]
      .filter((entry) => entry[1].occs === size)
      .map((entry) => ({ expr: this.nexCreator.mkVar(entry[0]), power: entry[1].power }));
    if (factors.length === 0) return null;
    return this.nexCreator.mkMulWithPowers(Rational.one, factors);
  }

  private proceedWithCommonFactor(slot: NexSlot, expr: NexSum, front: NexSlot[]) {
    const factor = this.extractCommonFactor(expr);
    if (factor === null) return false;
    const quotient = this.nexCreator.simplify(this.nexCreator.mkDiv(expr, factor));
    const product = this.nexCreator.mkMul(factor, quotient);
    slot.set(product);
    this.exploreExprOnFrontElem(getMulChildSlot(product, 1), front);
    return true;
  }

  private exploreExprOnFrontElemVars(slot: NexSlot, front: NexSlot[], vars: number[]) {
    const copyOfExpr = slot.get();
    const copyOfFront = front.map((frontSlot) => frontSlot.get());
    for (const variable of vars) {
      if (this.isDone || this.isLimitExceeded) return;
      if (this.varIsFixed(variable)) continue;
      this.exploreOfExprOnSumAndVar(slot, variable, [...front]);
      if (this.isDone || this.isLimitExceeded) return;
      slot.set(copyOfExpr);
      for (let index = 0; index < front.length; index++) {
        const frontSlot = front[index];
        frontSlot.set(copyOfFront[index]);
      }
    }
  }

  private calcOccurences(sum: NexSum) {
    const occurences = this.nexCreator.occurencesMap;
    occurences.clear();
    this.nexCreator.powers.clear();
    for (const child of sum.children) {
      if (child.kind === "mul") {
        getPowersFromMul(child, this.nexCreator.powers);
        for (const entry of this.nexCreator.powers) {
          const occ = occurences.get(entry[0]);
          if (occ === undefined) occurences.set(entry[0], { occs: 1, power: entry[1] });
          else {
            occ.occs++;
            occ.power = Math.min(occ.power, entry[1]);
          }
        }
      } else if (child.kind === "var") {
        const occ = occurences.get(child.variable);
        if (occ === undefined) occurences.set(child.variable, { occs: 1, power: 1 });
        else {
          occ.occs++;
          occ.power = 1;
        }
      }
    }
    for (const entry of occurences) if (entry[1].occs <= 1) occurences.delete(entry[0]);
  }

  private getVarsFromOccurencesMap() {
    const occurences = this.nexCreator.occurencesMap;
    const isRandomBit = this.nextRandom() % 2 === 1;
    return Array.from(occurences, (entry) => entry[0]).sort((first, second) => {
      const firstOcc = occurences.get(first);
      const secondOcc = occurences.get(second);
      if (firstOcc === undefined || secondOcc === undefined) return 0;
      if (firstOcc.occs !== secondOcc.occs) return secondOcc.occs - firstOcc.occs;
      if (firstOcc.power !== secondOcc.power) return secondOcc.power - firstOcc.power;
      return isRandomBit ? first - second : second - first;
    });
  }

  private exploreExprOnFrontElem(slot: NexSlot, front: NexSlot[]) {
    if (this.isDone || this.isLimitExceeded) return;
    if (!this.limit.inc()) {
      this.isLimitExceeded = true;
      return;
    }
    const expr = slot.get();
    if (expr.kind === "sum") {
      this.calcOccurences(expr);
      if (this.proceedWithCommonFactor(slot, expr, [...front])) return;
      const vars = this.getVarsFromOccurencesMap();
      if (vars.length > 0) return this.exploreExprOnFrontElemVars(slot, front, vars);
    }
    const next = front.pop();
    if (next === undefined) return this.report();
    this.exploreExprOnFrontElem(next, front);
  }

  private exploreOfExprOnSumAndVar(slot: NexSlot, variable: number, front: NexSlot[]) {
    if (this.isDone || this.isLimitExceeded) return;
    if (!this.limit.inc()) {
      this.isLimitExceeded = true;
      return;
    }
    if (!this.splitWithVar(slot, variable, front)) return;
    const next = front.pop();
    if (next === undefined) return this.report();
    this.exploreExprOnFrontElem(next, front);
  }

  private splitWithVar(slot: NexSlot, variable: number, front: NexSlot[]) {
    const expr = slot.get();
    if (expr.kind !== "sum") return false;
    const quotients: Nex[] = [];
    const rest: Nex[] = [];
    for (const child of expr.children) {
      if (isDivisibleByVar(child, variable))
        quotients.push(this.nexCreator.mkDivByVar(child, variable));
      else rest.push(child);
    }
    const quotient = this.nexCreator.simplifySum(this.nexCreator.mkSum(quotients));
    const remainder = rest.length === 1 ? rest[0] : this.nexCreator.mkSum(rest);
    if (hasCommonFactor(quotient)) return false;
    const product = this.nexCreator.mkMul(this.nexCreator.mkVar(variable), quotient);
    const split = this.nexCreator.mkSum([product, remainder]);
    slot.set(split);
    if (!isLinear(quotient)) front.push(getMulChildSlot(product, 1));
    if (remainder.kind === "sum" && !isLinear(remainder)) front.push(getSumChildSlot(split, 1));
    return true;
  }
}
