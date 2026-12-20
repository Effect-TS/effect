import { type AstManager, KIND_VAR } from "./ast";
import type { Context } from "./context";
import type { Enode } from "./enode";
import { hashU, mkMix } from "./hash";
import { type CodeTree, Compiler, hasHash, type LabelHasher } from "./mam-compiler";
import { Interpreter, type OnMatch } from "./mam-interpreter";
import { setAt, shrink } from "./array";

interface Path {
  label: number;
  argIndex: number;
  groundArgIndex: number;
  groundArg: Enode | null;
  patternIndex: number;
  child: Path | null;
}

interface PathTree {
  label: number;
  argIndex: number;
  groundArgIndex: number;
  groundArg: Enode | null;
  filter: number;
  filterHigh: number;
  code: CodeTree | null;
  firstChild: PathTree | null;
  sibling: PathTree | null;
  todo: Enode[] | null;
}

const isEqualPath = (first: Path, second: Path): boolean => {
  let left = first;
  let right = second;
  for (;;) {
    if (
      left.label !== right.label ||
      left.argIndex !== right.argIndex ||
      left.patternIndex !== right.patternIndex ||
      (left.child === null) !== (right.child === null)
    )
      return false;
    if (left.child === null || right.child === null) return true;
    left = left.child;
    right = right.child;
  }
};

interface MultiPattern {
  quantifier: number;
  patterns: number[];
}

export class Mam implements LabelHasher {
  private trees = new Map<number, CodeTree>();
  private sharedEnodes = new Set<Enode>();
  private toMatch: CodeTree[] = [];
  private newPatterns: MultiPattern[] = [];
  private pc: (PathTree | undefined)[] | null = null;
  private pcRowLow: Int32Array | null = null;
  private pcRowHigh: Int32Array | null = null;
  private pp: ((PathTree | null)[] | undefined)[] | null = null;
  private ppRowLow: Int32Array | null = null;
  private ppRowHigh: Int32Array | null = null;
  private plbls = new Set<number>();
  private clbls = new Set<number>();
  private r1: Enode | null = null;
  private r2: Enode | null = null;
  private visitedParents: Enode[] = [];
  private queuedRoots: Enode[] = [];
  private labelHashes: (number | undefined)[] = [];
  private trail: (() => void)[] = [];
  private trailScopes: number[] = [];
  private labelTrailNodes: Enode[] = [];
  private labelTrailValues: number[] = [];
  private labelTrailScopes: number[] = [];
  private compiler: Compiler;
  private interpreter: Interpreter;

  constructor(
    private context: Context,
    onMatch: OnMatch,
  ) {
    this.compiler = new Compiler(context, this);
    this.interpreter = new Interpreter(context, onMatch);
  }

  private get manager(): AstManager {
    return this.context.manager;
  }

  getLabelHash(decl: number) {
    const smallId = this.manager.funcDecls[decl].smallId;
    const cached = this.labelHashes[smallId];
    if (cached !== undefined) return cached;
    const hash = mkMix(17, 3, smallId) & 63;
    setAt(this.labelHashes, smallId, hash);
    return hash;
  }

  // Z3 undoes this on the context's trail, popped after the matcher's, so a root can keep a hash that an undone merge added.
  private setLblHash(node: Enode) {
    const hash = hashU(this.manager.ids[node.owner]) & 63;
    node.lblHash = hash;
    this.context.pushTrail(() => {
      node.lblHash = -1;
    });
    const root = node.root;
    if (hasHash(root.lbls, root.lblsHigh, hash)) return;
    const low = root.lbls;
    const high = root.lblsHigh;
    this.context.pushTrail(() => {
      root.lbls = low;
      root.lblsHigh = high;
    });
    if (hash < 32) root.lbls |= 1 << hash;
    else root.lblsHigh |= 1 << hash;
  }

  private pushTrail(undo: () => void) {
    this.trail.push(undo);
  }

  getLblHash(node: Enode) {
    if (node.lblHash === -1) this.setLblHash(node);
    return node.lblHash;
  }

  hasWork() {
    return this.toMatch.length > 0 || this.newPatterns.length > 0;
  }

