type Node<Key, Value> =
  | undefined
  | {
      readonly key: Key;
      readonly value: Value;
      readonly left: Node<Key, Value>;
      readonly right: Node<Key, Value>;
      readonly height: number;
    };

interface TableOps<Key> {
  readonly lookup: <Value>(root: Node<Key, Value>, key: Key) => Value | undefined;
  readonly has: <Value>(root: Node<Key, Value>, key: Key) => boolean;
  readonly insert: <Value>(key: Key, value: Value, node: Node<Key, Value>) => Node<Key, Value>;
}

export interface Table<Key, Value> {
  readonly ops: TableOps<Key>;
  readonly root: Node<Key, Value>;
}

const getHeight = <Key, Value>(node: Node<Key, Value>) => (node ? node.height : 0);

const makeNode = <Key, Value>(
  key: Key,
  value: Value,
  left: Node<Key, Value>,
  right: Node<Key, Value>,
): Node<Key, Value> => {
  const leftHeight = left ? left.height : 0;
  const rightHeight = right ? right.height : 0;
  return {
    key,
    value,
    left,
    right,
    height: (leftHeight > rightHeight ? leftHeight : rightHeight) + 1,
  };
};

const balance = <Key, Value>(
  key: Key,
  value: Value,
  left: Node<Key, Value>,
  right: Node<Key, Value>,
): Node<Key, Value> => {
  const leftHeight = left !== undefined ? left.height : 0;
  const rightHeight = right !== undefined ? right.height : 0;
  const difference = leftHeight - rightHeight;
  if (difference >= -1 && difference <= 1) {
    return {
      key,
      value,
      left,
      right,
      height: (leftHeight > rightHeight ? leftHeight : rightHeight) + 1,
    };
  }
  if (difference > 1 && left) {
    if (getHeight(left.left) >= getHeight(left.right))
      return makeNode(left.key, left.value, left.left, makeNode(key, value, left.right, right));
    const middle = left.right;
    if (!middle) return makeNode(key, value, left, right);
    return makeNode(
      middle.key,
      middle.value,
      makeNode(left.key, left.value, left.left, middle.left),
      makeNode(key, value, middle.right, right),
    );
  }
  if (difference < -1 && right) {
    if (getHeight(right.right) >= getHeight(right.left))
      return makeNode(right.key, right.value, makeNode(key, value, left, right.left), right.right);
    const middle = right.left;
    if (!middle) return makeNode(key, value, left, right);
    return makeNode(
      middle.key,
      middle.value,
      makeNode(key, value, left, middle.left),
      makeNode(right.key, right.value, middle.right, right.right),
    );
  }
  return makeNode(key, value, left, right);
};

export const fastStringOrd = (left: string, right: string) =>
  left === right
    ? 0
    : left.length !== right.length
      ? left.length - right.length
      : left < right
        ? -1
        : 1;

const stringOrd = (left: string, right: string) => (left === right ? 0 : left < right ? -1 : 1);

export interface IndexKey {
  readonly name: string;
  readonly index: number;
}

export const fastIndexnameOrd = (left: IndexKey, right: IndexKey) =>
  left.index !== right.index ? left.index - right.index : fastStringOrd(left.name, right.name);

export const indexnameOrd = (left: IndexKey, right: IndexKey) =>
  left.index !== right.index ? left.index - right.index : stringOrd(left.name, right.name);

const lookupIndexname = <Value>(root: Node<IndexKey, Value>, key: IndexKey): Value | undefined => {
  let node = root;
  const keyIndex = key.index;
  const keyName = key.name;
  const keyLength = keyName.length;
  while (node !== undefined) {
    const nodeKey = node.key;
    const indexDiff = keyIndex - nodeKey.index;
    if (indexDiff !== 0) {
      node = indexDiff < 0 ? node.left : node.right;
      continue;
    }
    const nodeName = nodeKey.name;
    if (keyName === nodeName) return node.value;
    const lengthDiff = keyLength - nodeName.length;
    if (lengthDiff !== 0) {
      node = lengthDiff < 0 ? node.left : node.right;
    } else {
      node = keyName < nodeName ? node.left : node.right;
    }
  }
  return undefined;
};

