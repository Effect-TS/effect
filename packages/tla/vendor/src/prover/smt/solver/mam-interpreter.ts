import type { Context } from "./context";
import type { Enode } from "./enode";
import {
  type CodeTree,
  type Instruction,
  type Joint,
  JOINT_GROUND,
  JOINT_NESTED,
  JOINT_VAR,
  OP_BIND,
  OP_CFILTER,
  OP_CHECK,
  OP_CHOOSE,
  OP_COMPARE,
  OP_CONTINUE,
  OP_FILTER,
  OP_GET_CGR,
  OP_GET_ENODE,
  OP_INIT,
  OP_IS_CGR,
  OP_NOOP,
  OP_PFILTER,
  OP_YIELD,
} from "./mam-compiler";
import { OP_ITE } from "./ast";
import { shrink } from "./array";
import { getPresent } from "../../../get-present";

export type OnMatch = (quantifier: number, bindings: Enode[], maxGeneration: number) => void;

interface BacktrackPoint {
  instr: Instruction;
  oldMaxGeneration: number;
  curr: Enode | null;
  candidates: Enode[];
  index: number;
  end: number;
}

const MAX_FILTERED_GET_CGR_ARGS = 6;

export class Interpreter {
  private registers: (Enode | null)[] = [];
  private bindings: Enode[] = [];
  private cgrArgs: Enode[] = [];
  private backtrackStack: BacktrackPoint[] = [];
  private top = 0;
  private maxGeneration = 0;

  constructor(
    private context: Context,
    private onMatch: OnMatch,
  ) {}

  private updateMaxGeneration(node: Enode) {
    this.maxGeneration = Math.max(this.maxGeneration, this.context.getGeneration(node));
  }

  private pushPoint(instr: Instruction, oldMaxGeneration: number) {
    let point = this.backtrackStack[this.top];
    if (point === undefined) {
      point = { instr, oldMaxGeneration, curr: null, candidates: [], index: 0, end: 0 };
      this.backtrackStack.push(point);
    }
    point.instr = instr;
    point.oldMaxGeneration = oldMaxGeneration;
    this.top++;
    return point;
  }

  private getNextFApp(label: number, numArgs: number, first: Enode, start: Enode | null) {
    let curr = start === null ? first : start.next;
    if (start !== null && curr === first) return null;
    do {
      if (curr.decl === label && curr.isCgr() && curr.numArgs === numArgs) {
        this.updateMaxGeneration(curr);
        return curr;
      }
      curr = curr.next;
    } while (curr !== first);
    return null;
  }

  private isCgr(instr: Instruction) {
    const registers = this.registers;
    const args = this.cgrArgs;
    const regs = instr.regs;
    const argCount = regs.length;
    args.length = argCount;
    for (let index = 0; index < argCount; index++) {
      const node = registers[regs[index]];
      if (node === null || node === undefined) return false;
      args[index] = node.root;
    }
    const first = registers[instr.reg];
    if (first === null || first === undefined) return false;
    let node = first;
    do {
      if (node.decl === instr.label && node.numArgs === instr.numArgs) {
        let isMatch = true;
        for (let index = 0; index < argCount; index++) {
          if (node.getArg(index).root !== args[index]) {
            isMatch = false;
            break;
          }
        }
        if (isMatch) {
          this.updateMaxGeneration(node);
          return true;
        }
      }
      node = node.next;
    } while (node !== first);
    return false;
  }

  private isRelevantParent(parent: Enode, decl: number, argIndex: number, child: Enode) {
    return (
      parent.decl === decl &&
      argIndex < parent.numArgs &&
      this.context.isRelevant(parent.owner) &&
      parent.isCgr() &&
      parent.getArg(argIndex).root === child
    );
  }

  private getDepth1Vector(node: Enode, decl: number, argIndex: number, limit: number) {
    const root = node.root;
    const result: Enode[] = [];
    for (const parent of root.parents) {
      if (!this.isRelevantParent(parent, decl, argIndex, root)) continue;
      if (result.length + 1 >= limit) return null;
      result.push(parent);
    }
    return result;
  }