  private pushLabelTrail(root: Enode) {
    this.labelTrailNodes.push(root);
    this.labelTrailValues.push(root.lbls, root.lblsHigh, root.plbls, root.plblsHigh);
  }

  private updateLbls(node: Enode, hash: number) {
    const root = node.root;
    if (hasHash(root.lbls, root.lblsHigh, hash)) return;
    this.pushLabelTrail(root);
    if (hash < 32) root.lbls |= 1 << hash;
    else root.lblsHigh |= 1 << hash;
  }

  private updateChildrenPlbls(node: Enode, hash: number) {
    for (let index = 0; index < node.numArgs; index++) {
      const root = node.getArg(index).root;
      if (hasHash(root.plbls, root.plblsHigh, hash)) continue;
      this.pushLabelTrail(root);
      if (hash < 32) root.plbls |= 1 << hash;
      else root.plblsHigh |= 1 << hash;
    }
  }

  private updatePlbls(decl: number) {
    if (this.plbls.has(decl)) return;
    this.plbls.add(decl);
    this.pushTrail(() => this.plbls.delete(decl));
    const hash = this.getLabelHash(decl);
    for (const node of this.context.enodesOf(decl))
      if (this.context.isRelevant(node.owner)) this.updateChildrenPlbls(node, hash);
  }

  private updateClbls(decl: number) {
    if (this.clbls.has(decl)) return;
    this.clbls.add(decl);
    this.pushTrail(() => this.clbls.delete(decl));
    const hash = this.getLabelHash(decl);
    for (const node of this.context.enodesOf(decl))
      if (this.context.isRelevant(node.owner)) this.updateLbls(node, hash);
  }

  private mkCode(mp: MultiPattern, patternIndex: number) {
    return this.compiler.mkTree(mp.quantifier, mp.patterns, patternIndex, true);
  }

  private mkPathTree(path: Path, mp: MultiPattern): PathTree {
    const tree: PathTree = {
      label: path.label,
      argIndex: path.argIndex,
      groundArgIndex: path.groundArgIndex,
      groundArg: path.groundArg,
      filter: 0,
      filterHigh: 0,
      code: null,
      firstChild: null,
      sibling: null,
      todo: null,
    };
    const hash = this.getLabelHash(path.label);
    if (hash < 32) tree.filter = 1 << hash;
    else tree.filterHigh = 1 << hash;
    if (path.child === null) tree.code = this.mkCode(mp, path.patternIndex);
    else tree.firstChild = this.mkPathTree(path.child, mp);
    return tree;
  }

  private insertPath(head: PathTree, path: Path, mp: MultiPattern) {
    let isLabelFound = false;
    let last = head;
    for (let tree: PathTree | null = head; tree !== null; tree = tree.sibling) {
      last = tree;
      if (tree.label !== path.label) continue;
      isLabelFound = true;
      if (
        tree.argIndex !== path.argIndex ||
        tree.groundArg !== path.groundArg ||
        tree.groundArgIndex !== path.groundArgIndex
      )
        continue;
      const found = tree;
      if (path.child !== null && found.firstChild !== null)
        this.insertPath(found.firstChild, path.child, mp);
      else if (path.child !== null) {
        found.firstChild = this.mkPathTree(path.child, mp);
        this.pushTrail(() => {
          found.firstChild = null;
        });
      } else if (found.code !== null)
        this.compiler.insert(found.code, mp.quantifier, mp.patterns, path.patternIndex, false);
      else {
        found.code = this.mkCode(mp, path.patternIndex);
        this.pushTrail(() => {
          found.code = null;
        });
      }
      return;
    }
    const previous = last;
    previous.sibling = this.mkPathTree(path, mp);
    this.pushTrail(() => {
      previous.sibling = null;
    });
    if (isLabelFound) return;
    const low = head.filter;
    const high = head.filterHigh;
    this.pushTrail(() => {
      head.filter = low;
      head.filterHigh = high;
    });
    const hash = this.getLabelHash(path.label);
    if (hash < 32) head.filter |= 1 << hash;
    else head.filterHigh |= 1 << hash;
  }

