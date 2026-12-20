import type { Context } from "./context";
import { FC_CONTINUE, FC_DONE } from "./theory";
import { Mam } from "./e-matching";
import type { Enode } from "./enode";
import type { ObjMap } from "./hashtable";
import { ModelChecker } from "./model-checker";
import { ModelFinder } from "./model-finder";
import type { ProtoModel } from "./proto-model";
import { QiQueue } from "./qi-queue";

export const CHECK_MODEL_SAT = 0;
export const CHECK_MODEL_UNKNOWN = 1;
export const CHECK_MODEL_RESTART = 2;

const QI_MAX_LAZY_MULTIPATTERN_MATCHING = 2;

export class DefaultQuantifierManager {
  readonly quantifiers: number[] = [];
  private generations = new Map<number, number>();
  private qiQueue: QiQueue;
  private mam: Mam;
  private lazyMam: Mam;
  private isActive = false;
  private lazyMatchingIndex = 0;
  private newEnodeQhead = 0;
  private finder: ModelFinder;
  private checker: ModelChecker;

  constructor(private context: Context) {
    this.qiQueue = new QiQueue(context);
    const onMatch = (quantifier: number, bindings: Enode[], maxGeneration: number) =>
      this.addInstance(quantifier, bindings, maxGeneration);
    this.mam = new Mam(context, onMatch);
    this.lazyMam = new Mam(context, onMatch);
    this.finder = new ModelFinder(context);
    this.checker = new ModelChecker(context, this.finder, this);
  }

  release() {
    this.checker.release();
    this.finder.release();
    this.qiQueue.release();
  }

  getNumInstances() {
    return this.qiQueue.numInstances;
  }

  add(quantifier: number, generation: number) {
    this.quantifiers.push(quantifier);
    this.generations.set(quantifier, generation);
    if (this.context.params.isMbqi && this.isMbqiEnabled(quantifier)) {
      this.isActive = true;
      this.finder.registerQuantifier(quantifier);
    }
  }

  isMbqiEnabled(quantifier: number) {
    return this.context.manager
      .getQuantifier(quantifier)
      .qid.startsWith(this.context.config.mbqiId);
  }

  del(quantifier: number) {
    this.quantifiers.pop();
    this.generations.delete(quantifier);
  }

  hasQuantifiers() {
    return this.quantifiers.length > 0;
  }

  getGeneration(quantifier: number) {
    return this.generations.get(quantifier) ?? 0;
  }

  assignEh(quantifier: number) {
    this.isActive = true;
    if (!this.context.config.isEmatching) return;
    const manager = this.context.manager;
    const patterns = manager
      .getQuantifier(quantifier)
      .patterns.map((pattern) => manager.getArgs(pattern));
    const hasUnaryPattern = patterns.some((pattern) => pattern.length === 1);
    const numEagerMultiPatterns =
      this.context.config.qiMaxEagerMultipatterns + (hasUnaryPattern ? 0 : 1);
    let multiPatternIndex = 0;
    for (const pattern of patterns) {
      const isUnary = pattern.length === 1;
      if (!isUnary && multiPatternIndex >= numEagerMultiPatterns)
        this.lazyMam.addPattern(quantifier, pattern);
      else this.mam.addPattern(quantifier, pattern);
      if (!isUnary) multiPatternIndex++;
    }
  }

  isShared(node: Enode) {
    return this.isActive && (this.mam.isShared(node) || this.lazyMam.isShared(node));
  }

  private isUsingEmatching() {
    return this.context.config.isEmatching && this.quantifiers.length > 0;
  }

  addEqEh(first: Enode, second: Enode) {
    if (this.isUsingEmatching()) this.mam.addEqEh(first, second);
  }

  relevantEh(node: Enode) {
    if (!this.isUsingEmatching()) return;
    this.mam.relevantEh(node, false);
    this.lazyMam.relevantEh(node, true);
  }

  push() {
    this.mam.pushScope();
    this.lazyMam.pushScope();
    this.finder.pushScope();
    this.qiQueue.push();
  }

  pop(numScopes: number) {
    this.mam.popScope(numScopes);
    this.lazyMam.popScope(numScopes);
    this.finder.popScope(numScopes);
    this.qiQueue.pop(numScopes);
  }

  canPropagate() {
    return this.qiQueue.hasWork() || (this.isActive && this.mam.hasWork());
  }

  propagate() {
    if (this.isActive) {
      this.mam.match();
      const enodes = this.context.enodes;
      if (
        !this.context.relevancy.isEnabled &&
        this.isUsingEmatching() &&
        enodes.length > this.newEnodeQhead
      ) {
        const saved = this.newEnodeQhead;
        this.context.pushTrail(() => {
          this.newEnodeQhead = saved;
        });
        for (; this.newEnodeQhead < enodes.length; this.newEnodeQhead++) {
          this.mam.relevantEh(enodes[this.newEnodeQhead], false);
          this.lazyMam.relevantEh(enodes[this.newEnodeQhead], true);
        }
      }
    }
    this.qiQueue.instantiate();
  }

  addInstance(quantifier: number, bindings: Enode[], maxGeneration: number) {
    const generation = Math.max(maxGeneration, this.getGeneration(quantifier));
    const roots = this.context.fingerprints.insert(
      quantifier,
      this.context.manager.ids[quantifier],
      bindings,
    );
    if (roots !== null) this.qiQueue.insert(quantifier, roots, generation);
  }

  finalCheckEh(isFull: boolean) {
    if (!isFull) return FC_DONE;
    let result = this.qiQueue.finalCheckEh() ? FC_DONE : FC_CONTINUE;
    if (this.isUsingEmatching() && this.lazyMatchingIndex < QI_MAX_LAZY_MULTIPATTERN_MATCHING) {
      this.lazyMam.rematch();
      const saved = this.lazyMatchingIndex;
      this.context.pushTrail(() => {
        this.lazyMatchingIndex = saved;
      });
      this.lazyMatchingIndex++;
    }
    if (this.context.canPropagate()) result = FC_CONTINUE;
    return result;
  }

  initSearchEh() {
    this.lazyMatchingIndex = 0;
    this.checker.initSearchEh();
    this.qiQueue.initSearchEh();
  }

  restartEh() {
    if (!this.context.params.isMbqi) return;
    this.finder.restartEh();
    this.checker.restartEh();
  }

  isModelBased() {
    return this.context.params.isMbqi;
  }

  adjustModel(model: ProtoModel) {
    if (this.context.params.isMbqi) this.finder.fixModel(model);
  }

  checkModel(model: ProtoModel, root2value: ObjMap<number>) {
    if (this.quantifiers.length === 0) return CHECK_MODEL_SAT;
    if (!this.context.params.isMbqi) return CHECK_MODEL_UNKNOWN;
    const checker = this.checker;
    if (checker.check(model, root2value)) return CHECK_MODEL_SAT;
    return checker.hasNewInstances() ? CHECK_MODEL_RESTART : CHECK_MODEL_UNKNOWN;
  }
}
