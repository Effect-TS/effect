import { TRUE, type Expr } from "./expr";
import type { Rule } from "./proof";

export type Priority = "prop" | "arity" | "arity_eq" | { instance: Expr };

export interface Node {
  conclusions: Expr[];
  rule: Rule;
  priority: Priority;
  goalness: number;
  branches: Expr[][];
  branchCount?: number;
  words?: number;
  materialize?: (node: Node) => void;
}

export const EMPTY_NODE_EXPRS: Expr[] = [];
export const EMPTY_NODE_BRANCHES: Expr[][] = [];
export const LAZY_GOOD_RULE: Rule = { name: "not_not", args: [TRUE] };

interface Cons<Item> {
  head: Item;
  tail: Cons<Item> | undefined;
}

type List<Item> = Cons<Item> | undefined;

export const cons = <Item>(head: Item, tail: List<Item>): Cons<Item> => ({ head, tail });

const reverse = <Item>(list: List<Item>) => {
  let result: List<Item> = undefined;
  for (let cell = list; cell !== undefined; cell = cell.tail) result = cons(cell.head, result);
  return result;
};

interface Entry {
  node: Node;
  size: number;
}

interface Tree {
  entry: Entry;
  left: Tree | undefined;
  right: Tree | undefined;
}

interface Heap {
  tree: Tree | undefined;
  path: number;
}

const META_WEIGHT = 5;
const TAU_DIVISOR = 8;

const getInstanceSize = (term: Expr) =>
  term.size + term.metas.length * META_WEIGHT + Math.floor(term.taus / TAU_DIVISOR);

const insertTree = (tree: Tree | undefined, entry: Entry, path: number): Tree => {
  if (tree === undefined) return { entry, left: undefined, right: undefined };
  const isSmaller = entry.size < tree.entry.size;
  const here = isSmaller ? entry : tree.entry;
  const next = isSmaller ? tree.entry : entry;
  const nextPath = Math.floor(path / 2);
  return path % 2 === 0
    ? { entry: here, left: insertTree(tree.left, next, nextPath), right: tree.right }
    : { entry: here, left: tree.left, right: insertTree(tree.right, next, nextPath) };
};

const insertHeap = (heap: Heap, entry: Entry): Heap => ({
  tree: insertTree(heap.tree, entry, heap.path),
  path: heap.path + 1,
});

const removeTree = (tree: Tree): [Entry, Tree | undefined] => {
  if (tree.left === undefined) return [tree.entry, tree.right];
  if (tree.right === undefined) return [tree.entry, tree.left];
  const isLeftFirst = tree.left.entry.size < tree.right.entry.size;
  const first = isLeftFirst ? tree.left : tree.right;
  const second = isLeftFirst ? tree.right : tree.left;
  const removed = removeTree(first);
  return [tree.entry, { entry: removed[0], left: removed[1], right: second }];
};

const removeHeap = (heap: Heap): [Node, Heap] | undefined => {
  if (heap.tree === undefined) return undefined;
  const removed = removeTree(heap.tree);
  return [removed[0].node, { tree: removed[1], path: heap.path }];
};

export interface Queue {
  prop1: List<Node>;
  prop2: List<Node>;
  unary: List<Node>;
  binary: List<Node>;
  nary: List<Node>;
  eqFront: List<Node>;
  eqBack: List<Node>;
  eqBackLast: Node | undefined;
  eqCount: number;
  instState: number;
  instSize: List<[number, Heap]>;
  instFront: List<Node>;
  instBack: List<Node>;
  instBackLast: Node | undefined;
  nodeWords: number;
}

const SMALL_INSTANCES = 16;
const OLD_INSTANCES = 2;
const MAX_INSTANCES = SMALL_INSTANCES + OLD_INSTANCES;
const EQUALITY_COUNT = 10;

export const EMPTY_QUEUE: Queue = {
  prop1: undefined,
  prop2: undefined,
  unary: undefined,
  binary: undefined,
  nary: undefined,
  eqFront: undefined,
  eqBack: undefined,
  eqBackLast: undefined,
  eqCount: EQUALITY_COUNT,
  instState: 0,
  instSize: undefined,
  instFront: undefined,
  instBack: undefined,
  instBackLast: undefined,
  nodeWords: 0,
};