  private updatePc(firstHash: number, secondHash: number, path: Path, mp: MultiPattern) {
    let pc = this.pc;
    let pcRowLow = this.pcRowLow;
    let pcRowHigh = this.pcRowHigh;
    if (pc === null || pcRowLow === null || pcRowHigh === null) {
      pc = [];
      pc.length = 4096;
      pcRowLow = new Int32Array(64);
      pcRowHigh = new Int32Array(64);
      this.pc = pc;
      this.pcRowLow = pcRowLow;
      this.pcRowHigh = pcRowHigh;
    }
    const key = (firstHash << 6) | secondHash;
    const existing = pc[key];
    if (existing !== undefined) {
      this.insertPath(existing, path, mp);
      return;
    }
    pc[key] = this.mkPathTree(path, mp);
    const bit = 1 << secondHash;
    if (secondHash < 32) {
      pcRowLow[firstHash] |= bit;
      this.pushTrail(() => {
        pc[key] = undefined;
        pcRowLow[firstHash] &= ~bit;
      });
    } else {
      pcRowHigh[firstHash] |= bit;
      this.pushTrail(() => {
        pc[key] = undefined;
        pcRowHigh[firstHash] &= ~bit;
      });
    }
  }

  private insertPpPath(entry: (PathTree | null)[], index: number, path: Path, mp: MultiPattern) {
    const existing = entry[index];
    if (existing !== null) {
      this.insertPath(existing, path, mp);
      return;
    }
    entry[index] = this.mkPathTree(path, mp);
    this.pushTrail(() => {
      entry[index] = null;
    });
  }

  private updatePp(
    inputFirstHash: number,
    inputSecondHash: number,
    inputFirst: Path,
    inputSecond: Path,
    mp: MultiPattern,
  ) {
    const isSwapped = inputFirstHash > inputSecondHash;
    const firstHash = isSwapped ? inputSecondHash : inputFirstHash;
    const secondHash = isSwapped ? inputFirstHash : inputSecondHash;
    const first = isSwapped ? inputSecond : inputFirst;
    const second = isSwapped ? inputFirst : inputSecond;
    let pp = this.pp;
    let ppRowLow = this.ppRowLow;
    let ppRowHigh = this.ppRowHigh;
    if (pp === null || ppRowLow === null || ppRowHigh === null) {
      pp = [];
      pp.length = 4096;
      ppRowLow = new Int32Array(64);
      ppRowHigh = new Int32Array(64);
      this.pp = pp;
      this.ppRowLow = ppRowLow;
      this.ppRowHigh = ppRowHigh;
    }
    const key = (firstHash << 6) | secondHash;
    let entry = pp[key];
    if (entry === undefined) {
      entry = [null, null];
      pp[key] = entry;
      const secondBit = 1 << secondHash;
      const firstBit = 1 << firstHash;
      if (secondHash < 32) ppRowLow[firstHash] |= secondBit;
      else ppRowHigh[firstHash] |= secondBit;
      if (firstHash !== secondHash) {
        if (firstHash < 32) ppRowLow[secondHash] |= firstBit;
        else ppRowHigh[secondHash] |= firstBit;
      }
      this.pushTrail(() => {
        pp[key] = undefined;
        if (secondHash < 32) ppRowLow[firstHash] &= ~secondBit;
        else ppRowHigh[firstHash] &= ~secondBit;
        if (firstHash !== secondHash) {
          if (firstHash < 32) ppRowLow[secondHash] &= ~firstBit;
          else ppRowHigh[secondHash] &= ~firstBit;
        }
      });
    }
    if (firstHash === secondHash) {
      this.insertPpPath(entry, 0, first, mp);
      if (!isEqualPath(first, second)) this.insertPpPath(entry, 0, second, mp);
      return;
    }
    this.insertPpPath(entry, 0, first, mp);
    this.insertPpPath(entry, 1, second, mp);
  }

  getGroundEnode(expr: number, quantifier: number) {
    const context = this.context;
    context.internalize(expr, false, context.qmanager.getGeneration(quantifier));
    return context.getEnode(expr) ?? null;
  }

