import {
  isRecursiveConstruction,
  type Bound,
  type Definition,
  type Expression,
  type Module,
} from "./ast";
import { forEachChild } from "./instances";
import {
  addArgumentParam,
  type ArgumentParams,
  BOUNDED_CHOOSE_LEVELS,
  EXCEPT_LEVELS,
  EXISTS_LEVELS,
  FCN_CONSTRUCTOR_LEVELS,
  FORALL_LEVELS,
  getArgumentKey,
  getMaxLevel,
  getWeight,
  NO_REQUIRED_LEIBNIZ_ARGS,
  type OperatorLevels,
  PAIR_LEVELS,
  parseArgumentKey,
  putArgConstraint,
  SEQ_LEVELS,
  SET_OF_ALL_LEVELS,
  SUBSET_OF_LEVELS,
  TEMPORAL_LEVEL,
  TUPLE_LEVELS,
  UNBOUNDED_CHOOSE_LEVELS,
} from "./levels";
import { isDeserializer, isWideString, shareNumbers } from "./dependencies";
import { CORE_SYMBOLS, DEFINITION_RESOLUTION, LOCAL_RESOLUTION, type Symbols } from "./resolve";
import {
  deferNames,
  getDefinitionNameTable,
  getLazyBodiesGroup,
  getLazyDefinitionList,
  getLazyStoredBody,
  isPureConstantLazyDefinition,
  type AcceptedResolver,
  type LazyBodies,
  type LazyStoredCode,
} from "./lazy-body";
import { CODE_KINDS } from "./typescript/spec/code-store";

export interface PlainContext {
  imported: Symbols;
  getKey: (name: string) => string;
  getLevels: (name: string) => OperatorLevels | "declared" | undefined;
}

interface Local {
  name: string;
  data: PlainData;
}

interface PlainData {
  params: number;
  all: number;
  nonLeibniz: number;
  applied: number;
}

const NO_APPLIED = -1;

const EMPTY_DATA: PlainData = { params: 0, all: 0, nonLeibniz: 0, applied: NO_APPLIED };

const NO_ARGUMENTS: Expression[] = [];

const NO_RANGES: PlainData[] = [];

const NO_PARAMS: ReadonlySet<string> = new Set();

const NO_INDEXES: ReadonlySet<number> = new Set();

const NO_LEVELS: readonly number[] = [];

const toNames = (names: string[]) => (names.length === 0 ? NO_PARAMS : new Set(names));

const MAX_PARAMS = 30;

const PLAIN_KINDS = new Set(["Definition", "Builtin", "Constant"]);

const WHITESPACE = /\s/;
const QUALIFIED_BANG = /^[A-Za-z0-9_]+!/;

const hasFormal = (callee: OperatorLevels, name: string) => {
  for (let index = 0; index < callee.formals.length; index++) {
    if (callee.formals[index].name === name) return true;
  }
  return false;
};

interface PlainModule {
  levels: OperatorLevels[];
  isWide: boolean;
  hasQualifiedKey: boolean;
}

export interface PlainRecord {
  isPrefix: boolean;
  count: number;
  strings: string[];
  names: Int32Array;
  starts: Int32Array;
  levels: Int32Array;
  isWide: boolean;
  hasQualifiedKey: boolean;
}

export interface FastResolvedModule {
  isWide: boolean;
}