  private getDepth2Vector(joint: Joint, decl: number, argIndex: number, limit: number) {
    const node = this.registers[joint.reg];
    if (node === null || node === undefined) return null;
    const root = node.root;
    if (root.parents.length === 0) return null;
    const result: Enode[] = [];
    for (const parent of root.parents) {
      if (!this.isRelevantParent(parent, joint.decl, joint.argPos, root)) continue;
      const parentRoot = parent.root;
      for (const grandparent of parentRoot.parents) {
        if (!this.isRelevantParent(grandparent, decl, argIndex, parentRoot)) continue;
        if (result.length + 1 >= limit) return null;
        result.push(grandparent);
      }
    }
    return result;
  }

  private hasParentLabels(instr: Instruction) {
    for (const reg of instr.regs) {
      const root = getPresent(this.registers[reg]).root;
      if ((root.plbls & instr.lblLow) === 0 && (root.plblsHigh & instr.lblHigh) === 0) return false;
    }
    return true;
  }

  private getJointNode(joint: Joint) {
    if (joint.kind === JOINT_GROUND) return joint.enode;
    if (joint.kind === JOINT_VAR) return this.registers[joint.reg] ?? null;
    return null;
  }

  private initContinue(instr: Instruction) {
    const context = this.context;
    const label = instr.label;
    const all = context.enodesOf(label);
    for (const joint of instr.joints) {
      const node = this.getJointNode(joint);
      if (node === null) continue;
      const root = node.root;
      if ((root.plbls & instr.lblLow) === 0 && (root.plblsHigh & instr.lblHigh) === 0) return null;
      if (root.parents.length === 0) return null;
    }
    let best: Enode[] | null = null;
    for (let argIndex = 0; argIndex < instr.joints.length; argIndex++) {
      const joint = instr.joints[argIndex];
      const node = this.getJointNode(joint);
      const limit: number = best === null ? all.length : Math.min(all.length, best.length);
      const current =
        node !== null
          ? this.getDepth1Vector(node, label, argIndex, limit)
          : joint.kind === JOINT_NESTED
            ? this.getDepth2Vector(joint, label, argIndex, limit)
            : null;
      if (
        current === null ||
        current.length >= all.length ||
        (best !== null && current.length >= best.length)
      )
        continue;
      if (current.length === 0) return null;
      best = current;
    }
    const candidates = best ?? all;
    const end = candidates.length;
    let index = 0;
    while (index < end) {
      const node = candidates[index];
      if (node.numArgs === instr.numArgs && context.isRelevant(node.owner)) break;
      index++;
    }
    if (index === end) return null;
    const point = this.pushPoint(instr, this.maxGeneration);
    point.candidates = candidates;
    point.index = index;
    point.end = end;
    this.updateMaxGeneration(candidates[index]);
    return candidates[index];
  }

  private setArgs(oreg: number, node: Enode, numArgs: number) {
    for (let index = 0; index < numArgs; index++) this.registers[oreg + index] = node.getArg(index);
  }

  private resume(point: BacktrackPoint): Instruction | null {
    const instr = point.instr;
    if (instr.op === OP_CHOOSE) {
      this.top--;
      return instr.alt;
    }
    if (instr.op === OP_BIND) {
      const node = this.getNextFApp(
        instr.label,
        instr.numArgs,
        getPresent(this.registers[instr.reg]),
        point.curr,
      );
      if (node === null) {
        this.top--;
        return null;
      }
      point.curr = node;
      this.setArgs(instr.oreg, node, instr.numArgs);
      return instr.next;
    }
    const context = this.context;
    for (point.index++; point.index < point.end; point.index++) {
      const node = point.candidates[point.index];
      if (node.numArgs === instr.numArgs && context.isRelevant(node.owner)) {
        this.updateMaxGeneration(node);
        this.setArgs(instr.oreg, node, instr.numArgs);
        return instr.next;
      }
    }
    this.top--;
    return null;
  }

