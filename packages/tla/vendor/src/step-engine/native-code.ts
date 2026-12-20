import {
  getChildren,
  type Bound,
  type Definition,
  type ExceptPathStep,
  type Expression,
  type OperatorDefinition,
  type SourceLocation,
  type SourceRange,
} from "../ast";
import { getIntegerTuple } from "../codegen";
import { bindValue, evaluate, type Scope } from "../evaluate";
import { TlaStepEngineFallback } from "../errors";
import {
  CODE_KINDS,
  findStoredTreeByName,
  getLazyStoredBody,
  getStoredBody,
  type LazyStoredCode,
  type StoredCodeView,
} from "../lazy-body";
import { DEFINITION_RESOLUTION, LOCAL_RESOLUTION } from "../resolve";
import {
  applyFunction,
  createEnumeratedSet,
  createFunction,
  createModelValue,
  createRecord,
  createTuple,
  EMPTY_SET,
  getFunctionClass,
  getSequenceElements,
  hashUniqueString,
  isElementOf,
  stringToUnits,
  TextUnits,
  updateFunction,
  valuesEqual,
  type FunctionValue,
  type SetValue,
  type Value,
} from "../values";
import {
  isDiskUnitCacheEnabled,
  loadCompiledFragmentsImage,
  registerFragmentCacheFlusher,
  saveCompiledFragmentsCachedData,
  saveCompiledFragmentsImage,
  type BinaryFragmentsImage,
  type CachedFragmentRecord,
  type CachedFragmentRefSlot,
  type EncodedFragmentRef,
} from "../typescript/spec/module-unit";
import {
  callTla,
  getGlobalValue,
  getOperatorGlobalValue,
  getShortName,
  getTlaDefinition,
  inferKind,
  isStop,
  type Program,
} from "./program";
import { addCount, counts, registers, STATE, type Kind } from "./engine";
import {
  createField,
  FIELDS,
  getField,
  getFieldOf,
  getList,
  getNumber,
  getString,
  lookup,
  type Field,
} from "./heap";
import {
  dataDesc,
  EMPTY,
  isEmptyModel,
  fromTla,
  NCompletion,
  getType,
  NCallee,
  NCtx,
  NLocalBase,
  NObj,
  NRecord,
  NRef,
  NSavedFrame,
  NSym,
  numberFromTla,
  Raw,
  toRaw,
  toTla,
  unitsToNames,
  unitsToString,
  type NativeValue,
} from "./native-values";

export type Rep = "n" | "raw" | "units" | "names" | "state" | "result" | "record" | "iterated";

export const ABRUPT: unique symbol = Symbol("abrupt");

export class NIterated {
  readonly value: NativeValue;
  readonly completion: NCompletion | undefined;
  readonly it: Value;

  constructor(value: NativeValue, completion: NCompletion | undefined, iteratorRecord: Value) {
    this.value = value;
    this.completion = completion;
    this.it = iteratorRecord;
  }
}

export type Slot =
  | NativeValue
  | NCompletion
  | NRecord
  | NIterated
  | NSavedFrame
  | typeof ABRUPT
  | typeof STATE;

type DirectRun = (helpers: unknown, references: unknown[], ...args: Slot[]) => Slot;

export const toNative = (slot: Slot): NativeValue => {
  if (typeof slot !== "object") {
    if (slot === ABRUPT || slot === STATE) {
      throw new TlaStepEngineFallback("a value of another rep");
    }
    return slot;
  }
  if (slot === null || slot instanceof NObj || Array.isArray(slot)) return slot;
  if (
    slot instanceof NCompletion ||
    slot instanceof NRecord ||
    slot instanceof NIterated ||
    slot instanceof NSavedFrame
  ) {
    throw new TlaStepEngineFallback("a value of another rep");
  }
  return slot;
};

const isTla = (slot: Slot): slot is Value =>
  typeof slot === "object"
    ? slot !== null && "kind" in slot
    : typeof slot === "string" || typeof slot === "number" || typeof slot === "boolean";

export const toValue = (slot: Slot): Value => {
  if (!isTla(slot)) throw new TlaStepEngineFallback("a TLA+ value of another rep");
  return slot;
};

export const toObject = (slot: Slot): NObj => {
  if (!(slot instanceof NObj)) throw new TlaStepEngineFallback("an object that isn't one");
  return slot;
};

const toResult = (slot: Slot): NativeValue | typeof ABRUPT =>
  slot === ABRUPT ? ABRUPT : toNative(slot);

const toCompletion = (slot: Slot): NCompletion => {
  if (!(slot instanceof NCompletion)) throw new TlaStepEngineFallback("a completion");
  return slot;
};

const getIterated = (slot: Slot): NIterated => {
  if (!(slot instanceof NIterated)) throw new TlaStepEngineFallback("an iterated result");
  return slot;
};

const getResultCompletion = (result: Slot, comp: Slot) =>
  result === ABRUPT
    ? toCompletion(comp)
    : new NCompletion("normal", toNative(result), registers.constants.empty);

interface Code {
  rep: Rep;
  js: string;
  constant?: Value;
  isNormal?: boolean;
  isBool?: boolean;
}

interface Local {
  slot: number;
  rep: Rep;
  version: number;
  isEntryState?: boolean;
  isNormal?: boolean;
}

interface Unit {
  exceptAt?: number;
  natives: NativePorts;
  slotCount: number;
  version: number;
  versions: number;
  entryFrameSlot: number | undefined;
  references: unknown[];
  refIds: Map<unknown, string> | undefined;
  functions: string[];
  isCrossing: boolean;
  isLoop: boolean;
  inlined: number;
  branchDepth: number;
  scopeUndoNames: string[];
  scopeUndoPrev: (Local | undefined)[];
}

export interface Fragment {
  rep: Rep;
  slotCount: number;
  arity: number;
  isCrossing: boolean;
  isLoop?: boolean;
  refs: unknown[];
  run: DirectRun;
}

interface RepSlots {
  n: NativeValue;
  raw: Value;
  units: string;
  names: string[];
  state: typeof STATE;
  result: NativeValue | typeof ABRUPT;
  record: NRecord;
  iterated: NIterated;
}

export type PortArgs<Params extends readonly Rep[]> = {
  [Index in keyof Params]: RepSlots[Params[Index]];
};

export interface Port {
  params: readonly Rep[];
  ret: Rep;
  run(...args: readonly Slot[]): Slot;
}

export interface NativePorts {
  program: Program;
  ports: Map<string, Port>;
  fragments: Map<string, Fragment | null>;
  templates: Map<string, DirectRun>;
  calls: (Fragment | null)[];
  callKeys: (string | null)[];
  bodies: (Fragment | null)[];
  bodyKeys: (string | null)[];
  declarations: Map<number, Fragment | null>;
  declarationKeys: Map<number, string | null>;
  instantiations: (Fragment | null)[];
  instantiationKeys: (string | null)[];
  iterations: (Fragment | null)[];
  iterationKeys: (string | null)[];
  fastBodyState?: FastBodyBuilderState;
  storedCompiler?: StoredCompilerState;
  portsByKey?: Map<string, Port>;
  fragmentCache?: FragmentCacheState;
}

const resolveStoredDispatch = (
  natives: NativePorts,
  definition: Definition & { kind: "Operator" },
  args: Value[],
): string | null | undefined => {
  const lazy = getStoredBody(definition);
  if (lazy === undefined) return undefined;
  const code = lazy.stored.code;
  const params = definition.params;
  const paramCount = params.length;
  let node = lazy.stored.bodyNodes[lazy.tree];
  while (code.kinds[node] === CODE_KINDS.If) {
    const first = code.firsts[node];
    const condition = code.operands[first];
    if (
      code.kinds[condition] !== CODE_KINDS.Apply ||
      code.counts[condition] !== 2 ||
      code.texts[code.names[condition]] !== "<="
    ) {
      return undefined;
    }
    const conditionFirst = code.firsts[condition];
    const left = code.operands[conditionFirst];
    const right = code.operands[conditionFirst + 1];
    if (code.kinds[right] !== CODE_KINDS.Number) return undefined;
    const limit = Number(code.texts[code.names[right]]);
    let value: Value | undefined;
    if (code.kinds[left] === CODE_KINDS.Identifier) {
      const targetName = code.texts[code.names[left]];
      for (let index = 1; index < paramCount; index++) {
        if (params[index].name === targetName) {
          value = args[index];
          break;
        }
      }
    } else if (code.kinds[left] === CODE_KINDS.FieldAccess) {
      const record = code.operands[code.firsts[left]];
      if (code.kinds[record] !== CODE_KINDS.Identifier) return undefined;
      const recordName = code.texts[code.names[record]];
      const fieldName = code.texts[code.names[left]];
      for (let index = 1; index < paramCount; index++) {
        if (params[index].name === recordName) {
          const field = FIELDS_BY_NAME.get(fieldName) ?? createField(fieldName);
          value = getField(args[index], field);
          break;
        }
      }
    } else {
      return undefined;
    }
    if (typeof value !== "number") return undefined;
    node = value <= limit ? code.operands[first + 1] : code.operands[first + 2];
  }
  if (code.kinds[node] !== CODE_KINDS.Apply) return null;
  const count = code.counts[node];
  if (count > paramCount) return null;
  const first = code.firsts[node];
  for (let index = 0; index < count; index++) {
    const argument = code.operands[first + index];
    if (
      code.kinds[argument] !== CODE_KINDS.Identifier ||
      code.texts[code.names[argument]] !== params[index].name
    ) {
      return null;
    }
  }
  const operator = code.texts[code.names[node]];
  const qualified = `${operator}@ProgramCode`;
  if (
    (natives.fragmentCache?.loadedImage !== undefined &&
      lookupCachedFragmentIndex(natives.fragmentCache.loadedImage, qualified) !== -1) ||
    findStoredTreeByName(lazy.stored, operator) !== -1
  ) {
    return qualified;
  }
  return getTlaDefinition(natives.program, qualified) !== undefined ? qualified : undefined;
};

const resolveDispatch = (natives: NativePorts, hook: string, args: Value[]) => {
  const definition = getTlaDefinition(natives.program, hook);
  let resolved: string | null = null;
  if (definition?.kind === "Operator") {
    const stored = resolveStoredDispatch(natives, definition, args);
    if (stored !== undefined) return stored;
    const scope = definition.params.reduce<Scope | undefined>(
      (inner, param, index) => (index === 0 ? inner : bindValue(inner, param.name, args[index])),
      undefined,
    );
    let expression = definition.body;
    while (expression.kind === "If") {
      expression = evaluate(expression.condition, { ...natives.program.context, scope })
        ? expression.consequent
        : expression.alternative;
    }
    const names = definition.params.map((param) => param.name);
    if (
      expression.kind === "Apply" &&
      expression.args.every(
        (argument, index) => argument.kind === "Identifier" && argument.name === names[index],
      )
    ) {
      resolved = expression.operator;
    }
  }
  return resolved;
};

const ensureDenseTable = <T>(table: (T | null)[], id: number): void => {
  if (id >= table.length && id < 65536) {
    for (let i = table.length; i <= id; i++) {
      table.push(undefined as unknown as T | null);
    }
  }
};

const lookupCachedDispatch = (
  natives: NativePorts,
  hook: string,
  id: number,
): string | null | undefined => {
  const cache = natives.fragmentCache;
  if (cache === undefined) return undefined;
  let map: Map<number, string | null> | undefined;
  switch (hook) {
    case "ProgramCallCode@ProgramCode":
      map = cache.callDispatches;
      break;
    case "ProgramInstantiateCode@ProgramCode":
      map = cache.instantiationDispatches;
      break;
    case "ProgramLoopIteration@ProgramCode":
      map = cache.iterationDispatches;
      break;
    case "ProgramRunBody@ProgramCode":
      map = cache.bodyDispatches;
      break;
    default:
      map = cache.declarationDispatches;
      break;
  }
  return map !== undefined && map.has(id) ? map.get(id) : undefined;
};

const getDispatched = (
  natives: NativePorts,
  table: (Fragment | null)[],
  keys: (string | null)[] | undefined,
  hook: string,
  args: Value[],
  id: number,
  isLoop = false,
) => {
  const found = table[id];
  if (found !== undefined) return found;
  const cachedKey = lookupCachedDispatch(natives, hook, id);
  const key = cachedKey !== undefined ? cachedKey : resolveDispatch(natives, hook, args);
  if (keys !== undefined) {
    ensureDenseTable(keys, id);
    keys[id] = key;
  }
  const fragment = key === null ? null : getFragment(natives, key, isLoop);
  ensureDenseTable(table, id);
  table[id] = fragment;
  return fragment;
};

const nextVersion = (unit: Unit) => {
  unit.version = ++unit.versions;
  return unit.version;
};

export const abrupt = (completion: NCompletion): typeof ABRUPT => {
  registers.nativeHeap.completion = completion;
  return ABRUPT;
};

const updateEmpty = (completion: NCompletion, value: NativeValue) =>
  completion.value === EMPTY
    ? new NCompletion(completion.type, value, completion.target)
    : completion;

const REGEXP_FIELDS = {
  ok: createField("ok"),
  pattern: createField("pattern"),
  groups: createField("groups"),
  singles: createField("singles"),
};

const getConstantUnits = (unit: Unit, scope: Map<string, Local>, expression: Expression) =>
  expression.kind === "Apply" &&
  getShortName(expression.operator) === "Str" &&
  expression.args.length === 1
    ? compileExpression(unit, scope, expression.args[0]).constant
    : undefined;

const compileRegExpSlots = (program: Program, source: Value, flags: Value) => {
  const flagUnits = getList(flags).map(getNumber);
  const flagText = String.fromCharCode(...flagUnits);
  if (!/^[dgimsuvy]*$/.test(flagText) || new Set(flagUnits).size !== flagUnits.length) {
    return undefined;
  }
  const isU = flagText.includes("u");
  const isV = flagText.includes("v");
  const parsed = callTla(program, "ParsePattern@ESRuntime", [source, isU, isV]);
  if (getFieldOf(parsed, REGEXP_FIELDS.ok) !== true) return undefined;
  const pattern = getFieldOf(parsed, REGEXP_FIELDS.pattern);
  const groups = getFieldOf(pattern, REGEXP_FIELDS.groups);
  const rer = createRecord([
    ["ic", flagText.includes("i")],
    ["multiline", flagText.includes("m")],
    ["dotAll", flagText.includes("s")],
    ["u", isU],
    ["v", isV],
    ["groups", groups],
  ]);
  return [
    source,
    flags,
    callTla(program, "RxCompilePattern@ESRuntime", [pattern, rer]),
    groups,
    callTla(program, "RxFoldedSingles@ESRuntime", [
      getFieldOf(pattern, REGEXP_FIELDS.singles),
      rer,
    ]),
  ];
};

const createRegExp = (slots: Value[]) => {
  const heap = registers.nativeHeap;
  const prototype = heap.getRef(getNumber(lookup(heap.getField(FIELDS.realm), "RegExpPrototype")));
  const id = heap.allocObject(
    prototype,
    "regexp",
    createRecord([
      ["source", slots[0]],
      ["flags", slots[1]],
      ["matcher", slots[2]],
      ["groups", slots[3]],
      ["foldedSingles", slots[4]],
      ["realm", heap.getField(FIELDS.realmId)],
      ["legacy", true],
    ]),
  );
  heap.putOwn(id, "lastIndex", dataDesc(0, true, false, false));
  return heap.getRef(id);
};

const tryFinallyThen = (completion: NCompletion, result: Slot) => {
  if (result === ABRUPT) {
    const thrown = registers.nativeHeap.completion;
    return thrown.value === EMPTY ? abrupt(updateEmpty(thrown, undefined)) : ABRUPT;
  }
  const updated = updateEmpty(completion, undefined);
  return updated.type === "normal" ? updated.value : abrupt(updated);
};

export const toIterated = (result: NativeValue | typeof ABRUPT, iteratorRecord: Value) =>
  result === ABRUPT
    ? new NIterated(undefined, registers.nativeHeap.completion, iteratorRecord)
    : new NIterated(result, undefined, iteratorRecord);

export const getIteratedResult = (iterated: NIterated) =>
  iterated.completion === undefined ? iterated.value : abrupt(iterated.completion);

const fromIteratedCompletion = (completion: NCompletion, iteratorRecord: Value) => {
  if (completion.type !== "normal") return new NIterated(undefined, completion, iteratorRecord);
  if (!isEmptyModel(completion.target)) {
    throw new TlaStepEngineFallback("a normal completion with a target");
  }
  return new NIterated(completion.value, undefined, iteratorRecord);
};

const getCompletion = (result: Slot) =>
  result === ABRUPT
    ? registers.nativeHeap.completion
    : new NCompletion("normal", toNative(result), registers.constants.empty);

const completionToTla = (completion: NCompletion) =>
  registers.constants.makeCompletion([completion.type, toTla(completion.value), completion.target]);

const toResultRecord = (state: Value, completion: NCompletion) =>
  completion.type === "iterate"
    ? createRecord([
        ["s", state],
        ["c", completionToTla(completion)],
        ["ctx", toTla(completion.ctx)],
      ])
    : registers.constants.makeResult([state, completionToTla(completion)]);

const completionFromTla = (record: Value) => {
  const type = getString(getFieldOf(record, FIELDS.type));
  if (type === "suspend") throw new TlaStepEngineFallback("a suspension");
  return new NCompletion(
    type,
    fromTla(getFieldOf(record, FIELDS.value)),
    getFieldOf(record, FIELDS.target),
  );
};

const fromCompletion = (record: Value): NativeValue | typeof ABRUPT => {
  const completion = completionFromTla(record);
  if (completion.type === "normal") {
    if (!isEmptyModel(completion.target)) {
      throw new TlaStepEngineFallback("a normal completion with a target");
    }
    return completion.value;
  }
  return abrupt(completion);
};

const callCrossing = (program: Program, key: string, reps: Rep[], args: Slot[]) => {
  const isCarrying = reps.some((rep) => rep === "state" || rep === "result" || rep === "iterated");
  addCount(counts.crossings, key);
  const state = isCarrying ? registers.nativeHeap.materialize() : undefined;
  const values = args.map((argument, index) => {
    switch (reps[index]) {
      case "n":
        return toTla(toNative(argument));
      case "state":
      case "result":
        if (state === undefined) throw new TlaStepEngineFallback("a crossing without a state");
        return reps[index] === "state" ? state : toResultRecord(state, getCompletion(argument));
      case "iterated": {
        if (state === undefined) throw new TlaStepEngineFallback("a crossing without a state");
        const iterated = getIterated(argument);
        return createRecord([
          ["s", state],
          [
            "c",
            completionToTla(
              iterated.completion ??
                new NCompletion("normal", iterated.value, registers.constants.empty),
            ),
          ],
          ["it", iterated.it],
        ]);
      }
      default:
        return toValue(argument);
    }
  });
  return callTla(program, key, values);
};

export const crossResult = (
  program: Program,
  key: string,
  reps: Rep[],
  args: Slot[],
): NativeValue | typeof ABRUPT => {
  const out = callCrossing(program, key, reps, args);
  const context = getField(out, FIELDS.ctx);
  if (
    typeof out !== "object" ||
    out.kind !== "Function" ||
    out.domain.length !== (context === undefined ? 2 : 3)
  ) {
    throw new TlaStepEngineFallback(`a result of ${key} with other fields`);
  }
  registers.nativeHeap.rebase(getFieldOf(out, FIELDS.s));
  if (context === undefined) return fromCompletion(getFieldOf(out, FIELDS.c));
  const completion = completionFromTla(getFieldOf(out, FIELDS.c));
  return abrupt(
    new NCompletion(completion.type, completion.value, completion.target, fromTla(context)),
  );
};

const crossIterated = (program: Program, key: string, reps: Rep[], args: Slot[]) => {
  const out = callCrossing(program, key, reps, args);
  if (typeof out !== "object" || out.kind !== "Function" || out.domain.length !== 3) {
    throw new TlaStepEngineFallback(`an iterated result of ${key} with other fields`);
  }
  registers.nativeHeap.rebase(getFieldOf(out, FIELDS.s));
  return fromIteratedCompletion(
    completionFromTla(getFieldOf(out, FIELDS.c)),
    getFieldOf(out, FIELDS.it),
  );
};

export const crossState = (
  program: Program,
  key: string,
  reps: Rep[],
  args: Slot[],
): typeof STATE => {
  registers.nativeHeap.rebase(callCrossing(program, key, reps, args));
  return STATE;
};

export const crossRecord = (program: Program, key: string, reps: Rep[], args: Slot[]) => {
  const out = callCrossing(program, key, reps, args);
  registers.nativeHeap.rebase(getFieldOf(out, FIELDS.s));
  if (typeof out !== "object" || out.kind !== "Function") {
    throw new TlaStepEngineFallback("a record");
  }
  const fields: Record<string, NativeValue> = {};
  for (let index = 0; index < out.domain.length; index++) {
    const name = getString(out.domain[index]);
    if (name !== "s") fields[name] = fromTla(out.range[index]);
  }
  return new NRecord(fields);
};

export const cross = (
  program: Program,
  key: string,
  reps: Rep[],
  result: Rep,
  args: Slot[],
): Slot => {
  switch (result) {
    case "n":
      return fromTla(callCrossing(program, key, reps, args));
    case "raw":
      return callCrossing(program, key, reps, args);
    case "state":
      return crossState(program, key, reps, args);
    case "result":
      return crossResult(program, key, reps, args);
    case "iterated":
      return crossIterated(program, key, reps, args);
    default:
      return crossRecord(program, key, reps, args);
  }
};

const KIND_OF: Record<Rep, Kind> = {
  n: "value",
  raw: "value",
  units: "value",
  names: "value",
  state: "state",
  result: "result",
  record: "record",
  iterated: "iterated",
};

const REP_OF: Record<Kind, Rep> = {
  value: "n",
  state: "state",
  result: "result",
  record: "record",
  iterated: "iterated",
};

const FIRST_REPEAT_MARK = 10;

const RAW_FIELDS = new Set(["lex", "var", "priv", "labels", "lets", "id", "type", "slot"]);

const isLocal = (expression: Expression) =>
  expression.kind === "Identifier" && expression.resolution?.kind === "Local";

const getLocalName = (expression: Expression) => {
  if (expression.kind !== "Identifier") throw new TlaStepEngineFallback("a local of another form");
  return expression.name;
};

const LOCAL_SLOTS = Array.from({ length: 512 }, (_unused, index) => `l${index}`);
const REF_SLOTS = Array.from({ length: 512 }, (_unused, index) => `R[${index}]`);

const getLocalSlotJs = (slot: number) => (slot < 512 ? LOCAL_SLOTS[slot] : `l${slot}`);
const getRefSlotJs = (index: number) => (index < 512 ? REF_SLOTS[index] : `R[${index}]`);

const PARAM_NAMES_CACHE = Array.from({ length: 16 }, (_unused, arity) =>
  arity === 0 ? "H,R" : `H,R,${Array.from({ length: arity }, (_u, idx) => `l${idx}`).join(",")}`,
);

const getParamNamesJs = (arity: number) =>
  arity < PARAM_NAMES_CACHE.length
    ? PARAM_NAMES_CACHE[arity]
    : `H,R,${Array.from({ length: arity }, (_u, idx) => `l${idx}`).join(",")}`;

const buildLocalDeclsJs = (arity: number, slotCount: number): string => {
  if (slotCount <= arity) return "";
  let out = `var ${getLocalSlotJs(arity)}`;
  for (let i = arity + 1; i < slotCount; i++) out += `,${getLocalSlotJs(i)}`;
  return `${out};`;
};

const addReference = (unit: Unit, value: unknown): string => {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (Object.is(value, -0)) return "(-0)";
    if (!Number.isFinite(value)) {
      return Number.isNaN(value) ? "NaN" : value > 0 ? "Infinity" : "(-Infinity)";
    }
  }
  const references = unit.references;
  const refIds = unit.refIds;
  if (refIds !== undefined) {
    const known = refIds.get(value);
    if (known !== undefined) return known;
    const name = getRefSlotJs(references.length);
    references.push(value);
    refIds.set(value, name);
    return name;
  }
  const length = references.length;
  for (let index = 0; index < length; index++) {
    if (references[index] === value) return getRefSlotJs(index);
  }
  const name = getRefSlotJs(length);
  references.push(value);
  if (length >= 15) {
    const map = new Map<unknown, string>();
    for (let index = 0; index <= length; index++) map.set(references[index], getRefSlotJs(index));
    unit.refIds = map;
  }
  return name;
};

const rollbackRefs = (unit: Unit, savedLen: number) => {
  const references = unit.references;
  if (references.length === savedLen) return;
  const refIds = unit.refIds;
  if (refIds !== undefined) {
    if (savedLen < 16) {
      unit.refIds = undefined;
    } else {
      for (let index = savedLen; index < references.length; index++) {
        refIds.delete(references[index]);
      }
    }
  }
  references.length = savedLen;
};

const addFunction = (unit: Unit, getText: (name: string) => string) => {
  const name = `f${unit.functions.length}`;
  unit.functions.push(getText(name));
  return name;
};

const codeJs = (unit: Unit, code: Code): string =>
  code.js.length !== 0 ? code.js : addReference(unit, code.constant);

const raw = (_unit: Unit, value: Value): Code => ({
  rep: "raw",
  js: "",
  constant: value,
});

const toNativeConstant = (value: Value): NativeValue => {
  const native = fromTla(value);
  if (native instanceof NObj || native instanceof NSym) {
    throw new TlaStepEngineFallback("a constant object");
  }
  return native;
};

const convert = (unit: Unit, code: Code, rep: Rep): string => {
  if (rep === code.rep) return codeJs(unit, code);
  if (rep === "n" && code.rep === "raw") {
    if (code.constant !== undefined) {
      return addReference(unit, toNativeConstant(code.constant));
    }
    return `H.ft(H.tv(${code.js}))`;
  }
  if (rep === "raw" && code.rep === "n") return `H.tr(H.tn(${code.js}))`;
  if (rep === "units") {
    if (code.constant !== undefined) {
      return addReference(unit, unitsToString(code.constant));
    }
    if (code.rep === "raw") return `H.unitsToString(H.toValue(${code.js}))`;
  }
  if (rep === "names") {
    return code.constant === undefined
      ? `H.unitsToNames(H.toValue(${convert(unit, code, "raw")}))`
      : addReference(unit, unitsToNames(code.constant));
  }
  if (rep === "result" && code.rep === "iterated") return `H.getIteratedResult(${code.js})`;
  if (rep === "result" && code.rep === "raw")
    return `H.adoptResult(H.toValue(${codeJs(unit, code)}))`;
  if (
    rep === "state" &&
    (code.rep === "result" || code.rep === "record" || code.rep === "iterated")
  ) {
    return isPureSlotJs(code.js) ? "H.S" : `(${code.js},H.S)`;
  }
  throw new TlaStepEngineFallback(`a ${code.rep} where a ${rep} is`);
};

const isPureSlotJs = (code: string): boolean => {
  if (code === "H.S") return true;
  if (code.length < 2 || code.charCodeAt(0) !== 108) {
    return false;
  }
  for (let index = 1; index < code.length; index++) {
    const unit = code.charCodeAt(index);
    if (unit < 48 || unit > 57) return false;
  }
  return true;
};

const withState = (state: string, expression: string) =>
  state === "H.S" ? expression : `(${state},${expression})`;

const isHeapEqual = (value: Value) =>
  getField(getField(value, FIELDS.objs), FIELDS.size) === registers.nativeHeap.objectSize &&
  valuesEqual(registers.nativeHeap.materialize(), value);

const adoptResult = (record: Value) => {
  const heap = registers.nativeHeap;
  heap.materialize();
  heap.rebase(getFieldOf(record, FIELDS.s));
  return fromCompletion(getFieldOf(record, FIELDS.c));
};

const readResult = (result: Slot, comp: Slot) => {
  if (result === ABRUPT) registers.nativeHeap.completion = toCompletion(comp);
  return result;
};

const readVal = (result: Slot, comp: Slot) =>
  result === ABRUPT ? toCompletion(comp).value : result;

const getIteratedVal = (iterated: NIterated) =>
  iterated.completion === undefined ? iterated.value : iterated.completion.value;

const getVal = (result: Slot) =>
  result === ABRUPT ? registers.nativeHeap.completion.value : result;

const isSame = (left: Slot, right: Slot) =>
  left === right ||
  (typeof left === "object" &&
    typeof right === "object" &&
    !(left instanceof NObj) &&
    valuesEqual(toTla(toNative(left)), toTla(toNative(right))));

const toBoolean = (value: Slot) => {
  if (typeof value === "boolean") return value;
  if (value instanceof Raw && typeof value.value === "boolean") return value.value;
  throw new TlaStepEngineFallback("a condition that isn't a boolean");
};

const getRawEquand = (slot: Slot) => {
  const value = toValue(slot);
  return typeof value === "object" ? fromTla(value) : value;
};

const unwrapRaw = (value: Slot) =>
  typeof value === "object" && value !== null && value instanceof Raw ? value.value : value;

const getRecordField = (made: Slot, field: string) => {
  if (!(made instanceof NRecord) || !Object.hasOwn(made.fields, field)) {
    throw new TlaStepEngineFallback(`a record without ${field}`);
  }
  return made.fields[field];
};

const getIntrinsic = (name: string) => registers.nativeHeap.getIntrinsic(name);

const readFieldRaw = (value: Slot, field: Field) => {
  if (typeof value === "object" && value !== null) {
    const shape = (value as FunctionValue).shape;
    if (shape !== undefined && shape > 0) {
      const idx = field.slots[shape];
      if (idx >= 0) return (value as FunctionValue).range[idx];
    }
    if (value instanceof NCtx) {
      switch (field.name) {
        case "lex":
          return value.lex;
        case "var":
          return value.var;
        case "priv":
          return value.priv;
        case "fn":
          return value.func;
        default:
          return value.gen;
      }
    }
    if (value instanceof NCallee) return field.name === "f" ? value.func : value.this;
    if (value instanceof NRef) {
      if (field.name === "base") return value.base;
      if (field.name === "name") return value.name;
      throw new TlaStepEngineFallback(`a reference's ${field.name}`);
    }
    if (value instanceof Raw) return getFieldOf(value.value, field);
    if ("kind" in value && value.kind === "Function") return getFieldOf(value, field);
  }
  return getFieldOf(toTla(toNative(value)), field);
};

const readFieldNative = (value: Slot, field: Field) => {
  if (typeof value === "object" && value !== null) {
    const shape = (value as FunctionValue).shape;
    if (shape !== undefined && shape > 0) {
      const idx = field.slots[shape];
      if (idx >= 0) return fromTla((value as FunctionValue).range[idx]);
    }
    if (value instanceof NCtx) {
      switch (field.name) {
        case "lex":
          return value.lex;
        case "var":
          return value.var;
        case "priv":
          return value.priv;
        case "fn":
          return value.func;
        default:
          return value.gen;
      }
    }
    if (value instanceof NCallee) return field.name === "f" ? value.func : value.this;
    if (value instanceof NRef) {
      if (field.name === "base") return value.base;
      if (field.name === "name") return value.name;
      throw new TlaStepEngineFallback(`a reference's ${field.name}`);
    }
    if (value instanceof Raw) return fromTla(getFieldOf(value.value, field));
    if ("kind" in value && value.kind === "Function") return fromTla(getFieldOf(value, field));
  }
  return fromTla(getFieldOf(toTla(toNative(value)), field));
};

const readField = (value: Slot, field: Field, isRaw: boolean) =>
  isRaw ? readFieldRaw(value, field) : readFieldNative(value, field);

const getArgument = (list: Slot, index: Value) => {
  if (!Array.isArray(list)) throw new TlaStepEngineFallback("arguments that aren't a list");
  const position = getNumber(index) - 1;
  return position < list.length ? list[position] : undefined;
};

const setFrame = (frame: NativeValue[]) => {
  const heap = registers.nativeHeap;
  heap.frame = frame;
  heap.frameTla = undefined;
  return STATE;
};

const callPure = (program: Program, key: string, reps: Rep[], values: Slot[]) =>
  callTla(
    program,
    key,
    values.map((value, index) => (reps[index] === "n" ? toTla(toNative(value)) : toValue(value))),
  );

const isTlaFunction = (value: NativeValue): value is FunctionValue =>
  typeof value === "object" && value !== null && "kind" in value && value.kind === "Function";

const getTupleElements = (value: NativeValue) =>
  isTlaFunction(value) ? getSequenceElements(value) : undefined;

const getSequenceLength = (program: Program, list: NativeValue): Value =>
  Array.isArray(list) ? list.length : callPure(program, "Len", ["n"], [list]);

const getSequenceHead = (program: Program, list: NativeValue): Value => {
  const elements = getTupleElements(list);
  return elements === undefined || elements.length === 0
    ? callPure(program, "Head", ["n"], [list])
    : elements[0];
};

const getSequenceTail = (program: Program, list: NativeValue): Value => {
  const elements = getTupleElements(list);
  return elements === undefined || elements.length === 0
    ? callPure(program, "Tail", ["n"], [list])
    : createTuple(elements.slice(1));
};

const concatSequences = (program: Program, left: NativeValue, right: NativeValue): Value => {
  const leftArray = Array.isArray(left);
  const rightArray = Array.isArray(right);
  const leftElements = leftArray ? undefined : getTupleElements(left);
  const rightElements = rightArray ? undefined : getTupleElements(right);
  if ((!leftArray && leftElements === undefined) || (!rightArray && rightElements === undefined)) {
    return callPure(program, "\\o", ["n", "n"], [left, right]);
  }
  const leftLength = leftArray ? left.length : leftElements!.length;
  const rightLength = rightArray ? right.length : rightElements!.length;
  if (
    leftLength === 0 &&
    rightElements !== undefined &&
    isTlaFunction(right) &&
    getFunctionClass(right) === "tuple"
  ) {
    return right;
  }
  if (
    rightLength === 0 &&
    leftElements !== undefined &&
    isTlaFunction(left) &&
    getFunctionClass(left) === "tuple"
  ) {
    return left;
  }
  const elements: Value[] = Array.from({ length: leftLength + rightLength });
  if (leftArray) {
    for (let index = 0; index < leftLength; index++) elements[index] = toTla(left[index]);
  } else {
    for (let index = 0; index < leftLength; index++) elements[index] = leftElements![index];
  }
  if (rightArray) {
    for (let index = 0; index < rightLength; index++) {
      elements[leftLength + index] = toTla(right[index]);
    }
  } else {
    for (let index = 0; index < rightLength; index++) {
      elements[leftLength + index] = rightElements![index];
    }
  }
  return createTuple(elements);
};

const fastTlaAdd = (program: Program, left: Slot, right: Slot): Value => {
  if (typeof left === "number" && typeof right === "number") {
    const sum = left + right;
    if ((sum | 0) === sum) return sum;
  }
  return callTla(program, "+", [toValue(left), toValue(right)]);
};

const SEQUENCE_OPERATORS = new Map([
  ["Len", "H.getSequenceLength"],
  ["Head", "H.getSequenceHead"],
  ["Tail", "H.getSequenceTail"],
  ["\\o", "H.concatSequences"],
]);

const compileLocal = (
  unit: Unit,
  scope: Map<string, Local>,
  name: string,
  isValueOnly = false,
): Code => {
  const local = scope.get(name);
  if (local === undefined) throw new TlaStepEngineFallback(`the local ${name}`);
  const slot = local.slot;
  if (local.rep === "state") {
    if (local.version !== unit.version) throw new TlaStepEngineFallback("a stale state");
    return { rep: "state", js: "H.S" };
  }
  if (local.rep === "result") {
    if (local.version !== unit.version && !isValueOnly) {
      throw new TlaStepEngineFallback("a stale result");
    }
    return {
      rep: "result",
      js: local.isNormal
        ? getLocalSlotJs(slot)
        : `H.rr(${getLocalSlotJs(slot)},${getLocalSlotJs(slot + 1)})`,
    };
  }
  if (local.rep === "iterated" && local.version !== unit.version && !isValueOnly) {
    throw new TlaStepEngineFallback("a stale iterated result");
  }
  return { rep: local.rep, js: getLocalSlotJs(slot) };
};

const compileCompletion = (
  unit: Unit,
  scope: Map<string, Local>,
  expression: Expression,
): string => {
  if (expression.kind === "FieldAccess" && expression.field === "c" && isLocal(expression.record)) {
    const local = scope.get(getLocalName(expression.record));
    if (local?.rep !== "result") throw new TlaStepEngineFallback("a completion of another rep");
    return local.isNormal
      ? `new H.NCompletion("normal",H.tn(${getLocalSlotJs(local.slot)}),H.registers.constants.empty)`
      : `H.rc(${getLocalSlotJs(local.slot)},${getLocalSlotJs(local.slot + 1)})`;
  }
  if (expression.kind === "Apply") {
    const name = getShortName(expression.operator);
    if (name === "Completion" && expression.args.length === 3) {
      const type = compileExpression(unit, scope, expression.args[0]);
      const value = convert(unit, compileExpression(unit, scope, expression.args[1]), "n");
      const target = convert(unit, compileExpression(unit, scope, expression.args[2]), "raw");
      const typeJs = convert(unit, type, "raw");
      return `new H.NCompletion(H.getString(${typeJs}),H.tn(${value}),H.tv(${target}))`;
    }
    if (name === "NormalCompletion" && expression.args.length === 1) {
      const value = convert(unit, compileExpression(unit, scope, expression.args[0]), "n");
      return `new H.NCompletion("normal",H.tn(${value}),H.registers.constants.empty)`;
    }
    if (name === "UpdateEmpty" && expression.args.length === 2) {
      const completion = compileCompletion(unit, scope, expression.args[0]);
      const value = convert(unit, compileExpression(unit, scope, expression.args[1]), "n");
      return `H.uc(${completion},${value})`;
    }
  }
  throw new TlaStepEngineFallback("a completion of another form");
};

export const loopContinues = (completion: NCompletion, labels: Value) => {
  if (completion.type === "normal") return true;
  if (completion.type !== "continue") return false;
  if (isEmptyModel(completion.target)) return true;
  if (typeof labels !== "object" || labels.kind !== "Set") {
    throw new TlaStepEngineFallback("labels that aren't a set");
  }
  return labels.elements.some((label) => valuesEqual(label, completion.target));
};

