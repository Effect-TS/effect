import type {
  Definition,
  Expression,
  ModuleUnit,
  OperatorDefinition,
  OperatorParam,
  SourceLocation,
  SourceRange,
} from "./ast";
import type { PreparedModule } from "./tlc/order";

const UNDECIDED_BODY = Symbol("undecidedBody");

export class DeferredOperatorDefinition {
  kind: unknown;
  name: unknown;
  params: unknown;
  head: unknown;
  bodyRange: unknown;
  isLocal: unknown;
  isRecursive: unknown;
  location: unknown;
  #decode: (segment: number) => unknown;
  #segment: number;
  #value: unknown = UNDECIDED_BODY;
  #onDeferred: ((object: object, key: string, value: unknown) => void) | undefined;
  #group: unknown = undefined;

  constructor(
    kind: unknown,
    name: unknown,
    params: unknown,
    head: unknown,
    segment: number,
    bodyRange: unknown,
    isLocal: unknown,
    isRecursive: unknown,
    location: unknown,
    decode: (segment: number) => unknown,
    onDeferred: ((object: object, key: string, value: unknown) => void) | undefined,
  ) {
    this.kind = kind;
    this.name = name;
    this.params = params;
    this.head = head;
    this.bodyRange = bodyRange;
    this.isLocal = isLocal;
    this.isRecursive = isRecursive;
    this.location = location;
    this.#decode = decode;
    this.#segment = segment;
    this.#onDeferred = onDeferred;
  }