const insertByGoalness = (list: List<[number, Heap]>, entry: Entry): List<[number, Heap]> => {
  const goalness = entry.node.goalness;
  let heap: Heap = { tree: undefined, path: 0 };
  for (let cell = list; cell !== undefined; cell = cell.tail)
    if (cell.head[0] === goalness) {
      heap = cell.head[1];
      break;
    }
  const inserted: [number, Heap] = [goalness, insertHeap(heap, entry)];
  const insert = (rest: List<[number, Heap]>): Cons<[number, Heap]> => {
    if (rest === undefined) return cons(inserted, undefined);
    if (rest.head[0] === goalness) return cons(inserted, rest.tail);
    if (rest.head[0] > goalness) return cons(inserted, rest);
    return cons(rest.head, insert(rest.tail));
  };
  return insert(list);
};

const canInstantiate = (meta: Expr, expression: Expr): boolean => {
  switch (expression.kind) {
    case "var":
    case "true":
    case "false":
      return true;
    case "meta":
      return !expression.args[0].metas.includes(meta);
    case "all":
    case "ex":
    case "tau":
    case "lam":
      return canInstantiate(meta, expression.args[1]);
    default: {
      const args = expression.args;
      for (let index = 0; index < args.length; index++) {
        if (!canInstantiate(meta, args[index])) return false;
      }
      return true;
    }
  }
};

const getNodeWords = (node: Node) => {
  let words =
    3 +
    6 +
    3 * node.conclusions.length +
    1 +
    node.rule.args.length +
    (typeof node.priority === "object" ? 2 : 0) +
    1 +
    node.branches.length;
  for (const branch of node.branches) words += 3 * branch.length;
  return words;
};

export const cloneQueue = (queue: Queue): Queue => ({
  prop1: queue.prop1,
  prop2: queue.prop2,
  unary: queue.unary,
  binary: queue.binary,
  nary: queue.nary,
  eqFront: queue.eqFront,
  eqBack: queue.eqBack,
  eqBackLast: queue.eqBackLast,
  eqCount: queue.eqCount,
  instState: queue.instState,
  instSize: queue.instSize,
  instFront: queue.instFront,
  instBack: queue.instBack,
  instBackLast: queue.instBackLast,
  nodeWords: queue.nodeWords,
});

export const insertNode = (queue: Queue, node: Node): void => {
  queue.nodeWords += node.words ?? getNodeWords(node);
  const priority = node.priority;
  if (priority === "prop") {
    if ((node.branchCount ?? node.branches.length) < 2) queue.prop1 = cons(node, queue.prop1);
    else queue.prop2 = cons(node, queue.prop2);
    return;
  }
  if (priority === "arity") {
    const count = node.branchCount ?? node.branches.length;
    if (count === 0) queue.prop1 = cons(node, queue.prop1);
    else if (count === 1) queue.unary = cons(node, queue.unary);
    else if (count === 2) queue.binary = cons(node, queue.binary);
    else queue.nary = cons(node, queue.nary);
    return;
  }
  if (priority === "arity_eq") {
    queue.eqBack = cons(node, queue.eqBack);
    if (queue.eqBackLast === undefined) queue.eqBackLast = node;
    return;
  }
  const rule = node.rule;
  const quantified =
    rule.name === "all"
      ? rule.args[0]
      : rule.name === "not_ex" && rule.args[0].kind === "not"
        ? rule.args[0].args[0]
        : undefined;
  if (
    (rule.name === "all" || rule.name === "not_ex") &&
    quantified !== undefined &&
    canInstantiate(quantified, rule.args[1])
  ) {
    queue.instSize = insertByGoalness(queue.instSize, {
      node,
      size: getInstanceSize(rule.args[1]),
    });
  }
  queue.instBack = cons(node, queue.instBack);
  if (queue.instBackLast === undefined) queue.instBackLast = node;
};

const removeAt = (
  goalness: number,
  list: List<[number, Heap]>,
): [Node, List<[number, Heap]>] | undefined => {
  if (list === undefined) return undefined;
  if (list.head[0] < goalness) {
    const removed = removeAt(goalness, list.tail);
    return removed && [removed[0], cons(list.head, removed[1])];
  }
  const removed = removeHeap(list.head[1]);
  if (removed === undefined) return removeAt(goalness, list.tail);
  return [removed[0], cons([list.head[0], removed[1]], list.tail)];
};