const compileTruth = (unit: Unit, scope: Map<string, Local>, expression: Expression): string => {
  if (expression.kind === "And" || expression.kind === "Or") {
    const operands = expression.operands.map((operand) => compileTruth(unit, scope, operand));
    return `(${operands.join(expression.kind === "And" ? " && " : " || ")})`;
  }
  if (
    (expression.kind === "Exists" || expression.kind === "Forall") &&
    expression.bounds.length === 1 &&
    expression.bounds[0].pattern.kind === "Name"
  ) {
    const set = compileExpression(unit, scope, expression.bounds[0].set);
    const elements = set.constant;
    if (typeof elements !== "object" || elements.kind !== "Set") {
      throw new TlaStepEngineFallback("a quantifier over another set");
    }
    const slot = unit.slotCount++;
    const prevLocal = scope.get(expression.bounds[0].pattern.name);
    scope.set(expression.bounds[0].pattern.name, { slot, rep: "raw", version: unit.version });
    let body: string;
    try {
      body = compileTruth(unit, scope, expression.body);
    } finally {
      if (prevLocal === undefined) scope.delete(expression.bounds[0].pattern.name);
      else scope.set(expression.bounds[0].pattern.name, prevLocal);
    }
    const isExists = expression.kind === "Exists";
    const values = addReference(unit, elements.elements);
    const quantified = addFunction(
      unit,
      (name) =>
        `function ${name}() { for (let index = 0; index < ${values}.length; index++) { ${getLocalSlotJs(slot)} = ${values}[index]; if (${body} === ${isExists}) return ${isExists}; } return ${!isExists}; }`,
    );
    return `${quantified}()`;
  }
  if (expression.kind === "Identifier" && !isLocal(expression)) {
    if (expression.name === "TRUE") return "true";
    if (expression.name === "FALSE") return "false";
  }
  if (expression.kind === "Apply" && !isLocal(expression)) {
    const name = getShortName(expression.operator) || expression.operator;
    const args = expression.args;
    if (name === "~" && args.length === 1) return `!${compileTruth(unit, scope, args[0])}`;
    if (name === "IsAbrupt" && args.length === 1) {
      if (isLocal(args[0])) {
        const local = scope.get(getLocalName(args[0]));
        if (local !== undefined && local.rep === "result") {
          if (local.version !== unit.version) throw new TlaStepEngineFallback("a stale result");
          if (local.isNormal === true) return "false";
          return `(${getLocalSlotJs(local.slot)}===H.A)`;
        }
      }
      const result = compileExpression(unit, scope, args[0]);
      if (result.rep === "iterated") return `(${result.js}.completion!==undefined)`;
      if (result.rep !== "result") throw new TlaStepEngineFallback("IsAbrupt of another rep");
      return `(${result.js}===H.A)`;
    }
    if (name === "IsSuspended" && args.length === 1) {
      compileExpression(unit, scope, args[0]);
      return "false";
    }
    if (name === "\\in" && args.length === 2) {
      const element = convert(unit, compileExpression(unit, scope, args[0]), "raw");
      const set = convert(unit, compileExpression(unit, scope, args[1]), "raw");
      return `H.isElementOf(H.tv(${element}),H.tv(${set}))`;
    }
    const stateIndex = args.findIndex(
      (argument) => isLocal(argument) && scope.get(getLocalName(argument))?.rep === "state",
    );
    if ((name === "=" || name === "#") && args.length === 2 && stateIndex !== -1) {
      const state = compileLocal(unit, scope, getLocalName(args[stateIndex])).js;
      const other = convert(unit, compileExpression(unit, scope, args[1 - stateIndex]), "raw");
      return `${name === "=" ? "" : "!"}(${state},H.isHeapEqual(H.tv(${other})))`;
    }
    if ((name === "=" || name === "#") && args.length === 2) {
      const left = compileEquand(unit, scope, args[0]);
      const right = compileEquand(unit, scope, args[1]);
      const isLeftString =
        args[0].kind === "String" || (args[0].kind === "FieldAccess" && args[0].field === "type");
      const isRightString =
        args[1].kind === "String" || (args[1].kind === "FieldAccess" && args[1].field === "type");
      if (isLeftString && isRightString) {
        return `(${left}${name === "=" ? "===" : "!=="}${right})`;
      }
      return `${name === "=" ? "" : "!"}H.isSame(${left},${right})`;
    }
  }
  const code = compileExpression(unit, scope, expression);
  if (code.isBool) return code.js;
  if (code.rep === "n") return `H.bo(${codeJs(unit, code)})`;
  return `H.bo(${convert(unit, code, "raw")})`;
};

const compileEquand = (unit: Unit, scope: Map<string, Local>, expression: Expression): string => {
  if (
    expression.kind === "FieldAccess" &&
    expression.field === "type" &&
    expression.record.kind === "FieldAccess" &&
    expression.record.field === "c"
  ) {
    return `${compileCompletion(unit, scope, expression.record)}.type`;
  }
  if (expression.kind === "FieldAccess" && expression.field === "type") {
    return `H.gt(H.tn(${convert(unit, compileExpression(unit, scope, expression.record), "n")}))`;
  }
  const code = compileExpression(unit, scope, expression);
  if (code.rep === "raw") {
    if (code.constant !== undefined) {
      const value = code.constant;
      return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
        ? codeJs(unit, code)
        : addReference(unit, toNativeConstant(value));
    }
    return `H.getRawEquand(${code.js})`;
  }
  return `H.unwrapRaw(${convert(unit, code, "n")})`;
};

const hasLocalOrExceptAt = (expression: Expression, shouldCheckExceptAt: boolean): boolean => {
  const stack: Expression[] = [expression];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) continue;
    if (current.kind === "ExceptAt" && shouldCheckExceptAt) return true;
    if (
      (current.kind === "Identifier" || current.kind === "Apply") &&
      current.resolution?.kind === "Local"
    ) {
      return true;
    }
    const children = getChildren(current);
    for (let index = 0; index < children.length; index++) stack.push(children[index]);
  }
  return false;
};

const referencesOperator = (expression: Expression, key: string): boolean => {
  const stack: Expression[] = [expression];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) continue;
    if (current.kind === "Apply" && (current.operator === key || current.writtenKey === key)) {
      return true;
    }
    if (current.kind === "Identifier" && (current.name === key || current.writtenKey === key)) {
      return true;
    }
    if (current.kind === "OperatorReference" && current.operator === key) return true;
    const children = getChildren(current);
    for (let index = 0; index < children.length; index++) stack.push(children[index]);
  }
  return false;
};

const EMPTY_LOCATION: SourceLocation = { line: 0, column: 0 };
const EMPTY_RANGE: SourceRange = { module: "", start: EMPTY_LOCATION, end: EMPTY_LOCATION };
const EXCEPT_AT_NODE: Expression = { kind: "ExceptAt", location: EMPTY_LOCATION };

class FastUnitsTuple {
  readonly kind = "Tuple" as const;
  readonly text: string;
  readonly location = EMPTY_LOCATION;
  #elements: Expression[] | undefined;

  constructor(text: string) {
    this.text = text;
  }

  get elements(): Expression[] {
    if (this.#elements !== undefined) return this.#elements;
    const text = this.text;
    const elements: Expression[] = [];
    elements.length = text.length;
    for (let index = 0; index < text.length; index++) {
      elements[index] = {
        kind: "Number",
        value: text.charCodeAt(index),
        location: EMPTY_LOCATION,
      };
    }
    this.#elements = elements;
    return elements;
  }
}

interface FastBodyBuilderState {
  readonly stored: LazyStoredCode;
  readonly code: StoredCodeView;
  readonly accepted: NonNullable<LazyStoredCode["accepted"]>;
  readonly resolvedCache: (string | undefined)[];
  readonly localKinds: Int8Array;
  readonly savedIds: number[];
  readonly savedPrev: number[];
}

const EMPTY_EXPRESSIONS: Expression[] = [];

const getFastBodyState = (
  natives: NativePorts,
  stored: LazyStoredCode,
  accepted: NonNullable<LazyStoredCode["accepted"]>,
): FastBodyBuilderState => {
  const existing = natives.fastBodyState;
  if (existing !== undefined && existing.stored === stored) return existing;
  const textCount = stored.code.texts.length;
  let resolvedCache = stored.resolvedKeys;
  if (resolvedCache === undefined) {
    // eslint-disable-next-line unicorn/no-new-array
    resolvedCache = new Array<string | undefined>(textCount);
    stored.resolvedKeys = resolvedCache;
  }
  const state: FastBodyBuilderState = {
    stored,
    code: stored.code,
    accepted,
    resolvedCache,
    localKinds: new Int8Array(textCount),
    savedIds: [],
    savedPrev: [],
  };
  natives.fastBodyState = state;
  return state;
};

const pushFastLocal = (state: FastBodyBuilderState, textId: number, kind: number) => {
  state.savedIds.push(textId);
  state.savedPrev.push(state.localKinds[textId]);
  state.localKinds[textId] = kind;
};

const unwindFastLocals = (state: FastBodyBuilderState, depth: number) => {
  const savedIds = state.savedIds;
  const savedPrev = state.savedPrev;
  const localKinds = state.localKinds;
  for (let index = savedIds.length - 1; index >= depth; index--) {
    localKinds[savedIds[index]] = savedPrev[index];
  }
  savedIds.length = depth;
  savedPrev.length = depth;
};

const resolveFastGlobalName = (state: FastBodyBuilderState, textId: number): string => {
  let resolved = state.resolvedCache[textId];
  if (resolved !== undefined) return resolved;
  const rawName = state.code.texts[textId];
  const accepted = state.accepted;
  const isOwn =
    accepted.ownTextIds !== undefined
      ? accepted.ownTextIds[textId] === 1 ||
        (accepted.extraOwn !== undefined &&
          accepted.extraOwn.size > 0 &&
          accepted.extraOwn.has(rawName))
      : accepted.own.has(rawName);
  resolved = isOwn ? accepted.getKey(rawName) : (accepted.imported.get(rawName)?.key ?? rawName);
  state.resolvedCache[textId] = resolved;
  return resolved;
};

const buildFastList = (state: FastBodyBuilderState, start: number, count: number): Expression[] => {
  if (count === 0) return EMPTY_EXPRESSIONS;
  const operands = state.code.operands;
  if (count === 1) return [buildFastNode(state, operands[start])];
  if (count === 2) {
    return [buildFastNode(state, operands[start]), buildFastNode(state, operands[start + 1])];
  }
  if (count === 3) {
    return [
      buildFastNode(state, operands[start]),
      buildFastNode(state, operands[start + 1]),
      buildFastNode(state, operands[start + 2]),
    ];
  }
  const items: Expression[] = [];
  for (let index = 0; index < count; index++) {
    items.push(buildFastNode(state, operands[start + index]));
  }
  return items;
};

const buildFastNode = (state: FastBodyBuilderState, node: number): Expression => {
  const code = state.code;
  const kinds = code.kinds;
  const names = code.names;
  const firsts = code.firsts;
  const nodeCounts = code.counts;
  const operands = code.operands;
  const texts = code.texts;
  const first = firsts[node];
  const count = nodeCounts[node];
  switch (kinds[node]) {
    case CODE_KINDS.Number: {
      const text = texts[names[node]];
      return { kind: "Number", value: Number(text), text, location: EMPTY_LOCATION };
    }
    case CODE_KINDS.String:
      return { kind: "String", value: texts[names[node]], location: EMPTY_LOCATION };
    case CODE_KINDS.Identifier: {
      const textId = names[node];
      const localKind = state.localKinds[textId];
      if (localKind !== 0) {
        return {
          kind: "Identifier",
          name: texts[textId],
          resolution: localKind === 2 ? DEFINITION_RESOLUTION : LOCAL_RESOLUTION,
          location: EMPTY_LOCATION,
        };
      }
      return {
        kind: "Identifier",
        name: resolveFastGlobalName(state, textId),
        location: EMPTY_LOCATION,
      };
    }
    case CODE_KINDS.ExceptAt:
      return EXCEPT_AT_NODE;
    case CODE_KINDS.Apply: {
      const textId = names[node];
      const localKind = state.localKinds[textId];
      const args = buildFastList(state, first, count);
      if (localKind !== 0) {
        return {
          kind: "Apply",
          operator: texts[textId],
          args,
          resolution: localKind === 2 ? DEFINITION_RESOLUTION : LOCAL_RESOLUTION,
          location: EMPTY_LOCATION,
        };
      }
      return {
        kind: "Apply",
        operator: resolveFastGlobalName(state, textId),
        args,
        location: EMPTY_LOCATION,
      };
    }
    case CODE_KINDS.If:
      return {
        kind: "If",
        condition: buildFastNode(state, operands[first]),
        consequent: buildFastNode(state, operands[first + 1]),
        alternative: buildFastNode(state, operands[first + 2]),
        location: EMPTY_LOCATION,
      };
    case CODE_KINDS.Case: {
      const hasOther = names[node] === 1;
      const armCount = (count - (hasOther ? 1 : 0)) >> 1;
      const arms: { condition: Expression; body: Expression }[] = [];
      for (let arm = 0; arm < armCount; arm++) {
        arms.push({
          condition: buildFastNode(state, operands[first + 2 * arm]),
          body: buildFastNode(state, operands[first + 2 * arm + 1]),
        });
      }
      return {
        kind: "Case",
        arms,
        other: hasOther ? buildFastNode(state, operands[first + count - 1]) : undefined,
        location: EMPTY_LOCATION,
      };
    }
    case CODE_KINDS.Let: {
      const depth = state.savedIds.length;
      const definitionCount = count - 1;
      const innerDefinitions: OperatorDefinition[] = [];
      for (let index = 0; index < definitionCount; index++) {
        const innerNode = operands[first + index];
        const innerFirst = firsts[innerNode];
        const paramCount = nodeCounts[innerNode] - 1;
        const innerNameId = names[innerNode];
        const innerName = texts[innerNameId];
        const innerDepth = state.savedIds.length;
        const params: OperatorDefinition["params"] = [];
        for (let paramIndex = 0; paramIndex < paramCount; paramIndex++) {
          const paramId = names[operands[innerFirst + paramIndex]];
          pushFastLocal(state, paramId, 1);
          params.push({ name: texts[paramId], arity: 0, location: EMPTY_LOCATION });
        }
        const innerBody = buildFastNode(state, operands[innerFirst + paramCount]);
        unwindFastLocals(state, innerDepth);
        pushFastLocal(state, innerNameId, 2);
        innerDefinitions.push({
          kind: "Operator",
          name: innerName,
          params,
          body: innerBody,
          isLocal: false,
          isRecursive: false,
          location: EMPTY_LOCATION,
        });
      }
      const letBody = buildFastNode(state, operands[first + definitionCount]);
      unwindFastLocals(state, depth);
      return {
        kind: "Let",
        definitions: innerDefinitions,
        body: letBody,
        location: EMPTY_LOCATION,
      };
    }
    case CODE_KINDS.Units:
      return new FastUnitsTuple(texts[names[node]]);
    case CODE_KINDS.Tuple:
      return {
        kind: "Tuple",
        elements: buildFastList(state, first, count),
        location: EMPTY_LOCATION,
      };
    case CODE_KINDS.SetEnumeration:
      return {
        kind: "SetEnumeration",
        elements: buildFastList(state, first, count),
        location: EMPTY_LOCATION,
      };
    case CODE_KINDS.Record: {
      const fields: { name: string; value: Expression; location: SourceLocation }[] = [];
      for (let index = 0; index < count; index++) {
        const field = operands[first + index];
        fields.push({
          name: texts[names[field]],
          value: buildFastNode(state, operands[firsts[field]]),
          location: EMPTY_LOCATION,
        });
      }
      return { kind: "Record", fields, location: EMPTY_LOCATION };
    }
    case CODE_KINDS.Except: {
      const target = buildFastNode(state, operands[first]);
      const updateCount = count - 1;
      const updates: { path: ExceptPathStep[]; value: Expression; range: SourceRange }[] = [];
      for (let updateIndex = 0; updateIndex < updateCount; updateIndex++) {
        const update = operands[first + 1 + updateIndex];
        const updateFirst = firsts[update];
        const stepCount = nodeCounts[update] - 1;
        const path: ExceptPathStep[] = [];
        for (let stepIndex = 0; stepIndex < stepCount; stepIndex++) {
          const step = operands[updateFirst + stepIndex];
          if (kinds[step] === CODE_KINDS.FieldStep) {
            path.push({ kind: "Field", name: texts[names[step]] });
          } else {
            path.push({
              kind: "Index",
              args: buildFastList(state, firsts[step], nodeCounts[step]),
              tupleRange: EMPTY_RANGE,
            });
          }
        }
        updates.push({
          path,
          value: buildFastNode(state, operands[updateFirst + stepCount]),
          range: EMPTY_RANGE,
        });
      }
      return { kind: "Except", function: target, updates, location: EMPTY_LOCATION };
    }
    case CODE_KINDS.FunctionApplication:
      return {
        kind: "FunctionApplication",
        function: buildFastNode(state, operands[first]),
        args: buildFastList(state, first + 1, count - 1),
        location: EMPTY_LOCATION,
      };
    case CODE_KINDS.FieldAccess:
      return {
        kind: "FieldAccess",
        record: buildFastNode(state, operands[first]),
        field: texts[names[node]],
        location: EMPTY_LOCATION,
      };
    case CODE_KINDS.FunctionConstruction:
    case CODE_KINDS.Exists: {
      const boundCount = count - 1;
      const bounds: Bound[] = [];
      const depth = state.savedIds.length;
      for (let index = 0; index < boundCount; index++) {
        const bound = operands[first + index];
        bounds.push({
          pattern: { kind: "Name", name: texts[names[bound]] },
          set: buildFastNode(state, operands[firsts[bound]]),
        });
      }
      for (let index = 0; index < boundCount; index++) {
        pushFastLocal(state, names[operands[first + index]], 1);
      }
      const body = buildFastNode(state, operands[first + boundCount]);
      unwindFastLocals(state, depth);
      return kinds[node] === CODE_KINDS.FunctionConstruction
        ? { kind: "FunctionConstruction", bounds, body, location: EMPTY_LOCATION }
        : { kind: "Exists", bounds, body, location: EMPTY_LOCATION };
    }
    default:
      throw new TlaStepEngineFallback(`stored node kind ${kinds[node]}`);
  }
};

const getFastDefinitionBody = (
  natives: NativePorts,
  definition: Definition & { kind: "Operator" },
): Expression => {
  const lazy = getLazyStoredBody(definition);
  if (lazy === undefined) return definition.body;
  const stored = lazy.stored;
  const accepted = stored.accepted;
  if (accepted === undefined) return definition.body;
  const state = getFastBodyState(natives, stored, accepted);
  const defNode = stored.definitionNodes[lazy.tree];
  const code = stored.code;
  const first = code.firsts[defNode];
  const paramCount = code.counts[defNode] - 1;
  const depth = state.savedIds.length;
  for (let index = 0; index < paramCount; index++) {
    pushFastLocal(state, code.names[code.operands[first + index]], 1);
  }
  try {
    return buildFastNode(state, stored.bodyNodes[lazy.tree]);
  } finally {
    unwindFastLocals(state, depth);
  }
};

const compileExpression = (unit: Unit, scope: Map<string, Local>, expression: Expression): Code => {
  switch (expression.kind) {
    case "Number":
    case "String":
      return raw(unit, expression.value);
    case "Identifier":
      if (isLocal(expression)) return compileLocal(unit, scope, expression.name);
      if (expression.name === "TRUE") return raw(unit, true);
      if (expression.name === "FALSE") return raw(unit, false);
      return raw(unit, getGlobalValue(unit.natives.program, expression));
    case "Let":
      return compileLet(unit, scope, expression);
    case "If":
      return compileIf(unit, scope, expression);
    case "Tuple": {
      if (expression instanceof FastUnitsTuple) return raw(unit, stringToUnits(expression.text));
      const constant = getIntegerTuple(expression.elements);
      if (constant !== undefined) return raw(unit, constant);
      const count = expression.elements.length;
      const savedRefs = unit.references.length;
      // eslint-disable-next-line unicorn/no-new-array
      const codes = new Array<Code>(count);
      let allConstant = true;
      for (let index = 0; index < count; index++) {
        const compiled = compileExpression(unit, scope, expression.elements[index]);
        codes[index] = compiled;
        if (compiled.constant === undefined) allConstant = false;
      }
      if (allConstant) {
        rollbackRefs(unit, savedRefs);
        // eslint-disable-next-line unicorn/no-new-array
        const constants = new Array<Value>(count);
        for (let index = 0; index < count; index++) constants[index] = codes[index].constant!;
        return raw(unit, createTuple(constants));
      }
      // eslint-disable-next-line unicorn/no-new-array
      const elements = new Array<string>(count);
      for (let index = 0; index < count; index++) {
        const code = codes[index];
        const value = convert(unit, code, "n");
        elements[index] = code.constant !== undefined ? value : `H.tn(${value})`;
      }
      return { rep: "n", js: `[${elements.join(",")}]` };
    }
    case "Record": {
      if (!hasLocalOrExceptAt(expression, true)) {
        const savedRefs = unit.references.length;
        const fields = expression.fields;
        const count = fields.length;
        // eslint-disable-next-line unicorn/no-new-array
        const entries = new Array<[string, Value]>(count);
        let allConstant = true;
        for (let index = 0; index < count; index++) {
          const compiled = compileExpression(unit, scope, fields[index].value);
          if (compiled.constant === undefined) {
            allConstant = false;
            break;
          }
          entries[index] = [fields[index].name, compiled.constant];
        }
        rollbackRefs(unit, savedRefs);
        if (allConstant) return raw(unit, createRecord(entries));
        return raw(
          unit,
          evaluate(expression, { ...unit.natives.program.context, scope: undefined }),
        );
      }
      const names = expression.fields.map((field) => field.name).join(",");
      if (
        expression.fields[0].name === "s" &&
        expression.fields.every((field) => field.name !== "c")
      ) {
        const state = convert(
          unit,
          compileExpression(unit, scope, expression.fields[0].value),
          "state",
        );
        const fields = expression.fields
          .slice(1)
          .map(
            (field) =>
              `${JSON.stringify(field.name)}: ${convert(unit, compileExpression(unit, scope, field.value), "n")}`,
          );
        nextVersion(unit);
        return { rep: "record", js: `(${state}, new H.NRecord({ ${fields.join(", ")} }))` };
      }
      if (names === "s,c,it") {
        const state = convert(
          unit,
          compileExpression(unit, scope, expression.fields[0].value),
          "state",
        );
        const completion = compileCompletion(unit, scope, expression.fields[1].value);
        const iteratorRecord = convert(
          unit,
          compileExpression(unit, scope, expression.fields[2].value),
          "raw",
        );
        nextVersion(unit);
        return {
          rep: "iterated",
          js: `(${state}, H.fromIteratedCompletion(${completion}, H.toValue(${iteratorRecord})))`,
        };
      }
      const fields = expression.fields.map(
        (field) =>
          `[${JSON.stringify(field.name)}, H.toValue(${convert(unit, compileExpression(unit, scope, field.value), "raw")})]`,
      );
      return { rep: "raw", js: `H.createRecord([${fields.join(", ")}])` };
    }
    case "FunctionApplication": {
      if (expression.args.length !== 1) throw new TlaStepEngineFallback("a function of a tuple");
      const target = convert(unit, compileExpression(unit, scope, expression.function), "raw");
      const argument = convert(unit, compileExpression(unit, scope, expression.args[0]), "raw");
      return { rep: "raw", js: `H.applyFunction(H.toValue(${target}), H.toValue(${argument}))` };
    }
    case "ExceptAt": {
      const slot = unit.exceptAt;
      if (slot === undefined) throw new TlaStepEngineFallback("an @ outside an EXCEPT");
      return { rep: "raw", js: getLocalSlotJs(slot) };
    }
    case "SetEnumeration": {
      if (hasLocalOrExceptAt(expression, false)) {
        throw new TlaStepEngineFallback(`a ${expression.kind} of locals`);
      }
      const count = expression.elements.length;
      if (count === 0) return raw(unit, EMPTY_SET);
      const savedRefs = unit.references.length;
      // eslint-disable-next-line unicorn/no-new-array
      const elements = new Array<Value>(count);
      let allConstant = true;
      for (let index = 0; index < count; index++) {
        const compiled = compileExpression(unit, scope, expression.elements[index]);
        if (compiled.constant === undefined) {
          allConstant = false;
          break;
        }
        elements[index] = compiled.constant;
      }
      rollbackRefs(unit, savedRefs);
      if (allConstant) return raw(unit, createEnumeratedSet(elements));
      return raw(unit, evaluate(expression, { ...unit.natives.program.context, scope: undefined }));
    }
    case "FieldAccess":
      return compileFieldAccess(unit, scope, expression);
    case "Except":
      return compileExcept(unit, scope, expression);
    case "Apply":
      if (isLocal(expression)) throw new TlaStepEngineFallback("a LET operator");
      return compileApply(unit, scope, expression);
    case "Case":
      return compileCase(unit, scope, expression);
    case "FunctionConstruction":
      return compilePure(unit, scope, expression);
    default:
      throw new TlaStepEngineFallback(`a ${expression.kind} expression`);
  }
};

const getLocalNames = (expression: Expression, scope: Map<string, Local>) => {
  const names = new Set<string>();
  const stack: Expression[] = [expression];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) continue;
    if (
      current.kind === "Identifier" &&
      current.resolution !== undefined &&
      scope.has(current.name)
    ) {
      names.add(current.name);
    }
    const children = getChildren(current);
    for (let index = 0; index < children.length; index++) stack.push(children[index]);
  }
  return [...names];
};

const evaluatePure = (
  program: Program,
  expression: Expression,
  names: readonly string[],
  values: Value[],
) =>
  evaluate(expression, {
    ...program.context,
    scope: names.reduce<Scope | undefined>(
      (inner, name, index) => bindValue(inner, name, values[index]),
      undefined,
    ),
  });

const compilePure = (unit: Unit, scope: Map<string, Local>, expression: Expression): Code => {
  const names = getLocalNames(expression, scope);
  const values = names.map(
    (name) => `H.toValue(${convert(unit, compileLocal(unit, scope, name), "raw")})`,
  );
  return {
    rep: "raw",
    js: `H.evaluatePure(${addReference(unit, unit.natives.program)}, ${addReference(unit, expression)}, ${addReference(unit, names)}, [${values.join(", ")}])`,
  };
};

const compileCase = (
  unit: Unit,
  scope: Map<string, Local>,
  expression: Expression & { kind: "Case" },
): Code => {
  const tests = expression.arms.map((arm) => compileTruth(unit, scope, arm.condition));
  const version = unit.version;
  const bodies: Code[] = [];
  let isCarrying = false;
  unit.branchDepth++;
  for (const arm of expression.arms) {
    unit.version = version;
    bodies.push(compileExpression(unit, scope, arm.body));
    isCarrying ||= unit.version !== version;
  }
  unit.version = version;
  const other =
    expression.other === undefined
      ? { rep: bodies[0].rep, js: addFallback(unit, "a CASE with no arm true") }
      : compileExpression(unit, scope, expression.other);
  unit.branchDepth--;
  isCarrying ||= unit.version !== version;
  unit.version = version;
  if (isCarrying) nextVersion(unit);
  let joined = other;
  for (let index = bodies.length - 1; index >= 0; index--) {
    const branches = joinBranches(unit, bodies[index], joined);
    joined = { rep: branches[0], js: `(${tests[index]} ? ${branches[1]} : ${branches[2]})` };
  }
  return joined;
};

const addFallback = (_unit: Unit, reason: string) =>
  `(() => { throw new H.TlaStepEngineFallback(${JSON.stringify(reason)}); })()`;

const pushScopeLocal = (unit: Unit, scope: Map<string, Local>, name: string, local: Local) => {
  unit.scopeUndoNames.push(name);
  unit.scopeUndoPrev.push(scope.get(name));
  scope.set(name, local);
};

const unwindScopeLocals = (unit: Unit, scope: Map<string, Local>, depth: number) => {
  const names = unit.scopeUndoNames;
  const prevs = unit.scopeUndoPrev;
  for (let index = names.length - 1; index >= depth; index--) {
    const prev = prevs[index];
    if (prev === undefined) scope.delete(names[index]);
    else scope.set(names[index], prev);
  }
  names.length = depth;
  prevs.length = depth;
};

const isAbruptGuard = (
  bodyExpression: Expression,
  defName: string,
): bodyExpression is Expression & { kind: "If" } =>
  bodyExpression.kind === "If" &&
  bodyExpression.condition.kind === "Apply" &&
  (bodyExpression.condition.operator === "IsAbrupt@ESRuntime" ||
    getShortName(bodyExpression.condition.operator) === "IsAbrupt") &&
  isLocal(bodyExpression.condition.args[0]) &&
  isLocal(bodyExpression.consequent) &&
  getLocalName(bodyExpression.condition.args[0]) === defName &&
  getLocalName(bodyExpression.consequent) === defName;

const isRestoreFrameBody = (
  bodyExpression: Expression,
  defName: string,
  scope: Map<string, Local>,
): boolean =>
  bodyExpression.kind === "Except" &&
  isLocal(bodyExpression.function) &&
  getLocalName(bodyExpression.function) === defName &&
  bodyExpression.updates.length === 1 &&
  bodyExpression.updates[0].path.length === 2 &&
  bodyExpression.updates[0].path[0].kind === "Field" &&
  bodyExpression.updates[0].path[0].name === "s" &&
  bodyExpression.updates[0].path[1].kind === "Field" &&
  bodyExpression.updates[0].path[1].name === "frame" &&
  bodyExpression.updates[0].value.kind === "FieldAccess" &&
  bodyExpression.updates[0].value.field === "frame" &&
  isLocal(bodyExpression.updates[0].value.record) &&
  scope.get(getLocalName(bodyExpression.updates[0].value.record))?.isEntryState === true;

const compileLet = (
  unit: Unit,
  scope: Map<string, Local>,
  expression: Expression & { kind: "Let" },
): Code => {
  const scopeDepth = unit.scopeUndoNames.length;
  let guardCount = 0;
  let hasRealGuard = false;
  let guardSlots: number[] | undefined;
  let guardExprs: string[] | undefined;
  let guardIsNormal: boolean[] | undefined;
  let current: Expression = expression;
  try {
    for (;;) {
      if (current.kind !== "Let") {
        const tail = compileExpression(unit, scope, current);
        if (hasRealGuard && tail.rep !== "result") {
          throw new TlaStepEngineFallback("a tail of another rep");
        }
        let js = codeJs(unit, tail);
        for (let index = guardCount - 1; index >= 0; index--) {
          js = guardIsNormal![index]
            ? `(${getLocalSlotJs(guardSlots![index])}=${guardExprs![index]},${js})`
            : `((${getLocalSlotJs(guardSlots![index])}=${guardExprs![index]})===H.A?H.A:${js})`;
        }
        return { rep: tail.rep, js };
      }
      const definitions = current.definitions;
      const lastIndex = definitions.length - 1;
      const bodyExpression = current.body;
      const lastDefName = lastIndex >= 0 ? definitions[lastIndex].name : "";
      if (lastIndex === 0 && isAbruptGuard(bodyExpression, lastDefName)) {
        const definition = definitions[0];
        if (definition.kind !== "Operator" || definition.params.length > 0) {
          throw new TlaStepEngineFallback("a LET operator");
        }
        const code = compileExpression(unit, scope, definition.body);
        if (code.rep === "result") {
          const slot = unit.slotCount++;
          pushScopeLocal(unit, scope, definition.name, {
            slot,
            rep: "result",
            version: nextVersion(unit),
            isNormal: true,
          });
          const isNormal = code.isNormal === true;
          if (!isNormal) hasRealGuard = true;
          if (guardSlots === undefined) {
            guardSlots = [slot];
            guardExprs = [code.js];
            guardIsNormal = [isNormal];
          } else {
            guardSlots.push(slot);
            guardExprs!.push(code.js);
            guardIsNormal!.push(isNormal);
          }
          guardCount++;
          current = bodyExpression.alternative;
          continue;
        }
        const slot = unit.slotCount++;
        const isCarrying = code.rep === "state" || code.rep === "record" || code.rep === "iterated";
        pushScopeLocal(unit, scope, definition.name, {
          slot,
          rep: code.rep,
          version: isCarrying ? nextVersion(unit) : unit.version,
        });
        const body = compileExpression(unit, scope, bodyExpression);
        if (hasRealGuard && body.rep !== "result") {
          throw new TlaStepEngineFallback("a tail of another rep");
        }
        let js = `(${getLocalSlotJs(slot)}=${codeJs(unit, code)},${codeJs(unit, body)})`;
        for (let index = guardCount - 1; index >= 0; index--) {
          js = guardIsNormal![index]
            ? `(${getLocalSlotJs(guardSlots![index])}=${guardExprs![index]},${js})`
            : `((${getLocalSlotJs(guardSlots![index])}=${guardExprs![index]})===H.A?H.A:${js})`;
        }
        return { rep: body.rep, js };
      }
      const hasAbruptGuard = lastIndex >= 0 && isAbruptGuard(bodyExpression, lastDefName);
      const isRestoreFrameGuard =
        lastIndex >= 0 && !hasAbruptGuard && isRestoreFrameBody(bodyExpression, lastDefName, scope);
      let steps: string[] | undefined;
      for (let index = 0; index < definitions.length; index++) {
        const definition = definitions[index];
        if (definition.kind !== "Operator" || definition.params.length > 0) {
          throw new TlaStepEngineFallback("a LET operator");
        }
        const code = compileExpression(unit, scope, definition.body);
        if (index === lastIndex && isRestoreFrameGuard && code.rep === "result") {
          unit.entryFrameSlot ??= unit.slotCount++;
          const restored = `H.rf(${code.js},${getLocalSlotJs(unit.entryFrameSlot)})`;
          let js: string;
          if (steps === undefined) {
            js = restored;
          } else {
            steps.push(restored);
            js = `(${steps.join(",")})`;
          }
          for (let g = guardCount - 1; g >= 0; g--) {
            js = guardIsNormal![g]
              ? `(${getLocalSlotJs(guardSlots![g])}=${guardExprs![g]},${js})`
              : `((${getLocalSlotJs(guardSlots![g])}=${guardExprs![g]})===H.A?H.A:${js})`;
          }
          return { rep: "result", js };
        }
        if (
          index === lastIndex &&
          hasAbruptGuard &&
          code.rep === "result" &&
          bodyExpression.kind === "If"
        ) {
          const slot = unit.slotCount++;
          pushScopeLocal(unit, scope, definition.name, {
            slot,
            rep: "result",
            version: nextVersion(unit),
            isNormal: true,
          });
          const rest = compileExpression(unit, scope, bodyExpression.alternative);
          if (!code.isNormal && rest.rep !== "result") {
            throw new TlaStepEngineFallback("a tail of another rep");
          }
          const guarded = code.isNormal
            ? `(${getLocalSlotJs(slot)}=${code.js},${codeJs(unit, rest)})`
            : `((${getLocalSlotJs(slot)}=${code.js})===H.A?H.A:${codeJs(unit, rest)})`;
          let js: string;
          if (steps === undefined) {
            js = guarded;
          } else {
            steps.push(guarded);
            js = `(${steps.join(",")})`;
          }
          for (let g = guardCount - 1; g >= 0; g--) {
            js = guardIsNormal![g]
              ? `(${getLocalSlotJs(guardSlots![g])}=${guardExprs![g]},${js})`
              : `((${getLocalSlotJs(guardSlots![g])}=${guardExprs![g]})===H.A?H.A:${js})`;
          }
          return { rep: rest.rep, js };
        }
        const slot = unit.slotCount++;
        const step =
          code.rep === "result" && !code.isNormal
            ? (unit.slotCount++,
              `(${getLocalSlotJs(slot)}=${code.js})===H.A&&(${getLocalSlotJs(slot + 1)}=H.hc())`)
            : `${getLocalSlotJs(slot)}=${codeJs(unit, code)}`;
        if (steps === undefined) steps = [step];
        else steps.push(step);
        const isCarrying =
          code.rep === "state" ||
          code.rep === "result" ||
          code.rep === "record" ||
          code.rep === "iterated";
        pushScopeLocal(unit, scope, definition.name, {
          slot,
          rep: code.rep,
          version: isCarrying ? nextVersion(unit) : unit.version,
          isNormal: code.isNormal,
        });
      }
      const body = compileExpression(unit, scope, bodyExpression);
      if (hasRealGuard && body.rep !== "result") {
        throw new TlaStepEngineFallback("a tail of another rep");
      }
      let js: string;
      if (steps === undefined) {
        js = codeJs(unit, body);
      } else {
        steps.push(codeJs(unit, body));
        js = `(${steps.join(",")})`;
      }
      for (let g = guardCount - 1; g >= 0; g--) {
        js = guardIsNormal![g]
          ? `(${getLocalSlotJs(guardSlots![g])}=${guardExprs![g]},${js})`
          : `((${getLocalSlotJs(guardSlots![g])}=${guardExprs![g]})===H.A?H.A:${js})`;
      }
      return { rep: body.rep, js };
    }
  } finally {
    unwindScopeLocals(unit, scope, scopeDepth);
  }
};

const compileTopBody = (
  unit: Unit,
  scope: Map<string, Local>,
  expression: Expression,
): { rep: Rep; statements: string[]; js: string } => {
  const statements: string[] = [];
  let hasAbruptReturn = false;
  let current = expression;
  while (current.kind === "Let") {
    const definitions = current.definitions;
    const lastIndex = definitions.length - 1;
    const bodyExpression = current.body;
    const lastDefName = lastIndex >= 0 ? definitions[lastIndex].name : "";
    const hasAbruptGuard = lastIndex >= 0 && isAbruptGuard(bodyExpression, lastDefName);
    const isRestoreFrameGuard =
      lastIndex >= 0 && !hasAbruptGuard && isRestoreFrameBody(bodyExpression, lastDefName, scope);
    let advanced = false;
    for (let index = 0; index < definitions.length; index++) {
      const definition = definitions[index];
      if (definition.kind !== "Operator" || definition.params.length > 0) {
        throw new TlaStepEngineFallback("a LET operator");
      }
      const code = compileExpression(unit, scope, definition.body);
      if (index === lastIndex && isRestoreFrameGuard && code.rep === "result") {
        unit.entryFrameSlot ??= unit.slotCount++;
        return {
          rep: "result",
          statements,
          js: `H.rf(${code.js},${getLocalSlotJs(unit.entryFrameSlot)})`,
        };
      }
      if (
        index === lastIndex &&
        hasAbruptGuard &&
        code.rep === "result" &&
        bodyExpression.kind === "If"
      ) {
        const slot = unit.slotCount++;
        pushScopeLocal(unit, scope, definition.name, {
          slot,
          rep: "result",
          version: nextVersion(unit),
          isNormal: true,
        });
        if (code.isNormal) {
          statements.push(`${getLocalSlotJs(slot)}=${code.js};`);
        } else {
          statements.push(`if((${getLocalSlotJs(slot)}=${code.js})===H.A)return H.A;`);
          hasAbruptReturn = true;
        }
        current = bodyExpression.alternative;
        advanced = true;
        break;
      }
      const slot = unit.slotCount++;
      if (code.rep === "result" && !code.isNormal) {
        unit.slotCount++;
        statements.push(
          `if((${getLocalSlotJs(slot)}=${code.js})===H.A)${getLocalSlotJs(slot + 1)}=H.hc();`,
        );
      } else {
        statements.push(`${getLocalSlotJs(slot)}=${codeJs(unit, code)};`);
      }
      const isCarrying =
        code.rep === "state" ||
        code.rep === "result" ||
        code.rep === "record" ||
        code.rep === "iterated";
      pushScopeLocal(unit, scope, definition.name, {
        slot,
        rep: code.rep,
        version: isCarrying ? nextVersion(unit) : unit.version,
        isNormal: code.isNormal,
      });
    }
    if (!advanced) {
      current = bodyExpression;
    }
  }
  const tail = compileExpression(unit, scope, current);
  if (hasAbruptReturn && tail.rep !== "result") {
    throw new TlaStepEngineFallback("a tail of another rep");
  }
  return { rep: tail.rep, statements, js: codeJs(unit, tail) };
};

const joinBranches = (unit: Unit, left: Code, right: Code): [Rep, string, string] => {
  if (left.rep === right.rep) return [left.rep, codeJs(unit, left), codeJs(unit, right)];
  if ((left.rep === "n" || left.rep === "raw") && (right.rep === "n" || right.rep === "raw")) {
    return ["n", convert(unit, left, "n"), convert(unit, right, "n")];
  }
  if (
    (left.rep === "result" || left.rep === "iterated" || left.rep === "raw") &&
    (right.rep === "result" || right.rep === "iterated" || right.rep === "raw")
  ) {
    return ["result", convert(unit, left, "result"), convert(unit, right, "result")];
  }
  throw new TlaStepEngineFallback(`branches of reps ${left.rep} and ${right.rep}`);
};