export const resolveAcceptedModule = (
  module: Module,
  imported: Symbols,
  getKey: (name: string) => string,
): FastResolvedModule | undefined => {
  if (
    module.instances.length > 0 ||
    module.theorems.length > 0 ||
    module.uses.length > 0 ||
    module.modules.length > 0
  ) {
    return undefined;
  }
  for (let index = 0; index < module.assumptions.length; index++) {
    if (module.assumptions[index].name !== undefined) return undefined;
  }
  const baseOwn = new Set<string>();
  for (let index = 0; index < module.constants.length; index++) {
    const name = module.constants[index].name;
    if (imported.has(name)) return undefined;
    baseOwn.add(name);
  }
  for (let index = 0; index < module.variables.length; index++) {
    if (imported.has(module.variables[index].name)) return undefined;
  }
  const lazyDefMeta = getLazyDefinitionList(module.definitions);
  const recursiveUnits = lazyDefMeta !== undefined ? lazyDefMeta.extraUnits : module.units;
  for (let index = 0; index < recursiveUnits.length; index++) {
    const unit = recursiveUnits[index];
    if (unit.kind === "Recursive") {
      for (let declIndex = 0; declIndex < unit.declarations.length; declIndex++) {
        baseOwn.add(unit.declarations[declIndex].name);
      }
    }
  }
  let fullOwn: Set<string> | undefined;
  const getFullOwn = (): Set<string> => {
    if (fullOwn !== undefined) return fullOwn;
    fullOwn = new Set(baseOwn);
    for (let index = 0; index < module.definitions.length; index++) {
      fullOwn.add(module.definitions[index].name);
    }
    return fullOwn;
  };
  let lazyOwnTextIds: Uint8Array | undefined;
  let lazyExtraOwn: Set<string> | undefined;
  let lazyTextIds: ReadonlyMap<string, number> | undefined;
  let lazyOwnBuilt = false;
  let pendingLazyStored: LazyStoredCode | undefined;
  const ensureLazyOwn = () => {
    if (lazyOwnBuilt) return;
    lazyOwnBuilt = true;
    const stored = pendingLazyStored;
    if (stored === undefined) return;
    const code = stored.code;
    const textCount = code.texts.length;
    const ownTextIds = new Uint8Array(textCount);
    const defNodes = stored.definitionNodes;
    const codeNames = code.names;
    for (let index = 0; index < defNodes.length; index++) {
      ownTextIds[codeNames[defNodes[index]]] = 1;
    }
    const extraOwn = new Set<string>(baseOwn);
    if (lazyDefMeta !== undefined && lazyDefMeta.stored === stored) {
      const extraDefs = lazyDefMeta.extraDefs;
      for (let index = 0; index < extraDefs.length; index++) {
        extraOwn.add(extraDefs[index].name);
      }
    } else {
      const storedDefs = stored.definitions;
      if (storedDefs.length !== module.definitions.length) {
        let storedIndex = 0;
        for (let index = 0; index < module.definitions.length; index++) {
          const def = module.definitions[index];
          if (storedIndex < storedDefs.length && storedDefs[storedIndex] === def) {
            storedIndex++;
          } else {
            extraOwn.add(def.name);
          }
        }
      }
    }
    const hasTextIds = code.textIds !== undefined && code.textIds.size > 0;
    if (hasTextIds && extraOwn.size > 0) {
      for (const name of extraOwn) {
        const id = code.textIds?.get(name);
        if (id !== undefined && id < textCount) {
          ownTextIds[id] = 1;
          extraOwn.delete(name);
        }
      }
    }
    lazyOwnTextIds = ownTextIds;
    lazyExtraOwn = extraOwn;
    lazyTextIds = hasTextIds ? code.textIds : undefined;
  };
  const isOwnName = (name: string): boolean => {
    if (lazyDefMeta !== undefined) {
      return baseOwn.has(name) || getDefinitionNameTable(module.definitions).getIndex(name) !== -1;
    }
    if (fullOwn !== undefined) return fullOwn.has(name);
    if (pendingLazyStored !== undefined && !lazyOwnBuilt) ensureLazyOwn();
    if (lazyOwnTextIds !== undefined) {
      if (lazyExtraOwn !== undefined && lazyExtraOwn.has(name)) return true;
      const id = lazyTextIds?.get(name);
      if (id !== undefined && id < lazyOwnTextIds.length && lazyOwnTextIds[id] === 1) return true;
      return getFullOwn().has(name);
    }
    return getFullOwn().has(name);
  };
  const localNames: string[] = [];
  const localKinds: number[] = [];
  const renameExpressions: (Expression & { kind: "Identifier" | "Apply" | "OperatorReference" })[] =
    [];
  const renameKeys: string[] = [];
  const localExpressions: (Expression & { kind: "Identifier" | "Apply" })[] = [];
  const localResolutions: number[] = [];
  let isWide = false;

  const pushPattern = (pattern: Bound["pattern"]) => {
    if (pattern.kind === "Name") {
      localNames.push(pattern.name);
      localKinds.push(0);
    } else {
      const patternNames = pattern.names;
      for (let index = 0; index < patternNames.length; index++) {
        localNames.push(patternNames[index]);
        localKinds.push(0);
      }
    }
  };

  const resolveName = (
    expression: Expression & { kind: "Identifier" | "Apply" | "OperatorReference" },
    name: string,
  ): boolean => {
    for (let index = localNames.length - 1; index >= 0; index--) {
      if (localNames[index] === name) {
        if (expression.kind !== "OperatorReference") {
          localExpressions.push(expression);
          localResolutions.push(localKinds[index]);
        }
        return true;
      }
    }
    if (name.includes("!")) return false;
    const key = isOwnName(name) ? getKey(name) : imported.get(name)?.key;
    if (key !== undefined && key !== name) {
      if (key.includes("!")) return false;
      renameExpressions.push(expression);
      renameKeys.push(key);
    }
    return true;
  };

  const walkList = (expressions: Expression[]): boolean => {
    for (let index = 0; index < expressions.length; index++) {
      if (!walk(expressions[index])) return false;
    }
    return true;
  };

  const walkBounds = (bounds: Bound[], body: Expression): boolean => {
    for (let index = 0; index < bounds.length; index++) {
      if (!walk(bounds[index].set)) return false;
    }
    const depth = localNames.length;
    for (let index = 0; index < bounds.length; index++) {
      pushPattern(bounds[index].pattern);
    }
    const isOk = walk(body);
    localNames.length = depth;
    localKinds.length = depth;
    return isOk;
  };

  const walk = (expression: Expression): boolean => {
    switch (expression.kind) {
      case "Number":
      case "Decimal":
      case "ExceptAt":
        return true;
      case "String":
        if (isWideString(expression.value)) isWide = true;
        return true;
      case "Identifier":
        return resolveName(expression, expression.name);
      case "Apply":
        if (isDeserializer(expression.operator)) isWide = true;
        if (!resolveName(expression, expression.operator)) return false;
        return walkList(expression.args);
      case "OperatorReference":
        return resolveName(expression, expression.operator);
      case "And":
      case "Or":
        return walkList(expression.operands);
      case "Prime":
      case "Unchanged":
      case "Enabled":
      case "Always":
      case "Eventually":
        return walk(expression.expression);
      case "If":
        return (
          walk(expression.condition) && walk(expression.consequent) && walk(expression.alternative)
        );
      case "Case": {
        const arms = expression.arms;
        for (let index = 0; index < arms.length; index++) {
          if (!walk(arms[index].condition) || !walk(arms[index].body)) return false;
        }
        return expression.other === undefined || walk(expression.other);
      }
      case "Let": {
        if (expression.recursive !== undefined || expression.instances !== undefined) return false;
        const depth = localNames.length;
        const innerDefs = expression.definitions;
        for (let index = 0; index < innerDefs.length; index++) {
          const inner = innerDefs[index];
          if (inner.kind !== "Operator" || inner.isRecursive) {
            localNames.length = depth;
            localKinds.length = depth;
            return false;
          }
          const innerDepth = localNames.length;
          for (let paramIndex = 0; paramIndex < inner.params.length; paramIndex++) {
            localNames.push(inner.params[paramIndex].name);
            localKinds.push(0);
          }
          const isInnerOk = walk(inner.body);
          localNames.length = innerDepth;
          localKinds.length = innerDepth;
          if (!isInnerOk) {
            localNames.length = depth;
            localKinds.length = depth;
            return false;
          }
          localNames.push(inner.name);
          localKinds.push(1);
        }
        const isBodyOk = walk(expression.body);
        localNames.length = depth;
        localKinds.length = depth;
        return isBodyOk;
      }
      case "Lambda": {
        const depth = localNames.length;
        for (let index = 0; index < expression.params.length; index++) {
          localNames.push(expression.params[index]);
          localKinds.push(0);
        }
        const isOk = walk(expression.body);
        localNames.length = depth;
        localKinds.length = depth;
        return isOk;
      }
      case "Forall":
      case "Exists":
        return walkBounds(expression.bounds, expression.body);
      case "UnboundedQuantifier": {
        const depth = localNames.length;
        for (let index = 0; index < expression.names.length; index++) {
          localNames.push(expression.names[index]);
          localKinds.push(0);
        }
        const isOk = walk(expression.body);
        localNames.length = depth;
        localKinds.length = depth;
        return isOk;
      }
      case "Choose": {
        if (expression.set !== undefined && !walk(expression.set)) return false;
        const depth = localNames.length;
        pushPattern(expression.pattern);
        const isOk = walk(expression.body);
        localNames.length = depth;
        localKinds.length = depth;
        return isOk;
      }
      case "SetEnumeration":
      case "Tuple":
        return walkList(expression.elements);
      case "SetFilter":
        return walkBounds([expression.bound], expression.predicate);
      case "SetMap":
        return walkBounds(expression.bounds, expression.expression);
      case "FunctionConstruction":
        if (isRecursiveConstruction(expression)) return false;
        return walkBounds(expression.bounds, expression.body);
      case "FunctionSet":
        return walk(expression.domain) && walk(expression.range);
      case "Record":
      case "RecordSet": {
        const fields = expression.fields;
        for (let index = 0; index < fields.length; index++) {
          if (!walk(fields[index].value)) return false;
        }
        return true;
      }
      case "Except": {
        if (!walk(expression.function)) return false;
        const updates = expression.updates;
        for (let index = 0; index < updates.length; index++) {
          const update = updates[index];
          const path = update.path;
          for (let stepIndex = 0; stepIndex < path.length; stepIndex++) {
            const step = path[stepIndex];
            if (step.kind === "Index" && !walkList(step.args)) return false;
          }
          if (!walk(update.value)) return false;
        }
        return true;
      }
      case "FunctionApplication":
        return walk(expression.function) && walkList(expression.args);
      case "Bracket":
        return walkList(expression.args);
      case "FieldAccess":
        return walk(expression.record);
      case "Product":
        return walkList(expression.factors);
      case "BoxAction":
      case "AngleAction":
        return walk(expression.action) && walk(expression.subscript);
      case "WeakFairness":
      case "StrongFairness":
        return (
          walk(expression.subscript) &&
          walk(expression.action) &&
          (expression.enabled === undefined || walk(expression.enabled))
        );
      default:
        return false;
    }
  };

  let lazyStored: LazyStoredCode | undefined;
  let isLazySupported = true;
  const checkLazyStored = (stored: LazyStoredCode): boolean => {
    pendingLazyStored = stored;
    const keySuffix = getKey("");
    const hasKeySuffixBang = keySuffix.includes("!");
    let hasImportedBang = false;
    const hasQualifiedKeyFn = Reflect.get(imported, "hasQualifiedKey");
    if (typeof hasQualifiedKeyFn === "function") {
      hasImportedBang = Reflect.apply(hasQualifiedKeyFn, imported, []) === true;
    } else {
      for (const symbol of imported.values()) {
        if (symbol.key.includes("!")) {
          hasImportedBang = true;
          break;
        }
      }
    }
    const isSimpleKey = !hasKeySuffixBang && !hasImportedBang;
    const prechecked =
      stored.simpleCheckFlags !== undefined && stored.simpleCheckFlags !== 0
        ? stored.simpleCheckFlags
        : stored.code.simpleCheckFlags;
    if (isSimpleKey && prechecked !== undefined && prechecked !== 0) {
      if (prechecked === 3) return false;
      if (prechecked === 2) isWide = true;
      return true;
    }
    const code = stored.code;
    const texts = code.texts;
    const textCount = texts.length;
    if (!isSimpleKey) ensureLazyOwn();
    const ownTextIds = lazyOwnTextIds;
    const extraOwn = lazyExtraOwn;
    let hasAnyBang = false;
    let hasAnyWide = false;
    let hasAnyDeserializer = false;
    let textHasBang: Uint8Array | undefined;
    let textIsWide: Uint8Array | undefined;
    let textIsDeserializer: Uint8Array | undefined;
    for (let index = 0; index < textCount; index++) {
      const text = texts[index];
      const len = text.length;
      const bang = text.indexOf("!");
      if (bang > 0 && bang + 1 < len && QUALIFIED_BANG.test(text) && !WHITESPACE.test(text)) {
        hasAnyBang = true;
        textHasBang ??= new Uint8Array(textCount);
        textHasBang[index] = 1;
      } else if (!isSimpleKey) {
        const isOwn =
          (ownTextIds !== undefined && ownTextIds[index] === 1) ||
          (extraOwn !== undefined && extraOwn.size > 0 && extraOwn.has(text));
        const key = isOwn ? getKey(text) : imported.get(text)?.key;
        if (key !== undefined && key.includes("!")) {
          hasAnyBang = true;
          textHasBang ??= new Uint8Array(textCount);
          textHasBang[index] = 1;
        }
      }
      if (isWideString(text)) {
        hasAnyWide = true;
        textIsWide ??= new Uint8Array(textCount);
        textIsWide[index] = 1;
      }
      if ((len === 15 || len === 17) && isDeserializer(text)) {
        hasAnyDeserializer = true;
        textIsDeserializer ??= new Uint8Array(textCount);
        textIsDeserializer[index] = 1;
      }
    }
    if (!hasAnyBang && !hasAnyWide && !hasAnyDeserializer) return true;
    const kinds = code.kinds;
    const names = code.names;
    const size = code.size;
    if (textHasBang === undefined) {
      for (let node = 0; node < size; node++) {
        const kind = kinds[node];
        if (kind === CODE_KINDS.String) {
          if (textIsWide !== undefined && textIsWide[names[node]] === 1) {
            isWide = true;
            break;
          }
        } else if (kind === CODE_KINDS.Apply) {
          if (textIsDeserializer !== undefined && textIsDeserializer[names[node]] === 1) {
            isWide = true;
            break;
          }
        }
      }
      return true;
    }
    for (let node = 0; node < size; node++) {
      const kind = kinds[node];
      if (kind === CODE_KINDS.Apply) {
        const nameId = names[node];
        if (textHasBang[nameId] === 1) return false;
        if (textIsDeserializer !== undefined && textIsDeserializer[nameId] === 1) {
          isWide = true;
        }
      } else if (kind === CODE_KINDS.Identifier) {
        if (textHasBang[names[node]] === 1) return false;
      } else if (kind === CODE_KINDS.String) {
        if (textIsWide !== undefined && textIsWide[names[node]] === 1) {
          isWide = true;
        }
      }
    }
    return true;
  };

  if (lazyDefMeta !== undefined) {
    lazyStored = lazyDefMeta.stored;
    isLazySupported = checkLazyStored(lazyStored);
  }
  let pureLazyGroups: Set<LazyBodies> | undefined;
  const defsToWalk =
    lazyDefMeta !== undefined && isLazySupported ? lazyDefMeta.extraDefs : module.definitions;
  for (let index = 0; index < defsToWalk.length; index++) {
    const definition = defsToWalk[index];
    if (definition.kind !== "Operator") return undefined;
    if (isPureConstantLazyDefinition(definition)) {
      const group = getLazyBodiesGroup(definition);
      if (group !== undefined) {
        (pureLazyGroups ??= new Set()).add(group);
        continue;
      }
    }
    if (lazyDefMeta === undefined) {
      const lazy = getLazyStoredBody(definition);
      if (lazy !== undefined) {
        if (lazyStored === undefined) {
          lazyStored = lazy.stored;
          isLazySupported = checkLazyStored(lazyStored);
        }
        if (isLazySupported && lazy.stored === lazyStored) continue;
      }
    }
    localNames.length = 0;
    localKinds.length = 0;
    for (let paramIndex = 0; paramIndex < definition.params.length; paramIndex++) {
      localNames.push(definition.params[paramIndex].name);
      localKinds.push(0);
    }
    if (!walk(definition.body)) return undefined;
  }
  for (let index = 0; index < module.assumptions.length; index++) {
    localNames.length = 0;
    localKinds.length = 0;
    if (!walk(module.assumptions[index].expression)) return undefined;
  }

  for (let index = 0; index < localExpressions.length; index++) {
    localExpressions[index].resolution =
      localResolutions[index] === 1 ? DEFINITION_RESOLUTION : LOCAL_RESOLUTION;
  }
  for (let index = 0; index < renameExpressions.length; index++) {
    const expression = renameExpressions[index];
    const key = renameKeys[index];
    if (expression.kind === "Identifier") expression.name = key;
    else expression.operator = key;
  }
  if ((lazyStored !== undefined && isLazySupported) || pureLazyGroups !== undefined) {
    const snapshotFn = Reflect.get(imported, "snapshot");
    const importedSnapshot: ReadonlyMap<string, { readonly key: string }> =
      typeof snapshotFn === "function"
        ? (Reflect.apply(snapshotFn, imported, []) as ReadonlyMap<string, { readonly key: string }>)
        : new Map(imported);
    const resolveDefinition: AcceptedResolver["resolveDefinition"] = (definition) => {
      const defLocalNames: string[] = [];
      const defLocalKinds: number[] = [];
      const pushDefPattern = (pattern: Bound["pattern"]) => {
        if (pattern.kind === "Name") {
          defLocalNames.push(pattern.name);
          defLocalKinds.push(0);
        } else {
          for (let index = 0; index < pattern.names.length; index++) {
            defLocalNames.push(pattern.names[index]);
            defLocalKinds.push(0);
          }
        }
      };
      const resolveDefName = (
        expression: Expression & { kind: "Identifier" | "Apply" | "OperatorReference" },
        name: string,
      ) => {
        for (let index = defLocalNames.length - 1; index >= 0; index--) {
          if (defLocalNames[index] === name) {
            if (expression.kind !== "OperatorReference") {
              expression.resolution =
                defLocalKinds[index] === 1 ? DEFINITION_RESOLUTION : LOCAL_RESOLUTION;
            }
            return;
          }
        }
        const key = isOwnName(name) ? getKey(name) : importedSnapshot.get(name)?.key;
        if (key !== undefined && key !== name) {
          if (expression.kind === "Identifier") expression.name = key;
          else expression.operator = key;
        }
      };
      const walkDef = (expression: Expression): void => {
        switch (expression.kind) {
          case "Number":
          case "String":
          case "Decimal":
          case "ExceptAt":
            return;
          case "Identifier":
            resolveDefName(expression, expression.name);
            return;
          case "Apply":
            resolveDefName(expression, expression.operator);
            for (let index = 0; index < expression.args.length; index++) {
              walkDef(expression.args[index]);
            }
            return;
          case "OperatorReference":
            resolveDefName(expression, expression.operator);
            return;
          case "If":
            walkDef(expression.condition);
            walkDef(expression.consequent);
            walkDef(expression.alternative);
            return;
          case "Case":
            for (let index = 0; index < expression.arms.length; index++) {
              walkDef(expression.arms[index].condition);
              walkDef(expression.arms[index].body);
            }
            if (expression.other !== undefined) walkDef(expression.other);
            return;
          case "Let": {
            const depth = defLocalNames.length;
            const innerDefs = expression.definitions;
            for (let index = 0; index < innerDefs.length; index++) {
              const inner = innerDefs[index];
              if (inner.kind === "Operator") {
                const innerDepth = defLocalNames.length;
                for (let paramIndex = 0; paramIndex < inner.params.length; paramIndex++) {
                  defLocalNames.push(inner.params[paramIndex].name);
                  defLocalKinds.push(0);
                }
                walkDef(inner.body);
                defLocalNames.length = innerDepth;
                defLocalKinds.length = innerDepth;
                defLocalNames.push(inner.name);
                defLocalKinds.push(1);
              }
            }
            walkDef(expression.body);
            defLocalNames.length = depth;
            defLocalKinds.length = depth;
            return;
          }
          case "Exists":
          case "FunctionConstruction": {
            const bounds = expression.bounds;
            for (let index = 0; index < bounds.length; index++) walkDef(bounds[index].set);
            const depth = defLocalNames.length;
            for (let index = 0; index < bounds.length; index++)
              pushDefPattern(bounds[index].pattern);
            walkDef(expression.body);
            defLocalNames.length = depth;
            defLocalKinds.length = depth;
            return;
          }
          case "Tuple":
          case "SetEnumeration":
            for (let index = 0; index < expression.elements.length; index++) {
              walkDef(expression.elements[index]);
            }
            return;
          case "Record":
          case "RecordSet":
            for (let index = 0; index < expression.fields.length; index++) {
              walkDef(expression.fields[index].value);
            }
            return;
          case "Except":
            walkDef(expression.function);
            for (let index = 0; index < expression.updates.length; index++) {
              const update = expression.updates[index];
              for (let stepIndex = 0; stepIndex < update.path.length; stepIndex++) {
                const step = update.path[stepIndex];
                if (step.kind === "Index") {
                  for (let argIndex = 0; argIndex < step.args.length; argIndex++) {
                    walkDef(step.args[argIndex]);
                  }
                }
              }
              walkDef(update.value);
            }
            return;
          case "FunctionApplication":
            walkDef(expression.function);
            for (let index = 0; index < expression.args.length; index++) {
              walkDef(expression.args[index]);
            }
            return;
          case "FieldAccess":
            walkDef(expression.record);
            return;
        }
      };
      for (let paramIndex = 0; paramIndex < definition.params.length; paramIndex++) {
        defLocalNames.push(definition.params[paramIndex].name);
        defLocalKinds.push(0);
      }
      walkDef(definition.body);
    };
    const acceptedResolver: AcceptedResolver = {
      own: { has: isOwnName },
      get ownTextIds() {
        ensureLazyOwn();
        return lazyOwnTextIds;
      },
      get extraOwn() {
        ensureLazyOwn();
        return lazyExtraOwn;
      },
      imported: importedSnapshot,
      getKey,
      resolveDefinition,
    };
    if (lazyStored !== undefined && isLazySupported) lazyStored.accepted = acceptedResolver;
    if (pureLazyGroups !== undefined) {
      for (const group of pureLazyGroups) group.accepted = acceptedResolver;
    }
  }
  return { isWide };
};

