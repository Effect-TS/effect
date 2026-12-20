import { boundName } from "./name";
import {
  collectTableValuesDesc,
  emptyFastStringTable,
  lookupFastStringTable,
  updateTable,
  type Table,
} from "./table";
import { headOf, type Term } from "./term";

export type NetKey = 0 | 1 | string;

const COMB_KEY = 0;
const VAR_KEY = 1;

const neverEqual = () => false;

export type Net<Item> =
  | { readonly kind: "Leaf"; readonly items: readonly Item[] }
  | {
      readonly kind: "Net";
      readonly comb: Net<Item>;
      readonly var: Net<Item>;
      readonly atoms: Table<string, Net<Item>>;
    };

export const emptyNet: Net<never> = { kind: "Leaf", items: [] };

const makeNode = <Item>(): Extract<Net<Item>, { kind: "Net" }> => ({
  kind: "Net",
  comb: emptyNet,
  var: emptyNet,
  atoms: emptyFastStringTable(),
});

const pushKeyRands = (inner: Term, keys: NetKey[]): void => {
  if (inner.kind === "App") {
    keys.push(COMB_KEY);
    pushKeyRands(inner.fun, keys);
    pushKeyTerm(inner.arg, keys);
    return;
  }
  if (inner.kind === "Const" || inner.kind === "Free") keys.push(inner.name);
  else if (inner.kind === "Bound") keys.push(boundName(inner.index));
};

const pushKeyTerm = (current: Term, keys: NetKey[]): void => {
  const head = headOf(current);
  if (head.kind === "Var" || head.kind === "Abs") {
    keys.push(VAR_KEY);
    return;
  }
  pushKeyRands(current, keys);
};

export const keyOfTerm = (term: Term): NetKey[] => {
  const keys: NetKey[] = [];
  pushKeyTerm(term, keys);
  return keys;
};

export const insertNet = <Item>(
  isEqual: (left: Item, right: Item) => boolean,
  keys: readonly NetKey[],
  item: Item,
  net: Net<Item>,
): Net<Item> | undefined => {
  const keyCount = keys.length;
  const path: Extract<Net<Item>, { kind: "Net" }>[] = [];
  path.length = keyCount;
  let current: Net<Item> = net;
  for (let index = 0; index < keyCount; index += 1) {
    const expanded = current.kind === "Net" ? current : makeNode<Item>();
    path[index] = expanded;
    const key = keys[index];
    current =
      key === COMB_KEY
        ? expanded.comb
        : key === VAR_KEY
          ? expanded.var
          : (lookupFastStringTable(expanded.atoms, key) ?? emptyNet);
  }
  const items = current.kind === "Leaf" ? current.items : undefined;
  let nextItems: Item[];
  if (items === undefined || items.length === 0) {
    nextItems = [item];
  } else {
    for (let index = 0; index < items.length; index += 1) {
      if (isEqual(items[index], item)) return undefined;
    }
    nextItems = [];
    nextItems.length = items.length + 1;
    nextItems[0] = item;
    for (let index = 0; index < items.length; index += 1) {
      nextItems[index + 1] = items[index];
    }
  }
  let child: Net<Item> = { kind: "Leaf", items: nextItems };
  for (let position = keyCount - 1; position >= 0; position -= 1) {
    const expanded = path[position];
    const key = keys[position];
    child =
      key === COMB_KEY
        ? { kind: "Net", comb: child, var: expanded.var, atoms: expanded.atoms }
        : key === VAR_KEY
          ? { kind: "Net", comb: expanded.comb, var: child, atoms: expanded.atoms }
          : {
              kind: "Net",
              comb: expanded.comb,
              var: expanded.var,
              atoms: updateTable(expanded.atoms, key, child),
            };
  }
  return child;
};

export const insertTermNet = <Item>(term: Term, item: Item, net: Net<Item>) =>
  insertNet(neverEqual, keyOfTerm(term), item, net) ?? net;