const compileIf = (
  unit: Unit,
  scope: Map<string, Local>,
  expression: Expression & { kind: "If" },
): Code => {
  const condition = expression.condition;
  if (
    condition.kind === "Apply" &&
    (condition.operator === "IsAbrupt@ESRuntime" ||
      getShortName(condition.operator) === "IsAbrupt") &&
    isLocal(condition.args[0]) &&
    isLocal(expression.consequent) &&
    getLocalName(condition.args[0]) === getLocalName(expression.consequent) &&
    scope.get(getLocalName(expression.consequent))?.rep !== "iterated"
  ) {
    const localName = getLocalName(expression.consequent);
    const result = compileLocal(unit, scope, localName);
    if (result.rep !== "result") throw new TlaStepEngineFallback("IsAbrupt of another rep");
    const rest = compileExpression(unit, scope, expression.alternative);
    if (rest.rep !== "result") throw new TlaStepEngineFallback("a tail of another rep");
    const local = scope.get(localName);
    if (local?.isNormal) return rest;
    const slot = local?.slot;
    if (slot !== undefined) {
      return {
        rep: "result",
        js: `(${getLocalSlotJs(slot)}===H.A?H.rr(${getLocalSlotJs(slot)},${getLocalSlotJs(slot + 1)}):${rest.js})`,
      };
    }
    return { rep: "result", js: `(${result.js}===H.A?H.A:${rest.js})` };
  }
  if (
    condition.kind === "Apply" &&
    condition.operator === "#" &&
    condition.args[0].kind === "Apply" &&
    condition.args[0].operator === "IterationEnd@ESRuntime" &&
    isLocal(condition.args[0].args[0])
  ) {
    const end = condition.args[0];
    const name = getLocalName(end.args[0]);
    const local = scope.get(name);
    if (compileLocal(unit, scope, name).rep !== "result" || local === undefined) {
      throw new TlaStepEngineFallback("an iteration of another rep");
    }
    const labels = convert(unit, compileExpression(unit, scope, end.args[1]), "raw");
    const value = convert(unit, compileExpression(unit, scope, end.args[2]), "n");
    const rest = compileExpression(unit, scope, expression.alternative);
    if (rest.rep !== "result") throw new TlaStepEngineFallback("a loop of another rep");
    if (local.isNormal) return rest;
    return {
      rep: "result",
      js: `((${getLocalSlotJs(local.slot)}!==H.A||H.ic(${getLocalSlotJs(local.slot + 1)},${labels}))?${rest.js}:H.finishIterEnd(${getLocalSlotJs(local.slot + 1)},${value}))`,
    };
  }
  const test = compileTruth(unit, scope, condition);
  if (isStop(expression.consequent) || isStop(expression.alternative)) {
    const kept = compileExpression(
      unit,
      scope,
      isStop(expression.consequent) ? expression.alternative : expression.consequent,
    );
    const stop = addFallback(unit, "an Assert that JS.tla reports");
    return {
      rep: kept.rep,
      js: isStop(expression.consequent)
        ? `(${test}?${stop}:${codeJs(unit, kept)})`
        : `(${test}?${codeJs(unit, kept)}:${stop})`,
    };
  }
  const version = unit.version;
  unit.branchDepth++;
  const consequent = compileExpression(unit, scope, expression.consequent);
  const after = unit.version;
  unit.version = version;
  const alternative = compileExpression(unit, scope, expression.alternative);
  unit.branchDepth--;
  if (after !== version || unit.version !== version) nextVersion(unit);
  const joined = joinBranches(unit, consequent, alternative);
  return { rep: joined[0], js: `(${test}?${joined[1]}:${joined[2]})` };
};

const compileFieldAccess = (
  unit: Unit,
  scope: Map<string, Local>,
  expression: Expression & { kind: "FieldAccess" },
): Code => {
  const field = expression.field;
  const inner = expression.record;
  const fieldText = JSON.stringify(field);
  if (
    inner.kind === "Apply" &&
    ((inner.operator === "O@ESRuntime" && field === "proto") || inner.operator === "E@ESRuntime")
  ) {
    const state = inner.args[0];
    if (
      !isLocal(state) &&
      !(state.kind === "FieldAccess" && state.field === "s" && isLocal(state.record))
    ) {
      throw new TlaStepEngineFallback("a heap record of another state");
    }
    convert(unit, compileExpression(unit, scope, state), "state");
    if (inner.operator === "O@ESRuntime") {
      const target = convert(unit, compileExpression(unit, scope, inner.args[1]), "n");
      return { rep: "n", js: `H.registers.nativeHeap.getProto(H.toObject(${target}).id)` };
    }
    const environment = convert(unit, compileExpression(unit, scope, inner.args[1]), "raw");
    const read = `H.registers.nativeHeap.getEnvironmentField(H.getNumber(${environment}), ${fieldText})`;
    return RAW_FIELDS.has(field)
      ? { rep: "raw", js: read }
      : { rep: "n", js: `H.fromTla(${read})` };
  }
  if (
    field === "value" &&
    inner.kind === "FieldAccess" &&
    inner.field === "c" &&
    isLocal(inner.record) &&
    scope.get(getLocalName(inner.record))?.rep === "result"
  ) {
    return {
      rep: "n",
      js: `H.getVal(${compileLocal(unit, scope, getLocalName(inner.record), true).js})`,
    };
  }
  if (field === "it" && isLocal(inner) && scope.get(getLocalName(inner))?.rep === "iterated") {
    return {
      rep: "raw",
      js: `${compileLocal(unit, scope, getLocalName(inner), true).js}.it`,
    };
  }
  if (field === "s" && isLocal(inner)) {
    const local = scope.get(getLocalName(inner));
    if (local !== undefined) {
      if (local.rep === "result") {
        if (local.version !== unit.version) throw new TlaStepEngineFallback("a stale result");
        return { rep: "state", js: "H.S" };
      }
      if (local.rep === "iterated") {
        if (local.version !== unit.version) {
          throw new TlaStepEngineFallback("a stale iterated result");
        }
        return { rep: "state", js: "H.S" };
      }
      if (local.rep === "record") {
        return { rep: "state", js: "H.S" };
      }
    }
  }
  const savedRefs = unit.references.length;
  const record = compileExpression(unit, scope, inner);
  if (record.rep === "iterated" && field === "s") {
    return { rep: "state", js: convert(unit, record, "state") };
  }
  if (record.rep === "result" || record.rep === "record") {
    if (field === "s") return { rep: "state", js: convert(unit, record, "state") };
    if (record.rep === "record") {
      return { rep: "n", js: `H.gf(${record.js},${addReference(unit, field)})` };
    }
    throw new TlaStepEngineFallback(`a result's ${field}`);
  }
  if (record.rep === "state") {
    if (field === "objs" || field === "envs" || field === "frame" || field === "callers") {
      throw new TlaStepEngineFallback(`a state's ${field}`);
    }
    const fieldDesc = FIELDS_BY_NAME.get(field) ?? createField(field);
    return {
      rep: "raw",
      js: withState(record.js, `H.registers.nativeHeap.getField(${addReference(unit, fieldDesc)})`),
    };
  }
  const fieldDesc = FIELDS_BY_NAME.get(field) ?? createField(field);
  if (record.constant !== undefined) {
    rollbackRefs(unit, savedRefs);
    return raw(unit, getFieldOf(record.constant, fieldDesc));
  }
  const isRaw = RAW_FIELDS.has(field);
  return {
    rep: isRaw ? "raw" : "n",
    js: isRaw
      ? `H.r1(${record.js},${addReference(unit, fieldDesc)})`
      : `H.r0(${record.js},${addReference(unit, fieldDesc)})`,
  };
};

const compileExcept = (
  unit: Unit,
  scope: Map<string, Local>,
  expression: Expression & { kind: "Except" },
): Code => {
  const updates = expression.updates;
  const base = compileExpression(unit, scope, expression.function);
  const update = updates[0];
  const path = update.path.map((step) => (step.kind === "Field" ? step.name : "[]"));
  if (base.rep === "state" && updates.length === 1) {
    if (path.length === 1 && path[0] === "frame") {
      const value = update.value;
      if (value.kind !== "Tuple") throw new TlaStepEngineFallback("a frame of another form");
      const elements = value.elements.map((element) => {
        const compiled = compileExpression(unit, scope, element);
        const converted = convert(unit, compiled, "n");
        return compiled.constant !== undefined ? converted : `H.tn(${converted})`;
      });
      return { rep: "state", js: withState(base.js, `H.sf([${elements.join(",")}])`) };
    }
    if (path.length === 2 && path[0] === "frame") {
      const step = update.path[1];
      if (step.kind !== "Index" || step.args.length !== 1)
        throw new TlaStepEngineFallback("a frame index");
      const index = convert(unit, compileExpression(unit, scope, step.args[0]), "raw");
      const value = convert(unit, compileExpression(unit, scope, update.value), "n");
      return { rep: "state", js: `(${base.js}, H.fastSetFrameSlot(${index}, ${value}))` };
    }
    if (path.length === 1 && path[0] === "written") {
      const value = convert(unit, compileExpression(unit, scope, update.value), "raw");
      return {
        rep: "state",
        js: `(${base.js},(H.registers.nativeHeap.isWritten=${value}===true),H.S)`,
      };
    }
  }
  if (
    base.rep === "result" &&
    updates.length === 1 &&
    path.length === 2 &&
    path[0] === "s" &&
    path[1] === "frame" &&
    update.value.kind === "FieldAccess" &&
    update.value.field === "frame" &&
    isLocal(update.value.record) &&
    scope.get(getLocalName(update.value.record))?.isEntryState === true
  ) {
    unit.entryFrameSlot ??= unit.slotCount++;
    const slot = unit.entryFrameSlot;
    return { rep: "result", js: `H.fastRestoreFrame(${base.js}, ${getLocalSlotJs(slot)})` };
  }
  if (
    (base.rep === "raw" || base.rep === "n") &&
    updates.some((inner) =>
      inner.path.some(
        (step) => step.kind !== "Field" || !["lex", "var", "priv"].includes(step.name),
      ),
    )
  ) {
    if (updates.some((inner) => inner.path.some((step) => step.kind !== "Field"))) {
      throw new TlaStepEngineFallback("an EXCEPT of another path");
    }
    const baseJs = convert(unit, base, "raw");
    const slot = unit.slotCount++;
    const steps = updates.map((inner) => {
      const saved = unit.exceptAt;
      unit.exceptAt = slot;
      const value = convert(unit, compileExpression(unit, scope, inner.value), "raw");
      unit.exceptAt = saved;
      const stepPath = addReference(
        unit,
        inner.path.map((step) => (step.kind === "Field" ? step.name : "")),
      );
      return `record = H.updateFunction(record, ${stepPath}, 0, (old) => { ${getLocalSlotJs(slot)} = old; return H.toValue(${value}); });`;
    });
    const updated = addFunction(
      unit,
      (name) =>
        `function ${name}() { let record = H.toValue(${baseJs}); ${steps.join(" ")} return record; }`,
    );
    return { rep: "raw", js: `${updated}()` };
  }
  if (base.rep === "n" || base.rep === "raw") {
    const baseJs = convert(unit, base, "n");
    let lexJs = "undefined";
    let varJs = "undefined";
    let privJs = "undefined";
    for (let index = 0; index < updates.length; index++) {
      const inner = updates[index];
      if (inner.path.length !== 1 || inner.path[0].kind !== "Field") {
        throw new TlaStepEngineFallback("an EXCEPT of another path");
      }
      const name = inner.path[0].name;
      if (name !== "lex" && name !== "var" && name !== "priv") {
        throw new TlaStepEngineFallback(`an EXCEPT of ${name}`);
      }
      const value = convert(unit, compileExpression(unit, scope, inner.value), "raw");
      if (name === "lex") lexJs = value;
      else if (name === "var") varJs = value;
      else privJs = value;
    }
    return { rep: "n", js: `H.fastExceptCtx(${baseJs}, ${lexJs}, ${varJs}, ${privJs})` };
  }
  throw new TlaStepEngineFallback("an EXCEPT of another form");
};

const getMutableLocalReference = (
  unit: Unit,
  scope: Map<string, Local>,
  expression: Expression,
): { index: number; reference: NRef } | undefined => {
  if (
    expression.kind !== "Apply" ||
    expression.operator !== "LocalReference@ESRuntime" ||
    expression.args.length !== 4
  ) {
    return undefined;
  }
  const refArgs = expression.args;
  if (refArgs.some((argument) => argument.kind === "Identifier" && isLocal(argument))) {
    return undefined;
  }
  const savedRefs = unit.references.length;
  const slotVal = compileExpression(unit, scope, refArgs[0]).constant;
  const constVal = compileExpression(unit, scope, refArgs[1]).constant;
  const nameVal = compileExpression(unit, scope, refArgs[2]).constant;
  const strictVal = compileExpression(unit, scope, refArgs[3]).constant;
  rollbackRefs(unit, savedRefs);
  if (
    slotVal === undefined ||
    constVal !== false ||
    nameVal === undefined ||
    strictVal === undefined
  ) {
    return undefined;
  }
  const slotNumber = getNumber(slotVal);
  if (slotNumber < 1) return undefined;
  return {
    index: slotNumber - 1,
    reference: new NRef(
      new NLocalBase(slotNumber, false),
      unitsToString(nameVal),
      strictVal === true,
      EMPTY,
    ),
  };
};

const ES_OP_OK = 1;
const ES_OP_ABRUPT = 2;
const ES_OP_VAL = 3;
const ES_OP_STATEMENT_RESULT = 4;
const ES_OP_TRY_FINALLY_THEN = 5;
const ES_OP_NEXT_ITERATION_VALUE = 6;
const ES_OP_STR = 7;
const ES_OP_NUM = 8;
const ES_OP_INTV = 9;
const ES_OP_BOOL = 10;
const ES_OP_LOCAL_REFERENCE = 11;
const ES_OP_THROW_ERROR = 12;
const ES_OP_LOCAL_VALUE = 13;
const ES_OP_PUT_VALUE = 14;
const ES_OP_PUT_VALUE_THEN = 15;
const ES_OP_UPDATE_VALUE_THEN = 16;
const ES_OP_COMPOUND_THEN = 17;
const ES_OP_TO_BOOLEAN_VALUE = 18;
const ES_OP_IS_STRICTLY_EQUAL = 19;
const ES_OP_UNARY_THEN = 20;
const ES_OP_UPDATE_EMPTY_THEN = 21;
const ES_OP_BINARY_RIGHT_THEN = 22;
const ES_OP_RELATIONAL_RIGHT_THEN = 23;
const ES_OP_EQUALITY_RIGHT_THEN = 24;
const ES_OP_RESULT_THEN = 25;
const ES_OP_GET_VALUE_THEN = 26;
const ES_OP_FOR_INCREMENT_THEN = 27;
const ES_OP_REGEXP_CREATE = 28;
const ES_OP_ARG = 29;
const ES_OP_INTRINSIC = 30;
const ES_OP_CREATE_PER_ITERATION = 31;

const ES_RUNTIME_OP_IDS = new Map<string, number>([
  ["Ok@ESRuntime", ES_OP_OK],
  ["Abrupt@ESRuntime", ES_OP_ABRUPT],
  ["Val@ESRuntime", ES_OP_VAL],
  ["StatementResult@ESRuntime", ES_OP_STATEMENT_RESULT],
  ["TryFinallyThen@ESRuntime", ES_OP_TRY_FINALLY_THEN],
  ["NextIterationValue@ESRuntime", ES_OP_NEXT_ITERATION_VALUE],
  ["Str@ESRuntime", ES_OP_STR],
  ["Num@ESRuntime", ES_OP_NUM],
  ["IntV@ESRuntime", ES_OP_INTV],
  ["Bool@ESRuntime", ES_OP_BOOL],
  ["LocalReference@ESRuntime", ES_OP_LOCAL_REFERENCE],
  ["ThrowError@ESRuntime", ES_OP_THROW_ERROR],
  ["LocalValue@ESRuntime", ES_OP_LOCAL_VALUE],
  ["PutValue@ESRuntime", ES_OP_PUT_VALUE],
  ["PutValueThen@ESRuntime", ES_OP_PUT_VALUE_THEN],
  ["UpdateValueThen@ESRuntime", ES_OP_UPDATE_VALUE_THEN],
  ["CompoundThen@ESRuntime", ES_OP_COMPOUND_THEN],
  ["ToBooleanValue@ESRuntime", ES_OP_TO_BOOLEAN_VALUE],
  ["IsStrictlyEqual@ESRuntime", ES_OP_IS_STRICTLY_EQUAL],
  ["UnaryThen@ESRuntime", ES_OP_UNARY_THEN],
  ["UpdateEmptyThen@ESRuntime", ES_OP_UPDATE_EMPTY_THEN],
  ["BinaryRightThen@ESRuntime", ES_OP_BINARY_RIGHT_THEN],
  ["RelationalRightThen@ESRuntime", ES_OP_RELATIONAL_RIGHT_THEN],
  ["EqualityRightThen@ESRuntime", ES_OP_EQUALITY_RIGHT_THEN],
  ["ResultThen@ESRuntime", ES_OP_RESULT_THEN],
  ["GetValueThen@ESRuntime", ES_OP_GET_VALUE_THEN],
  ["ForIncrementThen@ESRuntime", ES_OP_FOR_INCREMENT_THEN],
  ["RegExpCreate@ESRuntime", ES_OP_REGEXP_CREATE],
  ["Arg@ESRuntime", ES_OP_ARG],
  ["Intrinsic@ESRuntime", ES_OP_INTRINSIC],
  ["CreatePerIterationEnvironment@ESRuntime", ES_OP_CREATE_PER_ITERATION],
]);

const getPortsByKey = (natives: NativePorts): Map<string, Port> => {
  let byKey = natives.portsByKey;
  if (byKey !== undefined) return byKey;
  byKey = new Map<string, Port>();
  for (const [name, port] of natives.ports) {
    byKey.set(`${name}@ESRuntime`, port);
  }
  for (const modelKey of MODEL_PORTS) {
    const port = natives.ports.get(modelKey.slice(0, -12));
    if (port !== undefined) byKey.set(modelKey, port);
  }
  natives.portsByKey = byKey;
  return byKey;
};

const compileApply = (
  unit: Unit,
  scope: Map<string, Local>,
  expression: Expression & { kind: "Apply" },
): Code => {
  const key = expression.operator;
  const args = expression.args;
  const esOpId = ES_RUNTIME_OP_IDS.get(key);
  if (esOpId !== undefined) {
    switch (esOpId) {
      case ES_OP_OK: {
        const state = convert(unit, compileExpression(unit, scope, args[0]), "state");
        const value = convert(unit, compileExpression(unit, scope, args[1]), "n");
        nextVersion(unit);
        return { rep: "result", js: withState(state, value), isNormal: true };
      }
      case ES_OP_ABRUPT: {
        const state = convert(unit, compileExpression(unit, scope, args[0]), "state");
        const completion = compileCompletion(unit, scope, args[1]);
        nextVersion(unit);
        return { rep: "result", js: withState(state, `H.ab(${completion})`) };
      }
      case ES_OP_VAL: {
        if (isLocal(args[0])) {
          const local = scope.get(getLocalName(args[0]));
          if (local?.rep === "result") {
            return {
              rep: "n",
              js: local.isNormal
                ? getLocalSlotJs(local.slot)
                : `H.rv(${getLocalSlotJs(local.slot)},${getLocalSlotJs(local.slot + 1)})`,
            };
          }
        }
        const result = isLocal(args[0])
          ? compileLocal(unit, scope, getLocalName(args[0]), true)
          : compileExpression(unit, scope, args[0]);
        if (result.rep === "iterated") return { rep: "n", js: `H.getIteratedVal(${result.js})` };
        if (result.rep !== "result") throw new TlaStepEngineFallback("Val of another rep");
        return { rep: "n", js: `H.getVal(${result.js})` };
      }
      case ES_OP_STATEMENT_RESULT: {
        const result = compileExpression(unit, scope, args[0]);
        if (result.rep !== "result") throw new TlaStepEngineFallback("a statement of another rep");
        const lastArg = args[1];
        nextVersion(unit);
        if (
          lastArg.kind === "Apply" &&
          (lastArg.operator === "Val@ESRuntime" || getShortName(lastArg.operator) === "Val") &&
          lastArg.args.length === 1 &&
          isLocal(lastArg.args[0])
        ) {
          const local = scope.get(getLocalName(lastArg.args[0]));
          if (local?.rep === "result") {
            return {
              rep: "result",
              js: local.isNormal
                ? `H.sr(${result.js},${getLocalSlotJs(local.slot)})`
                : `H.sv(${result.js},${getLocalSlotJs(local.slot)},${getLocalSlotJs(local.slot + 1)})`,
            };
          }
        }
        const lastCode = compileExpression(unit, scope, args[1]);
        const last = convert(unit, lastCode, "n");
        if (lastCode.constant !== undefined || isLocal(lastArg)) {
          return { rep: "result", js: `H.sr(${result.js},${last})` };
        }
        return { rep: "result", js: `H.sl(${result.js},()=>${last})` };
      }
      case ES_OP_TRY_FINALLY_THEN: {
        const completion = compileCompletion(unit, scope, args[0]);
        const result = compileExpression(unit, scope, args[1]);
        if (result.rep !== "result") throw new TlaStepEngineFallback("a finally of another rep");
        nextVersion(unit);
        return { rep: "result", js: `H.tryFinallyThen(${completion}, ${result.js})` };
      }
      case ES_OP_NEXT_ITERATION_VALUE: {
        const valueCode = compileExpression(unit, scope, args[1]);
        const value = convert(unit, valueCode, "n");
        const isSimpleValue = valueCode.constant !== undefined || isLocal(args[1]);
        const target = args[0];
        if (target.kind === "FieldAccess" && target.field === "c" && isLocal(target.record)) {
          const local = scope.get(getLocalName(target.record));
          if (local?.rep === "result") {
            const slot = local.slot;
            if (local.isNormal) {
              return {
                rep: "n",
                js: `(${getLocalSlotJs(slot)}===H.E?${value}:${getLocalSlotJs(slot)})`,
              };
            }
            return {
              rep: "n",
              js: isSimpleValue
                ? `H.fastNextIterVal(${getLocalSlotJs(slot)}, ${getLocalSlotJs(slot + 1)}, ${value})`
                : `H.fastNextIterValLazy(${getLocalSlotJs(slot)}, ${getLocalSlotJs(slot + 1)}, () => ${value})`,
            };
          }
        }
        const completion = compileCompletion(unit, scope, target);
        return {
          rep: "n",
          js: isSimpleValue
            ? `H.fastNextIter(${completion}, ${value})`
            : `H.fastNextIterLazy(${completion}, () => ${value})`,
        };
      }
      case ES_OP_STR: {
        const savedRefs = unit.references.length;
        const units = compileExpression(unit, scope, args[0]);
        if (units.constant !== undefined) {
          rollbackRefs(unit, savedRefs);
          return { rep: "n", js: addReference(unit, unitsToString(units.constant)) };
        }
        return { rep: "n", js: convert(unit, units, "units") };
      }
      case ES_OP_NUM: {
        const savedRefs = unit.references.length;
        const value = compileExpression(unit, scope, args[0]);
        if (value.constant !== undefined) {
          rollbackRefs(unit, savedRefs);
          return { rep: "n", js: addReference(unit, numberFromTla(value.constant)) };
        }
        return { rep: "n", js: `H.numberFromTla(H.tv(${convert(unit, value, "raw")}))` };
      }
      case ES_OP_INTV: {
        const savedRefs = unit.references.length;
        const value = compileExpression(unit, scope, args[0]);
        if (value.constant !== undefined) {
          rollbackRefs(unit, savedRefs);
          return { rep: "n", js: addReference(unit, getNumber(value.constant)) };
        }
        return { rep: "n", js: `H.getNumber(H.tv(${convert(unit, value, "raw")}))` };
      }
      case ES_OP_BOOL: {
        const savedRefs = unit.references.length;
        const value = compileExpression(unit, scope, args[0]);
        if (value.constant !== undefined) {
          rollbackRefs(unit, savedRefs);
          return { rep: "n", js: value.constant === true ? "true" : "false" };
        }
        return { rep: "n", js: `(H.tv(${convert(unit, value, "raw")})===true)` };
      }
      case ES_OP_LOCAL_REFERENCE: {
        let isAllNonLocal = true;
        for (let index = 0; index < args.length; index++) {
          const argument = args[index];
          if (argument.kind === "Identifier" && isLocal(argument)) {
            isAllNonLocal = false;
            break;
          }
        }
        if (isAllNonLocal && args.length === 4) {
          const savedRefs = unit.references.length;
          const v0 = compileExpression(unit, scope, args[0]).constant;
          const v1 = compileExpression(unit, scope, args[1]).constant;
          const v2 = compileExpression(unit, scope, args[2]).constant;
          const v3 = compileExpression(unit, scope, args[3]).constant;
          rollbackRefs(unit, savedRefs);
          if (v0 !== undefined && v1 !== undefined && v2 !== undefined && v3 !== undefined) {
            const reference = new NRef(
              new NLocalBase(getNumber(v0), v1 === true),
              unitsToString(v2),
              v3 === true,
              EMPTY,
            );
            return { rep: "n", js: addReference(unit, reference) };
          }
        }
        break;
      }
      case ES_OP_THROW_ERROR: {
        if (args.length === 2 && args[1].kind === "String") {
          const state = convert(unit, compileExpression(unit, scope, args[0]), "state");
          const program = addReference(unit, unit.natives.program);
          unit.isCrossing = true;
          nextVersion(unit);
          return {
            rep: "result",
            js: withState(state, `H.te(${program},${addReference(unit, args[1].value)})`),
          };
        }
        break;
      }
      case ES_OP_LOCAL_VALUE: {
        if (args[1].kind !== "Number") break;
        const state = convert(unit, compileExpression(unit, scope, args[0]), "state");
        const index = args[1].value - 1;
        const nameValue = convert(unit, compileExpression(unit, scope, args[2]), "raw");
        const program = addReference(unit, unit.natives.program);
        unit.isCrossing = true;
        nextVersion(unit);
        return {
          rep: "result",
          js: withState(state, `H.lv(${addReference(unit, index)},${program},${nameValue})`),
        };
      }
      case ES_OP_PUT_VALUE: {
        if (args.length === 3) {
          const localRef = getMutableLocalReference(unit, scope, args[1]);
          const putPort = localRef === undefined ? undefined : unit.natives.ports.get("PutValue");
          if (localRef !== undefined && putPort !== undefined) {
            const state = convert(unit, compileExpression(unit, scope, args[0]), "state");
            const written = convert(unit, compileExpression(unit, scope, args[2]), "n");
            const refId = addReference(unit, localRef.reference);
            const portId = addReference(unit, putPort.run);
            const index = addReference(unit, localRef.index);
            nextVersion(unit);
            return {
              rep: "result",
              js: withState(state, `H.pl(${index},${written},${refId},${portId})`),
            };
          }
        }
        break;
      }
      case ES_OP_PUT_VALUE_THEN: {
        if (args.length === 2) {
          const localRef = getMutableLocalReference(unit, scope, args[0]);
          const putPort =
            localRef === undefined ? undefined : unit.natives.ports.get("PutValueThen");
          if (localRef !== undefined && putPort !== undefined) {
            const written = convert(unit, compileExpression(unit, scope, args[1]), "result");
            const refId = addReference(unit, localRef.reference);
            const portId = addReference(unit, putPort.run);
            const index = addReference(unit, localRef.index);
            nextVersion(unit);
            return {
              rep: "result",
              js: `H.pt(${index},${written},${refId},${portId})`,
            };
          }
        }
        break;
      }
      case ES_OP_UPDATE_VALUE_THEN: {
        if (
          args.length === 3 &&
          args[2].kind === "Apply" &&
          args[2].operator === "Ok@ESRuntime" &&
          args[2].args.length === 2
        ) {
          const isIncrement = compileExpression(unit, scope, args[0]).constant;
          const isPostfix = compileExpression(unit, scope, args[1]).constant;
          const localRef =
            typeof isIncrement === "boolean" && typeof isPostfix === "boolean"
              ? getMutableLocalReference(unit, scope, args[2].args[1])
              : undefined;
          const updatePort =
            localRef === undefined ? undefined : unit.natives.ports.get("UpdateValueThen");
          if (
            typeof isIncrement === "boolean" &&
            typeof isPostfix === "boolean" &&
            localRef !== undefined &&
            updatePort !== undefined
          ) {
            const state = convert(unit, compileExpression(unit, scope, args[2].args[0]), "state");
            const refId = addReference(unit, localRef.reference);
            const portId = addReference(unit, updatePort.run);
            const index = addReference(unit, localRef.index);
            nextVersion(unit);
            return {
              rep: "result",
              js: withState(
                state,
                `H.fastUpdateLocal(${index},${isIncrement},${isPostfix},${refId},${portId})`,
              ),
            };
          }
        }
        break;
      }
      case ES_OP_COMPOUND_THEN: {
        if (
          args.length === 4 &&
          args[2].kind === "String" &&
          INLINE_BINARY_OPS.has(args[2].value)
        ) {
          const localRef = getMutableLocalReference(unit, scope, args[0]);
          const compoundPort =
            localRef === undefined ? undefined : unit.natives.ports.get("CompoundThen");
          if (localRef !== undefined && compoundPort !== undefined) {
            const operator = args[2].value;
            const oldExpr = convert(unit, compileExpression(unit, scope, args[1]), "n");
            const rightExpr = convert(unit, compileExpression(unit, scope, args[3]), "result");
            const refId = addReference(unit, localRef.reference);
            const portId = addReference(unit, compoundPort.run);
            const index = addReference(unit, localRef.index);
            nextVersion(unit);
            return {
              rep: "result",
              js: `H.fastCompoundLocal(${index},${oldExpr},${addReference(unit, operator)},${rightExpr},${refId},${portId})`,
            };
          }
        }
        break;
      }
      case ES_OP_TO_BOOLEAN_VALUE: {
        if (args.length === 1) {
          const boolPort = unit.natives.ports.get("ToBooleanValue");
          if (boolPort !== undefined) {
            const value = convert(unit, compileExpression(unit, scope, args[0]), "n");
            const portId = addReference(unit, boolPort.run);
            return { rep: "raw", js: `H.tb(${value},${portId})`, isBool: true };
          }
        }
        break;
      }
      case ES_OP_IS_STRICTLY_EQUAL: {
        if (args.length === 2) {
          const eqPort = unit.natives.ports.get("IsStrictlyEqual");
          if (eqPort !== undefined) {
            const left = convert(unit, compileExpression(unit, scope, args[0]), "n");
            const right = convert(unit, compileExpression(unit, scope, args[1]), "n");
            const portId = addReference(unit, eqPort.run);
            return { rep: "raw", js: `H.se(${left},${right},${portId})`, isBool: true };
          }
        }
        break;
      }
      case ES_OP_UNARY_THEN: {
        if (args.length === 2 && args[0].kind === "String") {
          const operator = args[0].value;
          const unaryPort = unit.natives.ports.get("UnaryThen");
          if (
            unaryPort !== undefined &&
            (operator === "!" ||
              operator === "-" ||
              operator === "+" ||
              operator === "~" ||
              operator === "void")
          ) {
            const value = convert(unit, compileExpression(unit, scope, args[1]), "result");
            nextVersion(unit);
            if (operator === "void") {
              return { rep: "result", js: `H.vt(${value})` };
            }
            const portId = addReference(unit, unaryPort.run);
            if (operator === "!") {
              return { rep: "result", js: `H.nt(${value},${portId})` };
            }
            const uHelper = UNARY_HELPER_BY_OP.get(operator);
            if (uHelper !== undefined) {
              return { rep: "result", js: `${uHelper}(${value},${portId})` };
            }
            return {
              rep: "result",
              js: `H.ut(${addReference(unit, operator)},${value},${portId})`,
            };
          }
        }
        break;
      }
      case ES_OP_UPDATE_EMPTY_THEN: {
        if (args.length === 2) {
          const value = convert(unit, compileExpression(unit, scope, args[0]), "n");
          const result = convert(unit, compileExpression(unit, scope, args[1]), "result");
          nextVersion(unit);
          return { rep: "result", js: `H.ue(${value},${result})` };
        }
        break;
      }
      case ES_OP_BINARY_RIGHT_THEN: {
        if (
          args.length === 3 &&
          args[1].kind === "String" &&
          INLINE_BINARY_OPS.has(args[1].value)
        ) {
          const binaryPort = unit.natives.ports.get("BinaryRightThen");
          if (binaryPort !== undefined) {
            const operator = args[1].value;
            const left = convert(unit, compileExpression(unit, scope, args[0]), "n");
            const right = convert(unit, compileExpression(unit, scope, args[2]), "result");
            const portId = addReference(unit, binaryPort.run);
            nextVersion(unit);
            const bHelper = BINARY_HELPER_BY_OP.get(operator);
            return {
              rep: "result",
              js:
                bHelper !== undefined
                  ? `${bHelper}(${left},${right},${portId})`
                  : `H.bn(${left},${addReference(unit, operator)},${right},${portId})`,
            };
          }
        }
        break;
      }
      case ES_OP_RELATIONAL_RIGHT_THEN: {
        if (
          args.length === 3 &&
          args[1].kind === "String" &&
          INLINE_RELATIONAL_OPS.has(args[1].value)
        ) {
          const relPort = unit.natives.ports.get("RelationalRightThen");
          if (relPort !== undefined) {
            const operator = args[1].value;
            const left = convert(unit, compileExpression(unit, scope, args[0]), "n");
            const right = convert(unit, compileExpression(unit, scope, args[2]), "result");
            const portId = addReference(unit, relPort.run);
            nextVersion(unit);
            const rHelper = REL_HELPER_BY_OP.get(operator);
            return {
              rep: "result",
              js:
                rHelper !== undefined
                  ? `${rHelper}(${left},${right},${portId})`
                  : `H.rl(${left},${addReference(unit, operator)},${right},${portId})`,
            };
          }
        }
        break;
      }
      case ES_OP_EQUALITY_RIGHT_THEN: {
        if (
          args.length === 3 &&
          args[1].kind === "String" &&
          (args[1].value === "===" || args[1].value === "!==")
        ) {
          const eqPort = unit.natives.ports.get("EqualityRightThen");
          if (eqPort !== undefined) {
            const operator = args[1].value;
            const left = convert(unit, compileExpression(unit, scope, args[0]), "n");
            const right = convert(unit, compileExpression(unit, scope, args[2]), "result");
            const portId = addReference(unit, eqPort.run);
            nextVersion(unit);
            return {
              rep: "result",
              js: `${operator === "===" ? "H.eEq" : "H.eNe"}(${left},${right},${portId})`,
            };
          }
        }
        break;
      }
      case ES_OP_RESULT_THEN: {
        if (args.length === 2) {
          const value = convert(unit, compileExpression(unit, scope, args[0]), "n");
          const result = convert(unit, compileExpression(unit, scope, args[1]), "result");
          nextVersion(unit);
          return { rep: "result", js: `H.rt(${value},${result})` };
        }
        break;
      }
      case ES_OP_GET_VALUE_THEN: {
        if (args.length === 1) {
          const getPort = unit.natives.ports.get("GetValue");
          if (getPort !== undefined) {
            const result = convert(unit, compileExpression(unit, scope, args[0]), "result");
            const portId = addReference(unit, getPort.run);
            nextVersion(unit);
            return { rep: "result", js: `H.gv(${result},${portId})` };
          }
        }
        break;
      }
      case ES_OP_FOR_INCREMENT_THEN: {
        if (args.length === 4 && isLocal(args[1])) {
          const context = convert(unit, compileExpression(unit, scope, args[0]), "n");
          const value = convert(unit, compileExpression(unit, scope, args[2]), "n");
          const result = convert(unit, compileExpression(unit, scope, args[3]), "result");
          nextVersion(unit);
          return { rep: "result", js: `H.fastForIncrementThen(${context}, ${value}, ${result})` };
        }
        break;
      }
      case ES_OP_REGEXP_CREATE: {
        const source = getConstantUnits(unit, scope, args[1]);
        const flags = getConstantUnits(unit, scope, args[2]);
        if (source === undefined || flags === undefined) break;
        const slots = compileRegExpSlots(unit.natives.program, source, flags);
        if (slots === undefined) break;
        const state = convert(unit, compileExpression(unit, scope, args[0]), "state");
        nextVersion(unit);
        return { rep: "result", js: `(${state}, H.createRegExp(${addReference(unit, slots)}))` };
      }
      case ES_OP_ARG: {
        const list = convert(unit, compileExpression(unit, scope, args[0]), "n");
        const index = convert(unit, compileExpression(unit, scope, args[1]), "raw");
        return { rep: "n", js: `H.ga(${list},${index})` };
      }
      case ES_OP_CREATE_PER_ITERATION: {
        if (args.length === 3) {
          const cpiPort = unit.natives.ports.get("CreatePerIterationEnvironment");
          if (cpiPort !== undefined) {
            const state = convert(unit, compileExpression(unit, scope, args[0]), "state");
            const ctx = convert(unit, compileExpression(unit, scope, args[1]), "n");
            const lets = convert(unit, compileExpression(unit, scope, args[2]), "raw");
            const portId = addReference(unit, cpiPort.run);
            nextVersion(unit);
            return {
              rep: "result",
              js: withState(state, `H.cpi(${ctx},${lets},${portId})`),
            };
          }
        }
        break;
      }
      case ES_OP_INTRINSIC: {
        const state = convert(unit, compileExpression(unit, scope, args[0]), "state");
        const nameArg = args[1];
        if (nameArg.kind === "String") {
          return {
            rep: "n",
            js: withState(state, `H.gi(${addReference(unit, nameArg.value)})`),
          };
        }
        const intrinsic = convert(unit, compileExpression(unit, scope, args[1]), "raw");
        return {
          rep: "n",
          js: withState(state, `H.gi(H.getString(${intrinsic}))`),
        };
      }
    }
  }
  const directPort = getPortsByKey(unit.natives).get(key);
  if (directPort !== undefined) {
    const params = directPort.params;
    if (params.length !== args.length) throw new TlaStepEngineFallback(`${key}'s arity`);
    let argsJs = "";
    for (let index = 0; index < params.length; index++) {
      if (index > 0) argsJs += ",";
      argsJs += convert(unit, compileExpression(unit, scope, args[index]), params[index]);
    }
    if (
      directPort.ret === "state" ||
      directPort.ret === "result" ||
      directPort.ret === "record" ||
      directPort.ret === "iterated"
    ) {
      nextVersion(unit);
    }
    return { rep: directPort.ret, js: `${addReference(unit, directPort.run)}(${argsJs})` };
  }
  const lastChar = key.charCodeAt(key.length - 1);
  if (lastChar === 101) {
    if (key.endsWith("@ESRuntime")) return compileCrossing(unit, scope, expression);
    if (key.endsWith("@ProgramCode")) {
      const definition = getTlaDefinition(unit.natives.program, key);
      if (definition?.kind === "Operator") {
        const existing = unit.natives.fragments.get(key);
        if (existing !== undefined) {
          if (existing !== null) return compileFragmentCall(unit, scope, args, existing);
        } else if (
          !definition.isRecursive &&
          unit.branchDepth === 0 &&
          unit.inlined < INLINED_MOST &&
          unit.slotCount < 64 &&
          definition.params.length === args.length &&
          definition.params[0]?.name === "s"
        ) {
          const inlined = inlineFragment(unit, scope, args, key, definition);
          if (inlined !== undefined) return inlined;
        } else if (isLazyResultCandidate(definition)) {
          return compileLazyFragmentCall(unit, scope, args, key);
        } else {
          const fragment = getFragment(unit.natives, key);
          if (fragment !== null) return compileFragmentCall(unit, scope, args, fragment);
        }
      }
      return compileCrossing(unit, scope, expression);
    }
  }
  if (
    key === "+" &&
    args.length === 2 &&
    getTlaDefinition(unit.natives.program, key) === undefined
  ) {
    const left = compileExpression(unit, scope, args[0]);
    const right = compileExpression(unit, scope, args[1]);
    if (typeof left.constant === "number" && typeof right.constant === "number") {
      const sum = left.constant + right.constant;
      if ((sum | 0) === sum) return raw(unit, sum);
    }
    return {
      rep: "raw",
      js: `H.add(${addReference(unit, unit.natives.program)},${convert(unit, left, "raw")},${convert(unit, right, "raw")})`,
    };
  }
  const sequenceOperator = SEQUENCE_OPERATORS.get(key);
  if (sequenceOperator !== undefined && getTlaDefinition(unit.natives.program, key) === undefined) {
    let argsJs = "";
    for (let index = 0; index < args.length; index++) {
      if (index > 0) argsJs += ",";
      argsJs += convert(unit, compileExpression(unit, scope, args[index]), "n");
    }
    return {
      rep: "raw",
      js: `${sequenceOperator}(${addReference(unit, unit.natives.program)},${argsJs})`,
    };
  }
  return compileCrossing(unit, scope, expression);
};