  executeCore(tree: CodeTree, node: Enode) {
    const context = this.context;
    const registers = this.registers;
    this.maxGeneration = context.getGeneration(node);
    registers[0] = node;
    this.top = 0;
    let sinceLastCheck = 0;
    let pc: Instruction | null = tree.root;
    for (;;) {
      if (pc === null) {
        if (this.top === 0) return true;
        const point = this.backtrackStack[this.top - 1];
        this.maxGeneration = point.oldMaxGeneration;
        if (sinceLastCheck++ > 100) {
          sinceLastCheck = 0;
          if (context.isResourceLimitExceeded()) {
            this.top = 0;
            return false;
          }
        }
        pc = this.resume(point);
        continue;
      }
      const instr: Instruction = pc;
      pc = null;
      switch (instr.op) {
        case OP_INIT: {
          const first = registers[0];
          if (first.numArgs !== instr.numArgs) break;
          this.setArgs(1, first, instr.numArgs);
          pc = instr.next;
          break;
        }
        case OP_COMPARE: {
          const first = registers[instr.reg];
          const second = registers[instr.reg2];
          if (first === null || first === undefined || second === null || second === undefined)
            break;
          if (first.root === second.root) pc = instr.next;
          break;
        }
        case OP_CHECK: {
          const first = registers[instr.reg];
          const second = instr.enode;
          if (first === null || first === undefined || second === null) break;
          // Z3's hack for dynamically generated patterns: a ground if-then-else is not checked.
          if (first.root === second.root || context.manager.getOp(second.owner) === OP_ITE)
            pc = instr.next;
          break;
        }
        case OP_CFILTER:
        case OP_FILTER:
        case OP_PFILTER: {
          const root = getPresent(registers[instr.reg]).root;
          const isParent = instr.op === OP_PFILTER;
          const low = isParent ? root.plbls : root.lbls;
          const high = isParent ? root.plblsHigh : root.lblsHigh;
          if ((low & instr.lblLow) !== 0 || (high & instr.lblHigh) !== 0) pc = instr.next;
          break;
        }
        case OP_CHOOSE:
          this.pushPoint(instr, this.maxGeneration);
          pc = instr.next;
          break;
        case OP_NOOP:
          pc = instr.next;
          break;
        case OP_BIND: {
          const oldMaxGeneration = this.maxGeneration;
          const found = this.getNextFApp(
            instr.label,
            instr.numArgs,
            getPresent(registers[instr.reg]),
            null,
          );
          if (found === null) break;
          this.pushPoint(instr, oldMaxGeneration).curr = found;
          this.setArgs(instr.oreg, found, instr.numArgs);
          pc = instr.next;
          break;
        }
        case OP_YIELD: {
          const numBindings = instr.regs.length;
          const bindings = this.bindings;
          shrink(bindings, 0);
          for (let index = 0; index < numBindings; index++) {
            const binding = getPresent(registers[instr.regs[numBindings - index - 1]]);
            bindings.push(binding);
            this.updateMaxGeneration(binding);
          }
          if (context.checkCanceled()) return false;
          this.onMatch(instr.quantifier, bindings, this.maxGeneration);
          break;
        }
        case OP_GET_ENODE:
          registers[instr.oreg] = instr.enode;
          pc = instr.next;
          break;
        case OP_GET_CGR: {
          if (instr.numArgs <= MAX_FILTERED_GET_CGR_ARGS && !this.hasParentLabels(instr)) break;
          const regs = instr.regs;
          const args = this.cgrArgs;
          args.length = regs.length;
          for (let index = 0; index < regs.length; index++)
            args[index] = getPresent(registers[regs[index]]);
          const found = context.findCongruent(instr.label, args);
          if (found === undefined || !context.isRelevant(found.owner)) break;
          this.updateMaxGeneration(found);
          registers[instr.oreg] = found;
          pc = instr.next;
          break;
        }
        case OP_IS_CGR:
          if (this.isCgr(instr)) pc = instr.next;
          break;
        case OP_CONTINUE: {
          const found = this.initContinue(instr);
          if (found === null) break;
          this.setArgs(instr.oreg, found, instr.numArgs);
          pc = instr.next;
          break;
        }
      }
    }
  }

  execute(tree: CodeTree) {
    const context = this.context;
    const seen = tree.isFilteringCandidates ? new Set<Enode>() : null;
    for (const node of tree.candidates) {
      if (seen?.has(node) || !node.isCgr()) continue;
      if (context.isResourceLimitExceeded() || !this.executeCore(tree, node)) return false;
      seen?.add(node);
    }
    return true;
  }
}