export const checkPlainModule = (
  module: Module,
  context: PlainContext,
  isPrefix = false,
): PlainModule | undefined => {
  if (
    module.constants.length > 0 ||
    module.variables.length > 0 ||
    module.instances.length > 0 ||
    module.assumptions.length > 0 ||
    module.theorems.length > 0 ||
    module.uses.length > 0 ||
    module.modules.length > 0 ||
    module.units.some((unit) => unit.kind !== "Definition")
  ) {
    return undefined;
  }
  const bits = new Map<string, number>();
  const names: string[] = [];
  const getBit = (name: string) => {
    const found = bits.get(name);
    const bit = found ?? bits.size;
    if (found === undefined) {
      names[bit] = name;
      bits.set(name, bit);
    }
    return bit < MAX_PARAMS ? bit : undefined;
  };
  const own = new Map<string, OperatorLevels>();
  let isWide = false;
  const levels: OperatorLevels[] = [];
  const referenceExpressions: (Expression & { kind: "Identifier" | "Apply" })[] = [];
  const referenceKeys: string[] = [];
  const locals: Local[] = [];
  const maxima = new Uint8Array(MAX_PARAMS);
  let constrained = 0;
  let argConstraints = new Map<string, number>();
  let argParams: ArgumentParams = new Map();
  const isNameFree = (name: string) => {
    if (own.has(name) || context.imported.has(name)) return false;
    for (let index = 0; index < locals.length; index++) {
      if (locals[index].name === name) return false;
    }
    return true;
  };
  // Binds a name, or fails where it's bound already, as SANY reports.
  const bind = (name: string, data: PlainData) => {
    if (!isNameFree(name)) return false;
    locals.push({ name, data });
    return true;
  };
  const constrain = (params: number, maximum: number) => {
    constrained |= params;
    for (let rest = params; rest !== 0; rest &= rest - 1) {
      const bit = 31 - Math.clz32(rest & -rest);
      maxima[bit] = Math.min(maxima[bit], maximum);
    }
  };
  const getBits = (items: ReadonlySet<string>) => {
    if (items.size === 0) return 0;
    let found = 0;
    for (const item of items) {
      const bit = getBit(item);
      if (bit === undefined) return undefined;
      found |= 1 << bit;
    }
    return found;
  };
  const getCalleeParams = (callee: OperatorLevels) => {
    const params = getBits(callee.params);
    if (params === undefined) return undefined;
    if (callee.constraints.size === 0) return params;
    for (const [name, level] of callee.constraints) {
      const bit = getBit(name);
      if (bit === undefined) return undefined;
      constrained |= 1 << bit;
      maxima[bit] = Math.min(maxima[bit], level);
    }
    return params;
  };
  const isPlainCallee = (callee: OperatorLevels) =>
    callee.level === 0 &&
    callee.isCorrect &&
    callee.formals.every((formal) => formal.arity === 0) &&
    callee.nonLeibniz.size === 0 &&
    callee.requiredLeibnizArgs.size === 0 &&
    callee.conditions.size === 0;
  const addArgumentLevels = (callee: OperatorLevels, operands: PlainData[]) => {
    for (const [key, value] of callee.argConstraints) putArgConstraint(argConstraints, key, value);
    for (const [key, parameter] of callee.argParams) {
      const index = callee.formals.findIndex((formal) => formal.name === parameter.param);
      if (index === -1) {
        if (!argParams.has(key)) argParams.set(key, parameter);
        continue;
      }
      putArgConstraint(argConstraints, getArgumentKey(parameter.operator, parameter.index), 0);
      for (let rest = operands[index].params; rest !== 0; rest &= rest - 1) {
        const bit = 31 - Math.clz32(rest & -rest);
        addArgumentParam(argParams, parameter.operator, parameter.index, names[bit]);
      }
    }
  };
  const resolveGlobal = (
    name: string,
    arity: number,
  ): OperatorLevels | { bit: number } | undefined => {
    const ownLevels = own.get(name);
    if (ownLevels) return ownLevels.formals.length === arity ? ownLevels : undefined;
    const symbol = context.imported.get(name);
    if (
      symbol === undefined ||
      symbol.arity !== arity ||
      name.includes("!") ||
      !PLAIN_KINDS.has(symbol.kind)
    ) {
      return undefined;
    }
    const resolved = context.getLevels(name);
    if (resolved === undefined) return undefined;
    if (resolved !== "declared") return isPlainCallee(resolved) ? resolved : undefined;
    if (arity > 0) return undefined;
    const bit = getBit(symbol.key);
    return bit === undefined ? undefined : { bit };
  };
  const apply = (
    callee: OperatorLevels,
    operands: PlainData[],
    ranges: PlainData[],
  ): PlainData | undefined => {
    let params = 0;
    let allParams = 0;
    let nonLeibnizParams = 0;
    let applied = 0;
    let isApplied = false;
    const isSimpleCallee =
      callee.params.size === 0 &&
      callee.constraints.size === 0 &&
      callee.allParams.size === 0 &&
      callee.nonLeibnizParams.size === 0 &&
      callee.appliedParams === undefined;
    if (!isSimpleCallee) {
      const calleeParams = getCalleeParams(callee);
      const all = getBits(callee.allParams);
      const nonLeibniz = getBits(callee.nonLeibnizParams);
      let calleeApplied = 0;
      if (callee.appliedParams !== undefined && callee.appliedParams.size > 0) {
        for (const param of callee.appliedParams) {
          if (hasFormal(callee, param)) continue;
          const bit = getBit(param);
          if (bit === undefined) return undefined;
          calleeApplied |= 1 << bit;
        }
      }
      if (calleeParams === undefined || all === undefined || nonLeibniz === undefined) {
        return undefined;
      }
      params = calleeParams;
      allParams = all;
      nonLeibnizParams = nonLeibniz;
      applied = callee.appliedParams === undefined ? calleeParams : calleeApplied;
      isApplied = callee.appliedParams !== undefined;
    }
    for (let index = 0; index < operands.length; index++) {
      const operand = operands[index];
      if (operand === EMPTY_DATA) continue;
      if (getWeight(callee, index) === 1) params |= operand.params;
      if (operand.params !== 0) constrain(operand.params, getMaxLevel(callee, index));
      allParams |= operand.all;
      nonLeibnizParams |= operand.nonLeibniz;
      const formal = callee.formals[index];
      const isAppliedAt =
        formal === undefined || callee.appliedParams === undefined
          ? getWeight(callee, index) === 1
          : callee.appliedParams.has(formal.name);
      if (!isAppliedAt) continue;
      applied |= operand.applied === NO_APPLIED ? operand.params : operand.applied;
      if (operand.applied !== NO_APPLIED) isApplied = true;
    }
    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index];
      if (range === EMPTY_DATA) continue;
      params |= range.params;
      allParams |= range.all;
      nonLeibnizParams |= range.nonLeibniz;
      applied |= range.applied === NO_APPLIED ? range.params : range.applied;
      if (range.applied !== NO_APPLIED) isApplied = true;
    }
    if (callee.argConstraints.size > 0 || callee.argParams.size > 0) {
      addArgumentLevels(callee, operands);
    }
    return params === 0 && allParams === 0 && nonLeibnizParams === 0 && !isApplied
      ? EMPTY_DATA
      : {
          params,
          all: allParams,
          nonLeibniz: nonLeibnizParams,
          applied: isApplied ? applied : NO_APPLIED,
        };
  };
  const walkEach = (expressions: Expression[], isInExcept: boolean) => {
    const operands: PlainData[] = [];
    for (let index = 0; index < expressions.length; index++) {
      const operand = walk(expressions[index], isInExcept);
      if (operand === undefined) return undefined;
      operands.push(operand);
    }
    return operands;
  };
  const walkAll = (expressions: Expression[], callee: OperatorLevels, isInExcept: boolean) => {
    if (expressions.length === 0) return apply(callee, NO_RANGES, NO_RANGES);
    const operands = walkEach(expressions, isInExcept);
    return operands && apply(callee, operands, NO_RANGES);
  };
  const walkSimpleList = (
    expressions: Expression[],
    maxLevel: number,
    isInExcept: boolean,
  ): PlainData | undefined => {
    let params = 0;
    let allParams = 0;
    let nonLeibnizParams = 0;
    let applied = 0;
    let isApplied = false;
    for (let index = 0; index < expressions.length; index++) {
      const operand = walk(expressions[index], isInExcept);
      if (operand === undefined) return undefined;
      if (operand === EMPTY_DATA) continue;
      const operandParams = operand.params;
      if (operandParams !== 0) {
        params |= operandParams;
        constrain(operandParams, maxLevel);
      }
      allParams |= operand.all;
      nonLeibnizParams |= operand.nonLeibniz;
      if (operand.applied !== NO_APPLIED) {
        applied |= operand.applied;
        isApplied = true;
      } else {
        applied |= operandParams;
      }
    }
    return params === 0 && allParams === 0 && nonLeibnizParams === 0 && !isApplied
      ? EMPTY_DATA
      : {
          params,
          all: allParams,
          nonLeibniz: nonLeibnizParams,
          applied: isApplied ? applied : NO_APPLIED,
        };
  };
  const mergePair = (first: PlainData, second: PlainData, maxLevel: number): PlainData => {
    if (first === EMPTY_DATA && second === EMPTY_DATA) return EMPTY_DATA;
    let params = 0;
    let allParams = 0;
    let nonLeibnizParams = 0;
    let applied = 0;
    let isApplied = false;
    if (first !== EMPTY_DATA) {
      if (first.params !== 0) {
        params |= first.params;
        constrain(first.params, maxLevel);
      }
      allParams |= first.all;
      nonLeibnizParams |= first.nonLeibniz;
      if (first.applied !== NO_APPLIED) {
        applied |= first.applied;
        isApplied = true;
      } else {
        applied |= first.params;
      }
    }
    if (second !== EMPTY_DATA) {
      if (second.params !== 0) {
        params |= second.params;
        constrain(second.params, maxLevel);
      }
      allParams |= second.all;
      nonLeibnizParams |= second.nonLeibniz;
      if (second.applied !== NO_APPLIED) {
        applied |= second.applied;
        isApplied = true;
      } else {
        applied |= second.params;
      }
    }
    return params === 0 && allParams === 0 && nonLeibnizParams === 0 && !isApplied
      ? EMPTY_DATA
      : {
          params,
          all: allParams,
          nonLeibniz: nonLeibnizParams,
          applied: isApplied ? applied : NO_APPLIED,
        };
  };
  const walkBound = (
    callee: OperatorLevels,
    expressions: Expression[],
    sets: Expression[],
    innerNames: (string | undefined)[],
    isInExcept: boolean,
  ) => {
    const ranges = walkEach(sets, isInExcept);
    if (ranges === undefined) return undefined;
    const depth = locals.length;
    const isBound = innerNames.every((name) => name !== undefined && bind(name, EMPTY_DATA));
    const operands = isBound ? walkEach(expressions, isInExcept) : undefined;
    locals.length = depth;
    return operands && apply(callee, operands, ranges);
  };
  const getNames = (bounds: Bound[]) =>
    bounds.map((bound) => (bound.pattern.kind === "Name" ? bound.pattern.name : undefined));
  let exceptAt = EMPTY_DATA;
  const walk = (expression: Expression, isInExcept: boolean): PlainData | undefined => {
    switch (expression.kind) {
      case "Number":
        return EMPTY_DATA;
      case "String":
        if (isWideString(expression.value)) isWide = true;
        return EMPTY_DATA;
      case "ExceptAt":
        return isInExcept ? exceptAt : undefined;
      case "Identifier":
      case "Apply": {
        const name = expression.kind === "Identifier" ? expression.name : expression.operator;
        if (expression.kind === "Apply" && isDeserializer(name)) isWide = true;
        const args = expression.kind === "Identifier" ? NO_ARGUMENTS : expression.args;
        for (let index = locals.length - 1; index >= 0; index--) {
          if (locals[index].name !== name) continue;
          if (args.length > 0) return undefined;
          expression.resolution = LOCAL_RESOLUTION;
          return locals[index].data;
        }
        const resolved = resolveGlobal(name, args.length);
        if (resolved === undefined) return undefined;
        referenceExpressions.push(expression);
        referenceKeys.push(
          own.has(name) ? context.getKey(name) : (context.imported.get(name)?.key ?? name),
        );
        if (!("bit" in resolved)) return walkAll(args, resolved, isInExcept);
        const bit = 1 << resolved.bit;
        return { params: bit, all: bit, nonLeibniz: 0, applied: NO_APPLIED };
      }
      case "And":
      case "Or":
        return walkSimpleList(expression.operands, 3, isInExcept);
      case "If": {
        const condition = walk(expression.condition, isInExcept);
        if (condition === undefined) return undefined;
        const consequent = walk(expression.consequent, isInExcept);
        if (consequent === undefined) return undefined;
        const alternative = walk(expression.alternative, isInExcept);
        if (alternative === undefined) return undefined;
        if (condition === EMPTY_DATA && consequent === EMPTY_DATA && alternative === EMPTY_DATA) {
          return EMPTY_DATA;
        }
        return mergePair(mergePair(condition, consequent, 3), alternative, 3);
      }
      case "Case": {
        let params = 0;
        let allParams = 0;
        let nonLeibnizParams = 0;
        let applied = 0;
        let isApplied = false;
        const arms = expression.arms;
        for (let index = 0; index < arms.length; index++) {
          const arm = arms[index];
          const condition = walk(arm.condition, isInExcept);
          if (condition === undefined) return undefined;
          if (condition !== EMPTY_DATA) {
            if (condition.params !== 0) {
              params |= condition.params;
              constrain(condition.params, 3);
            }
            allParams |= condition.all;
            nonLeibnizParams |= condition.nonLeibniz;
            if (condition.applied !== NO_APPLIED) {
              applied |= condition.applied;
              isApplied = true;
            } else {
              applied |= condition.params;
            }
          }
          const body = walk(arm.body, isInExcept);
          if (body === undefined) return undefined;
          if (body !== EMPTY_DATA) {
            if (body.params !== 0) {
              params |= body.params;
              constrain(body.params, 3);
            }
            allParams |= body.all;
            nonLeibnizParams |= body.nonLeibniz;
            if (body.applied !== NO_APPLIED) {
              applied |= body.applied;
              isApplied = true;
            } else {
              applied |= body.params;
            }
          }
        }
        if (expression.other !== undefined) {
          const other = walk(expression.other, isInExcept);
          if (other === undefined) return undefined;
          if (other !== EMPTY_DATA) {
            if (other.params !== 0) {
              params |= other.params;
              constrain(other.params, 3);
            }
            allParams |= other.all;
            nonLeibnizParams |= other.nonLeibniz;
            if (other.applied !== NO_APPLIED) {
              applied |= other.applied;
              isApplied = true;
            } else {
              applied |= other.params;
            }
          }
        }
        return params === 0 && allParams === 0 && nonLeibnizParams === 0 && !isApplied
          ? EMPTY_DATA
          : {
              params,
              all: allParams,
              nonLeibniz: nonLeibnizParams,
              applied: isApplied ? applied : NO_APPLIED,
            };
      }
      case "Let": {
        if (expression.recursive !== undefined || expression.instances !== undefined) {
          return undefined;
        }
        const depth = locals.length;
        const isBound = expression.definitions.every((inner) => {
          if (inner.kind !== "Operator" || inner.params.length > 0) return false;
          const data = walk(inner.body, isInExcept);
          return data !== undefined && bind(inner.name, data);
        });
        const body = isBound ? walk(expression.body, isInExcept) : undefined;
        locals.length = depth;
        return body;
      }
      case "Forall":
      case "Exists":
        return walkBound(
          expression.kind === "Forall" ? FORALL_LEVELS : EXISTS_LEVELS,
          [expression.body],
          expression.bounds.map((bound) => bound.set),
          getNames(expression.bounds),
          isInExcept,
        );
      case "Choose":
        return walkBound(
          expression.set ? BOUNDED_CHOOSE_LEVELS : UNBOUNDED_CHOOSE_LEVELS,
          [expression.body],
          expression.set ? [expression.set] : [],
          getNames([{ pattern: expression.pattern, set: expression.body }]),
          isInExcept,
        );
      case "SetEnumeration":
      case "Tuple":
        return walkSimpleList(expression.elements, 2, isInExcept);
      case "SetFilter":
        return walkBound(
          SUBSET_OF_LEVELS,
          [expression.predicate],
          [expression.bound.set],
          getNames([expression.bound]),
          isInExcept,
        );
      case "SetMap":
        return walkBound(
          SET_OF_ALL_LEVELS,
          [expression.expression],
          expression.bounds.map((bound) => bound.set),
          getNames(expression.bounds),
          isInExcept,
        );
      case "FunctionConstruction":
        return isRecursiveConstruction(expression)
          ? undefined
          : walkBound(
              FCN_CONSTRUCTOR_LEVELS,
              [expression.body],
              expression.bounds.map((bound) => bound.set),
              getNames(expression.bounds),
              isInExcept,
            );
      case "Record":
      case "RecordSet": {
        const fields = expression.fields;
        const fieldCount = fields.length;
        for (let index = 1; index < fieldCount; index++) {
          const fieldName = fields[index].name;
          for (let earlier = 0; earlier < index; earlier++) {
            if (fields[earlier].name === fieldName) return undefined;
          }
        }
        let params = 0;
        let allParams = 0;
        let nonLeibnizParams = 0;
        let applied = 0;
        let isApplied = false;
        for (let index = 0; index < fieldCount; index++) {
          const operand = walk(fields[index].value, isInExcept);
          if (operand === undefined) return undefined;
          if (operand === EMPTY_DATA) continue;
          const operandParams = operand.params;
          if (operandParams !== 0) {
            params |= operandParams;
            constrain(operandParams, 3);
          }
          allParams |= operand.all;
          nonLeibnizParams |= operand.nonLeibniz;
          if (operand.applied !== NO_APPLIED) {
            applied |= operand.applied;
            isApplied = true;
          } else {
            applied |= operandParams;
          }
        }
        return params === 0 && allParams === 0 && nonLeibnizParams === 0 && !isApplied
          ? EMPTY_DATA
          : {
              params,
              all: allParams,
              nonLeibniz: nonLeibnizParams,
              applied: isApplied ? applied : NO_APPLIED,
            };
      }
      case "Except": {
        const applied = walk(expression.function, isInExcept);
        if (applied === undefined) return undefined;
        const parts = [applied];
        for (const update of expression.updates) {
          const steps: PlainData[] = [];
          for (const step of update.path) {
            const data =
              step.kind === "Field"
                ? EMPTY_DATA
                : step.args.length === 1
                  ? walk(step.args[0], isInExcept)
                  : walkAll(step.args, TUPLE_LEVELS, isInExcept);
            if (data === undefined) return undefined;
            steps.push(data);
          }
          const path = apply(SEQ_LEVELS, steps, []);
          const outer = exceptAt;
          exceptAt = parts.reduce(
            (union, part) => ({
              params: union.params | part.params,
              all: union.all | part.all,
              nonLeibniz: 0,
              applied: NO_APPLIED,
            }),
            EMPTY_DATA,
          );
          const value = walk(update.value, true);
          exceptAt = outer;
          if (path === undefined || value === undefined) return undefined;
          const pair = apply(PAIR_LEVELS, [path, value], []);
          if (pair === undefined) return undefined;
          parts.push(pair);
        }
        return apply(EXCEPT_LEVELS, parts, []);
      }
      case "FunctionApplication": {
        if (expression.args.length === 0) return undefined;
        const applied = walk(expression.function, isInExcept);
        if (applied === undefined) return undefined;
        const args =
          expression.args.length === 1
            ? walk(expression.args[0], isInExcept)
            : walkSimpleList(expression.args, 2, isInExcept);
        if (args === undefined) return undefined;
        return mergePair(applied, args, 2);
      }
      case "FieldAccess": {
        const record = walk(expression.record, isInExcept);
        if (record === undefined) return undefined;
        if (record === EMPTY_DATA) return EMPTY_DATA;
        if (record.params !== 0) constrain(record.params, 2);
        return record;
      }
      default:
        return undefined;
    }
  };
  const getDefinitionLevels = (definition: Definition): OperatorLevels | undefined => {
    if (
      definition.kind !== "Operator" ||
      definition.isLocal ||
      CORE_SYMBOLS.has(definition.name) ||
      own.has(definition.name) ||
      context.imported.has(definition.name) ||
      definition.params.some((param) => param.arity !== 0 || param.name === definition.name)
    ) {
      return undefined;
    }
    locals.length = 0;
    bits.clear();
    names.length = 0;
    maxima.fill(TEMPORAL_LEVEL);
    constrained = 0;
    argConstraints = new Map();
    argParams = new Map();
    for (const param of definition.params) {
      const bit = getBit(param.name);
      if (bit === undefined) return undefined;
      const data = { params: 1 << bit, all: 1 << bit, nonLeibniz: 0, applied: NO_APPLIED };
      if (!bind(param.name, data)) return undefined;
    }
    const body = walk(definition.body, false);
    if (body === undefined) return undefined;
    const formalBits = definition.params.map((param) => bits.get(param.name) ?? 0);
    const isFormal = (name: string) => definition.params.some((param) => param.name === name);
    const getParamNames = (set: number, isFormalSkipped = true) => {
      const found: string[] = [];
      for (let rest = set; rest !== 0; rest &= rest - 1) {
        const bit = 31 - Math.clz32(rest & -rest);
        if (!isFormalSkipped || !formalBits.includes(bit)) found.push(names[bit]);
      }
      return found;
    };
    const params = getParamNames(body.params);
    const constraints: [string, number][] = [];
    for (let rest = constrained; rest !== 0; rest &= rest - 1) {
      const bit = 31 - Math.clz32(rest & -rest);
      if (!formalBits.includes(bit)) constraints.push([names[bit], maxima[bit]]);
    }
    const nonLeibnizIndexes = formalBits.flatMap((bit, index) =>
      (body.nonLeibniz & (1 << bit)) !== 0 ? [index] : [],
    );
    const definitionLevels: OperatorLevels = {
      level: 0,
      isCorrect: true,
      requiredLeibnizArgs: NO_REQUIRED_LEIBNIZ_ARGS,
      params: new Set(params),
      constraints: new Map(constraints),
      argConstraints: new Map(
        [...argConstraints].filter((entry) => !isFormal(parseArgumentKey(entry[0]).operator)),
      ),
      argParams: new Map(
        [...argParams].filter((entry) => !isFormal(entry[1].operator) || !isFormal(entry[1].param)),
      ),
      allParams: toNames(getParamNames(body.all)),
      nonLeibnizParams: toNames(getParamNames(body.nonLeibniz)),
      appliedParams:
        body.applied === NO_APPLIED ? undefined : toNames(getParamNames(body.applied, false)),
      name: definition.name,
      formals: definition.params,
      maxLevels: formalBits.map((bit) => maxima[bit]),
      weights: formalBits.map((bit) => ((body.params & (1 << bit)) !== 0 ? 1 : 0)),
      minMaxLevels: definition.params.map(() => NO_LEVELS),
      conditions: NO_PARAMS,
      nonLeibniz: nonLeibnizIndexes.length === 0 ? NO_INDEXES : new Set(nonLeibnizIndexes),
    };
    return definitionLevels;
  };
  for (const definition of module.definitions) {
    const referenceCount = referenceKeys.length;
    const wasWide = isWide;
    const definitionLevels = getDefinitionLevels(definition);
    if (definitionLevels === undefined && !isPrefix) return undefined;
    if (definitionLevels === undefined) {
      referenceExpressions.length = referenceCount;
      referenceKeys.length = referenceCount;
      isWide = wasWide;
      break;
    }
    own.set(definition.name, definitionLevels);
    levels.push(definitionLevels);
  }
  let hasQualifiedKey = false;
  for (let index = 0; index < referenceKeys.length; index++) {
    const expression = referenceExpressions[index];
    const key = referenceKeys[index];
    if (expression.kind === "Identifier") expression.name = key;
    else expression.operator = key;
    hasQualifiedKey ||= key.includes("!");
  }
  return { levels, isWide, hasQualifiedKey };
};