const INLINED_MOST = 64;

const getFrameSaving = (slot: number) =>
  `(H.registers.nativeHeap.getFrame(), ${getLocalSlotJs(slot)} = new H.NSavedFrame(H.registers.nativeHeap.frame, H.registers.nativeHeap.frameTla))`;

const getParamScope = (unit: Unit, definition: Definition & { kind: "Operator" }) => {
  const scope = new Map<string, Local>();
  for (let index = 0; index < definition.params.length; index++) {
    const param = definition.params[index];
    if (param.arity > 0) throw new TlaStepEngineFallback("an operator parameter");
    scope.set(param.name, {
      slot: index === 0 ? 0 : unit.slotCount++,
      rep: index === 0 ? "state" : "n",
      version: unit.version,
      isEntryState: index === 0,
    });
  }
  if (definition.params[0]?.name !== "s") throw new TlaStepEngineFallback("a fragment of no state");
  return scope;
};

const inlineFragment = (
  unit: Unit,
  scope: Map<string, Local>,
  args: Expression[],
  key: string,
  definition: Definition & { kind: "Operator" },
): Code | undefined => {
  if (definition.params.length !== args.length || definition.params[0]?.name !== "s") {
    return undefined;
  }
  for (let index = 0; index < definition.params.length; index++) {
    if (definition.params[index].arity > 0) return undefined;
  }
  const savedSlotCount = unit.slotCount;
  const savedVersion = unit.version;
  const savedInlined = unit.inlined;
  const steps: string[] = [];
  const calleeScope = new Map<string, Local>();
  const stateArg = convert(unit, compileExpression(unit, scope, args[0]), "state");
  if (stateArg !== "H.S") steps.push(stateArg);
  const argSlots: number[] = [];
  for (let index = 1; index < args.length; index++) {
    const value = convert(unit, compileExpression(unit, scope, args[index]), "n");
    if (isPureSlotJs(value) && value !== "H.S") {
      argSlots.push(Number(value.slice(1)));
    } else {
      const slot = unit.slotCount++;
      steps.push(`${getLocalSlotJs(slot)}=${value}`);
      argSlots.push(slot);
    }
  }
  calleeScope.set("s", { slot: 0, rep: "state", version: unit.version, isEntryState: true });
  for (let index = 1; index < definition.params.length; index++) {
    calleeScope.set(definition.params[index].name, {
      slot: argSlots[index - 1],
      rep: "n",
      version: unit.version,
    });
  }
  const entryFrameSlot = unit.entryFrameSlot;
  unit.entryFrameSlot = undefined;
  unit.inlined++;
  let body: Code;
  try {
    body = compileExpression(unit, calleeScope, getFastDefinitionBody(unit.natives, definition));
  } catch (error) {
    unit.entryFrameSlot = entryFrameSlot;
    if (!(error instanceof TlaStepEngineFallback)) throw error;
    addCount(counts.fallbacks, `native: ${key}: ${error.message}`);
    unit.natives.fragments.set(key, null);
    unit.slotCount = savedSlotCount;
    unit.version = savedVersion;
    unit.inlined = savedInlined;
    return undefined;
  }
  const frameSlot = unit.entryFrameSlot;
  unit.entryFrameSlot = entryFrameSlot;
  if (
    body.rep === "state" ||
    body.rep === "result" ||
    body.rep === "record" ||
    body.rep === "iterated"
  ) {
    nextVersion(unit);
  }
  if (frameSlot !== undefined) steps.push(getFrameSaving(frameSlot));
  if (steps.length === 0) return body;
  steps.push(codeJs(unit, body));
  return { rep: body.rep, js: `(${steps.join(",")})` };
};

const MODEL_PORTS = new Set([
  "ModelCall@ProgramCode",
  "PathCall@ProgramCode",
  "Completed@ProgramCode",
]);

interface LazyFragmentSlot {
  fragment: Fragment | null | undefined;
  natives: NativePorts;
  key: string;
  reps: Rep[];
}

const isStoredResultNode = (code: StoredCodeView, node: number, depth: number): boolean => {
  if (depth > 8) return false;
  const kind = code.kinds[node];
  if (kind === CODE_KINDS.Apply) return true;
  if (kind === CODE_KINDS.Let) {
    const count = code.counts[node];
    return (
      count > 0 && isStoredResultNode(code, code.operands[code.firsts[node] + count - 1], depth + 1)
    );
  }
  if (kind === CODE_KINDS.If) {
    const first = code.firsts[node];
    return (
      isStoredResultNode(code, code.operands[first + 1], depth + 1) ||
      isStoredResultNode(code, code.operands[first + 2], depth + 1)
    );
  }
  if (kind === CODE_KINDS.Case) {
    const first = code.firsts[node];
    const count = code.counts[node];
    return count >= 2 && isStoredResultNode(code, code.operands[first + 1], depth + 1);
  }
  return false;
};

const isLazyResultCandidate = (definition: Definition & { kind: "Operator" }): boolean => {
  if (definition.params.length === 0 || definition.params[0].name !== "s") return false;
  for (let index = 0; index < definition.params.length; index++) {
    if (definition.params[index].arity > 0) return false;
  }
  const lazy = getLazyStoredBody(definition);
  if (lazy === undefined) return false;
  return isStoredResultNode(lazy.stored.code, lazy.stored.bodyNodes[lazy.tree], 0);
};

const resolveLazyFragment = (slot: LazyFragmentSlot): Fragment | null => {
  const fragment = getFragment(slot.natives, slot.key);
  const usable = fragment !== null && fragment.rep === "result" ? fragment : null;
  slot.fragment = usable;
  return usable;
};

const THROW_ERROR_KEY = "ThrowError@ESRuntime";
const THROW_ERROR_REPS: Rep[] = ["state", "raw"];
const throwError = (program: Program, errorName: string): Slot =>
  cross(program, THROW_ERROR_KEY, THROW_ERROR_REPS, "result", [STATE, errorName]);

const LOCAL_VALUE_KEY = "LocalValue@ESRuntime";
const LOCAL_VALUE_REPS: Rep[] = ["state", "raw", "raw"];
const LAZY_REPS_CACHE: Rep[][] = [
  [],
  ["state"],
  ["state", "n"],
  ["state", "n", "n"],
  ["state", "n", "n", "n"],
  ["state", "n", "n", "n", "n"],
];

const getLazyReps = (count: number): Rep[] =>
  count < LAZY_REPS_CACHE.length
    ? LAZY_REPS_CACHE[count]
    : Array.from({ length: count }, (_item, index): Rep => (index === 0 ? "state" : "n"));

const callLazy2 = (slot: LazyFragmentSlot, arg1: Slot): Slot => {
  const frag = slot.fragment !== undefined ? slot.fragment : resolveLazyFragment(slot);
  if (frag === null) return crossResult(slot.natives.program, slot.key, slot.reps, [STATE, arg1]);
  return frag.run(HELPERS, frag.refs, STATE, arg1);
};

const callLazy3 = (slot: LazyFragmentSlot, arg1: Slot, arg2: Slot): Slot => {
  const frag = slot.fragment !== undefined ? slot.fragment : resolveLazyFragment(slot);
  if (frag === null) {
    return crossResult(slot.natives.program, slot.key, slot.reps, [STATE, arg1, arg2]);
  }
  return frag.run(HELPERS, frag.refs, STATE, arg1, arg2);
};

const callLazy4 = (slot: LazyFragmentSlot, arg1: Slot, arg2: Slot, arg3: Slot): Slot => {
  const frag = slot.fragment !== undefined ? slot.fragment : resolveLazyFragment(slot);
  if (frag === null) {
    return crossResult(slot.natives.program, slot.key, slot.reps, [STATE, arg1, arg2, arg3]);
  }
  return frag.run(HELPERS, frag.refs, STATE, arg1, arg2, arg3);
};

const callLazy5 = (
  slot: LazyFragmentSlot,
  arg1: Slot,
  arg2: Slot,
  arg3: Slot,
  arg4: Slot,
): Slot => {
  const frag = slot.fragment !== undefined ? slot.fragment : resolveLazyFragment(slot);
  if (frag === null) {
    return crossResult(slot.natives.program, slot.key, slot.reps, [STATE, arg1, arg2, arg3, arg4]);
  }
  return frag.run(HELPERS, frag.refs, STATE, arg1, arg2, arg3, arg4);
};

const callLazyN = (slot: LazyFragmentSlot, args: Slot[]): Slot => {
  const frag = slot.fragment !== undefined ? slot.fragment : resolveLazyFragment(slot);
  if (frag === null) return crossResult(slot.natives.program, slot.key, slot.reps, args);
  return frag.run(HELPERS, frag.refs, ...args);
};

const fastSetFrameSlot = (index: Slot, value: Slot): typeof STATE => {
  const heap = registers.nativeHeap;
  const frame = heap.getFrame();
  const slot = getNumber(index) - 1;
  const written = toNative(value);
  if (slot >= 0 && slot < frame.length) frame[slot] = written;
  heap.frameTla = undefined;
  return STATE;
};

const fastRestoreFrame = (result: Slot, saved: Slot): Slot => {
  const heap = registers.nativeHeap;
  if (!(saved instanceof NSavedFrame)) throw new TlaStepEngineFallback("an unsaved frame");
  heap.frame = saved.frame;
  heap.frameTla = saved.frameTla;
  return result;
};

const fastLocalValue = (index: number, program: Program, nameValue: Slot): Slot => {
  const heap = registers.nativeHeap;
  const found = (heap.frame ?? heap.getFrame())[index];
  return found === EMPTY
    ? cross(program, LOCAL_VALUE_KEY, LOCAL_VALUE_REPS, "result", [STATE, index + 1, nameValue])
    : found;
};

const fastPutLocal = (
  index: number,
  value: NativeValue,
  reference: NRef,
  port: (...args: readonly Slot[]) => Slot,
): Slot => {
  const heap = registers.nativeHeap;
  const frame = heap.frame ?? heap.getFrame();
  if (index < frame.length && frame[index] !== EMPTY) {
    frame[index] = value;
    heap.frameTla = undefined;
    return EMPTY;
  }
  return port(STATE, reference, value);
};

const fastPutLocalThen = (
  index: number,
  value: Slot,
  reference: NRef,
  port: (...args: readonly Slot[]) => Slot,
): Slot => {
  if (value === ABRUPT) return ABRUPT;
  const heap = registers.nativeHeap;
  const frame = heap.frame ?? heap.getFrame();
  if (index < frame.length && frame[index] !== EMPTY) {
    frame[index] = toNative(value);
    heap.frameTla = undefined;
    return value;
  }
  return port(reference, value);
};

const fastUpdateLocal = (
  index: number,
  isIncrement: boolean,
  isPostfix: boolean,
  reference: NRef,
  port: (...args: unknown[]) => Slot,
): Slot => {
  const heap = registers.nativeHeap;
  const frame = heap.frame ?? heap.getFrame();
  if (index < frame.length) {
    const old = frame[index];
    if (typeof old === "number") {
      const updated = isIncrement ? old + 1 : old - 1;
      frame[index] = updated;
      heap.frameTla = undefined;
      return isPostfix ? old : updated;
    }
  }
  return port(isIncrement, isPostfix, reference);
};

const applyNumericBinary = (left: number, operator: string, right: number): number => {
  switch (operator) {
    case "+":
      return left + right;
    case "-":
      return left - right;
    case "*":
      return left * right;
    case "/":
      return left / right;
    case "%":
      return left % right;
    case "<<":
      return left << right;
    case ">>":
      return left >> right;
    case ">>>":
      return left >>> right;
    case "&":
      return left & right;
    case "^":
      return left ^ right;
    default:
      return left | right;
  }
};

const fastCompoundLocal = (
  index: number,
  old: NativeValue,
  operator: string,
  right: Slot,
  reference: NRef,
  port: (...args: unknown[]) => Slot,
): Slot => {
  if (right === ABRUPT) return ABRUPT;
  if (typeof old === "number" && typeof right === "number") {
    const updated = applyNumericBinary(old, operator, right);
    const heap = registers.nativeHeap;
    const frame = heap.frame ?? heap.getFrame();
    if (index < frame.length && frame[index] !== EMPTY) {
      frame[index] = updated;
      heap.frameTla = undefined;
      return updated;
    }
  }
  return port(reference, old, operator, right);
};

const fastToBoolean = (value: NativeValue, port: (value: NativeValue) => boolean): boolean =>
  typeof value === "boolean" ? value : port(value);

const fastStrictEq = (
  left: NativeValue,
  right: NativeValue,
  port: (left: NativeValue, right: NativeValue) => boolean,
): boolean => {
  if (
    (typeof left === "number" && typeof right === "number") ||
    (typeof left === "string" && typeof right === "string") ||
    (typeof left === "boolean" && typeof right === "boolean")
  ) {
    return left === right;
  }
  return port(left, right);
};

const fastVoidThen = (value: Slot): Slot => (value === ABRUPT ? ABRUPT : undefined);

const fastNotThen = (value: Slot, port: (operator: string, value: Slot) => Slot): Slot => {
  if (value === ABRUPT) return ABRUPT;
  return typeof value === "boolean" ? !value : port("!", value);
};

const fastUnaryThen = (
  operator: string,
  value: Slot,
  port: (operator: string, value: Slot) => Slot,
): Slot => {
  if (value === ABRUPT) return ABRUPT;
  if (typeof value === "number") {
    if (operator === "-") return -value;
    if (operator === "+") return value;
    return ~value;
  }
  return port(operator, value);
};

const fastUpdateEmptyThen = (value: NativeValue, result: Slot): Slot => {
  if (result !== ABRUPT) return result === EMPTY ? value : result;
  const completion = registers.nativeHeap.completion;
  return completion.value === EMPTY
    ? abrupt(new NCompletion(completion.type, toNative(value), completion.target))
    : ABRUPT;
};

const fastAddThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : typeof left === "number" && typeof right === "number"
      ? left + right
      : port(left, "+", right);

const fastSubThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : typeof left === "number" && typeof right === "number"
      ? left - right
      : port(left, "-", right);

const fastMulThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : typeof left === "number" && typeof right === "number"
      ? left * right
      : port(left, "*", right);

const fastDivThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : typeof left === "number" && typeof right === "number"
      ? left / right
      : port(left, "/", right);

const fastModThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : typeof left === "number" && typeof right === "number"
      ? left % right
      : port(left, "%", right);

const fastShlThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : typeof left === "number" && typeof right === "number"
      ? left << right
      : port(left, "<<", right);

const fastShrThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : typeof left === "number" && typeof right === "number"
      ? left >> right
      : port(left, ">>", right);

const fastUshrThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : typeof left === "number" && typeof right === "number"
      ? left >>> right
      : port(left, ">>>", right);

const fastAndThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : typeof left === "number" && typeof right === "number"
      ? left & right
      : port(left, "&", right);

const fastXorThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : typeof left === "number" && typeof right === "number"
      ? left ^ right
      : port(left, "^", right);

const fastOrThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : typeof left === "number" && typeof right === "number"
      ? left | right
      : port(left, "|", right);

const fastLtThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : (typeof left === "number" && typeof right === "number") ||
        (typeof left === "string" && typeof right === "string")
      ? left < right
      : port(left, "<", right);

const fastGtThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : (typeof left === "number" && typeof right === "number") ||
        (typeof left === "string" && typeof right === "string")
      ? left > right
      : port(left, ">", right);

const fastLeThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : (typeof left === "number" && typeof right === "number") ||
        (typeof left === "string" && typeof right === "string")
      ? left <= right
      : port(left, "<=", right);

const fastGeThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : (typeof left === "number" && typeof right === "number") ||
        (typeof left === "string" && typeof right === "string")
      ? left >= right
      : port(left, ">=", right);

const fastStrictEqThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : (typeof left === "number" && typeof right === "number") ||
        (typeof left === "string" && typeof right === "string") ||
        (typeof left === "boolean" && typeof right === "boolean")
      ? left === right
      : port(left, "===", right);