  private updateFilters(
    pattern: number,
    parentPath: Path | null,
    patternIndex: number,
    varPaths: Path[][],
    mp: MultiPattern,
  ) {
    const manager = this.manager;
    const numArgs = manager.getNumArgs(pattern);
    let groundArgIndex = -1;
    for (let index = 0; index < numArgs && groundArgIndex === -1; index++)
      if (manager.isGroundApp(manager.getArg(pattern, index))) groundArgIndex = index;
    const groundArg =
      groundArgIndex === -1
        ? null
        : this.getGroundEnode(manager.getArg(pattern, groundArgIndex), mp.quantifier);
    const label = manager.decls[pattern];
    for (let index = 0; index < numArgs; index++) {
      const child = manager.getArg(pattern, index);
      const path: Path = {
        label,
        argIndex: index,
        groundArgIndex: groundArgIndex === -1 ? 0 : groundArgIndex,
        groundArg,
        patternIndex,
        child: parentPath,
      };
      if (manager.kinds[child] === KIND_VAR) {
        const paths = varPaths[manager.values[child]];
        let isFound = false;
        for (const existing of paths) {
          if (isEqualPath(path, existing)) isFound = true;
          this.updatePlbls(existing.label);
          this.updatePlbls(path.label);
          this.updatePp(
            this.getLabelHash(existing.label),
            this.getLabelHash(path.label),
            existing,
            path,
            mp,
          );
        }
        if (!isFound) paths.push(path);
        continue;
      }
      if (manager.isGroundApp(child)) {
        const node = this.getGroundEnode(child, mp.quantifier);
        if (node === null) continue;
        this.updatePlbls(label);
        this.updatePc(this.getLabelHash(label), this.getLblHash(node), path, mp);
        continue;
      }
      const childLabel = manager.decls[child];
      this.updatePlbls(label);
      this.updateClbls(childLabel);
      this.updatePc(this.getLabelHash(label), this.getLabelHash(childLabel), path, mp);
      this.updateFilters(child, path, patternIndex, varPaths, mp);
    }
  }

  addPattern(quantifier: number, patterns: number[]) {
    const manager = this.manager;
    if (patterns.every((pattern) => manager.isGroundApp(pattern))) return;
    if (patterns.some((pattern) => manager.hasQuantifierFlags[pattern])) return;
    const mp = { quantifier, patterns };
    const numDecls = manager.getQuantifier(quantifier).sorts.length;
    const varPaths: Path[][] = Array.from({ length: numDecls }, () => []);
    for (let index = 0; index < patterns.length; index++) {
      const pattern = patterns[index];
      this.updateFilters(pattern, null, index, varPaths, mp);
    }
    this.collectGroundExprs(quantifier, patterns);
    this.newPatterns.push(mp);
    for (let firstIndex = 0; firstIndex < patterns.length; firstIndex++) {
      const pattern = patterns[firstIndex];

      if (manager.isGroundApp(pattern)) continue;
      const label = manager.decls[pattern];
      const tree = this.trees.get(label);
      if (tree !== undefined) {
        if (tree.numArgs === manager.getNumArgs(pattern))
          this.compiler.insert(tree, quantifier, patterns, firstIndex, false);
        continue;
      }
      this.trees.set(label, this.compiler.mkTree(quantifier, patterns, firstIndex, false));
      this.pushTrail(() => this.trees.delete(label));
    }
  }

  private collectGroundExprs(quantifier: number, patterns: number[]) {
    const manager = this.manager;
    const todo: number[] = [];
    for (const pattern of patterns) {
      if (!manager.isGroundApp(pattern)) {
        todo.push(pattern);
        continue;
      }
      const node = this.getGroundEnode(pattern, quantifier);
      if (node === null) continue;
      this.context.markAsRelevant(node.owner);
      this.addSharedEnode(node);
    }
    for (let term = todo.pop(); term !== undefined; term = todo.pop()) {
      if (manager.isGroundApp(term)) {
        const node = this.getGroundEnode(term, quantifier);
        if (node !== null) this.addSharedEnode(node);
      } else
        for (let index = 0; index < manager.getNumArgs(term); index++) {
          const arg = manager.getArg(term, index);
          if (manager.kinds[arg] !== KIND_VAR) todo.push(arg);
        }
    }
  }