const forEachDefinitionName = (
  definition: Definition,
  visit: (expression: Expression & { kind: "Identifier" | "Apply" }) => void,
) => {
  const stack: Expression[] = [definition.body];
  const push = (child: Expression) => {
    stack.push(child);
  };
  for (let expression = stack.pop(); expression !== undefined; expression = stack.pop()) {
    if (expression.kind === "Identifier" || expression.kind === "Apply") visit(expression);
    forEachChild(expression, push);
  }
};

export const recordPlainModule = (
  checked: Module,
  plain: PlainModule,
  isPrefix: boolean,
): PlainRecord => {
  const ids = new Map<string, number>();
  const strings: string[] = [];
  const getId = (text: string) => {
    const found = ids.get(text);
    if (found !== undefined) return found;
    ids.set(text, strings.length);
    strings.push(text);
    return strings.length - 1;
  };
  const names: number[] = [];
  const starts: number[] = [];
  for (const definition of checked.definitions.slice(0, plain.levels.length + 1)) {
    starts.push(names.length);
    forEachDefinitionName(definition, (expression) => {
      const name = expression.kind === "Identifier" ? expression.name : expression.operator;
      names.push(getId(name) * 2 + (expression.resolution === LOCAL_RESOLUTION ? 1 : 0));
    });
  }
  const levels: number[] = [];
  const pushNames = (items: ReadonlySet<string>) => {
    levels.push(items.size);
    for (const name of items) levels.push(getId(name));
  };
  const pushNumbers = (items: Iterable<number>, size: number) => {
    levels.push(size);
    for (const item of items) levels.push(item);
  };
  for (const definition of plain.levels) {
    pushNames(definition.params);
    levels.push(definition.constraints.size);
    for (const [name, level] of definition.constraints) levels.push(getId(name), level);
    levels.push(definition.argConstraints.size);
    for (const [key, level] of definition.argConstraints) levels.push(getId(key), level);
    levels.push(definition.argParams.size);
    for (const [key, argument] of definition.argParams) {
      levels.push(getId(key), getId(argument.operator), argument.index, getId(argument.param));
    }
    pushNames(definition.allParams);
    pushNames(definition.nonLeibnizParams);
    if (definition.appliedParams === undefined) levels.push(-1);
    else pushNames(definition.appliedParams);
    pushNumbers(definition.maxLevels, definition.maxLevels.length);
    pushNumbers(definition.weights, definition.weights.length);
    pushNumbers(definition.nonLeibniz, definition.nonLeibniz.size);
  }
  return {
    isPrefix,
    count: plain.levels.length,
    strings,
    names: shareNumbers(Int32Array, names),
    starts: shareNumbers(Int32Array, starts),
    levels: shareNumbers(Int32Array, levels),
    isWide: plain.isWide,
    hasQualifiedKey: plain.hasQualifiedKey,
  };
};