const hasIndexname = <Value>(root: Node<IndexKey, Value>, key: IndexKey): boolean => {
  let node = root;
  const keyIndex = key.index;
  const keyName = key.name;
  const keyLength = keyName.length;
  while (node !== undefined) {
    const nodeKey = node.key;
    const indexDiff = keyIndex - nodeKey.index;
    if (indexDiff !== 0) {
      node = indexDiff < 0 ? node.left : node.right;
      continue;
    }
    const nodeName = nodeKey.name;
    if (keyName === nodeName) return true;
    const lengthDiff = keyLength - nodeName.length;
    node =
      lengthDiff !== 0
        ? lengthDiff < 0
          ? node.left
          : node.right
        : keyName < nodeName
          ? node.left
          : node.right;
  }
  return false;
};

const insertIndexname = <Value>(
  key: IndexKey,
  value: Value,
  node: Node<IndexKey, Value>,
): Node<IndexKey, Value> => {
  if (node === undefined) return makeNode(key, value, undefined, undefined);
  const nodeKey = node.key;
  let order = key.index - nodeKey.index;
  if (order === 0) {
    if (key.name === nodeKey.name) {
      return node.value === value ? node : makeNode(key, value, node.left, node.right);
    }
    order = key.name.length - nodeKey.name.length;
    if (order === 0) order = key.name < nodeKey.name ? -1 : 1;
  }
  if (order < 0) {
    const nextLeft = insertIndexname(key, value, node.left);
    return nextLeft === node.left ? node : balance(nodeKey, node.value, nextLeft, node.right);
  }
  const nextRight = insertIndexname(key, value, node.right);
  return nextRight === node.right ? node : balance(nodeKey, node.value, node.left, nextRight);
};

const INDEXNAME_OPS: TableOps<IndexKey> = {
  lookup: lookupIndexname,
  has: hasIndexname,
  insert: insertIndexname,
};

export const lookupFastStringTable = <Value>(
  table: Table<string, Value>,
  key: string,
): Value | undefined => (table.root === undefined ? undefined : lookupFastString(table.root, key));

const lookupFastString = <Value>(root: Node<string, Value>, key: string): Value | undefined => {
  let node = root;
  const keyLength = key.length;
  while (node !== undefined) {
    const nodeKey = node.key;
    if (key === nodeKey) return node.value;
    const lengthDiff = keyLength - nodeKey.length;
    if (lengthDiff !== 0) {
      node = lengthDiff < 0 ? node.left : node.right;
    } else {
      node = key < nodeKey ? node.left : node.right;
    }
  }
  return undefined;
};

const hasFastString = <Value>(root: Node<string, Value>, key: string): boolean => {
  let node = root;
  const keyLength = key.length;
  while (node !== undefined) {
    const nodeKey = node.key;
    if (key === nodeKey) return true;
    const lengthDiff = keyLength - nodeKey.length;
    node =
      lengthDiff !== 0
        ? lengthDiff < 0
          ? node.left
          : node.right
        : key < nodeKey
          ? node.left
          : node.right;
  }
  return false;
};

const insertFastString = <Value>(
  key: string,
  value: Value,
  node: Node<string, Value>,
): Node<string, Value> => {
  if (node === undefined) return makeNode(key, value, undefined, undefined);
  const nodeKey = node.key;
  if (key === nodeKey) {
    return node.value === value ? node : makeNode(key, value, node.left, node.right);
  }
  const lengthDiff = key.length - nodeKey.length;
  const isLess = lengthDiff !== 0 ? lengthDiff < 0 : key < nodeKey;
  if (isLess) {
    const nextLeft = insertFastString(key, value, node.left);
    return nextLeft === node.left ? node : balance(nodeKey, node.value, nextLeft, node.right);
  }
  const nextRight = insertFastString(key, value, node.right);
  return nextRight === node.right ? node : balance(nodeKey, node.value, node.left, nextRight);
};

const FAST_STRING_OPS: TableOps<string> = {
  lookup: lookupFastString,
  has: hasFastString,
  insert: insertFastString,
};