const fastStrictNeThen = (
  left: NativeValue,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot =>
  right === ABRUPT
    ? ABRUPT
    : (typeof left === "number" && typeof right === "number") ||
        (typeof left === "string" && typeof right === "string") ||
        (typeof left === "boolean" && typeof right === "boolean")
      ? left !== right
      : port(left, "!==", right);

const fastNegThen = (value: Slot, port: (operator: string, value: Slot) => Slot): Slot =>
  value === ABRUPT ? ABRUPT : typeof value === "number" ? -value : port("-", value);

const fastPosThen = (value: Slot, port: (operator: string, value: Slot) => Slot): Slot =>
  value === ABRUPT ? ABRUPT : typeof value === "number" ? value : port("+", value);

const fastBitNotThen = (value: Slot, port: (operator: string, value: Slot) => Slot): Slot =>
  value === ABRUPT ? ABRUPT : typeof value === "number" ? ~value : port("~", value);

const fastCreatePerIteration = (
  ctx: NativeValue,
  lets: Value,
  port: (state: typeof STATE, ctx: NativeValue, lets: Value) => Slot,
): Slot =>
  typeof lets === "object" && lets.kind === "Function" && lets.range.length === 0
    ? ctx
    : port(STATE, ctx, lets);

const isAbruptIterContinuing = (comp: Slot, labels: Slot): boolean =>
  loopContinues(toCompletion(comp), toValue(labels));

const fastBinaryThen = (
  left: NativeValue,
  operator: string,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot => {
  if (right === ABRUPT) return ABRUPT;
  if (typeof left === "number" && typeof right === "number") {
    return applyNumericBinary(left, operator, right);
  }
  return port(left, operator, right);
};

const fastRelThen = (
  left: NativeValue,
  operator: string,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot => {
  if (right === ABRUPT) return ABRUPT;
  if (
    (typeof left === "number" && typeof right === "number") ||
    (typeof left === "string" && typeof right === "string")
  ) {
    if (operator === "<") return left < right;
    if (operator === ">") return left > right;
    if (operator === "<=") return left <= right;
    return left >= right;
  }
  return port(left, operator, right);
};

const fastEqThen = (
  left: NativeValue,
  operator: string,
  right: Slot,
  port: (left: NativeValue, operator: string, right: Slot) => Slot,
): Slot => {
  if (right === ABRUPT) return ABRUPT;
  if (
    (typeof left === "number" && typeof right === "number") ||
    (typeof left === "string" && typeof right === "string") ||
    (typeof left === "boolean" && typeof right === "boolean")
  ) {
    return operator === "===" ? left === right : left !== right;
  }
  return port(left, operator, right);
};

const fastResultThen = (value: NativeValue, result: Slot): Slot =>
  result === ABRUPT ? ABRUPT : value;

const fastGetValueThen = (value: Slot, port: (state: typeof STATE, ref: NRef) => Slot): Slot => {
  if (value === ABRUPT) return ABRUPT;
  return value instanceof NRef ? port(STATE, value) : value;
};

const fastForIncrementThen = (context: NativeValue, value: NativeValue, result: Slot): Slot => {
  if (result === ABRUPT) return ABRUPT;
  const heap = registers.nativeHeap;
  const completion = heap.iterateCompletion;
  completion.value = value;
  completion.target = registers.constants.empty;
  completion.ctx = context;
  heap.completion = completion;
  return ABRUPT;
};

const compileLazyFragmentCall = (
  unit: Unit,
  scope: Map<string, Local>,
  args: Expression[],
  key: string,
): Code => {
  const reps = getLazyReps(args.length);
  const values = args.map((argument, index) =>
    convert(unit, compileExpression(unit, scope, argument), reps[index]),
  );
  nextVersion(unit);
  unit.isCrossing = true;
  const slot: LazyFragmentSlot = { fragment: undefined, natives: unit.natives, key, reps };
  const slotRef = addReference(unit, slot);
  if (values.length === 2) {
    return {
      rep: "result",
      js: withState(values[0], `H.l2(${slotRef},${values[1]})`),
    };
  }
  if (values.length === 3) {
    return {
      rep: "result",
      js: withState(values[0], `H.l3(${slotRef},${values[1]},${values[2]})`),
    };
  }
  if (values.length === 4) {
    return {
      rep: "result",
      js: withState(values[0], `H.l4(${slotRef},${values[1]},${values[2]},${values[3]})`),
    };
  }
  if (values.length === 5) {
    return {
      rep: "result",
      js: withState(
        values[0],
        `H.l5(${slotRef},${values[1]},${values[2]},${values[3]},${values[4]})`,
      ),
    };
  }
  return {
    rep: "result",
    js: `H.lN(${slotRef},[${values.join(",")}])`,
  };
};

const compileFragmentCall = (
  unit: Unit,
  scope: Map<string, Local>,
  args: Expression[],
  fragment: Fragment,
): Code => {
  const values = args.map((argument, index) =>
    convert(unit, compileExpression(unit, scope, argument), index === 0 ? "state" : "n"),
  );
  if (
    fragment.rep === "state" ||
    fragment.rep === "result" ||
    fragment.rep === "record" ||
    fragment.rep === "iterated"
  ) {
    nextVersion(unit);
  }
  unit.isCrossing ||= fragment.isCrossing;
  const callee = addReference(unit, fragment);
  if (values.length === 0) {
    return { rep: fragment.rep, js: `${callee}.run(H,${callee}.refs)` };
  }
  const rest = values.length > 1 ? `,${values.slice(1).join(",")}` : "";
  return {
    rep: fragment.rep,
    js: withState(values[0], `${callee}.run(H,${callee}.refs,H.S${rest})`),
  };
};

const compileCrossing = (
  unit: Unit,
  scope: Map<string, Local>,
  expression: Expression & { kind: "Apply" },
): Code => {
  const key = expression.operator;
  const codes = expression.args.map((argument) => compileExpression(unit, scope, argument));
  const reps = codes.map((code): Rep => (code.rep === "units" ? "raw" : code.rep));
  if (reps.includes("record")) throw new TlaStepEngineFallback(`a record passed to ${key}`);
  const kind = inferKind(
    unit.natives.program,
    key,
    reps.map((rep) => KIND_OF[rep]),
  );
  if (kind === undefined) throw new TlaStepEngineFallback(`${key} of an unknown kind`);
  const result = REP_OF[kind];
  const program = addReference(unit, unit.natives.program);
  const repsJs = addReference(unit, reps);
  const values = `[${codes.map((code) => codeJs(unit, code)).join(", ")}]`;
  if (result !== "n") nextVersion(unit);
  const isPure = !reps.includes("state") && !reps.includes("result") && result === "n";
  unit.isCrossing ||= !isPure;
  if (isPure) addCount(counts.pureCrossingSites, key);
  return isPure
    ? { rep: "raw", js: `H.callPure(${program}, ${JSON.stringify(key)}, ${repsJs}, ${values})` }
    : {
        rep: result,
        js: `H.cross(${program}, ${JSON.stringify(key)}, ${repsJs}, ${JSON.stringify(result)}, ${values})`,
      };
};

const fastStmtResultVal = (value: Slot, result: Slot, comp: Slot): Slot => {
  if (value === ABRUPT) {
    const completion = registers.nativeHeap.completion;
    return completion.value === EMPTY
      ? abrupt(new NCompletion(completion.type, toNative(readVal(result, comp)), completion.target))
      : ABRUPT;
  }
  return value === EMPTY ? readVal(result, comp) : value;
};

const fastStmtResult = (value: Slot, last: NativeValue): Slot => {
  if (value === ABRUPT) {
    const completion = registers.nativeHeap.completion;
    return completion.value === EMPTY
      ? abrupt(new NCompletion(completion.type, toNative(last), completion.target))
      : ABRUPT;
  }
  return value === EMPTY ? last : value;
};

const fastStmtResultLazy = (value: Slot, getLast: () => Slot): Slot => {
  if (value === ABRUPT) {
    const completion = registers.nativeHeap.completion;
    return completion.value === EMPTY
      ? abrupt(new NCompletion(completion.type, toNative(getLast()), completion.target))
      : ABRUPT;
  }
  return value === EMPTY ? getLast() : value;
};

const fastNextIterVal = (result: Slot, comp: Slot, fallback: NativeValue): Slot => {
  const found = readVal(result, comp);
  return found === EMPTY ? fallback : found;
};

const fastNextIterValLazy = (result: Slot, comp: Slot, getFallback: () => Slot): Slot => {
  const found = readVal(result, comp);
  return found === EMPTY ? getFallback() : found;
};

const fastNextIter = (completion: NCompletion, fallback: NativeValue): Slot => {
  const found = completion.value;
  return found === EMPTY ? fallback : found;
};

const fastNextIterLazy = (completion: NCompletion, getFallback: () => Slot): Slot => {
  const found = completion.value;
  return found === EMPTY ? getFallback() : found;
};

const fastUpdateEmptyCompletion = (found: NCompletion, value: Slot): NCompletion =>
  found.value !== EMPTY ? found : new NCompletion(found.type, toNative(value), found.target);

const isIterContinuing = (result: Slot, comp: Slot, labels: Slot): boolean =>
  result !== ABRUPT || loopContinues(toCompletion(comp), toValue(labels));

const finishIterEnd = (comp: Slot, value: Slot): typeof ABRUPT => {
  const completion = toCompletion(comp);
  return abrupt(
    completion.value === EMPTY
      ? new NCompletion(completion.type, toNative(value), completion.target)
      : completion,
  );
};

const fastExceptCtx = (
  base: Slot,
  lex: Slot | undefined,
  varEnv: Slot | undefined,
  priv: Slot | undefined,
): NCtx => {
  if (!(base instanceof NCtx)) throw new TlaStepEngineFallback("an EXCEPT of another record");
  return new NCtx(
    lex === undefined ? base.lex : getNumber(lex),
    varEnv === undefined ? base.var : getNumber(varEnv),
    priv === undefined ? base.priv : toValue(priv),
    base.func,
    base.gen,
  );
};

const getHeapCompletion = () => registers.nativeHeap.completion;

const HELPERS = {
  ABRUPT,
  STATE,
  EMPTY,
  A: ABRUPT,
  S: STATE,
  E: EMPTY,
  hc: getHeapCompletion,
  ft: fromTla,
  tv: toValue,
  tn: toNative,
  tr: toRaw,
  rr: readResult,
  rv: readVal,
  rf: fastRestoreFrame,
  lv: fastLocalValue,
  pl: fastPutLocal,
  pt: fastPutLocalThen,
  sr: fastStmtResult,
  sv: fastStmtResultVal,
  sl: fastStmtResultLazy,
  tb: fastToBoolean,
  se: fastStrictEq,
  vt: fastVoidThen,
  nt: fastNotThen,
  ut: fastUnaryThen,
  ue: fastUpdateEmptyThen,
  bn: fastBinaryThen,
  b0: fastAddThen,
  b1: fastSubThen,
  b2: fastMulThen,
  b3: fastDivThen,
  b4: fastModThen,
  b5: fastShlThen,
  b6: fastShrThen,
  b7: fastUshrThen,
  b8: fastAndThen,
  b9: fastXorThen,
  ba: fastOrThen,
  rl: fastRelThen,
  rLt: fastLtThen,
  rGt: fastGtThen,
  rLe: fastLeThen,
  rGe: fastGeThen,
  eq: fastEqThen,
  eEq: fastStrictEqThen,
  eNe: fastStrictNeThen,
  u0: fastNegThen,
  u1: fastPosThen,
  u2: fastBitNotThen,
  ic: isAbruptIterContinuing,
  cpi: fastCreatePerIteration,
  rt: fastResultThen,
  gv: fastGetValueThen,
  l2: callLazy2,
  l3: callLazy3,
  l4: callLazy4,
  l5: callLazy5,
  lN: callLazyN,
  gi: getIntrinsic,
  gf: getRecordField,
  r1: readFieldRaw,
  r0: readFieldNative,
  ga: getArgument,
  sf: setFrame,
  ab: abrupt,
  bo: toBoolean,
  gt: getType,
  te: throwError,
  rc: getResultCompletion,
  uc: fastUpdateEmptyCompletion,
  add: fastTlaAdd,
  registers,
  NCompletion,
  NCtx,
  NRecord,
  NRef,
  NSavedFrame,
  TlaStepEngineFallback,
  evaluatePure,
  isHeapEqual,
  adoptResult,
  toNative,
  toValue,
  toObject,
  toCompletion,
  fromTla,
  numberFromTla,
  toRaw,
  unitsToNames,
  unitsToString,
  getString,
  getNumber,
  getType,
  getField,
  getFieldOf,
  createField,
  FIELDS,
  applyFunction,
  createRecord,
  updateFunction,
  abrupt,
  isElementOf,
  createRegExp,
  tryFinallyThen,
  getResultCompletion,
  loopContinues,
  cross,
  crossResult,
  resolveLazyFragment,
  readResult,
  readVal,
  getVal,
  isSame,
  toBoolean,
  getRawEquand,
  unwrapRaw,
  getRecordField,
  fromIteratedCompletion,
  getIteratedResult,
  getIteratedVal,
  readField,
  getArgument,
  setFrame,
  callPure,
  getSequenceLength,
  getSequenceHead,
  getSequenceTail,
  concatSequences,
  callLazy2,
  callLazy3,
  callLazyN,
  fastSetFrameSlot,
  fastRestoreFrame,
  fastLocalValue,
  throwError,
  fastPutLocal,
  fastPutLocalThen,
  fastUpdateLocal,
  fastCompoundLocal,
  fastToBoolean,
  fastStrictEq,
  fastVoidThen,
  fastNotThen,
  fastUnaryThen,
  fastUpdateEmptyThen,
  fastBinaryThen,
  fastRelThen,
  fastEqThen,
  fastResultThen,
  fastGetValueThen,
  fastForIncrementThen,
  fastStmtResultVal,
  fastStmtResult,
  fastStmtResultLazy,
  fastNextIterVal,
  fastNextIterValLazy,
  fastNextIter,
  fastNextIterLazy,
  fastUpdateEmptyCompletion,
  isIterContinuing,
  finishIterEnd,
  fastExceptCtx,
};

const INLINE_BINARY_OPS = new Set(["+", "-", "*", "/", "%", "<<", ">>", ">>>", "&", "^", "|"]);

const BINARY_HELPER_BY_OP = new Map<string, string>([
  ["+", "H.b0"],
  ["-", "H.b1"],
  ["*", "H.b2"],
  ["/", "H.b3"],
  ["%", "H.b4"],
  ["<<", "H.b5"],
  [">>", "H.b6"],
  [">>>", "H.b7"],
  ["&", "H.b8"],
  ["^", "H.b9"],
  ["|", "H.ba"],
]);

const INLINE_RELATIONAL_OPS = new Set(["<", ">", "<=", ">="]);

const REL_HELPER_BY_OP = new Map<string, string>([
  ["<", "H.rLt"],
  [">", "H.rGt"],
  ["<=", "H.rLe"],
  [">=", "H.rGe"],
]);

const UNARY_HELPER_BY_OP = new Map<string, string>([
  ["-", "H.u0"],
  ["+", "H.u1"],
  ["~", "H.u2"],
]);

const FIELDS_BY_NAME: ReadonlyMap<string, Field> = new Map(Object.entries(FIELDS));

const SC_REP_N = 1;
const SC_REP_RAW = 2;
const SC_REP_UNITS = 3;
const SC_REP_NAMES = 4;
const SC_REP_STATE = 5;
const SC_REP_RESULT = 6;
const SC_REP_RECORD = 7;
const SC_REP_ITERATED = 8;
const SC_REP_CONST = 9;

const scRepToCode = (rep: Rep): number => {
  switch (rep) {
    case "n":
      return SC_REP_N;
    case "raw":
      return SC_REP_RAW;
    case "units":
      return SC_REP_UNITS;
    case "names":
      return SC_REP_NAMES;
    case "state":
      return SC_REP_STATE;
    case "result":
      return SC_REP_RESULT;
    case "record":
      return SC_REP_RECORD;
    default:
      return SC_REP_ITERATED;
  }
};

const SC_CODE_TO_REP: readonly Rep[] = [
  "n",
  "n",
  "raw",
  "units",
  "names",
  "state",
  "result",
  "record",
  "iterated",
];

const SC_OP_IS_ABRUPT = 31;
const SC_OP_IS_SUSPENDED = 32;
const SC_OP_COMPLETION = 33;
const SC_OP_NORMAL_COMPLETION = 34;
const SC_OP_UPDATE_EMPTY = 35;
const SC_OP_ITERATION_END = 36;
const SC_OP_O = 37;
const SC_OP_E = 38;
const SC_OP_EQ = 39;
const SC_OP_NEQ = 40;
const SC_OP_NOT = 41;
const SC_OP_IN = 42;
const SC_OP_ASSERT = 43;
const SC_OP_ADD = 44;
const SC_OP_PORT = 100;
const SC_OP_PROG = 101;
const SC_OP_SEQ = 102;
const SC_OP_CROSS = 103;

const SC_EXTRA_OPS = new Map<string, number>([
  ["IsAbrupt@ESRuntime", SC_OP_IS_ABRUPT],
  ["IsSuspended@ESRuntime", SC_OP_IS_SUSPENDED],
  ["Completion@ESRuntime", SC_OP_COMPLETION],
  ["NormalCompletion@ESRuntime", SC_OP_NORMAL_COMPLETION],
  ["UpdateEmpty@ESRuntime", SC_OP_UPDATE_EMPTY],
  ["IterationEnd@ESRuntime", SC_OP_ITERATION_END],
  ["O@ESRuntime", SC_OP_O],
  ["E@ESRuntime", SC_OP_E],
  ["=", SC_OP_EQ],
  ["#", SC_OP_NEQ],
  ["~", SC_OP_NOT],
  ["\\in", SC_OP_IN],
  ["Assert", SC_OP_ASSERT],
  ["+", SC_OP_ADD],
]);

interface StoredCompilerState {
  readonly natives: NativePorts;
  readonly stored: LazyStoredCode;
  readonly code: StoredCodeView;
  readonly accepted: NonNullable<LazyStoredCode["accepted"]>;
  readonly resolvedKeys: (string | undefined)[];
  readonly portsByKey: Map<string, Port>;
  readonly defIndexByTextId: Int32Array;
  readonly opKind: Uint8Array;
  readonly portsById: Map<number, Port>;
  readonly defsById: Map<number, Definition & { kind: "Operator" }>;
  readonly seqById: Map<number, string>;
  readonly fieldsById: Map<number, Field>;
  readonly globalsById: Map<number, Value>;
  readonly unitsById: Map<number, Value>;
  readonly localEpoch: Int32Array;
  readonly localSlot: Int32Array;
  readonly localRep: Uint8Array;
  readonly localVersion: Int32Array;
  readonly localFlags: Uint8Array;
  readonly localRefNode: Int32Array;
  readonly localConst: unknown[];
  readonly portPutValue: Port | undefined;
  readonly portPutValueThen: Port | undefined;
  readonly portUpdateValueThen: Port | undefined;
  readonly portCompoundThen: Port | undefined;
  readonly portToBooleanValue: Port | undefined;
  readonly portIsStrictlyEqual: Port | undefined;
  readonly portUnaryThen: Port | undefined;
  readonly portBinaryRightThen: Port | undefined;
  readonly portRelationalRightThen: Port | undefined;
  readonly portEqualityRightThen: Port | undefined;
  readonly portGetValue: Port | undefined;
  readonly portCreatePerIteration: Port | undefined;
  undoIds: Int32Array;
  undoPrevEpoch: Int32Array;
  undoPrevSlot: Int32Array;
  undoPrevRep: Uint8Array;
  undoPrevVersion: Int32Array;
  undoPrevFlags: Uint8Array;
  undoPrevRefNode: Int32Array;
  undoPrevConst: unknown[];
  undoDepth: number;
  currentEpoch: number;
  nextEpoch: number;
}

const getStoredCompiler = (
  natives: NativePorts,
  stored: LazyStoredCode,
  accepted: NonNullable<LazyStoredCode["accepted"]>,
): StoredCompilerState => {
  const existing = natives.storedCompiler;
  if (existing !== undefined && existing.stored === stored) return existing;
  const textCount = stored.code.texts.length;
  let resolvedKeys = stored.resolvedKeys;
  if (resolvedKeys === undefined) {
    // eslint-disable-next-line unicorn/no-new-array
    resolvedKeys = new Array<string | undefined>(textCount);
    stored.resolvedKeys = resolvedKeys;
  }
  const initialUndo = 256;
  const portsByKey = getPortsByKey(natives);
  const defIndexByTextId = new Int32Array(textCount);
  defIndexByTextId.fill(-1);
  const environment = natives.program.context.environment;
  const excludedOwn = new Set<string>();
  const addProgramSuffix = (key: string) => {
    if (key.endsWith("@ProgramCode")) excludedOwn.add(key.slice(0, -12));
  };
  for (const key of portsByKey.keys()) addProgramSuffix(key);
  for (const key of environment.replacedDefinitions.keys()) addProgramSuffix(key);
  for (const key of environment.constants.keys()) addProgramSuffix(key);
  const defNodes = stored.definitionNodes;
  const codeNames = stored.code.names;
  if (excludedOwn.size === 0) {
    for (let i = 0; i < defNodes.length; i++) {
      const textId = codeNames[defNodes[i]];
      if (defIndexByTextId[textId] === -1) defIndexByTextId[textId] = i;
    }
  } else {
    const codeTexts = stored.code.texts;
    for (let i = 0; i < defNodes.length; i++) {
      const textId = codeNames[defNodes[i]];
      if (defIndexByTextId[textId] === -1 && !excludedOwn.has(codeTexts[textId])) {
        defIndexByTextId[textId] = i;
      }
    }
  }
  const state: StoredCompilerState = {
    natives,
    stored,
    code: stored.code,
    accepted,
    resolvedKeys,
    portsByKey,
    defIndexByTextId,
    opKind: new Uint8Array(textCount),
    portsById: new Map(),
    defsById: new Map(),
    seqById: new Map(),
    fieldsById: new Map(),
    globalsById: new Map(),
    unitsById: new Map(),
    localEpoch: new Int32Array(textCount),
    localSlot: new Int32Array(textCount),
    localRep: new Uint8Array(textCount),
    localVersion: new Int32Array(textCount),
    localFlags: new Uint8Array(textCount),
    localRefNode: new Int32Array(textCount).fill(-1),
    // eslint-disable-next-line unicorn/no-new-array
    localConst: new Array<unknown>(textCount),
    portPutValue: natives.ports.get("PutValue"),
    portPutValueThen: natives.ports.get("PutValueThen"),
    portUpdateValueThen: natives.ports.get("UpdateValueThen"),
    portCompoundThen: natives.ports.get("CompoundThen"),
    portToBooleanValue: natives.ports.get("ToBooleanValue"),
    portIsStrictlyEqual: natives.ports.get("IsStrictlyEqual"),
    portUnaryThen: natives.ports.get("UnaryThen"),
    portBinaryRightThen: natives.ports.get("BinaryRightThen"),
    portRelationalRightThen: natives.ports.get("RelationalRightThen"),
    portEqualityRightThen: natives.ports.get("EqualityRightThen"),
    portGetValue: natives.ports.get("GetValue"),
    portCreatePerIteration: natives.ports.get("CreatePerIterationEnvironment"),
    undoIds: new Int32Array(initialUndo),
    undoPrevEpoch: new Int32Array(initialUndo),
    undoPrevSlot: new Int32Array(initialUndo),
    undoPrevRep: new Uint8Array(initialUndo),
    undoPrevVersion: new Int32Array(initialUndo),
    undoPrevFlags: new Uint8Array(initialUndo),
    undoPrevRefNode: new Int32Array(initialUndo),
    // eslint-disable-next-line unicorn/no-new-array
    undoPrevConst: new Array<unknown>(initialUndo),
    undoDepth: 0,
    currentEpoch: 0,
    nextEpoch: 0,
  };
  natives.storedCompiler = state;
  return state;
};

const resolveStoredKey = (sc: StoredCompilerState, textId: number): string => {
  let resolved = sc.resolvedKeys[textId];
  if (resolved !== undefined) return resolved;
  const rawName = sc.code.texts[textId];
  const accepted = sc.accepted;
  const isOwn =
    accepted.ownTextIds !== undefined
      ? accepted.ownTextIds[textId] === 1 ||
        (accepted.extraOwn !== undefined &&
          accepted.extraOwn.size > 0 &&
          accepted.extraOwn.has(rawName))
      : accepted.own.has(rawName);
  resolved = isOwn ? accepted.getKey(rawName) : (accepted.imported.get(rawName)?.key ?? rawName);
  sc.resolvedKeys[textId] = resolved;
  return resolved;
};

const resolveStoredOp = (sc: StoredCompilerState, textId: number): number => {
  const existing = sc.opKind[textId];
  if (existing !== 0) return existing;
  const defIdx = sc.defIndexByTextId[textId];
  if (defIdx >= 0) {
    sc.defsById.set(textId, sc.stored.definitions[defIdx]);
    sc.opKind[textId] = SC_OP_PROG;
    return SC_OP_PROG;
  }
  const accepted = sc.accepted;
  if (accepted.ownTextIds !== undefined && accepted.ownTextIds[textId] === 1) {
    const key = resolveStoredKey(sc, textId);
    const port = sc.portsByKey.get(key);
    if (port !== undefined) {
      sc.portsById.set(textId, port);
      sc.opKind[textId] = SC_OP_PORT;
      return SC_OP_PORT;
    }
    const def = getTlaDefinition(sc.natives.program, key);
    if (def?.kind === "Operator") {
      sc.defsById.set(textId, def);
      sc.opKind[textId] = SC_OP_PROG;
      return SC_OP_PROG;
    }
    sc.opKind[textId] = SC_OP_CROSS;
    return SC_OP_CROSS;
  }
  const key = resolveStoredKey(sc, textId);
  const esOp = ES_RUNTIME_OP_IDS.get(key);
  if (esOp !== undefined) {
    sc.opKind[textId] = esOp;
    return esOp;
  }
  const extraOp = SC_EXTRA_OPS.get(key);
  if (extraOp !== undefined) {
    sc.opKind[textId] = extraOp;
    return extraOp;
  }
  const port = sc.portsByKey.get(key);
  if (port !== undefined) {
    sc.portsById.set(textId, port);
    sc.opKind[textId] = SC_OP_PORT;
    return SC_OP_PORT;
  }
  if (key.charCodeAt(key.length - 1) === 101 && key.endsWith("@ProgramCode")) {
    const def = getTlaDefinition(sc.natives.program, key);
    if (def?.kind === "Operator") {
      sc.defsById.set(textId, def);
      sc.opKind[textId] = SC_OP_PROG;
      return SC_OP_PROG;
    }
  } else {
    const seq = SEQUENCE_OPERATORS.get(key);
    if (seq !== undefined && getTlaDefinition(sc.natives.program, key) === undefined) {
      sc.seqById.set(textId, seq);
      sc.opKind[textId] = SC_OP_SEQ;
      return SC_OP_SEQ;
    }
  }
  sc.opKind[textId] = SC_OP_CROSS;
  return SC_OP_CROSS;
};

const getStoredField = (sc: StoredCompilerState, textId: number): Field => {
  let field = sc.fieldsById.get(textId);
  if (field === undefined) {
    const name = sc.code.texts[textId];
    field = FIELDS_BY_NAME.get(name) ?? createField(name);
    sc.fieldsById.set(textId, field);
  }
  return field;
};

const getStoredUnits = (sc: StoredCompilerState, textId: number): Value => {
  let units = sc.unitsById.get(textId);
  if (units === undefined) {
    units = stringToUnits(sc.code.texts[textId]);
    sc.unitsById.set(textId, units);
  }
  return units;
};

const getStoredGlobal = (sc: StoredCompilerState, textId: number): Value => {
  const existing = sc.globalsById.get(textId);
  if (existing !== undefined || sc.globalsById.has(textId)) return existing!;
  const defIdx = sc.defIndexByTextId[textId];
  if (defIdx >= 0) {
    const def = sc.stored.definitions[defIdx];
    const value = getOperatorGlobalValue(sc.natives.program, def, () =>
      resolveStoredKey(sc, textId),
    );
    sc.globalsById.set(textId, value);
    return value;
  }
  const key = resolveStoredKey(sc, textId);
  const value = getGlobalValue(sc.natives.program, {
    kind: "Identifier",
    name: key,
    location: EMPTY_LOCATION,
  });
  sc.globalsById.set(textId, value);
  return value;
};

const pushStoredLocal = (
  sc: StoredCompilerState,
  textId: number,
  slot: number,
  rep: number,
  version: number,
  flags: number,
  refNode = -1,
  constValue: unknown = undefined,
) => {
  const depth = sc.undoDepth;
  if (depth === sc.undoIds.length) {
    const cap = depth * 2;
    const growI = (src: Int32Array) => {
      const next = new Int32Array(cap);
      next.set(src);
      return next;
    };
    const growU = (src: Uint8Array) => {
      const next = new Uint8Array(cap);
      next.set(src);
      return next;
    };
    sc.undoIds = growI(sc.undoIds);
    sc.undoPrevEpoch = growI(sc.undoPrevEpoch);
    sc.undoPrevSlot = growI(sc.undoPrevSlot);
    sc.undoPrevRep = growU(sc.undoPrevRep);
    sc.undoPrevVersion = growI(sc.undoPrevVersion);
    sc.undoPrevFlags = growU(sc.undoPrevFlags);
    sc.undoPrevRefNode = growI(sc.undoPrevRefNode);
    sc.undoPrevConst.length = cap;
  }
  sc.undoIds[depth] = textId;
  sc.undoPrevEpoch[depth] = sc.localEpoch[textId];
  sc.undoPrevSlot[depth] = sc.localSlot[textId];
  sc.undoPrevRep[depth] = sc.localRep[textId];
  sc.undoPrevVersion[depth] = sc.localVersion[textId];
  sc.undoPrevFlags[depth] = sc.localFlags[textId];
  sc.undoPrevRefNode[depth] = sc.localRefNode[textId];
  sc.undoPrevConst[depth] = sc.localConst[textId];
  sc.undoDepth = depth + 1;
  sc.localEpoch[textId] = sc.currentEpoch;
  sc.localSlot[textId] = slot;
  sc.localRep[textId] = rep;
  sc.localVersion[textId] = version;
  sc.localFlags[textId] = flags;
  sc.localRefNode[textId] = refNode;
  sc.localConst[textId] = constValue;
};

const unwindStoredLocals = (sc: StoredCompilerState, targetDepth: number) => {
  const undoIds = sc.undoIds;
  const undoPrevEpoch = sc.undoPrevEpoch;
  const undoPrevSlot = sc.undoPrevSlot;
  const undoPrevRep = sc.undoPrevRep;
  const undoPrevVersion = sc.undoPrevVersion;
  const undoPrevFlags = sc.undoPrevFlags;
  const undoPrevRefNode = sc.undoPrevRefNode;
  const undoPrevConst = sc.undoPrevConst;
  const localEpoch = sc.localEpoch;
  const localSlot = sc.localSlot;
  const localRep = sc.localRep;
  const localVersion = sc.localVersion;
  const localFlags = sc.localFlags;
  const localRefNode = sc.localRefNode;
  const localConst = sc.localConst;
  for (let i = sc.undoDepth - 1; i >= targetDepth; i--) {
    const id = undoIds[i];
    localEpoch[id] = undoPrevEpoch[i];
    localSlot[id] = undoPrevSlot[i];
    localRep[id] = undoPrevRep[i];
    localVersion[id] = undoPrevVersion[i];
    localFlags[id] = undoPrevFlags[i];
    localRefNode[id] = undoPrevRefNode[i];
    localConst[id] = undoPrevConst[i];
    undoPrevConst[i] = undefined;
  }
  sc.undoDepth = targetDepth;
};

const tryCompileStoredOkLocalRef = (
  sc: StoredCompilerState,
  unit: Unit,
  node: number,
): { refNode: number; reference: NRef } | undefined => {
  const code = sc.code;
  if (
    code.kinds[node] !== CODE_KINDS.Apply ||
    code.counts[node] !== 2 ||
    resolveStoredOp(sc, code.names[node]) !== ES_OP_OK
  ) {
    return undefined;
  }
  const okFirst = code.firsts[node];
  const stateArg = code.operands[okFirst];
  const refNode = code.operands[okFirst + 1];
  if (
    code.kinds[refNode] !== CODE_KINDS.Apply ||
    code.counts[refNode] !== 4 ||
    resolveStoredOp(sc, code.names[refNode]) !== ES_OP_LOCAL_REFERENCE
  ) {
    return undefined;
  }
  if (isStoredLocal(sc, stateArg)) {
    const sId = code.names[stateArg];
    const sRep = sc.localRep[sId];
    if (sRep !== SC_REP_STATE || sc.localVersion[sId] !== unit.version) return undefined;
  } else if (
    code.kinds[stateArg] === CODE_KINDS.FieldAccess &&
    code.texts[code.names[stateArg]] === "s"
  ) {
    const inner = code.operands[code.firsts[stateArg]];
    if (!isStoredLocal(sc, inner)) return undefined;
    const sId = code.names[inner];
    const sRep = sc.localRep[sId];
    if (
      (sRep !== SC_REP_RESULT && sRep !== SC_REP_ITERATED && sRep !== SC_REP_RECORD) ||
      ((sRep === SC_REP_RESULT || sRep === SC_REP_ITERATED) &&
        sc.localVersion[sId] !== unit.version)
    ) {
      return undefined;
    }
  } else {
    return undefined;
  }
  const rFirst = code.firsts[refNode];
  const a0 = code.operands[rFirst];
  const a1 = code.operands[rFirst + 1];
  const a2 = code.operands[rFirst + 2];
  const a3 = code.operands[rFirst + 3];
  if (
    isStoredLocal(sc, a0) ||
    isStoredLocal(sc, a1) ||
    isStoredLocal(sc, a2) ||
    isStoredLocal(sc, a3)
  ) {
    return undefined;
  }
  const savedRefs = unit.references.length;
  const v0 = compileStoredExpression(sc, unit, a0).constant;
  const v1 = compileStoredExpression(sc, unit, a1).constant;
  const v2 = compileStoredExpression(sc, unit, a2).constant;
  const v3 = compileStoredExpression(sc, unit, a3).constant;
  rollbackRefs(unit, savedRefs);
  if (v0 === undefined || v1 === undefined || v2 === undefined || v3 === undefined) {
    return undefined;
  }
  return {
    refNode,
    reference: new NRef(
      new NLocalBase(getNumber(v0), v1 === true),
      unitsToString(v2),
      v3 === true,
      EMPTY,
    ),
  };
};

const getStoredLocalRefNode = (sc: StoredCompilerState, node: number): number => {
  const code = sc.code;
  if (code.kinds[node] !== CODE_KINDS.Apply) return -1;
  const op = resolveStoredOp(sc, code.names[node]);
  if (op === ES_OP_LOCAL_REFERENCE && code.counts[node] === 4) return node;
  if (op === ES_OP_OK && code.counts[node] === 2) {
    const refNode = code.operands[code.firsts[node] + 1];
    if (
      code.kinds[refNode] === CODE_KINDS.Apply &&
      code.counts[refNode] === 4 &&
      resolveStoredOp(sc, code.names[refNode]) === ES_OP_LOCAL_REFERENCE
    ) {
      return refNode;
    }
  }
  return -1;
};

const isStoredKnownLocalRef = (sc: StoredCompilerState, node: number): boolean => {
  const code = sc.code;
  if (code.kinds[node] === CODE_KINDS.Apply && code.counts[node] === 1) {
    if (resolveStoredOp(sc, code.names[node]) === ES_OP_VAL) {
      const arg = code.operands[code.firsts[node]];
      if (isStoredLocal(sc, arg)) {
        const id = code.names[arg];
        return (
          sc.localRep[id] === SC_REP_RESULT &&
          (sc.localFlags[id] & 2) !== 0 &&
          sc.localRefNode[id] >= 0
        );
      }
    }
  } else if (isStoredLocal(sc, node)) {
    const id = code.names[node];
    return sc.localRep[id] === SC_REP_N && sc.localRefNode[id] >= 0;
  }
  return false;
};

const isStoredLocal = (sc: StoredCompilerState, node: number): boolean =>
  sc.code.kinds[node] === CODE_KINDS.Identifier &&
  sc.localEpoch[sc.code.names[node]] === sc.currentEpoch;

const compileStoredLocal = (
  sc: StoredCompilerState,
  unit: Unit,
  textId: number,
  isValueOnly = false,
): Code => {
  const slot = sc.localSlot[textId];
  const repCode = sc.localRep[textId];
  const version = sc.localVersion[textId];
  const flags = sc.localFlags[textId];
  if (repCode === SC_REP_CONST) {
    return raw(unit, sc.localConst[textId] as Value);
  }
  if (repCode === SC_REP_STATE) {
    if (version !== unit.version) throw new TlaStepEngineFallback("a stale state");
    return { rep: "state", js: "H.S" };
  }
  if (repCode === SC_REP_RESULT) {
    if (version !== unit.version && !isValueOnly) {
      throw new TlaStepEngineFallback("a stale result");
    }
    if ((flags & 4) !== 0) {
      return { rep: "result", js: addReference(unit, sc.localConst[textId]), isNormal: true };
    }
    return {
      rep: "result",
      js:
        (flags & 2) !== 0
          ? getLocalSlotJs(slot)
          : `H.rr(${getLocalSlotJs(slot)},${getLocalSlotJs(slot + 1)})`,
    };
  }
  if (repCode === SC_REP_ITERATED && version !== unit.version && !isValueOnly) {
    throw new TlaStepEngineFallback("a stale iterated result");
  }
  return { rep: SC_CODE_TO_REP[repCode], js: getLocalSlotJs(slot) };
};

const isStoredAbruptGuard = (
  sc: StoredCompilerState,
  bodyNode: number,
  defNameId: number,
): boolean => {
  const code = sc.code;
  if (code.kinds[bodyNode] !== CODE_KINDS.If) return false;
  const first = code.firsts[bodyNode];
  const cond = code.operands[first];
  if (code.kinds[cond] !== CODE_KINDS.Apply || code.counts[cond] !== 1) return false;
  if (resolveStoredOp(sc, code.names[cond]) !== SC_OP_IS_ABRUPT) return false;
  const condArg = code.operands[code.firsts[cond]];
  const cons = code.operands[first + 1];
  return (
    code.kinds[condArg] === CODE_KINDS.Identifier &&
    code.names[condArg] === defNameId &&
    code.kinds[cons] === CODE_KINDS.Identifier &&
    code.names[cons] === defNameId
  );
};

const isStoredRestoreFrameBody = (
  sc: StoredCompilerState,
  bodyNode: number,
  defNameId: number,
): boolean => {
  const code = sc.code;
  if (code.kinds[bodyNode] !== CODE_KINDS.Except || code.counts[bodyNode] !== 2) return false;
  const first = code.firsts[bodyNode];
  const target = code.operands[first];
  if (code.kinds[target] !== CODE_KINDS.Identifier || code.names[target] !== defNameId) {
    return false;
  }
  const update = code.operands[first + 1];
  if (code.counts[update] !== 3) return false;
  const uFirst = code.firsts[update];
  const s0 = code.operands[uFirst];
  const s1 = code.operands[uFirst + 1];
  const valNode = code.operands[uFirst + 2];
  if (
    code.kinds[s0] !== CODE_KINDS.FieldStep ||
    code.texts[code.names[s0]] !== "s" ||
    code.kinds[s1] !== CODE_KINDS.FieldStep ||
    code.texts[code.names[s1]] !== "frame" ||
    code.kinds[valNode] !== CODE_KINDS.FieldAccess ||
    code.texts[code.names[valNode]] !== "frame"
  ) {
    return false;
  }
  const rec = code.operands[code.firsts[valNode]];
  return (
    code.kinds[rec] === CODE_KINDS.Identifier &&
    sc.localEpoch[code.names[rec]] === sc.currentEpoch &&
    (sc.localFlags[code.names[rec]] & 1) !== 0
  );
};

const isStoredStop = (sc: StoredCompilerState, node: number): boolean =>
  sc.code.kinds[node] === CODE_KINDS.Apply &&
  resolveStoredOp(sc, sc.code.names[node]) === SC_OP_ASSERT;

const storedHasLocalOrExceptAt = (
  sc: StoredCompilerState,
  root: number,
  shouldCheckExceptAt: boolean,
): boolean => {
  const code = sc.code;
  const kinds = code.kinds;
  const names = code.names;
  const firsts = code.firsts;
  const nodeCounts = code.counts;
  const operands = code.operands;
  const epoch = sc.currentEpoch;
  const localEpoch = sc.localEpoch;
  const stack: number[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const kind = kinds[node];
    if (kind === CODE_KINDS.Number || kind === CODE_KINDS.String || kind === CODE_KINDS.Units) {
      continue;
    }
    if (kind === CODE_KINDS.ExceptAt) {
      if (shouldCheckExceptAt) return true;
      continue;
    }
    if (kind === CODE_KINDS.Identifier) {
      if (localEpoch[names[node]] === epoch) return true;
      continue;
    }
    if (kind === CODE_KINDS.Apply && localEpoch[names[node]] === epoch) return true;
    const first = firsts[node];
    const count = nodeCounts[node];
    if (kind === CODE_KINDS.Record) {
      for (let i = 0; i < count; i++) stack.push(operands[firsts[operands[first + i]]]);
    } else if (
      kind === CODE_KINDS.Let ||
      kind === CODE_KINDS.FunctionConstruction ||
      kind === CODE_KINDS.Exists
    ) {
      return true;
    } else if (kind === CODE_KINDS.Except) {
      stack.push(operands[first]);
      for (let i = 1; i < count; i++) {
        const upd = operands[first + i];
        const uFirst = firsts[upd];
        const steps = nodeCounts[upd] - 1;
        for (let s = 0; s < steps; s++) {
          const step = operands[uFirst + s];
          if (kinds[step] !== CODE_KINDS.FieldStep) {
            const sFirst = firsts[step];
            const sCount = nodeCounts[step];
            for (let a = 0; a < sCount; a++) stack.push(operands[sFirst + a]);
          }
        }
        stack.push(operands[uFirst + steps]);
      }
    } else {
      for (let i = 0; i < count; i++) stack.push(operands[first + i]);
    }
  }
  return false;
};

const storedReferencesOperator = (sc: StoredCompilerState, root: number, key: string): boolean => {
  const code = sc.code;
  const kinds = code.kinds;
  const names = code.names;
  const firsts = code.firsts;
  const nodeCounts = code.counts;
  const operands = code.operands;
  const stack: number[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const kind = kinds[node];
    if (kind === CODE_KINDS.Apply || kind === CODE_KINDS.Identifier) {
      if (resolveStoredKey(sc, names[node]) === key) return true;
    }
    if (
      kind === CODE_KINDS.Number ||
      kind === CODE_KINDS.String ||
      kind === CODE_KINDS.Units ||
      kind === CODE_KINDS.Identifier ||
      kind === CODE_KINDS.ExceptAt
    ) {
      continue;
    }
    const first = firsts[node];
    const count = nodeCounts[node];
    if (kind === CODE_KINDS.Record) {
      for (let i = 0; i < count; i++) stack.push(operands[firsts[operands[first + i]]]);
    } else if (kind === CODE_KINDS.Let) {
      for (let i = 0; i < count - 1; i++) {
        const inner = operands[first + i];
        stack.push(operands[firsts[inner] + nodeCounts[inner] - 1]);
      }
      stack.push(operands[first + count - 1]);
    } else if (kind === CODE_KINDS.FunctionConstruction || kind === CODE_KINDS.Exists) {
      for (let i = 0; i < count - 1; i++) stack.push(operands[firsts[operands[first + i]]]);
      stack.push(operands[first + count - 1]);
    } else if (kind === CODE_KINDS.Except) {
      stack.push(operands[first]);
      for (let i = 1; i < count; i++) {
        const upd = operands[first + i];
        const uFirst = firsts[upd];
        const steps = nodeCounts[upd] - 1;
        for (let s = 0; s < steps; s++) {
          const step = operands[uFirst + s];
          if (kinds[step] !== CODE_KINDS.FieldStep) {
            const sFirst = firsts[step];
            const sCount = nodeCounts[step];
            for (let a = 0; a < sCount; a++) stack.push(operands[sFirst + a]);
          }
        }
        stack.push(operands[uFirst + steps]);
      }
    } else {
      for (let i = 0; i < count; i++) stack.push(operands[first + i]);
    }
  }
  return false;
};

const compileStoredCompletion = (sc: StoredCompilerState, unit: Unit, node: number): string => {
  const code = sc.code;
  const kind = code.kinds[node];
  if (kind === CODE_KINDS.FieldAccess && code.texts[code.names[node]] === "c") {
    const rec = code.operands[code.firsts[node]];
    if (isStoredLocal(sc, rec)) {
      const id = code.names[rec];
      if (sc.localRep[id] !== SC_REP_RESULT) {
        throw new TlaStepEngineFallback("a completion of another rep");
      }
      if ((sc.localFlags[id] & 4) !== 0) {
        return `new H.NCompletion("normal",H.tn(${addReference(unit, sc.localConst[id])}),H.registers.constants.empty)`;
      }
      const slot = sc.localSlot[id];
      return (sc.localFlags[id] & 2) !== 0
        ? `new H.NCompletion("normal",H.tn(${getLocalSlotJs(slot)}),H.registers.constants.empty)`
        : `H.rc(${getLocalSlotJs(slot)},${getLocalSlotJs(slot + 1)})`;
    }
  }
  if (kind === CODE_KINDS.Apply) {
    const op = resolveStoredOp(sc, code.names[node]);
    const first = code.firsts[node];
    const count = code.counts[node];
    if (op === SC_OP_COMPLETION && count === 3) {
      const type = compileStoredExpression(sc, unit, code.operands[first]);
      const value = convert(unit, compileStoredExpression(sc, unit, code.operands[first + 1]), "n");
      const target = convert(
        unit,
        compileStoredExpression(sc, unit, code.operands[first + 2]),
        "raw",
      );
      const typeJs = convert(unit, type, "raw");
      return `new H.NCompletion(H.getString(${typeJs}),H.tn(${value}),H.tv(${target}))`;
    }
    if (op === SC_OP_NORMAL_COMPLETION && count === 1) {
      const value = convert(unit, compileStoredExpression(sc, unit, code.operands[first]), "n");
      return `new H.NCompletion("normal",H.tn(${value}),H.registers.constants.empty)`;
    }
    if (op === SC_OP_UPDATE_EMPTY && count === 2) {
      const completion = compileStoredCompletion(sc, unit, code.operands[first]);
      const value = convert(unit, compileStoredExpression(sc, unit, code.operands[first + 1]), "n");
      return `H.uc(${completion},${value})`;
    }
  }
  throw new TlaStepEngineFallback("a completion of another form");
};

const compileStoredEquand = (sc: StoredCompilerState, unit: Unit, node: number): string => {
  const code = sc.code;
  if (code.kinds[node] === CODE_KINDS.FieldAccess && code.texts[code.names[node]] === "type") {
    const rec = code.operands[code.firsts[node]];
    if (code.kinds[rec] === CODE_KINDS.FieldAccess && code.texts[code.names[rec]] === "c") {
      return `${compileStoredCompletion(sc, unit, rec)}.type`;
    }
    return `H.gt(H.tn(${convert(unit, compileStoredExpression(sc, unit, rec), "n")}))`;
  }
  const compiled = compileStoredExpression(sc, unit, node);
  if (compiled.rep === "raw") {
    if (compiled.constant !== undefined) {
      const value = compiled.constant;
      return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
        ? codeJs(unit, compiled)
        : addReference(unit, toNativeConstant(value));
    }
    return `H.getRawEquand(${compiled.js})`;
  }
  return `H.unwrapRaw(${convert(unit, compiled, "n")})`;
};

const compileStoredTruth = (sc: StoredCompilerState, unit: Unit, node: number): string => {
  const code = sc.code;
  const kind = code.kinds[node];
  if (kind === CODE_KINDS.Exists) {
    const first = code.firsts[node];
    const count = code.counts[node];
    if (count === 2) {
      const boundNode = code.operands[first];
      const setCode = compileStoredExpression(sc, unit, code.operands[code.firsts[boundNode]]);
      const elements = setCode.constant;
      if (typeof elements !== "object" || elements.kind !== "Set") {
        throw new TlaStepEngineFallback("a quantifier over another set");
      }
      const slot = unit.slotCount++;
      const savedUndo = sc.undoDepth;
      pushStoredLocal(sc, code.names[boundNode], slot, SC_REP_RAW, unit.version, 0);
      let body: string;
      try {
        body = compileStoredTruth(sc, unit, code.operands[first + 1]);
      } finally {
        unwindStoredLocals(sc, savedUndo);
      }
      const values = addReference(unit, elements.elements);
      const quantified = addFunction(
        unit,
        (name) =>
          `function ${name}() { for (let index = 0; index < ${values}.length; index++) { ${getLocalSlotJs(slot)} = ${values}[index]; if (${body} === true) return true; } return false; }`,
      );
      return `${quantified}()`;
    }
    throw new TlaStepEngineFallback("a quantifier over another set");
  }
  if (kind === CODE_KINDS.Identifier && sc.localEpoch[code.names[node]] !== sc.currentEpoch) {
    const rawName = code.texts[code.names[node]];
    if (rawName === "TRUE") return "true";
    if (rawName === "FALSE") return "false";
  }
  if (kind === CODE_KINDS.Apply && sc.localEpoch[code.names[node]] !== sc.currentEpoch) {
    const op = resolveStoredOp(sc, code.names[node]);
    const first = code.firsts[node];
    const count = code.counts[node];
    if (op === SC_OP_NOT && count === 1)
      return `!${compileStoredTruth(sc, unit, code.operands[first])}`;
    if (op === SC_OP_IS_ABRUPT && count === 1) {
      const arg = code.operands[first];
      if (isStoredLocal(sc, arg)) {
        const id = code.names[arg];
        if (sc.localRep[id] === SC_REP_RESULT) {
          if (sc.localVersion[id] !== unit.version) {
            throw new TlaStepEngineFallback("a stale result");
          }
          if ((sc.localFlags[id] & 2) !== 0) return "false";
          return `(${getLocalSlotJs(sc.localSlot[id])}===H.A)`;
        }
      }
      const result = compileStoredExpression(sc, unit, arg);
      if (result.rep === "iterated") return `(${result.js}.completion!==undefined)`;
      if (result.rep !== "result") throw new TlaStepEngineFallback("IsAbrupt of another rep");
      return `(${result.js}===H.A)`;
    }
    if (op === SC_OP_IS_SUSPENDED && count === 1) {
      compileStoredExpression(sc, unit, code.operands[first]);
      return "false";
    }
    if (op === SC_OP_IN && count === 2) {
      const element = convert(unit, compileStoredExpression(sc, unit, code.operands[first]), "raw");
      const set = convert(unit, compileStoredExpression(sc, unit, code.operands[first + 1]), "raw");
      return `H.isElementOf(H.tv(${element}),H.tv(${set}))`;
    }
    if ((op === SC_OP_EQ || op === SC_OP_NEQ) && count === 2) {
      const arg0 = code.operands[first];
      const arg1 = code.operands[first + 1];
      const isState0 = isStoredLocal(sc, arg0) && sc.localRep[code.names[arg0]] === SC_REP_STATE;
      const isState1 =
        !isState0 && isStoredLocal(sc, arg1) && sc.localRep[code.names[arg1]] === SC_REP_STATE;
      if (isState0 || isState1) {
        const stateNode = isState0 ? arg0 : arg1;
        const otherNode = isState0 ? arg1 : arg0;
        const stateJs = compileStoredLocal(sc, unit, code.names[stateNode]).js;
        const other = convert(unit, compileStoredExpression(sc, unit, otherNode), "raw");
        return `${op === SC_OP_EQ ? "" : "!"}(${stateJs},H.isHeapEqual(H.tv(${other})))`;
      }
      const left = compileStoredEquand(sc, unit, arg0);
      const right = compileStoredEquand(sc, unit, arg1);
      const isLeftString =
        code.kinds[arg0] === CODE_KINDS.String ||
        (code.kinds[arg0] === CODE_KINDS.FieldAccess && code.texts[code.names[arg0]] === "type");
      const isRightString =
        code.kinds[arg1] === CODE_KINDS.String ||
        (code.kinds[arg1] === CODE_KINDS.FieldAccess && code.texts[code.names[arg1]] === "type");
      if (isLeftString && isRightString) {
        return `(${left}${op === SC_OP_EQ ? "===" : "!=="}${right})`;
      }
      return `${op === SC_OP_EQ ? "" : "!"}H.isSame(${left},${right})`;
    }
  }
  const compiled = compileStoredExpression(sc, unit, node);
  if (compiled.isBool) return compiled.js;
  if (compiled.rep === "n") return `H.bo(${codeJs(unit, compiled)})`;
  return `H.bo(${convert(unit, compiled, "raw")})`;
};

const getStoredMutableLocalRef = (
  sc: StoredCompilerState,
  unit: Unit,
  node: number,
): { index: number; reference: NRef } | undefined => {
  const code = sc.code;
  if (
    code.kinds[node] === CODE_KINDS.Apply &&
    code.counts[node] === 1 &&
    resolveStoredOp(sc, code.names[node]) === ES_OP_VAL
  ) {
    const arg = code.operands[code.firsts[node]];
    if (isStoredLocal(sc, arg)) {
      const id = code.names[arg];
      if (
        sc.localRep[id] === SC_REP_RESULT &&
        (sc.localFlags[id] & 2) !== 0 &&
        sc.localRefNode[id] >= 0
      ) {
        node = sc.localRefNode[id];
      }
    }
  } else if (isStoredLocal(sc, node)) {
    const id = code.names[node];
    if (sc.localRep[id] === SC_REP_N && sc.localRefNode[id] >= 0) {
      node = sc.localRefNode[id];
    }
  }
  if (
    code.kinds[node] !== CODE_KINDS.Apply ||
    code.counts[node] !== 4 ||
    resolveStoredOp(sc, code.names[node]) !== ES_OP_LOCAL_REFERENCE
  ) {
    return undefined;
  }
  const first = code.firsts[node];
  const a0 = code.operands[first];
  const a1 = code.operands[first + 1];
  const a2 = code.operands[first + 2];
  const a3 = code.operands[first + 3];
  if (
    isStoredLocal(sc, a0) ||
    isStoredLocal(sc, a1) ||
    isStoredLocal(sc, a2) ||
    isStoredLocal(sc, a3)
  ) {
    return undefined;
  }
  const savedRefs = unit.references.length;
  const v0 = compileStoredExpression(sc, unit, a0).constant;
  const v1 = compileStoredExpression(sc, unit, a1).constant;
  const v2 = compileStoredExpression(sc, unit, a2).constant;
  const v3 = compileStoredExpression(sc, unit, a3).constant;
  rollbackRefs(unit, savedRefs);
  if (v0 === undefined || v1 !== false || v2 === undefined || v3 === undefined) return undefined;
  const slotNumber = getNumber(v0);
  if (slotNumber < 1) return undefined;
  return {
    index: slotNumber - 1,
    reference: new NRef(new NLocalBase(slotNumber, false), unitsToString(v2), v3 === true, EMPTY),
  };
};

const getStoredConstantUnits = (
  sc: StoredCompilerState,
  unit: Unit,
  node: number,
): Value | undefined => {
  const code = sc.code;
  if (
    code.kinds[node] === CODE_KINDS.Apply &&
    code.counts[node] === 1 &&
    resolveStoredOp(sc, code.names[node]) === ES_OP_STR
  ) {
    return compileStoredExpression(sc, unit, code.operands[code.firsts[node]]).constant;
  }
  return undefined;
};

const compileStoredFieldAccess = (sc: StoredCompilerState, unit: Unit, node: number): Code => {
  const code = sc.code;
  const fieldId = code.names[node];
  const field = code.texts[fieldId];
  const inner = code.operands[code.firsts[node]];
  if (code.kinds[inner] === CODE_KINDS.Apply) {
    const innerOp = resolveStoredOp(sc, code.names[inner]);
    if ((innerOp === SC_OP_O && field === "proto") || innerOp === SC_OP_E) {
      const innerFirst = code.firsts[inner];
      const stateNode = code.operands[innerFirst];
      if (
        !isStoredLocal(sc, stateNode) &&
        !(
          code.kinds[stateNode] === CODE_KINDS.FieldAccess &&
          code.texts[code.names[stateNode]] === "s" &&
          isStoredLocal(sc, code.operands[code.firsts[stateNode]])
        )
      ) {
        throw new TlaStepEngineFallback("a heap record of another state");
      }
      convert(unit, compileStoredExpression(sc, unit, stateNode), "state");
      if (innerOp === SC_OP_O) {
        const target = convert(
          unit,
          compileStoredExpression(sc, unit, code.operands[innerFirst + 1]),
          "n",
        );
        return { rep: "n", js: `H.registers.nativeHeap.getProto(H.toObject(${target}).id)` };
      }
      const environment = convert(
        unit,
        compileStoredExpression(sc, unit, code.operands[innerFirst + 1]),
        "raw",
      );
      const read = `H.registers.nativeHeap.getEnvironmentField(H.getNumber(${environment}), ${JSON.stringify(field)})`;
      return RAW_FIELDS.has(field)
        ? { rep: "raw", js: read }
        : { rep: "n", js: `H.fromTla(${read})` };
    }
  }
  if (
    field === "value" &&
    code.kinds[inner] === CODE_KINDS.FieldAccess &&
    code.texts[code.names[inner]] === "c"
  ) {
    const rec = code.operands[code.firsts[inner]];
    if (isStoredLocal(sc, rec) && sc.localRep[code.names[rec]] === SC_REP_RESULT) {
      return {
        rep: "n",
        js: `H.getVal(${compileStoredLocal(sc, unit, code.names[rec], true).js})`,
      };
    }
  }
  if (
    field === "it" &&
    isStoredLocal(sc, inner) &&
    sc.localRep[code.names[inner]] === SC_REP_ITERATED
  ) {
    return {
      rep: "raw",
      js: `${compileStoredLocal(sc, unit, code.names[inner], true).js}.it`,
    };
  }
  if (field === "s" && isStoredLocal(sc, inner)) {
    const id = code.names[inner];
    const rep = sc.localRep[id];
    if (rep === SC_REP_RESULT) {
      if (sc.localVersion[id] !== unit.version) {
        throw new TlaStepEngineFallback("a stale result");
      }
      return { rep: "state", js: "H.S" };
    }
    if (rep === SC_REP_ITERATED) {
      if (sc.localVersion[id] !== unit.version) {
        throw new TlaStepEngineFallback("a stale iterated result");
      }
      return { rep: "state", js: "H.S" };
    }
    if (rep === SC_REP_RECORD) {
      return { rep: "state", js: "H.S" };
    }
  }
  const savedRefs = unit.references.length;
  const record = compileStoredExpression(sc, unit, inner);
  if (record.rep === "iterated" && field === "s") {
    return { rep: "state", js: convert(unit, record, "state") };
  }
  if (record.rep === "result" || record.rep === "record") {
    if (field === "s") return { rep: "state", js: convert(unit, record, "state") };
    if (record.rep === "record") {
      return { rep: "n", js: `H.gf(${record.js},${addReference(unit, field)})` };
    }
    throw new TlaStepEngineFallback(`a result's ${field}`);
  }
  if (record.rep === "state") {
    if (field === "objs" || field === "envs" || field === "frame" || field === "callers") {
      throw new TlaStepEngineFallback(`a state's ${field}`);
    }
    const fieldDesc = getStoredField(sc, fieldId);
    return {
      rep: "raw",
      js: withState(record.js, `H.registers.nativeHeap.getField(${addReference(unit, fieldDesc)})`),
    };
  }
  const fieldDesc = getStoredField(sc, fieldId);
  if (record.constant !== undefined) {
    rollbackRefs(unit, savedRefs);
    return raw(unit, getFieldOf(record.constant, fieldDesc));
  }
  const isRaw = RAW_FIELDS.has(field);
  return {
    rep: isRaw ? "raw" : "n",
    js: isRaw
      ? `H.r1(${record.js},${addReference(unit, fieldDesc)})`
      : `H.r0(${record.js},${addReference(unit, fieldDesc)})`,
  };
};

const compileStoredExcept = (sc: StoredCompilerState, unit: Unit, node: number): Code => {
  const code = sc.code;
  const kinds = code.kinds;
  const names = code.names;
  const firsts = code.firsts;
  const nodeCounts = code.counts;
  const operands = code.operands;
  const texts = code.texts;
  const first = firsts[node];
  const updateCount = nodeCounts[node] - 1;
  const base = compileStoredExpression(sc, unit, operands[first]);
  if (base.rep === "state" && updateCount === 1) {
    const upd = operands[first + 1];
    const uFirst = firsts[upd];
    const stepCount = nodeCounts[upd] - 1;
    const s0 = operands[uFirst];
    const uVal = operands[uFirst + stepCount];
    if (stepCount === 1 && kinds[s0] === CODE_KINDS.FieldStep) {
      const s0Name = texts[names[s0]];
      if (s0Name === "frame") {
        if (kinds[uVal] !== CODE_KINDS.Tuple) {
          throw new TlaStepEngineFallback("a frame of another form");
        }
        const tFirst = firsts[uVal];
        const tCount = nodeCounts[uVal];
        // eslint-disable-next-line unicorn/no-new-array
        const elems = new Array<string>(tCount);
        for (let i = 0; i < tCount; i++) {
          const compiled = compileStoredExpression(sc, unit, operands[tFirst + i]);
          const converted = convert(unit, compiled, "n");
          elems[i] = compiled.constant !== undefined ? converted : `H.tn(${converted})`;
        }
        return { rep: "state", js: withState(base.js, `H.sf([${elems.join(",")}])`) };
      }
      if (s0Name === "written") {
        const value = convert(unit, compileStoredExpression(sc, unit, uVal), "raw");
        return {
          rep: "state",
          js: `(${base.js},(H.registers.nativeHeap.isWritten=${value}===true),H.S)`,
        };
      }
    }
    if (stepCount === 2 && kinds[s0] === CODE_KINDS.FieldStep && texts[names[s0]] === "frame") {
      const s1 = operands[uFirst + 1];
      if (kinds[s1] !== CODE_KINDS.IndexStep || nodeCounts[s1] !== 1) {
        throw new TlaStepEngineFallback("a frame index");
      }
      const index = convert(unit, compileStoredExpression(sc, unit, operands[firsts[s1]]), "raw");
      const value = convert(unit, compileStoredExpression(sc, unit, uVal), "n");
      return { rep: "state", js: `(${base.js}, H.fastSetFrameSlot(${index}, ${value}))` };
    }
  }
  if (base.rep === "result" && updateCount === 1) {
    const upd = operands[first + 1];
    const uFirst = firsts[upd];
    if (nodeCounts[upd] === 3) {
      const s0 = operands[uFirst];
      const s1 = operands[uFirst + 1];
      const uVal = operands[uFirst + 2];
      if (
        kinds[s0] === CODE_KINDS.FieldStep &&
        texts[names[s0]] === "s" &&
        kinds[s1] === CODE_KINDS.FieldStep &&
        texts[names[s1]] === "frame" &&
        kinds[uVal] === CODE_KINDS.FieldAccess &&
        texts[names[uVal]] === "frame"
      ) {
        const rec = operands[firsts[uVal]];
        if (isStoredLocal(sc, rec) && (sc.localFlags[names[rec]] & 1) !== 0) {
          unit.entryFrameSlot ??= unit.slotCount++;
          return {
            rep: "result",
            js: `H.fastRestoreFrame(${base.js}, ${getLocalSlotJs(unit.entryFrameSlot)})`,
          };
        }
      }
    }
  }
  if (base.rep === "raw" || base.rep === "n") {
    let isCtxOnly = true;
    for (let i = 0; i < updateCount; i++) {
      const upd = operands[first + 1 + i];
      const uFirst = firsts[upd];
      const stepCount = nodeCounts[upd] - 1;
      if (stepCount !== 1 || kinds[operands[uFirst]] !== CODE_KINDS.FieldStep) {
        isCtxOnly = false;
        break;
      }
      const fName = texts[names[operands[uFirst]]];
      if (fName !== "lex" && fName !== "var" && fName !== "priv") {
        isCtxOnly = false;
        break;
      }
    }
    if (isCtxOnly) {
      const baseJs = convert(unit, base, "n");
      let lexJs = "undefined";
      let varJs = "undefined";
      let privJs = "undefined";
      for (let i = 0; i < updateCount; i++) {
        const upd = operands[first + 1 + i];
        const uFirst = firsts[upd];
        const fName = texts[names[operands[uFirst]]];
        const value = convert(unit, compileStoredExpression(sc, unit, operands[uFirst + 1]), "raw");
        if (fName === "lex") lexJs = value;
        else if (fName === "var") varJs = value;
        else privJs = value;
      }
      return { rep: "n", js: `H.fastExceptCtx(${baseJs}, ${lexJs}, ${varJs}, ${privJs})` };
    }
    for (let i = 0; i < updateCount; i++) {
      const upd = operands[first + 1 + i];
      const uFirst = firsts[upd];
      const stepCount = nodeCounts[upd] - 1;
      for (let s = 0; s < stepCount; s++) {
        if (kinds[operands[uFirst + s]] !== CODE_KINDS.FieldStep) {
          throw new TlaStepEngineFallback("an EXCEPT of another path");
        }
      }
    }
    const baseJs = convert(unit, base, "raw");
    const slot = unit.slotCount++;
    const steps: string[] = [];
    for (let i = 0; i < updateCount; i++) {
      const upd = operands[first + 1 + i];
      const uFirst = firsts[upd];
      const stepCount = nodeCounts[upd] - 1;
      const saved = unit.exceptAt;
      unit.exceptAt = slot;
      const value = convert(
        unit,
        compileStoredExpression(sc, unit, operands[uFirst + stepCount]),
        "raw",
      );
      unit.exceptAt = saved;
      const pathNames: string[] = [];
      for (let s = 0; s < stepCount; s++) pathNames.push(texts[names[operands[uFirst + s]]]);
      const stepPath = addReference(unit, pathNames);
      steps.push(
        `record = H.updateFunction(record, ${stepPath}, 0, (old) => { ${getLocalSlotJs(slot)} = old; return H.toValue(${value}); });`,
      );
    }
    const updated = addFunction(
      unit,
      (name) =>
        `function ${name}() { let record = H.toValue(${baseJs}); ${steps.join(" ")} return record; }`,
    );
    return { rep: "raw", js: `${updated}()` };
  }
  throw new TlaStepEngineFallback("an EXCEPT of another form");
};

const compileStoredIf = (sc: StoredCompilerState, unit: Unit, node: number): Code => {
  const code = sc.code;
  const first = code.firsts[node];
  const cond = code.operands[first];
  const cons = code.operands[first + 1];
  const alt = code.operands[first + 2];
  if (
    code.kinds[cond] === CODE_KINDS.Apply &&
    code.counts[cond] === 1 &&
    resolveStoredOp(sc, code.names[cond]) === SC_OP_IS_ABRUPT
  ) {
    const cArg = code.operands[code.firsts[cond]];
    if (
      isStoredLocal(sc, cArg) &&
      isStoredLocal(sc, cons) &&
      code.names[cArg] === code.names[cons] &&
      sc.localRep[code.names[cons]] !== SC_REP_ITERATED
    ) {
      const id = code.names[cons];
      const result = compileStoredLocal(sc, unit, id);
      if (result.rep !== "result") throw new TlaStepEngineFallback("IsAbrupt of another rep");
      const rest = compileStoredExpression(sc, unit, alt);
      if (rest.rep !== "result") throw new TlaStepEngineFallback("a tail of another rep");
      if ((sc.localFlags[id] & 2) !== 0) return rest;
      const slot = sc.localSlot[id];
      return {
        rep: "result",
        js: `(${getLocalSlotJs(slot)}===H.A?H.rr(${getLocalSlotJs(slot)},${getLocalSlotJs(slot + 1)}):${rest.js})`,
      };
    }
  }
  if (
    code.kinds[cond] === CODE_KINDS.Apply &&
    code.counts[cond] === 2 &&
    resolveStoredOp(sc, code.names[cond]) === SC_OP_NEQ
  ) {
    const end = code.operands[code.firsts[cond]];
    if (
      code.kinds[end] === CODE_KINDS.Apply &&
      code.counts[end] === 3 &&
      resolveStoredOp(sc, code.names[end]) === SC_OP_ITERATION_END
    ) {
      const endFirst = code.firsts[end];
      const iterLocal = code.operands[endFirst];
      if (isStoredLocal(sc, iterLocal)) {
        const id = code.names[iterLocal];
        if (compileStoredLocal(sc, unit, id).rep !== "result") {
          throw new TlaStepEngineFallback("an iteration of another rep");
        }
        const labels = convert(
          unit,
          compileStoredExpression(sc, unit, code.operands[endFirst + 1]),
          "raw",
        );
        const value = convert(
          unit,
          compileStoredExpression(sc, unit, code.operands[endFirst + 2]),
          "n",
        );
        const rest = compileStoredExpression(sc, unit, alt);
        if (rest.rep !== "result") throw new TlaStepEngineFallback("a loop of another rep");
        if ((sc.localFlags[id] & 2) !== 0) return rest;
        const iterSlot = sc.localSlot[id];
        return {
          rep: "result",
          js: `((${getLocalSlotJs(iterSlot)}!==H.A||H.ic(${getLocalSlotJs(iterSlot + 1)},${labels}))?${rest.js}:H.finishIterEnd(${getLocalSlotJs(iterSlot + 1)},${value}))`,
        };
      }
    }
  }
  if (code.kinds[cond] === CODE_KINDS.Apply && code.counts[cond] === 2) {
    const condOp = resolveStoredOp(sc, code.names[cond]);
    if (condOp === SC_OP_NEQ || condOp === SC_OP_EQ) {
      const cFirst = code.firsts[cond];
      const left = code.operands[cFirst];
      const right = code.operands[cFirst + 1];
      if (
        code.kinds[left] === CODE_KINDS.FieldAccess &&
        code.texts[code.names[left]] === "type" &&
        code.kinds[right] === CODE_KINDS.String &&
        code.texts[code.names[right]] === "reference" &&
        isStoredKnownLocalRef(sc, code.operands[code.firsts[left]])
      ) {
        return compileStoredExpression(sc, unit, condOp === SC_OP_NEQ ? alt : cons);
      }
    }
  }
  const test = compileStoredTruth(sc, unit, cond);
  const consStop = isStoredStop(sc, cons);
  const altStop = isStoredStop(sc, alt);
  if (consStop || altStop) {
    const kept = compileStoredExpression(sc, unit, consStop ? alt : cons);
    const stop = addFallback(unit, "an Assert that JS.tla reports");
    return {
      rep: kept.rep,
      js: consStop
        ? `(${test}?${stop}:${codeJs(unit, kept)})`
        : `(${test}?${codeJs(unit, kept)}:${stop})`,
    };
  }
  const version = unit.version;
  unit.branchDepth++;
  const consequent = compileStoredExpression(sc, unit, cons);
  const after = unit.version;
  unit.version = version;
  const alternative = compileStoredExpression(sc, unit, alt);
  unit.branchDepth--;
  if (after !== version || unit.version !== version) nextVersion(unit);
  const joined = joinBranches(unit, consequent, alternative);
  return { rep: joined[0], js: `(${test}?${joined[1]}:${joined[2]})` };
};

const compileStoredCase = (sc: StoredCompilerState, unit: Unit, node: number): Code => {
  const code = sc.code;
  const first = code.firsts[node];
  const count = code.counts[node];
  const hasOther = code.names[node] === 1;
  const armCount = (count - (hasOther ? 1 : 0)) >> 1;
  // eslint-disable-next-line unicorn/no-new-array
  const tests = new Array<string>(armCount);
  for (let i = 0; i < armCount; i++) {
    tests[i] = compileStoredTruth(sc, unit, code.operands[first + 2 * i]);
  }
  const version = unit.version;
  // eslint-disable-next-line unicorn/no-new-array
  const bodies = new Array<Code>(armCount);
  let isCarrying = false;
  unit.branchDepth++;
  for (let i = 0; i < armCount; i++) {
    unit.version = version;
    bodies[i] = compileStoredExpression(sc, unit, code.operands[first + 2 * i + 1]);
    isCarrying ||= unit.version !== version;
  }
  unit.version = version;
  const other = !hasOther
    ? { rep: bodies[0].rep, js: addFallback(unit, "a CASE with no arm true") }
    : compileStoredExpression(sc, unit, code.operands[first + count - 1]);
  unit.branchDepth--;
  isCarrying ||= unit.version !== version;
  unit.version = version;
  if (isCarrying) nextVersion(unit);
  let joined = other;
  for (let i = armCount - 1; i >= 0; i--) {
    const branches = joinBranches(unit, bodies[i], joined);
    joined = { rep: branches[0], js: `(${tests[i]} ? ${branches[1]} : ${branches[2]})` };
  }
  return joined;
};

const compileStoredLet = (sc: StoredCompilerState, unit: Unit, startNode: number): Code => {
  const code = sc.code;
  const kinds = code.kinds;
  const names = code.names;
  const firsts = code.firsts;
  const nodeCounts = code.counts;
  const operands = code.operands;
  const savedUndo = sc.undoDepth;
  let guardCount = 0;
  let hasRealGuard = false;
  let guardSlots: number[] | undefined;
  let guardExprs: string[] | undefined;
  let guardIsNormal: boolean[] | undefined;
  let current = startNode;
  try {
    for (;;) {
      if (kinds[current] !== CODE_KINDS.Let) {
        const tail = compileStoredExpression(sc, unit, current);
        if (hasRealGuard && tail.rep !== "result") {
          throw new TlaStepEngineFallback("a tail of another rep");
        }
        let js = codeJs(unit, tail);
        for (let i = guardCount - 1; i >= 0; i--) {
          js = guardIsNormal![i]
            ? `(${getLocalSlotJs(guardSlots![i])}=${guardExprs![i]},${js})`
            : `((${getLocalSlotJs(guardSlots![i])}=${guardExprs![i]})===H.A?H.A:${js})`;
        }
        return { rep: tail.rep, js };
      }
      const first = firsts[current];
      const defCount = nodeCounts[current] - 1;
      const lastIndex = defCount - 1;
      const bodyNode = operands[first + defCount];
      const lastDef = lastIndex >= 0 ? operands[first + lastIndex] : -1;
      const lastDefNameId = lastDef >= 0 ? names[lastDef] : -1;
      if (lastIndex === 0 && isStoredAbruptGuard(sc, bodyNode, lastDefNameId)) {
        if (nodeCounts[lastDef] !== 1) throw new TlaStepEngineFallback("a LET operator");
        const lastDefRhs = operands[firsts[lastDef]];
        const okLocalRef = tryCompileStoredOkLocalRef(sc, unit, lastDefRhs);
        if (okLocalRef !== undefined) {
          pushStoredLocal(
            sc,
            lastDefNameId,
            0,
            SC_REP_RESULT,
            nextVersion(unit),
            6,
            okLocalRef.refNode,
            okLocalRef.reference,
          );
          current = operands[firsts[bodyNode] + 2];
          continue;
        }
        const compiled = compileStoredExpression(sc, unit, lastDefRhs);
        if (compiled.rep === "result") {
          const slot = unit.slotCount++;
          pushStoredLocal(
            sc,
            lastDefNameId,
            slot,
            SC_REP_RESULT,
            nextVersion(unit),
            2,
            compiled.isNormal ? getStoredLocalRefNode(sc, lastDefRhs) : -1,
          );
          const isNormal = compiled.isNormal === true;
          if (!isNormal) hasRealGuard = true;
          if (guardSlots === undefined) {
            guardSlots = [slot];
            guardExprs = [compiled.js];
            guardIsNormal = [isNormal];
          } else {
            guardSlots.push(slot);
            guardExprs!.push(compiled.js);
            guardIsNormal!.push(isNormal);
          }
          guardCount++;
          current = operands[firsts[bodyNode] + 2];
          continue;
        }
        const slot = unit.slotCount++;
        const isCarrying =
          compiled.rep === "state" || compiled.rep === "record" || compiled.rep === "iterated";
        pushStoredLocal(
          sc,
          lastDefNameId,
          slot,
          scRepToCode(compiled.rep),
          isCarrying ? nextVersion(unit) : unit.version,
          0,
        );
        const body = compileStoredExpression(sc, unit, bodyNode);
        if (hasRealGuard && body.rep !== "result") {
          throw new TlaStepEngineFallback("a tail of another rep");
        }
        let js = `(${getLocalSlotJs(slot)}=${codeJs(unit, compiled)},${codeJs(unit, body)})`;
        for (let i = guardCount - 1; i >= 0; i--) {
          js = guardIsNormal![i]
            ? `(${getLocalSlotJs(guardSlots![i])}=${guardExprs![i]},${js})`
            : `((${getLocalSlotJs(guardSlots![i])}=${guardExprs![i]})===H.A?H.A:${js})`;
        }
        return { rep: body.rep, js };
      }
      const hasAbruptGuard = lastIndex >= 0 && isStoredAbruptGuard(sc, bodyNode, lastDefNameId);
      const isRestoreFrameGuard =
        lastIndex >= 0 && !hasAbruptGuard && isStoredRestoreFrameBody(sc, bodyNode, lastDefNameId);
      let steps: string[] | undefined;
      for (let i = 0; i < defCount; i++) {
        const innerDef = operands[first + i];
        if (nodeCounts[innerDef] !== 1) throw new TlaStepEngineFallback("a LET operator");
        const innerRhs = operands[firsts[innerDef]];
        if (i === lastIndex && hasAbruptGuard) {
          const okLocalRef = tryCompileStoredOkLocalRef(sc, unit, innerRhs);
          if (okLocalRef !== undefined) {
            pushStoredLocal(
              sc,
              names[innerDef],
              0,
              SC_REP_RESULT,
              nextVersion(unit),
              6,
              okLocalRef.refNode,
              okLocalRef.reference,
            );
            const rest = compileStoredExpression(sc, unit, operands[firsts[bodyNode] + 2]);
            let js: string;
            if (steps === undefined) js = codeJs(unit, rest);
            else {
              steps.push(codeJs(unit, rest));
              js = `(${steps.join(",")})`;
            }
            for (let g = guardCount - 1; g >= 0; g--) {
              js = guardIsNormal![g]
                ? `(${getLocalSlotJs(guardSlots![g])}=${guardExprs![g]},${js})`
                : `((${getLocalSlotJs(guardSlots![g])}=${guardExprs![g]})===H.A?H.A:${js})`;
            }
            return { rep: rest.rep, js };
          }
        }
        if (!(i === lastIndex && (isRestoreFrameGuard || hasAbruptGuard))) {
          const okLocalRef = tryCompileStoredOkLocalRef(sc, unit, innerRhs);
          if (okLocalRef !== undefined) {
            pushStoredLocal(
              sc,
              names[innerDef],
              0,
              SC_REP_RESULT,
              nextVersion(unit),
              6,
              okLocalRef.refNode,
              okLocalRef.reference,
            );
            continue;
          }
        }
        const compiled = compileStoredExpression(sc, unit, innerRhs);
        if (
          compiled.constant !== undefined &&
          !(i === lastIndex && (isRestoreFrameGuard || hasAbruptGuard))
        ) {
          pushStoredLocal(
            sc,
            names[innerDef],
            0,
            SC_REP_CONST,
            unit.version,
            0,
            -1,
            compiled.constant,
          );
          continue;
        }
        if (i === lastIndex && isRestoreFrameGuard && compiled.rep === "result") {
          unit.entryFrameSlot ??= unit.slotCount++;
          const restored = `H.rf(${compiled.js},${getLocalSlotJs(unit.entryFrameSlot)})`;
          let js: string;
          if (steps === undefined) js = restored;
          else {
            steps.push(restored);
            js = `(${steps.join(",")})`;
          }
          for (let g = guardCount - 1; g >= 0; g--) {
            js = guardIsNormal![g]
              ? `(${getLocalSlotJs(guardSlots![g])}=${guardExprs![g]},${js})`
              : `((${getLocalSlotJs(guardSlots![g])}=${guardExprs![g]})===H.A?H.A:${js})`;
          }
          return { rep: "result", js };
        }
        if (i === lastIndex && hasAbruptGuard && compiled.rep === "result") {
          const slot = unit.slotCount++;
          pushStoredLocal(
            sc,
            names[innerDef],
            slot,
            SC_REP_RESULT,
            nextVersion(unit),
            2,
            compiled.isNormal ? getStoredLocalRefNode(sc, operands[firsts[innerDef]]) : -1,
          );
          const rest = compileStoredExpression(sc, unit, operands[firsts[bodyNode] + 2]);
          if (!compiled.isNormal && rest.rep !== "result") {
            throw new TlaStepEngineFallback("a tail of another rep");
          }
          const guarded = compiled.isNormal
            ? `(${getLocalSlotJs(slot)}=${compiled.js},${codeJs(unit, rest)})`
            : `((${getLocalSlotJs(slot)}=${compiled.js})===H.A?H.A:${codeJs(unit, rest)})`;
          let js: string;
          if (steps === undefined) js = guarded;
          else {
            steps.push(guarded);
            js = `(${steps.join(",")})`;
          }
          for (let g = guardCount - 1; g >= 0; g--) {
            js = guardIsNormal![g]
              ? `(${getLocalSlotJs(guardSlots![g])}=${guardExprs![g]},${js})`
              : `((${getLocalSlotJs(guardSlots![g])}=${guardExprs![g]})===H.A?H.A:${js})`;
          }
          return { rep: rest.rep, js };
        }
        const slot = unit.slotCount++;
        const step =
          compiled.rep === "result" && !compiled.isNormal
            ? (unit.slotCount++,
              `(${getLocalSlotJs(slot)}=${compiled.js})===H.A&&(${getLocalSlotJs(slot + 1)}=H.hc())`)
            : `${getLocalSlotJs(slot)}=${codeJs(unit, compiled)}`;
        if (steps === undefined) steps = [step];
        else steps.push(step);
        const isCarrying =
          compiled.rep === "state" ||
          compiled.rep === "result" ||
          compiled.rep === "record" ||
          compiled.rep === "iterated";
        pushStoredLocal(
          sc,
          names[innerDef],
          slot,
          scRepToCode(compiled.rep),
          isCarrying ? nextVersion(unit) : unit.version,
          compiled.isNormal ? 2 : 0,
          compiled.rep === "n" || (compiled.rep === "result" && compiled.isNormal)
            ? getStoredLocalRefNode(sc, operands[firsts[innerDef]])
            : -1,
        );
      }
      const body = compileStoredExpression(sc, unit, bodyNode);
      if (hasRealGuard && body.rep !== "result") {
        throw new TlaStepEngineFallback("a tail of another rep");
      }
      let js: string;
      if (steps === undefined) js = codeJs(unit, body);
      else {
        steps.push(codeJs(unit, body));
        js = `(${steps.join(",")})`;
      }
      for (let g = guardCount - 1; g >= 0; g--) {
        js = guardIsNormal![g]
          ? `(${getLocalSlotJs(guardSlots![g])}=${guardExprs![g]},${js})`
          : `((${getLocalSlotJs(guardSlots![g])}=${guardExprs![g]})===H.A?H.A:${js})`;
      }
      return { rep: body.rep, js };
    }
  } finally {
    unwindStoredLocals(sc, savedUndo);
  }
};

const compileStoredTopBody = (
  sc: StoredCompilerState,
  unit: Unit,
  startNode: number,
): { rep: Rep; statements: string[]; js: string } => {
  const code = sc.code;
  const kinds = code.kinds;
  const names = code.names;
  const firsts = code.firsts;
  const nodeCounts = code.counts;
  const operands = code.operands;
  const statements: string[] = [];
  let hasAbruptReturn = false;
  let current = startNode;
  while (kinds[current] === CODE_KINDS.Let) {
    const first = firsts[current];
    const defCount = nodeCounts[current] - 1;
    const lastIndex = defCount - 1;
    const bodyNode = operands[first + defCount];
    const lastDef = lastIndex >= 0 ? operands[first + lastIndex] : -1;
    const lastDefNameId = lastDef >= 0 ? names[lastDef] : -1;
    const hasAbruptGuard = lastIndex >= 0 && isStoredAbruptGuard(sc, bodyNode, lastDefNameId);
    const isRestoreFrameGuard =
      lastIndex >= 0 && !hasAbruptGuard && isStoredRestoreFrameBody(sc, bodyNode, lastDefNameId);
    let advanced = false;
    for (let i = 0; i < defCount; i++) {
      const innerDef = operands[first + i];
      if (nodeCounts[innerDef] !== 1) throw new TlaStepEngineFallback("a LET operator");
      const innerRhs = operands[firsts[innerDef]];
      if (i === lastIndex && hasAbruptGuard) {
        const okLocalRef = tryCompileStoredOkLocalRef(sc, unit, innerRhs);
        if (okLocalRef !== undefined) {
          pushStoredLocal(
            sc,
            names[innerDef],
            0,
            SC_REP_RESULT,
            nextVersion(unit),
            6,
            okLocalRef.refNode,
            okLocalRef.reference,
          );
          current = operands[firsts[bodyNode] + 2];
          advanced = true;
          break;
        }
      }
      if (!(i === lastIndex && (isRestoreFrameGuard || hasAbruptGuard))) {
        const okLocalRef = tryCompileStoredOkLocalRef(sc, unit, innerRhs);
        if (okLocalRef !== undefined) {
          pushStoredLocal(
            sc,
            names[innerDef],
            0,
            SC_REP_RESULT,
            nextVersion(unit),
            6,
            okLocalRef.refNode,
            okLocalRef.reference,
          );
          continue;
        }
      }
      const compiled = compileStoredExpression(sc, unit, innerRhs);
      if (
        compiled.constant !== undefined &&
        !(i === lastIndex && (isRestoreFrameGuard || hasAbruptGuard))
      ) {
        pushStoredLocal(
          sc,
          names[innerDef],
          0,
          SC_REP_CONST,
          unit.version,
          0,
          -1,
          compiled.constant,
        );
        continue;
      }
      if (i === lastIndex && isRestoreFrameGuard && compiled.rep === "result") {
        unit.entryFrameSlot ??= unit.slotCount++;
        return {
          rep: "result",
          statements,
          js: `H.rf(${compiled.js},${getLocalSlotJs(unit.entryFrameSlot)})`,
        };
      }
      if (i === lastIndex && hasAbruptGuard && compiled.rep === "result") {
        const slot = unit.slotCount++;
        pushStoredLocal(
          sc,
          names[innerDef],
          slot,
          SC_REP_RESULT,
          nextVersion(unit),
          2,
          compiled.isNormal ? getStoredLocalRefNode(sc, operands[firsts[innerDef]]) : -1,
        );
        if (compiled.isNormal) {
          statements.push(`${getLocalSlotJs(slot)}=${compiled.js};`);
        } else {
          statements.push(`if((${getLocalSlotJs(slot)}=${compiled.js})===H.A)return H.A;`);
          hasAbruptReturn = true;
        }
        current = operands[firsts[bodyNode] + 2];
        advanced = true;
        break;
      }
      const slot = unit.slotCount++;
      if (compiled.rep === "result" && !compiled.isNormal) {
        unit.slotCount++;
        statements.push(
          `if((${getLocalSlotJs(slot)}=${compiled.js})===H.A)${getLocalSlotJs(slot + 1)}=H.hc();`,
        );
      } else {
        statements.push(`${getLocalSlotJs(slot)}=${codeJs(unit, compiled)};`);
      }
      const isCarrying =
        compiled.rep === "state" ||
        compiled.rep === "result" ||
        compiled.rep === "record" ||
        compiled.rep === "iterated";
      pushStoredLocal(
        sc,
        names[innerDef],
        slot,
        scRepToCode(compiled.rep),
        isCarrying ? nextVersion(unit) : unit.version,
        compiled.isNormal ? 2 : 0,
        compiled.rep === "n" || (compiled.rep === "result" && compiled.isNormal)
          ? getStoredLocalRefNode(sc, operands[firsts[innerDef]])
          : -1,
      );
    }
    if (!advanced) current = bodyNode;
  }
  const tail = compileStoredExpression(sc, unit, current);
  if (hasAbruptReturn && tail.rep !== "result") {
    throw new TlaStepEngineFallback("a tail of another rep");
  }
  return { rep: tail.rep, statements, js: codeJs(unit, tail) };
};

const compileStoredCrossing = (
  sc: StoredCompilerState,
  unit: Unit,
  node: number,
  key: string,
): Code => {
  const code = sc.code;
  const first = code.firsts[node];
  const count = code.counts[node];
  // eslint-disable-next-line unicorn/no-new-array
  const codes = new Array<Code>(count);
  // eslint-disable-next-line unicorn/no-new-array
  const reps = new Array<Rep>(count);
  // eslint-disable-next-line unicorn/no-new-array
  const kinds = new Array<Kind>(count);
  let hasStateOrResult = false;
  for (let i = 0; i < count; i++) {
    const c = compileStoredExpression(sc, unit, code.operands[first + i]);
    codes[i] = c;
    const rep: Rep = c.rep === "units" ? "raw" : c.rep;
    if (rep === "record") throw new TlaStepEngineFallback(`a record passed to ${key}`);
    reps[i] = rep;
    kinds[i] = KIND_OF[rep];
    if (rep === "state" || rep === "result") hasStateOrResult = true;
  }
  const kind = inferKind(unit.natives.program, key, kinds);
  if (kind === undefined) throw new TlaStepEngineFallback(`${key} of an unknown kind`);
  const result = REP_OF[kind];
  const program = addReference(unit, unit.natives.program);
  const repsJs = addReference(unit, reps);
  const values = `[${codes.map((c) => codeJs(unit, c)).join(", ")}]`;
  if (result !== "n") nextVersion(unit);
  const isPure = !hasStateOrResult && result === "n";
  unit.isCrossing ||= !isPure;
  if (isPure) addCount(counts.pureCrossingSites, key);
  return isPure
    ? { rep: "raw", js: `H.callPure(${program}, ${JSON.stringify(key)}, ${repsJs}, ${values})` }
    : {
        rep: result,
        js: `H.cross(${program}, ${JSON.stringify(key)}, ${repsJs}, ${JSON.stringify(result)}, ${values})`,
      };
};

const SMALL_INLINE_NODES = 48;

const countStoredNodes = (code: StoredCodeView, node: number, limit: number): number => {
  let total = 1;
  if (total > limit) return total;
  const count = code.counts[node];
  if (count === 0) return 1;
  const first = code.firsts[node];
  const operands = code.operands;
  for (let i = 0; i < count; i++) {
    total += countStoredNodes(code, operands[first + i], limit - total);
    if (total > limit) return total;
  }
  return total;
};

const isSmallStoredCallee = (
  sc: StoredCompilerState,
  definition: Definition & { kind: "Operator" },
  limit: number,
): boolean => {
  const lazy = getLazyStoredBody(definition);
  if (lazy === undefined || lazy.stored !== sc.stored) return false;
  return countStoredNodes(sc.code, lazy.stored.bodyNodes[lazy.tree], limit) <= limit;
};

const inlineStoredFragment = (
  sc: StoredCompilerState,
  unit: Unit,
  argStart: number,
  argCount: number,
  key: string,
  definition: Definition & { kind: "Operator" },
): Code | undefined => {
  if (definition.params.length !== argCount || definition.params[0]?.name !== "s") {
    return undefined;
  }
  for (let i = 0; i < argCount; i++) {
    if (definition.params[i].arity > 0) return undefined;
  }
  const lazy = getLazyStoredBody(definition);
  if (lazy === undefined || lazy.stored !== sc.stored) return undefined;
  const code = sc.code;
  const savedSlotCount = unit.slotCount;
  const savedVersion = unit.version;
  const savedInlined = unit.inlined;
  const steps: string[] = [];
  const stateArg = convert(
    unit,
    compileStoredExpression(sc, unit, code.operands[argStart]),
    "state",
  );
  if (stateArg !== "H.S") steps.push(stateArg);
  // eslint-disable-next-line unicorn/no-new-array
  const argSlots = new Array<number>(argCount - 1);
  // eslint-disable-next-line unicorn/no-new-array
  const argConsts = new Array<Value | undefined>(argCount - 1);
  for (let i = 1; i < argCount; i++) {
    const compiledArg = compileStoredExpression(sc, unit, code.operands[argStart + i]);
    if (compiledArg.constant !== undefined) {
      argSlots[i - 1] = -1;
      argConsts[i - 1] = compiledArg.constant;
    } else {
      const value = convert(unit, compiledArg, "n");
      if (isPureSlotJs(value) && value !== "H.S") {
        argSlots[i - 1] = Number(value.slice(1));
      } else {
        const slot = unit.slotCount++;
        steps.push(`${getLocalSlotJs(slot)}=${value}`);
        argSlots[i - 1] = slot;
      }
    }
  }
  const defNode = lazy.stored.definitionNodes[lazy.tree];
  const defFirst = code.firsts[defNode];
  const savedUndo = sc.undoDepth;
  const savedEpoch = sc.currentEpoch;
  let nextEpoch = sc.nextEpoch + 1;
  if (nextEpoch >= 0x7fffffff) {
    sc.localEpoch.fill(0);
    nextEpoch = 1;
  }
  sc.nextEpoch = nextEpoch;
  sc.currentEpoch = nextEpoch;
  pushStoredLocal(sc, code.names[code.operands[defFirst]], 0, SC_REP_STATE, unit.version, 1);
  for (let i = 1; i < argCount; i++) {
    const slot = argSlots[i - 1];
    if (slot === -1) {
      pushStoredLocal(
        sc,
        code.names[code.operands[defFirst + i]],
        0,
        SC_REP_CONST,
        unit.version,
        0,
        -1,
        argConsts[i - 1],
      );
    } else {
      pushStoredLocal(sc, code.names[code.operands[defFirst + i]], slot, SC_REP_N, unit.version, 0);
    }
  }
  const entryFrameSlot = unit.entryFrameSlot;
  unit.entryFrameSlot = undefined;
  unit.inlined++;
  let body: Code;
  try {
    body = compileStoredExpression(sc, unit, lazy.stored.bodyNodes[lazy.tree]);
  } catch (error) {
    unit.entryFrameSlot = entryFrameSlot;
    if (!(error instanceof TlaStepEngineFallback)) throw error;
    addCount(counts.fallbacks, `native: ${key}: ${error.message}`);
    unit.natives.fragments.set(key, null);
    unit.slotCount = savedSlotCount;
    unit.version = savedVersion;
    unit.inlined = savedInlined;
    return undefined;
  } finally {
    unwindStoredLocals(sc, savedUndo);
    sc.currentEpoch = savedEpoch;
  }
  const frameSlot = unit.entryFrameSlot;
  unit.entryFrameSlot = entryFrameSlot;
  if (
    body.rep === "state" ||
    body.rep === "result" ||
    body.rep === "record" ||
    body.rep === "iterated"
  ) {
    nextVersion(unit);
  }
  if (frameSlot !== undefined) steps.push(getFrameSaving(frameSlot));
  if (steps.length === 0) return body;
  steps.push(codeJs(unit, body));
  return { rep: body.rep, js: `(${steps.join(",")})` };
};

const compileStoredFragCall = (
  sc: StoredCompilerState,
  unit: Unit,
  first: number,
  count: number,
  fragment: Fragment,
): Code => {
  const operands = sc.code.operands;
  let stateArg = "";
  let rest = "";
  for (let i = 0; i < count; i++) {
    const converted = convert(
      unit,
      compileStoredExpression(sc, unit, operands[first + i]),
      i === 0 ? "state" : "n",
    );
    if (i === 0) stateArg = converted;
    else rest += `,${converted}`;
  }
  if (
    fragment.rep === "state" ||
    fragment.rep === "result" ||
    fragment.rep === "record" ||
    fragment.rep === "iterated"
  ) {
    nextVersion(unit);
  }
  unit.isCrossing ||= fragment.isCrossing;
  const callee = addReference(unit, fragment);
  if (count === 0) {
    return { rep: fragment.rep, js: `${callee}.run(H,${callee}.refs)` };
  }
  return {
    rep: fragment.rep,
    js: withState(stateArg, `${callee}.run(H,${callee}.refs,H.S${rest})`),
  };
};

const compileStoredApply = (sc: StoredCompilerState, unit: Unit, node: number): Code => {
  const code = sc.code;
  const kinds = code.kinds;
  const names = code.names;
  const firsts = code.firsts;
  const operands = code.operands;
  const texts = code.texts;
  const textId = names[node];
  const first = firsts[node];
  const count = code.counts[node];
  const op = sc.opKind[textId] || resolveStoredOp(sc, textId);
  switch (op) {
    case ES_OP_OK: {
      const state = convert(unit, compileStoredExpression(sc, unit, operands[first]), "state");
      const value = convert(unit, compileStoredExpression(sc, unit, operands[first + 1]), "n");
      nextVersion(unit);
      return { rep: "result", js: withState(state, value), isNormal: true };
    }
    case ES_OP_ABRUPT: {
      const state = convert(unit, compileStoredExpression(sc, unit, operands[first]), "state");
      const completion = compileStoredCompletion(sc, unit, operands[first + 1]);
      nextVersion(unit);
      return { rep: "result", js: withState(state, `H.ab(${completion})`) };
    }
    case ES_OP_VAL: {
      const arg0 = operands[first];
      if (isStoredLocal(sc, arg0)) {
        const id = names[arg0];
        if (sc.localRep[id] === SC_REP_RESULT) {
          if ((sc.localFlags[id] & 4) !== 0) {
            return { rep: "n", js: addReference(unit, sc.localConst[id]) };
          }
          const slot = sc.localSlot[id];
          return {
            rep: "n",
            js:
              (sc.localFlags[id] & 2) !== 0
                ? getLocalSlotJs(slot)
                : `H.rv(${getLocalSlotJs(slot)},${getLocalSlotJs(slot + 1)})`,
          };
        }
        const res = compileStoredLocal(sc, unit, id, true);
        if (res.rep === "iterated") return { rep: "n", js: `H.getIteratedVal(${res.js})` };
        throw new TlaStepEngineFallback("Val of another rep");
      }
      const res = compileStoredExpression(sc, unit, arg0);
      if (res.rep === "iterated") return { rep: "n", js: `H.getIteratedVal(${res.js})` };
      if (res.rep !== "result") throw new TlaStepEngineFallback("Val of another rep");
      return { rep: "n", js: `H.getVal(${res.js})` };
    }
    case ES_OP_STATEMENT_RESULT: {
      const result = compileStoredExpression(sc, unit, operands[first]);
      if (result.rep !== "result") throw new TlaStepEngineFallback("a statement of another rep");
      const lastArg = operands[first + 1];
      nextVersion(unit);
      if (
        kinds[lastArg] === CODE_KINDS.Apply &&
        code.counts[lastArg] === 1 &&
        resolveStoredOp(sc, names[lastArg]) === ES_OP_VAL
      ) {
        const valArg = operands[firsts[lastArg]];
        if (isStoredLocal(sc, valArg)) {
          const id = names[valArg];
          if (sc.localRep[id] === SC_REP_RESULT) {
            if ((sc.localFlags[id] & 4) !== 0) {
              return {
                rep: "result",
                js: `H.sr(${result.js},${addReference(unit, sc.localConst[id])})`,
              };
            }
            const slot = sc.localSlot[id];
            return {
              rep: "result",
              js:
                (sc.localFlags[id] & 2) !== 0
                  ? `H.sr(${result.js},${getLocalSlotJs(slot)})`
                  : `H.sv(${result.js},${getLocalSlotJs(slot)},${getLocalSlotJs(slot + 1)})`,
            };
          }
        }
      }
      const lastCode = compileStoredExpression(sc, unit, lastArg);
      const last = convert(unit, lastCode, "n");
      if (lastCode.constant !== undefined || isStoredLocal(sc, lastArg)) {
        return { rep: "result", js: `H.sr(${result.js},${last})` };
      }
      return { rep: "result", js: `H.sl(${result.js},()=>${last})` };
    }
    case ES_OP_TRY_FINALLY_THEN: {
      const completion = compileStoredCompletion(sc, unit, operands[first]);
      const result = compileStoredExpression(sc, unit, operands[first + 1]);
      if (result.rep !== "result") throw new TlaStepEngineFallback("a finally of another rep");
      nextVersion(unit);
      return { rep: "result", js: `H.tryFinallyThen(${completion}, ${result.js})` };
    }
    case ES_OP_NEXT_ITERATION_VALUE: {
      const valueCode = compileStoredExpression(sc, unit, operands[first + 1]);
      const value = convert(unit, valueCode, "n");
      const isSimpleValue =
        valueCode.constant !== undefined || isStoredLocal(sc, operands[first + 1]);
      const target = operands[first];
      if (kinds[target] === CODE_KINDS.FieldAccess && texts[names[target]] === "c") {
        const rec = operands[firsts[target]];
        if (isStoredLocal(sc, rec) && sc.localRep[names[rec]] === SC_REP_RESULT) {
          const id = names[rec];
          const slot = sc.localSlot[id];
          if ((sc.localFlags[id] & 2) !== 0) {
            return {
              rep: "n",
              js: `(${getLocalSlotJs(slot)}===H.E?${value}:${getLocalSlotJs(slot)})`,
            };
          }
          return {
            rep: "n",
            js: isSimpleValue
              ? `H.fastNextIterVal(${getLocalSlotJs(slot)}, ${getLocalSlotJs(slot + 1)}, ${value})`
              : `H.fastNextIterValLazy(${getLocalSlotJs(slot)}, ${getLocalSlotJs(slot + 1)}, () => ${value})`,
          };
        }
      }
      const completion = compileStoredCompletion(sc, unit, target);
      return {
        rep: "n",
        js: isSimpleValue
          ? `H.fastNextIter(${completion}, ${value})`
          : `H.fastNextIterLazy(${completion}, () => ${value})`,
      };
    }
    case ES_OP_STR: {
      const arg0 = operands[first];
      if (kinds[arg0] === CODE_KINDS.Units) {
        return { rep: "n", js: addReference(unit, texts[names[arg0]]) };
      }
      const savedRefs = unit.references.length;
      const units = compileStoredExpression(sc, unit, arg0);
      if (units.constant !== undefined) {
        rollbackRefs(unit, savedRefs);
        return { rep: "n", js: addReference(unit, unitsToString(units.constant)) };
      }
      return { rep: "n", js: convert(unit, units, "units") };
    }
    case ES_OP_NUM: {
      const savedRefs = unit.references.length;
      const value = compileStoredExpression(sc, unit, operands[first]);
      if (value.constant !== undefined) {
        rollbackRefs(unit, savedRefs);
        return { rep: "n", js: addReference(unit, numberFromTla(value.constant)) };
      }
      return { rep: "n", js: `H.numberFromTla(H.tv(${convert(unit, value, "raw")}))` };
    }
    case ES_OP_INTV: {
      const savedRefs = unit.references.length;
      const value = compileStoredExpression(sc, unit, operands[first]);
      if (value.constant !== undefined) {
        rollbackRefs(unit, savedRefs);
        return { rep: "n", js: addReference(unit, getNumber(value.constant)) };
      }
      return { rep: "n", js: `H.getNumber(H.tv(${convert(unit, value, "raw")}))` };
    }
    case ES_OP_BOOL: {
      const savedRefs = unit.references.length;
      const value = compileStoredExpression(sc, unit, operands[first]);
      if (value.constant !== undefined) {
        rollbackRefs(unit, savedRefs);
        return { rep: "n", js: value.constant === true ? "true" : "false" };
      }
      return { rep: "n", js: `(H.tv(${convert(unit, value, "raw")})===true)` };
    }
    case ES_OP_LOCAL_REFERENCE: {
      if (count === 4) {
        const a0 = operands[first];
        const a1 = operands[first + 1];
        const a2 = operands[first + 2];
        const a3 = operands[first + 3];
        if (
          !isStoredLocal(sc, a0) &&
          !isStoredLocal(sc, a1) &&
          !isStoredLocal(sc, a2) &&
          !isStoredLocal(sc, a3)
        ) {
          const savedRefs = unit.references.length;
          const v0 = compileStoredExpression(sc, unit, a0).constant;
          const v1 = compileStoredExpression(sc, unit, a1).constant;
          const v2 = compileStoredExpression(sc, unit, a2).constant;
          const v3 = compileStoredExpression(sc, unit, a3).constant;
          rollbackRefs(unit, savedRefs);
          if (v0 !== undefined && v1 !== undefined && v2 !== undefined && v3 !== undefined) {
            const reference = new NRef(
              new NLocalBase(getNumber(v0), v1 === true),
              unitsToString(v2),
              v3 === true,
              EMPTY,
            );
            return { rep: "n", js: addReference(unit, reference) };
          }
        }
      }
      break;
    }
    case ES_OP_THROW_ERROR: {
      if (count === 2 && kinds[operands[first + 1]] === CODE_KINDS.String) {
        const state = convert(unit, compileStoredExpression(sc, unit, operands[first]), "state");
        const program = addReference(unit, unit.natives.program);
        unit.isCrossing = true;
        nextVersion(unit);
        return {
          rep: "result",
          js: withState(
            state,
            `H.te(${program},${addReference(unit, texts[names[operands[first + 1]]])})`,
          ),
        };
      }
      break;
    }
    case ES_OP_LOCAL_VALUE: {
      if (count === 3 && kinds[operands[first + 1]] === CODE_KINDS.Number) {
        const state = convert(unit, compileStoredExpression(sc, unit, operands[first]), "state");
        const index = Number(texts[names[operands[first + 1]]]) - 1;
        const nameValue = convert(
          unit,
          compileStoredExpression(sc, unit, operands[first + 2]),
          "raw",
        );
        const program = addReference(unit, unit.natives.program);
        unit.isCrossing = true;
        nextVersion(unit);
        return {
          rep: "result",
          js: withState(state, `H.lv(${addReference(unit, index)},${program},${nameValue})`),
        };
      }
      break;
    }
    case ES_OP_PUT_VALUE: {
      if (count === 3 && sc.portPutValue !== undefined) {
        const localRef = getStoredMutableLocalRef(sc, unit, operands[first + 1]);
        if (localRef !== undefined) {
          const state = convert(unit, compileStoredExpression(sc, unit, operands[first]), "state");
          const written = convert(
            unit,
            compileStoredExpression(sc, unit, operands[first + 2]),
            "n",
          );
          const refId = addReference(unit, localRef.reference);
          const portId = addReference(unit, sc.portPutValue.run);
          const index = addReference(unit, localRef.index);
          nextVersion(unit);
          return {
            rep: "result",
            js: withState(state, `H.pl(${index},${written},${refId},${portId})`),
          };
        }
      }
      break;
    }
    case ES_OP_PUT_VALUE_THEN: {
      if (count === 2 && sc.portPutValueThen !== undefined) {
        const localRef = getStoredMutableLocalRef(sc, unit, operands[first]);
        if (localRef !== undefined) {
          const written = convert(
            unit,
            compileStoredExpression(sc, unit, operands[first + 1]),
            "result",
          );
          const refId = addReference(unit, localRef.reference);
          const portId = addReference(unit, sc.portPutValueThen.run);
          const index = addReference(unit, localRef.index);
          nextVersion(unit);
          return { rep: "result", js: `H.pt(${index},${written},${refId},${portId})` };
        }
      }
      break;
    }
    case ES_OP_UPDATE_VALUE_THEN: {
      if (
        count === 3 &&
        sc.portUpdateValueThen !== undefined &&
        kinds[operands[first + 2]] === CODE_KINDS.Apply &&
        code.counts[operands[first + 2]] === 2 &&
        resolveStoredOp(sc, names[operands[first + 2]]) === ES_OP_OK
      ) {
        const okFirst = firsts[operands[first + 2]];
        const isIncrement = compileStoredExpression(sc, unit, operands[first]).constant;
        const isPostfix = compileStoredExpression(sc, unit, operands[first + 1]).constant;
        const localRef =
          typeof isIncrement === "boolean" && typeof isPostfix === "boolean"
            ? getStoredMutableLocalRef(sc, unit, operands[okFirst + 1])
            : undefined;
        if (
          typeof isIncrement === "boolean" &&
          typeof isPostfix === "boolean" &&
          localRef !== undefined
        ) {
          const state = convert(
            unit,
            compileStoredExpression(sc, unit, operands[okFirst]),
            "state",
          );
          const refId = addReference(unit, localRef.reference);
          const portId = addReference(unit, sc.portUpdateValueThen.run);
          const index = addReference(unit, localRef.index);
          nextVersion(unit);
          return {
            rep: "result",
            js: withState(
              state,
              `H.fastUpdateLocal(${index},${isIncrement},${isPostfix},${refId},${portId})`,
            ),
          };
        }
      }
      break;
    }
    case ES_OP_COMPOUND_THEN: {
      if (
        count === 4 &&
        sc.portCompoundThen !== undefined &&
        kinds[operands[first + 2]] === CODE_KINDS.String &&
        INLINE_BINARY_OPS.has(texts[names[operands[first + 2]]])
      ) {
        const localRef = getStoredMutableLocalRef(sc, unit, operands[first]);
        if (localRef !== undefined) {
          const operator = texts[names[operands[first + 2]]];
          const oldExpr = convert(
            unit,
            compileStoredExpression(sc, unit, operands[first + 1]),
            "n",
          );
          const rightExpr = convert(
            unit,
            compileStoredExpression(sc, unit, operands[first + 3]),
            "result",
          );
          const refId = addReference(unit, localRef.reference);
          const portId = addReference(unit, sc.portCompoundThen.run);
          const index = addReference(unit, localRef.index);
          nextVersion(unit);
          return {
            rep: "result",
            js: `H.fastCompoundLocal(${index},${oldExpr},${addReference(unit, operator)},${rightExpr},${refId},${portId})`,
          };
        }
      }
      break;
    }
    case ES_OP_TO_BOOLEAN_VALUE: {
      if (count === 1 && sc.portToBooleanValue !== undefined) {
        const value = convert(unit, compileStoredExpression(sc, unit, operands[first]), "n");
        const portId = addReference(unit, sc.portToBooleanValue.run);
        return { rep: "raw", js: `H.tb(${value},${portId})`, isBool: true };
      }
      break;
    }
    case ES_OP_IS_STRICTLY_EQUAL: {
      if (count === 2 && sc.portIsStrictlyEqual !== undefined) {
        const left = convert(unit, compileStoredExpression(sc, unit, operands[first]), "n");
        const right = convert(unit, compileStoredExpression(sc, unit, operands[first + 1]), "n");
        const portId = addReference(unit, sc.portIsStrictlyEqual.run);
        return { rep: "raw", js: `H.se(${left},${right},${portId})`, isBool: true };
      }
      break;
    }
    case ES_OP_UNARY_THEN: {
      if (
        count === 2 &&
        sc.portUnaryThen !== undefined &&
        kinds[operands[first]] === CODE_KINDS.String
      ) {
        const operator = texts[names[operands[first]]];
        if (
          operator === "!" ||
          operator === "-" ||
          operator === "+" ||
          operator === "~" ||
          operator === "void"
        ) {
          const value = convert(
            unit,
            compileStoredExpression(sc, unit, operands[first + 1]),
            "result",
          );
          nextVersion(unit);
          if (operator === "void") return { rep: "result", js: `H.vt(${value})` };
          const portId = addReference(unit, sc.portUnaryThen.run);
          if (operator === "!") return { rep: "result", js: `H.nt(${value},${portId})` };
          const uHelper = UNARY_HELPER_BY_OP.get(operator);
          if (uHelper !== undefined) {
            return { rep: "result", js: `${uHelper}(${value},${portId})` };
          }
          return { rep: "result", js: `H.ut(${addReference(unit, operator)},${value},${portId})` };
        }
      }
      break;
    }
    case ES_OP_UPDATE_EMPTY_THEN: {
      if (count === 2) {
        const value = convert(unit, compileStoredExpression(sc, unit, operands[first]), "n");
        const result = convert(
          unit,
          compileStoredExpression(sc, unit, operands[first + 1]),
          "result",
        );
        nextVersion(unit);
        return { rep: "result", js: `H.ue(${value},${result})` };
      }
      break;
    }
    case ES_OP_BINARY_RIGHT_THEN: {
      if (
        count === 3 &&
        sc.portBinaryRightThen !== undefined &&
        kinds[operands[first + 1]] === CODE_KINDS.String &&
        INLINE_BINARY_OPS.has(texts[names[operands[first + 1]]])
      ) {
        const operator = texts[names[operands[first + 1]]];
        const left = convert(unit, compileStoredExpression(sc, unit, operands[first]), "n");
        const right = convert(
          unit,
          compileStoredExpression(sc, unit, operands[first + 2]),
          "result",
        );
        const portId = addReference(unit, sc.portBinaryRightThen.run);
        nextVersion(unit);
        const bHelper = BINARY_HELPER_BY_OP.get(operator);
        return {
          rep: "result",
          js:
            bHelper !== undefined
              ? `${bHelper}(${left},${right},${portId})`
              : `H.bn(${left},${addReference(unit, operator)},${right},${portId})`,
        };
      }
      break;
    }
    case ES_OP_RELATIONAL_RIGHT_THEN: {
      if (
        count === 3 &&
        sc.portRelationalRightThen !== undefined &&
        kinds[operands[first + 1]] === CODE_KINDS.String &&
        INLINE_RELATIONAL_OPS.has(texts[names[operands[first + 1]]])
      ) {
        const operator = texts[names[operands[first + 1]]];
        const left = convert(unit, compileStoredExpression(sc, unit, operands[first]), "n");
        const right = convert(
          unit,
          compileStoredExpression(sc, unit, operands[first + 2]),
          "result",
        );
        const portId = addReference(unit, sc.portRelationalRightThen.run);
        nextVersion(unit);
        const rHelper = REL_HELPER_BY_OP.get(operator);
        return {
          rep: "result",
          js:
            rHelper !== undefined
              ? `${rHelper}(${left},${right},${portId})`
              : `H.rl(${left},${addReference(unit, operator)},${right},${portId})`,
        };
      }
      break;
    }
    case ES_OP_EQUALITY_RIGHT_THEN: {
      if (
        count === 3 &&
        sc.portEqualityRightThen !== undefined &&
        kinds[operands[first + 1]] === CODE_KINDS.String &&
        (texts[names[operands[first + 1]]] === "===" || texts[names[operands[first + 1]]] === "!==")
      ) {
        const operator = texts[names[operands[first + 1]]];
        const left = convert(unit, compileStoredExpression(sc, unit, operands[first]), "n");
        const right = convert(
          unit,
          compileStoredExpression(sc, unit, operands[first + 2]),
          "result",
        );
        const portId = addReference(unit, sc.portEqualityRightThen.run);
        nextVersion(unit);
        return {
          rep: "result",
          js: `${operator === "===" ? "H.eEq" : "H.eNe"}(${left},${right},${portId})`,
        };
      }
      break;
    }
    case ES_OP_RESULT_THEN: {
      if (count === 2) {
        const value = convert(unit, compileStoredExpression(sc, unit, operands[first]), "n");
        const result = convert(
          unit,
          compileStoredExpression(sc, unit, operands[first + 1]),
          "result",
        );
        nextVersion(unit);
        return { rep: "result", js: `H.rt(${value},${result})` };
      }
      break;
    }
    case ES_OP_GET_VALUE_THEN: {
      if (count === 1 && sc.portGetValue !== undefined) {
        const result = convert(unit, compileStoredExpression(sc, unit, operands[first]), "result");
        const portId = addReference(unit, sc.portGetValue.run);
        nextVersion(unit);
        return { rep: "result", js: `H.gv(${result},${portId})` };
      }
      break;
    }
    case ES_OP_FOR_INCREMENT_THEN: {
      if (count === 4 && isStoredLocal(sc, operands[first + 1])) {
        const context = convert(unit, compileStoredExpression(sc, unit, operands[first]), "n");
        const value = convert(unit, compileStoredExpression(sc, unit, operands[first + 2]), "n");
        const result = convert(
          unit,
          compileStoredExpression(sc, unit, operands[first + 3]),
          "result",
        );
        nextVersion(unit);
        return { rep: "result", js: `H.fastForIncrementThen(${context}, ${value}, ${result})` };
      }
      break;
    }
    case ES_OP_REGEXP_CREATE: {
      const source = getStoredConstantUnits(sc, unit, operands[first + 1]);
      const flags = getStoredConstantUnits(sc, unit, operands[first + 2]);
      if (source !== undefined && flags !== undefined) {
        const slots = compileRegExpSlots(unit.natives.program, source, flags);
        if (slots !== undefined) {
          const state = convert(unit, compileStoredExpression(sc, unit, operands[first]), "state");
          nextVersion(unit);
          return { rep: "result", js: `(${state}, H.createRegExp(${addReference(unit, slots)}))` };
        }
      }
      break;
    }
    case ES_OP_ARG: {
      const list = convert(unit, compileStoredExpression(sc, unit, operands[first]), "n");
      const index = convert(unit, compileStoredExpression(sc, unit, operands[first + 1]), "raw");
      return { rep: "n", js: `H.ga(${list},${index})` };
    }
    case ES_OP_CREATE_PER_ITERATION: {
      if (count === 3 && sc.portCreatePerIteration !== undefined) {
        const state = convert(unit, compileStoredExpression(sc, unit, operands[first]), "state");
        const ctx = convert(unit, compileStoredExpression(sc, unit, operands[first + 1]), "n");
        const lets = convert(unit, compileStoredExpression(sc, unit, operands[first + 2]), "raw");
        const portId = addReference(unit, sc.portCreatePerIteration.run);
        nextVersion(unit);
        return {
          rep: "result",
          js: withState(state, `H.cpi(${ctx},${lets},${portId})`),
        };
      }
      break;
    }
    case ES_OP_INTRINSIC: {
      const state = convert(unit, compileStoredExpression(sc, unit, operands[first]), "state");
      const nameArg = operands[first + 1];
      if (kinds[nameArg] === CODE_KINDS.String) {
        return {
          rep: "n",
          js: withState(state, `H.gi(${addReference(unit, texts[names[nameArg]])})`),
        };
      }
      const intrinsic = convert(unit, compileStoredExpression(sc, unit, nameArg), "raw");
      return { rep: "n", js: withState(state, `H.gi(H.getString(${intrinsic}))`) };
    }
    case SC_OP_PORT: {
      const port = sc.portsById.get(textId)!;
      const params = port.params;
      if (params.length !== count) {
        throw new TlaStepEngineFallback(`${resolveStoredKey(sc, textId)}'s arity`);
      }
      let argsJs = "";
      for (let i = 0; i < params.length; i++) {
        if (i > 0) argsJs += ",";
        argsJs += convert(unit, compileStoredExpression(sc, unit, operands[first + i]), params[i]);
      }
      if (
        port.ret === "state" ||
        port.ret === "result" ||
        port.ret === "record" ||
        port.ret === "iterated"
      ) {
        nextVersion(unit);
      }
      return { rep: port.ret, js: `${addReference(unit, port.run)}(${argsJs})` };
    }
    case SC_OP_PROG: {
      const key = resolveStoredKey(sc, textId);
      const definition = sc.defsById.get(textId)!;
      const existing = unit.natives.fragments.get(key);
      if (existing !== undefined) {
        if (existing !== null) return compileStoredFragCall(sc, unit, first, count, existing);
      } else if (
        !definition.isRecursive &&
        (unit.branchDepth === 0 ||
          (unit.isLoop &&
            unit.branchDepth <= 2 &&
            isSmallStoredCallee(sc, definition, SMALL_INLINE_NODES))) &&
        unit.inlined < INLINED_MOST &&
        unit.slotCount < 64 &&
        definition.params.length === count &&
        definition.params[0]?.name === "s"
      ) {
        const inlined = inlineStoredFragment(sc, unit, first, count, key, definition);
        if (inlined !== undefined) return inlined;
      } else if (isLazyResultCandidate(definition)) {
        const reps = getLazyReps(count);
        const v0 = convert(unit, compileStoredExpression(sc, unit, operands[first]), reps[0]);
        if (count === 2) {
          const v1 = convert(unit, compileStoredExpression(sc, unit, operands[first + 1]), reps[1]);
          nextVersion(unit);
          unit.isCrossing = true;
          const slotRef = addReference(unit, {
            fragment: undefined,
            natives: unit.natives,
            key,
            reps,
          });
          return { rep: "result", js: withState(v0, `H.l2(${slotRef},${v1})`) };
        }
        if (count === 3) {
          const v1 = convert(unit, compileStoredExpression(sc, unit, operands[first + 1]), reps[1]);
          const v2 = convert(unit, compileStoredExpression(sc, unit, operands[first + 2]), reps[2]);
          nextVersion(unit);
          unit.isCrossing = true;
          const slotRef = addReference(unit, {
            fragment: undefined,
            natives: unit.natives,
            key,
            reps,
          });
          return { rep: "result", js: withState(v0, `H.l3(${slotRef},${v1},${v2})`) };
        }
        if (count === 4) {
          const v1 = convert(unit, compileStoredExpression(sc, unit, operands[first + 1]), reps[1]);
          const v2 = convert(unit, compileStoredExpression(sc, unit, operands[first + 2]), reps[2]);
          const v3 = convert(unit, compileStoredExpression(sc, unit, operands[first + 3]), reps[3]);
          nextVersion(unit);
          unit.isCrossing = true;
          const slotRef = addReference(unit, {
            fragment: undefined,
            natives: unit.natives,
            key,
            reps,
          });
          return { rep: "result", js: withState(v0, `H.l4(${slotRef},${v1},${v2},${v3})`) };
        }
        if (count === 5) {
          const v1 = convert(unit, compileStoredExpression(sc, unit, operands[first + 1]), reps[1]);
          const v2 = convert(unit, compileStoredExpression(sc, unit, operands[first + 2]), reps[2]);
          const v3 = convert(unit, compileStoredExpression(sc, unit, operands[first + 3]), reps[3]);
          const v4 = convert(unit, compileStoredExpression(sc, unit, operands[first + 4]), reps[4]);
          nextVersion(unit);
          unit.isCrossing = true;
          const slotRef = addReference(unit, {
            fragment: undefined,
            natives: unit.natives,
            key,
            reps,
          });
          return { rep: "result", js: withState(v0, `H.l5(${slotRef},${v1},${v2},${v3},${v4})`) };
        }
        let argsJs = v0;
        for (let i = 1; i < count; i++) {
          argsJs += `,${convert(unit, compileStoredExpression(sc, unit, operands[first + i]), reps[i])}`;
        }
        nextVersion(unit);
        unit.isCrossing = true;
        const slotRef = addReference(unit, {
          fragment: undefined,
          natives: unit.natives,
          key,
          reps,
        });
        return { rep: "result", js: `H.lN(${slotRef},[${argsJs}])` };
      } else {
        const fragment = getFragment(unit.natives, key);
        if (fragment !== null) return compileStoredFragCall(sc, unit, first, count, fragment);
      }
      return compileStoredCrossing(sc, unit, node, key);
    }
    case SC_OP_ADD: {
      if (count === 2 && getTlaDefinition(unit.natives.program, "+") === undefined) {
        const left = compileStoredExpression(sc, unit, operands[first]);
        const right = compileStoredExpression(sc, unit, operands[first + 1]);
        if (typeof left.constant === "number" && typeof right.constant === "number") {
          const sum = left.constant + right.constant;
          if ((sum | 0) === sum) return raw(unit, sum);
        }
        return {
          rep: "raw",
          js: `H.add(${addReference(unit, unit.natives.program)},${convert(unit, left, "raw")},${convert(unit, right, "raw")})`,
        };
      }
      break;
    }
    case SC_OP_SEQ: {
      const seqOp = sc.seqById.get(textId)!;
      let argsJs = "";
      for (let i = 0; i < count; i++) {
        if (i > 0) argsJs += ",";
        argsJs += convert(unit, compileStoredExpression(sc, unit, operands[first + i]), "n");
      }
      return {
        rep: "raw",
        js: `${seqOp}(${addReference(unit, unit.natives.program)},${argsJs})`,
      };
    }
    default:
  }
  const key = resolveStoredKey(sc, textId);
  const directPort = sc.portsByKey.get(key);
  if (directPort !== undefined) {
    const params = directPort.params;
    if (params.length !== count) throw new TlaStepEngineFallback(`${key}'s arity`);
    let argsJs = "";
    for (let i = 0; i < params.length; i++) {
      if (i > 0) argsJs += ",";
      argsJs += convert(unit, compileStoredExpression(sc, unit, operands[first + i]), params[i]);
    }
    if (
      directPort.ret === "state" ||
      directPort.ret === "result" ||
      directPort.ret === "record" ||
      directPort.ret === "iterated"
    ) {
      nextVersion(unit);
    }
    return { rep: directPort.ret, js: `${addReference(unit, directPort.run)}(${argsJs})` };
  }
  return compileStoredCrossing(sc, unit, node, key);
};

const compileStoredExpression = (sc: StoredCompilerState, unit: Unit, node: number): Code => {
  const code = sc.code;
  const kinds = code.kinds;
  const names = code.names;
  const firsts = code.firsts;
  const nodeCounts = code.counts;
  const operands = code.operands;
  const texts = code.texts;
  switch (kinds[node]) {
    case CODE_KINDS.Number:
      return raw(unit, Number(texts[names[node]]));
    case CODE_KINDS.String:
      return raw(unit, texts[names[node]]);
    case CODE_KINDS.Units:
      return raw(unit, getStoredUnits(sc, names[node]));
    case CODE_KINDS.Identifier: {
      const id = names[node];
      if (sc.localEpoch[id] === sc.currentEpoch) return compileStoredLocal(sc, unit, id);
      const rawName = texts[id];
      if (rawName === "TRUE") return raw(unit, true);
      if (rawName === "FALSE") return raw(unit, false);
      return raw(unit, getStoredGlobal(sc, id));
    }
    case CODE_KINDS.Let:
      return compileStoredLet(sc, unit, node);
    case CODE_KINDS.If:
      return compileStoredIf(sc, unit, node);
    case CODE_KINDS.Case:
      return compileStoredCase(sc, unit, node);
    case CODE_KINDS.FieldAccess:
      return compileStoredFieldAccess(sc, unit, node);
    case CODE_KINDS.Except:
      return compileStoredExcept(sc, unit, node);
    case CODE_KINDS.Apply:
      if (sc.localEpoch[names[node]] === sc.currentEpoch) {
        throw new TlaStepEngineFallback("a LET operator");
      }
      return compileStoredApply(sc, unit, node);
    case CODE_KINDS.Tuple: {
      const first = firsts[node];
      const count = nodeCounts[node];
      const savedRefs = unit.references.length;
      // eslint-disable-next-line unicorn/no-new-array
      const codes = new Array<Code>(count);
      let allConstant = true;
      for (let i = 0; i < count; i++) {
        const compiled = compileStoredExpression(sc, unit, operands[first + i]);
        codes[i] = compiled;
        if (compiled.constant === undefined) allConstant = false;
      }
      if (allConstant) {
        rollbackRefs(unit, savedRefs);
        // eslint-disable-next-line unicorn/no-new-array
        const constants = new Array<Value>(count);
        for (let i = 0; i < count; i++) constants[i] = codes[i].constant!;
        return raw(unit, createTuple(constants));
      }
      // eslint-disable-next-line unicorn/no-new-array
      const elements = new Array<string>(count);
      for (let i = 0; i < count; i++) {
        const c = codes[i];
        const value = convert(unit, c, "n");
        elements[i] = c.constant !== undefined ? value : `H.tn(${value})`;
      }
      return { rep: "n", js: `[${elements.join(",")}]` };
    }
    case CODE_KINDS.Record: {
      const first = firsts[node];
      const count = nodeCounts[node];
      if (!storedHasLocalOrExceptAt(sc, node, true)) {
        const savedRefs = unit.references.length;
        // eslint-disable-next-line unicorn/no-new-array
        const entries = new Array<[string, Value]>(count);
        let allConstant = true;
        for (let i = 0; i < count; i++) {
          const fieldNode = operands[first + i];
          const compiled = compileStoredExpression(sc, unit, operands[firsts[fieldNode]]);
          if (compiled.constant === undefined) {
            allConstant = false;
            break;
          }
          entries[i] = [texts[names[fieldNode]], compiled.constant];
        }
        rollbackRefs(unit, savedRefs);
        if (allConstant) return raw(unit, createRecord(entries));
        const builder = getFastBodyState(sc.natives, sc.stored, sc.accepted);
        const built = buildFastNode(builder, node);
        return raw(unit, evaluate(built, { ...unit.natives.program.context, scope: undefined }));
      }
      if (count > 0 && texts[names[operands[first]]] === "s") {
        let hasC = false;
        for (let i = 1; i < count; i++) {
          if (texts[names[operands[first + i]]] === "c") {
            hasC = true;
            break;
          }
        }
        if (!hasC) {
          const state = convert(
            unit,
            compileStoredExpression(sc, unit, operands[firsts[operands[first]]]),
            "state",
          );
          // eslint-disable-next-line unicorn/no-new-array
          const fields = new Array<string>(count - 1);
          for (let i = 1; i < count; i++) {
            const fieldNode = operands[first + i];
            fields[i - 1] =
              `${JSON.stringify(texts[names[fieldNode]])}: ${convert(unit, compileStoredExpression(sc, unit, operands[firsts[fieldNode]]), "n")}`;
          }
          nextVersion(unit);
          return { rep: "record", js: `(${state}, new H.NRecord({ ${fields.join(", ")} }))` };
        }
        if (
          count === 3 &&
          texts[names[operands[first + 1]]] === "c" &&
          texts[names[operands[first + 2]]] === "it"
        ) {
          const state = convert(
            unit,
            compileStoredExpression(sc, unit, operands[firsts[operands[first]]]),
            "state",
          );
          const completion = compileStoredCompletion(
            sc,
            unit,
            operands[firsts[operands[first + 1]]],
          );
          const iteratorRecord = convert(
            unit,
            compileStoredExpression(sc, unit, operands[firsts[operands[first + 2]]]),
            "raw",
          );
          nextVersion(unit);
          return {
            rep: "iterated",
            js: `(${state}, H.fromIteratedCompletion(${completion}, H.toValue(${iteratorRecord})))`,
          };
        }
      }
      // eslint-disable-next-line unicorn/no-new-array
      const fields = new Array<string>(count);
      for (let i = 0; i < count; i++) {
        const fieldNode = operands[first + i];
        fields[i] =
          `[${JSON.stringify(texts[names[fieldNode]])}, H.toValue(${convert(unit, compileStoredExpression(sc, unit, operands[firsts[fieldNode]]), "raw")})]`;
      }
      return { rep: "raw", js: `H.createRecord([${fields.join(", ")}])` };
    }
    case CODE_KINDS.FunctionApplication: {
      const first = firsts[node];
      if (nodeCounts[node] !== 2) throw new TlaStepEngineFallback("a function of a tuple");
      const target = convert(unit, compileStoredExpression(sc, unit, operands[first]), "raw");
      const argument = convert(unit, compileStoredExpression(sc, unit, operands[first + 1]), "raw");
      return { rep: "raw", js: `H.applyFunction(H.toValue(${target}), H.toValue(${argument}))` };
    }
    case CODE_KINDS.ExceptAt: {
      const slot = unit.exceptAt;
      if (slot === undefined) throw new TlaStepEngineFallback("an @ outside an EXCEPT");
      return { rep: "raw", js: getLocalSlotJs(slot) };
    }
    case CODE_KINDS.SetEnumeration: {
      if (storedHasLocalOrExceptAt(sc, node, false)) {
        throw new TlaStepEngineFallback("a SetEnumeration of locals");
      }
      const first = firsts[node];
      const count = nodeCounts[node];
      if (count === 0) return raw(unit, EMPTY_SET);
      const savedRefs = unit.references.length;
      // eslint-disable-next-line unicorn/no-new-array
      const elements = new Array<Value>(count);
      let allConstant = true;
      for (let i = 0; i < count; i++) {
        const compiled = compileStoredExpression(sc, unit, operands[first + i]);
        if (compiled.constant === undefined) {
          allConstant = false;
          break;
        }
        elements[i] = compiled.constant;
      }
      rollbackRefs(unit, savedRefs);
      if (allConstant) return raw(unit, createEnumeratedSet(elements));
      const builder = getFastBodyState(sc.natives, sc.stored, sc.accepted);
      const built = buildFastNode(builder, node);
      return raw(unit, evaluate(built, { ...unit.natives.program.context, scope: undefined }));
    }
    case CODE_KINDS.FunctionConstruction: {
      const builder = getFastBodyState(sc.natives, sc.stored, sc.accepted);
      const scope = new Map<string, Local>();
      const depth = builder.savedIds.length;
      for (let i = 0; i < sc.undoDepth; i++) {
        const id = sc.undoIds[i];
        if (sc.localEpoch[id] === sc.currentEpoch && builder.localKinds[id] === 0) {
          pushFastLocal(builder, id, 1);
          scope.set(texts[id], {
            slot: sc.localSlot[id],
            rep: SC_CODE_TO_REP[sc.localRep[id]],
            version: sc.localVersion[id],
            isEntryState: (sc.localFlags[id] & 1) !== 0,
            isNormal: (sc.localFlags[id] & 2) !== 0,
          });
        }
      }
      let built: Expression;
      try {
        built = buildFastNode(builder, node);
      } finally {
        unwindFastLocals(builder, depth);
      }
      return compilePure(unit, scope, built);
    }
    default:
      throw new TlaStepEngineFallback(`stored node kind ${kinds[node]}`);
  }
};

const CACHE_REPS: readonly Rep[] = [
  "n",
  "raw",
  "units",
  "names",
  "state",
  "result",
  "record",
  "iterated",
];

export interface CachedDomTablesJson {
  readonly kinds: readonly (readonly [string, readonly string[]])[];
  readonly members: readonly (readonly [string, readonly string[]])[];
  readonly optional: readonly string[];
}

export interface CachedProgramMeta {
  calls?: [number, string | null][];
  instantiations?: [number, string | null][];
  iterations?: [number, string | null][];
  bodies?: [number, string | null][];
  declarations?: [number, string | null][];
  localExports?: [number, [string, string][]][];
  builtinOperators?: [string, string][];
  domTables?: CachedDomTablesJson | null;
}

const cachedDomTablesByKey = new Map<string, CachedDomTablesJson | null>();
const recordedDomTablesByKey = new Map<string, CachedDomTablesJson | null>();

export const getCachedDomTablesJson = (
  cacheKey: string | undefined,
): CachedDomTablesJson | null | undefined =>
  cacheKey === undefined ? undefined : cachedDomTablesByKey.get(cacheKey);

export const recordCachedDomTablesJson = (
  cacheKey: string | undefined,
  tables: CachedDomTablesJson | null,
): void => {
  if (cacheKey !== undefined) recordedDomTablesByKey.set(cacheKey, tables);
};

interface FragmentCacheRecorder {
  readonly cacheKey: string;
  readonly templateIds: Map<string, number>;
  readonly templateSources: string[];
  readonly refPool: EncodedFragmentRef[];
  readonly refKeyIds: Map<string, number>;
  readonly refObjIds: Map<unknown, number>;
  readonly records: CachedFragmentRecord[];
  readonly recordedKeys: Set<string>;
  portKeyByRun: Map<unknown, string> | undefined;
  readonly meta: CachedProgramMeta;
  flushed: boolean;
}

interface FragmentCacheState {
  readonly cacheKey: string;
  readonly loadedRuns: DirectRun[] | undefined;
  readonly loadedImage: BinaryFragmentsImage | undefined;
  readonly decodedRefPool: unknown[] | undefined;
  readonly recorder: FragmentCacheRecorder | undefined;
  readonly loadedMeta: CachedProgramMeta | undefined;
  readonly callDispatches: Map<number, string | null> | undefined;
  readonly instantiationDispatches: Map<number, string | null> | undefined;
  readonly iterationDispatches: Map<number, string | null> | undefined;
  readonly bodyDispatches: Map<number, string | null> | undefined;
  readonly declarationDispatches: Map<number, string | null> | undefined;
}

const getFragStr = (image: BinaryFragmentsImage, id: number): string => {
  const cache = image.strCache;
  let s = cache[id];
  if (s === undefined) {
    const offsets = image.strOffsets;
    s = image.strBig.slice(offsets[id], offsets[id + 1]);
    cache[id] = s;
  }
  return s;
};

const lookupCachedFragmentIndex = (image: BinaryFragmentsImage, key: string): number => {
  const slots = image.fragKeySlots;
  const mask = slots.length - 1;
  if (mask < 0) return -1;
  const fragMeta = image.fragMeta;
  const offsets = image.strOffsets;
  const cache = image.strCache;
  const big = image.strBig;
  const keyLen = key.length;
  let slot = hashUniqueString(key) & mask;
  for (;;) {
    const entry = slots[slot];
    if (entry === 0) return -1;
    const fragIdx = entry - 1;
    const strId = fragMeta[fragIdx * 6];
    const start = offsets[strId];
    const end = offsets[strId + 1];
    if (end - start === keyLen) {
      let s = cache[strId];
      if (s === undefined) {
        s = big.slice(start, end);
        cache[strId] = s;
      }
      if (s === key) return fragIdx;
    }
    slot = (slot + 1) & mask;
  }
};

const fragmentKeyByObj = new WeakMap<Fragment, string>();
const UNSERIALIZABLE_REF = Symbol("unserializableRef");
const DECODE_FAILED_REF = Symbol("decodeFailedRef");
const UNDECODED_POOL_SLOT = Symbol("undecodedPoolSlot");
const customFieldsByName = new Map<string, Field>();

const encodeFragmentRef = (
  ref: unknown,
  natives: NativePorts,
  portKeyByRun: Map<unknown, string>,
): EncodedFragmentRef | typeof UNSERIALIZABLE_REF => {
  if (typeof ref === "string" || typeof ref === "boolean" || ref === null) return ref;
  if (typeof ref === "number") {
    return Number.isFinite(ref) && !Object.is(ref, -0)
      ? ref
      : [0, Object.is(ref, -0) ? "-0" : String(ref)];
  }
  if (ref === undefined) return [1];
  if (ref === EMPTY) return [2];
  if (ref === natives.program) return [3];
  if (typeof ref === "function") {
    const portKey = portKeyByRun.get(ref);
    return portKey === undefined ? UNSERIALIZABLE_REF : [4, portKey];
  }
  if (Array.isArray(ref)) {
    // eslint-disable-next-line unicorn/no-new-array
    const items = new Array<EncodedFragmentRef>(ref.length);
    for (let i = 0; i < ref.length; i++) {
      const encoded = encodeFragmentRef(ref[i], natives, portKeyByRun);
      if (encoded === UNSERIALIZABLE_REF) return UNSERIALIZABLE_REF;
      items[i] = encoded;
    }
    return [10, items];
  }
  if (typeof ref === "object") {
    const fragKey = fragmentKeyByObj.get(ref as Fragment);
    if (fragKey !== undefined) return [9, fragKey];
    if (ref instanceof NLocalBase) return [6, ref.slot, ref.constant ? 1 : 0];
    if (ref instanceof NRef) {
      const base = encodeFragmentRef(ref.base, natives, portKeyByRun);
      if (base === UNSERIALIZABLE_REF) return UNSERIALIZABLE_REF;
      const name = encodeFragmentRef(ref.name, natives, portKeyByRun);
      if (name === UNSERIALIZABLE_REF) return UNSERIALIZABLE_REF;
      const thisVal = encodeFragmentRef(ref.this, natives, portKeyByRun);
      if (thisVal === UNSERIALIZABLE_REF) return UNSERIALIZABLE_REF;
      return [7, base, name, ref.strict ? 1 : 0, thisVal];
    }
    if (ref instanceof Raw) {
      const inner = encodeFragmentRef(ref.value, natives, portKeyByRun);
      return inner === UNSERIALIZABLE_REF ? UNSERIALIZABLE_REF : [12, inner];
    }
    if (ref instanceof NObj) return [19, ref.id];
    if (ref instanceof NSym) {
      const tla = encodeFragmentRef(ref.tla, natives, portKeyByRun);
      return tla === UNSERIALIZABLE_REF ? UNSERIALIZABLE_REF : [20, ref.id, tla];
    }
    if (ref instanceof TextUnits) return [13, ref.text];
    if (
      "slots" in ref &&
      Array.isArray((ref as Field).slots) &&
      typeof (ref as Field).name === "string"
    ) {
      return [5, (ref as Field).name];
    }
    if ("natives" in ref && (ref as LazyFragmentSlot).natives === natives) {
      const slot = ref as LazyFragmentSlot;
      return [8, slot.key, slot.reps.length];
    }
    if ("kind" in ref) {
      const kind = (ref as { kind: unknown }).kind;
      if (kind === "ModelValue" && "name" in ref) {
        return [11, (ref as { name: string }).name];
      }
      if (kind === "Function") {
        const fn = ref as FunctionValue;
        const cls = fn.functionClass;
        if (cls === "tuple") {
          // eslint-disable-next-line unicorn/no-new-array
          const range = new Array<EncodedFragmentRef>(fn.range.length);
          for (let i = 0; i < fn.range.length; i++) {
            const encoded = encodeFragmentRef(fn.range[i], natives, portKeyByRun);
            if (encoded === UNSERIALIZABLE_REF) return UNSERIALIZABLE_REF;
            range[i] = encoded;
          }
          return [14, range];
        }
        if (cls === "record") {
          const order = fn.writtenKeys;
          const len = fn.domain.length;
          // eslint-disable-next-line unicorn/no-new-array
          const keys = new Array<string>(len);
          // eslint-disable-next-line unicorn/no-new-array
          const vals = new Array<EncodedFragmentRef>(len);
          if (order === undefined) {
            for (let i = 0; i < len; i++) {
              const k = fn.domain[i];
              if (typeof k !== "string") return UNSERIALIZABLE_REF;
              keys[i] = k;
              const encoded = encodeFragmentRef(fn.range[i], natives, portKeyByRun);
              if (encoded === UNSERIALIZABLE_REF) return UNSERIALIZABLE_REF;
              vals[i] = encoded;
            }
          } else {
            for (let i = 0; i < len; i++) {
              const k = order[i];
              if (typeof k !== "string") return UNSERIALIZABLE_REF;
              const idx = fn.domain.indexOf(k);
              if (idx < 0) return UNSERIALIZABLE_REF;
              keys[i] = k;
              const encoded = encodeFragmentRef(fn.range[idx], natives, portKeyByRun);
              if (encoded === UNSERIALIZABLE_REF) return UNSERIALIZABLE_REF;
              vals[i] = encoded;
            }
          }
          return [15, keys, vals];
        }
        if (fn.writtenKeys === undefined) {
          // eslint-disable-next-line unicorn/no-new-array
          const dom = new Array<EncodedFragmentRef>(fn.domain.length);
          // eslint-disable-next-line unicorn/no-new-array
          const rng = new Array<EncodedFragmentRef>(fn.range.length);
          for (let i = 0; i < fn.domain.length; i++) {
            const d = encodeFragmentRef(fn.domain[i], natives, portKeyByRun);
            if (d === UNSERIALIZABLE_REF) return UNSERIALIZABLE_REF;
            const r = encodeFragmentRef(fn.range[i], natives, portKeyByRun);
            if (r === UNSERIALIZABLE_REF) return UNSERIALIZABLE_REF;
            dom[i] = d;
            rng[i] = r;
          }
          return [16, dom, rng];
        }
      }
      if (kind === "Set") {
        const set = ref as SetValue;
        if (set.elements.length === 0) return [17];
        // eslint-disable-next-line unicorn/no-new-array
        const elems = new Array<EncodedFragmentRef>(set.elements.length);
        for (let i = 0; i < set.elements.length; i++) {
          const encoded = encodeFragmentRef(set.elements[i], natives, portKeyByRun);
          if (encoded === UNSERIALIZABLE_REF) return UNSERIALIZABLE_REF;
          elems[i] = encoded;
        }
        return [18, elems];
      }
    }
  }
  return UNSERIALIZABLE_REF;
};

let poolReadPos = 0;

const readBinaryPoolRef = (image: BinaryFragmentsImage, natives: NativePorts): unknown => {
  const words = image.poolWords;
  const tag = words[poolReadPos++];
  switch (tag) {
    case -1:
      return null;
    case -2:
      return false;
    case -3:
      return true;
    case -4:
      return getFragStr(image, words[poolReadPos++]);
    case -5:
      return words[poolReadPos++];
    case -6:
      return image.poolNums[words[poolReadPos++]];
    case 0: {
      const s = getFragStr(image, words[poolReadPos++]);
      return s === "-0" ? -0 : Number(s);
    }
    case 1:
      return undefined;
    case 2:
      return EMPTY;
    case 3:
      return natives.program;
    case 4: {
      const port = natives.ports.get(getFragStr(image, words[poolReadPos++]));
      return port === undefined ? DECODE_FAILED_REF : port.run;
    }
    case 5: {
      const name = getFragStr(image, words[poolReadPos++]);
      let field = FIELDS_BY_NAME.get(name) ?? customFieldsByName.get(name);
      if (field === undefined) {
        field = createField(name);
        customFieldsByName.set(name, field);
      }
      return field;
    }
    case 6: {
      const idx = words[poolReadPos++];
      const isConst = words[poolReadPos++] === 1;
      return new NLocalBase(idx, isConst);
    }
    case 7: {
      const isStrict = words[poolReadPos++] === 1;
      const base = readBinaryPoolRef(image, natives);
      if (base === DECODE_FAILED_REF) return DECODE_FAILED_REF;
      const name = readBinaryPoolRef(image, natives);
      if (name === DECODE_FAILED_REF) return DECODE_FAILED_REF;
      const thisVal = readBinaryPoolRef(image, natives);
      if (thisVal === DECODE_FAILED_REF) return DECODE_FAILED_REF;
      return new NRef(base as NRef["base"], name as NativeValue, isStrict, thisVal as NativeValue);
    }
    case 8: {
      const key = getFragStr(image, words[poolReadPos++]);
      const arity = words[poolReadPos++];
      const slot: LazyFragmentSlot = {
        fragment: undefined,
        natives,
        key,
        reps: getLazyReps(arity),
      };
      return slot;
    }
    case 9: {
      const key = getFragStr(image, words[poolReadPos++]);
      const savedPos = poolReadPos;
      const callee = getFragment(natives, key);
      poolReadPos = savedPos;
      return callee === null ? DECODE_FAILED_REF : callee;
    }
    case 10: {
      const len = words[poolReadPos++];
      // eslint-disable-next-line unicorn/no-new-array
      const items = new Array<unknown>(len);
      for (let i = 0; i < len; i++) {
        const item = readBinaryPoolRef(image, natives);
        if (item === DECODE_FAILED_REF) return DECODE_FAILED_REF;
        items[i] = item;
      }
      return items;
    }
    case 11:
      return createModelValue(getFragStr(image, words[poolReadPos++]));
    case 12: {
      const inner = readBinaryPoolRef(image, natives);
      return inner === DECODE_FAILED_REF ? DECODE_FAILED_REF : new Raw(inner as Value);
    }
    case 13:
      return stringToUnits(getFragStr(image, words[poolReadPos++]));
    case 14: {
      const len = words[poolReadPos++];
      // eslint-disable-next-line unicorn/no-new-array
      const range = new Array<Value>(len);
      for (let i = 0; i < len; i++) {
        const val = readBinaryPoolRef(image, natives);
        if (val === DECODE_FAILED_REF) return DECODE_FAILED_REF;
        range[i] = val as Value;
      }
      return createTuple(range);
    }
    case 15: {
      const len = words[poolReadPos++];
      const keyStart = poolReadPos;
      poolReadPos += len;
      // eslint-disable-next-line unicorn/no-new-array
      const entries = new Array<[string, Value]>(len);
      for (let i = 0; i < len; i++) {
        const val = readBinaryPoolRef(image, natives);
        if (val === DECODE_FAILED_REF) return DECODE_FAILED_REF;
        entries[i] = [getFragStr(image, words[keyStart + i]), val as Value];
      }
      return createRecord(entries);
    }
    case 16: {
      const len = words[poolReadPos++];
      // eslint-disable-next-line unicorn/no-new-array
      const dom = new Array<Value>(len);
      for (let i = 0; i < len; i++) {
        const d = readBinaryPoolRef(image, natives);
        if (d === DECODE_FAILED_REF) return DECODE_FAILED_REF;
        dom[i] = d as Value;
      }
      // eslint-disable-next-line unicorn/no-new-array
      const entries = new Array<[Value, Value]>(len);
      for (let i = 0; i < len; i++) {
        const r = readBinaryPoolRef(image, natives);
        if (r === DECODE_FAILED_REF) return DECODE_FAILED_REF;
        entries[i] = [dom[i], r as Value];
      }
      return createFunction(entries);
    }
    case 17:
      return EMPTY_SET;
    case 18: {
      const len = words[poolReadPos++];
      // eslint-disable-next-line unicorn/no-new-array
      const elems = new Array<Value>(len);
      for (let i = 0; i < len; i++) {
        const el = readBinaryPoolRef(image, natives);
        if (el === DECODE_FAILED_REF) return DECODE_FAILED_REF;
        elems[i] = el as Value;
      }
      return createEnumeratedSet(elems);
    }
    case 19:
      return new NObj(words[poolReadPos++]);
    case 20: {
      const id = words[poolReadPos++];
      const tla = readBinaryPoolRef(image, natives);
      return tla === DECODE_FAILED_REF ? DECODE_FAILED_REF : new NSym(id, tla as Value);
    }
    default:
      return DECODE_FAILED_REF;
  }
};

const decodeBinaryPoolRef = (
  image: BinaryFragmentsImage,
  poolId: number,
  natives: NativePorts,
): unknown => {
  const saved = poolReadPos;
  poolReadPos = image.poolOffsets[poolId];
  const result = readBinaryPoolRef(image, natives);
  poolReadPos = saved;
  return result;
};

const EMPTY_BYTES = new Uint8Array(0);
const compileBundleFactory: (body: string) => () => DirectRun[] = Object(Function);

const getNodeVm = (): typeof import("node:vm") | undefined => {
  const getBuiltin = (
    globalThis.process as
      | (NodeJS.Process & { getBuiltinModule?: (id: string) => unknown })
      | undefined
  )?.getBuiltinModule;
  if (typeof getBuiltin !== "function") return undefined;
  try {
    return getBuiltin("node:vm") as typeof import("node:vm") | undefined;
  } catch {
    return undefined;
  }
};

const initFragmentCacheState = (
  natives: NativePorts,
  cacheKey: string,
): FragmentCacheState | undefined => {
  if (!isDiskUnitCacheEnabled() || !natives.program.context.environment.isCodeGenerationAllowed) {
    return undefined;
  }
  const loaded = loadCompiledFragmentsImage(cacheKey);
  if (loaded !== undefined) {
    try {
      const vm = getNodeVm();
      const nodeVersion = globalThis.process?.version ?? "";
      let runs: DirectRun[];
      if (vm !== undefined) {
        const hasCachedData =
          loaded.nodeVersion === nodeVersion && loaded.v8CachedData.byteLength > 0;
        const script = new vm.Script(
          loaded.bundleJs,
          hasCachedData ? { cachedData: loaded.v8CachedData } : undefined,
        );
        runs = script.runInThisContext() as DirectRun[];
        if (!hasCachedData || script.cachedDataRejected) {
          registerFragmentCacheFlusher(() => {
            const v8CachedData = script.createCachedData();
            if (v8CachedData.byteLength > 0) {
              saveCompiledFragmentsCachedData(cacheKey, loaded, nodeVersion, v8CachedData);
            }
          });
        }
      } else {
        runs = compileBundleFactory(`return ${loaded.bundleJs}`)();
      }
      if (Array.isArray(runs)) {
        // eslint-disable-next-line unicorn/no-new-array
        const decodedRefPool = new Array<unknown>(loaded.poolOffsets.length).fill(
          UNDECODED_POOL_SLOT,
        );
        let loadedMeta: CachedProgramMeta | undefined;
        if (loaded.extraMetaJson.length > 0) {
          try {
            loadedMeta = JSON.parse(loaded.extraMetaJson) as CachedProgramMeta;
          } catch {
            loadedMeta = undefined;
          }
        }
        if (loadedMeta !== undefined && loadedMeta.domTables !== undefined) {
          cachedDomTablesByKey.set(cacheKey, loadedMeta.domTables);
        }
        return {
          cacheKey,
          loadedRuns: runs,
          loadedImage: loaded,
          decodedRefPool,
          recorder: undefined,
          loadedMeta,
          callDispatches: loadedMeta?.calls !== undefined ? new Map(loadedMeta.calls) : undefined,
          instantiationDispatches:
            loadedMeta?.instantiations !== undefined
              ? new Map(loadedMeta.instantiations)
              : undefined,
          iterationDispatches:
            loadedMeta?.iterations !== undefined ? new Map(loadedMeta.iterations) : undefined,
          bodyDispatches: loadedMeta?.bodies !== undefined ? new Map(loadedMeta.bodies) : undefined,
          declarationDispatches:
            loadedMeta?.declarations !== undefined ? new Map(loadedMeta.declarations) : undefined,
        };
      }
    } catch {
      // Corrupt cache; fall back to normal compilation.
    }
  }
  const recorder: FragmentCacheRecorder = {
    cacheKey,
    templateIds: new Map(),
    templateSources: [],
    refPool: [],
    refKeyIds: new Map(),
    refObjIds: new Map(),
    records: [],
    recordedKeys: new Set(),
    portKeyByRun: undefined,
    meta: {},
    flushed: false,
  };
  const collectDenseKeys = (arr: (string | null)[]): [number, string | null][] => {
    const out: [number, string | null][] = [];
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] !== undefined) out.push([i, arr[i]]);
    }
    return out;
  };
  registerFragmentCacheFlusher(() => {
    if (recorder.flushed || recorder.records.length === 0) return;
    recorder.flushed = true;
    const bundleJs = `[\n${recorder.templateSources.join(",\n")}\n]`;
    const meta: CachedProgramMeta = { ...recorder.meta };
    const callEntries = collectDenseKeys(natives.callKeys);
    if (callEntries.length > 0) meta.calls = callEntries;
    const instEntries = collectDenseKeys(natives.instantiationKeys);
    if (instEntries.length > 0) meta.instantiations = instEntries;
    const iterEntries = collectDenseKeys(natives.iterationKeys);
    if (iterEntries.length > 0) meta.iterations = iterEntries;
    const bodyEntries = collectDenseKeys(natives.bodyKeys);
    if (bodyEntries.length > 0) meta.bodies = bodyEntries;
    if (natives.declarationKeys.size > 0) meta.declarations = [...natives.declarationKeys];
    if (recordedDomTablesByKey.has(recorder.cacheKey)) {
      meta.domTables = recordedDomTablesByKey.get(recorder.cacheKey);
    }
    saveCompiledFragmentsImage(recorder.cacheKey, {
      nodeVersion: "",
      refPool: recorder.refPool,
      fragments: recorder.records,
      bundleJs,
      v8CachedData: EMPTY_BYTES,
      extraMetaJson: JSON.stringify(meta),
    });
  });
  return {
    cacheKey,
    loadedRuns: undefined,
    loadedImage: undefined,
    decodedRefPool: undefined,
    recorder,
    loadedMeta: undefined,
    callDispatches: undefined,
    instantiationDispatches: undefined,
    iterationDispatches: undefined,
    bodyDispatches: undefined,
    declarationDispatches: undefined,
  };
};