export const replayDefinitionNames = (
  definition: Definition,
  record: PlainRecord,
  start: number,
) => {
  const strings = record.strings;
  const names = record.names;
  let position = start;
  forEachDefinitionName(definition, (expression) => {
    const entry = names[position++];
    const name = strings[entry >> 1];
    if (expression.kind === "Identifier") expression.name = name;
    else expression.operator = name;
    if ((entry & 1) === 1) expression.resolution = LOCAL_RESOLUTION;
  });
};

export const replayPlainModule = (checked: Module, record: PlainRecord): PlainModule => {
  const strings = record.strings;
  const definitions = checked.definitions.slice(0, record.count);
  for (const [index, definition] of checked.definitions.slice(0, record.count + 1).entries()) {
    if (!deferNames(definition, record.starts[index])) {
      replayDefinitionNames(definition, record, record.starts[index]);
    }
  }
  const pool = record.levels;
  let offset = 0;
  const readNames = () => {
    const read: string[] = [];
    for (let count = pool[offset++]; count > 0; count--) read.push(strings[pool[offset++]]);
    return read;
  };
  const readNumbers = () => {
    const numbers: number[] = [];
    for (let count = pool[offset++]; count > 0; count--) numbers.push(pool[offset++]);
    return numbers;
  };
  const readLevels = (definition: Definition & { kind: "Operator" }): OperatorLevels => {
    const params = new Set(readNames());
    const constraints = new Map<string, number>();
    for (let count = pool[offset++]; count > 0; count--) {
      constraints.set(strings[pool[offset]], pool[offset + 1]);
      offset += 2;
    }
    const argConstraints = new Map<string, number>();
    for (let count = pool[offset++]; count > 0; count--) {
      argConstraints.set(strings[pool[offset]], pool[offset + 1]);
      offset += 2;
    }
    const argParams: ArgumentParams = new Map();
    for (let count = pool[offset++]; count > 0; count--) {
      argParams.set(strings[pool[offset]], {
        operator: strings[pool[offset + 1]],
        index: pool[offset + 2],
        param: strings[pool[offset + 3]],
      });
      offset += 4;
    }
    const allParams = toNames(readNames());
    const nonLeibnizParams = toNames(readNames());
    const isApplied = pool[offset] !== -1;
    if (!isApplied) offset++;
    const appliedParams = isApplied ? toNames(readNames()) : undefined;
    const maxLevels = readNumbers();
    const weights = readNumbers();
    const nonLeibniz = readNumbers();
    return {
      level: 0,
      isCorrect: true,
      requiredLeibnizArgs: NO_REQUIRED_LEIBNIZ_ARGS,
      params,
      constraints,
      argConstraints,
      argParams,
      allParams,
      nonLeibnizParams,
      appliedParams,
      name: definition.name,
      formals: definition.params,
      maxLevels,
      weights,
      minMaxLevels: definition.params.map(() => NO_LEVELS),
      conditions: NO_PARAMS,
      nonLeibniz: nonLeibniz.length === 0 ? NO_INDEXES : new Set(nonLeibniz),
    };
  };
  return {
    levels: definitions.flatMap((definition) =>
      definition.kind === "Operator" ? [readLevels(definition)] : [],
    ),
    isWide: record.isWide,
    hasQualifiedKey: record.hasQualifiedKey,
  };
};