const collectSkip = <Item>(net: Net<Item>, out: Net<Item>[], work: Net<Item>[]): void => {
  if (net.kind === "Leaf") return;
  if (net.comb !== emptyNet) {
    const start = work.length;
    collectSkip(net.comb, work, out);
    const end = work.length;
    for (let index = start; index < end; index += 1) collectSkip(work[index], out, work);
    work.length = start;
  }
  collectTableValuesDesc(net.atoms, out);
  if (net.var !== emptyNet) out.push(net.var);
};

const collectRands = <Item>(
  isUnif: boolean,
  term: Term,
  net: Net<Item>,
  out: Net<Item>[],
  work: Net<Item>[],
): void => {
  if (net.kind === "Leaf") return;
  if (term.kind === "App") {
    if (net.comb === emptyNet) return;
    const start = work.length;
    collectRands(isUnif, term.fun, net.comb, work, out);
    const end = work.length;
    for (let index = start; index < end; index += 1) {
      collectMatching(isUnif, term.arg, work[index], out, work);
    }
    work.length = start;
    return;
  }
  if (term.kind === "Const" || term.kind === "Free") {
    const child = lookupFastStringTable(net.atoms, term.name);
    if (child !== undefined) out.push(child);
    return;
  }
  if (term.kind === "Bound") {
    const child = lookupFastStringTable(net.atoms, boundName(term.index));
    if (child !== undefined) out.push(child);
  }
};

const lookupAtom = <Item>(
  net: Extract<Net<Item>, { kind: "Net" }>,
  term: Term,
): Net<Item> | undefined => {
  if (term.kind === "Const" || term.kind === "Free") {
    return lookupFastStringTable(net.atoms, term.name);
  }
  if (term.kind === "Bound") {
    return lookupFastStringTable(net.atoms, boundName(term.index));
  }
  return undefined;
};

const collectMatching = <Item>(
  isUnif: boolean,
  term: Term,
  net: Net<Item>,
  out: Net<Item>[],
  work: Net<Item>[],
): void => {
  if (net.kind === "Leaf") return;
  if (term.kind !== "App") {
    if (term.kind === "Var" || term.kind === "Abs") {
      if (isUnif) collectSkip(net, out, work);
      else if (net.var !== emptyNet) out.push(net.var);
      return;
    }
    const child = lookupAtom(net, term);
    if (child !== undefined) out.push(child);
    if (net.var !== emptyNet) out.push(net.var);
    return;
  }
  const fun1 = term.fun;
  if (fun1.kind !== "App") {
    if (fun1.kind === "Var" || fun1.kind === "Abs") {
      if (isUnif) collectSkip(net, out, work);
      else if (net.var !== emptyNet) out.push(net.var);
      return;
    }
    const c1 = net.comb;
    if (c1 !== emptyNet && c1.kind === "Net") {
      const child = lookupAtom(c1, fun1);
      if (child !== undefined) collectMatching(isUnif, term.arg, child, out, work);
    }
    if (net.var !== emptyNet) out.push(net.var);
    return;
  }
  const fun2 = fun1.fun;
  if (fun2.kind !== "App") {
    if (fun2.kind === "Var" || fun2.kind === "Abs") {
      if (isUnif) collectSkip(net, out, work);
      else if (net.var !== emptyNet) out.push(net.var);
      return;
    }
    const c1 = net.comb;
    if (c1 !== emptyNet && c1.kind === "Net") {
      const c2 = c1.comb;
      if (c2 !== emptyNet && c2.kind === "Net") {
        const child = lookupAtom(c2, fun2);
        if (child !== undefined) {
          const start = work.length;
          collectMatching(isUnif, fun1.arg, child, work, out);
          const end = work.length;
          for (let index = start; index < end; index += 1) {
            collectMatching(isUnif, term.arg, work[index], out, work);
          }
          work.length = start;
        }
      }
    }
    if (net.var !== emptyNet) out.push(net.var);
    return;
  }
  const head = headOf(fun2);
  if (head.kind === "Var" || head.kind === "Abs") {
    if (isUnif) collectSkip(net, out, work);
    else if (net.var !== emptyNet) out.push(net.var);
    return;
  }
  collectRands(isUnif, term, net, out, work);
  if (net.var !== emptyNet) out.push(net.var);
};