  get body(): unknown {
    if (this.#value !== UNDECIDED_BODY) return this.#value;
    const value = this.#decode(this.#segment);
    this.#value = value;
    const onDeferred = this.#onDeferred;
    if (onDeferred !== undefined) {
      this.#onDeferred = undefined;
      onDeferred(this, "body", value);
    }
    return value;
  }

  set body(value: unknown) {
    this.#value = value;
    this.#onDeferred = undefined;
  }

  isBodyDeferred(): boolean {
    return this.#value === UNDECIDED_BODY;
  }

  getGroup(): unknown {
    return this.#group;
  }

  setGroup(group: unknown): void {
    this.#group = group;
  }

  takeGroup(): unknown {
    const group = this.#group;
    this.#group = undefined;
    return group;
  }

  toJSON() {
    return {
      kind: this.kind,
      name: this.name,
      params: this.params,
      head: this.head,
      body: this.body,
      bodyRange: this.bodyRange,
      isLocal: this.isLocal,
      isRecursive: this.isRecursive,
      location: this.location,
    };
  }
}

export const CODE_KINDS = {
  Number: 0,
  String: 1,
  Identifier: 2,
  ExceptAt: 3,
  Apply: 4,
  If: 5,
  Case: 6,
  Let: 7,
  Tuple: 8,
  SetEnumeration: 9,
  Record: 10,
  Except: 11,
  FunctionApplication: 12,
  FieldAccess: 13,
  FunctionConstruction: 14,
  Exists: 15,
  Definition: 16,
  Parameter: 17,
  Field: 18,
  Update: 19,
  FieldStep: 20,
  IndexStep: 21,
  Bound: 22,
  Units: 23,
} as const;

export interface StoredCodeView {
  readonly kinds: Uint8Array;
  readonly names: Int32Array;
  readonly firsts: Int32Array;
  readonly counts: Int32Array;
  readonly operands: Int32Array;
  readonly texts: readonly string[];
  readonly textIds?: ReadonlyMap<string, number>;
  readonly simpleCheckFlags?: number;
  readonly size: number;
}

export interface AcceptedResolver {
  readonly own: Pick<ReadonlySet<string>, "has">;
  readonly ownTextIds?: Uint8Array;
  readonly extraOwn?: ReadonlySet<string>;
  readonly imported: ReadonlyMap<string, { readonly key: string }>;
  readonly getKey: (name: string) => string;
  readonly resolveDefinition: (definition: OperatorDefinition) => void;
}

export interface LazyStoredCode {
  readonly code: StoredCodeView;
  readonly definitionNodes: Int32Array;
  readonly bodyNodes: Int32Array;
  readonly definitions: readonly OperatorDefinition[];
  readonly cacheKey?: string;
  readonly treeNameIndex?: TreeNameIndex;
  readonly simpleCheckFlags?: number;
  accepted?: AcceptedResolver;
  resolvedKeys?: (string | undefined)[];
}

export interface DeferredBodyGroup {
  built?: Definition[];
}

export interface LazyBodies extends DeferredBodyGroup {
  build: (tree: number) => Expression;
  onBuilt: (definition: OperatorDefinition, names: number) => void;
  stored?: LazyStoredCode;
  accepted?: AcceptedResolver;
  built?: OperatorDefinition[];
  moduleName?: string;
}

const DEFERRED_BODY_GROUP = Symbol("deferredBodyGroup");

const isDeferredBodyGroup = (value: unknown): value is DeferredBodyGroup =>
  typeof value === "object" && value !== null;

const getOwnDeferredGroup = (definition: object): DeferredBodyGroup | undefined => {
  if (definition instanceof DeferredOperatorDefinition) {
    const found = definition.getGroup();
    return isDeferredBodyGroup(found) ? found : undefined;
  }
  const found: unknown = Reflect.get(definition, DEFERRED_BODY_GROUP);
  return isDeferredBodyGroup(found) ? found : undefined;
};

export const registerDeferredBody = (definition: Definition, group: DeferredBodyGroup) => {
  if (definition instanceof DeferredOperatorDefinition) {
    definition.setGroup(group);
    return;
  }
  Object.defineProperty(definition, DEFERRED_BODY_GROUP, {
    value: group,
    writable: true,
    configurable: true,
  });
};

export const markDeferredBodyBuilt = (definition: Definition) => {
  if (definition instanceof DeferredOperatorDefinition) {
    const group = definition.takeGroup();
    if (isDeferredBodyGroup(group)) {
      (group.built ??= []).push(definition);
    }
    return;
  }
  const group = getOwnDeferredGroup(definition);
  if (group !== undefined) {
    Reflect.deleteProperty(definition, DEFERRED_BODY_GROUP);
    (group.built ??= []).push(definition);
  }
};

export const EMPTY_LAZY_PARAMS: OperatorParam[] = [];

export interface TreeNameIndex {
  readonly slots: Int32Array;
  readonly uniqueCount: number;
  readonly hasNonIdentifierName: boolean;
  readonly hasBang: boolean;
  readonly cPrefixNames?: readonly string[];
  readonly moduleNodeNames?: readonly string[];
  readonly extraDefsDisjoint?: boolean;
}

export interface LazyDefinitionList {
  readonly stored: LazyStoredCode;
  readonly lazyBodies: LazyBodies;
  readonly treeCount: number;
  readonly map: Int32Array | undefined;
  readonly unitMap: Int32Array;
  readonly extraDefs: readonly Definition[];
  readonly extraPositions: readonly number[] | undefined;
  readonly extraUnits: readonly ModuleUnit[];
  readonly isAllSimpleOperators: boolean;
  readonly getNameAt: (index: number) => string;
  readonly getTreeNameAt: (tree: number) => string;
  readonly isLocalAt: (index: number) => boolean;
  readonly isZeroArityAt: (index: number) => boolean;
  readonly getArityAt?: (index: number) => number | undefined;
  readonly treeNameIndex?: TreeNameIndex;
}

const lazyDefinitionLists = new WeakMap<readonly Definition[], LazyDefinitionList>();

export const registerLazyDefinitionList = (
  definitions: readonly Definition[],
  meta: LazyDefinitionList,
): void => {
  lazyDefinitionLists.set(definitions, meta);
};

export const getLazyDefinitionList = (
  definitions: readonly Definition[],
): LazyDefinitionList | undefined => lazyDefinitionLists.get(definitions);

const parseArrayIndex = (prop: string | symbol, length: number): number => {
  if (typeof prop !== "string" || prop.length === 0) return -1;
  const c0 = prop.charCodeAt(0);
  if (c0 < 48 || c0 > 57) return -1;
  if (c0 === 48 && prop.length > 1) return -1;
  const index = Number(prop);
  return Number.isInteger(index) && index >= 0 && index < length ? index : -1;
};

export const createLazyArrayProxy = <T>(length: number, materialize: (index: number) => T): T[] => {
  // eslint-disable-next-line unicorn/no-new-array
  const raw = new Array<T>(length);
  const getItem = (index: number): T => {
    let value = raw[index];
    if (value === undefined && index < length) {
      value = materialize(index);
      raw[index] = value;
    }
    return value;
  };
  return new Proxy(raw, {
    get(target, prop, receiver) {
      if (prop === "length") return target.length;
      if (prop === Symbol.iterator) {
        return function* () {
          const len = target.length;
          for (let i = 0; i < len; i++) yield getItem(i);
        };
      }
      const index = parseArrayIndex(prop, target.length);
      if (index !== -1) return getItem(index);
      return Reflect.get(target, prop, receiver);
    },
    has(target, prop) {
      const index = parseArrayIndex(prop, target.length);
      if (index !== -1) return true;
      return Reflect.has(target, prop);
    },
    set(target, prop, value, receiver) {
      return Reflect.set(target, prop, value, receiver);
    },
    getOwnPropertyDescriptor(target, prop) {
      const index = parseArrayIndex(prop, target.length);
      if (index !== -1) {
        const value = getItem(index);
        return { value, writable: true, enumerable: true, configurable: true };
      }
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
    ownKeys(target) {
      const len = target.length;
      for (let i = 0; i < len; i++) {
        if (target[i] === undefined && i < length) target[i] = materialize(i);
      }
      return Reflect.ownKeys(target);
    },
  });
};

export const hashDefName = (name: string): number => {
  const len = name.length;
  let h = (2166136261 ^ len) | 0;
  if (len <= 16) {
    for (let i = 0; i < len; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  } else {
    for (let i = 0; i < 8; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
    for (let i = len - 8; i < len; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  }
  return h;
};

export const buildTreeNameIndex = (
  parts: readonly (string | number)[],
  names: Int32Array,
  texts: readonly string[],
): TreeNameIndex | undefined => {
  let treeCount = 0;
  for (let i = 0; i < parts.length; i++) {
    if (typeof parts[i] !== "string") treeCount++;
  }
  if (treeCount < 256) return undefined;
  let cap = 16;
  const needed = treeCount + (treeCount >>> 1) + 1;
  while (cap < needed) cap <<= 1;
  const mask = cap - 1;
  const slots = new Int32Array(cap);
  const treeNodes = new Int32Array(treeCount);
  let tree = 0;
  let uniqueCount = 0;
  let hasNonIdentifierName = false;
  let hasBang = false;
  const cPrefixNames: string[] = [];
  const moduleNodeNames: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (typeof part === "string") continue;
    const idx = tree++;
    treeNodes[idx] = part;
    const name = texts[names[part]];
    if (name.length === 0) {
      hasNonIdentifierName = true;
    } else {
      const first = name.charCodeAt(0);
      if (!((first >= 65 && first <= 90) || (first >= 97 && first <= 122) || first === 95)) {
        hasNonIdentifierName = true;
      }
      if (!hasBang && name.indexOf("!") !== -1) hasBang = true;
      if (first === 67 && (name.startsWith("Convert") || name.startsWith("Check"))) {
        cPrefixNames.push(name);
      } else if (first === 77 && name.startsWith("ModuleNode")) {
        moduleNodeNames.push(name);
      }
    }
    let slot = hashDefName(name) & mask;
    for (;;) {
      const entry = slots[slot];
      if (entry === 0) {
        slots[slot] = idx + 1;
        uniqueCount++;
        break;
      }
      if (texts[names[treeNodes[entry - 1]]] === name) {
        slots[slot] = idx + 1;
        break;
      }
      slot = (slot + 1) & mask;
    }
  }
  return { slots, uniqueCount, hasNonIdentifierName, hasBang, cPrefixNames, moduleNodeNames };
};

export const findStoredTreeByName = (stored: LazyStoredCode, name: string): number => {
  const index = stored.treeNameIndex;
  if (index === undefined) return -1;
  const slots = index.slots;
  const mask = slots.length - 1;
  const defNodes = stored.definitionNodes;
  const codeNames = stored.code.names;
  const codeTexts = stored.code.texts;
  let slot = hashDefName(name) & mask;
  for (;;) {
    const entry = slots[slot];
    if (entry === 0) return -1;
    const tree = entry - 1;
    if (codeTexts[codeNames[defNodes[tree]]] === name) return tree;
    slot = (slot + 1) & mask;
  }
};

export class LazyDefinitionNameTable {
  readonly definitions: readonly Definition[];
  readonly #slots: Int32Array;
  readonly #mask: number;
  readonly #getNameAt: ((index: number) => string) | undefined;
  readonly #getTreeNameAt: ((tree: number) => string) | undefined;
  readonly #getArityAt: ((index: number) => number | undefined) | undefined;
  readonly #extraByName: Map<string, number> | undefined;
  readonly #extraPositions: readonly number[] | undefined;
  readonly #extraDefsDisjoint: boolean;
  readonly uniqueCount: number;
  readonly hasLocal: boolean;
  readonly hasNonIdentifierName: boolean;
  readonly hasBang: boolean;

  constructor(definitions: readonly Definition[]) {
    this.definitions = definitions;
    const meta = getLazyDefinitionList(definitions);
    this.#getArityAt = meta?.getArityAt;
    const pre = meta?.treeNameIndex;
    if (
      meta !== undefined &&
      pre !== undefined &&
      (meta.map === undefined || meta.extraPositions !== undefined)
    ) {
      const slots = pre.slots;
      const mask = slots.length - 1;
      const getTreeNameAt = meta.getTreeNameAt;
      this.#slots = slots;
      this.#mask = mask;
      this.#getNameAt = undefined;
      this.#getTreeNameAt = getTreeNameAt;
      if (meta.map === undefined) {
        this.#extraByName = undefined;
        this.#extraPositions = undefined;
        this.#extraDefsDisjoint = false;
        this.uniqueCount = pre.uniqueCount;
        this.hasLocal = false;
        this.hasNonIdentifierName = pre.hasNonIdentifierName;
        this.hasBang = pre.hasBang;
        return;
      }
      const extraDefs = meta.extraDefs;
      const extraPositions = meta.extraPositions!;
      const extraByName = new Map<string, number>();
      const isDisjoint = pre.extraDefsDisjoint === true;
      let uniqueCount = pre.uniqueCount;
      let hasLocal = false;
      let hasNonIdentifierName = pre.hasNonIdentifierName;
      let hasBang = pre.hasBang;
      for (let i = 0; i < extraDefs.length; i++) {
        const def = extraDefs[i];
        const pos = extraPositions[i];
        if (def.isLocal) hasLocal = true;
        const name = def.name;
        if (name.length === 0) {
          hasNonIdentifierName = true;
        } else {
          const first = name.charCodeAt(0);
          if (!((first >= 65 && first <= 90) || (first >= 97 && first <= 122) || first === 95)) {
            hasNonIdentifierName = true;
          }
          if (!hasBang && name.indexOf("!") !== -1) hasBang = true;
        }
        if (!extraByName.has(name)) {
          if (isDisjoint) {
            uniqueCount++;
          } else {
            let foundInTree = false;
            let slot = hashDefName(name) & mask;
            for (;;) {
              const entry = slots[slot];
              if (entry === 0) break;
              if (getTreeNameAt(entry - 1) === name) {
                foundInTree = true;
                break;
              }
              slot = (slot + 1) & mask;
            }
            if (!foundInTree) uniqueCount++;
          }
        }
        extraByName.set(name, pos);
      }
      this.#extraByName = extraByName;
      this.#extraPositions = extraPositions;
      this.#extraDefsDisjoint = isDisjoint;
      this.uniqueCount = uniqueCount;
      this.hasLocal = hasLocal;
      this.hasNonIdentifierName = hasNonIdentifierName;
      this.hasBang = hasBang;
      return;
    }
    this.#getTreeNameAt = undefined;
    this.#extraByName = undefined;
    this.#extraPositions = undefined;
    this.#extraDefsDisjoint = false;
    const getNameAt = meta?.getNameAt;
    this.#getNameAt = getNameAt;
    const len = definitions.length;
    let cap = 16;
    const needed = len * 2;
    while (cap < needed) cap <<= 1;
    const mask = cap - 1;
    const slots = new Int32Array(cap);
    let uniqueCount = 0;
    let hasLocal = false;
    let hasNonIdentifierName = false;
    let hasBang = false;
    if (meta !== undefined && getNameAt !== undefined) {
      const isLocalAt = meta.isLocalAt;
      for (let index = 0; index < len; index++) {
        if (!hasLocal && isLocalAt(index)) hasLocal = true;
        const name = getNameAt(index);
        if (name.length === 0) {
          hasNonIdentifierName = true;
        } else {
          const first = name.charCodeAt(0);
          if (!((first >= 65 && first <= 90) || (first >= 97 && first <= 122) || first === 95)) {
            hasNonIdentifierName = true;
          }
          if (!hasBang && name.indexOf("!") !== -1) hasBang = true;
        }
        let slot = hashDefName(name) & mask;
        for (;;) {
          const entry = slots[slot];
          if (entry === 0) {
            slots[slot] = index + 1;
            uniqueCount++;
            break;
          }
          if (getNameAt(entry - 1) === name) {
            slots[slot] = index + 1;
            break;
          }
          slot = (slot + 1) & mask;
        }
      }
    } else {
      for (let index = 0; index < len; index++) {
        const def = definitions[index];
        if (def.isLocal) hasLocal = true;
        const name = def.name;
        if (name.length === 0) {
          hasNonIdentifierName = true;
        } else {
          const first = name.charCodeAt(0);
          if (!((first >= 65 && first <= 90) || (first >= 97 && first <= 122) || first === 95)) {
            hasNonIdentifierName = true;
          }
          if (!hasBang && name.indexOf("!") !== -1) hasBang = true;
        }
        let slot = hashDefName(name) & mask;
        for (;;) {
          const entry = slots[slot];
          if (entry === 0) {
            slots[slot] = index + 1;
            uniqueCount++;
            break;
          }
          if (definitions[entry - 1].name === name) {
            slots[slot] = index + 1;
            break;
          }
          slot = (slot + 1) & mask;
        }
      }
    }
    this.#slots = slots;
    this.#mask = mask;
    this.uniqueCount = uniqueCount;
    this.hasLocal = hasLocal;
    this.hasNonIdentifierName = hasNonIdentifierName;
    this.hasBang = hasBang;
  }

  getIndex(name: string): number {
    const slots = this.#slots;
    const mask = this.#mask;
    const getTreeNameAt = this.#getTreeNameAt;
    if (getTreeNameAt !== undefined) {
      const extraByName = this.#extraByName;
      if (this.#extraDefsDisjoint && extraByName !== undefined) {
        const extraIdx = extraByName.get(name);
        if (extraIdx !== undefined) return extraIdx;
      }
      let treeIdx = -1;
      let slot = hashDefName(name) & mask;
      for (;;) {
        const entry = slots[slot];
        if (entry === 0) break;
        if (getTreeNameAt(entry - 1) === name) {
          treeIdx = entry - 1;
          break;
        }
        slot = (slot + 1) & mask;
      }
      if (extraByName === undefined) return treeIdx;
      const extraIdx = this.#extraDefsDisjoint ? undefined : extraByName.get(name);
      if (treeIdx === -1) return extraIdx ?? -1;
      const extraPositions = this.#extraPositions!;
      let mergedPos = treeIdx;
      for (let i = 0; i < extraPositions.length && extraPositions[i] <= mergedPos; i++) {
        mergedPos++;
      }
      return extraIdx !== undefined && extraIdx > mergedPos ? extraIdx : mergedPos;
    }
    const getNameAt = this.#getNameAt;
    if (getNameAt !== undefined) {
      let slot = hashDefName(name) & mask;
      for (;;) {
        const entry = slots[slot];
        if (entry === 0) return -1;
        if (getNameAt(entry - 1) === name) return entry - 1;
        slot = (slot + 1) & mask;
      }
    }
    const defs = this.definitions;
    let slot = hashDefName(name) & mask;
    for (;;) {
      const entry = slots[slot];
      if (entry === 0) return -1;
      if (defs[entry - 1].name === name) return entry - 1;
      slot = (slot + 1) & mask;
    }
  }

  get(name: string): Definition | undefined {
    const index = this.getIndex(name);
    return index === -1 ? undefined : this.definitions[index];
  }

  getArity(name: string): number | undefined {
    const index = this.getIndex(name);
    if (index === -1) return undefined;
    const getArityAt = this.#getArityAt;
    if (getArityAt !== undefined) {
      const arity = getArityAt(index);
      if (arity !== undefined) return arity;
    }
    const def = this.definitions[index];
    return def.kind === "Operator" ? def.params.length : 0;
  }
}

const definitionNameTables = new WeakMap<readonly Definition[], LazyDefinitionNameTable>();

export const getDefinitionNameTable = (
  definitions: readonly Definition[],
): LazyDefinitionNameTable => {
  let table = definitionNameTables.get(definitions);
  if (table === undefined) {
    table = new LazyDefinitionNameTable(definitions);
    definitionNameTables.set(definitions, table);
  }
  return table;
};

class LazyOperatorDefinition implements OperatorDefinition {
  readonly kind = "Operator" as const;
  declare name: string;
  declare params: OperatorParam[];
  declare head: SourceRange | undefined;
  declare body: Expression;
  declare bodyRange: SourceRange | undefined;
  declare isLocal: boolean;
  declare isRecursive: boolean;
  declare location: SourceLocation;
  #bodies: LazyBodies;
  #tree: number;
  #body: Expression | undefined = undefined;
  #names = -1;

  static #bodyDescriptor: PropertyDescriptor = {
    get(this: LazyOperatorDefinition): Expression {
      if (this.#body !== undefined) return this.#body;
      const body = this.#bodies.build(this.#tree);
      this.#body = body;
      const accepted = this.#bodies.stored?.accepted ?? this.#bodies.accepted;
      if (accepted !== undefined) accepted.resolveDefinition(this);
      this.#bodies.onBuilt(this, this.#names);
      (this.#bodies.built ??= []).push(this);
      return body;
    },
    set(this: LazyOperatorDefinition, value: Expression) {
      this.#body = value;
    },
    enumerable: true,
    configurable: true,
  };

  constructor(
    name: string,
    params: OperatorParam[],
    head: SourceRange | undefined,
    bodyRange: SourceRange | undefined,
    isLocal: boolean,
    isRecursive: boolean,
    location: SourceLocation,
    lazyBodies: LazyBodies,
    tree: number,
  ) {
    this.name = name;
    this.params = params;
    this.head = head;
    Object.defineProperty(this, "body", LazyOperatorDefinition.#bodyDescriptor);
    this.bodyRange = bodyRange;
    this.isLocal = isLocal;
    this.isRecursive = isRecursive;
    this.location = location;
    this.#bodies = lazyBodies;
    this.#tree = tree;
  }

  static getLazyGroup(definition: Definition): LazyBodies | undefined {
    return definition instanceof LazyOperatorDefinition ? definition.#bodies : undefined;
  }

  static getLazyTree(definition: Definition, group: LazyBodies): number {
    return definition instanceof LazyOperatorDefinition && definition.#bodies === group
      ? definition.#tree
      : -1;
  }

  static getBuilt(definition: Definition): Expression | undefined {
    if (definition instanceof LazyOperatorDefinition) return definition.#body;
    if (getOwnDeferredGroup(definition) !== undefined) return undefined;
    return definition.body;
  }

  static getDeferredGroup(definition: Definition): DeferredBodyGroup | undefined {
    return definition instanceof LazyOperatorDefinition
      ? definition.#bodies
      : getOwnDeferredGroup(definition);
  }

  static deferNames(definition: Definition, start: number): boolean {
    if (!(definition instanceof LazyOperatorDefinition) || definition.#body !== undefined) {
      return false;
    }
    definition.#names = start;
    return true;
  }

  static getBodyModule(definition: Definition): string | undefined {
    if (definition instanceof LazyOperatorDefinition && definition.#body === undefined) {
      return definition.#bodies.moduleName ?? definition.bodyRange?.module;
    }
    if (getOwnDeferredGroup(definition) !== undefined) {
      return (
        ("bodyRange" in definition ? definition.bodyRange?.module : undefined) ??
        definition.location.range?.module
      );
    }
    return definition.body.location.range?.module;
  }

  static getLazyStored(
    definition: Definition,
  ): { readonly stored: LazyStoredCode; readonly tree: number } | undefined {
    if (!(definition instanceof LazyOperatorDefinition)) return undefined;
    return definition.#body === undefined && definition.#bodies.stored !== undefined
      ? { stored: definition.#bodies.stored, tree: definition.#tree }
      : undefined;
  }

  static getStored(
    definition: Definition,
  ): { readonly stored: LazyStoredCode; readonly tree: number } | undefined {
    if (!(definition instanceof LazyOperatorDefinition)) return undefined;
    return definition.#bodies.stored !== undefined
      ? { stored: definition.#bodies.stored, tree: definition.#tree }
      : undefined;
  }
}

export const createLazyShell = (
  shell: Omit<OperatorDefinition, "body">,
  lazyBodies: LazyBodies,
  tree: number,
): OperatorDefinition =>
  new LazyOperatorDefinition(
    shell.name,
    shell.params,
    shell.head,
    shell.bodyRange,
    shell.isLocal,
    shell.isRecursive,
    shell.location,
    lazyBodies,
    tree,
  );

export const createLazyStoredShell = (
  name: string,
  params: OperatorParam[],
  head: SourceRange,
  bodyRange: SourceRange,
  location: SourceLocation,
  lazyBodies: LazyBodies,
  tree: number,
): OperatorDefinition =>
  new LazyOperatorDefinition(
    name,
    params,
    head,
    bodyRange,
    false,
    false,
    location,
    lazyBodies,
    tree,
  );

export const getLazyBodiesGroup = (definition: Definition): LazyBodies | undefined =>
  LazyOperatorDefinition.getLazyGroup(definition);

export const getLazyBodiesTree = (definition: Definition, group: LazyBodies): number =>
  LazyOperatorDefinition.getLazyTree(definition, group);

export const getDeferredBodyCheck = (modules: readonly PreparedModule[]) => {
  const definitions = new Set<object>();
  for (const prepared of modules) {
    for (const definition of prepared.module.definitions) definitions.add(definition);
  }
  return (holder: object, key: string) => key === "body" && definitions.has(holder);
};

export const getBuiltBody = (definition: Definition) => LazyOperatorDefinition.getBuilt(definition);

export const getDeferredBodyGroup = (definition: Definition): DeferredBodyGroup | undefined =>
  LazyOperatorDefinition.getDeferredGroup(definition);

export const deferNames = (definition: Definition, start: number) =>
  LazyOperatorDefinition.deferNames(definition, start);

const pureConstantLazyDefinitions = new WeakSet<Definition>();

export const markPureConstantLazyDefinition = (definition: Definition): void => {
  pureConstantLazyDefinitions.add(definition);
};

export const isPureConstantLazyDefinition = (definition: Definition): boolean =>
  pureConstantLazyDefinitions.has(definition);

export const getBodyModule = (definition: Definition) =>
  LazyOperatorDefinition.getBodyModule(definition);

export const getLazyStoredBody = (
  definition: Definition,
): { readonly stored: LazyStoredCode; readonly tree: number } | undefined =>
  LazyOperatorDefinition.getLazyStored(definition);

export const getStoredBody = (
  definition: Definition,
): { readonly stored: LazyStoredCode; readonly tree: number } | undefined =>
  LazyOperatorDefinition.getStored(definition);