  private addSharedEnode(node: Enode) {
    if (this.sharedEnodes.has(node)) return;
    this.sharedEnodes.add(node);
    this.context.pushTrail(() => this.sharedEnodes.delete(node));
  }

  isShared(node: Enode) {
    return this.sharedEnodes.has(node);
  }

  private addCandidateTo(tree: CodeTree, node: Enode) {
    if (tree.candidates.length === 0) this.toMatch.push(tree);
    tree.candidates.push(node);
    if (tree.candidates.length < tree.candidateGcThreshold) return;
    tree.candidates = [...new Set(tree.candidates)];
    if (2 * tree.candidates.length > tree.candidateGcThreshold) tree.candidateGcThreshold *= 2;
  }

  relevantEh(node: Enode, isLazy: boolean) {
    if (node.lblHash !== -1) this.updateLbls(node, node.lblHash);
    if (node.numArgs === 0) return;
    const hash = this.getLabelHash(node.decl);
    if (this.clbls.has(node.decl)) this.updateLbls(node, hash);
    if (this.plbls.has(node.decl)) this.updateChildrenPlbls(node, hash);
    const tree = this.trees.get(node.decl);
    if (!isLazy && tree !== undefined) this.addCandidateTo(tree, node);
  }

  private isEqModMerge(first: Enode, second: Enode) {
    const firstRoot = first.root;
    const secondRoot = second.root;
    return (
      firstRoot === secondRoot ||
      (firstRoot === this.r1 && secondRoot === this.r2) ||
      (firstRoot === this.r2 && secondRoot === this.r1)
    );
  }

  private collectParents(start: Enode, head: PathTree | null | undefined) {
    if (head === null || head === undefined) return;
    const context = this.context;
    const levels: PathTree[] = [head];
    const visitedParents = this.visitedParents;
    const queuedRoots = this.queuedRoots;
    head.todo = [start];
    for (let index = 0; index < levels.length; index++) {
      const level = levels[index];
      const nodes = level.todo ?? [];
      level.todo = null;
      const filter = level.filter;
      const filterHigh = level.filterHigh;
      for (const node of nodes) {
        const child = node.root;
        if ((child.plbls & filter) === 0 && (child.plblsHigh & filterHigh) === 0) continue;
        for (const parent of child.parents) {
          if (parent.isEq) continue;
          const label = parent.decl;
          const parentRoot = parent.root;
          if (
            !hasHash(filter, filterHigh, this.getLabelHash(label)) ||
            parent.isMarked ||
            (parent.cg !== parent && this.isEqModMerge(parent.cg, parentRoot)) ||
            !context.isRelevant(parent.owner)
          )
            continue;
          for (let tree: PathTree | null = level; tree !== null; tree = tree.sibling) {
            if (
              tree.label !== label ||
              tree.argIndex >= parent.numArgs ||
              parent.getArg(tree.argIndex).root !== child ||
              (tree.groundArg !== null &&
                !this.isEqModMerge(tree.groundArg, parent.getArg(tree.groundArgIndex)))
            )
              continue;
            if (tree.code !== null) this.addCandidateTo(tree.code, parent);
            const next = tree.firstChild;
            if (next === null) continue;
            if (next.todo === null) {
              next.todo = [];
              levels.push(next);
            }
            if (!parentRoot.isMarked2) next.todo.push(parentRoot);
          }
          parent.isMarked = true;
          visitedParents.push(parent);
          if (!parentRoot.isMarked2) {
            parentRoot.isMarked2 = true;
            queuedRoots.push(parentRoot);
          }
        }
      }
      for (const parent of visitedParents) parent.isMarked = false;
      for (const root of queuedRoots) root.isMarked2 = false;
      visitedParents.length = 0;
      queuedRoots.length = 0;
    }
  }