const removeByGoalness = (state: number, list: List<[number, Heap]>) => {
  if (state % 2 === 0) return removeAt(0, list);
  let best = 0;
  let bestSize: number | undefined = undefined;
  for (let cell = list; cell !== undefined; cell = cell.tail) {
    const head = cell.head[1].tree?.entry;
    const isBetter = head !== undefined && (bestSize === undefined || head.size < bestSize);
    if (isBetter) {
      best = cell.head[0];
      bestSize = head.size;
    }
  }
  return removeAt(best, list);
};

const isEmptySizes = (list: List<[number, Heap]>) => {
  for (let cell = list; cell !== undefined; cell = cell.tail)
    if (cell.head[1].tree !== undefined) return false;
  return true;
};

const removeEquality = (queue: Queue, eqCount: number): Node | undefined => {
  if (queue.eqFront !== undefined) {
    const node = queue.eqFront.head;
    queue.eqCount = eqCount;
    queue.eqFront = queue.eqFront.tail;
    return node;
  }
  if (queue.eqBack === undefined) return undefined;
  const front = reverse(queue.eqBack);
  if (front === undefined) return undefined;
  queue.eqCount = eqCount;
  queue.eqFront = front.tail;
  queue.eqBack = undefined;
  queue.eqBackLast = undefined;
  return front.head;
};

const removeInstance = (queue: Queue, eqCount: number): Node | undefined => {
  let instState = queue.instState;
  let instFront = queue.instFront;
  let instBack = queue.instBack;
  let instBackLast = queue.instBackLast;
  for (;;) {
    if (instState < SMALL_INSTANCES) {
      const removed = removeByGoalness(instState, queue.instSize);
      if (removed !== undefined) {
        queue.eqCount = eqCount;
        queue.instState = instState + 1;
        queue.instSize = removed[1];
        queue.instFront = instFront;
        queue.instBack = instBack;
        queue.instBackLast = instBackLast;
        return removed[0];
      }
      instState = SMALL_INSTANCES;
    }
    if (instFront !== undefined) {
      queue.eqCount = eqCount;
      queue.instFront = instFront.tail;
      queue.instBack = instBack;
      queue.instBackLast = instBackLast;
      queue.instState = (instState + 1) % MAX_INSTANCES;
      return instFront.head;
    }
    if (instBack === undefined) {
      if (isEmptySizes(queue.instSize)) return undefined;
      instState = 0;
      continue;
    }
    instFront = reverse(instBack);
    instBack = undefined;
    instBackLast = undefined;
  }
};

export const removeNode = (queue: Queue): Node | undefined => {
  if (queue.prop1 !== undefined) {
    const node = queue.prop1.head;
    queue.prop1 = queue.prop1.tail;
    return node;
  }
  if (queue.prop2 !== undefined) {
    const node = queue.prop2.head;
    queue.prop2 = queue.prop2.tail;
    return node;
  }
  if (queue.unary !== undefined) {
    const node = queue.unary.head;
    queue.unary = queue.unary.tail;
    return node;
  }
  if (queue.binary !== undefined) {
    const node = queue.binary.head;
    queue.binary = queue.binary.tail;
    return node;
  }
  if (queue.nary !== undefined) {
    const node = queue.nary.head;
    queue.nary = queue.nary.tail;
    return node;
  }
  if (queue.eqCount > 0) {
    const nextEqCount = queue.eqCount - 1;
    return removeEquality(queue, nextEqCount) ?? removeInstance(queue, nextEqCount);
  }
  return removeInstance(queue, EQUALITY_COUNT) ?? removeEquality(queue, EQUALITY_COUNT);
};

export const getQueueHead = (queue: Queue) =>
  queue.prop1?.head ??
  queue.prop2?.head ??
  queue.unary?.head ??
  queue.binary?.head ??
  queue.nary?.head ??
  queue.eqFront?.head ??
  queue.eqBackLast ??
  queue.instFront?.head ??
  queue.instBackLast;

export const makeNode = (
  conclusions: Expr[],
  rule: Rule,
  priority: Priority,
  goalness: number,
  branches: Expr[][],
): Node => ({ conclusions, rule, priority, goalness, branches });

export const insertAll = (queue: Queue, nodes: Node[]): void => {
  for (let index = 0; index < nodes.length; index++) {
    insertNode(queue, nodes[index]);
  }
};
