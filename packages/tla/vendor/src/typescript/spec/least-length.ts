import { CODE_KINDS, type CodeNode, type CodeStore, getCodeStore } from "./code-store";
import { type CodeDefinition, getLeastCodeLength, type LengthFloor } from "./code-tree";
import { HOOKS } from "./library";

const SHORTEST_SEQUENCE = "<<9>>".length;
const STR_LENGTH = "Str()".length;

const NAMED_KINDS = new Uint8Array(Object.keys(CODE_KINDS).length);
for (const kind of [
  CODE_KINDS.Number,
  CODE_KINDS.String,
  CODE_KINDS.Identifier,
  CODE_KINDS.FieldAccess,
  CODE_KINDS.Units,
  CODE_KINDS.Apply,
  CODE_KINDS.Case,
  CODE_KINDS.Definition,
  CODE_KINDS.Parameter,
  CODE_KINDS.Field,
  CODE_KINDS.FieldStep,
  CODE_KINDS.Bound,
]) {
  NAMED_KINDS[kind] = 1;
}

export const getFoldedLiteral = (store: CodeStore, node: CodeNode) => {
  if (store.kinds[node] !== CODE_KINDS.Apply || store.counts[node] !== 1) return undefined;
  const name = store.getName(node);
  const literal = store.getOperand(node, 0);
  return (name === "N" || name === "SV") && store.kinds[literal] === CODE_KINDS.String
    ? literal
    : undefined;
};

export const isStoredNumbers = (store: CodeStore, node: CodeNode) => {
  const count = store.counts[node];
  if (store.kinds[node] !== CODE_KINDS.Tuple || count === 0) return false;
  for (let position = 0; position < count; position++) {
    if (store.kinds[store.getOperand(node, position)] !== CODE_KINDS.Number) return false;
  }
  return true;
};

const getReplacedLength = (store: CodeStore, node: CodeNode) => {
  const literal = getFoldedLiteral(store, node);
  if (literal !== undefined) {
    const units = store.getName(literal) === "" ? "<<>>".length : SHORTEST_SEQUENCE;
    return store.getName(node) === "SV" ? STR_LENGTH + units : units;
  }
  return store.kinds[node] === CODE_KINDS.Units || isStoredNumbers(store, node)
    ? SHORTEST_SEQUENCE
    : undefined;
};

const mix = (hash: number, value: number) => Math.imul(hash ^ value, 0x01000193);

const mixNode = (hash: number, kind: number, name: number, count: number) =>
  mix(mix(mix(hash, kind), name), count);

const getShapeHash = (
  store: CodeStore,
  definition: CodeNode,
  renamed: Uint8Array,
  strId: number,
) => {
  let hash = 0x811c9dc5;
  const nodes = [definition];
  let size = 1;
  while (size > 0) {
    size--;
    const node = nodes[size];
    const literal = getFoldedLiteral(store, node);
    if (literal !== undefined) {
      if (store.getName(node) === "SV") hash = mixNode(hash, CODE_KINDS.Apply, strId, 1);
      hash =
        store.getName(literal) === ""
          ? mixNode(hash, CODE_KINDS.Tuple, 0, 0)
          : mixNode(hash, CODE_KINDS.Units, store.names[literal], 0);
      continue;
    }
    const kind = store.kinds[node];
    const name = store.names[node];
    const isRenamed =
      node === definition ||
      ((kind === CODE_KINDS.Identifier || kind === CODE_KINDS.Apply) && renamed[name] === 1);
    hash = mixNode(
      hash,
      kind,
      isRenamed ? -1 : NAMED_KINDS[kind] === 1 ? name : 0,
      store.counts[node],
    );
    const first = store.firsts[node];
    for (let slot = first + store.counts[node] - 1; slot >= first; slot--) {
      nodes[size] = store.operands[slot];
      size++;
    }
  }
  return hash;
};

export const getLeastLengths = (definitions: readonly CodeDefinition[]) => {
  const store = getCodeStore();
  const renamed = new Uint8Array(store.texts.length);
  for (let index = 0; index < definitions.length; index++) {
    const definition = definitions[index];
    const id =
      definition.code !== undefined
        ? store.names[definition.code]
        : store.textIds.get(definition.name);
    if (id !== undefined) renamed[id] = 1;
  }
  for (const hook of HOOKS.keys()) {
    const rawId = store.textIds.get(hook);
    if (rawId !== undefined) renamed[rawId] = 1;
    const programId = store.textIds.get(`Program${hook}`);
    if (programId !== undefined) renamed[programId] = 1;
  }
  const floor: LengthFloor = {
    renamed,
    shortestName: definitions.reduce(
      (shortest, definition) => Math.min(shortest, definition.name.length),
      Infinity,
    ),
    getReplacedLength: (node) => getReplacedLength(store, node),
  };
  const strId = store.textIds.get("Str") ?? -2;
  const hashes = definitions.map((definition) =>
    definition.code === undefined ? 0 : getShapeHash(store, definition.code, renamed, strId),
  );
  const firsts = new Map<number, number>();
  for (const [index, hash] of hashes.entries()) {
    if (definitions[index].code !== undefined && !firsts.has(hash)) firsts.set(hash, index);
  }
  return definitions.map((definition, index) =>
    definition.code === undefined || firsts.get(hashes[index]) !== index
      ? 0
      : 1 + getLeastCodeLength(definition.code, floor),
  );
};
