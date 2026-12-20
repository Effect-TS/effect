import {
  forEachChild,
  forEachDefinitionExpression,
  getChildren,
  getDefinitionExpressions,
  getReferencedName,
  isLocallyResolved,
  someChild,
  type Bound,
  type Definition,
  type Expression,
} from "./ast";
import type { Closure, Environment } from "./evaluate";
import { hasSubstitutedName, substitutionFrames } from "./instances";
import {
  CODE_KINDS,
  createLazyArrayProxy,
  type DeferredBodyGroup,
  getBuiltBody,
  getDeferredBodyGroup,
  getDefinitionNameTable,
  getLazyBodiesGroup,
  getLazyBodiesTree,
  getLazyDefinitionList,
  getLazyStoredBody,
  isPureConstantLazyDefinition,
  type LazyBodies,
  type LazyDefinitionList,
  type LazyStoredCode,
} from "./lazy-body";
import { ACTION_LEVEL, CONSTANT_LEVEL, TEMPORAL_LEVEL, VARIABLE_LEVEL } from "./levels";
import { getBoundNames } from "./resolve";

interface NumbersType<Numbers> {
  new (buffer: SharedArrayBuffer): Numbers;
  readonly BYTES_PER_ELEMENT: number;
}

export const shareNumbers = <Numbers extends Uint8Array | Uint16Array | Int32Array | Uint32Array>(
  ArrayType: NumbersType<Numbers>,
  numbers: ArrayLike<number>,
) => {
  const shared = new ArrayType(new SharedArrayBuffer(numbers.length * ArrayType.BYTES_PER_ELEMENT));
  shared.set(numbers);
  return shared;
};

interface DefinitionNames extends Pick<
  Environment,
  | "definitions"
  | "theorems"
  | "substitutions"
  | "constants"
  | "bodyValues"
  | "boundSubstitutions"
  | "variableIndex"
  | "originalNames"
  | "builtins"
  | "variables"
  | "replacedDefinitions"
> {}

const isLetSubstitute = (definition: Definition) => "isLetSubstitute" in definition;

const getAnalyzedDefinition = (environment: DefinitionNames, key: string) =>
  environment.definitions.get(key) ??
  (environment.builtins.get(key)?.isReplacedBodyAnalyzed === true
    ? environment.replacedDefinitions.get(key)
    : undefined);

const getFactExpressions = (definition: Definition, environment: DefinitionNames) =>
  environment.bodyValues.has(definition.body) ? [] : getDefinitionExpressions(definition);

export interface DefinitionFacts {
  ids: ReadonlyMap<Definition, number>;
  definitions: readonly Definition[];
  getLazyIdAtPos?: (group: LazyBodies, pos: number) => number;
  isLazyStoredId?: (id: number) => boolean;
  rows: Uint32Array;
  words: number;
  hasTlcEval: boolean;
  hasEffectful: boolean;
  getShownExcept: (definition: Definition) => boolean | undefined;
  isFastDeferrableStartup: (id: number) => boolean;
  /** 0 = non-constant (skip at startup), 1 = deferrable constant, 2 = needs full check */
  getFastStartupStatus: (id: number) => 0 | 1 | 2;
  getLetEffects: (definition: Definition) => number | undefined;
  getReplayedDefinitions: () => readonly Definition[];
  isVaryingBody: (body: Expression) => boolean;
  isStreamedBody: (body: Expression) => boolean;
}

interface VaryingParts {
  bodies: ReadonlySet<Expression>;
  hasEffectfulValue: boolean;
  getWalked: () => WalkedBodies;
}

interface WalkedBodies {
  parameterBodies: ReadonlySet<Expression>;
  streamedBodies: ReadonlySet<Expression>;
}

interface EffectRows {
  ids: ReadonlyMap<Definition, number>;
  effects: Uint32Array;
  rows: Uint32Array;
  local: Uint32Array;
  words: number;
  lazyGroup?: LazyBodies;
  lazyBase?: number;
  lazyEnd?: number;
  lazyExtraIds?: readonly number[];
}

const NONCONSTANT = 1;
const IMPURE = 2;
const REPEATED_EFFECT = 4;
const STREAMED = 8;
const READS_IMPURE = 16;
const VARIABLE_LEVEL_FLAGS = 32;
const ACTION_LEVEL_FLAGS = VARIABLE_LEVEL_FLAGS | 64;
const TEMPORAL_LEVEL_FLAGS = ACTION_LEVEL_FLAGS | 128;
const RANDOM = 256;
const ABOVE_CONSTANT_BOUND = 512;
const TLC_EVAL = 1024;
const REEVALUATION_SHOWN = 2048;
const LEVEL_READ = 4096;
const TRACE_READ = 8192;
const HAS_EXCEPT = 16384;
const HAS_EXCEPT_READY = 32768;
const NO_BODY_CONSTRUCT = 65536;
const NON_PRINT_EFFECT = 131072;
const SHOWN_EXCEPT_MASK = HAS_EXCEPT | REPEATED_EFFECT | RANDOM;

const PARAMETER_REACH = 1;
const EFFECT_REACH = 2;
const OPERATOR_NAME = 4;
const STREAM_REACH = 8;

const getOwnFlags = (node: Expression) => {
  switch (node.kind) {
    case "Prime":
    case "Unchanged":
    case "BoxAction":
    case "AngleAction":
      return ACTION_LEVEL_FLAGS | READS_IMPURE;
    case "Enabled":
    case "EnabledVariable":
      return VARIABLE_LEVEL_FLAGS | READS_IMPURE;
    case "Always":
    case "Eventually":
    case "WeakFairness":
    case "StrongFairness":
      return TEMPORAL_LEVEL_FLAGS | READS_IMPURE;
    case "UnboundedQuantifier":
      return node.isTemporal === true ? TEMPORAL_LEVEL_FLAGS : 0;
    case "Apply":
      return node.operator === "\\cdot"
        ? ACTION_LEVEL_FLAGS
        : node.operator === "~>" || node.operator === "-+->"
          ? TEMPORAL_LEVEL_FLAGS
          : 0;
    default:
      return 0;
  }
};

const IMPURE_BUILTINS = new Set([
  "Print",
  "PrintT",
  "Assert",
  "JavaTime",
  "RandomElement",
  "TLCGet",
  "TLCSet",
  "JsonSerialize",
  "ndJsonSerialize",
  "JsonDeserialize",
  "ndJsonDeserialize",
  "Serialize",
]);

const STREAMED_BUILTINS = new Set(["UNION", "\\cup"]);

const RANDOM_BUILTINS = new Set(["RandomSubset", "RandomSetOfSubsets", "RandomSubsetSet"]);

interface ReplacedReference {
  name: string;
  flags: number;
  owner: number;
}

interface LetColumns {
  numbers: Map<Definition, number>;
  parents: number[];
  effects: number[];
}

interface Substitute {
  body: Expression;
  substitutes: ReadonlyMap<string, Substitute> | undefined;
}

const collectLocalFacts = (
  expressions: Expression[],
  environment: DefinitionNames,
  words: number,
  lets?: LetColumns,
) => {
  const row = new Uint32Array(words);
  row[0] = HAS_EXCEPT_READY;
  const names: string[] = [];
  const callees: Definition[] = [];
  const edgeFlags: number[] = [];
  const owners: number[] = [];
  const replacedReferences: ReplacedReference[] = [];
  let owner = -1;
  const addEffects = (effects: number) => {
    row[0] |= effects;
    if (owner !== -1 && lets) lets.effects[owner] |= effects;
  };
  let contexts: Map<Expression, number> | undefined;
  const hasSubstitutions = environment.substitutions.size > 0;
  const hasConstants = environment.constants.size > 0;
  const hasVariables = environment.variableIndex.size > 0;
  const hasOriginalNames = environment.originalNames.size > 0;
  const hasTheorems = environment.theorems.size > 0;
  const hasReplacedDefinitions = environment.replacedDefinitions.size > 0;
  const hasSubstitutedFrames = hasVariables && !substitutionFrames.isEmpty;
  let curLevel = true;
  let curOpArg = false;
  let curSubs: ReadonlyMap<string, Substitute> | undefined;
  const visitChild = (child: Expression) => visit(child, curLevel, curOpArg, curSubs);
  const visit = (
    node: Expression,
    isLevelCounted: boolean,
    isOperatorArgument: boolean,
    substitutes: ReadonlyMap<string, Substitute> | undefined,
  ) => {
    const kind = node.kind;
    if (kind === "Number" || kind === "String" || kind === "Decimal" || kind === "ExceptAt") {
      if (hasSubstitutedFrames && hasSubstitutedName(node, environment.variableIndex)) {
        if (!isOperatorArgument) row[0] |= ABOVE_CONSTANT_BOUND;
        if (isLevelCounted) row[0] |= VARIABLE_LEVEL_FLAGS;
      }
      return;
    }
    if (
      kind === "Record" ||
      kind === "RecordSet" ||
      kind === "Tuple" ||
      kind === "SetEnumeration" ||
      kind === "And" ||
      kind === "Or" ||
      kind === "If" ||
      kind === "FieldAccess" ||
      kind === "FunctionApplication" ||
      kind === "Case"
    ) {
      if (hasSubstitutedFrames && hasSubstitutedName(node, environment.variableIndex)) {
        if (!isOperatorArgument) row[0] |= ABOVE_CONSTANT_BOUND;
        if (isLevelCounted) row[0] |= VARIABLE_LEVEL_FLAGS;
      }
      switch (kind) {
        case "Record":
        case "RecordSet": {
          const fields = node.fields;
          for (let index = 0; index < fields.length; index++) {
            visit(fields[index].value, isLevelCounted, isOperatorArgument, substitutes);
          }
          return;
        }
        case "Tuple":
        case "SetEnumeration": {
          const elements = node.elements;
          for (let index = 0; index < elements.length; index++) {
            visit(elements[index], isLevelCounted, isOperatorArgument, substitutes);
          }
          return;
        }
        case "And":
        case "Or": {
          const operands = node.operands;
          for (let index = 0; index < operands.length; index++) {
            visit(operands[index], isLevelCounted, isOperatorArgument, substitutes);
          }
          return;
        }
        case "If":
          visit(node.condition, isLevelCounted, isOperatorArgument, substitutes);
          visit(node.consequent, isLevelCounted, isOperatorArgument, substitutes);
          visit(node.alternative, isLevelCounted, isOperatorArgument, substitutes);
          return;
        case "FieldAccess":
          visit(node.record, isLevelCounted, isOperatorArgument, substitutes);
          return;
        case "FunctionApplication": {
          visit(node.function, isLevelCounted, isOperatorArgument, substitutes);
          const args = node.args;
          for (let index = 0; index < args.length; index++) {
            visit(args[index], isLevelCounted, isOperatorArgument, substitutes);
          }
          return;
        }
        case "Case": {
          const arms = node.arms;
          for (let index = 0; index < arms.length; index++) {
            visit(arms[index].condition, isLevelCounted, isOperatorArgument, substitutes);
            visit(arms[index].body, isLevelCounted, isOperatorArgument, substitutes);
          }
          if (node.other !== undefined) {
            visit(node.other, isLevelCounted, isOperatorArgument, substitutes);
          }
          return;
        }
      }
    }
    if (kind === "Except") row[0] |= HAS_EXCEPT;
    if (kind === "Selection") {
      contexts ??= new Map();
      const seen = contexts.get(node.expression) ?? 0;
      const context = isLevelCounted ? (isOperatorArgument ? 1 : 2) : isOperatorArgument ? 4 : 8;
      if ((seen & context) !== 0) return;
      contexts.set(node.expression, seen | context);
    }
    // TLC's getLevelBound takes an operator argument for a constant.
    const nonconstantFlags = isOperatorArgument ? NONCONSTANT : NONCONSTANT | ABOVE_CONSTANT_BOUND;
    const ownFlags = getOwnFlags(node);
    if (ownFlags !== 0) row[0] |= nonconstantFlags | (ownFlags & READS_IMPURE);
    if (isLevelCounted) row[0] |= ownFlags & TEMPORAL_LEVEL_FLAGS;
    const isInnerLevelCounted = isLevelCounted && ownFlags === 0;
    const name = getReferencedName(node);
    const isLocal = name !== undefined && isLocallyResolved(node);
    // TLC's getLevelBoundAppl returns 1 for a name that a root variable shares.
    if (
      hasVariables &&
      ((isLocal &&
        environment.variableIndex.has(
          hasOriginalNames ? (environment.originalNames.get(name) ?? name) : name,
        )) ||
        ((hasSubstitutedFrames || (isLocal && kind === "Identifier")) &&
          hasSubstitutedName(node, environment.variableIndex)))
    ) {
      if (!isOperatorArgument) row[0] |= ABOVE_CONSTANT_BOUND;
      if (isInnerLevelCounted) row[0] |= VARIABLE_LEVEL_FLAGS;
    }
    if (name !== undefined && !isLocal) {
      const target = hasSubstitutions ? (environment.substitutions.get(name) ?? name) : name;
      // Deviation from TLC: getLevelBoundAppl reads the body of a SANY built-in that an INSTANCE substitutes for an operator constant, so processConstantDefns throws a NullPointerException on a definition that applies it.
      const builtin = environment.builtins.get(target);
      let definition = environment.definitions.get(target);
      if (definition === undefined && builtin?.isReplacedBodyAnalyzed === true) {
        definition = environment.replacedDefinitions.get(target);
      }
      const isOverridden = hasConstants && environment.constants.has(name);
      const variableIndex = hasVariables ? environment.variableIndex.get(name) : undefined;
      if (
        variableIndex !== undefined ||
        builtin?.isStateLevel ||
        (hasVariables && definition !== undefined && environment.variableIndex.has(definition.name))
      ) {
        // TLC's getLevelBound takes an operator argument for a constant.
        row[0] |=
          kind === "Identifier" && builtin && builtin.arity > 0 ? NONCONSTANT : nonconstantFlags;
      }
      if (variableIndex !== undefined) {
        if (isInnerLevelCounted) row[0] |= VARIABLE_LEVEL_FLAGS;
        if (!isOverridden) row[1 + (variableIndex >>> 5)] |= 1 << (variableIndex & 31);
      }
      if (definition) {
        names.push(name);
        callees.push(definition);
        edgeFlags.push(
          (isOverridden ? OVERRIDDEN_EDGE : 0) |
            (isInnerLevelCounted ? LEVEL_EDGE : 0) |
            // TLC's getLevelBound reads neither an operator argument's body nor a theorem's.
            (isOperatorArgument ||
            kind === "OperatorReference" ||
            (kind === "Identifier" &&
              definition.kind === "Operator" &&
              definition.params.length > 0) ||
            (hasTheorems && environment.theorems.has(target))
              ? 0
              : BOUND_EDGE) |
            (target !== name ? SUBSTITUTE_EDGE : 0),
        );
        owners.push(owner);
      } else {
        if (hasReplacedDefinitions) {
          const replaced = environment.replacedDefinitions.get(target);
          if (replaced) {
            replacedReferences.push({
              name,
              flags:
                (isInnerLevelCounted ? LEVEL_EDGE : 0) |
                (isOperatorArgument ||
                kind === "OperatorReference" ||
                (kind === "Identifier" &&
                  replaced.kind === "Operator" &&
                  replaced.params.length > 0)
                  ? 0
                  : BOUND_EDGE),
              owner,
            });
          }
        }
        const builtinName = builtin?.name ?? target;
        const firstChar = builtinName.charCodeAt(0);
        const isPotentialSpecial =
          (firstChar >= 65 && firstChar <= 90) || firstChar === 92 || firstChar === 110;
        const isImpure =
          builtin?.isStateLevel === true ||
          (isPotentialSpecial && IMPURE_BUILTINS.has(builtinName));
        if (isImpure) {
          const isLevelRead =
            builtinName === "TLCGet" &&
            node.kind === "Apply" &&
            node.args.length === 1 &&
            node.args[0].kind === "String" &&
            node.args[0].value === "level";
          const isPrint = builtinName === "Print" || builtinName === "PrintT";
          addEffects(
            IMPURE |
              (builtinName === "Assert"
                ? 0
                : isLevelRead
                  ? LEVEL_READ
                  : isPrint
                    ? REPEATED_EFFECT
                    : REPEATED_EFFECT | NON_PRINT_EFFECT) |
              (builtinName === "Trace" ? TRACE_READ : 0),
          );
        }
        if (isPotentialSpecial) {
          if (STREAMED_BUILTINS.has(builtinName)) addEffects(STREAMED);
          const isRandom = builtin !== undefined && RANDOM_BUILTINS.has(builtin.name);
          if (isRandom) addEffects(RANDOM);
          if (builtinName === "TLCEval") addEffects(TLC_EVAL);
          if (!isOverridden && (isImpure || isRandom)) row[0] |= READS_IMPURE;
        } else if (!isOverridden && isImpure) {
          row[0] |= READS_IMPURE;
        }
        if (
          isInnerLevelCounted &&
          !isOverridden &&
          variableIndex === undefined &&
          builtin?.isStateLevel &&
          !builtin.isLevelConstant
        ) {
          row[0] |= builtin.isActionLevel ? ACTION_LEVEL_FLAGS : VARIABLE_LEVEL_FLAGS;
        }
      }
    }
    const substitute = isLocal && substitutes !== undefined ? substitutes.get(name) : undefined;
    if (substitute) {
      visit(substitute.body, isInnerLevelCounted, isOperatorArgument, substitute.substitutes);
    }
    if (kind === "Identifier" || kind === "OperatorReference") return;
    if (kind === "Apply") {
      const args = node.args;
      for (let index = 0; index < args.length; index++) {
        visit(args[index], isInnerLevelCounted, isOperatorArgument, substitutes);
      }
      return;
    }
    // TLC's SubstInNode binds an instance's substitute lazily, so its level counts only where the instanced definition reads it.
    let isSpecialLet = false;
    if (kind === "Let") {
      if (environment.boundSubstitutions.lets.has(node)) {
        isSpecialLet = true;
      } else {
        const letDefinitions = node.definitions;
        for (let index = 0; index < letDefinitions.length; index++) {
          const letDefinition = letDefinitions[index];
          if (isLetSubstitute(letDefinition) || "standardDefinition" in letDefinition) {
            isSpecialLet = true;
            break;
          }
        }
      }
    }
    if (kind === "Let" && isSpecialLet) {
      const isBound = environment.boundSubstitutions.lets.has(node);
      const innerSubstitutes = new Map(substitutes);
      for (const definition of node.definitions) {
        if (isBound || isLetSubstitute(definition)) {
          innerSubstitutes.set(definition.name, { body: definition.body, substitutes });
        }
      }
      for (const definition of node.definitions) {
        if (isBound || isLetSubstitute(definition)) continue;
        // TLC's getLevelBound reads a standard operator's TLA+ definition, not the builtin a LET instance's alias forwards to.
        if ("standardDefinition" in definition) {
          visit(definition.body, isInnerLevelCounted, true, innerSubstitutes);
          for (const expression of getDefinitionExpressions(definition.standardDefinition))
            visit(expression, false, isOperatorArgument, undefined);
          continue;
        }
        for (const child of getDefinitionExpressions(definition))
          visit(child, isInnerLevelCounted, isOperatorArgument, innerSubstitutes);
      }
      visit(node.body, isInnerLevelCounted, isOperatorArgument, innerSubstitutes);
      return;
    }
    if (node.kind !== "Let" || !lets) {
      const prevLevel = curLevel;
      const prevOpArg = curOpArg;
      const prevSubs = curSubs;
      curLevel = isInnerLevelCounted;
      curOpArg = isOperatorArgument || kind === "Lambda";
      curSubs = substitutes;
      forEachChild(node, visitChild);
      curLevel = prevLevel;
      curOpArg = prevOpArg;
      curSubs = prevSubs;
      return;
    }
    const outer = owner;
    const prevLevel = curLevel;
    const prevOpArg = curOpArg;
    const prevSubs = curSubs;
    curLevel = isInnerLevelCounted;
    curOpArg = isOperatorArgument;
    curSubs = substitutes;
    const definitions = node.definitions;
    for (let index = 0; index < definitions.length; index++) {
      const definition = definitions[index];
      owner = lets.parents.push(outer) - 1;
      lets.effects.push(0);
      lets.numbers.set(definition, owner);
      forEachDefinitionExpression(definition, visitChild);
      owner = outer;
    }
    curLevel = prevLevel;
    curOpArg = prevOpArg;
    curSubs = prevSubs;
    visit(node.body, isInnerLevelCounted, isOperatorArgument, substitutes);
  };
  for (const expression of expressions) visit(expression, true, false, undefined);
  return { row, names, callees, edgeFlags, owners, replacedReferences };
};