const initFragmentCache = (
  natives: NativePorts,
  cacheKey: string,
): FragmentCacheState | undefined => {
  const existing = natives.fragmentCache;
  if (existing !== undefined) return existing.cacheKey === cacheKey ? existing : undefined;
  const state = initFragmentCacheState(natives, cacheKey);
  if (state !== undefined) natives.fragmentCache = state;
  return state;
};

export const initProgramFragmentCache = (natives: NativePorts): CachedProgramMeta | undefined => {
  const cacheKey = natives.program.context.environment.programCodeCacheKey;
  if (cacheKey === undefined) return undefined;
  return initFragmentCache(natives, cacheKey)?.loadedMeta;
};

export const recordProgramFragmentMeta = (
  natives: NativePorts,
  patch: Partial<CachedProgramMeta>,
): void => {
  const recorder = natives.fragmentCache?.recorder;
  if (recorder !== undefined) Object.assign(recorder.meta, patch);
};

const hydrateCachedFragment = (
  natives: NativePorts,
  fragIdx: number,
  runs: DirectRun[],
  image: BinaryFragmentsImage,
  decodedPool: unknown[],
): Fragment | undefined => {
  const base = fragIdx * 6;
  const meta = image.fragMeta;
  const run = runs[meta[base + 5]];
  const rep = CACHE_REPS[meta[base + 1]];
  if (run === undefined || rep === undefined) return undefined;
  const refStart = image.fragRefOffsets[fragIdx];
  const refEnd = image.fragRefOffsets[fragIdx + 1];
  const refCount = refEnd - refStart;
  // eslint-disable-next-line unicorn/no-new-array
  const refs = new Array<unknown>(refCount);
  const refSlots = image.fragRefSlots;
  for (let i = 0; i < refCount; i++) {
    const slot = refSlots[refStart + i];
    if (slot >= 0) {
      let decoded = decodedPool[slot];
      if (decoded === UNDECODED_POOL_SLOT) {
        decoded = decodeBinaryPoolRef(image, slot, natives);
        decodedPool[slot] = decoded;
      }
      if (decoded === DECODE_FAILED_REF) return undefined;
      refs[i] = decoded;
    } else if (slot >= -1027) {
      refs[i] = slot === -1 ? null : slot === -2 ? false : slot === -3 ? true : -4 - slot;
    } else {
      refs[i] = getFragStr(image, -(slot + 1028));
    }
  }
  const flags = meta[base + 4];
  return {
    rep,
    slotCount: meta[base + 2],
    arity: meta[base + 3],
    isCrossing: (flags & 1) !== 0,
    isLoop: (flags & 2) !== 0,
    refs,
    run,
  };
};