const scratchMatched: Net<unknown>[] = [];
const scratchWork: Net<unknown>[] = [];

const extractLeafItemsFrom = <Item>(nets: readonly Net<Item>[], start: number): Item[] => {
  const items: Item[] = [];
  for (let index = start; index < nets.length; index += 1) {
    const net = nets[index];
    if (net.kind === "Leaf") {
      const leafItems = net.items;
      for (let itemIndex = 0; itemIndex < leafItems.length; itemIndex += 1) {
        items.push(leafItems[itemIndex]);
      }
    }
  }
  return items;
};

export const matchTermNet = <Item>(net: Net<Item>, term: Term): Item[] => {
  if (net.kind === "Leaf") return [];
  const matched = scratchMatched as Net<Item>[];
  const work = scratchWork as Net<Item>[];
  const matchedBase = matched.length;
  const workBase = work.length;
  collectMatching(false, term, net, matched, work);
  const items = extractLeafItemsFrom(matched, matchedBase);
  matched.length = matchedBase;
  work.length = workBase;
  return items;
};

export const collectMatchedTermNetNodes = <Item>(
  isUnif: boolean,
  net: Net<Item>,
  term: Term,
  matched: Net<Item>[],
  work: Net<Item>[],
): void => {
  if (net.kind === "Leaf") return;
  collectMatching(isUnif, term, net, matched, work);
};

export const collectUnifyTermNet = <Item>(
  net: Net<Item>,
  term: Term,
  target: Item[],
  matched: Net<Item>[],
  work: Net<Item>[],
): void => {
  if (net.kind === "Leaf") return;
  const matchedBase = matched.length;
  const workBase = work.length;
  collectMatching(true, term, net, matched, work);
  for (let index = matchedBase; index < matched.length; index += 1) {
    const leaf = matched[index];
    if (leaf.kind === "Leaf") {
      const leafItems = leaf.items;
      for (let itemIndex = 0; itemIndex < leafItems.length; itemIndex += 1) {
        target.push(leafItems[itemIndex]);
      }
    }
  }
  matched.length = matchedBase;
  work.length = workBase;
};

export const someUnifyTermNet = <Item>(
  net: Net<Item>,
  term: Term,
  predicate: (item: Item) => boolean,
  matched: Net<Item>[],
  work: Net<Item>[],
): boolean => {
  if (net.kind === "Leaf") return false;
  const matchedBase = matched.length;
  const workBase = work.length;
  collectMatching(true, term, net, matched, work);
  const matchedEnd = matched.length;
  try {
    for (let index = matchedBase; index < matchedEnd; index += 1) {
      const leaf = matched[index];
      if (leaf.kind !== "Leaf") continue;
      const leafItems = leaf.items;
      for (let itemIndex = 0; itemIndex < leafItems.length; itemIndex += 1) {
        if (predicate(leafItems[itemIndex])) return true;
      }
    }
    return false;
  } finally {
    matched.length = matchedBase;
    work.length = workBase;
  }
};

export const unifyTermNet = <Item>(net: Net<Item>, term: Term): Item[] => {
  if (net.kind === "Leaf") return [];
  const matched = scratchMatched as Net<Item>[];
  const work = scratchWork as Net<Item>[];
  const matchedBase = matched.length;
  const workBase = work.length;
  collectMatching(true, term, net, matched, work);
  const items = extractLeafItemsFrom(matched, matchedBase);
  matched.length = matchedBase;
  work.length = workBase;
  return items;
};