export const getReferencedDefinitions = (expressions: Expression[], environment: Environment) => {
  const local = collectLocalFacts(expressions, environment, environment.facts.words);
  return [
    ...local.callees,
    ...local.replacedReferences.flatMap((reference) => {
      const replaced = environment.replacedDefinitions.get(
        environment.substitutions.get(reference.name) ?? reference.name,
      );
      return replaced === undefined ? [] : [replaced];
    }),
  ];
};

export const createDefinitionReferenceScanner = (environment: Environment) => {
  const definitions = environment.definitions;
  const replacedDefinitions = environment.replacedDefinitions;
  const substitutions = environment.substitutions;
  const hasSubstitutions = substitutions.size > 0;
  interface StoredCache {
    readonly localCounts: Int32Array;
    localUndo: Int32Array;
    readonly resolved: (Definition | null | undefined)[];
    readonly resolvedReplaced: (Definition | null | undefined)[];
    walkStack: Int32Array;
  }
  const caches = new WeakMap<LazyStoredCode, StoredCache>();
  const getCache = (stored: LazyStoredCode): StoredCache => {
    let cache = caches.get(stored);
    if (cache === undefined) {
      const textCount = stored.code.texts.length;
      cache = {
        localCounts: new Int32Array(textCount),
        localUndo: new Int32Array(64),
        resolved: new Array<Definition | null | undefined>(textCount),
        resolvedReplaced: new Array<Definition | null | undefined>(textCount),
        walkStack: new Int32Array(256),
      };
      caches.set(stored, cache);
    }
    return cache;
  };
  const scanLazyStored = (
    stored: LazyStoredCode,
    tree: number,
    onDefinition: (definition: Definition) => void,
  ): boolean => {
    const accepted = stored.accepted;
    if (accepted === undefined) return false;
    const code = stored.code;
    const kinds = code.kinds;
    const names = code.names;
    const firsts = code.firsts;
    const counts = code.counts;
    const operands = code.operands;
    const texts = code.texts;
    const cache = getCache(stored);
    const localCounts = cache.localCounts;
    const resolved = cache.resolved;
    const resolvedReplaced = cache.resolvedReplaced;
    let localUndo = cache.localUndo;
    let localDepth = 0;
    const pushLocal = (textId: number) => {
      localCounts[textId]++;
      if (localDepth === localUndo.length) {
        const next = new Int32Array(localUndo.length * 2);
        next.set(localUndo);
        localUndo = next;
        cache.localUndo = next;
      }
      localUndo[localDepth++] = textId;
    };
    const unwindLocals = (targetDepth: number) => {
      while (localDepth > targetDepth) {
        localCounts[localUndo[--localDepth]]--;
      }
    };
    const resolveText = (textId: number) => {
      let def = resolved[textId];
      if (def === undefined) {
        const raw = texts[textId];
        const key = accepted.getKey(raw);
        const target = hasSubstitutions ? (substitutions.get(key) ?? key) : key;
        def = definitions.get(target) ?? null;
        resolved[textId] = def;
        resolvedReplaced[textId] = replacedDefinitions.get(target) ?? null;
      }
      if (def !== null) onDefinition(def);
      const rep = resolvedReplaced[textId];
      if (rep !== null && rep !== undefined) onDefinition(rep);
    };
    const growStack = (needed: number) => {
      let cap = cache.walkStack.length;
      while (cap < needed) cap *= 2;
      const next = new Int32Array(cap);
      next.set(cache.walkStack);
      cache.walkStack = next;
      return next;
    };
    let walkSp = 0;
    const walk = (startNode: number) => {
      const baseSp = walkSp;
      let sp = baseSp;
      let stack = cache.walkStack;
      let stackCap = stack.length;
      let node = startNode;
      for (;;) {
        const kind = kinds[node];
        if (
          kind === CODE_KINDS.Number ||
          kind === CODE_KINDS.String ||
          kind === CODE_KINDS.Units ||
          kind === CODE_KINDS.ExceptAt
        ) {
          if (sp === baseSp) break;
          node = stack[--sp];
          continue;
        }
        if (kind === CODE_KINDS.Identifier) {
          const textId = names[node];
          if (localCounts[textId] === 0) resolveText(textId);
          if (sp === baseSp) break;
          node = stack[--sp];
          continue;
        }
        const first = firsts[node];
        const count = counts[node];
        if (kind === CODE_KINDS.Apply) {
          const textId = names[node];
          if (localCounts[textId] === 0) resolveText(textId);
          if (count === 1) {
            node = operands[first];
            continue;
          }
          if (count > 1) {
            const extra = count - 1;
            if (sp + extra > stackCap) {
              stack = growStack(sp + extra);
              stackCap = stack.length;
            }
            for (let slot = first + extra; slot > first; slot--) stack[sp++] = operands[slot];
            node = operands[first];
            continue;
          }
          if (sp === baseSp) break;
          node = stack[--sp];
          continue;
        }
        if (kind === CODE_KINDS.FieldAccess) {
          node = operands[first];
          continue;
        }
        if (kind === CODE_KINDS.Let) {
          const defEnd = first + count - 1;
          const savedDepth = localDepth;
          walkSp = sp;
          for (let slot = first; slot < defEnd; slot++) {
            const innerDef = operands[slot];
            const innerFirst = firsts[innerDef];
            const innerParams = counts[innerDef] - 1;
            const innerDepth = localDepth;
            for (let p = 0; p < innerParams; p++) pushLocal(names[operands[innerFirst + p]]);
            walk(operands[innerFirst + innerParams]);
            unwindLocals(innerDepth);
            pushLocal(names[innerDef]);
          }
          walk(operands[defEnd]);
          unwindLocals(savedDepth);
          stack = cache.walkStack;
          stackCap = stack.length;
          if (sp === baseSp) break;
          node = stack[--sp];
          continue;
        }
        if (kind === CODE_KINDS.Record) {
          if (count > 0) {
            const extra = count - 1;
            if (extra > 0) {
              if (sp + extra > stackCap) {
                stack = growStack(sp + extra);
                stackCap = stack.length;
              }
              for (let slot = first + extra; slot > first; slot--) {
                stack[sp++] = operands[firsts[operands[slot]]];
              }
            }
            node = operands[firsts[operands[first]]];
            continue;
          }
          if (sp === baseSp) break;
          node = stack[--sp];
          continue;
        }
        if (kind === CODE_KINDS.Except) {
          for (let slot = first + count - 1; slot > first; slot--) {
            const update = operands[slot];
            const updateFirst = firsts[update];
            const steps = counts[update] - 1;
            if (sp + 1 > stackCap) {
              stack = growStack(sp + 1);
              stackCap = stack.length;
            }
            stack[sp++] = operands[updateFirst + steps];
            for (let idx = updateFirst + steps - 1; idx >= updateFirst; idx--) {
              const step = operands[idx];
              if (kinds[step] !== CODE_KINDS.FieldStep) {
                const stepFirst = firsts[step];
                const stepCount = counts[step];
                if (sp + stepCount > stackCap) {
                  stack = growStack(sp + stepCount);
                  stackCap = stack.length;
                }
                for (let arg = stepFirst + stepCount - 1; arg >= stepFirst; arg--) {
                  stack[sp++] = operands[arg];
                }
              }
            }
          }
          node = operands[first];
          continue;
        }
        if (kind === CODE_KINDS.FunctionConstruction || kind === CODE_KINDS.Exists) {
          const bodySlot = first + count - 1;
          walkSp = sp;
          for (let slot = first; slot < bodySlot; slot++) {
            walk(operands[firsts[operands[slot]]]);
          }
          const savedDepth = localDepth;
          for (let slot = first; slot < bodySlot; slot++) pushLocal(names[operands[slot]]);
          walk(operands[bodySlot]);
          unwindLocals(savedDepth);
          stack = cache.walkStack;
          stackCap = stack.length;
          if (sp === baseSp) break;
          node = stack[--sp];
          continue;
        }
        if (count === 1) {
          node = operands[first];
          continue;
        }
        if (count > 1) {
          const extra = count - 1;
          if (sp + extra > stackCap) {
            stack = growStack(sp + extra);
            stackCap = stack.length;
          }
          for (let slot = first + extra; slot > first; slot--) stack[sp++] = operands[slot];
          node = operands[first];
          continue;
        }
        if (sp === baseSp) break;
        node = stack[--sp];
      }
      walkSp = baseSp;
    };
    const defNode = stored.definitionNodes[tree];
    const defFirst = firsts[defNode];
    const paramCount = counts[defNode] - 1;
    for (let p = 0; p < paramCount; p++) pushLocal(names[operands[defFirst + p]]);
    walk(stored.bodyNodes[tree]);
    unwindLocals(0);
    return true;
  };
  return (definition: Definition, onDefinition: (target: Definition) => void) => {
    if (definition.kind === "Operator") {
      const lazyStored = getLazyStoredBody(definition);
      if (
        lazyStored !== undefined &&
        scanLazyStored(lazyStored.stored, lazyStored.tree, onDefinition)
      ) {
        return;
      }
    }
    const referenced = getReferencedDefinitions(getDefinitionExpressions(definition), environment);
    for (let index = 0; index < referenced.length; index++) onDefinition(referenced[index]);
  };
};

const WIDE_CHARACTER = /[\u0100-\uffff]/;

const DESERIALIZERS = new Set(["JsonDeserialize", "ndJsonDeserialize"]);

export const isWideString = (text: string) => WIDE_CHARACTER.test(text);

export const isDeserializer = (name: string) => DESERIALIZERS.has(name);

interface PendingChildren {
  children: readonly Expression[];
  next: number;
  parent: PendingChildren | undefined;
}

type ResolveName = (name: string) => string;

const isWideExpression = (
  root: Expression,
  checked: Set<Expression>,
  resolveName: ResolveName | undefined,
) => {
  let expression = root;
  let pending: PendingChildren | undefined;
  for (;;) {
    if (expression.kind === "String") {
      if (isWideString(expression.value)) return true;
    } else if (expression.kind === "Identifier") {
      if (resolveName && isDeserializer(resolveName(expression.name))) return true;
    } else if (expression.kind === "Selection") {
      const selected = expression.expression;
      if (!checked.has(selected)) {
        checked.add(selected);
        expression = selected;
        continue;
      }
    } else {
      if (
        expression.kind === "Apply" &&
        isDeserializer(resolveName ? resolveName(expression.operator) : expression.operator)
      )
        return true;
      const children = getChildren(expression);
      if (children.length > 0) {
        if (children.length > 1) pending = { children, next: 1, parent: pending };
        expression = children[0];
        continue;
      }
    }
    if (pending === undefined) return false;
    expression = pending.children[pending.next++];
    if (pending.next === pending.children.length) pending = pending.parent;
  }
};

export const isWideDefinition = (
  definition: Definition,
  checked: Set<Expression>,
  resolveName?: ResolveName,
) =>
  isWideExpression(definition.body, checked, resolveName) ||
  (definition.kind === "Function" &&
    definition.bounds.some((bound) => isWideExpression(bound.set, checked, resolveName)));

const OVERRIDDEN_EDGE = 1;
const LEVEL_EDGE = 2;
const BOUND_EDGE = 4;
const SUBSTITUTE_EDGE = 8;

export interface PreparedFacts {
  row: Uint32Array;
  names: string[];
  edgeFlags: Uint8Array;
  owners: Int32Array;
  letParents: Int32Array;
  letEffects: Uint32Array;
  isWide: boolean;
}

export interface PackedPreparedFacts {
  words: number;
  definitionSlots: ReadonlyMap<string, number>;
  rows: Uint32Array;
  isWide: Uint8Array;
  calleeNames: readonly string[];
  edgeStarts: Int32Array;
  edgeNameIds: Int32Array;
  edgeFlags: Uint8Array;
  owners: Int32Array;
  letStarts: Int32Array;
  letParents: Int32Array;
  letEffects: Uint32Array;
}

export interface PreparedFactsTable {
  packs: readonly PackedPreparedFacts[];
  entries: ReadonlyMap<Definition, number>;
}

class PackedFactsMap extends Map<string, PreparedFacts> {
  readonly pack: PackedPreparedFacts;
  #entries: (PreparedFacts | undefined)[] | undefined;

  constructor(pack: PackedPreparedFacts) {
    super();
    this.pack = pack;
  }

  #getSlot(slot: number): PreparedFacts {
    this.#entries ??= Array.from({ length: this.pack.isWide.length });
    const existing = this.#entries[slot];
    if (existing !== undefined) return existing;
    const pack = this.pack;
    const edgeStart = pack.edgeStarts[slot];
    const edgeEnd = pack.edgeStarts[slot + 1];
    const names: string[] = [];
    for (let index = edgeStart; index < edgeEnd; index++) {
      names.push(pack.calleeNames[pack.edgeNameIds[index]]);
    }
    const letStart = pack.letStarts[slot];
    const letEnd = pack.letStarts[slot + 1];
    const entry: PreparedFacts = {
      row: pack.rows.subarray(slot * pack.words, (slot + 1) * pack.words),
      names,
      edgeFlags: pack.edgeFlags.subarray(edgeStart, edgeEnd),
      owners: pack.owners.subarray(edgeStart, edgeEnd),
      letParents: pack.letParents.subarray(letStart, letEnd),
      letEffects: pack.letEffects.subarray(letStart, letEnd),
      isWide: pack.isWide[slot] === 1,
    };
    this.#entries[slot] = entry;
    return entry;
  }

  override get size() {
    return this.pack.definitionSlots.size;
  }

  override has(name: string) {
    return this.pack.definitionSlots.has(name);
  }

  override get(name: string) {
    const slot = this.pack.definitionSlots.get(name);
    return slot === undefined ? undefined : this.#getSlot(slot);
  }

  #getAll() {
    const all = new Map<string, PreparedFacts>();
    for (const [name, slot] of this.pack.definitionSlots) all.set(name, this.#getSlot(slot));
    return all;
  }

  override forEach(
    callback: (value: PreparedFacts, key: string, map: Map<string, PreparedFacts>) => void,
  ) {
    for (const [key, value] of this.#getAll()) callback(value, key, this);
  }

  override entries() {
    return this.#getAll().entries();
  }

  override keys() {
    return this.pack.definitionSlots.keys();
  }

  override values() {
    return this.#getAll().values();
  }

  override [Symbol.iterator]() {
    return this.entries();
  }
}

export const createPackedFactsMap = (
  pack: PackedPreparedFacts,
): ReadonlyMap<string, PreparedFacts> => new PackedFactsMap(pack);

export const getPackedPreparedFacts = (
  facts: ReadonlyMap<string, PreparedFacts> | undefined,
): PackedPreparedFacts | undefined => (facts instanceof PackedFactsMap ? facts.pack : undefined);

const PACK_SLOT_BITS = 20;
const PACK_SLOT_MASK = (1 << PACK_SLOT_BITS) - 1;

export const packPreparedFacts = (
  definitions: readonly Definition[],
  environment: DefinitionNames,
  words: number,
): PackedPreparedFacts => {
  const count = definitions.length;
  const definitionSlots = new Map<string, number>();
  const rows = new Uint32Array(count * words);
  const isWide = new Uint8Array(count);
  const calleeNames: string[] = [];
  const calleeNameIds = new Map<string, number>();
  const edgeStarts = new Int32Array(count + 1);
  const edgeNameIds: number[] = [];
  const edgeFlags: number[] = [];
  const owners: number[] = [];
  const letStarts = new Int32Array(count + 1);
  const letParents: number[] = [];
  const letEffects: number[] = [];
  const getCalleeNameId = (name: string) => {
    const known = calleeNameIds.get(name);
    if (known !== undefined) return known;
    const nextId = calleeNames.length;
    calleeNameIds.set(name, nextId);
    calleeNames.push(name);
    return nextId;
  };
  for (let slot = 0; slot < count; slot++) {
    const definition = definitions[slot];
    definitionSlots.set(definition.name, slot);
    edgeStarts[slot] = edgeNameIds.length;
    letStarts[slot] = letParents.length;
    const lets: LetColumns = { numbers: new Map(), parents: [], effects: [] };
    const local = collectLocalFacts(
      getFactExpressions(definition, environment),
      environment,
      words,
      lets,
    );
    rows.set(local.row, slot * words);
    isWide[slot] = isWideDefinition(definition, new Set()) ? 1 : 0;
    for (let index = 0; index < local.names.length; index++) {
      edgeNameIds.push(getCalleeNameId(local.names[index]));
      edgeFlags.push(local.edgeFlags[index] & (LEVEL_EDGE | BOUND_EDGE));
      owners.push(local.owners[index]);
    }
    const replaced = local.replacedReferences;
    for (let index = 0; index < replaced.length; index++) {
      const reference = replaced[index];
      edgeNameIds.push(getCalleeNameId(reference.name));
      edgeFlags.push(reference.flags);
      owners.push(reference.owner);
    }
    for (let index = 0; index < lets.parents.length; index++) {
      letParents.push(lets.parents[index]);
      letEffects.push(lets.effects[index]);
    }
  }
  edgeStarts[count] = edgeNameIds.length;
  letStarts[count] = letParents.length;
  return {
    words,
    definitionSlots,
    rows,
    isWide,
    calleeNames,
    edgeStarts,
    edgeNameIds: Int32Array.from(edgeNameIds),
    edgeFlags: Uint8Array.from(edgeFlags),
    owners: Int32Array.from(owners),
    letStarts,
    letParents: Int32Array.from(letParents),
    letEffects: Uint32Array.from(letEffects),
  };
};

interface ResolvedPack {
  calleeIds: Int32Array;
  extraFlags: Uint8Array;
}

const resolvePreparedPack = (
  pack: PackedPreparedFacts,
  environment: DefinitionNames,
  ids: ReadonlyMap<Definition, number>,
  extraIds: ReadonlyMap<Definition, number>,
  hasExtraReplaced: boolean,
): ResolvedPack => {
  const names = pack.calleeNames;
  const count = names.length;
  const calleeIds = new Int32Array(count);
  const extraFlags = new Uint8Array(count);
  const hasSubstitutions = environment.substitutions.size > 0;
  const hasConstants = environment.constants.size > 0;
  for (let nameIndex = 0; nameIndex < count; nameIndex++) {
    const name = names[nameIndex];
    const target = hasSubstitutions ? (environment.substitutions.get(name) ?? name) : name;
    const callee = getAnalyzedDefinition(environment, target);
    if (callee !== undefined) {
      calleeIds[nameIndex] = ids.get(callee) ?? -1;
      extraFlags[nameIndex] =
        (hasConstants && environment.constants.has(name) ? OVERRIDDEN_EDGE : 0) |
        (hasSubstitutions && environment.substitutions.has(name) ? SUBSTITUTE_EDGE : 0);
    } else if (hasExtraReplaced) {
      const replaced = environment.replacedDefinitions.get(target);
      const extraId = replaced === undefined ? undefined : extraIds.get(replaced);
      calleeIds[nameIndex] = extraId === undefined ? -1 : -(extraId + 2);
    } else {
      calleeIds[nameIndex] = -1;
    }
  }
  return { calleeIds, extraFlags };
};

interface EdgeLists {
  starts: Int32Array;
  targets: Int32Array;
}

interface SccOrder {
  component: Int32Array;
  nodes: Int32Array;
  componentStarts: Int32Array;
  componentCount: number;
}

const computeSccOrder = (edges: EdgeLists): SccOrder => {
  const count = edges.starts.length - 1;
  const starts = edges.starts;
  const targets = edges.targets;
  const index = new Int32Array(count).fill(-1);
  const lowLink = new Int32Array(count);
  const component = new Int32Array(count).fill(-1);
  const stack = new Int32Array(count);
  const frameNodes = new Int32Array(count);
  const framePositions = new Int32Array(count);
  const nodes = new Int32Array(count);
  const componentStarts = new Int32Array(count + 1);
  let stackTop = 0;
  let frameTop = 0;
  let nextIndex = 0;
  let componentCount = 0;
  let nodeOffset = 0;
  for (let root = 0; root < count; root++) {
    if (index[root] !== -1) continue;
    frameNodes[frameTop] = root;
    framePositions[frameTop] = starts[root];
    frameTop++;
    index[root] = lowLink[root] = nextIndex++;
    stack[stackTop++] = root;
    while (frameTop > 0) {
      const node = frameNodes[frameTop - 1];
      const edge = framePositions[frameTop - 1];
      if (edge < starts[node + 1]) {
        framePositions[frameTop - 1] = edge + 1;
        const callee = targets[edge];
        if (callee < 0) continue;
        if (index[callee] === -1) {
          frameNodes[frameTop] = callee;
          framePositions[frameTop] = starts[callee];
          frameTop++;
          index[callee] = lowLink[callee] = nextIndex++;
          stack[stackTop++] = callee;
        } else if (component[callee] === -1) {
          const calleeIndex = index[callee];
          if (calleeIndex < lowLink[node]) lowLink[node] = calleeIndex;
        }
        continue;
      }
      frameTop--;
      if (frameTop > 0) {
        const caller = frameNodes[frameTop - 1];
        if (lowLink[node] < lowLink[caller]) lowLink[caller] = lowLink[node];
      }
      if (lowLink[node] !== index[node]) continue;
      componentStarts[componentCount] = nodeOffset;
      for (;;) {
        const member = stack[--stackTop];
        component[member] = componentCount;
        nodes[nodeOffset++] = member;
        if (member === node) break;
      }
      componentCount++;
    }
  }
  componentStarts[componentCount] = nodeOffset;
  return { component, nodes, componentStarts, componentCount };
};