const getEncodedRefKey = (encoded: EncodedFragmentRef): string => {
  if (typeof encoded !== "object" || encoded === null) return JSON.stringify(encoded);
  switch (encoded[0]) {
    case 1:
      return "[1]";
    case 2:
      return "[2]";
    case 3:
      return "[3]";
    case 4:
      return `4\0${encoded[1]}`;
    case 5:
      return `5\0${encoded[1]}`;
    case 6:
      return `6\0${encoded[1]}\0${encoded[2]}`;
    case 7: {
      const base = encoded[1];
      const name = encoded[2];
      const thisVal = encoded[4];
      if (
        Array.isArray(base) &&
        base[0] === 6 &&
        typeof name === "string" &&
        Array.isArray(thisVal) &&
        thisVal[0] === 2
      ) {
        return `7\0${base[1]}\0${base[2]}\0${name}\0${encoded[3]}`;
      }
      return JSON.stringify(encoded);
    }
    case 8:
      return `8\0${encoded[1]}\0${encoded[2]}`;
    case 9:
      return `9\0${encoded[1]}`;
    case 11:
      return `11\0${encoded[1]}`;
    case 13:
      return `13\0${encoded[1]}`;
    case 14: {
      const items = encoded[1];
      const len = items.length;
      if (len === 0) return "14\0";
      let allNums = true;
      for (let i = 0; i < len; i++) {
        if (typeof items[i] !== "number") {
          allNums = false;
          break;
        }
      }
      if (allNums) return `14n\0${items.join(",")}`;
      return JSON.stringify(encoded);
    }
    case 17:
      return "[17]";
    case 19:
      return `19\0${encoded[1]}`;
    default:
      return JSON.stringify(encoded);
  }
};

