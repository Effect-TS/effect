import { CONGRUENCE_JUSTIFICATIONS, type Enode } from "./enode";

interface CgNode {
  readonly owner: number;
  readonly decl: number;
  readonly numArgs: number;
  readonly isCommutative: boolean;
  readonly isCommutativeTable: boolean;
  readonly root: CgNode;
  getArg(index: number): CgNode;
}

const getEqHash = (decl: number, first: number, second: number) =>
  first < second
    ? (Math.imul(Math.imul(decl, 0x9e3779b1) + first, 0x85ebca6b) + second) | 0
    : (Math.imul(Math.imul(decl, 0x9e3779b1) + second, 0x85ebca6b) + first) | 0;

const getHash = (decl: number, args: readonly CgNode[], isCommutativeTable: boolean) => {
  if (isCommutativeTable) return getEqHash(decl, args[0].root.owner, args[1].root.owner);
  let hash = decl;
  for (let index = 0; index < args.length; index++)
    hash = (Math.imul(hash, 0x9e3779b1) + args[index].root.owner) | 0;
  return hash;
};

const getNodeHash = (node: CgNode) => {
  if (node.isCommutativeTable)
    return getEqHash(node.decl, node.getArg(0).root.owner, node.getArg(1).root.owner);
  let hash = node.decl;
  for (let index = 0; index < node.numArgs; index++)
    hash = (Math.imul(hash, 0x9e3779b1) + node.getArg(index).root.owner) | 0;
  return hash;
};

const isPairCongruentTo = (node: CgNode, first: CgNode, second: CgNode, isCommutative: boolean) => {
  const nodeFirst = node.getArg(0).root;
  const nodeSecond = node.getArg(1).root;
  return (
    (nodeFirst === first.root && nodeSecond === second.root) ||
    (isCommutative && nodeFirst === second.root && nodeSecond === first.root)
  );
};

const isCongruentTo = (node: CgNode, decl: number, args: readonly CgNode[]) => {
  if (node.decl !== decl || node.numArgs !== args.length) return false;
  if (node.isCommutative) return isPairCongruentTo(node, args[0], args[1], true);
  for (let index = 0; index < args.length; index++)
    if (node.getArg(index).root !== args[index].root) return false;
  return true;
};

export const isCongruent = (first: CgNode, second: CgNode) => {
  if (first.decl !== second.decl || first.numArgs !== second.numArgs) return false;
  if (first.numArgs === 2)
    return isPairCongruentTo(first, second.getArg(0), second.getArg(1), first.isCommutative);
  for (let index = 0; index < first.numArgs; index++)
    if (first.getArg(index).root !== second.getArg(index).root) return false;
  return true;
};

export const getCongruenceJustification = (node: Enode, congruent: Enode) =>
  CONGRUENCE_JUSTIFICATIONS[
    node.isCommutative && congruent.getArg(0).root !== node.getArg(0).root ? 1 : 0
  ];

const EMPTY = 0;
const FULL = 1;
const DELETED = 2;

export class CgTable<Node extends CgNode = Enode> {
  private nodes = Array<Node | null>(1024).fill(null);
  private hashes = new Int32Array(1024);
  private states = new Uint8Array(1024);
  private numFull = 0;
  private numDeleted = 0;

  private find(decl: number, args: readonly CgNode[], hash: number) {
    const mask = this.states.length - 1;
    for (let slot = hash & mask; this.states[slot] !== EMPTY; slot = (slot + 1) & mask) {
      const node = this.nodes[slot];
      if (
        this.states[slot] === FULL &&
        this.hashes[slot] === hash &&
        node !== null &&
        isCongruentTo(node, decl, args)
      )
        return node;
    }
    return undefined;
  }

  private findNode(node: CgNode, hash: number) {
    const mask = this.states.length - 1;
    for (let slot = hash & mask; this.states[slot] !== EMPTY; slot = (slot + 1) & mask) {
      const candidate = this.nodes[slot];
      if (
        this.states[slot] === FULL &&
        this.hashes[slot] === hash &&
        candidate !== null &&
        isCongruent(candidate, node)
      )
        return candidate;
    }
    return undefined;
  }

  insert(node: Node) {
    const hash = getNodeHash(node);
    const existing = this.findNode(node, hash);
    if (existing !== undefined) return existing;
    if (2 * (this.numFull + this.numDeleted + 1) > this.states.length) this.rebuild();
    const mask = this.states.length - 1;
    let slot = hash & mask;
    while (this.states[slot] === FULL) slot = (slot + 1) & mask;
    if (this.states[slot] === DELETED) this.numDeleted--;
    this.place(slot, node, hash);
    return node;
  }

  private place(slot: number, node: Node, hash: number) {
    this.nodes[slot] = node;
    this.hashes[slot] = hash;
    this.states[slot] = FULL;
    this.numFull++;
  }

  private rebuild() {
    const nodes = this.nodes;
    const hashes = this.hashes;
    const states = this.states;
    const size = 4 * this.numFull > states.length ? 2 * states.length : states.length;
    this.nodes = Array<Node | null>(size).fill(null);
    this.hashes = new Int32Array(size);
    this.states = new Uint8Array(size);
    this.numFull = 0;
    this.numDeleted = 0;
    const mask = size - 1;
    for (let index = 0; index < states.length; index++) {
      const node = nodes[index];
      if (states[index] !== FULL || node === null) continue;
      let slot = hashes[index] & mask;
      while (this.states[slot] === FULL) slot = (slot + 1) & mask;
      this.place(slot, node, hashes[index]);
    }
  }

  findFor(decl: number, args: readonly CgNode[], isCommutativeTable: boolean) {
    return this.find(decl, args, getHash(decl, args, isCommutativeTable));
  }

  findCongruent(node: CgNode) {
    return this.findNode(node, getNodeHash(node));
  }

  private getSlot(node: CgNode) {
    const mask = this.states.length - 1;
    for (let slot = getNodeHash(node) & mask; this.states[slot] !== EMPTY; slot = (slot + 1) & mask)
      if (this.nodes[slot] === node) return slot;
    return -1;
  }

  erase(node: CgNode) {
    const slot = this.getSlot(node);
    if (slot === -1) return;
    this.nodes[slot] = null;
    this.states[slot] = DELETED;
    this.numFull--;
    this.numDeleted++;
  }
}