const closeMultiWord = (
  local: Uint32Array,
  words: number,
  edges: EdgeLists,
  scc: SccOrder,
  mask: number,
) => {
  const closed = local.slice();
  const starts = edges.starts;
  const targets = edges.targets;
  const component = scc.component;
  const nodes = scc.nodes;
  const componentStarts = scc.componentStarts;
  for (let comp = 0; comp < scc.componentCount; comp++) {
    const start = componentStarts[comp];
    const end = componentStarts[comp + 1];
    const first = nodes[start];
    const firstBase = first * words;
    for (let position = start; position < end; position++) {
      const member = nodes[position];
      if (member !== first) {
        const memberBase = member * words;
        closed[firstBase] |= closed[memberBase] & mask;
        for (let word = 1; word < words; word++)
          closed[firstBase + word] |= closed[memberBase + word];
      }
      for (let edge = starts[member]; edge < starts[member + 1]; edge++) {
        const callee = targets[edge];
        if (callee < 0 || component[callee] === comp) continue;
        const calleeBase = callee * words;
        closed[firstBase] |= closed[calleeBase] & mask;
        for (let word = 1; word < words; word++)
          closed[firstBase + word] |= closed[calleeBase + word];
      }
    }
    for (let position = start + 1; position < end; position++) {
      const memberBase = nodes[position] * words;
      closed[memberBase] |= closed[firstBase] & mask;
      for (let word = 1; word < words; word++)
        closed[memberBase + word] |= closed[firstBase + word];
    }
  }
  return closed;
};

const PURITY_MASK =
  IMPURE |
  REPEATED_EFFECT |
  STREAMED |
  RANDOM |
  TLC_EVAL |
  LEVEL_READ |
  TRACE_READ |
  NON_PRINT_EFFECT;
const EFFECT_MASK = REPEATED_EFFECT | RANDOM;
// TLC streams a fresh \cup or UNION as it streams the startup value.
const SHOWN_MASK = IMPURE | REPEATED_EFFECT | RANDOM | TLC_EVAL;

const collectEdges = (
  definition: Definition,
  environment: DefinitionNames,
  words: number,
  lets: LetColumns,
  addEdge: (callee: Definition, flags: number, owner: number) => void,
  addReplacedEdge?: (callee: Definition) => void,
) => {
  const facts = collectLocalFacts(
    getFactExpressions(definition, environment),
    environment,
    words,
    lets,
  );
  for (let edge = 0; edge < facts.callees.length; edge++)
    addEdge(facts.callees[edge], facts.edgeFlags[edge], facts.owners[edge]);
  if (addReplacedEdge !== undefined && facts.replacedReferences.length > 0) {
    const hasSubstitutions = environment.substitutions.size > 0;
    for (let index = 0; index < facts.replacedReferences.length; index++) {
      const name = facts.replacedReferences[index].name;
      const target = hasSubstitutions ? (environment.substitutions.get(name) ?? name) : name;
      const replaced = environment.replacedDefinitions.get(target);
      if (replaced !== undefined) addReplacedEdge(replaced);
    }
  }
  return facts.row;
};
const READ_MASK = NONCONSTANT | READS_IMPURE;
const STARTUP_MASK = NONCONSTANT | ABOVE_CONSTANT_BOUND;

const isEvaluatedOnce = (definition: Definition, flags: number) =>
  definition.kind === "Operator" && definition.params.length === 0 && (flags & STARTUP_MASK) === 0;

export interface LetOwners {
  has(definition: Definition): boolean;
  get(definition: Definition): Definition | undefined;
  set(definition: Definition, owner: Definition): unknown;
}

export class LazyLetOwners implements LetOwners {
  private readonly owners = new WeakMap<Definition, Definition>();
  private pending: Definition[] = [];

  defer(definition: Definition): void {
    this.pending.push(definition);
  }

  private flush(): void {
    const pending = this.pending;
    const count = pending.length;
    if (count === 0) return;
    this.pending = [];
    const owners = this.owners;
    for (let index = 0; index < count; index++) {
      noteLetOwners(pending[index], owners);
    }
  }

  has(definition: Definition): boolean {
    if (this.owners.has(definition)) return true;
    if (this.pending.length === 0) return false;
    this.flush();
    return this.owners.has(definition);
  }

  get(definition: Definition): Definition | undefined {
    const found = this.owners.get(definition);
    if (found !== undefined || this.pending.length === 0) return found;
    this.flush();
    return this.owners.get(definition);
  }

  set(definition: Definition, owner: Definition): this {
    this.owners.set(definition, owner);
    return this;
  }
}

export const noteLetOwners = (definition: Definition, letOwners: LetOwners) => {
  if (isPureConstantLazyDefinition(definition)) return;
  const visit = (node: Expression): void => {
    if (node.kind === "Let") {
      const definitions = node.definitions;
      for (let index = 0; index < definitions.length; index++) {
        const inner = definitions[index];
        letOwners.set(inner, definition);
        forEachDefinitionExpression(inner, visit);
      }
      visit(node.body);
      return;
    }
    forEachChild(node, visit);
  };
  forEachDefinitionExpression(definition, visit);
};

const collectLetDefinitions = (
  definition: Definition,
  environment: DefinitionNames,
  words: number,
) => {
  const lets: LetColumns = { numbers: new Map(), parents: [], effects: [] };
  collectLocalFacts(getFactExpressions(definition, environment), environment, words, lets);
  const numbered: (Definition | undefined)[] = Array.from({ length: lets.parents.length });
  for (const [inner, number] of lets.numbers) {
    numbered[number] = inner;
  }
  return numbered;
};

export interface LocalFacts {
  rows: Uint32Array;
  edgeStarts: Int32Array;
  callees: Int32Array;
  edgeFlags: Uint8Array;
  owners: Int32Array;
  letStarts: Int32Array;
  letParents: Int32Array;
  letEffects: Uint32Array;
}

interface StoredTextTable {
  readonly collect: (id: number, tree: number) => void;
  readonly collectExtra: (tree: number, onTarget: (targetId: number) => void) => number;
}

export interface CachedFactsImage {
  readonly definitionCount: number;
  readonly words: number;
  readonly local: Uint32Array;
  readonly rows: Uint32Array;
  readonly effects: Uint32Array;
  readonly letStarts: Int32Array;
  readonly letEffects: Uint32Array;
  readonly shownExcept: Uint8Array | null;
  readonly hasTlcEval: boolean;
  readonly hasEffectful: boolean;
}

class DefinitionIdMap implements ReadonlyMap<Definition, number> {
  readonly #own = new Map<Definition, number>();
  readonly #prefix: Definition[] = [];
  readonly #suffix: Definition[] = [];
  #lazyGroup: LazyBodies | undefined = undefined;
  #lazyDefs: readonly Definition[] | undefined = undefined;
  #lazyMeta: LazyDefinitionList | undefined = undefined;
  #lazyBase = -1;
  #lazyLen = 0;
  #lazyTreeToId: Int32Array | undefined = undefined;
  #lazyIdToPos: Int32Array | undefined = undefined;
  #lazyPosToId: Int32Array | undefined = undefined;
  #lazyExtraIds: number[] | undefined = undefined;
  #ownHasLazy = false;
  #totalLen = 0;
  #definitionsView: Definition[] | undefined = undefined;