  private processPcRow(r1: Enode, r2: Enode, parentHash: number) {
    if (this.context.checkCanceled()) return false;
    const pc = this.pc;
    const pcRowLow = this.pcRowLow;
    const pcRowHigh = this.pcRowHigh;
    if (pc === null || pcRowLow === null || pcRowHigh === null) return true;
    const base = parentHash << 6;
    let childLow = r2.lbls & pcRowLow[parentHash];
    while (childLow !== 0) {
      const bit = childLow & -childLow;
      this.collectParents(r1, pc[base | (31 - Math.clz32(bit))]);
      childLow ^= bit;
    }
    let childHigh = r2.lblsHigh & pcRowHigh[parentHash];
    while (childHigh !== 0) {
      const bit = childHigh & -childHigh;
      this.collectParents(r1, pc[base | (63 - Math.clz32(bit))]);
      childHigh ^= bit;
    }
    return true;
  }

  private processPc(r1: Enode, r2: Enode) {
    let parentLow = r1.plbls;
    let parentHigh = r1.plblsHigh;
    if ((parentLow === 0 && parentHigh === 0) || (r2.lbls === 0 && r2.lblsHigh === 0)) return;
    while (parentLow !== 0) {
      const bit = parentLow & -parentLow;
      if (!this.processPcRow(r1, r2, 31 - Math.clz32(bit))) return;
      parentLow ^= bit;
    }
    while (parentHigh !== 0) {
      const bit = parentHigh & -parentHigh;
      if (!this.processPcRow(r1, r2, 63 - Math.clz32(bit))) return;
      parentHigh ^= bit;
    }
  }

  private processPpPair(
    pp: ((PathTree | null)[] | undefined)[],
    r1: Enode,
    r2: Enode,
    firstHash: number,
    secondHash: number,
  ) {
    const isSwapped = firstHash > secondHash;
    const lowHash = isSwapped ? secondHash : firstHash;
    const highHash = isSwapped ? firstHash : secondHash;
    const lowRoot = isSwapped ? r2 : r1;
    const highRoot = isSwapped ? r1 : r2;
    const entry = pp[(lowHash << 6) | highHash];
    if (entry === undefined) return;
    if (lowHash === highHash) {
      if (lowRoot.parents.length <= highRoot.parents.length) this.collectParents(lowRoot, entry[0]);
      else this.collectParents(highRoot, entry[0]);
    } else if (lowRoot.parents.length <= highRoot.parents.length)
      this.collectParents(lowRoot, entry[0]);
    else this.collectParents(highRoot, entry[1]);
  }

  private processPpRow(r1: Enode, r2: Enode, firstHash: number) {
    if (this.context.checkCanceled()) return false;
    const pp = this.pp;
    const ppRowLow = this.ppRowLow;
    const ppRowHigh = this.ppRowHigh;
    if (pp === null || ppRowLow === null || ppRowHigh === null) return true;
    let secondLow = r2.plbls & ppRowLow[firstHash];
    while (secondLow !== 0) {
      const bit = secondLow & -secondLow;
      this.processPpPair(pp, r1, r2, firstHash, 31 - Math.clz32(bit));
      secondLow ^= bit;
    }
    let secondHigh = r2.plblsHigh & ppRowHigh[firstHash];
    while (secondHigh !== 0) {
      const bit = secondHigh & -secondHigh;
      this.processPpPair(pp, r1, r2, firstHash, 63 - Math.clz32(bit));
      secondHigh ^= bit;
    }
    return true;
  }

  private processPp(r1: Enode, r2: Enode) {
    let firstLow = r1.plbls;
    let firstHigh = r1.plblsHigh;
    if ((firstLow === 0 && firstHigh === 0) || (r2.plbls === 0 && r2.plblsHigh === 0)) return;
    while (firstLow !== 0) {
      const bit = firstLow & -firstLow;
      if (!this.processPpRow(r1, r2, 31 - Math.clz32(bit))) return;
      firstLow ^= bit;
    }
    while (firstHigh !== 0) {
      const bit = firstHigh & -firstHigh;
      if (!this.processPpRow(r1, r2, 63 - Math.clz32(bit))) return;
      firstHigh ^= bit;
    }
  }