const recordCompiledFragment = (
  recorder: FragmentCacheRecorder,
  key: string,
  fragment: Fragment,
  source: string,
  natives: NativePorts,
): void => {
  if (recorder.flushed || recorder.recordedKeys.has(key)) return;
  const repCode = CACHE_REPS.indexOf(fragment.rep);
  if (repCode === -1) return;
  const refs = fragment.refs;
  // eslint-disable-next-line unicorn/no-new-array
  const encodedRefs = new Array<CachedFragmentRefSlot>(refs.length);
  const refObjIds = recorder.refObjIds;
  const refKeyIds = recorder.refKeyIds;
  const refPool = recorder.refPool;
  if (recorder.portKeyByRun === undefined) {
    const portKeyByRun = new Map<unknown, string>();
    for (const [portName, port] of natives.ports) {
      portKeyByRun.set(port.run, portName);
    }
    recorder.portKeyByRun = portKeyByRun;
  }
  const portKeyByRun = recorder.portKeyByRun;
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    if (
      typeof ref === "string" ||
      typeof ref === "boolean" ||
      ref === null ||
      (typeof ref === "number" && Number.isFinite(ref) && !Object.is(ref, -0))
    ) {
      encodedRefs[i] = ref;
      continue;
    }
    let poolId = refObjIds.get(ref);
    if (poolId === undefined) {
      const encoded = encodeFragmentRef(ref, natives, portKeyByRun);
      if (encoded === UNSERIALIZABLE_REF) return;
      const serializedKey = getEncodedRefKey(encoded);
      poolId = refKeyIds.get(serializedKey);
      if (poolId === undefined) {
        poolId = refPool.length;
        refPool.push(encoded);
        refKeyIds.set(serializedKey, poolId);
      }
      refObjIds.set(ref, poolId);
    }
    encodedRefs[i] = [poolId];
  }
  const fnSource = `function(${getParamNamesJs(fragment.arity)}${fragment.isLoop ? ",lB" : ""}){${source}\n}`;
  let tplIdx = recorder.templateIds.get(fnSource);
  if (tplIdx === undefined) {
    tplIdx = recorder.templateSources.length;
    recorder.templateIds.set(fnSource, tplIdx);
    recorder.templateSources.push(fnSource);
  }
  recorder.recordedKeys.add(key);
  recorder.records.push([
    key,
    repCode,
    fragment.slotCount,
    fragment.arity,
    (fragment.isCrossing ? 1 : 0) | (fragment.isLoop ? 2 : 0),
    tplIdx,
    encodedRefs,
  ]);
};

const compileStoredFragment = (
  natives: NativePorts,
  definition: Definition & { kind: "Operator" },
  stored: LazyStoredCode,
  accepted: NonNullable<LazyStoredCode["accepted"]>,
  tree: number,
  isLoop = false,
): { readonly fragment: Fragment; readonly source: string } => {
  if (!natives.program.context.environment.isCodeGenerationAllowed) {
    throw new TlaStepEngineFallback("a fragment where code generation isn't allowed");
  }
  const params = definition.params;
  if (params[0]?.name !== "s") throw new TlaStepEngineFallback("a fragment of no state");
  for (let i = 0; i < params.length; i++) {
    if (params[i].arity > 0) throw new TlaStepEngineFallback("an operator parameter");
  }
  const sc = getStoredCompiler(natives, stored, accepted);
  const code = sc.code;
  const defNode = stored.definitionNodes[tree];
  const defFirst = code.firsts[defNode];
  const unit: Unit = {
    natives,
    slotCount: 1,
    version: 0,
    versions: 0,
    entryFrameSlot: undefined,
    references: [],
    refIds: undefined,
    isCrossing: false,
    isLoop,
    functions: [],
    inlined: 0,
    branchDepth: 0,
    scopeUndoNames: [],
    scopeUndoPrev: [],
  };
  const savedUndo = sc.undoDepth;
  const savedEpoch = sc.currentEpoch;
  let nextEpoch = sc.nextEpoch + 1;
  if (nextEpoch >= 0x7fffffff) {
    sc.localEpoch.fill(0);
    nextEpoch = 1;
  }
  sc.nextEpoch = nextEpoch;
  sc.currentEpoch = nextEpoch;
  pushStoredLocal(sc, code.names[code.operands[defFirst]], 0, SC_REP_STATE, 0, 1);
  for (let i = 1; i < params.length; i++) {
    pushStoredLocal(sc, code.names[code.operands[defFirst + i]], unit.slotCount++, SC_REP_N, 0, 0);
  }
  let body: { rep: Rep; statements: string[]; js: string };
  try {
    body = compileStoredTopBody(sc, unit, stored.bodyNodes[tree]);
  } finally {
    unwindStoredLocals(sc, savedUndo);
    sc.currentEpoch = savedEpoch;
  }
  const frameSlot = unit.entryFrameSlot;
  const saving = frameSlot === undefined ? "" : `${getFrameSaving(frameSlot)}; `;
  const result = body.rep === "raw" ? `H.ft(H.tv(${body.js}))` : body.js;
  const localsDecl = buildLocalDeclsJs(params.length, unit.slotCount);
  const helpersSource = unit.functions.length === 0 ? "" : `${unit.functions.join("\n")}\n`;
  const statementsSource = body.statements.length === 0 ? "" : body.statements.join("");
  const selfLoop =
    isLoop && params.length === 4 && body.rep === "result" && frameSlot === undefined;
  const source = selfLoop
    ? `"use strict";${localsDecl}${helpersSource}for(;;){${statementsSource}var lR=${result};if(lR!==H.A)return lR;var lC=H.hc();if(lC.type!=="iterate"||--lB===0)return H.A;l1=lC.ctx;l3=lC.value;}`
    : `"use strict";${localsDecl}${helpersSource}${saving}${statementsSource}return ${result}`;
  const paramNames = selfLoop
    ? `${getParamNamesJs(params.length)},lB`
    : getParamNamesJs(params.length);
  const templateKey = `${params.length}${selfLoop ? "L" : ""}\0${source}`;
  const templates = natives.templates;
  let run = templates.get(templateKey);
  if (run === undefined) {
    run = sharedDirectRuns.get(templateKey);
    if (run === undefined) {
      run = compileDirectRun(paramNames, source);
      if (sharedDirectRuns.size >= MAX_SHARED_DIRECT_RUNS) {
        const oldest = sharedDirectRuns.keys().next().value;
        if (oldest !== undefined) sharedDirectRuns.delete(oldest);
      }
      sharedDirectRuns.set(templateKey, run);
    }
    templates.set(templateKey, run);
  }
  return {
    fragment: {
      rep: body.rep === "raw" ? "n" : body.rep,
      slotCount: unit.slotCount,
      arity: params.length,
      isCrossing: unit.isCrossing,
      isLoop: selfLoop,
      refs: unit.references,
      run,
    },
    source,
  };
};

export const getFragment = (natives: NativePorts, key: string, isLoop = false): Fragment | null => {
  const found = natives.fragments.get(key);
  if (found !== undefined) return found;
  const loadedCache = natives.fragmentCache;
  if (
    loadedCache?.loadedRuns !== undefined &&
    loadedCache.loadedImage !== undefined &&
    loadedCache.decodedRefPool !== undefined
  ) {
    const cachedIdx = lookupCachedFragmentIndex(loadedCache.loadedImage, key);
    if (cachedIdx !== -1) {
      const hydrated = hydrateCachedFragment(
        natives,
        cachedIdx,
        loadedCache.loadedRuns,
        loadedCache.loadedImage,
        loadedCache.decodedRefPool,
      );
      if (hydrated !== undefined) {
        fragmentKeyByObj.set(hydrated, key);
        natives.fragments.set(key, hydrated);
        return hydrated;
      }
    }
  }
  const definition = getTlaDefinition(natives.program, key);
  if (definition?.kind !== "Operator") return null;
  const rep =
    definition.isRecursive &&
    inferKind(
      natives.program,
      key,
      definition.params.map((_param, index): Kind => (index === 0 ? "state" : "value")),
    ) === "record"
      ? "record"
      : "result";
  const placeholder: Fragment = {
    rep,
    slotCount: 0,
    arity: 0,
    isCrossing: false,
    refs: [],
    run: () => ABRUPT,
  };
  fragmentKeyByObj.set(placeholder, key);
  natives.fragments.set(key, placeholder);
  let compiled: Fragment | null = null;
  let compiledSource: string | undefined;
  let activeRecorder: FragmentCacheRecorder | undefined;
  const lazy = getLazyStoredBody(definition);
  if (lazy !== undefined && lazy.stored.accepted !== undefined) {
    const cacheKey = lazy.stored.cacheKey;
    const cacheState = cacheKey !== undefined ? initFragmentCache(natives, cacheKey) : undefined;
    if (
      cacheState?.loadedRuns !== undefined &&
      cacheState.loadedImage !== undefined &&
      cacheState.decodedRefPool !== undefined
    ) {
      const cachedIdx = lookupCachedFragmentIndex(cacheState.loadedImage, key);
      if (cachedIdx !== -1) {
        const hydrated = hydrateCachedFragment(
          natives,
          cachedIdx,
          cacheState.loadedRuns,
          cacheState.loadedImage,
          cacheState.decodedRefPool,
        );
        if (hydrated !== undefined) compiled = hydrated;
      }
    }
    if (compiled === null) {
      activeRecorder = cacheState?.recorder;
      try {
        const result = compileStoredFragment(
          natives,
          definition,
          lazy.stored,
          lazy.stored.accepted,
          lazy.tree,
          isLoop,
        );
        compiled = result.fragment;
        compiledSource = result.source;
      } catch (error) {
        if (!(error instanceof TlaStepEngineFallback)) throw error;
        addCount(counts.fallbacks, `native: ${key}: ${error.message}`);
      }
      if (
        compiled !== null &&
        compiled.rep !== rep &&
        storedReferencesOperator(
          getStoredCompiler(natives, lazy.stored, lazy.stored.accepted),
          lazy.stored.bodyNodes[lazy.tree],
          key,
        )
      ) {
        compiled = null;
      }
    }
  } else {
    const definitionBody = getFastDefinitionBody(natives, definition);
    try {
      compiled = compileFragment(natives, key, definition, definitionBody);
    } catch (error) {
      if (!(error instanceof TlaStepEngineFallback)) throw error;
      addCount(counts.fallbacks, `native: ${key}: ${error.message}`);
    }
    if (compiled !== null && compiled.rep !== rep && referencesOperator(definitionBody, key)) {
      compiled = null;
    }
  }
  if (compiled === null) {
    natives.fragments.set(key, null);
    return null;
  }
  placeholder.rep = compiled.rep;
  placeholder.slotCount = compiled.slotCount;
  placeholder.arity = compiled.arity;
  placeholder.isCrossing = compiled.isCrossing;
  placeholder.isLoop = compiled.isLoop;
  placeholder.refs = compiled.refs;
  placeholder.run = compiled.run;
  natives.fragments.set(key, placeholder);
  if (activeRecorder !== undefined && compiledSource !== undefined) {
    recordCompiledFragment(activeRecorder, key, placeholder, compiledSource, natives);
  }
  return placeholder;
};

const MAX_SHARED_DIRECT_RUNS = 16384;
const sharedDirectRuns = new Map<string, DirectRun>();
const compileDirectRun: (args: string, body: string) => DirectRun = Object(Function);

const compileFragment = (
  natives: NativePorts,
  _key: string,
  definition: Definition & { kind: "Operator" },
  definitionBody: Expression,
): Fragment => {
  if (!natives.program.context.environment.isCodeGenerationAllowed) {
    throw new TlaStepEngineFallback("a fragment where code generation isn't allowed");
  }
  const unit: Unit = {
    natives,
    slotCount: 1,
    version: 0,
    versions: 0,
    entryFrameSlot: undefined,
    references: [],
    refIds: undefined,
    isCrossing: false,
    isLoop: false,
    functions: [],
    inlined: 0,
    branchDepth: 0,
    scopeUndoNames: [],
    scopeUndoPrev: [],
  };
  const scope = getParamScope(unit, definition);
  const body = compileTopBody(unit, scope, definitionBody);
  const arity = definition.params.length;
  const frameSlot = unit.entryFrameSlot;
  const saving = frameSlot === undefined ? "" : `${getFrameSaving(frameSlot)}; `;
  const result = body.rep === "raw" ? `H.ft(H.tv(${body.js}))` : body.js;
  const localsDecl = buildLocalDeclsJs(arity, unit.slotCount);
  const helpersSource = unit.functions.length === 0 ? "" : `${unit.functions.join("\n")}\n`;
  const statementsSource = body.statements.length === 0 ? "" : body.statements.join("");
  const source = `"use strict";${localsDecl}${helpersSource}${saving}${statementsSource}return ${result}`;
  const paramNames = getParamNamesJs(arity);
  const templateKey = `${arity}\0${source}`;
  const templates = natives.templates;
  let run = templates.get(templateKey);
  if (run === undefined) {
    run = sharedDirectRuns.get(templateKey);
    if (run === undefined) {
      run = compileDirectRun(paramNames, source);
      if (sharedDirectRuns.size >= MAX_SHARED_DIRECT_RUNS) {
        const oldest = sharedDirectRuns.keys().next().value;
        if (oldest !== undefined) sharedDirectRuns.delete(oldest);
      }
      sharedDirectRuns.set(templateKey, run);
    }
    templates.set(templateKey, run);
  }
  return {
    rep: body.rep === "raw" ? "n" : body.rep,
    slotCount: unit.slotCount,
    arity,
    isCrossing: unit.isCrossing,
    refs: unit.references,
    run,
  };
};

export const getCode = (natives: NativePorts, id: number) => {
  const cached = natives.calls[id];
  if (cached !== undefined) return cached;
  return getDispatched(
    natives,
    natives.calls,
    natives.callKeys,
    "ProgramCallCode@ProgramCode",
    [0, 0, 0, 0, id],
    id,
  );
};

export const getHookFragment = (natives: NativePorts, hook: string, args: Value[], id: number) => {
  if (hook === "ProgramRunBody@ProgramCode") {
    const cached = natives.bodies[id];
    if (cached !== undefined) return cached;
    return getDispatched(natives, natives.bodies, natives.bodyKeys, hook, args, id);
  }
  const found = natives.declarations.get(id);
  if (found !== undefined) return found;
  const cachedKey = lookupCachedDispatch(natives, hook, id);
  const key = cachedKey !== undefined ? cachedKey : resolveDispatch(natives, hook, args);
  natives.declarationKeys.set(id, key);
  const fragment = key === null ? null : getFragment(natives, key);
  natives.declarations.set(id, fragment);
  return fragment;
};

export const runFragment = (fragment: Fragment, args: NativeValue[]) => {
  switch (args.length) {
    case 0:
      return fragment.run(HELPERS, fragment.refs, STATE);
    case 1:
      return fragment.run(HELPERS, fragment.refs, STATE, args[0]);
    case 2:
      return fragment.run(HELPERS, fragment.refs, STATE, args[0], args[1]);
    case 3:
      return fragment.run(HELPERS, fragment.refs, STATE, args[0], args[1], args[2]);
    case 4:
      return fragment.run(HELPERS, fragment.refs, STATE, args[0], args[1], args[2], args[3]);
    default:
      return fragment.run(HELPERS, fragment.refs, STATE, ...args);
  }
};

export const runInstantiate = (natives: NativePorts, context: NativeValue, id: number) => {
  const cached = natives.instantiations[id];
  const fragment =
    cached !== undefined
      ? cached
      : getDispatched(
          natives,
          natives.instantiations,
          natives.instantiationKeys,
          "ProgramInstantiateCode@ProgramCode",
          [0, 0, id],
          id,
        );
  if (fragment === null) {
    const key = natives.instantiationKeys[id];
    if (key !== null && key !== undefined) {
      const target = getTlaDefinition(natives.program, key);
      if (target?.kind === "Operator" && target.params.length === 2) {
        return crossResult(natives.program, key, ["state", "n"], [STATE, context]);
      }
    }
    return crossResult(
      natives.program,
      "ProgramInstantiateCode@ProgramCode",
      ["state", "n", "raw"],
      [STATE, context, id],
    );
  }
  return fragment.rep === "result"
    ? (fragment.run(HELPERS, fragment.refs, STATE, context, id) as NativeValue | typeof ABRUPT)
    : toResult(fragment.run(HELPERS, fragment.refs, STATE, context, id));
};

export const runCode = (
  natives: NativePorts,
  id: number,
  func: NativeValue,
  context: NativeValue,
  args: NativeValue[],
) => {
  const cached = natives.calls[id];
  const fragment =
    cached !== undefined
      ? cached
      : getDispatched(
          natives,
          natives.calls,
          natives.callKeys,
          "ProgramCallCode@ProgramCode",
          [0, 0, 0, 0, id],
          id,
        );
  if (fragment === null) {
    const key = natives.callKeys[id];
    if (key !== null && key !== undefined) {
      const target = getTlaDefinition(natives.program, key);
      if (target?.kind === "Operator" && target.params.length === 4) {
        return crossResult(
          natives.program,
          key,
          ["state", "n", "n", "n"],
          [STATE, func, context, args],
        );
      }
    }
    return crossResult(
      natives.program,
      "ProgramCallCode@ProgramCode",
      ["state", "n", "n", "n", "raw"],
      [STATE, func, context, args, id],
    );
  }
  return fragment.rep === "result"
    ? (fragment.run(HELPERS, fragment.refs, STATE, func, context, args, id) as
        | NativeValue
        | typeof ABRUPT)
    : toResult(fragment.run(HELPERS, fragment.refs, STATE, func, context, args, id));
};

export const toResultTla = (state: Value, result: Slot): Value =>
  toResultRecord(state, getCompletion(result));

export const runLoop = (
  natives: NativePorts,
  initialContext: NativeValue,
  loop: Value,
  start: NativeValue,
): NativeValue | typeof ABRUPT => {
  const loopShape = typeof loop === "object" && loop.kind === "Function" ? loop.shape : 0;
  const idSlot = loopShape > 0 ? FIELDS.id.slots[loopShape] : -1;
  const loopId = getNumber(
    idSlot >= 0 ? (loop as FunctionValue).range[idSlot] : getField(loop, FIELDS.id),
  );
  const cached = natives.iterations[loopId];
  const fragment =
    cached !== undefined
      ? cached
      : getDispatched(
          natives,
          natives.iterations,
          natives.iterationKeys,
          "ProgramLoopIteration@ProgramCode",
          [0, 0, loop, 0],
          loopId,
          true,
        );
  const loopValue: NativeValue =
    loopShape > 0 &&
    FIELDS.type.slots[loopShape] < 0 &&
    FIELDS.lex.slots[loopShape] < 0 &&
    FIELDS.f.slots[loopShape] < 0
      ? loop
      : fromTla(loop);
  let context = initialContext;
  let value = start;
  let mark = FIRST_REPEAT_MARK - 1;
  let remaining = (1 << FIRST_REPEAT_MARK) - 1;
  let before: Value | undefined;
  const directKey = fragment === null ? natives.iterationKeys[loopId] : null;
  const directTarget =
    directKey !== null && directKey !== undefined
      ? getTlaDefinition(natives.program, directKey)
      : undefined;
  const crossKey =
    directKey !== null &&
    directKey !== undefined &&
    directTarget?.kind === "Operator" &&
    directTarget.params.length === 4
      ? directKey
      : "ProgramLoopIteration@ProgramCode";
  const isLoopFrag = fragment !== null && fragment.isLoop === true;
  const isDirectResult = fragment !== null && fragment.rep === "result";
  for (;;) {
    const result: NativeValue | typeof ABRUPT =
      fragment === null
        ? crossResult(
            natives.program,
            crossKey,
            ["state", "n", "raw", "n"],
            [STATE, context, loop, value],
          )
        : isLoopFrag
          ? (fragment.run(HELPERS, fragment.refs, STATE, context, loopValue, value, remaining) as
              | NativeValue
              | typeof ABRUPT)
          : isDirectResult
            ? (fragment.run(HELPERS, fragment.refs, STATE, context, loopValue, value) as
                | NativeValue
                | typeof ABRUPT)
            : toResult(fragment.run(HELPERS, fragment.refs, STATE, context, loopValue, value));
    if (result !== ABRUPT) return result;
    const completion = registers.nativeHeap.completion;
    if (completion.type !== "iterate") return ABRUPT;
    context = completion.ctx;
    value = completion.value;
    if (!isLoopFrag && --remaining !== 0) continue;
    const after = createTuple([registers.nativeHeap.materialize(), toTla(context), toTla(value)]);
    if (before !== undefined && valuesEqual(before, after)) {
      return crossResult(
        natives.program,
        "LoopFrom@ESRuntime",
        ["state", "n", "raw", "n", "raw"],
        [STATE, context, loop, value, mark],
      );
    }
    before = after;
    mark++;
    remaining = 2 ** mark;
  }
};