  getDefinitions(): Definition[] {
    if (this.#definitionsView !== undefined) return this.#definitionsView;
    const lazyDefs = this.#lazyDefs;
    if (lazyDefs === undefined) {
      this.#definitionsView = this.#prefix;
      return this.#prefix;
    }
    const prefix = this.#prefix;
    const suffix = this.#suffix;
    const base = this.#lazyBase;
    const end = base + this.#lazyLen;
    const idToPos = this.#lazyIdToPos;
    this.#definitionsView = createLazyArrayProxy(this.#totalLen, (index) => {
      if (index < base) return prefix[index];
      if (index < end) {
        const offset = index - base;
        return lazyDefs[idToPos !== undefined ? idToPos[offset] : offset];
      }
      return suffix[index - end];
    });
    return this.#definitionsView;
  }

  getLazyGroup(): LazyBodies | undefined {
    return this.#lazyGroup;
  }

  getLazyBase(): number {
    return this.#lazyBase;
  }

  getLazyLen(): number {
    return this.#lazyLen;
  }

  getLazyExtraIds(): readonly number[] | undefined {
    return this.#lazyExtraIds;
  }

  getLazyIdAtPos(group: LazyBodies, pos: number): number {
    if (this.#lazyGroup !== group || this.#lazyDefs === undefined) return -1;
    const posToId = this.#lazyPosToId;
    if (posToId !== undefined) return pos >= 0 && pos < posToId.length ? posToId[pos] : -1;
    return pos >= 0 && pos < this.#lazyLen ? this.#lazyBase + pos : -1;
  }

  getLazyTreeAtId(id: number): number {
    const offset = id - this.#lazyBase;
    const pos = this.#lazyIdToPos !== undefined ? this.#lazyIdToPos[offset] : offset;
    const map = this.#lazyMeta?.map;
    return map === undefined ? pos : map[pos];
  }

  getLazyTreeToId(): Int32Array | undefined {
    return this.#lazyTreeToId;
  }

  canAddLazyLayer(): boolean {
    return this.#lazyGroup === undefined && !this.#ownHasLazy;
  }

  addLazyLayer(
    meta: LazyDefinitionList,
    defs: readonly Definition[],
    deleted: ReadonlySet<string> | undefined,
  ): boolean {
    if (!this.canAddLazyLayer()) return false;
    let deletedIndices: Set<number> | undefined;
    if (deleted !== undefined && deleted.size > 0) {
      const table = getDefinitionNameTable(defs);
      if (table.uniqueCount !== defs.length) return false;
      deletedIndices = new Set<number>();
      for (const name of deleted) {
        const idx = table.getIndex(name);
        if (idx !== -1) deletedIndices.add(idx);
      }
    }
    const base = this.#totalLen;
    if (meta.map === undefined && (deletedIndices === undefined || deletedIndices.size === 0)) {
      this.#lazyGroup = meta.lazyBodies;
      this.#lazyDefs = defs;
      this.#lazyMeta = meta;
      this.#lazyBase = base;
      this.#lazyLen = defs.length;
      this.#totalLen += defs.length;
      return true;
    }
    const totalDefs = defs.length;
    const maxKept = totalDefs - (deletedIndices?.size ?? 0);
    const idToPos = new Int32Array(maxKept);
    const treeToId = new Int32Array(meta.treeCount).fill(-1);
    const posToId = new Int32Array(totalDefs).fill(-1);
    const map = meta.map;
    const extraDefs = meta.extraDefs;
    const extraIds: number[] = [];
    let kept = 0;
    for (let pos = 0; pos < totalDefs; pos++) {
      if (deletedIndices !== undefined && deletedIndices.has(pos)) continue;
      const m = map === undefined ? pos : map[pos];
      if (m >= 0) {
        const id = base + kept;
        idToPos[kept++] = pos;
        posToId[pos] = id;
        treeToId[m] = id;
      } else {
        const extraDef = extraDefs[-m - 1];
        if (this.#own.has(extraDef)) continue;
        const id = base + kept;
        idToPos[kept++] = pos;
        posToId[pos] = id;
        this.#own.set(extraDef, id);
        extraIds.push(id);
      }
    }
    this.#lazyGroup = meta.lazyBodies;
    this.#lazyDefs = defs;
    this.#lazyMeta = meta;
    this.#lazyBase = base;
    this.#lazyLen = kept;
    this.#lazyTreeToId = treeToId;
    this.#lazyIdToPos = idToPos;
    this.#lazyPosToId = posToId;
    this.#lazyExtraIds = extraIds;
    this.#totalLen += kept;
    return true;
  }

  add(definition: Definition): void {
    const group = getLazyBodiesGroup(definition);
    if (this.#lazyDefs === undefined && group !== undefined) {
      const tree = getLazyBodiesTree(definition, group);
      if (
        this.#lazyGroup === undefined &&
        tree === 0 &&
        (!this.#ownHasLazy || !this.#own.has(definition))
      ) {
        this.#lazyGroup = group;
        this.#lazyBase = this.#totalLen;
        this.#lazyLen = 1;
        this.#prefix.push(definition);
        this.#totalLen++;
        return;
      }
      if (
        this.#lazyGroup === group &&
        tree === this.#lazyLen &&
        (!this.#ownHasLazy || !this.#own.has(definition))
      ) {
        this.#lazyLen++;
        this.#prefix.push(definition);
        this.#totalLen++;
        return;
      }
    }
    if (!this.has(definition)) {
      if (group !== undefined) this.#ownHasLazy = true;
      this.#own.set(definition, this.#totalLen);
      if (this.#lazyDefs === undefined) this.#prefix.push(definition);
      else this.#suffix.push(definition);
      this.#totalLen++;
    }
  }

  get size(): number {
    return this.#totalLen;
  }

  get(definition: Definition): number | undefined {
    const group = this.#lazyGroup;
    if (group !== undefined) {
      const tree = getLazyBodiesTree(definition, group);
      if (tree >= 0) {
        const treeToId = this.#lazyTreeToId;
        if (treeToId !== undefined) {
          if (tree < treeToId.length) {
            const id = treeToId[tree];
            if (id !== -1) return id;
          }
        } else if (tree < this.#lazyLen) {
          if (this.#lazyDefs !== undefined) return this.#lazyBase + tree;
          const id = this.#lazyBase + tree;
          if (this.#prefix[id] === definition) return id;
        }
      }
    }
    return this.#own.get(definition);
  }

  has(definition: Definition): boolean {
    const group = this.#lazyGroup;
    if (group !== undefined) {
      const tree = getLazyBodiesTree(definition, group);
      if (tree >= 0) {
        const treeToId = this.#lazyTreeToId;
        if (treeToId !== undefined) {
          if (tree < treeToId.length && treeToId[tree] !== -1) return true;
        } else if (tree < this.#lazyLen) {
          if (this.#lazyDefs !== undefined) return true;
          if (this.#prefix[this.#lazyBase + tree] === definition) return true;
        }
      }
    }
    return this.#own.has(definition);
  }

  *keys(): MapIterator<Definition> {
    const defs = this.getDefinitions();
    for (let i = 0; i < defs.length; i++) yield defs[i];
  }

  *values(): MapIterator<number> {
    const len = this.#totalLen;
    for (let i = 0; i < len; i++) yield i;
  }

  *entries(): MapIterator<[Definition, number]> {
    const defs = this.getDefinitions();
    for (let i = 0; i < defs.length; i++) yield [defs[i], i];
  }

  [Symbol.iterator](): MapIterator<[Definition, number]> {
    return this.entries();
  }

  forEach(
    callback: (value: number, key: Definition, map: ReadonlyMap<Definition, number>) => void,
    thisArg?: unknown,
  ): void {
    const defs = this.getDefinitions();
    for (let i = 0; i < defs.length; i++) callback.call(thisArg, i, defs[i], this);
  }
}

export const createDefinitionFacts = (
  environment: DefinitionNames,
  assumptions: Expression[],
  prepared?: PreparedFactsTable | ReadonlyMap<Definition, PreparedFacts>,
  letOwners: readonly LetOwners[] = [],
  shared?: LocalFacts,
  onLocalFacts?: (local: LocalFacts) => void,
  cachedFacts?: CachedFactsImage,
  onCachedFacts?: (facts: CachedFactsImage) => void,
): DefinitionFacts => {
  const ids = new DefinitionIdMap();
  const envDefs = environment.definitions as Map<string, Definition> & {
    forEachValue?: (visit: (definition: Definition) => void) => void;
    forEachOwnAndLayers?: (
      visitDef: (definition: Definition) => void,
      visitLayer: (
        definitions: readonly Definition[],
        deleted: ReadonlySet<string> | undefined,
      ) => void,
    ) => void;
  };
  if (envDefs.forEachOwnAndLayers !== undefined) {
    envDefs.forEachOwnAndLayers(
      (definition) => {
        ids.add(definition);
      },
      (layerDefs, deleted) => {
        const meta = getLazyDefinitionList(layerDefs);
        if (meta !== undefined && ids.addLazyLayer(meta, layerDefs, deleted)) {
          return;
        }
        if (deleted === undefined || deleted.size === 0) {
          for (let j = 0; j < layerDefs.length; j++) ids.add(layerDefs[j]);
        } else {
          for (let j = 0; j < layerDefs.length; j++) {
            const def = layerDefs[j];
            if (!deleted.has(def.name)) ids.add(def);
          }
        }
      },
    );
  } else if (envDefs.forEachValue !== undefined) {
    envDefs.forEachValue((definition) => {
      ids.add(definition);
    });
  } else {
    for (const definition of environment.definitions.values()) {
      ids.add(definition);
    }
  }
  for (const name of environment.replacedDefinitions.keys()) {
    if (environment.builtins.get(name)?.isReplacedBodyAnalyzed === true) {
      const replaced = environment.replacedDefinitions.get(name);
      if (replaced !== undefined) ids.add(replaced);
    }
  }
  const definitions = ids.getDefinitions();
  const getLazyIdAtPos = (group: LazyBodies, pos: number) => ids.getLazyIdAtPos(group, pos);
  const lazyGroupRef = ids.getLazyGroup();
  const lazyBaseRef = ids.getLazyBase();
  const lazyEndRef = lazyBaseRef >= 0 ? lazyBaseRef + ids.getLazyLen() : -1;
  const isLazyStoredId =
    lazyGroupRef !== undefined && lazyGroupRef.moduleName === "ProgramCode"
      ? (id: number) => id >= lazyBaseRef && id < lazyEndRef
      : undefined;
  const words = 1 + ((environment.variables.length + 31) >>> 5);
  if (
    cachedFacts !== undefined &&
    cachedFacts.definitionCount === definitions.length &&
    cachedFacts.words === words
  ) {
    const cachedLocal = cachedFacts.local;
    const cachedRows = cachedFacts.rows;
    const cachedEffects = cachedFacts.effects;
    const cachedLetStarts = cachedFacts.letStarts;
    const cachedLetEffects = cachedFacts.letEffects;
    const cachedShown = cachedFacts.shownExcept;
    const preparedLets: ((Definition | undefined)[] | undefined)[] = [];
    const getPreparedLetNumber = (definition: Definition) => {
      const owner = letOwners.find((noted) => noted.has(definition))?.get(definition);
      const id = owner === undefined ? undefined : ids.get(owner);
      if (owner === undefined || id === undefined || cachedLetStarts[id] === -1) return undefined;
      const position = (preparedLets[id] ??= collectLetDefinitions(
        owner,
        environment,
        words,
      )).indexOf(definition);
      return position === -1 ? undefined : cachedLetStarts[id] + position;
    };
    const getLetEffects = (definition: Definition) => {
      if (ids.has(definition)) return undefined;
      const number = getPreparedLetNumber(definition);
      return number === undefined ? undefined : cachedLetEffects[number];
    };
    const getShownExcept = (definition: Definition): boolean | undefined => {
      if (cachedShown === null) return undefined;
      const id = ids.get(definition);
      return id === undefined ? undefined : cachedShown[id] === 1;
    };
    const getFastStartupStatus = (id: number): 0 | 1 | 2 => {
      const flags = cachedRows[id * words];
      if ((flags & ABOVE_CONSTANT_BOUND) !== 0) return 0;
      if ((flags & EFFECT_MASK) !== 0) return 2;
      return cachedShown !== null && cachedShown[id] === 0 ? 1 : 2;
    };
    const varying = collectReachedBodies(definitions, assumptions, environment, {
      ids,
      effects: cachedEffects,
      rows: cachedRows,
      local: cachedLocal,
      words,
      lazyGroup: ids.getLazyGroup(),
      lazyBase: ids.getLazyBase(),
      lazyEnd: ids.getLazyBase() >= 0 ? ids.getLazyBase() + ids.getLazyLen() : -1,
      lazyExtraIds: ids.getLazyExtraIds(),
    });
    const hasEffectfulValue = varying.hasEffectfulValue;
    let replayed: Definition[] | undefined;
    return {
      ids,
      definitions,
      getLazyIdAtPos,
      isLazyStoredId,
      rows: cachedRows,
      words,
      hasTlcEval: cachedFacts.hasTlcEval,
      hasEffectful: cachedFacts.hasEffectful,
      getShownExcept,
      isFastDeferrableStartup: (id) => getFastStartupStatus(id) !== 2,
      getFastStartupStatus,
      getLetEffects,
      getReplayedDefinitions: () => {
        if (replayed === undefined) {
          replayed = [];
          for (let id = 0; id < definitions.length; id++) {
            if ((cachedRows[id * words] & EFFECT_FLAGS.replayed) !== 0) {
              replayed.push(definitions[id]);
            }
          }
        }
        return replayed;
      },
      isVaryingBody: (body) =>
        varying.bodies.has(body) ||
        (hasEffectfulValue && varying.getWalked().parameterBodies.has(body)),
      isStreamedBody: (body) => varying.getWalked().streamedBodies.has(body),
    };
  }
  const local = new Uint32Array(definitions.length * words);
  const localImpurity = new Uint32Array(definitions.length);
  const lets: LetColumns = {
    numbers: new Map(),
    parents: shared === undefined ? [] : Array.from(shared.letParents),
    effects: shared === undefined ? [] : Array.from(shared.letEffects),
  };
  const letStarts = shared?.letStarts ?? new Int32Array(definitions.length).fill(-1);
  const extraReplaced: Definition[] = [];
  const extraIds = new Map<Definition, number>();
  if (shared === undefined) {
    for (const replaced of environment.replacedDefinitions.values()) {
      if (!ids.has(replaced) && !extraIds.has(replaced)) {
        extraIds.set(replaced, definitions.length + extraReplaced.length);
        extraReplaced.push(replaced);
      }
    }
  }
  const extraCallers: number[] = [];
  const extraTargets: number[] = [];
  const preparedTable = prepared !== undefined && "packs" in prepared ? prepared : undefined;
  const preparedMap = prepared !== undefined && !("packs" in prepared) ? prepared : undefined;
  const resolvedPacks: ResolvedPack[] = [];
  if (shared === undefined && preparedTable !== undefined && preparedTable.packs.length > 0) {
    const hasExtraReplaced = extraReplaced.length > 0;
    for (let packIndex = 0; packIndex < preparedTable.packs.length; packIndex++) {
      resolvedPacks.push(
        resolvePreparedPack(
          preparedTable.packs[packIndex],
          environment,
          ids,
          extraIds,
          hasExtraReplaced,
        ),
      );
    }
  }
  let getStoredTableForExtra: ((stored: LazyStoredCode) => StoredTextTable) | undefined;
  const collectLocalEdges = () => {
    const letFirsts = new Int32Array(definitions.length);
    const edgeStarts = new Int32Array(definitions.length + 1);
    let edgeCapacity = Math.max(256, definitions.length * 4);
    let calleesBuf = new Int32Array(edgeCapacity);
    let edgeFlagsBuf = new Uint8Array(edgeCapacity);
    let ownersBuf = new Int32Array(edgeCapacity);
    let edgeCount = 0;
    const inlineSeenStamp = new Int32Array(definitions.length).fill(-1);
    const growEdges = () => {
      edgeCapacity *= 2;
      const nextCallees = new Int32Array(edgeCapacity);
      nextCallees.set(calleesBuf);
      calleesBuf = nextCallees;
      const nextFlags = new Uint8Array(edgeCapacity);
      nextFlags.set(edgeFlagsBuf);
      edgeFlagsBuf = nextFlags;
      const nextOwners = new Int32Array(edgeCapacity);
      nextOwners.set(ownersBuf);
      ownersBuf = nextOwners;
    };
    const pushEdge = (calleeId: number, flags: number, edgeOwner: number) => {
      if (edgeCount === edgeCapacity) growEdges();
      calleesBuf[edgeCount] = calleeId;
      edgeFlagsBuf[edgeCount] = flags;
      ownersBuf[edgeCount] = edgeOwner;
      edgeCount++;
    };
    const addEdge = (callee: Definition, flags: number, owner: number) => {
      pushEdge(ids.get(callee) ?? -1, flags, owner);
    };
    const hasExtraReplaced = extraReplaced.length > 0;
    const preparedEntries = preparedTable?.entries;
    const preparedPacks = preparedTable?.packs;
    const hasPreparedMap = preparedMap !== undefined && preparedMap.size > 0;
    const hasSubstitutions = environment.substitutions.size > 0;
    const hasConstants = environment.constants.size > 0;
    const hasVariables = environment.variableIndex.size > 0;
    const hasOriginalNames = environment.originalNames.size > 0;
    const hasTheorems = environment.theorems.size > 0;
    let storedTables: Map<LazyStoredCode, StoredTextTable> | undefined;
    let lastStored: LazyStoredCode | undefined;
    let lastTable: StoredTextTable | undefined;
    let localTextIds = new Int32Array(256);
    const getStoredTextTable = (stored: LazyStoredCode): StoredTextTable => {
      if (stored === lastStored && lastTable !== undefined) return lastTable;
      storedTables ??= new Map();
      const existing = storedTables.get(stored);
      if (existing !== undefined) {
        lastStored = stored;
        lastTable = existing;
        return existing;
      }
      const code = stored.code;
      const kinds = code.kinds;
      const names = code.names;
      const firsts = code.firsts;
      const counts = code.counts;
      const operands = code.operands;
      const texts = code.texts;
      const textCount = texts.length;
      const accepted = stored.accepted;
      const textMeta = new Uint8Array(textCount);
      const calleeIds = new Int32Array(textCount);
      const calleeFlagsIdent = new Uint8Array(textCount);
      const calleeFlagsApply = new Uint8Array(textCount);
      const rowFlagsIdent = new Uint32Array(textCount);
      const rowFlagsApply = new Uint32Array(textCount);
      const effectFlags = new Uint32Array(textCount);
      const isTlcGet = new Uint8Array(textCount);
      const varIndex = new Int32Array(textCount);
      const localRefCounts = new Uint16Array(textCount);
      const resolve = (textId: number) => {
        let meta = 1;
        calleeIds[textId] = -1;
        varIndex[textId] = -1;
        const rawName = texts[textId];
        if (
          hasVariables &&
          environment.variableIndex.has(
            hasOriginalNames ? (environment.originalNames.get(rawName) ?? rawName) : rawName,
          )
        ) {
          meta |= 2;
        }
        const isOwn =
          accepted !== undefined &&
          (accepted.ownTextIds !== undefined
            ? accepted.ownTextIds[textId] === 1 ||
              (accepted.extraOwn !== undefined &&
                accepted.extraOwn.size > 0 &&
                accepted.extraOwn.has(rawName))
            : accepted.own.has(rawName));
        const name =
          accepted === undefined
            ? rawName
            : isOwn
              ? accepted.getKey(rawName)
              : (accepted.imported.get(rawName)?.key ?? rawName);
        const target = hasSubstitutions ? (environment.substitutions.get(name) ?? name) : name;
        const builtin = environment.builtins.get(target);
        let def = environment.definitions.get(target);
        if (def === undefined && builtin?.isReplacedBodyAnalyzed === true) {
          def = environment.replacedDefinitions.get(target);
        }
        const isOverridden = hasConstants && environment.constants.has(name);
        const vIndex = hasVariables ? environment.variableIndex.get(name) : undefined;
        let rowIdent = 0;
        let rowApply = 0;
        if (
          vIndex !== undefined ||
          builtin?.isStateLevel ||
          (hasVariables && def !== undefined && environment.variableIndex.has(def.name))
        ) {
          rowApply |= NONCONSTANT | ABOVE_CONSTANT_BOUND;
          rowIdent |=
            builtin !== undefined && builtin.arity > 0
              ? NONCONSTANT
              : NONCONSTANT | ABOVE_CONSTANT_BOUND;
        }
        if (vIndex !== undefined) {
          rowIdent |= VARIABLE_LEVEL_FLAGS;
          rowApply |= VARIABLE_LEVEL_FLAGS;
          if (!isOverridden) varIndex[textId] = vIndex;
        }
        if (def !== undefined) {
          calleeIds[textId] = ids.get(def) ?? -1;
          const isTheorem = hasTheorems && environment.theorems.has(target);
          const baseFlags =
            (isOverridden ? OVERRIDDEN_EDGE : 0) |
            LEVEL_EDGE |
            (target !== name ? SUBSTITUTE_EDGE : 0);
          calleeFlagsApply[textId] = baseFlags | (isTheorem ? 0 : BOUND_EDGE);
          calleeFlagsIdent[textId] =
            baseFlags |
            (isTheorem || (def.kind === "Operator" && def.params.length > 0) ? 0 : BOUND_EDGE);
        } else {
          if (hasExtraReplaced) {
            const replaced = environment.replacedDefinitions.get(target);
            const extraId = replaced === undefined ? undefined : extraIds.get(replaced);
            if (extraId !== undefined) calleeIds[textId] = -extraId - 2;
          }
          const builtinName = builtin?.name ?? target;
          const firstChar = builtinName.charCodeAt(0);
          const isPotentialSpecial =
            (firstChar >= 65 && firstChar <= 90) || firstChar === 92 || firstChar === 110;
          const isImpure =
            builtin?.isStateLevel === true ||
            (isPotentialSpecial && IMPURE_BUILTINS.has(builtinName));
          let effects = 0;
          if (isImpure) {
            if (builtinName === "TLCGet") {
              effects |= IMPURE;
              isTlcGet[textId] = 1;
            } else {
              const isPrint = builtinName === "Print" || builtinName === "PrintT";
              effects |=
                IMPURE |
                (builtinName === "Assert"
                  ? 0
                  : isPrint
                    ? REPEATED_EFFECT
                    : REPEATED_EFFECT | NON_PRINT_EFFECT) |
                (builtinName === "Trace" ? TRACE_READ : 0);
            }
          }
          let isRandom = false;
          if (isPotentialSpecial) {
            if (STREAMED_BUILTINS.has(builtinName)) effects |= STREAMED;
            isRandom = builtin !== undefined && RANDOM_BUILTINS.has(builtin.name);
            if (isRandom) effects |= RANDOM;
            if (builtinName === "TLCEval") effects |= TLC_EVAL;
          }
          if (!isOverridden && (isImpure || isRandom)) {
            rowIdent |= READS_IMPURE;
            rowApply |= READS_IMPURE;
          }
          if (
            !isOverridden &&
            vIndex === undefined &&
            builtin?.isStateLevel &&
            !builtin.isLevelConstant
          ) {
            const lvl = builtin.isActionLevel ? ACTION_LEVEL_FLAGS : VARIABLE_LEVEL_FLAGS;
            rowIdent |= lvl;
            rowApply |= lvl;
          }
          effectFlags[textId] = effects;
        }
        rowFlagsIdent[textId] = rowIdent;
        rowFlagsApply[textId] = rowApply;
        if (
          rowIdent !== 0 ||
          rowApply !== 0 ||
          effectFlags[textId] !== 0 ||
          isTlcGet[textId] !== 0 ||
          varIndex[textId] >= 0
        ) {
          meta |= 4;
        }
        textMeta[textId] = meta;
      };
      const textIds = stored.code.textIds;
      const hasTextIdsMap = textIds !== undefined && textIds.size > 0;
      const keySuffix = accepted === undefined ? "" : accepted.getKey("");
      const isSimpleSuffix = accepted === undefined || accepted.getKey("x") === `x${keySuffix}`;
      const hasPreMarkedVars = hasTextIdsMap && isSimpleSuffix;
      if (isSimpleSuffix) {
        const suffixLength = keySuffix.length;
        if (hasTextIdsMap) {
          const special = new Uint8Array(textCount);
          const markSpecial = (key: string) => {
            const textId = textIds.get(key);
            if (textId !== undefined) special[textId] = 1;
            if (suffixLength > 0 && key.endsWith(keySuffix)) {
              const rawId = textIds.get(key.slice(0, -suffixLength));
              if (rawId !== undefined) special[rawId] = 1;
            }
          };
          for (const key of environment.builtins.keys()) markSpecial(key);
          if (hasVariables) {
            for (const key of environment.variableIndex.keys()) {
              markSpecial(key);
              const textId = textIds.get(key);
              if (textId !== undefined) textMeta[textId] |= 2;
            }
          }
          if (hasSubstitutions) {
            for (const key of environment.substitutions.keys()) markSpecial(key);
          }
          if (hasConstants) {
            for (const key of environment.constants.keys()) markSpecial(key);
          }
          if (hasTheorems) {
            for (const key of environment.theorems.keys()) markSpecial(key);
          }
          for (const key of environment.replacedDefinitions.keys()) markSpecial(key);
          if (hasOriginalNames) {
            for (const [key, original] of environment.originalNames) {
              markSpecial(key);
              const textId = textIds.get(key);
              if (textId !== undefined && hasVariables && environment.variableIndex.has(original)) {
                textMeta[textId] |= 2;
              }
            }
          }
          const ownNodes = stored.definitionNodes;
          const ownCount = ownNodes.length;
          const isDirectStored = stored === lazyGroupRef?.stored;
          if (isDirectStored) {
            const directTreeToId = ids.getLazyTreeToId();
            const directLen = ids.getLazyLen();
            for (let tree = 0; tree < ownCount; tree++) {
              const textId = names[ownNodes[tree]];
              if (special[textId] === 1 || (textMeta[textId] & 1) !== 0) continue;
              const calleeId =
                directTreeToId !== undefined
                  ? tree < directTreeToId.length
                    ? directTreeToId[tree]
                    : -1
                  : tree < directLen
                    ? lazyBaseRef + tree
                    : -1;
              if (calleeId < 0) continue;
              textMeta[textId] |= 1;
              calleeIds[textId] = calleeId;
              varIndex[textId] = -1;
              calleeFlagsApply[textId] = LEVEL_EDGE | BOUND_EDGE;
              calleeFlagsIdent[textId] =
                counts[ownNodes[tree]] > 1 ? LEVEL_EDGE : LEVEL_EDGE | BOUND_EDGE;
            }
          } else {
            const ownDefs = stored.definitions;
            const baseDefId = ownDefs.length > 0 ? (ids.get(ownDefs[0]) ?? -1) : -1;
            const defTotal = definitions.length;
            for (let tree = 0; tree < ownDefs.length; tree++) {
              const textId = names[ownNodes[tree]];
              if (special[textId] === 1 || (textMeta[textId] & 1) !== 0) continue;
              const def = ownDefs[tree];
              const seqId = baseDefId >= 0 ? baseDefId + tree : -1;
              const calleeId =
                seqId >= 0 && seqId < defTotal && definitions[seqId] === def ? seqId : ids.get(def);
              if (calleeId === undefined) continue;
              textMeta[textId] |= 1;
              calleeIds[textId] = calleeId;
              varIndex[textId] = -1;
              calleeFlagsApply[textId] = LEVEL_EDGE | BOUND_EDGE;
              calleeFlagsIdent[textId] =
                def.params.length > 0 ? LEVEL_EDGE : LEVEL_EDGE | BOUND_EDGE;
            }
          }
        } else {
          const specialNames = new Set<string>();
          const markSpecialName = (key: string) => {
            specialNames.add(key);
            if (suffixLength > 0 && key.endsWith(keySuffix)) {
              specialNames.add(key.slice(0, -suffixLength));
            }
          };
          for (const key of environment.builtins.keys()) markSpecialName(key);
          if (hasVariables) {
            for (const key of environment.variableIndex.keys()) markSpecialName(key);
          }
          if (hasSubstitutions) {
            for (const key of environment.substitutions.keys()) markSpecialName(key);
          }
          if (hasConstants) {
            for (const key of environment.constants.keys()) markSpecialName(key);
          }
          if (hasTheorems) {
            for (const key of environment.theorems.keys()) markSpecialName(key);
          }
          for (const key of environment.replacedDefinitions.keys()) markSpecialName(key);
          if (hasOriginalNames) {
            for (const key of environment.originalNames.keys()) markSpecialName(key);
          }
          const ownNodes = stored.definitionNodes;
          const ownCount = ownNodes.length;
          const isDirectStored = stored === lazyGroupRef?.stored;
          if (isDirectStored) {
            const directTreeToId = ids.getLazyTreeToId();
            const directLen = ids.getLazyLen();
            for (let tree = 0; tree < ownCount; tree++) {
              const textId = names[ownNodes[tree]];
              if ((textMeta[textId] & 1) !== 0) continue;
              if (specialNames.has(texts[textId])) continue;
              const calleeId =
                directTreeToId !== undefined
                  ? tree < directTreeToId.length
                    ? directTreeToId[tree]
                    : -1
                  : tree < directLen
                    ? lazyBaseRef + tree
                    : -1;
              if (calleeId < 0) continue;
              textMeta[textId] |= 1;
              calleeIds[textId] = calleeId;
              varIndex[textId] = -1;
              calleeFlagsApply[textId] = LEVEL_EDGE | BOUND_EDGE;
              calleeFlagsIdent[textId] =
                counts[ownNodes[tree]] > 1 ? LEVEL_EDGE : LEVEL_EDGE | BOUND_EDGE;
            }
          } else {
            const ownDefs = stored.definitions;
            const baseDefId = ownDefs.length > 0 ? (ids.get(ownDefs[0]) ?? -1) : -1;
            const defTotal = definitions.length;
            for (let tree = 0; tree < ownDefs.length; tree++) {
              const textId = names[ownNodes[tree]];
              if ((textMeta[textId] & 1) !== 0) continue;
              const def = ownDefs[tree];
              if (specialNames.has(def.name)) continue;
              const seqId = baseDefId >= 0 ? baseDefId + tree : -1;
              const calleeId =
                seqId >= 0 && seqId < defTotal && definitions[seqId] === def ? seqId : ids.get(def);
              if (calleeId === undefined) continue;
              textMeta[textId] |= 1;
              calleeIds[textId] = calleeId;
              varIndex[textId] = -1;
              calleeFlagsApply[textId] = LEVEL_EDGE | BOUND_EDGE;
              calleeFlagsIdent[textId] =
                def.params.length > 0 ? LEVEL_EDGE : LEVEL_EDGE | BOUND_EDGE;
            }
          }
        }
      }
      let localTextDepth = 0;
      let currentId = 0;
      let currentCallerKey = 0;
      let localOffset = 0;
      let row0 = HAS_EXCEPT_READY;
      let owner = -1;
      const pushLocalTextId = (textId: number) => {
        if (localTextDepth === localTextIds.length) {
          const grown = new Int32Array(localTextIds.length * 2);
          grown.set(localTextIds);
          localTextIds = grown;
        }
        localTextIds[localTextDepth++] = textId;
        localRefCounts[textId]++;
      };
      const unwindLocals = (targetDepth: number) => {
        while (localTextDepth > targetDepth) {
          localRefCounts[localTextIds[--localTextDepth]]--;
        }
      };
      let walkStack = new Int32Array(256);
      let walkSp = 0;
      const growWalkStack = (needed: number) => {
        let cap = walkStack.length;
        while (cap < needed) cap *= 2;
        const next = new Int32Array(cap);
        next.set(walkStack);
        walkStack = next;
        return next;
      };
      const walkStored = (startNode: number): void => {
        const savedLocalDepth = localTextDepth;
        const baseSp = walkSp;
        let stack = walkStack;
        let stackCap = stack.length;
        let sp = baseSp;
        let node = startNode;
        for (;;) {
          const kind = kinds[node];
          if (
            kind === CODE_KINDS.Number ||
            kind === CODE_KINDS.String ||
            kind === CODE_KINDS.Units ||
            kind === CODE_KINDS.ExceptAt
          ) {
            if (sp === baseSp) break;
            node = stack[--sp];
            continue;
          }
          if (kind === CODE_KINDS.Identifier) {
            const textId = names[node];
            if (localRefCounts[textId] > 0) {
              let meta = textMeta[textId];
              if (!hasPreMarkedVars && hasVariables && (meta & 1) === 0) {
                resolve(textId);
                meta = textMeta[textId];
              }
              if ((meta & 2) !== 0) row0 |= ABOVE_CONSTANT_BOUND | VARIABLE_LEVEL_FLAGS;
            } else {
              let meta = textMeta[textId];
              if ((meta & 1) === 0) {
                resolve(textId);
                meta = textMeta[textId];
              }
              if ((meta & 4) !== 0) {
                row0 |= rowFlagsIdent[textId];
                let eff = effectFlags[textId];
                if (isTlcGet[textId] === 1) eff |= REPEATED_EFFECT | NON_PRINT_EFFECT;
                if (eff !== 0) {
                  row0 |= eff;
                  if (owner !== -1) lets.effects[owner] |= eff;
                }
                const varIdx = varIndex[textId];
                if (varIdx >= 0) local[localOffset + 1 + (varIdx >>> 5)] |= 1 << (varIdx & 31);
              }
              const calleeId = calleeIds[textId];
              if (calleeId >= 0) {
                const flags = calleeFlagsIdent[textId];
                if (owner === -1) {
                  const stamped = currentCallerKey | flags;
                  if (inlineSeenStamp[calleeId] !== stamped) {
                    inlineSeenStamp[calleeId] = stamped;
                    if (edgeCount === edgeCapacity) growEdges();
                    calleesBuf[edgeCount] = calleeId;
                    edgeFlagsBuf[edgeCount] = flags;
                    ownersBuf[edgeCount] = -1;
                    edgeCount++;
                  }
                } else {
                  if (edgeCount === edgeCapacity) growEdges();
                  calleesBuf[edgeCount] = calleeId;
                  edgeFlagsBuf[edgeCount] = flags;
                  ownersBuf[edgeCount] = owner;
                  edgeCount++;
                }
              } else if (calleeId <= -2) {
                extraCallers.push(currentId);
                extraTargets.push(-calleeId - 2);
              }
            }
            if (sp === baseSp) break;
            node = stack[--sp];
            continue;
          }
          const first = firsts[node];
          const count = counts[node];
          if (kind === CODE_KINDS.Apply) {
            const textId = names[node];
            if (localRefCounts[textId] > 0) {
              let meta = textMeta[textId];
              if (!hasPreMarkedVars && hasVariables && (meta & 1) === 0) {
                resolve(textId);
                meta = textMeta[textId];
              }
              if ((meta & 2) !== 0) row0 |= ABOVE_CONSTANT_BOUND | VARIABLE_LEVEL_FLAGS;
            } else {
              let meta = textMeta[textId];
              if ((meta & 1) === 0) {
                resolve(textId);
                meta = textMeta[textId];
              }
              if ((meta & 4) !== 0) {
                row0 |= rowFlagsApply[textId];
                let eff = effectFlags[textId];
                if (isTlcGet[textId] === 1) {
                  const isLevelRead =
                    count === 1 &&
                    kinds[operands[first]] === CODE_KINDS.String &&
                    texts[names[operands[first]]] === "level";
                  eff |= isLevelRead ? LEVEL_READ : REPEATED_EFFECT | NON_PRINT_EFFECT;
                }
                if (eff !== 0) {
                  row0 |= eff;
                  if (owner !== -1) lets.effects[owner] |= eff;
                }
                const varIdx = varIndex[textId];
                if (varIdx >= 0) local[localOffset + 1 + (varIdx >>> 5)] |= 1 << (varIdx & 31);
              }
              const calleeId = calleeIds[textId];
              if (calleeId >= 0) {
                const flags = calleeFlagsApply[textId];
                if (owner === -1) {
                  const stamped = currentCallerKey | flags;
                  if (inlineSeenStamp[calleeId] !== stamped) {
                    inlineSeenStamp[calleeId] = stamped;
                    if (edgeCount === edgeCapacity) growEdges();
                    calleesBuf[edgeCount] = calleeId;
                    edgeFlagsBuf[edgeCount] = flags;
                    ownersBuf[edgeCount] = -1;
                    edgeCount++;
                  }
                } else {
                  if (edgeCount === edgeCapacity) growEdges();
                  calleesBuf[edgeCount] = calleeId;
                  edgeFlagsBuf[edgeCount] = flags;
                  ownersBuf[edgeCount] = owner;
                  edgeCount++;
                }
              } else if (calleeId <= -2) {
                extraCallers.push(currentId);
                extraTargets.push(-calleeId - 2);
              }
            }
            if (count === 1) {
              node = operands[first];
              continue;
            }
            if (count > 1) {
              const extra = count - 1;
              if (sp + extra > stackCap) {
                stack = growWalkStack(sp + extra);
                stackCap = stack.length;
              }
              for (let slot = first + extra; slot > first; slot--) stack[sp++] = operands[slot];
              node = operands[first];
              continue;
            }
            if (sp === baseSp) break;
            node = stack[--sp];
            continue;
          }
          if (kind === CODE_KINDS.FieldAccess) {
            node = operands[first];
            continue;
          }
          if (kind === CODE_KINDS.If) {
            if (sp + 2 > stackCap) {
              stack = growWalkStack(sp + 2);
              stackCap = stack.length;
            }
            stack[sp++] = operands[first + 2];
            stack[sp++] = operands[first + 1];
            node = operands[first];
            continue;
          }
          if (kind === CODE_KINDS.Let) {
            const outer = owner;
            const defEnd = first + count - 1;
            const letSavedDepth = localTextDepth;
            walkSp = sp;
            for (let slot = first; slot < defEnd; slot++) {
              const innerDef = operands[slot];
              owner = lets.parents.push(outer) - 1;
              lets.effects.push(0);
              const innerFirst = firsts[innerDef];
              const innerParams = counts[innerDef] - 1;
              const innerDepth = localTextDepth;
              for (let paramIndex = 0; paramIndex < innerParams; paramIndex++) {
                pushLocalTextId(names[operands[innerFirst + paramIndex]]);
              }
              walkStored(operands[innerFirst + innerParams]);
              unwindLocals(innerDepth);
              pushLocalTextId(names[innerDef]);
              owner = outer;
            }
            if (sp === baseSp) {
              stack = walkStack;
              stackCap = stack.length;
              node = operands[defEnd];
              continue;
            }
            walkStored(operands[defEnd]);
            unwindLocals(letSavedDepth);
            stack = walkStack;
            stackCap = stack.length;
            node = stack[--sp];
            continue;
          }
          if (kind === CODE_KINDS.Record) {
            if (count > 0) {
              const extra = count - 1;
              if (extra > 0) {
                if (sp + extra > stackCap) {
                  stack = growWalkStack(sp + extra);
                  stackCap = stack.length;
                }
                for (let slot = first + extra; slot > first; slot--) {
                  stack[sp++] = operands[firsts[operands[slot]]];
                }
              }
              node = operands[firsts[operands[first]]];
              continue;
            }
            if (sp === baseSp) break;
            node = stack[--sp];
            continue;
          }
          if (kind === CODE_KINDS.Except) {
            row0 |= HAS_EXCEPT;
            for (let slot = first + count - 1; slot > first; slot--) {
              const update = operands[slot];
              const updateFirst = firsts[update];
              const steps = counts[update] - 1;
              if (sp + 1 > stackCap) {
                stack = growWalkStack(sp + 1);
                stackCap = stack.length;
              }
              stack[sp++] = operands[updateFirst + steps];
              for (let index = updateFirst + steps - 1; index >= updateFirst; index--) {
                const step = operands[index];
                if (kinds[step] !== CODE_KINDS.FieldStep) {
                  const stepFirst = firsts[step];
                  const stepCount = counts[step];
                  if (sp + stepCount > stackCap) {
                    stack = growWalkStack(sp + stepCount);
                    stackCap = stack.length;
                  }
                  for (
                    let argument = stepFirst + stepCount - 1;
                    argument >= stepFirst;
                    argument--
                  ) {
                    stack[sp++] = operands[argument];
                  }
                }
              }
            }
            node = operands[first];
            continue;
          }
          if (kind === CODE_KINDS.FunctionConstruction || kind === CODE_KINDS.Exists) {
            if (kind === CODE_KINDS.FunctionConstruction) row0 &= ~NO_BODY_CONSTRUCT;
            const bodySlot = first + count - 1;
            walkSp = sp;
            for (let slot = first; slot < bodySlot; slot++) {
              walkStored(operands[firsts[operands[slot]]]);
            }
            const depthBefore = localTextDepth;
            for (let slot = first; slot < bodySlot; slot++) {
              pushLocalTextId(names[operands[slot]]);
            }
            walkStored(operands[bodySlot]);
            unwindLocals(depthBefore);
            stack = walkStack;
            stackCap = stack.length;
            if (sp === baseSp) break;
            node = stack[--sp];
            continue;
          }
          if (count === 1) {
            node = operands[first];
            continue;
          }
          if (count > 1) {
            const extra = count - 1;
            if (sp + extra > stackCap) {
              stack = growWalkStack(sp + extra);
              stackCap = stack.length;
            }
            for (let slot = first + extra; slot > first; slot--) stack[sp++] = operands[slot];
            node = operands[first];
            continue;
          }
          if (sp === baseSp) break;
          node = stack[--sp];
        }
        walkSp = baseSp;
        if (localTextDepth !== savedLocalDepth) unwindLocals(savedLocalDepth);
      };
      const defNodes = stored.definitionNodes;
      const bodyNodes = stored.bodyNodes;
      const walkExtra = (startNode: number, onTarget: (targetId: number) => void): number => {
        const savedLocalDepth = localTextDepth;
        const baseSp = walkSp;
        let stack = walkStack;
        let stackCap = stack.length;
        let sp = baseSp;
        let node = startNode;
        let extraRow0 = HAS_EXCEPT_READY;
        for (;;) {
          const kind = kinds[node];
          if (
            kind === CODE_KINDS.Number ||
            kind === CODE_KINDS.String ||
            kind === CODE_KINDS.Units ||
            kind === CODE_KINDS.ExceptAt
          ) {
            if (sp === baseSp) break;
            node = stack[--sp];
            continue;
          }
          if (kind === CODE_KINDS.Identifier) {
            const textId = names[node];
            if (localRefCounts[textId] === 0) {
              let meta = textMeta[textId];
              if ((meta & 1) === 0) {
                resolve(textId);
                meta = textMeta[textId];
              }
              if ((meta & 4) !== 0) {
                let eff = effectFlags[textId];
                if (isTlcGet[textId] === 1) eff |= REPEATED_EFFECT | NON_PRINT_EFFECT;
                extraRow0 |= eff;
              }
              const calleeId = calleeIds[textId];
              if (calleeId >= 0) onTarget(calleeId);
              else if (calleeId <= -2) onTarget(-calleeId - 2);
            }
            if (sp === baseSp) break;
            node = stack[--sp];
            continue;
          }
          const first = firsts[node];
          const count = counts[node];
          if (kind === CODE_KINDS.Apply) {
            const textId = names[node];
            if (localRefCounts[textId] === 0) {
              let meta = textMeta[textId];
              if ((meta & 1) === 0) {
                resolve(textId);
                meta = textMeta[textId];
              }
              if ((meta & 4) !== 0) {
                let eff = effectFlags[textId];
                if (isTlcGet[textId] === 1) {
                  const isLevelRead =
                    count === 1 &&
                    kinds[operands[first]] === CODE_KINDS.String &&
                    texts[names[operands[first]]] === "level";
                  eff |= isLevelRead ? LEVEL_READ : REPEATED_EFFECT | NON_PRINT_EFFECT;
                }
                extraRow0 |= eff;
              }
              const calleeId = calleeIds[textId];
              if (calleeId >= 0) onTarget(calleeId);
              else if (calleeId <= -2) onTarget(-calleeId - 2);
            }
            if (count === 1) {
              node = operands[first];
              continue;
            }
            if (count > 1) {
              const extra = count - 1;
              if (sp + extra > stackCap) {
                stack = growWalkStack(sp + extra);
                stackCap = stack.length;
              }
              for (let slot = first + extra; slot > first; slot--) stack[sp++] = operands[slot];
              node = operands[first];
              continue;
            }
            if (sp === baseSp) break;
            node = stack[--sp];
            continue;
          }
          if (kind === CODE_KINDS.FieldAccess) {
            node = operands[first];
            continue;
          }
          if (kind === CODE_KINDS.If) {
            if (sp + 2 > stackCap) {
              stack = growWalkStack(sp + 2);
              stackCap = stack.length;
            }
            stack[sp++] = operands[first + 2];
            stack[sp++] = operands[first + 1];
            node = operands[first];
            continue;
          }
          if (kind === CODE_KINDS.Let) {
            const defEnd = first + count - 1;
            const letSavedDepth = localTextDepth;
            walkSp = sp;
            for (let slot = first; slot < defEnd; slot++) {
              const innerDef = operands[slot];
              const innerFirst = firsts[innerDef];
              const innerParams = counts[innerDef] - 1;
              const innerDepth = localTextDepth;
              for (let paramIndex = 0; paramIndex < innerParams; paramIndex++) {
                pushLocalTextId(names[operands[innerFirst + paramIndex]]);
              }
              extraRow0 |= walkExtra(operands[innerFirst + innerParams], onTarget);
              unwindLocals(innerDepth);
              pushLocalTextId(names[innerDef]);
            }
            if (sp === baseSp) {
              stack = walkStack;
              stackCap = stack.length;
              node = operands[defEnd];
              continue;
            }
            extraRow0 |= walkExtra(operands[defEnd], onTarget);
            unwindLocals(letSavedDepth);
            stack = walkStack;
            stackCap = stack.length;
            node = stack[--sp];
            continue;
          }
          if (kind === CODE_KINDS.Record) {
            if (count > 0) {
              const extra = count - 1;
              if (extra > 0) {
                if (sp + extra > stackCap) {
                  stack = growWalkStack(sp + extra);
                  stackCap = stack.length;
                }
                for (let slot = first + extra; slot > first; slot--) {
                  stack[sp++] = operands[firsts[operands[slot]]];
                }
              }
              node = operands[firsts[operands[first]]];
              continue;
            }
            if (sp === baseSp) break;
            node = stack[--sp];
            continue;
          }
          if (kind === CODE_KINDS.Except) {
            extraRow0 |= HAS_EXCEPT;
            for (let slot = first + count - 1; slot > first; slot--) {
              const update = operands[slot];
              const updateFirst = firsts[update];
              const steps = counts[update] - 1;
              if (sp + 1 > stackCap) {
                stack = growWalkStack(sp + 1);
                stackCap = stack.length;
              }
              stack[sp++] = operands[updateFirst + steps];
              for (let index = updateFirst + steps - 1; index >= updateFirst; index--) {
                const step = operands[index];
                if (kinds[step] !== CODE_KINDS.FieldStep) {
                  const stepFirst = firsts[step];
                  const stepCount = counts[step];
                  if (sp + stepCount > stackCap) {
                    stack = growWalkStack(sp + stepCount);
                    stackCap = stack.length;
                  }
                  for (
                    let argument = stepFirst + stepCount - 1;
                    argument >= stepFirst;
                    argument--
                  ) {
                    stack[sp++] = operands[argument];
                  }
                }
              }
            }
            node = operands[first];
            continue;
          }
          if (kind === CODE_KINDS.FunctionConstruction || kind === CODE_KINDS.Exists) {
            const bodySlot = first + count - 1;
            walkSp = sp;
            for (let slot = first; slot < bodySlot; slot++) {
              extraRow0 |= walkExtra(operands[firsts[operands[slot]]], onTarget);
            }
            const depthBefore = localTextDepth;
            for (let slot = first; slot < bodySlot; slot++) {
              pushLocalTextId(names[operands[slot]]);
            }
            extraRow0 |= walkExtra(operands[bodySlot], onTarget);
            unwindLocals(depthBefore);
            stack = walkStack;
            stackCap = stack.length;
            if (sp === baseSp) break;
            node = stack[--sp];
            continue;
          }
          if (count === 1) {
            node = operands[first];
            continue;
          }
          if (count > 1) {
            const extra = count - 1;
            if (sp + extra > stackCap) {
              stack = growWalkStack(sp + extra);
              stackCap = stack.length;
            }
            for (let slot = first + extra; slot > first; slot--) stack[sp++] = operands[slot];
            node = operands[first];
            continue;
          }
          if (sp === baseSp) break;
          node = stack[--sp];
        }
        walkSp = baseSp;
        if (localTextDepth !== savedLocalDepth) unwindLocals(savedLocalDepth);
        return extraRow0;
      };
      const table: StoredTextTable = {
        collect: (id: number, tree: number) => {
          const defNode = defNodes[tree];
          const bodyNode = bodyNodes[tree];
          const bodyKind = kinds[bodyNode];
          if (
            counts[defNode] === 1 &&
            (bodyKind === CODE_KINDS.Units ||
              bodyKind === CODE_KINDS.Number ||
              bodyKind === CODE_KINDS.String)
          ) {
            letStarts[id] = lets.parents.length;
            local[id * words] = HAS_EXCEPT_READY | NO_BODY_CONSTRUCT;
            localImpurity[id] = 0;
            return;
          }
          currentId = id;
          currentCallerKey = id << 4;
          localOffset = id * words;
          letStarts[id] = lets.parents.length;
          row0 = HAS_EXCEPT_READY | NO_BODY_CONSTRUCT;
          owner = -1;
          const defFirst = firsts[defNode];
          const paramCount = counts[defNode] - 1;
          for (let paramIndex = 0; paramIndex < paramCount; paramIndex++) {
            pushLocalTextId(names[operands[defFirst + paramIndex]]);
          }
          walkStored(bodyNode);
          unwindLocals(0);
          local[localOffset] = row0;
          localImpurity[id] = row0 & PURITY_MASK;
        },
        collectExtra: (tree: number, onTarget: (targetId: number) => void) => {
          const defNode = defNodes[tree];
          const defFirst = firsts[defNode];
          const paramCount = counts[defNode] - 1;
          for (let paramIndex = 0; paramIndex < paramCount; paramIndex++) {
            pushLocalTextId(names[operands[defFirst + paramIndex]]);
          }
          const result = walkExtra(bodyNodes[tree], onTarget);
          unwindLocals(0);
          return result;
        },
      };
      storedTables.set(stored, table);
      lastStored = stored;
      lastTable = table;
      return table;
    };
    getStoredTableForExtra = getStoredTextTable;
    const directLazyGroup = ids.getLazyGroup();
    const directLazyStored =
      directLazyGroup?.stored?.accepted !== undefined ? directLazyGroup.stored : undefined;
    const directLazyBase = directLazyStored !== undefined ? ids.getLazyBase() : -1;
    const directLazyEnd = directLazyBase >= 0 ? directLazyBase + ids.getLazyLen() : -1;
    const directLazyTable =
      directLazyStored !== undefined ? getStoredTextTable(directLazyStored) : undefined;
    for (let id = 0; id < definitions.length; id++) {
      edgeStarts[id] = edgeCount;
      letFirsts[id] = lets.parents.length;
      if (directLazyTable !== undefined && id >= directLazyBase && id < directLazyEnd) {
        const tree = ids.getLazyTreeAtId(id);
        if (tree >= 0) {
          directLazyTable.collect(id, tree);
          continue;
        }
      }
      const definition = definitions[id];

      if (definition.kind === "Operator") {
        if (isPureConstantLazyDefinition(definition)) {
          letStarts[id] = lets.parents.length;
          local[id * words] = HAS_EXCEPT_READY | NO_BODY_CONSTRUCT;
          continue;
        }
        const lazyStored = getLazyStoredBody(definition);
        if (lazyStored !== undefined && lazyStored.stored.accepted !== undefined) {
          getStoredTextTable(lazyStored.stored).collect(id, lazyStored.tree);
          continue;
        }
      }
      const entry = preparedEntries?.get(definition);
      const packIndex = entry === undefined ? -1 : entry >>> PACK_SLOT_BITS;
      const pack =
        packIndex === -1 || preparedPacks === undefined ? undefined : preparedPacks[packIndex];
      if (pack !== undefined && pack.words === words && entry !== undefined) {
        const slot = entry & PACK_SLOT_MASK;
        const base = lets.parents.length;
        letStarts[id] = base;
        const letStart = pack.letStarts[slot];
        const letEnd = pack.letStarts[slot + 1];
        const packLetParents = pack.letParents;
        const packLetEffects = pack.letEffects;
        for (let letIndex = letStart; letIndex < letEnd; letIndex++) {
          const parent = packLetParents[letIndex];
          lets.parents.push(parent === -1 ? -1 : base + parent);
          lets.effects.push(packLetEffects[letIndex]);
        }
        const resolved = resolvedPacks[packIndex];
        const resolvedIds = resolved.calleeIds;
        const resolvedFlags = resolved.extraFlags;
        const edgeStart = pack.edgeStarts[slot];
        const edgeEnd = pack.edgeStarts[slot + 1];
        const packEdgeNameIds = pack.edgeNameIds;
        const packEdgeFlags = pack.edgeFlags;
        const packOwners = pack.owners;
        for (let edgeIndex = edgeStart; edgeIndex < edgeEnd; edgeIndex++) {
          const nameId = packEdgeNameIds[edgeIndex];
          const targetId = resolvedIds[nameId];
          if (targetId >= 0) {
            const edgeOwner = packOwners[edgeIndex];
            pushEdge(
              targetId,
              packEdgeFlags[edgeIndex] | resolvedFlags[nameId],
              edgeOwner === -1 ? -1 : base + edgeOwner,
            );
          } else if (targetId <= -2) {
            extraCallers.push(id);
            extraTargets.push(-targetId - 2);
          }
        }
        const rowOffset = slot * words;
        const localOffset = id * words;
        const packRows = pack.rows;
        for (let word = 0; word < words; word++) {
          local[localOffset + word] = packRows[rowOffset + word];
        }
        localImpurity[id] = local[localOffset] & PURITY_MASK;
        continue;
      }
      const mapped = hasPreparedMap ? preparedMap.get(definition) : undefined;
      if (mapped !== undefined && mapped.row.length === words) {
        const base = lets.parents.length;
        letStarts[id] = base;
        for (let letIndex = 0; letIndex < mapped.letParents.length; letIndex++) {
          const parent = mapped.letParents[letIndex];
          lets.parents.push(parent === -1 ? -1 : base + parent);
          lets.effects.push(mapped.letEffects[letIndex]);
        }
        for (let edgeIndex = 0; edgeIndex < mapped.names.length; edgeIndex++) {
          const name = mapped.names[edgeIndex];
          const target = hasSubstitutions ? (environment.substitutions.get(name) ?? name) : name;
          const callee = getAnalyzedDefinition(environment, target);
          if (callee !== undefined) {
            const flags =
              mapped.edgeFlags[edgeIndex] |
              (hasConstants && environment.constants.has(name) ? OVERRIDDEN_EDGE : 0) |
              (hasSubstitutions && environment.substitutions.has(name) ? SUBSTITUTE_EDGE : 0);
            const owner = mapped.owners[edgeIndex];
            addEdge(callee, flags, owner === -1 ? -1 : base + owner);
          } else if (hasExtraReplaced) {
            const replaced = environment.replacedDefinitions.get(target);
            const extraId = replaced === undefined ? undefined : extraIds.get(replaced);
            if (extraId !== undefined) {
              extraCallers.push(id);
              extraTargets.push(extraId);
            }
          }
        }
        local.set(mapped.row, id * words);
        localImpurity[id] = mapped.row[0] & PURITY_MASK;
        continue;
      }
      const addReplacedEdge = !hasExtraReplaced
        ? undefined
        : (callee: Definition) => {
            const targetId = extraIds.get(callee);
            if (targetId !== undefined) {
              extraCallers.push(id);
              extraTargets.push(targetId);
            }
          };
      const row = collectEdges(definition, environment, words, lets, addEdge, addReplacedEdge);
      local.set(row, id * words);
      localImpurity[id] = row[0] & PURITY_MASK;
    }
    edgeStarts[definitions.length] = edgeCount;
    const callees = calleesBuf.subarray(0, edgeCount);
    const edgeFlags = edgeFlagsBuf.subarray(0, edgeCount);
    const owners = ownersBuf.subarray(0, edgeCount);
    if (onLocalFacts !== undefined) {
      onLocalFacts({
        rows: shareNumbers(Uint32Array, local),
        edgeStarts: shareNumbers(Int32Array, edgeStarts),
        callees: shareNumbers(Int32Array, callees),
        edgeFlags: shareNumbers(Uint8Array, edgeFlags),
        owners: shareNumbers(Int32Array, owners),
        letStarts: shareNumbers(Int32Array, letFirsts),
        letParents: shareNumbers(Int32Array, lets.parents),
        letEffects: shareNumbers(Uint32Array, lets.effects),
      });
    }
    return { edgeStarts, callees, edgeFlags, owners };
  };
  const readLocalEdges = (read: LocalFacts) => {
    local.set(read.rows);
    for (let id = 0; id < definitions.length; id++) {
      localImpurity[id] = local[id * words] & PURITY_MASK;
    }
    return read;
  };
  const localEdges = shared === undefined ? collectLocalEdges() : readLocalEdges(shared);
  const edgeStarts = localEdges.edgeStarts;
  const callees = localEdges.callees;
  const edgeFlags = localEdges.edgeFlags;
  const owners = localEdges.owners;
  const definitionCount = definitions.length;
  const edgeCount = callees.length;
  const zeroArityBits = new Uint32Array((definitionCount + 31) >>> 5);
  const lazyStoredForArity = lazyGroupRef?.stored;
  const lazyDefNodesForArity = lazyStoredForArity?.definitionNodes;
  const lazyCountsForArity = lazyStoredForArity?.code.counts;
  for (let id = 0; id < definitionCount; id++) {
    if (
      lazyDefNodesForArity !== undefined &&
      lazyCountsForArity !== undefined &&
      id >= lazyBaseRef &&
      id < lazyEndRef
    ) {
      const tree = ids.getLazyTreeAtId(id);
      if (tree >= 0) {
        if (lazyCountsForArity[lazyDefNodesForArity[tree]] === 1) {
          zeroArityBits[id >>> 5] |= 1 << (id & 31);
        }
        continue;
      }
    }
    const def = definitions[id];
    if (def.kind === "Operator" && def.params.length === 0) {
      zeroArityBits[id >>> 5] |= 1 << (id & 31);
    }
  }
  const reverseCounts = new Int32Array(definitionCount);
  const seenStamp = new Int32Array(definitionCount);
  seenStamp.fill(-1);
  const keepEdgeBits = new Uint32Array((edgeCount + 31) >>> 5);
  for (let caller = 0; caller < definitionCount; caller++) {
    const end = edgeStarts[caller + 1];
    const callerKey = caller << 4;
    for (let edge = edgeStarts[caller]; edge < end; edge++) {
      const target = callees[edge];
      if (target < 0) continue;
      const stamped = callerKey | edgeFlags[edge];
      if (seenStamp[target] === stamped) continue;
      seenStamp[target] = stamped;
      keepEdgeBits[edge >>> 5] |= 1 << (edge & 31);
      reverseCounts[target]++;
    }
  }
  const reverseStarts = new Int32Array(definitionCount + 1);
  for (let id = 0; id < definitionCount; id++) {
    reverseStarts[id + 1] = reverseStarts[id] + reverseCounts[id];
    reverseCounts[id] = reverseStarts[id];
  }
  const reverseTotal = reverseStarts[definitionCount];
  const reverseCallers = new Int32Array(reverseTotal);
  const reverseFlags = new Uint8Array(reverseTotal);
  for (let caller = 0; caller < definitionCount; caller++) {
    const end = edgeStarts[caller + 1];
    for (let edge = edgeStarts[caller]; edge < end; edge++) {
      if ((keepEdgeBits[edge >>> 5] & (1 << (edge & 31))) === 0) continue;
      const target = callees[edge];
      const position = reverseCounts[target]++;
      reverseCallers[position] = caller;
      reverseFlags[position] = edgeFlags[edge];
    }
  }
  const queueCapacity = definitionCount + 1;
  const workQueue = new Int32Array(queueCapacity);
  const inQueueBits = new Uint32Array((definitionCount + 31) >>> 5);
  const closeSingleWordReverse = (
    source: Uint32Array,
    stride: number,
    mask: number,
    requiredFlags: number,
    forbiddenFlags: number,
  ) => {
    const closed = new Uint32Array(definitionCount);
    let head = 0;
    let tail = 0;
    for (let id = 0; id < definitionCount; id++) {
      const bits = source[id * stride] & mask;
      if (bits !== 0) {
        closed[id] = bits;
        inQueueBits[id >>> 5] |= 1 << (id & 31);
        workQueue[tail++] = id;
      }
    }
    while (head !== tail) {
      const callee = workQueue[head++];
      if (head === queueCapacity) head = 0;
      inQueueBits[callee >>> 5] &= ~(1 << (callee & 31));
      const bits = closed[callee];
      const start = reverseStarts[callee];
      const end = reverseStarts[callee + 1];
      for (let edge = start; edge < end; edge++) {
        const flags = reverseFlags[edge];
        if ((flags & forbiddenFlags) !== 0 || (flags & requiredFlags) !== requiredFlags) continue;
        const caller = reverseCallers[edge];
        const previous = closed[caller];
        const next = previous | bits;
        if (next !== previous) {
          closed[caller] = next;
          const wordIndex = caller >>> 5;
          const bit = 1 << (caller & 31);
          if ((inQueueBits[wordIndex] & bit) === 0) {
            inQueueBits[wordIndex] |= bit;
            workQueue[tail++] = caller;
            if (tail === queueCapacity) tail = 0;
          }
        }
      }
    }
    return closed;
  };
  let reads = local.slice();
  {
    let head = 0;
    let tail = 0;
    if (words === 2) {
      for (let id = 0; id < definitionCount; id++) {
        const base = id * 2;
        if ((reads[base] & READ_MASK) !== 0 || reads[base + 1] !== 0) {
          inQueueBits[id >>> 5] |= 1 << (id & 31);
          workQueue[tail++] = id;
        }
      }
    } else {
      for (let id = 0; id < definitionCount; id++) {
        const base = id * words;
        let isSeed = (reads[base] & READ_MASK) !== 0;
        for (let word = 1; !isSeed && word < words; word++) {
          if (reads[base + word] !== 0) isSeed = true;
        }
        if (isSeed) {
          inQueueBits[id >>> 5] |= 1 << (id & 31);
          workQueue[tail++] = id;
        }
      }
    }
    const popBudget = definitionCount * 4 + 1024;
    let pops = 0;
    let isBudgetExceeded = false;
    while (head !== tail) {
      if (++pops > popBudget) {
        isBudgetExceeded = true;
        inQueueBits.fill(0);
        break;
      }
      const callee = workQueue[head++];
      if (head === queueCapacity) head = 0;
      inQueueBits[callee >>> 5] &= ~(1 << (callee & 31));
      const calleeBase = callee * words;
      const calleeBits0 = reads[calleeBase] & READ_MASK;
      const start = reverseStarts[callee];
      const end = reverseStarts[callee + 1];
      if (words === 2) {
        const calleeBits1 = reads[calleeBase + 1];
        for (let edge = start; edge < end; edge++) {
          if ((reverseFlags[edge] & OVERRIDDEN_EDGE) !== 0) continue;
          const caller = reverseCallers[edge];
          const callerBase = caller * 2;
          const prev0 = reads[callerBase];
          const next0 = prev0 | calleeBits0;
          const prev1 = reads[callerBase + 1];
          const next1 = prev1 | calleeBits1;
          if (next0 !== prev0 || next1 !== prev1) {
            reads[callerBase] = next0;
            reads[callerBase + 1] = next1;
            const wordIndex = caller >>> 5;
            const bit = 1 << (caller & 31);
            if ((inQueueBits[wordIndex] & bit) === 0) {
              inQueueBits[wordIndex] |= bit;
              workQueue[tail++] = caller;
              if (tail === queueCapacity) tail = 0;
            }
          }
        }
      } else {
        for (let edge = start; edge < end; edge++) {
          if ((reverseFlags[edge] & OVERRIDDEN_EDGE) !== 0) continue;
          const caller = reverseCallers[edge];
          const callerBase = caller * words;
          const prev0 = reads[callerBase];
          const next0 = prev0 | calleeBits0;
          let hasChanged = next0 !== prev0;
          if (hasChanged) reads[callerBase] = next0;
          for (let word = 1; word < words; word++) {
            const prevWord = reads[callerBase + word];
            const nextWord = prevWord | reads[calleeBase + word];
            if (nextWord !== prevWord) {
              reads[callerBase + word] = nextWord;
              hasChanged = true;
            }
          }
          if (hasChanged) {
            const wordIndex = caller >>> 5;
            const bit = 1 << (caller & 31);
            if ((inQueueBits[wordIndex] & bit) === 0) {
              inQueueBits[wordIndex] |= bit;
              workQueue[tail++] = caller;
              if (tail === queueCapacity) tail = 0;
            }
          }
        }
      }
    }
    if (isBudgetExceeded) {
      const readStarts = new Int32Array(definitionCount + 1);
      const readTargets = new Int32Array(edgeCount);
      let readOut = 0;
      for (let id = 0; id < definitionCount; id++) {
        readStarts[id] = readOut;
        const end = edgeStarts[id + 1];
        for (let edge = edgeStarts[id]; edge < end; edge++) {
          if ((edgeFlags[edge] & OVERRIDDEN_EDGE) === 0) {
            readTargets[readOut++] = callees[edge];
          }
        }
      }
      readStarts[definitionCount] = readOut;
      const readEdges: EdgeLists = {
        starts: readStarts,
        targets: readTargets.subarray(0, readOut),
      };
      reads = closeMultiWord(local, words, readEdges, computeSccOrder(readEdges), READ_MASK);
    }
  }
  const levels = closeSingleWordReverse(
    local,
    words,
    TEMPORAL_LEVEL_FLAGS,
    LEVEL_EDGE,
    OVERRIDDEN_EDGE,
  );
  const startup = closeSingleWordReverse(
    local,
    words,
    ABOVE_CONSTANT_BOUND,
    BOUND_EDGE,
    OVERRIDDEN_EDGE,
  );
  const closedShown =
    environment.substitutions.size > 0
      ? closeSingleWordReverse(localImpurity, 1, SHOWN_MASK, 0, OVERRIDDEN_EDGE)
      : localImpurity;
  const purity = new Uint32Array(definitionCount);
  {
    let head = 0;
    let tail = 0;
    for (let id = 0; id < definitionCount; id++) {
      const bits = localImpurity[id] & PURITY_MASK;
      if (bits !== 0) {
        purity[id] = bits;
        inQueueBits[id >>> 5] |= 1 << (id & 31);
        workQueue[tail++] = id;
      }
    }
    while (head !== tail) {
      const callee = workQueue[head++];
      if (head === queueCapacity) head = 0;
      inQueueBits[callee >>> 5] &= ~(1 << (callee & 31));
      const calleeFlags = reads[callee * words] | startup[callee];
      const isOnce =
        (calleeFlags & STARTUP_MASK) === 0 &&
        (zeroArityBits[callee >>> 5] & (1 << (callee & 31))) !== 0;
      const isShownSubst = isOnce && (closedShown[callee] & SHOWN_MASK) !== 0;
      if (isOnce && !isShownSubst) continue;
      const bits = purity[callee];
      const start = reverseStarts[callee];
      const end = reverseStarts[callee + 1];
      for (let edge = start; edge < end; edge++) {
        if (isOnce && (reverseFlags[edge] & SUBSTITUTE_EDGE) === 0) continue;
        const caller = reverseCallers[edge];
        const previous = purity[caller];
        const next = previous | bits;
        if (next !== previous) {
          purity[caller] = next;
          const wordIndex = caller >>> 5;
          const bit = 1 << (caller & 31);
          if ((inQueueBits[wordIndex] & bit) === 0) {
            inQueueBits[wordIndex] |= bit;
            workQueue[tail++] = caller;
            if (tail === queueCapacity) tail = 0;
          }
        }
      }
    }
  }
  const rows = reads;
  let hasTlcEval = false;
  let hasEffectful = false;
  for (let id = 0; id < definitionCount; id++) {
    const position = id * words;
    const combined =
      (reads[position] & READ_MASK) |
      (startup[id] & ABOVE_CONSTANT_BOUND) |
      (levels[id] & TEMPORAL_LEVEL_FLAGS) |
      (purity[id] & PURITY_MASK) |
      ((closedShown[id] & SHOWN_MASK) === 0 ? 0 : REEVALUATION_SHOWN);
    rows[position] = combined;
    if ((combined & TLC_EVAL) !== 0) hasTlcEval = true;
    if ((combined & EFFECT_MASK) !== 0) hasEffectful = true;
  }
  for (let edge = 0; edge < callees.length; edge++) {
    const edgeOwner = owners[edge];
    if (edgeOwner === -1) continue;
    const calleeId = callees[edge];
    const callee = rows[calleeId * words];
    if ((callee & PURITY_MASK) === 0) continue;
    if (
      (callee & STARTUP_MASK) !== 0 ||
      (zeroArityBits[calleeId >>> 5] & (1 << (calleeId & 31))) === 0 ||
      ((edgeFlags[edge] & SUBSTITUTE_EDGE) !== 0 && (callee & REEVALUATION_SHOWN) !== 0)
    ) {
      lets.effects[edgeOwner] |= callee & PURITY_MASK;
    }
  }
  for (let number = lets.parents.length - 1; number >= 0; number--) {
    const parent = lets.parents[number];
    if (parent !== -1) lets.effects[parent] |= lets.effects[number];
  }
  const preparedLets: ((Definition | undefined)[] | undefined)[] = [];
  const getPreparedLetNumber = (definition: Definition) => {
    const owner = letOwners.find((noted) => noted.has(definition))?.get(definition);
    const id = owner === undefined ? undefined : ids.get(owner);
    if (owner === undefined || id === undefined || letStarts[id] === -1) return undefined;
    const position = (preparedLets[id] ??= collectLetDefinitions(
      owner,
      environment,
      words,
    )).indexOf(definition);
    return position === -1 ? undefined : letStarts[id] + position;
  };
  const getLetEffects = (definition: Definition) => {
    if (ids.has(definition)) return undefined;
    const number = lets.numbers.get(definition) ?? getPreparedLetNumber(definition);
    return number === undefined ? undefined : lets.effects[number];
  };
  let shownExcept: Uint8Array | null | undefined;
  const initShownExcept = (): Uint8Array | null => {
    for (let index = 0; index < definitionCount; index++) {
      if ((local[index * words] & HAS_EXCEPT_READY) === 0) return null;
    }
    const extraCount = extraReplaced.length;
    const totalCount = definitionCount + extraCount;
    const reached = new Uint8Array(totalCount);
    const queue = totalCount <= queueCapacity ? workQueue : new Int32Array(totalCount);
    let head = 0;
    let tail = 0;
    for (let id = 0; id < definitionCount; id++) {
      if ((local[id * words] & SHOWN_EXCEPT_MASK) !== 0) {
        reached[id] = 1;
        queue[tail++] = id;
      }
    }
    let reverseExtra: Map<number, number[]> | undefined;
    if (extraCallers.length > 0 && extraCount > 0) {
      const extraRows = new Uint32Array(extraCount);
      const extraReady = new Uint8Array(extraCount);
      const extraEdges = new Map<number, number[]>();
      const addExtraEdge = (caller: number, target: number) => {
        const list = extraEdges.get(caller);
        if (list === undefined) extraEdges.set(caller, [target]);
        else list.push(target);
      };
      for (let index = 0; index < extraCallers.length; index++) {
        addExtraEdge(extraCallers[index], extraTargets[index]);
      }
      for (let index = 0; index < extraCount; index++) {
        const replaced = extraReplaced[index];
        const entry = preparedTable?.entries.get(replaced);
        if (entry !== undefined && preparedTable !== undefined) {
          const callerId = definitionCount + index;
          const packIndex = entry >>> PACK_SLOT_BITS;
          const slot = entry & PACK_SLOT_MASK;
          const pack = preparedTable.packs[packIndex];
          const rowFlags = pack.rows[slot * pack.words];
          if ((rowFlags & HAS_EXCEPT_READY) === 0) return null;
          extraRows[index] = rowFlags;
          extraReady[index] = 1;
          const resolvedIds = resolvedPacks[packIndex].calleeIds;
          const edgeStart = pack.edgeStarts[slot];
          const edgeEnd = pack.edgeStarts[slot + 1];
          const packEdgeNameIds = pack.edgeNameIds;
          for (let edgeIndex = edgeStart; edgeIndex < edgeEnd; edgeIndex++) {
            const resolved = resolvedIds[packEdgeNameIds[edgeIndex]];
            const targetId = resolved >= 0 ? resolved : resolved <= -2 ? -resolved - 2 : -1;
            if (targetId !== -1) addExtraEdge(callerId, targetId);
          }
        }
      }
      const ensureExtra = (extraIndex: number) => {
        if (extraReady[extraIndex] !== 0) return;
        extraReady[extraIndex] = 1;
        const replaced = extraReplaced[extraIndex];
        const callerId = definitionCount + extraIndex;
        if (replaced.kind === "Operator") {
          if (isPureConstantLazyDefinition(replaced)) {
            extraRows[extraIndex] = 0;
            return;
          }
          if (getStoredTableForExtra !== undefined) {
            const lazyStored = getLazyStoredBody(replaced);
            if (lazyStored !== undefined && lazyStored.stored.accepted !== undefined) {
              extraRows[extraIndex] = getStoredTableForExtra(lazyStored.stored).collectExtra(
                lazyStored.tree,
                (targetId) => addExtraEdge(callerId, targetId),
              );
              return;
            }
          }
        }
        const collected = collectLocalFacts(
          getFactExpressions(replaced, environment),
          environment,
          words,
        );
        extraRows[extraIndex] = collected.row[0];
        for (let edge = 0; edge < collected.callees.length; edge++) {
          const targetId = ids.get(collected.callees[edge]);
          if (targetId !== undefined) addExtraEdge(callerId, targetId);
        }
        const hasSubstitutions = environment.substitutions.size > 0;
        for (let edge = 0; edge < collected.replacedReferences.length; edge++) {
          const name = collected.replacedReferences[edge].name;
          const target = hasSubstitutions ? (environment.substitutions.get(name) ?? name) : name;
          const callee = environment.replacedDefinitions.get(target);
          const targetId = callee === undefined ? undefined : extraIds.get(callee);
          if (targetId !== undefined) addExtraEdge(callerId, targetId);
        }
      };
      const seenExtra = new Uint8Array(extraCount);
      const pendingExtras: number[] = [];
      for (let index = 0; index < extraTargets.length; index++) {
        const target = extraTargets[index];
        if (target >= definitionCount) {
          const extraIndex = target - definitionCount;
          if (seenExtra[extraIndex] === 0) {
            seenExtra[extraIndex] = 1;
            pendingExtras.push(extraIndex);
          }
        }
      }
      for (let cursor = 0; cursor < pendingExtras.length; cursor++) {
        const extraIndex = pendingExtras[cursor];
        ensureExtra(extraIndex);
        if ((extraRows[extraIndex] & SHOWN_EXCEPT_MASK) !== 0) {
          const nodeId = definitionCount + extraIndex;
          if (reached[nodeId] === 0) {
            reached[nodeId] = 1;
            queue[tail++] = nodeId;
          }
        }
        const outgoing = extraEdges.get(definitionCount + extraIndex);
        if (outgoing !== undefined) {
          for (let index = 0; index < outgoing.length; index++) {
            const target: number = outgoing[index]!;
            if (target >= definitionCount) {
              const nextExtra = target - definitionCount;
              if (seenExtra[nextExtra] === 0) {
                seenExtra[nextExtra] = 1;
                pendingExtras.push(nextExtra);
              }
            }
          }
        }
      }
      reverseExtra = new Map();
      for (const [caller, targets] of extraEdges) {
        for (let index = 0; index < targets.length; index++) {
          const target = targets[index];
          const callers = reverseExtra.get(target);
          if (callers === undefined) reverseExtra.set(target, [caller]);
          else callers.push(caller);
        }
      }
    }
    while (head < tail) {
      const target = queue[head++];
      if (target < definitionCount) {
        const start = reverseStarts[target];
        const end = reverseStarts[target + 1];
        for (let edge = start; edge < end; edge++) {
          const caller = reverseCallers[edge];
          if (reached[caller] === 0) {
            reached[caller] = 1;
            queue[tail++] = caller;
          }
        }
      }
      if (reverseExtra !== undefined) {
        const callers = reverseExtra.get(target);
        if (callers !== undefined) {
          for (let index = 0; index < callers.length; index++) {
            const caller = callers[index];
            if (reached[caller] === 0) {
              reached[caller] = 1;
              queue[tail++] = caller;
            }
          }
        }
      }
    }
    return reached;
  };
  const getShownExceptById = (id: number): boolean | undefined => {
    if (shared !== undefined) return undefined;
    if (shownExcept === undefined) shownExcept = initShownExcept();
    if (shownExcept === null) return undefined;
    return shownExcept[id] === 1;
  };
  const getShownExcept = (definition: Definition): boolean | undefined => {
    if (shared !== undefined) return undefined;
    const id = ids.get(definition);
    if (id === undefined) return undefined;
    return getShownExceptById(id);
  };
  const getFastStartupStatus = (id: number): 0 | 1 | 2 => {
    const flags = rows[id * words];
    if ((flags & ABOVE_CONSTANT_BOUND) !== 0) return 0;
    if ((flags & EFFECT_MASK) !== 0) return 2;
    return getShownExceptById(id) === false ? 1 : 2;
  };
  const isFastDeferrableStartup = (id: number): boolean => getFastStartupStatus(id) !== 2;
  const effects = closeSingleWordReverse(localImpurity, 1, EFFECT_MASK, 0, OVERRIDDEN_EDGE);
  if (onCachedFacts !== undefined && shared === undefined) {
    if (shownExcept === undefined) shownExcept = initShownExcept();
    onCachedFacts({
      definitionCount,
      words,
      local,
      rows,
      effects,
      letStarts,
      letEffects: Uint32Array.from(lets.effects),
      shownExcept: shownExcept === null ? null : shownExcept.subarray(0, definitionCount),
      hasTlcEval,
      hasEffectful,
    });
  }
  const varying = collectReachedBodies(definitions, assumptions, environment, {
    ids,
    effects,
    rows,
    local,
    words,
    lazyGroup: ids.getLazyGroup(),
    lazyBase: ids.getLazyBase(),
    lazyEnd: ids.getLazyBase() >= 0 ? ids.getLazyBase() + ids.getLazyLen() : -1,
    lazyExtraIds: ids.getLazyExtraIds(),
  });
  const hasEffectfulValue = varying.hasEffectfulValue;
  let replayed: Definition[] | undefined;
  return {
    ids,
    definitions,
    getLazyIdAtPos,
    isLazyStoredId,
    rows,
    words,
    hasTlcEval,
    hasEffectful,
    getShownExcept,
    isFastDeferrableStartup,
    getFastStartupStatus,
    getLetEffects,
    getReplayedDefinitions: () => {
      if (replayed === undefined) {
        replayed = [];
        for (let id = 0; id < definitions.length; id++) {
          if ((rows[id * words] & EFFECT_FLAGS.replayed) !== 0) {
            replayed.push(definitions[id]);
          }
        }
      }
      return replayed;
    },
    isVaryingBody: (body) =>
      varying.bodies.has(body) ||
      (hasEffectfulValue && varying.getWalked().parameterBodies.has(body)),
    isStreamedBody: (body) => varying.getWalked().streamedBodies.has(body),
  };
};

const getRow = (definition: Definition, environment: Environment): Uint32Array => {
  const facts = environment.facts;
  const id = facts.ids.get(definition);
  return id === undefined
    ? getExpressionsRow(getFactExpressions(definition, environment), environment)
    : facts.rows.subarray(id * facts.words, (id + 1) * facts.words);
};

const getRowFlags = (definition: Definition, environment: Environment): number => {
  const facts = environment.facts;
  const id = facts.ids.get(definition);
  return id === undefined
    ? getExpressionsRow(getFactExpressions(definition, environment), environment)[0]
    : facts.rows[id * facts.words];
};

const getExpressionsRow = (expressions: Expression[], environment: Environment) => {
  const words = environment.facts.words;
  const local = collectLocalFacts(expressions, environment, words);
  const row = local.row;
  for (let edge = 0; edge < local.callees.length; edge++) {
    const flags = local.edgeFlags[edge];
    const callee = getRow(local.callees[edge], environment);
    if ((flags & OVERRIDDEN_EDGE) === 0) {
      row[0] |= callee[0] & READ_MASK;
      if ((flags & BOUND_EDGE) !== 0) row[0] |= callee[0] & ABOVE_CONSTANT_BOUND;
      if ((flags & LEVEL_EDGE) !== 0) row[0] |= callee[0] & TEMPORAL_LEVEL_FLAGS;
      for (let word = 1; word < words; word++) row[word] |= callee[word];
    }
    if (isPurityInherited(local.callees[edge], flags, callee[0])) row[0] |= callee[0] & PURITY_MASK;
  }
  return row;
};

const isPurityInherited = (callee: Definition, edgeFlags: number, flags: number) =>
  !isEvaluatedOnce(callee, flags) ||
  ((edgeFlags & SUBSTITUTE_EDGE) !== 0 && (flags & REEVALUATION_SHOWN) !== 0);

const getOuterReach = (
  expressions: Expression[],
  scope: ReadonlyMap<string, number>,
  mask = PARAMETER_REACH | EFFECT_REACH,
) => {
  if (scope.size === 0) return 0;
  let reach = 0;
  const visit = (node: Expression): boolean => {
    const name = getReferencedName(node);
    if (name !== undefined && (isLocallyResolved(node) || node.kind === "OperatorReference")) {
      reach |= scope.get(name) ?? 0;
      if ((reach & mask) === mask) return true;
    }
    return someChild(node, visit);
  };
  for (let index = 0; index < expressions.length; index++) {
    if (visit(expressions[index])) break;
  }
  return reach & mask;
};

const isParameterized = (definition: Definition) =>
  definition.kind !== "Function" && definition.params.length > 0;

const isOperatorName = (
  node: Expression,
  scope: ReadonlyMap<string, number>,
  environment: DefinitionNames,
) => {
  const name = getReferencedName(node);
  if (name === undefined || node.kind === "Apply") return false;
  if (isLocallyResolved(node) || scope.has(name)) {
    return ((scope.get(name) ?? 0) & OPERATOR_NAME) !== 0;
  }
  const target = environment.substitutions.get(name) ?? name;
  const definition = environment.definitions.get(target);
  return definition === undefined
    ? (environment.builtins.get(target)?.arity ?? 0) > 0
    : isParameterized(definition);
};

const collectReachedBodies = (
  definitions: Definition[],
  assumptions: Expression[],
  environment: DefinitionNames,
  effectRows: EffectRows,
): VaryingParts => {
  const varyingBodies = new Set<Expression>();
  const streamedBodies = new Set<Expression>();
  const parameterBodies = new Set<Expression>();
  let hasEffectfulValue = false;
  const words = effectRows.words;
  const isEffectfulDefinition = (id: number) => (effectRows.effects[id] & EFFECT_MASK) !== 0;
  const hasSubstitutions = environment.substitutions.size > 0;
  const hasConstants = environment.constants.size > 0;
  const hasEffect = (expressions: Expression[]) => {
    const visitNode = (node: Expression): boolean => {
      if (
        node.kind === "Let" &&
        (environment.boundSubstitutions.lets.has(node) ||
          node.definitions.some((d) => isLetSubstitute(d) || "standardDefinition" in d))
      ) {
        const facts = collectLocalFacts([node], environment, words);
        return (
          (facts.row[0] & EFFECT_MASK) !== 0 ||
          facts.callees.some(
            (callee, edge) =>
              (facts.edgeFlags[edge] & OVERRIDDEN_EDGE) === 0 &&
              isEffectfulDefinition(effectRows.ids.get(callee) ?? -1),
          )
        );
      }
      const name = getReferencedName(node);
      if (name !== undefined && !isLocallyResolved(node)) {
        const target = hasSubstitutions ? (environment.substitutions.get(name) ?? name) : name;
        const definition = getAnalyzedDefinition(environment, target);
        const isOverridden = hasConstants && environment.constants.has(name);
        if (definition !== undefined) {
          if (!isOverridden && isEffectfulDefinition(effectRows.ids.get(definition) ?? -1)) {
            return true;
          }
        } else {
          const builtin = environment.builtins.get(target);
          const builtinName = builtin?.name ?? target;
          if (IMPURE_BUILTINS.has(builtinName) || builtin?.isStateLevel === true) {
            const isLevelRead =
              builtinName === "TLCGet" &&
              node.kind === "Apply" &&
              node.args.length === 1 &&
              node.args[0].kind === "String" &&
              node.args[0].value === "level";
            if (builtinName !== "Assert" && !isLevelRead) return true;
          }
          if (builtin !== undefined && RANDOM_BUILTINS.has(builtin.name)) return true;
        }
      }
      return someChild(node, visitNode);
    };
    for (let index = 0; index < expressions.length; index++) {
      if (visitNode(expressions[index])) return true;
    }
    return false;
  };
  const hasStream = (expressions: Expression[]) => {
    const visitNode = (node: Expression): boolean => {
      if (
        node.kind === "Let" &&
        (environment.boundSubstitutions.lets.has(node) ||
          node.definitions.some((d) => isLetSubstitute(d) || "standardDefinition" in d))
      ) {
        const facts = collectLocalFacts([node], environment, words);
        return (
          (facts.row[0] & STREAMED) !== 0 ||
          facts.callees.some((callee, edge) => {
            const flags = effectRows.rows[(effectRows.ids.get(callee) ?? -1) * words];
            return (
              isPurityInherited(callee, facts.edgeFlags[edge], flags) && (flags & STREAMED) !== 0
            );
          })
        );
      }
      const name = getReferencedName(node);
      if (name !== undefined && !isLocallyResolved(node)) {
        const target = hasSubstitutions ? (environment.substitutions.get(name) ?? name) : name;
        const definition = getAnalyzedDefinition(environment, target);
        if (definition !== undefined) {
          const flags = effectRows.rows[(effectRows.ids.get(definition) ?? -1) * words];
          if (
            (flags & STREAMED) !== 0 &&
            isPurityInherited(definition, target !== name ? SUBSTITUTE_EDGE : 0, flags)
          ) {
            return true;
          }
        } else {
          const builtin = environment.builtins.get(target);
          const builtinName = builtin?.name ?? target;
          if (STREAMED_BUILTINS.has(builtinName)) return true;
        }
      }
      return someChild(node, visitNode);
    };
    for (let index = 0; index < expressions.length; index++) {
      if (visitNode(expressions[index])) return true;
    }
    return false;
  };
  const getReach = (expressions: Expression[], isEffectful: boolean) =>
    (isEffectful && hasEffect(expressions) ? EFFECT_REACH : 0) | getOuterReach(expressions, scope);
  const getDefinitionReach = (
    expressions: Expression[],
    isEffectful: boolean,
    isStreamed: boolean,
  ) =>
    (isEffectful && hasEffect(expressions) ? EFFECT_REACH : 0) |
    (isStreamed && hasStream(expressions) ? STREAM_REACH : 0) |
    getOuterReach(expressions, scope, PARAMETER_REACH | EFFECT_REACH | STREAM_REACH);
  const scope = new Map<string, number>();
  const savedNames: string[] = [];
  const savedValues: (number | undefined)[] = [];
  const pushBinding = (name: string, value: number) => {
    savedNames.push(name);
    savedValues.push(scope.get(name));
    scope.set(name, value);
  };
  const unwindBindings = (mark: number) => {
    while (savedNames.length > mark) {
      const name = savedNames.pop();
      const previous = savedValues.pop();
      if (name === undefined) continue;
      if (previous === undefined) scope.delete(name);
      else scope.set(name, previous);
    }
  };
  const addValue = (expressions: Expression[], isEffectful: boolean) => {
    hasEffectfulValue ||= isEffectful && (getReach(expressions, true) & EFFECT_REACH) !== 0;
  };
  const addBody = (expressions: Expression[], body: Expression, isEffectful: boolean) => {
    const reach = getOuterReach(expressions, scope);
    if ((reach & EFFECT_REACH) !== 0) varyingBodies.add(body);
    else if (reach !== 0) parameterBodies.add(body);
    addValue(expressions, isEffectful);
  };
  const visitBounds = (
    bounds: Bound[],
    body: Expression,
    reach: number,
    isEffectful: boolean,
    isStreamed: boolean,
  ) => {
    const sets: Expression[] = [];
    for (let index = 0; index < bounds.length; index++) {
      const set = bounds[index].set;
      sets.push(set);
      visit(set, isEffectful, isStreamed);
    }
    const boundReach = reach | getReach(sets, isEffectful);
    if (boundReach === 0) {
      visit(body, isEffectful, isStreamed);
      return;
    }
    const mark = savedNames.length;
    const names = getBoundNames(bounds);
    for (let index = 0; index < names.length; index++) {
      pushBinding(names[index], boundReach);
    }
    visit(body, isEffectful, isStreamed);
    unwindBindings(mark);
  };
  const visitDefinition = (definition: Definition, isEffectful: boolean, isStreamed: boolean) => {
    const mark = savedNames.length;
    if (definition.kind !== "Function") {
      for (let index = 0; index < definition.params.length; index++) {
        pushBinding(definition.params[index].name, PARAMETER_REACH);
      }
      visit(definition.body, isEffectful, isStreamed);
      unwindBindings(mark);
      return;
    }
    pushBinding(definition.name, 0);
    addBody([definition.body], definition.body, isEffectful);
    unwindBindings(mark);
    visitBounds(definition.bounds, definition.body, PARAMETER_REACH, isEffectful, isStreamed);
  };
  let isCurrentEffectful = false;
  let isCurrentStreamed = false;
  const visitChild = (child: Expression) => visit(child, isCurrentEffectful, isCurrentStreamed);
  const visit = (node: Expression, isEffectful: boolean, isStreamed: boolean): void => {
    if (isEffectful && node.kind === "Apply") {
      const args = node.args;
      for (let index = 0; index < args.length; index++) {
        const argument = args[index];
        if (isOperatorName(argument, scope, environment)) addValue([argument], true);
      }
    }
    switch (node.kind) {
      case "Lambda": {
        addValue([node.body], isEffectful);
        const mark = savedNames.length;
        for (let index = 0; index < node.params.length; index++) {
          pushBinding(node.params[index], PARAMETER_REACH);
        }
        visit(node.body, isEffectful, isStreamed);
        unwindBindings(mark);
        return;
      }
      case "Let": {
        const isRecursive = node.definitions.some((definition) => definition.isRecursive);
        const sharedReach = isRecursive
          ? getDefinitionReach(
              node.definitions.flatMap(getDefinitionExpressions),
              isEffectful,
              isStreamed,
            )
          : 0;
        const mark = savedNames.length;
        for (let index = 0; index < node.definitions.length; index++) {
          const definition = node.definitions[index];
          const reach = isRecursive
            ? sharedReach
            : !isEffectful && !isStreamed && scope.size === 0
              ? 0
              : getDefinitionReach(getDefinitionExpressions(definition), isEffectful, isStreamed);
          if ((reach & EFFECT_REACH) !== 0 && definition.kind === "Operator") {
            varyingBodies.add(definition.body);
          }
          if ((reach & STREAM_REACH) !== 0) streamedBodies.add(definition.body);
          if (reach !== 0) {
            pushBinding(
              definition.name,
              isParameterized(definition) ? reach | OPERATOR_NAME : reach,
            );
          }
        }
        for (let index = 0; index < node.definitions.length; index++) {
          visitDefinition(node.definitions[index], isEffectful, isStreamed);
        }
        visit(node.body, isEffectful, isStreamed);
        unwindBindings(mark);
        return;
      }
      case "FunctionConstruction":
        addBody([node.body], node.body, isEffectful);
        return visitBounds(node.bounds, node.body, PARAMETER_REACH, isEffectful, isStreamed);
      case "Forall":
      case "Exists":
        return visitBounds(node.bounds, node.body, 0, isEffectful, isStreamed);
      case "SetMap":
        return visitBounds(node.bounds, node.expression, 0, isEffectful, isStreamed);
      case "SetFilter":
        addBody([node.bound.set, node.predicate], node.predicate, isEffectful);
        return visitBounds([node.bound], node.predicate, PARAMETER_REACH, isEffectful, isStreamed);
      case "Choose":
        return node.set
          ? visitBounds(
              [{ pattern: node.pattern, set: node.set }],
              node.body,
              0,
              isEffectful,
              isStreamed,
            )
          : visit(node.body, isEffectful, isStreamed);
      default: {
        isCurrentEffectful = isEffectful;
        isCurrentStreamed = isStreamed;
        forEachChild(node, visitChild);
        return;
      }
    }
  };
  const PURE_INF = 0x7fffffff;
  const hasPureOuterReach = (expressions: Expression[]) => {
    if (scope.size === 0) return false;
    const visitCheck = (node: Expression): boolean => {
      const name = getReferencedName(node);
      if (name !== undefined && (isLocallyResolved(node) || node.kind === "OperatorReference")) {
        const boundDepth = scope.get(name);
        if (boundDepth !== undefined && boundDepth > 0) return true;
      }
      return someChild(node, visitCheck);
    };
    for (let index = 0; index < expressions.length; index++) {
      if (visitCheck(expressions[index])) return true;
    }
    return false;
  };
  const pushPureBinding = (name: string, depthVal: number) => {
    const previous = scope.get(name);
    if (previous !== undefined && previous > 0 && previous <= depthVal) return;
    savedNames.push(name);
    savedValues.push(previous);
    scope.set(name, depthVal);
  };
  let pureChildDepth = 0;
  let pureChildMin = PURE_INF;
  const visitPureChild = (child: Expression) => {
    const childMin = visitPure(child, pureChildDepth);
    if (childMin < pureChildMin) pureChildMin = childMin;
  };
  const visitPureBounds = (bounds: Bound[], body: Expression, depth: number): number => {
    let setMin = PURE_INF;
    for (let index = 0; index < bounds.length; index++) {
      const boundMin = visitPure(bounds[index].set, depth);
      if (boundMin < setMin) setMin = boundMin;
    }
    if (setMin > depth) {
      const bodyMin = visitPure(body, depth);
      return bodyMin < setMin ? bodyMin : setMin;
    }
    const mark = savedNames.length;
    const names = getBoundNames(bounds);
    for (let index = 0; index < names.length; index++) {
      pushPureBinding(names[index], setMin);
    }
    const bodyMin = visitPure(body, depth);
    unwindBindings(mark);
    return bodyMin < setMin ? bodyMin : setMin;
  };
  const visitPure = (node: Expression, depth: number): number => {
    switch (node.kind) {
      case "Number":
      case "Decimal":
      case "String":
      case "ExceptAt":
        return PURE_INF;
      case "Identifier":
        if (node.resolution?.kind === "Local") {
          const boundDepth = scope.get(node.name);
          return boundDepth !== undefined && boundDepth > 0 ? boundDepth : PURE_INF;
        }
        return PURE_INF;
      case "OperatorReference": {
        const boundDepth = scope.get(node.operator);
        return boundDepth !== undefined && boundDepth > 0 ? boundDepth : PURE_INF;
      }
      case "Apply": {
        let min = PURE_INF;
        if (node.resolution?.kind === "Local") {
          const boundDepth = scope.get(node.operator);
          if (boundDepth !== undefined && boundDepth > 0) min = boundDepth;
        }
        const args = node.args;
        for (let index = 0; index < args.length; index++) {
          const childMin = visitPure(args[index], depth);
          if (childMin < min) min = childMin;
        }
        return min;
      }
      case "If": {
        let min = visitPure(node.condition, depth);
        const thenMin = visitPure(node.consequent, depth);
        if (thenMin < min) min = thenMin;
        const elseMin = visitPure(node.alternative, depth);
        return elseMin < min ? elseMin : min;
      }
      case "FieldAccess":
        return visitPure(node.record, depth);
      case "Tuple":
      case "SetEnumeration": {
        let min = PURE_INF;
        const elements = node.elements;
        for (let index = 0; index < elements.length; index++) {
          const childMin = visitPure(elements[index], depth);
          if (childMin < min) min = childMin;
        }
        return min;
      }
      case "Record":
      case "RecordSet": {
        let min = PURE_INF;
        const fields = node.fields;
        for (let index = 0; index < fields.length; index++) {
          const childMin = visitPure(fields[index].value, depth);
          if (childMin < min) min = childMin;
        }
        return min;
      }
      case "And":
      case "Or": {
        let min = PURE_INF;
        const operands = node.operands;
        for (let index = 0; index < operands.length; index++) {
          const childMin = visitPure(operands[index], depth);
          if (childMin < min) min = childMin;
        }
        return min;
      }
      case "FunctionApplication": {
        let min = visitPure(node.function, depth);
        const args = node.args;
        for (let index = 0; index < args.length; index++) {
          const childMin = visitPure(args[index], depth);
          if (childMin < min) min = childMin;
        }
        return min;
      }
      case "Case": {
        let min = PURE_INF;
        const arms = node.arms;
        for (let index = 0; index < arms.length; index++) {
          const condMin = visitPure(arms[index].condition, depth);
          if (condMin < min) min = condMin;
          const armMin = visitPure(arms[index].body, depth);
          if (armMin < min) min = armMin;
        }
        if (node.other !== undefined) {
          const otherMin = visitPure(node.other, depth);
          if (otherMin < min) min = otherMin;
        }
        return min;
      }
      case "Lambda": {
        const mark = savedNames.length;
        const innerDepth = depth + 1;
        for (let index = 0; index < node.params.length; index++) {
          pushPureBinding(node.params[index], innerDepth);
        }
        const bodyMin = visitPure(node.body, innerDepth);
        unwindBindings(mark);
        return bodyMin <= depth ? bodyMin : PURE_INF;
      }
      case "Let": {
        const defs = node.definitions;
        let isRecursive = false;
        let hasFunction = false;
        for (let index = 0; index < defs.length; index++) {
          if (defs[index].isRecursive) isRecursive = true;
          if (defs[index].kind === "Function") hasFunction = true;
        }
        if (isRecursive || hasFunction) {
          let min = PURE_INF;
          const sharedReach = isRecursive
            ? hasPureOuterReach(defs.flatMap(getDefinitionExpressions))
            : false;
          const mark = savedNames.length;
          for (let index = 0; index < defs.length; index++) {
            const def = defs[index];
            const reach = isRecursive
              ? sharedReach
              : scope.size === 0
                ? false
                : hasPureOuterReach(getDefinitionExpressions(def));
            if (reach) {
              pushPureBinding(def.name, depth);
              if (depth < min) min = depth;
            }
          }
          for (let index = 0; index < defs.length; index++) {
            const def = defs[index];
            const defMin = visitPureDefinition(def, depth);
            if (defMin < min) min = defMin;
          }
          const bodyMin = visitPure(node.body, depth);
          unwindBindings(mark);
          return bodyMin < min ? bodyMin : min;
        }
        const mark = savedNames.length;
        let min = PURE_INF;
        for (let index = 0; index < defs.length; index++) {
          const def = defs[index];
          if (def.kind !== "Operator") continue;
          let defMin: number;
          if (def.params.length === 0) {
            defMin = visitPure(def.body, depth);
          } else {
            const paramMark = savedNames.length;
            const innerDepth = depth + 1;
            for (let paramIndex = 0; paramIndex < def.params.length; paramIndex++) {
              pushPureBinding(def.params[paramIndex].name, innerDepth);
            }
            defMin = visitPure(def.body, innerDepth);
            unwindBindings(paramMark);
          }
          if (defMin <= depth) {
            if (defMin < min) min = defMin;
            pushPureBinding(def.name, defMin);
          }
        }
        const bodyMin = visitPure(node.body, depth);
        unwindBindings(mark);
        return bodyMin < min ? bodyMin : min;
      }
      case "FunctionConstruction": {
        let setMin = PURE_INF;
        const bounds = node.bounds;
        for (let index = 0; index < bounds.length; index++) {
          const boundMin = visitPure(bounds[index].set, depth);
          if (boundMin < setMin) setMin = boundMin;
        }
        const mark = savedNames.length;
        const innerDepth = depth + 1;
        const names = getBoundNames(bounds);
        for (let index = 0; index < names.length; index++) {
          pushPureBinding(names[index], innerDepth);
        }
        const bodyMin = visitPure(node.body, innerDepth);
        unwindBindings(mark);
        if (bodyMin <= depth) parameterBodies.add(node.body);
        const bodyOuter = bodyMin <= depth ? bodyMin : PURE_INF;
        return bodyOuter < setMin ? bodyOuter : setMin;
      }
      case "SetFilter": {
        const setMin = visitPure(node.bound.set, depth);
        const mark = savedNames.length;
        const innerDepth = depth + 1;
        const names = getBoundNames([node.bound]);
        for (let index = 0; index < names.length; index++) {
          pushPureBinding(names[index], innerDepth);
        }
        const predMin = visitPure(node.predicate, innerDepth);
        unwindBindings(mark);
        if (setMin <= depth || predMin <= depth) parameterBodies.add(node.predicate);
        const predOuter = predMin <= depth ? predMin : PURE_INF;
        return predOuter < setMin ? predOuter : setMin;
      }
      case "Forall":
      case "Exists":
        return visitPureBounds(node.bounds, node.body, depth);
      case "SetMap":
        return visitPureBounds(node.bounds, node.expression, depth);
      case "Choose":
        return node.set
          ? visitPureBounds([{ pattern: node.pattern, set: node.set }], node.body, depth)
          : visitPure(node.body, depth);
      default: {
        const prevDepth = pureChildDepth;
        const prevMin = pureChildMin;
        pureChildDepth = depth;
        pureChildMin = PURE_INF;
        forEachChild(node, visitPureChild);
        const result = pureChildMin;
        pureChildDepth = prevDepth;
        pureChildMin = prevMin;
        return result;
      }
    }
  };
  const visitPureDefinition = (definition: Definition, depth: number): number => {
    if (definition.kind !== "Function") {
      const mark = savedNames.length;
      const innerDepth = depth + 1;
      for (let index = 0; index < definition.params.length; index++) {
        pushPureBinding(definition.params[index].name, innerDepth);
      }
      const bodyMin = visitPure(definition.body, innerDepth);
      unwindBindings(mark);
      return bodyMin <= depth ? bodyMin : PURE_INF;
    }
    const fnMark = savedNames.length;
    pushBinding(definition.name, 0);
    if (hasPureOuterReach([definition.body])) parameterBodies.add(definition.body);
    unwindBindings(fnMark);
    let setMin = PURE_INF;
    const bounds = definition.bounds;
    for (let index = 0; index < bounds.length; index++) {
      const boundMin = visitPure(bounds[index].set, depth);
      if (boundMin < setMin) setMin = boundMin;
    }
    const mark = savedNames.length;
    const innerDepth = depth + 1;
    const names = getBoundNames(bounds);
    for (let index = 0; index < names.length; index++) {
      pushPureBinding(names[index], innerDepth);
    }
    const bodyMin = visitPure(definition.body, innerDepth);
    unwindBindings(mark);
    const bodyOuter = bodyMin <= depth ? bodyMin : PURE_INF;
    return bodyOuter < setMin ? bodyOuter : setMin;
  };
  const isStreamedDefinition = (id: number) => (effectRows.rows[id * words] & STREAMED) !== 0;
  const visitBody = (definition: Definition, isEffectful: boolean, isStreamed: boolean) => {
    if (!environment.bodyValues.has(definition.body)) {
      if (!isEffectful && !isStreamed) {
        visitPureDefinition(definition, 0);
      } else {
        visitDefinition(definition, isEffectful, isStreamed);
      }
    }
  };
  for (let id = 0; id < definitions.length; id++) {
    if (isEffectfulDefinition(id)) {
      visitBody(definitions[id], true, isStreamedDefinition(id));
    }
  }
  for (const assumption of assumptions) {
    visit(assumption, hasEffect([assumption]), hasStream([assumption]));
  }
  const isEveryBodyWalked = hasEffectfulValue;
  const walked = { parameterBodies, streamedBodies };
  let walkedCount = 0;
  const deferredGroups: {
    bodies: DeferredBodyGroup;
    pending: Map<Definition, boolean>;
    cursor: number;
    lazyBase: number;
    lazyEnd: number;
  }[] = [];
  const deferredByBodies = new Map<
    DeferredBodyGroup,
    {
      bodies: DeferredBodyGroup;
      pending: Map<Definition, boolean>;
      cursor: number;
      lazyBase: number;
      lazyEnd: number;
    }
  >();
  const skipLazyGroup = effectRows.lazyGroup;
  const skipLazyBase = skipLazyGroup !== undefined ? (effectRows.lazyBase ?? -1) : -1;
  const skipLazyEnd = skipLazyGroup !== undefined ? (effectRows.lazyEnd ?? -1) : -1;
  const skipLazyExtraIds = effectRows.lazyExtraIds;
  const walkOneId = (id: number) => {
    if (isEffectfulDefinition(id)) return;
    const isStreamed = isStreamedDefinition(id);
    if (isEveryBodyWalked || isStreamed) {
      if ((effectRows.local[id * words] & NO_BODY_CONSTRUCT) !== 0 && !isStreamed) {
        return;
      }
      const definition = definitions[id];
      if (getBuiltBody(definition) === undefined) {
        const lazyBodies = getDeferredBodyGroup(definition);
        if (lazyBodies !== undefined) {
          let group = deferredByBodies.get(lazyBodies);
          if (group === undefined) {
            group = {
              bodies: lazyBodies,
              pending: new Map(),
              cursor: lazyBodies.built?.length ?? 0,
              lazyBase: -1,
              lazyEnd: -1,
            };
            deferredByBodies.set(lazyBodies, group);
            deferredGroups.push(group);
          }
          group.pending.set(definition, isStreamed);
          return;
        }
      }
      visitBody(definition, false, isStreamed);
    }
  };
  return {
    bodies: varyingBodies,
    hasEffectfulValue,
    getWalked: () => {
      for (; walkedCount < definitions.length; walkedCount++) {
        if (
          skipLazyGroup !== undefined &&
          walkedCount === skipLazyBase &&
          skipLazyEnd > skipLazyBase
        ) {
          let group = deferredByBodies.get(skipLazyGroup);
          if (group === undefined) {
            group = {
              bodies: skipLazyGroup,
              pending: new Map(),
              cursor: 0,
              lazyBase: skipLazyBase,
              lazyEnd: skipLazyEnd,
            };
            deferredByBodies.set(skipLazyGroup, group);
            deferredGroups.push(group);
          } else {
            group.lazyBase = skipLazyBase;
            group.lazyEnd = skipLazyEnd;
            group.cursor = 0;
          }
          if (skipLazyExtraIds !== undefined) {
            for (let i = 0; i < skipLazyExtraIds.length; i++) {
              walkOneId(skipLazyExtraIds[i]);
            }
          }
          walkedCount = skipLazyEnd - 1;
          continue;
        }
        walkOneId(walkedCount);
      }
      for (let index = 0; index < deferredGroups.length; index++) {
        const group = deferredGroups[index];
        const built = group.bodies.built;
        if (built === undefined || group.cursor >= built.length) continue;
        const pending = group.pending;
        const lazyBase = group.lazyBase;
        const lazyEnd = group.lazyEnd;
        for (; group.cursor < built.length; group.cursor++) {
          const builtDefinition = built[group.cursor];
          const isStreamed = pending.get(builtDefinition);
          if (isStreamed !== undefined) {
            pending.delete(builtDefinition);
            visitBody(builtDefinition, false, isStreamed);
          } else if (lazyBase >= 0) {
            const id = effectRows.ids.get(builtDefinition);
            if (id !== undefined && id >= lazyBase && id < lazyEnd && !isEffectfulDefinition(id)) {
              const streamed = isStreamedDefinition(id);
              if (
                streamed ||
                (isEveryBodyWalked && (effectRows.local[id * words] & NO_BODY_CONSTRUCT) === 0)
              ) {
                visitBody(builtDefinition, false, streamed);
              }
            }
          }
        }
      }
      return walked;
    },
  };
};

export const isConstantLevel = (definition: Definition, environment: Environment) =>
  (getRowFlags(definition, environment) & STARTUP_MASK) === 0;

export const isEvaluatedAtStartup = (definition: Definition, environment: Environment) =>
  (getRowFlags(definition, environment) & ABOVE_CONSTANT_BOUND) === 0;

export const isReevaluationShown = (definition: Definition, environment: Environment) =>
  (getRowFlags(definition, environment) & (REEVALUATION_SHOWN | STARTUP_MASK)) !== 0;

const EFFECT_FLAGS = {
  any: IMPURE,
  repeated: REPEATED_EFFECT,
  streamed: STREAMED,
  replayed: EFFECT_MASK,
  varying: EFFECT_MASK,
  reevaluated: IMPURE | RANDOM,
  rethrown: REPEATED_EFFECT | RANDOM | TLC_EVAL | LEVEL_READ,
  traced: TRACE_READ,
  leveled: LEVEL_READ,
  tlcEval: TLC_EVAL,
  nonPrintEffect: NON_PRINT_EFFECT | RANDOM | LEVEL_READ | TRACE_READ,
};

export const isExpressionImpure = (
  expressions: Expression[],
  environment: Environment,
  effect: keyof typeof EFFECT_FLAGS,
) => (getExpressionsRow(expressions, environment)[0] & EFFECT_FLAGS[effect]) !== 0;

export const hasEffectfulDefinition = (environment: Environment) => environment.facts.hasEffectful;

export const isBodyVarying = (
  expressions: Expression[],
  body: Expression,
  environment: Environment,
) =>
  environment.facts.isVaryingBody(body) || isExpressionImpure(expressions, environment, "varying");

export const isImpureDefinition = (
  definition: Definition,
  environment: Environment,
  effect: keyof typeof EFFECT_FLAGS = "any",
) =>
  ((environment.facts.getLetEffects(definition) ?? getRowFlags(definition, environment)) &
    EFFECT_FLAGS[effect]) !==
  0;

export const isDefinitionVarying = (definition: Definition, environment: Environment) =>
  environment.facts.isVaryingBody(definition.body) ||
  isImpureDefinition(definition, environment, "varying");

export const isDefinitionStreamed = (definition: Definition, environment: Environment) =>
  environment.facts.isStreamedBody(definition.body) ||
  isImpureDefinition(definition, environment, "streamed");

const hasDirectTlcEval = (expression: Expression, environment: Environment): boolean => {
  const hasSubstitutions = environment.substitutions.size > 0;
  const visit = (node: Expression): boolean => {
    const name = getReferencedName(node);
    if (name !== undefined && !isLocallyResolved(node)) {
      const target = hasSubstitutions ? (environment.substitutions.get(name) ?? name) : name;
      if (getAnalyzedDefinition(environment, target) === undefined) {
        const builtinName = environment.builtins.get(target)?.name ?? target;
        if (builtinName === "TLCEval") return true;
      }
    }
    if (node.kind === "Identifier") {
      const substitute = environment.boundSubstitutions.references.get(node);
      if (substitute !== undefined && visit(substitute)) return true;
    }
    if (node.kind === "Selection") return visit(node.expression);
    return someChild(node, visit);
  };
  return visit(expression);
};

export const isTlcEvalReached = (expression: Expression, environment: Environment) =>
  environment.facts.hasTlcEval
    ? (getExpressionsRow([expression], environment)[0] & TLC_EVAL) !== 0
    : hasDirectTlcEval(expression, environment);

export const isDefinitionTlcEval = (definition: Definition, environment: Environment) =>
  isImpureDefinition(definition, environment, "tlcEval");

export const hasShownExcept = (definition: Definition, environment: Environment) =>
  environment.facts.getShownExcept(definition);

export const getDefinitionLevel = (definition: Definition, environment: Environment) => {
  const flags = getRowFlags(definition, environment) & TEMPORAL_LEVEL_FLAGS;
  return flags === TEMPORAL_LEVEL_FLAGS
    ? TEMPORAL_LEVEL
    : flags === ACTION_LEVEL_FLAGS
      ? ACTION_LEVEL
      : flags === VARIABLE_LEVEL_FLAGS
        ? VARIABLE_LEVEL
        : CONSTANT_LEVEL;
};

const toVariables = (row: Uint32Array) => {
  const variables: number[] = [];
  for (let word = 1; word < row.length; word++) {
    for (let bits = row[word]; bits !== 0; bits &= bits - 1) {
      variables.push(((word - 1) << 5) + (31 - Math.clz32(bits & -bits)));
    }
  }
  return variables;
};

export const getReadVariables = (
  expression: Expression,
  environment: Environment,
): number[] | undefined => {
  const row = getExpressionsRow([expression], environment);
  return row[0] & READS_IMPURE ? undefined : toVariables(row);
};

export const isNonconstant = (expression: Expression, environment: Environment) =>
  (getExpressionsRow([expression], environment)[0] & NONCONSTANT) !== 0;

export const isActionLevel = (expression: Expression, environment: Environment) =>
  (getExpressionsRow([expression], environment)[0] & ACTION_LEVEL_FLAGS) === ACTION_LEVEL_FLAGS;

const UNSAFE_OPERATOR_FLAGS = 64 | 128 | READS_IMPURE | IMPURE | RANDOM;

export const isPureStateOperator = (closure: Closure, environment: Environment) => {
  const flags =
    closure.definition === undefined || environment.bodyValues.has(closure.body)
      ? getExpressionsRow([closure.body], environment)[0]
      : getRowFlags(closure.definition, environment);
  return (flags & UNSAFE_OPERATOR_FLAGS) === 0;
};

export const isNonconstantOperator = (closure: Closure, environment: Environment) =>
  closure.definition === undefined || environment.bodyValues.has(closure.body)
    ? isNonconstant(closure.body, environment)
    : (getRowFlags(closure.definition, environment) & NONCONSTANT) !== 0;