const lookupString = <Value>(root: Node<string, Value>, key: string): Value | undefined => {
  let node = root;
  while (node !== undefined) {
    const nodeKey = node.key;
    if (key === nodeKey) return node.value;
    node = key < nodeKey ? node.left : node.right;
  }
  return undefined;
};

const hasString = <Value>(root: Node<string, Value>, key: string): boolean => {
  let node = root;
  while (node !== undefined) {
    const nodeKey = node.key;
    if (key === nodeKey) return true;
    node = key < nodeKey ? node.left : node.right;
  }
  return false;
};

const insertString = <Value>(
  key: string,
  value: Value,
  node: Node<string, Value>,
): Node<string, Value> => {
  if (node === undefined) return makeNode(key, value, undefined, undefined);
  const nodeKey = node.key;
  if (key === nodeKey) {
    return node.value === value ? node : makeNode(key, value, node.left, node.right);
  }
  if (key < nodeKey) {
    const nextLeft = insertString(key, value, node.left);
    return nextLeft === node.left ? node : balance(nodeKey, node.value, nextLeft, node.right);
  }
  const nextRight = insertString(key, value, node.right);
  return nextRight === node.right ? node : balance(nodeKey, node.value, node.left, nextRight);
};

const STRING_OPS: TableOps<string> = {
  lookup: lookupString,
  has: hasString,
  insert: insertString,
};

export const emptyIndexTable = <Value>(): Table<IndexKey, Value> => ({
  ops: INDEXNAME_OPS,
  root: undefined,
});

export const emptyFastStringTable = <Value>(): Table<string, Value> => ({
  ops: FAST_STRING_OPS,
  root: undefined,
});

export const emptyStringTable = <Value>(): Table<string, Value> => ({
  ops: STRING_OPS,
  root: undefined,
});

export const isEmptyTable = <Key, Value>(table: Table<Key, Value>) => table.root === undefined;

export const lookupTable = <Key, Value>(table: Table<Key, Value>, key: Key): Value | undefined =>
  table.root === undefined ? undefined : table.ops.lookup(table.root, key);

export const hasKey = <Key, Value>(table: Table<Key, Value>, key: Key) =>
  table.root === undefined ? false : table.ops.has(table.root, key);

export const updateTable = <Key, Value>(
  table: Table<Key, Value>,
  key: Key,
  value: Value,
): Table<Key, Value> => {
  const root = table.ops.insert(key, value, table.root);
  return root === table.root ? table : { ops: table.ops, root };
};

export const minTable = <Key, Value>(table: Table<Key, Value>): [Key, Value] | undefined => {
  let node = table.root;
  if (!node) return undefined;
  while (node.left) node = node.left;
  return [node.key, node.value];
};

const foldNode = <Key, Value, State>(
  visit: (key: Key, value: Value, state: State) => State,
  node: Node<Key, Value>,
  state: State,
): State =>
  node
    ? foldNode(visit, node.right, visit(node.key, node.value, foldNode(visit, node.left, state)))
    : state;

const pushValuesDesc = <Key, Value>(node: Node<Key, Value>, out: Value[]): void => {
  if (!node) return;
  pushValuesDesc(node.right, out);
  out.push(node.value);
  pushValuesDesc(node.left, out);
};

export const collectTableValuesDesc = <Key, Value>(table: Table<Key, Value>, out: Value[]): void =>
  pushValuesDesc(table.root, out);

const everyNodeValue = <Key, Value>(
  node: Node<Key, Value>,
  predicate: (value: Value) => boolean,
): boolean =>
  node === undefined ||
  (everyNodeValue(node.left, predicate) &&
    predicate(node.value) &&
    everyNodeValue(node.right, predicate));

export const everyTableValue = <Key, Value>(
  table: Table<Key, Value>,
  predicate: (value: Value) => boolean,
): boolean => everyNodeValue(table.root, predicate);

export const tableEntries = <Key, Value>(table: Table<Key, Value>) =>
  foldNode<Key, Value, [Key, Value][]>(
    (key, value, entries) => {
      entries.push([key, value]);
      return entries;
    },
    table.root,
    [],
  );