  addEqEh(r1: Enode, r2: Enode) {
    this.r1 = r1;
    this.r2 = r2;
    this.processPc(r1, r2);
    this.processPc(r2, r1);
    this.processPp(r1, r2);
    this.r1 = null;
    this.r2 = null;
    const nextLbls = r2.lbls | r1.lbls;
    const nextLblsHigh = r2.lblsHigh | r1.lblsHigh;
    const nextPlbls = r2.plbls | r1.plbls;
    const nextPlblsHigh = r2.plblsHigh | r1.plblsHigh;
    if (
      nextLbls === r2.lbls &&
      nextLblsHigh === r2.lblsHigh &&
      nextPlbls === r2.plbls &&
      nextPlblsHigh === r2.plblsHigh
    )
      return;
    this.pushLabelTrail(r2);
    r2.lbls = nextLbls;
    r2.lblsHigh = nextLblsHigh;
    r2.plbls = nextPlbls;
    r2.plblsHigh = nextPlblsHigh;
  }

  match() {
    for (const tree of this.toMatch) {
      if (!this.interpreter.execute(tree)) return;
      tree.candidates = [];
    }
    this.toMatch = [];
    if (this.newPatterns.length > 0) this.matchNewPatterns();
  }

  private matchNewPatterns() {
    const context = this.context;
    const manager = this.manager;
    const tmpTrees = new Map<number, CodeTree>();
    for (const mp of this.newPatterns) {
      if (context.checkCanceled()) break;
      const label = manager.decls[mp.patterns[0]];
      if (context.enodesOf(label).length === 0) continue;
      const tree = tmpTrees.get(label);
      if (tree === undefined)
        tmpTrees.set(label, this.compiler.mkTree(mp.quantifier, mp.patterns, 0, false));
      else this.compiler.insert(tree, mp.quantifier, mp.patterns, 0, true);
    }
    for (const entry of tmpTrees) {
      const nodes = context.enodesOf(entry[0]);
      for (let index = 0; index < nodes.length; index++)
        if (context.isRelevant(nodes[index].owner))
          this.interpreter.executeCore(entry[1], nodes[index]);
    }
    this.newPatterns = [];
  }

  rematch() {
    const context = this.context;
    const funcDecls = this.manager.funcDecls;
    const entries = [...this.trees].sort(
      (left, right) => funcDecls[left[0]].smallId - funcDecls[right[0]].smallId,
    );
    for (const entry of entries) {
      const tree = entry[1];
      const nodes = context.enodesOf(entry[0]);
      for (let index = 0; index < nodes.length; index++)
        if (context.isRelevant(nodes[index].owner))
          this.interpreter.executeCore(tree, nodes[index]);
    }
  }

  pushScope() {
    this.trailScopes.push(this.trail.length);
    this.labelTrailScopes.push(this.labelTrailNodes.length);
  }

  popScope(numScopes: number) {
    for (const tree of this.toMatch) tree.candidates = [];
    this.toMatch = [];
    this.newPatterns = [];
    const limit = this.trailScopes[this.trailScopes.length - numScopes];
    for (let index = this.trail.length - 1; index >= limit; index--) this.trail[index]();
    shrink(this.trail, limit);
    shrink(this.trailScopes, this.trailScopes.length - numScopes);
    const labelLimit = this.labelTrailScopes[this.labelTrailScopes.length - numScopes];
    for (let index = this.labelTrailNodes.length - 1; index >= labelLimit; index--) {
      const node = this.labelTrailNodes[index];
      const base = index << 2;
      node.lbls = this.labelTrailValues[base];
      node.lblsHigh = this.labelTrailValues[base + 1];
      node.plbls = this.labelTrailValues[base + 2];
      node.plblsHigh = this.labelTrailValues[base + 3];
    }
    shrink(this.labelTrailNodes, labelLimit);
    shrink(this.labelTrailValues, labelLimit << 2);
    shrink(this.labelTrailScopes, this.labelTrailScopes.length - numScopes);
  }
}
