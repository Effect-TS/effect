import { OP_EQ } from "./ast";
import { CLS_TH_LEMMA } from "./clause";
import type { Context } from "./context";
import type { Literal } from "./literal";
import { negate } from "./literal";

const DACK_THRESHOLD = 10;
const DACK_FACTOR = 0.1;
const DACK_GC = 2000;
const DACK_GC_INV_DECAY = 0.8;

interface AppPair {
  first: number;
  second: number;
  key: string;
}

export class DynAckManager {
  private appPair2NumOccs = new Map<string, number>();
  private appPairs: AppPair[] = [];
  private toInstantiate: AppPair[] = [];
  private qhead = 0;
  private numInstances = 0;
  private numPropagationsSinceLastGc = 0;
  private instantiated = new Set<string>();

  constructor(private readonly context: Context) {}

  release() {
    this.resetAppPairs();
  }

  private resetAppPairs() {
    const manager = this.context.manager;
    for (const pair of this.appPairs) {
      manager.decRef(pair.first);
      manager.decRef(pair.second);
    }
    this.appPairs = [];
  }

  initSearchEh() {
    this.appPair2NumOccs.clear();
    this.resetAppPairs();
    this.toInstantiate = [];
    this.qhead = 0;
    this.numInstances = 0;
    this.numPropagationsSinceLastGc = 0;
  }

  cgConflictEh(inputFirst: number, inputSecond: number) {
    const manager = this.context.manager;
    if (manager.funcDecls[manager.decls[inputFirst]].op === OP_EQ) return;
    const isSwapped = manager.ids[inputFirst] > manager.ids[inputSecond];
    const first = isSwapped ? inputSecond : inputFirst;
    const second = isSwapped ? inputFirst : inputSecond;
    const key = `${first},${second}`;
    if (this.instantiated.has(key)) return;
    const previous = this.appPair2NumOccs.get(key);
    const pair = { first, second, key };
    if (previous === undefined) {
      manager.incRef(first);
      manager.incRef(second);
      this.appPairs.push(pair);
    }
    const numOccs = (previous ?? 0) + 1;
    this.appPair2NumOccs.set(key, numOccs);
    if (numOccs === DACK_THRESHOLD) this.toInstantiate.push(pair);
  }

  private gc() {
    const manager = this.context.manager;
    this.toInstantiate = [];
    this.qhead = 0;
    let kept = 0;
    for (const pair of this.appPairs) {
      if (this.instantiated.has(pair.key)) {
        manager.decRef(pair.first);
        manager.decRef(pair.second);
        continue;
      }
      const numOccs = Math.trunc((this.appPair2NumOccs.get(pair.key) ?? 0) * DACK_GC_INV_DECAY);
      if (numOccs <= 1) {
        this.appPair2NumOccs.delete(pair.key);
        manager.decRef(pair.first);
        manager.decRef(pair.second);
        continue;
      }
      this.appPairs[kept++] = pair;
      this.appPair2NumOccs.set(pair.key, numOccs);
      if (numOccs >= DACK_THRESHOLD) this.toInstantiate.push(pair);
    }
    this.appPairs.length = kept;
    const getNumOccs = (pair: AppPair) => this.appPair2NumOccs.get(pair.key) ?? 0;
    this.toInstantiate.sort((left, right) => getNumOccs(right) - getNumOccs(left));
  }

  propagateEh() {
    this.numPropagationsSinceLastGc++;
    if (this.numPropagationsSinceLastGc > DACK_GC) {
      this.gc();
      this.numPropagationsSinceLastGc = 0;
    }
    const maxInstances = Math.trunc(this.context.getNumConflicts() * DACK_FACTOR);
    while (this.numInstances < maxInstances && this.qhead < this.toInstantiate.length) {
      const pair = this.toInstantiate[this.qhead];
      this.qhead++;
      this.numInstances++;
      this.instantiate(pair);
    }
  }

  private mkEq(first: number, second: number) {
    const context = this.context;
    const eq = context.manager.mkEq(first, second);
    context.internalize(eq, true);
    return context.getLiteral(eq);
  }

  private instantiate(pair: AppPair) {
    const context = this.context;
    const manager = context.manager;
    const literals: Literal[] = [];
    for (let index = 0; index < manager.getNumArgs(pair.first); index++)
      if (manager.getArg(pair.first, index) !== manager.getArg(pair.second, index))
        literals.push(
          negate(this.mkEq(manager.getArg(pair.first, index), manager.getArg(pair.second, index))),
        );
    this.appPair2NumOccs.delete(pair.key);
    this.instantiated.add(pair.key);
    literals.push(this.mkEq(pair.first, pair.second));
    for (const literal of literals) context.markLiteralAsRelevant(literal);
    context.mkClause(literals, null, CLS_TH_LEMMA, () => this.instantiated.delete(pair.key));
  }
}
