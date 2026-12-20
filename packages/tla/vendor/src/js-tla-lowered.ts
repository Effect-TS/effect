import type { Expression } from "./ast";
import { type Context, type Environment, getStartupValue } from "./evaluate";
import { createField, createShape, FIELDS, type Field, type Shape } from "./step-engine/heap";
import { callTla } from "./step-engine/program";
import {
  createChangedFunction,
  createFunction,
  createSet,
  createSortedFunction,
  createTuple,
  findKeyPosition,
  getPageRecord,
  getSequenceElements,
  getSequenceLength,
  getShape,
  isCanonicalPage,
  isWrittenSlot,
  PAGE_SIZE,
  stringToUnits,
  TextUnits,
  toFiniteFunction,
  toFiniteSet,
  type FunctionValue,
  type Value,
  valuesEqual,
} from "./values";

const NAMED_BUCKET = -1;
const MAX_ARRAY_LENGTH = 65536;
const MAX_LOWER_DEPTH = 64;
const INDEX_LIMIT = [52, 50, 57, 52, 57, 54, 55, 50, 57, 53];

const EMPTY_TUPLE = createTuple([]);
const TRUE_FIELD = createField("value");
const NODES_FIELD = createField("nodes");
const TIME_FIELD = createField("time");
const VALS_FIELD = createField("vals");
const KEYS_FIELD = createField("keys");
const PROPS_FIELD = createField("props");
const PROTO_FIELD = createField("proto");
const PRIVS_FIELD = createField("privs");
const SLOTS_FIELD = createField("slots");
const NONE_FIELD = createField("none");
const RANDOM_KEYS_FIELD = createField("randomKeys");
const MAP_DATA_FIELD = createField("mapData");
const SET_DATA_FIELD = createField("setData");
const LENGTH_KEY = stringToUnits("length");

interface LoweredShapes {
  readonly stateVal: Shape;
  readonly valIds: Shape;
  readonly objRef: Shape;
  readonly strVal: Shape;
  readonly numVal: Shape;
  readonly intNum: Shape;
  readonly dataDesc: Shape;
  readonly objectRec: Shape;
  readonly noneSlots: Value;
  readonly setSlots: Shape;
  readonly mapSlots: Shape;
  readonly mapEntry: Shape;
  readonly lsym: Shape;
  readonly lsymObj: Shape;
  readonly lsymSet: Shape;
  readonly lsymMap: Shape;
  readonly lobj: Shape;
  readonly larray: Shape;
  readonly lset: Shape;
  readonly lmap: Shape;
  readonly lengthStringVal: Value;
}

const createLoweredShapes = (): LoweredShapes => {
  const strVal = createShape(["type", "value"]);
  return {
    stateVal: createShape(["s", "v"]),
    valIds: createShape(["v", "ids"]),
    objRef: createShape(["type", "id"]),
    strVal,
    numVal: strVal,
    intNum: createShape(["k", "neg", "i", "m", "e"]),
    dataDesc: createShape(["value", "writable", "get", "set", "enumerable", "configurable"]),
    objectRec: createShape(["proto", "ext", "props", "keys", "class", "slots", "privs"]),
    noneSlots: createShape(["none"])([true]),
    setSlots: createShape(["setData"]),
    mapSlots: createShape(["mapData"]),
    mapEntry: createShape(["key", "value"]),
    lsym: strVal,
    lsymObj: createShape(["type", "vals"]),
    lsymSet: createShape(["type", "elems"]),
    lsymMap: createShape(["type", "vals"]),
    lobj: createShape(["type", "keys", "vals"]),
    larray: createShape(["type", "elems"]),
    lset: createShape(["type", "elems"]),
    lmap: createShape(["type", "keys", "vals"]),
    lengthStringVal: strVal(["string", LENGTH_KEY]),
  };
};

const isRecordValue = (value: Value | undefined): value is FunctionValue =>
  value !== undefined &&
  typeof value === "object" &&
  value.kind === "Function" &&
  value.functionClass === "record";

const isFunctionValue = (value: Value | undefined): value is FunctionValue =>
  typeof value === "object" && value.kind === "Function";

const findFieldIndex = (domain: Value[], name: string) => {
  for (let index = 0; index < domain.length; index++) {
    if (domain[index] === name) return index;
  }
  return -1;
};

const getFieldIndex = (record: FunctionValue, field: Field) =>
  getShape(record) > 0 ? field.slots[record.shape] : findFieldIndex(record.domain, field.name);

const getRecordField = (record: Value | undefined, field: Field): Value | undefined => {
  if (record === undefined || typeof record !== "object" || record.kind !== "Function") {
    return undefined;
  }
  const index = getFieldIndex(record, field);
  return index === -1 ? undefined : record.range[index];
};

const getPageLength = (page: Value): number => {
  if (isCanonicalPage(page)) return page.domain.length;
  const elements = getSequenceElements(page);
  return elements === undefined ? -1 : elements.length;
};

const getPageSlot = (page: Value, slot: number): Value | undefined => {
  if (isCanonicalPage(page)) return getPageRecord(page, slot);
  const elements = getSequenceElements(page);
  return elements === undefined ? undefined : elements[slot];
};

const getHeapRecord = (heap: Value, index: number): Value | undefined => {
  const pagesValue = getRecordField(heap, FIELDS.pages);
  if (pagesValue === undefined) return undefined;
  const pages = getSequenceElements(pagesValue);
  if (pages === undefined) return undefined;
  const pageIndex = Math.floor((index - 1) / PAGE_SIZE);
  const page = pages[pageIndex];
  if (page === undefined) return undefined;
  return getPageSlot(page, (index - 1) % PAGE_SIZE);
};

const getUnitsLength = (value: Value): number | undefined =>
  value instanceof TextUnits ? value.length : getSequenceLength(value);

const isUnitsEqual = (left: Value, right: Value): boolean => {
  if (left === right) return true;
  if (left instanceof TextUnits && right instanceof TextUnits) return left.text === right.text;
  const leftLength = getUnitsLength(left);
  const rightLength = getUnitsLength(right);
  if (leftLength === undefined || leftLength !== rightLength) return false;
  const leftElements = getSequenceElements(left);
  const rightElements = getSequenceElements(right);
  if (leftElements === undefined || rightElements === undefined) return false;
  for (let index = 0; index < leftLength; index++) {
    if (leftElements[index] !== rightElements[index]) return false;
  }
  return true;
};

const isArrayIndexUnits = (units: Value[]): boolean => {
  const length = units.length;
  if (length === 0 || length > INDEX_LIMIT.length) return false;
  const first = units[0];
  if (typeof first !== "number") return false;
  if (length > 1 && first === 48) return false;
  for (let index = 0; index < length; index++) {
    const code = units[index];
    if (typeof code !== "number" || code < 48 || code > 57) return false;
  }
  if (length === INDEX_LIMIT.length) {
    for (let index = 0; index < length; index++) {
      const code = units[index];
      if (typeof code !== "number") return false;
      if (code !== INDEX_LIMIT[index]) return code < INDEX_LIMIT[index];
    }
    return false;
  }
  return true;
};

const unitsToArrayIndex = (units: Value[]): number => {
  let result = 0;
  for (let index = 0; index < units.length; index++) {
    const code = units[index];
    if (typeof code !== "number") return -1;
    result = result * 10 + (code - 48);
  }
  return result;
};

const getPropBucketForUnits = (units: Value[]): number => {
  if (!isArrayIndexUnits(units)) return NAMED_BUCKET;
  const length = units.length;
  if (length <= 2) return 0;
  let bucket = 0;
  for (let index = 0; index < length - 2; index++) {
    const code = units[index];
    if (typeof code !== "number") return NAMED_BUCKET;
    bucket = bucket * 10 + (code - 48);
  }
  return bucket;
};

const getPropBucketForUnitsValue = (unitsVal: Value): number | undefined => {
  const length = getUnitsLength(unitsVal);
  if (length === undefined) return undefined;
  if (length === 0 || length > INDEX_LIMIT.length) return NAMED_BUCKET;
  const units = getSequenceElements(unitsVal);
  return units === undefined ? undefined : getPropBucketForUnits(units);
};

const isArrayIndexUnitsValue = (unitsVal: Value): boolean | undefined => {
  const length = getUnitsLength(unitsVal);
  if (length === undefined) return undefined;
  if (length === 0 || length > INDEX_LIMIT.length) return false;
  const units = getSequenceElements(unitsVal);
  return units === undefined ? undefined : isArrayIndexUnits(units);
};

const getArrayIndexFromUnitsValue = (unitsVal: Value): number => {
  const length = getUnitsLength(unitsVal);
  if (length === undefined || length === 0 || length > INDEX_LIMIT.length) return -1;
  const units = getSequenceElements(unitsVal);
  if (units === undefined || !isArrayIndexUnits(units)) return -1;
  return unitsToArrayIndex(units);
};

const unitsToKeyString = (units: Value[]): string | undefined => {
  let text = "";
  for (let index = 0; index < units.length; index++) {
    const code = units[index];
    if (typeof code !== "number") return undefined;
    text += String.fromCharCode(code);
  }
  return text;
};

const comparePagePrefix = (
  basePage: Value,
  statePage: Value,
  count: number,
  skipSlot: number,
): boolean => {
  if (basePage === statePage) return true;
  const isDerived =
    isCanonicalPage(basePage) &&
    isCanonicalPage(statePage) &&
    statePage.sources === basePage.sources &&
    basePage.writtenSlots === undefined;
  if (
    !isDerived &&
    skipSlot === -1 &&
    getPageLength(basePage) === count &&
    getPageLength(statePage) === count
  ) {
    return valuesEqual(basePage, statePage);
  }
  const baseElements = isCanonicalPage(basePage) ? undefined : getSequenceElements(basePage);
  const stateElements = isCanonicalPage(statePage) ? undefined : getSequenceElements(statePage);
  for (let slot = 0; slot < count; slot++) {
    if (slot === skipSlot) continue;
    if (isDerived && !isWrittenSlot(statePage, slot)) continue;
    const baseRecord = isCanonicalPage(basePage)
      ? getPageRecord(basePage, slot)
      : baseElements?.[slot];
    const stateRecord = isCanonicalPage(statePage)
      ? getPageRecord(statePage, slot)
      : stateElements?.[slot];
    if (baseRecord === undefined || stateRecord === undefined) return false;
    if (baseRecord !== stateRecord && !valuesEqual(baseRecord, stateRecord)) return false;
  }
  return true;
};

const checkBaseStateFieldsAndHeaps = (
  base: FunctionValue,
  envId: number,
  state: FunctionValue,
): boolean | undefined => {
  if (base.domain.length !== state.domain.length) return false;
  for (let index = 0; index < base.domain.length; index++) {
    const field = base.domain[index];
    if (state.domain[index] !== field) return false;
    if (
      field === "objs" ||
      field === "envs" ||
      field === "envsHeld" ||
      field === "written" ||
      field === "writeMark" ||
      field === "out"
    ) {
      continue;
    }
    const baseField = base.range[index];
    const stateField = state.range[index];
    if (baseField !== stateField && !valuesEqual(baseField, stateField)) return false;
  }
  const baseEnvs = getRecordField(base, FIELDS.envs);
  const stateEnvs = getRecordField(state, FIELDS.envs);
  if (baseEnvs === undefined || stateEnvs === undefined) return undefined;
  const baseEnvSize = getRecordField(baseEnvs, FIELDS.size);
  const stateEnvSize = getRecordField(stateEnvs, FIELDS.size);
  if (typeof baseEnvSize !== "number" || typeof stateEnvSize !== "number") return undefined;
  if (stateEnvSize < baseEnvSize) return undefined;
  const baseEnvPagesValue = getRecordField(baseEnvs, FIELDS.pages);
  const stateEnvPagesValue = getRecordField(stateEnvs, FIELDS.pages);
  if (baseEnvPagesValue === undefined || stateEnvPagesValue === undefined) return undefined;
  const baseEnvPages = getSequenceElements(baseEnvPagesValue);
  const stateEnvPages = getSequenceElements(stateEnvPagesValue);
  if (baseEnvPages === undefined || stateEnvPages === undefined) return undefined;
  const skipPage = Math.floor((envId - 1) / PAGE_SIZE);
  const skipSlot = (envId - 1) % PAGE_SIZE;
  for (let pageIdx = 0; pageIdx * PAGE_SIZE < baseEnvSize; pageIdx++) {
    const basePage = baseEnvPages[pageIdx];
    const statePage = stateEnvPages[pageIdx];
    if (basePage === undefined || statePage === undefined) return undefined;
    if (basePage === statePage) continue;
    const count = Math.min(PAGE_SIZE, baseEnvSize - pageIdx * PAGE_SIZE);
    if (getPageLength(statePage) < count) return undefined;
    if (!comparePagePrefix(basePage, statePage, count, pageIdx === skipPage ? skipSlot : -1)) {
      return false;
    }
  }
  const baseObjs = getRecordField(base, FIELDS.objs);
  const stateObjs = getRecordField(state, FIELDS.objs);
  if (baseObjs === undefined || stateObjs === undefined) return undefined;
  const baseObjPagesValue = getRecordField(baseObjs, FIELDS.pages);
  const stateObjPagesValue = getRecordField(stateObjs, FIELDS.pages);
  if (baseObjPagesValue === undefined || stateObjPagesValue === undefined) return undefined;
  const baseObjPages = getSequenceElements(baseObjPagesValue);
  const stateObjPages = getSequenceElements(stateObjPagesValue);
  if (baseObjPages === undefined || stateObjPages === undefined) return undefined;
  if (stateObjPages.length < baseObjPages.length) return undefined;
  for (let pageIdx = 0; pageIdx < baseObjPages.length; pageIdx++) {
    const basePage = baseObjPages[pageIdx];
    const statePage = stateObjPages[pageIdx];
    if (basePage === statePage) continue;
    const baseLength = getPageLength(basePage);
    const stateLength = getPageLength(statePage);
    if (baseLength < 0 || stateLength < baseLength) return undefined;
    if (!comparePagePrefix(basePage, statePage, baseLength, -1)) return false;
  }
  return true;
};

export const isBaseKept = (
  base: Value,
  envId: Value,
  state: Value,
  environment: Value,
): boolean | undefined => {
  if (!isRecordValue(base) || !isRecordValue(state) || typeof envId !== "number") return undefined;
  const baseEnvs = getRecordField(base, FIELDS.envs);
  if (baseEnvs === undefined) return undefined;
  const baseEnv = getHeapRecord(baseEnvs, envId);
  if (baseEnv === undefined) return undefined;
  if (environment !== baseEnv && !valuesEqual(environment, baseEnv)) return false;
  return checkBaseStateFieldsAndHeaps(base, envId, state);
};

interface BindingInfo {
  readonly name: string;
  readonly field: Field;
  readonly unitsKey: FunctionValue;
  readonly envSlot: number;
  readonly baseBinding: FunctionValue;
  readonly valueSlot: number;
}

interface LoweredMeta {
  readonly shapes: LoweredShapes;
  readonly base: FunctionValue;
  readonly modelEnvId: number;
  readonly baseEnv: FunctionValue;
  readonly baseEnvB: FunctionValue;
  readonly baseEnvBFieldIndex: number;
  readonly baseEnvs: FunctionValue;
  readonly baseEnvsFieldIndex: number;
  readonly baseObjs: FunctionValue;
  readonly baseObjsFieldIndex: number;
  readonly baseEnvsHeldFieldIndex: number;
  readonly baseObjsSize: number;
  readonly baseObjsPages: Value[];
  readonly baseObjsPagesFieldIndex: number;
  readonly baseObjsSizeFieldIndex: number;
  readonly baseEnvsSize: number;
  readonly baseEnvsPages: Value[];
  readonly baseEnvsPagesFieldIndex: number;
  readonly envPageIndex: number;
  readonly envPageSlot: number;
  readonly baseTimeNodes: Value;
  readonly baseRealm: Value;
  readonly objectProto: Value;
  readonly arrayProto: Value;
  readonly setProto: Value;
  readonly mapProto: Value;
  readonly isSetProtoPlain: boolean;
  readonly isMapProtoPlain: boolean;
  readonly undefinedVal: Value;
  readonly trueVal: Value;
  readonly falseVal: Value;
  readonly absentVal: Value;
  readonly emptyVal: Value;
  readonly hasSymmetric: boolean;
  readonly maxSymLength: number;
  readonly symOrder: Value[];
  readonly symToUnits: Map<Value, Value>;
  readonly unitsStrToSym: Map<string, Value>;
  readonly bindings: BindingInfo[] | undefined;
  readonly bindingEnvSlotMask: Uint8Array | undefined;
  readonly modelShape: Shape | undefined;
  readonly modelFieldIndexes: number[] | undefined;
}

const getStartup = (environment: Environment, key: string): Value | undefined => {
  const definition = environment.definitions.get(key) ?? environment.replacedDefinitions.get(key);
  if (definition?.kind !== "Operator" || definition.params.length > 0) return undefined;
  return getStartupValue(definition, environment);
};

const getIntrinsicsFromState = (state: Value): Value | undefined =>
  getRecordField(state, FIELDS.realm);

const getIntrinsic = (
  intrinsics: Value,
  name: string,
  shapes: LoweredShapes,
): Value | undefined => {
  if (!isFunctionValue(intrinsics)) return undefined;
  const position = findKeyPosition(intrinsics, name);
  if (position === -1) return undefined;
  const id = intrinsics.range[position];
  return typeof id === "number" ? shapes.objRef(["object", id]) : undefined;
};

const isPlainCtorProto = (
  base: FunctionValue,
  ctorVal: Value | undefined,
  expectedProto: Value | undefined,
  absentVal: Value,
  shapes: LoweredShapes,
): boolean => {
  if (ctorVal === undefined || expectedProto === undefined) return false;
  if (getRecordField(ctorVal, FIELDS.type) !== "object") return false;
  const ctorId = getRecordField(ctorVal, FIELDS.id);
  if (typeof ctorId !== "number") return false;
  const baseObjs = getRecordField(base, FIELDS.objs);
  if (baseObjs === undefined) return false;
  const ctorObj = getHeapRecord(baseObjs, ctorId);
  if (ctorObj === undefined) return false;
  const props = getRecordField(ctorObj, PROPS_FIELD);
  if (!isFunctionValue(props)) return false;
  const namedPos = findKeyPosition(props, NAMED_BUCKET);
  if (namedPos === -1) return false;
  const named = props.range[namedPos];
  if (!isFunctionValue(named)) return false;
  const protoKey = shapes.strVal(["string", stringToUnits("prototype")]);
  const propPos = findKeyPosition(named, protoKey);
  if (propPos === -1) return false;
  const desc = named.range[propPos];
  if (
    getRecordField(desc, FIELDS.get) !== absentVal ||
    getRecordField(desc, FIELDS.set) !== absentVal
  ) {
    return false;
  }
  const protoVal = getRecordField(desc, TRUE_FIELD);
  return protoVal !== undefined && valuesEqual(protoVal, expectedProto);
};

const extractBindingNamesFromModelState = (body: Expression): string[] | undefined => {
  if (body.kind !== "Let" || body.definitions.length === 0) return undefined;
  const names: string[] = [];
  for (let index = 0; index < body.definitions.length; index++) {
    const def = body.definitions[index];
    if (def.kind !== "Operator" || def.params.length !== 0) return undefined;
    if (def.body.kind !== "Apply" || def.body.args.length !== 2) return undefined;
    const argument = def.body.args[1];
    if (argument.kind !== "FieldAccess" || argument.record.kind !== "Identifier") return undefined;
    names.push(argument.field);
  }
  return names;
};

const isIdentifier = (expression: Expression, name: string): boolean =>
  expression.kind === "Identifier" && expression.name === name;

const isFieldAccessOf = (expression: Expression, target: string, field: string): boolean =>
  expression.kind === "FieldAccess" &&
  isIdentifier(expression.record, target) &&
  expression.field === field;

const hasOperatorBaseName = (operator: string, expected: string): boolean =>
  operator === expected || operator.startsWith(`${expected}@`);

const isLetCalling = (
  expression: Expression,
  bindingCount: number,
  callee: string,
  expectedArgumentCount: number,
): Expression | undefined => {
  if (expression.kind !== "Let" || expression.definitions.length !== bindingCount) return undefined;
  const body = expression.body;
  if (
    body.kind !== "Apply" ||
    !hasOperatorBaseName(body.operator, callee) ||
    body.args.length !== expectedArgumentCount
  ) {
    return undefined;
  }
  return body;
};

const isStandardMaterializeValue = (environment: Environment): boolean => {
  const definition =
    environment.replacedDefinitions.get("MaterializeValue@ProgramCode") ??
    environment.definitions.get("MaterializeValue@ProgramCode");
  if (definition === undefined) return true;
  if (definition.kind !== "Operator" || definition.params.length !== 2) return false;
  const stateParameter = definition.params[0].name;
  const valueParameter = definition.params[1].name;
  const body = definition.body;
  if (body.kind !== "Case" || body.arms.length !== 8 || body.other === undefined) return false;
  const expectedTags = [
    "lsymmetric",
    "lsymobject",
    "lsymset",
    "lsymmap",
    "lobject",
    "larray",
    "lset",
    "lmap",
  ];
  for (let index = 0; index < expectedTags.length; index++) {
    const condition = body.arms[index].condition;
    if (
      condition.kind !== "Apply" ||
      condition.operator !== "=" ||
      condition.args.length !== 2 ||
      !isFieldAccessOf(condition.args[0], valueParameter, "type") ||
      condition.args[1].kind !== "String" ||
      condition.args[1].value !== expectedTags[index]
    ) {
      return false;
    }
  }
  if (body.arms[0].body.kind !== "Record") return false;
  if (isLetCalling(body.arms[1].body, 2, "NewRecord", 2) === undefined) return false;
  if (isLetCalling(body.arms[2].body, 1, "NewSet", 2) === undefined) return false;
  if (isLetCalling(body.arms[3].body, 2, "NewMap", 2) === undefined) return false;
  if (isLetCalling(body.arms[4].body, 1, "NewRecord", 2) === undefined) return false;
  for (const [armIndex, builderName] of [
    [5, "NewArray"],
    [6, "NewSet"],
  ] as const) {
    const armBody = body.arms[armIndex].body;
    const call = isLetCalling(armBody, 1, builderName, 2);
    if (call === undefined || armBody.kind !== "Let" || call.kind !== "Apply") return false;
    const binding = armBody.definitions[0];
    if (
      binding.kind !== "Operator" ||
      binding.params.length !== 0 ||
      binding.body.kind !== "Apply" ||
      !hasOperatorBaseName(binding.body.operator, "MaterializeList") ||
      binding.body.args.length !== 2 ||
      !isIdentifier(binding.body.args[0], stateParameter) ||
      !isFieldAccessOf(binding.body.args[1], valueParameter, "elems") ||
      !isFieldAccessOf(call.args[0], binding.name, "s") ||
      !isFieldAccessOf(call.args[1], binding.name, "args")
    ) {
      return false;
    }
  }
  if (isLetCalling(body.arms[7].body, 2, "NewMap", 2) === undefined) return false;
  if (body.other.kind !== "Record" || body.other.fields.length !== 2) return false;
  return true;
};

const buildLoweredMeta = (context: Context): LoweredMeta | null => {
  const environment = context.environment;
  if (!isStandardMaterializeValue(environment)) return null;
  const base = getStartup(environment, "ModelBase@ProgramCode");
  const modelEnvId = getStartup(environment, "ModelEnv@ProgramCode");
  const undefinedVal = getStartup(environment, "Undefined@ESRuntime");
  const trueVal = getStartup(environment, "True@ESRuntime");
  const falseVal = getStartup(environment, "False@ESRuntime");
  const absentVal = environment.constants.get("Absent@ESRuntime");
  const emptyVal = environment.constants.get("Empty@ESRuntime");
  if (
    base === undefined ||
    !isRecordValue(base) ||
    typeof modelEnvId !== "number" ||
    undefinedVal === undefined ||
    trueVal === undefined ||
    falseVal === undefined ||
    absentVal === undefined ||
    emptyVal === undefined
  ) {
    return null;
  }
  const baseEnvsFieldIndex = getFieldIndex(base, FIELDS.envs);
  const baseObjsFieldIndex = getFieldIndex(base, FIELDS.objs);
  const baseEnvsHeldFieldIndex = getFieldIndex(base, FIELDS.envsHeld);
  if (baseEnvsFieldIndex === -1 || baseObjsFieldIndex === -1 || baseEnvsHeldFieldIndex === -1) {
    return null;
  }
  const baseEnvs = base.range[baseEnvsFieldIndex];
  const baseObjs = base.range[baseObjsFieldIndex];
  if (!isRecordValue(baseEnvs) || !isRecordValue(baseObjs)) return null;
  const baseEnv = getHeapRecord(baseEnvs, modelEnvId);
  if (baseEnv === undefined || !isRecordValue(baseEnv)) return null;
  const baseEnvBFieldIndex = getFieldIndex(baseEnv, FIELDS.b);
  if (baseEnvBFieldIndex === -1) return null;
  const baseEnvB = baseEnv.range[baseEnvBFieldIndex];
  if (!isFunctionValue(baseEnvB)) return null;
  const baseObjsSizeFieldIndex = getFieldIndex(baseObjs, FIELDS.size);
  const baseObjsPagesFieldIndex = getFieldIndex(baseObjs, FIELDS.pages);
  const baseEnvsPagesFieldIndex = getFieldIndex(baseEnvs, FIELDS.pages);
  if (
    baseObjsSizeFieldIndex === -1 ||
    baseObjsPagesFieldIndex === -1 ||
    baseEnvsPagesFieldIndex === -1
  ) {
    return null;
  }
  const baseObjsSize = baseObjs.range[baseObjsSizeFieldIndex];
  const baseObjsPages = getSequenceElements(baseObjs.range[baseObjsPagesFieldIndex]);
  const baseEnvsSize = getRecordField(baseEnvs, FIELDS.size);
  const baseEnvsPages = getSequenceElements(baseEnvs.range[baseEnvsPagesFieldIndex]);
  if (
    typeof baseObjsSize !== "number" ||
    baseObjsPages === undefined ||
    typeof baseEnvsSize !== "number" ||
    baseEnvsPages === undefined
  ) {
    return null;
  }
  const baseTime = getRecordField(base, TIME_FIELD);
  const baseTimeNodes = getRecordField(baseTime, NODES_FIELD);
  const baseRealm = getRecordField(base, FIELDS.realm);
  if (baseTimeNodes === undefined || baseRealm === undefined) {
    return null;
  }
  const shapes = createLoweredShapes();
  const objectProto = getIntrinsic(baseRealm, "ObjectPrototype", shapes);
  const arrayProto = getIntrinsic(baseRealm, "ArrayPrototype", shapes);
  const setProto = getIntrinsic(baseRealm, "SetPrototype", shapes);
  const mapProto = getIntrinsic(baseRealm, "MapPrototype", shapes);
  if (
    objectProto === undefined ||
    arrayProto === undefined ||
    setProto === undefined ||
    mapProto === undefined
  ) {
    return null;
  }
  const isSetProtoPlain = isPlainCtorProto(
    base,
    getIntrinsic(baseRealm, "Set", shapes),
    setProto,
    absentVal,
    shapes,
  );
  const isMapProtoPlain = isPlainCtorProto(
    base,
    getIntrinsic(baseRealm, "Map", shapes),
    mapProto,
    absentVal,
    shapes,
  );
  const symOrderValue = getStartup(environment, "SymmetricOrder@ProgramCode");
  const symOrder =
    symOrderValue === undefined ? [] : (getSequenceElements(symOrderValue) ?? undefined);
  if (symOrder === undefined) return null;
  const symToUnits = new Map<Value, Value>();
  const unitsStrToSym = new Map<string, Value>();
  let maxSymLength = 0;
  if (symOrder.length > 0) {
    const program = { context: { ...context, scope: undefined }, inferred: new Map() };
    for (let index = 0; index < symOrder.length; index++) {
      const symVal = symOrder[index];
      const units = callTla(program, "SymmetricUnits@ProgramCode", [symVal]);
      const elements = getSequenceElements(units);
      if (elements === undefined) return null;
      const keyStr = unitsToKeyString(elements);
      if (keyStr === undefined) return null;
      if (elements.length > maxSymLength) maxSymLength = elements.length;
      symToUnits.set(symVal, units);
      unitsStrToSym.set(keyStr, symVal);
    }
  }
  let bindings: BindingInfo[] | undefined;
  let bindingEnvSlotMask: Uint8Array | undefined;
  let modelShape: Shape | undefined;
  let modelFieldIndexes: number[] | undefined;
  const modelStateDef =
    environment.replacedDefinitions.get("ModelState@ProgramCode") ??
    environment.definitions.get("ModelState@ProgramCode");
  if (modelStateDef?.kind === "Operator" && modelStateDef.params.length === 1) {
    const names = extractBindingNamesFromModelState(modelStateDef.body);
    if (names !== undefined && names.length > 0) {
      const list: BindingInfo[] = [];
      const slotMask = new Uint8Array(baseEnvB.domain.length);
      let isValid = true;
      for (let index = 0; index < names.length; index++) {
        const name = names[index];
        const unitsKey = stringToUnits(name);
        const envSlot = findKeyPosition(baseEnvB, unitsKey);
        if (envSlot === -1) {
          isValid = false;
          break;
        }
        const baseBinding = baseEnvB.range[envSlot];
        if (!isRecordValue(baseBinding)) {
          isValid = false;
          break;
        }
        const valueSlot = getFieldIndex(baseBinding, TRUE_FIELD);
        if (valueSlot === -1) {
          isValid = false;
          break;
        }
        list.push({
          name,
          field: createField(name),
          unitsKey,
          envSlot,
          baseBinding,
          valueSlot,
        });
        slotMask[envSlot] = 1;
      }
      if (isValid) {
        bindings = list;
        bindingEnvSlotMask = slotMask;
        modelShape = createShape(names);
        modelFieldIndexes = names.map((name) => modelShape?.names.indexOf(name) ?? -1);
      }
    }
  }
  return {
    shapes,
    base,
    modelEnvId,
    baseEnv,
    baseEnvB,
    baseEnvBFieldIndex,
    baseEnvs,
    baseEnvsFieldIndex,
    baseObjs,
    baseObjsFieldIndex,
    baseEnvsHeldFieldIndex,
    baseObjsSize,
    baseObjsPages,
    baseObjsPagesFieldIndex,
    baseObjsSizeFieldIndex,
    baseEnvsSize,
    baseEnvsPages,
    baseEnvsPagesFieldIndex,
    envPageIndex: Math.floor((modelEnvId - 1) / PAGE_SIZE),
    envPageSlot: (modelEnvId - 1) % PAGE_SIZE,
    baseTimeNodes,
    baseRealm,
    objectProto,
    arrayProto,
    setProto,
    mapProto,
    isSetProtoPlain,
    isMapProtoPlain,
    undefinedVal,
    trueVal,
    falseVal,
    absentVal,
    emptyVal,
    hasSymmetric: symOrder.length > 0,
    maxSymLength,
    symOrder,
    symToUnits,
    unitsStrToSym,
    bindings,
    bindingEnvSlotMask,
    modelShape,
    modelFieldIndexes,
  };
};

interface ObjectBuilder {
  readonly baseState: FunctionValue;
  readonly meta: LoweredMeta;
  readonly objectProto: Value;
  readonly arrayProto: Value;
  readonly setProto: Value;
  readonly mapProto: Value;
  readonly isSetProtoPlain: boolean;
  readonly isMapProtoPlain: boolean;
  nextId: number;
  readonly added: Value[];
}

const createObjectBuilder = (
  state: FunctionValue,
  meta: LoweredMeta,
): ObjectBuilder | undefined => {
  const objs = getRecordField(state, FIELDS.objs);
  if (objs === undefined) return undefined;
  const size = getRecordField(objs, FIELDS.size);
  if (typeof size !== "number") return undefined;
  const isSameRealm = getRecordField(state, FIELDS.realm) === meta.baseRealm;
  if (isSameRealm) {
    return {
      baseState: state,
      meta,
      objectProto: meta.objectProto,
      arrayProto: meta.arrayProto,
      setProto: meta.setProto,
      mapProto: meta.mapProto,
      isSetProtoPlain: meta.isSetProtoPlain,
      isMapProtoPlain: meta.isMapProtoPlain,
      nextId: size,
      added: [],
    };
  }
  const intrinsics = getIntrinsicsFromState(state);
  if (intrinsics === undefined) return undefined;
  const shapes = meta.shapes;
  const objectProto = getIntrinsic(intrinsics, "ObjectPrototype", shapes);
  const arrayProto = getIntrinsic(intrinsics, "ArrayPrototype", shapes);
  const setProto = getIntrinsic(intrinsics, "SetPrototype", shapes);
  const mapProto = getIntrinsic(intrinsics, "MapPrototype", shapes);
  if (
    objectProto === undefined ||
    arrayProto === undefined ||
    setProto === undefined ||
    mapProto === undefined
  ) {
    return undefined;
  }
  return {
    baseState: state,
    meta,
    objectProto,
    arrayProto,
    setProto,
    mapProto,
    isSetProtoPlain: isPlainCtorProto(
      state,
      getIntrinsic(intrinsics, "Set", shapes),
      setProto,
      meta.absentVal,
      shapes,
    ),
    isMapProtoPlain: isPlainCtorProto(
      state,
      getIntrinsic(intrinsics, "Map", shapes),
      mapProto,
      meta.absentVal,
      shapes,
    ),
    nextId: size,
    added: [],
  };
};

const makeDataDesc = (
  meta: LoweredMeta,
  value: Value,
  isWritable: boolean,
  isEnumerable: boolean,
  isConfigurable: boolean,
) =>
  meta.shapes.dataDesc([
    value,
    isWritable ? meta.trueVal : meta.falseVal,
    meta.absentVal,
    meta.absentVal,
    isEnumerable ? meta.trueVal : meta.falseVal,
    isConfigurable ? meta.trueVal : meta.falseVal,
  ]);

const allocObject = (builder: ObjectBuilder, objectRecord: Value): Value => {
  builder.added.push(objectRecord);
  builder.nextId++;
  return builder.meta.shapes.objRef(["object", builder.nextId]);
};

const buildArrayObject = (builder: ObjectBuilder, elements: Value[]): Value => {
  const meta = builder.meta;
  const shapes = meta.shapes;
  const length = elements.length;
  const lengthDesc = makeDataDesc(
    meta,
    shapes.numVal(["number", shapes.intNum(["int", false, length, EMPTY_TUPLE, 0])]),
    true,
    false,
    false,
  );
  const namedBucket = createSortedFunction([shapes.lengthStringVal], [lengthDesc]);
  const bucketDomain: Value[] = [NAMED_BUCKET];
  const bucketRange: Value[] = [namedBucket];
  const numIndexBuckets = Math.ceil(length / 100);
  for (let bucketIdx = 0; bucketIdx < numIndexBuckets; bucketIdx++) {
    const start = bucketIdx * 100;
    const end = Math.min(start + 100, length);
    const pairs: [Value, Value][] = [];
    for (let elemIdx = start; elemIdx < end; elemIdx++) {
      const key = shapes.strVal(["string", stringToUnits(String(elemIdx))]);
      pairs.push([key, makeDataDesc(meta, elements[elemIdx], true, true, true)]);
    }
    bucketDomain.push(bucketIdx);
    bucketRange.push(createFunction(pairs));
  }
  const props = createSortedFunction(bucketDomain, bucketRange);
  return shapes.objectRec([
    builder.arrayProto,
    true,
    props,
    createTuple([shapes.lengthStringVal]),
    "array",
    shapes.noneSlots,
    EMPTY_TUPLE,
  ]);
};

const buildOrdinaryObject = (
  builder: ObjectBuilder,
  keyUnitsList: Value[],
  values: Value[],
): Value | undefined => {
  const meta = builder.meta;
  const shapes = meta.shapes;
  if (keyUnitsList.length === 0) {
    return shapes.objectRec([
      builder.objectProto,
      true,
      EMPTY_TUPLE,
      EMPTY_TUPLE,
      "ordinary",
      shapes.noneSlots,
      EMPTY_TUPLE,
    ]);
  }
  const namedKeys: Value[] = [];
  const buckets = new Map<number, [Value, Value][]>();
  for (let index = 0; index < keyUnitsList.length; index++) {
    const unitsVal = keyUnitsList[index];
    const bucket = getPropBucketForUnitsValue(unitsVal);
    if (bucket === undefined) return undefined;
    const strVal = shapes.strVal(["string", unitsVal]);
    if (bucket === NAMED_BUCKET) namedKeys.push(strVal);
    const desc = makeDataDesc(meta, values[index], true, true, true);
    const existing = buckets.get(bucket);
    if (existing === undefined) {
      buckets.set(bucket, [[strVal, desc]]);
    } else {
      let isReplaced = false;
      for (let pairIdx = 0; pairIdx < existing.length; pairIdx++) {
        if (valuesEqual(existing[pairIdx][0], strVal)) {
          existing[pairIdx][1] = desc;
          isReplaced = true;
          break;
        }
      }
      if (!isReplaced) existing.push([strVal, desc]);
    }
  }
  const bucketIds = [...buckets.keys()].sort((left, right) => left - right);
  const bucketDomain: Value[] = [];
  const bucketRange: Value[] = [];
  for (let index = 0; index < bucketIds.length; index++) {
    const bucketId = bucketIds[index];
    const entries = buckets.get(bucketId);
    if (entries === undefined) continue;
    bucketDomain.push(bucketId);
    bucketRange.push(createFunction(entries));
  }
  const props = createSortedFunction(bucketDomain, bucketRange);
  return shapes.objectRec([
    builder.objectProto,
    true,
    props,
    createTuple(namedKeys),
    "ordinary",
    shapes.noneSlots,
    EMPTY_TUPLE,
  ]);
};

const materializeValueInto = (builder: ObjectBuilder, value: Value): Value | undefined => {
  const type = getRecordField(value, FIELDS.type);
  if (typeof type !== "string") return value;
  const meta = builder.meta;
  const shapes = meta.shapes;
  switch (type) {
    case "lsymmetric": {
      const symVal = getRecordField(value, TRUE_FIELD);
      if (symVal === undefined) return undefined;
      const units = meta.symToUnits.get(symVal);
      if (units === undefined) return undefined;
      return shapes.strVal(["string", units]);
    }
    case "larray": {
      const elemsVal = getRecordField(value, FIELDS.elems);
      if (elemsVal === undefined) return undefined;
      const elems = getSequenceElements(elemsVal);
      if (elems === undefined) return undefined;
      const materialized: Value[] = [];
      materialized.length = elems.length;
      for (let index = 0; index < elems.length; index++) {
        const next = materializeValueInto(builder, elems[index]);
        if (next === undefined) return undefined;
        materialized[index] = next;
      }
      return allocObject(builder, buildArrayObject(builder, materialized));
    }
    case "lobject": {
      const keysVal = getRecordField(value, KEYS_FIELD);
      const valsVal = getRecordField(value, VALS_FIELD);
      if (keysVal === undefined || !isFunctionValue(valsVal)) return undefined;
      const keys = getSequenceElements(keysVal);
      if (keys === undefined) return undefined;
      const materialized: Value[] = [];
      materialized.length = keys.length;
      for (let index = 0; index < keys.length; index++) {
        const position = findKeyPosition(valsVal, keys[index]);
        if (position === -1) return undefined;
        const next = materializeValueInto(builder, valsVal.range[position]);
        if (next === undefined) return undefined;
        materialized[index] = next;
      }
      const objectRecord = buildOrdinaryObject(builder, keys, materialized);
      if (objectRecord === undefined) return undefined;
      return allocObject(builder, objectRecord);
    }
    case "lsymobject": {
      const valsVal = getRecordField(value, VALS_FIELD);
      if (!isFunctionValue(valsVal)) return undefined;
      const keyUnits: Value[] = [];
      const materialized: Value[] = [];
      for (let index = 0; index < meta.symOrder.length; index++) {
        const symVal = meta.symOrder[index];
        const position = findKeyPosition(valsVal, symVal);
        if (position === -1) continue;
        const units = meta.symToUnits.get(symVal);
        if (units === undefined) return undefined;
        const next = materializeValueInto(builder, valsVal.range[position]);
        if (next === undefined) return undefined;
        keyUnits.push(units);
        materialized.push(next);
      }
      if (keyUnits.length !== valsVal.domain.length) return undefined;
      const objectRecord = buildOrdinaryObject(builder, keyUnits, materialized);
      if (objectRecord === undefined) return undefined;
      return allocObject(builder, objectRecord);
    }
    case "lset": {
      if (!builder.isSetProtoPlain) return undefined;
      const elemsVal = getRecordField(value, FIELDS.elems);
      if (elemsVal === undefined) return undefined;
      const elems = getSequenceElements(elemsVal);
      if (elems === undefined) return undefined;
      const materialized: Value[] = [];
      materialized.length = elems.length;
      for (let index = 0; index < elems.length; index++) {
        const next = materializeValueInto(builder, elems[index]);
        if (next === undefined) return undefined;
        materialized[index] = next;
      }
      return allocObject(
        builder,
        shapes.objectRec([
          builder.setProto,
          true,
          EMPTY_TUPLE,
          EMPTY_TUPLE,
          "set",
          shapes.setSlots([createTuple(materialized)]),
          EMPTY_TUPLE,
        ]),
      );
    }
    case "lsymset": {
      if (!builder.isSetProtoPlain) return undefined;
      const elemsVal = getRecordField(value, FIELDS.elems);
      if (elemsVal === undefined) return undefined;
      const elemSet = toFiniteSet(elemsVal);
      const materialized: Value[] = [];
      for (let index = 0; index < meta.symOrder.length; index++) {
        const symVal = meta.symOrder[index];
        let isFound = false;
        for (let elemIdx = 0; elemIdx < elemSet.elements.length; elemIdx++) {
          if (valuesEqual(elemSet.elements[elemIdx], symVal)) {
            isFound = true;
            break;
          }
        }
        if (!isFound) continue;
        const units = meta.symToUnits.get(symVal);
        if (units === undefined) return undefined;
        materialized.push(shapes.strVal(["string", units]));
      }
      if (materialized.length !== elemSet.elements.length) return undefined;
      return allocObject(
        builder,
        shapes.objectRec([
          builder.setProto,
          true,
          EMPTY_TUPLE,
          EMPTY_TUPLE,
          "set",
          shapes.setSlots([createTuple(materialized)]),
          EMPTY_TUPLE,
        ]),
      );
    }
    case "lmap": {
      if (!builder.isMapProtoPlain) return undefined;
      const keysVal = getRecordField(value, KEYS_FIELD);
      const valsVal = getRecordField(value, VALS_FIELD);
      if (keysVal === undefined || valsVal === undefined) return undefined;
      const keys = getSequenceElements(keysVal);
      const vals = getSequenceElements(valsVal);
      if (keys === undefined || vals === undefined || keys.length !== vals.length) return undefined;
      const matKeys: Value[] = [];
      matKeys.length = keys.length;
      for (let index = 0; index < keys.length; index++) {
        const next = materializeValueInto(builder, keys[index]);
        if (next === undefined) return undefined;
        matKeys[index] = next;
      }
      const matVals: Value[] = [];
      matVals.length = vals.length;
      for (let index = 0; index < vals.length; index++) {
        const next = materializeValueInto(builder, vals[index]);
        if (next === undefined) return undefined;
        matVals[index] = next;
      }
      const entries: Value[] = [];
      entries.length = keys.length;
      for (let index = 0; index < keys.length; index++) {
        entries[index] = shapes.mapEntry([matKeys[index], matVals[index]]);
      }
      return allocObject(
        builder,
        shapes.objectRec([
          builder.mapProto,
          true,
          EMPTY_TUPLE,
          EMPTY_TUPLE,
          "map",
          shapes.mapSlots([createTuple(entries)]),
          EMPTY_TUPLE,
        ]),
      );
    }
    case "lsymmap": {
      if (!builder.isMapProtoPlain) return undefined;
      const valsVal = getRecordField(value, VALS_FIELD);
      if (!isFunctionValue(valsVal)) return undefined;
      const entries: Value[] = [];
      for (let index = 0; index < meta.symOrder.length; index++) {
        const symVal = meta.symOrder[index];
        const position = findKeyPosition(valsVal, symVal);
        if (position === -1) continue;
        const units = meta.symToUnits.get(symVal);
        if (units === undefined) return undefined;
        const next = materializeValueInto(builder, valsVal.range[position]);
        if (next === undefined) return undefined;
        entries.push(shapes.mapEntry([shapes.strVal(["string", units]), next]));
      }
      if (entries.length !== valsVal.domain.length) return undefined;
      return allocObject(
        builder,
        shapes.objectRec([
          builder.mapProto,
          true,
          EMPTY_TUPLE,
          EMPTY_TUPLE,
          "map",
          shapes.mapSlots([createTuple(entries)]),
          EMPTY_TUPLE,
        ]),
      );
    }
    default:
      return value;
  }
};

const appendObjectsToHeap = (
  objs: FunctionValue,
  sizeFieldIndex: number,
  pagesFieldIndex: number,
  existingSize: number,
  existingPages: Value[],
  added: Value[],
): FunctionValue => {
  const pages = existingPages.slice();
  let offset = 0;
  const remainder = existingSize % PAGE_SIZE;
  if (remainder > 0 && pages.length > 0) {
    const lastIdx = pages.length - 1;
    const lastPage = pages[lastIdx];
    const take = Math.min(PAGE_SIZE - remainder, added.length);
    const prevElements = isCanonicalPage(lastPage)
      ? Array.from({ length: remainder }, (_unused, index) => getPageRecord(lastPage, index))
      : (getSequenceElements(lastPage) ?? []);
    const nextElements = prevElements.slice();
    for (let index = 0; index < take; index++) nextElements.push(added[offset++]);
    pages[lastIdx] = createTuple(nextElements);
  }
  while (offset < added.length) {
    const take = Math.min(PAGE_SIZE, added.length - offset);
    const chunk: Value[] = [];
    chunk.length = take;
    for (let index = 0; index < take; index++) chunk[index] = added[offset++];
    pages.push(createTuple(chunk));
  }
  const objsRange = objs.range.slice();
  objsRange[sizeFieldIndex] = existingSize + added.length;
  objsRange[pagesFieldIndex] = createTuple(pages);
  return createChangedFunction(objs, objsRange);
};

const setHeapSlot = (
  heap: FunctionValue,
  pagesFieldIndex: number,
  existingPages: Value[],
  pageIndex: number,
  slotIndex: number,
  value: Value,
): FunctionValue => {
  const page = existingPages[pageIndex];
  const pageLen = getPageLength(page);
  const nextPageElements: Value[] = [];
  nextPageElements.length = pageLen;
  if (isCanonicalPage(page)) {
    for (let index = 0; index < pageLen; index++) {
      nextPageElements[index] = index === slotIndex ? value : getPageRecord(page, index);
    }
  } else {
    const elements = getSequenceElements(page) ?? [];
    for (let index = 0; index < pageLen; index++) {
      nextPageElements[index] = index === slotIndex ? value : elements[index];
    }
  }
  const nextPages = existingPages.slice();
  nextPages[pageIndex] = createTuple(nextPageElements);
  const heapRange = heap.range.slice();
  heapRange[pagesFieldIndex] = createTuple(nextPages);
  return createChangedFunction(heap, heapRange);
};

const isPlainDataDescriptor = (
  meta: LoweredMeta,
  desc: Value,
  isWritable: boolean,
  isEnumerable: boolean,
  isConfigurable: boolean,
): Value | undefined => {
  if (!isRecordValue(desc) || desc.domain.length !== 6) return undefined;
  const value = getRecordField(desc, TRUE_FIELD);
  if (value === undefined || value === meta.absentVal) return undefined;
  if (getRecordField(desc, FIELDS.get) !== meta.absentVal) return undefined;
  if (getRecordField(desc, FIELDS.set) !== meta.absentVal) return undefined;
  const expectedW = isWritable ? meta.trueVal : meta.falseVal;
  const expectedE = isEnumerable ? meta.trueVal : meta.falseVal;
  const expectedC = isConfigurable ? meta.trueVal : meta.falseVal;
  const wVal = getRecordField(desc, FIELDS.writable);
  const eVal = getRecordField(desc, FIELDS.enumerable);
  const cVal = getRecordField(desc, FIELDS.configurable);
  if (wVal !== expectedW && (wVal === undefined || !valuesEqual(wVal, expectedW))) return undefined;
  if (eVal !== expectedE && (eVal === undefined || !valuesEqual(eVal, expectedE))) return undefined;
  if (cVal !== expectedC && (cVal === undefined || !valuesEqual(cVal, expectedC))) return undefined;
  return value;
};

const isStandardObjectHeader = (
  object: FunctionValue,
  expectedProto: Value,
  shouldCheckNoneSlots: boolean,
): boolean => {
  if (object.domain.length !== 7) return false;
  if (getRecordField(object, RANDOM_KEYS_FIELD) !== undefined) return false;
  if (getRecordField(object, FIELDS.ext) !== true) return false;
  const proto = getRecordField(object, PROTO_FIELD);
  if (proto === undefined || (proto !== expectedProto && !valuesEqual(proto, expectedProto))) {
    return false;
  }
  const privs = getRecordField(object, PRIVS_FIELD);
  if (privs === undefined) return false;
  const privElements = getSequenceElements(privs);
  if (privElements === undefined || privElements.length !== 0) return false;
  if (shouldCheckNoneSlots) {
    const slots = getRecordField(object, SLOTS_FIELD);
    if (
      slots === undefined ||
      !isRecordValue(slots) ||
      slots.domain.length !== 1 ||
      getRecordField(slots, NONE_FIELD) !== true
    ) {
      return false;
    }
  }
  return true;
};

const hasNoNonEmptyProps = (props: Value): boolean => {
  if (!isFunctionValue(props)) return false;
  for (let index = 0; index < props.range.length; index++) {
    const bucket = props.range[index];
    if (!isFunctionValue(bucket)) return false;
    if (bucket.domain.length > 0) return false;
  }
  return true;
};

const lookupSymmetricString = (meta: LoweredMeta, strVal: Value): Value | undefined => {
  if (!meta.hasSymmetric) return undefined;
  if (getRecordField(strVal, FIELDS.type) !== "string") return undefined;
  const unitsVal = getRecordField(strVal, TRUE_FIELD);
  if (unitsVal === undefined) return undefined;
  if (unitsVal instanceof TextUnits) return meta.unitsStrToSym.get(unitsVal.text);
  const length = getUnitsLength(unitsVal);
  if (length === undefined || length > meta.maxSymLength) return undefined;
  const elements = getSequenceElements(unitsVal);
  if (elements === undefined) return undefined;
  const keyStr = unitsToKeyString(elements);
  return keyStr === undefined ? undefined : meta.unitsStrToSym.get(keyStr);
};

interface LowerContext {
  readonly state: FunctionValue;
  readonly objs: Value;
  readonly meta: LoweredMeta;
  readonly objectProto: Value;
  readonly arrayProto: Value;
  readonly setProto: Value;
  readonly mapProto: Value;
  readonly ids: number[] | undefined;
  seenIds: Set<number> | undefined;
}

const recordObjectId = (lowerCtx: LowerContext, objId: number): boolean => {
  if (lowerCtx.ids !== undefined) {
    lowerCtx.ids.push(objId);
    return true;
  }
  if (lowerCtx.seenIds === undefined) {
    lowerCtx.seenIds = new Set([objId]);
    return true;
  }
  if (lowerCtx.seenIds.has(objId)) return false;
  lowerCtx.seenIds.add(objId);
  return true;
};

const lowerValueFast = (lowerCtx: LowerContext, value: Value, depth: number): Value | undefined => {
  const host = getRecordField(value, FIELDS.host);
  if (host === "random" || host === "clock") return undefined;
  const type = getRecordField(value, FIELDS.type);
  if (typeof type !== "string") return undefined;
  const meta = lowerCtx.meta;
  const shapes = meta.shapes;
  if (type === "string") {
    const symbol = lookupSymmetricString(meta, value);
    return symbol === undefined ? value : shapes.lsym(["lsymmetric", symbol]);
  }
  if (type !== "object") return value;
  if (depth > MAX_LOWER_DEPTH) return undefined;
  const objId = getRecordField(value, FIELDS.id);
  if (typeof objId !== "number") return undefined;
  if (!recordObjectId(lowerCtx, objId)) return undefined;
  const object = getHeapRecord(lowerCtx.objs, objId);
  if (object === undefined || !isRecordValue(object)) return undefined;
  const objClass = getRecordField(object, FIELDS.class);
  if (typeof objClass !== "string") return undefined;

  if (objClass === "array") {
    if (!isStandardObjectHeader(object, lowerCtx.arrayProto, true)) return undefined;
    const keysVal = getRecordField(object, KEYS_FIELD);
    const propsVal = getRecordField(object, PROPS_FIELD);
    if (keysVal === undefined || !isFunctionValue(propsVal)) return undefined;
    const namedKeys = getSequenceElements(keysVal);
    if (namedKeys === undefined || namedKeys.length !== 1) return undefined;
    const lenKeyVal = namedKeys[0];
    if (
      getRecordField(lenKeyVal, FIELDS.type) !== "string" ||
      !isUnitsEqual(getRecordField(lenKeyVal, TRUE_FIELD) ?? EMPTY_TUPLE, LENGTH_KEY)
    ) {
      return undefined;
    }
    const namedPos = findKeyPosition(propsVal, NAMED_BUCKET);
    if (namedPos === -1) return undefined;
    const namedBucket = propsVal.range[namedPos];
    if (!isFunctionValue(namedBucket) || namedBucket.domain.length !== 1) return undefined;
    const bucketLenKey = namedBucket.domain[0];
    if (
      getRecordField(bucketLenKey, FIELDS.type) !== "string" ||
      !isUnitsEqual(getRecordField(bucketLenKey, TRUE_FIELD) ?? EMPTY_TUPLE, LENGTH_KEY)
    ) {
      return undefined;
    }
    const lenDesc = namedBucket.range[0];
    const lenVal = isPlainDataDescriptor(meta, lenDesc, true, false, false);
    if (lenVal === undefined || getRecordField(lenVal, FIELDS.type) !== "number") return undefined;
    const lenNum = getRecordField(lenVal, TRUE_FIELD);
    if (getRecordField(lenNum, FIELDS.k) !== "int") return undefined;
    const arrayLen = getRecordField(lenNum, FIELDS.i);
    if (typeof arrayLen !== "number" || arrayLen < 0 || arrayLen > MAX_ARRAY_LENGTH) {
      return undefined;
    }
    const rawElems: Value[] = [];
    rawElems.length = arrayLen;
    let foundCount = 0;
    const expectedBuckets = Math.ceil(arrayLen / 100);
    for (let bIdx = 0; bIdx < propsVal.domain.length; bIdx++) {
      const bucketId = propsVal.domain[bIdx];
      const bucket = propsVal.range[bIdx];
      if (!isFunctionValue(bucket)) return undefined;
      if (bucket.domain.length === 0) continue;
      if (bucketId === NAMED_BUCKET) continue;
      if (typeof bucketId !== "number" || bucketId < 0 || bucketId >= expectedBuckets) {
        return undefined;
      }
      for (let kIdx = 0; kIdx < bucket.domain.length; kIdx++) {
        const keyVal = bucket.domain[kIdx];
        if (getRecordField(keyVal, FIELDS.type) !== "string") return undefined;
        const keyUnitsVal = getRecordField(keyVal, TRUE_FIELD);
        if (keyUnitsVal === undefined) return undefined;
        const arrIndex = getArrayIndexFromUnitsValue(keyUnitsVal);
        if (arrIndex < 0 || arrIndex >= arrayLen) return undefined;
        if (Math.floor(arrIndex / 100) !== bucketId) return undefined;
        const elemVal = isPlainDataDescriptor(meta, bucket.range[kIdx], true, true, true);
        if (elemVal === undefined) return undefined;
        rawElems[arrIndex] = elemVal;
        foundCount++;
      }
    }
    if (foundCount !== arrayLen) return undefined;
    const loweredElems: Value[] = [];
    loweredElems.length = arrayLen;
    for (let index = 0; index < arrayLen; index++) {
      const lowered = lowerValueFast(lowerCtx, rawElems[index], depth + 1);
      if (lowered === undefined) return undefined;
      loweredElems[index] = lowered;
    }
    return shapes.larray(["larray", createTuple(loweredElems)]);
  }

  if (objClass === "ordinary") {
    if (!isStandardObjectHeader(object, lowerCtx.objectProto, true)) return undefined;
    const keysVal = getRecordField(object, KEYS_FIELD);
    const propsVal = getRecordField(object, PROPS_FIELD);
    if (keysVal === undefined || !isFunctionValue(propsVal)) return undefined;
    const namedOrder = getSequenceElements(keysVal);
    if (namedOrder === undefined) return undefined;
    const indexEntries: { idx: number; key: Value; units: Value; value: Value }[] = [];
    let namedBucket: FunctionValue | undefined;
    for (let bIdx = 0; bIdx < propsVal.domain.length; bIdx++) {
      const bucketId = propsVal.domain[bIdx];
      const bucket = propsVal.range[bIdx];
      if (!isFunctionValue(bucket)) return undefined;
      if (bucket.domain.length === 0) continue;
      if (bucketId === NAMED_BUCKET) {
        namedBucket = bucket;
        continue;
      }
      if (typeof bucketId !== "number" || bucketId < 0) return undefined;
      for (let kIdx = 0; kIdx < bucket.domain.length; kIdx++) {
        const keyVal = bucket.domain[kIdx];
        if (getRecordField(keyVal, FIELDS.type) !== "string") return undefined;
        const keyUnitsVal = getRecordField(keyVal, TRUE_FIELD);
        if (keyUnitsVal === undefined) return undefined;
        const arrIndex = getArrayIndexFromUnitsValue(keyUnitsVal);
        if (arrIndex < 0 || Math.floor(arrIndex / 100) !== bucketId) return undefined;
        const propVal = isPlainDataDescriptor(meta, bucket.range[kIdx], true, true, true);
        if (propVal === undefined) return undefined;
        indexEntries.push({ idx: arrIndex, key: keyVal, units: keyUnitsVal, value: propVal });
      }
    }
    indexEntries.sort((left, right) => left.idx - right.idx);
    const namedCount = namedBucket === undefined ? 0 : namedBucket.domain.length;
    if (namedOrder.length !== namedCount) return undefined;
    const orderedKeys: Value[] = [];
    const orderedKeyUnits: Value[] = [];
    const rawValues: Value[] = [];
    for (let index = 0; index < indexEntries.length; index++) {
      orderedKeys.push(indexEntries[index].key);
      orderedKeyUnits.push(indexEntries[index].units);
      rawValues.push(indexEntries[index].value);
    }
    if (namedBucket !== undefined) {
      let seenMask = 0;
      const seenSlots = namedCount > 32 ? new Uint8Array(namedCount) : undefined;
      for (let index = 0; index < namedOrder.length; index++) {
        const keyVal = namedOrder[index];
        if (getRecordField(keyVal, FIELDS.type) !== "string") return undefined;
        const keyUnitsVal = getRecordField(keyVal, TRUE_FIELD);
        if (keyUnitsVal === undefined) return undefined;
        const isArrayIndex = isArrayIndexUnitsValue(keyUnitsVal);
        if (isArrayIndex === undefined || isArrayIndex) return undefined;
        const position = findKeyPosition(namedBucket, keyVal);
        if (position === -1) return undefined;
        if (seenSlots !== undefined) {
          if (seenSlots[position] !== 0) return undefined;
          seenSlots[position] = 1;
        } else {
          const bit = 1 << position;
          if ((seenMask & bit) !== 0) return undefined;
          seenMask |= bit;
        }
        const propVal = isPlainDataDescriptor(meta, namedBucket.range[position], true, true, true);
        if (propVal === undefined) return undefined;
        orderedKeys.push(keyVal);
        orderedKeyUnits.push(keyUnitsVal);
        rawValues.push(propVal);
      }
    }
    const total = orderedKeys.length;
    const loweredVals: Value[] = [];
    loweredVals.length = total;
    for (let index = 0; index < total; index++) {
      const lowered = lowerValueFast(lowerCtx, rawValues[index], depth + 1);
      if (lowered === undefined) return undefined;
      loweredVals[index] = lowered;
    }
    if (meta.hasSymmetric && total > 0) {
      let symCount = 0;
      const symKeys: Value[] = [];
      for (let index = 0; index < total; index++) {
        const symbol = lookupSymmetricString(meta, orderedKeys[index]);
        if (symbol !== undefined) {
          symCount++;
          symKeys.push(symbol);
        }
      }
      if (symCount > 0) {
        if (symCount !== total) return undefined;
        const pairs: [Value, Value][] = [];
        for (let index = 0; index < total; index++)
          pairs.push([symKeys[index], loweredVals[index]]);
        return shapes.lsymObj(["lsymobject", createFunction(pairs)]);
      }
    }
    const valsFunc =
      total === 0
        ? EMPTY_TUPLE
        : createFunction(
            orderedKeyUnits.map((units, index): [Value, Value] => [units, loweredVals[index]]),
          );
    return shapes.lobj(["lobject", createTuple(orderedKeyUnits), valsFunc]);
  }

  if (objClass === "set") {
    if (!isStandardObjectHeader(object, lowerCtx.setProto, false)) return undefined;
    const keysVal = getRecordField(object, KEYS_FIELD);
    const propsVal = getRecordField(object, PROPS_FIELD);
    const slots = getRecordField(object, SLOTS_FIELD);
    if (
      keysVal === undefined ||
      propsVal === undefined ||
      !isRecordValue(slots) ||
      slots.domain.length !== 1
    ) {
      return undefined;
    }
    const keys = getSequenceElements(keysVal);
    if (keys === undefined || keys.length !== 0 || !hasNoNonEmptyProps(propsVal)) return undefined;
    const setDataVal = getRecordField(slots, SET_DATA_FIELD);
    if (setDataVal === undefined) return undefined;
    const setData = getSequenceElements(setDataVal);
    if (setData === undefined) return undefined;
    const active: Value[] = [];
    for (let index = 0; index < setData.length; index++) {
      const item = setData[index];
      if (item !== meta.emptyVal && !valuesEqual(item, meta.emptyVal)) active.push(item);
    }
    const loweredElems: Value[] = [];
    loweredElems.length = active.length;
    for (let index = 0; index < active.length; index++) {
      const lowered = lowerValueFast(lowerCtx, active[index], depth + 1);
      if (lowered === undefined) return undefined;
      loweredElems[index] = lowered;
    }
    if (meta.hasSymmetric && active.length > 0) {
      let symCount = 0;
      const symVals: Value[] = [];
      for (let index = 0; index < active.length; index++) {
        const symbol = lookupSymmetricString(meta, active[index]);
        if (symbol !== undefined) {
          symCount++;
          symVals.push(symbol);
        }
      }
      if (symCount > 0) {
        if (symCount !== active.length) return undefined;
        return shapes.lsymSet(["lsymset", createSet(symVals)]);
      }
    }
    return shapes.lset(["lset", createTuple(loweredElems)]);
  }

  if (objClass === "map") {
    if (!isStandardObjectHeader(object, lowerCtx.mapProto, false)) return undefined;
    const keysVal = getRecordField(object, KEYS_FIELD);
    const propsVal = getRecordField(object, PROPS_FIELD);
    const slots = getRecordField(object, SLOTS_FIELD);
    if (
      keysVal === undefined ||
      propsVal === undefined ||
      !isRecordValue(slots) ||
      slots.domain.length !== 1
    ) {
      return undefined;
    }
    const keys = getSequenceElements(keysVal);
    if (keys === undefined || keys.length !== 0 || !hasNoNonEmptyProps(propsVal)) return undefined;
    const mapDataVal = getRecordField(slots, MAP_DATA_FIELD);
    if (mapDataVal === undefined) return undefined;
    const mapData = getSequenceElements(mapDataVal);
    if (mapData === undefined) return undefined;
    const rawKeys: Value[] = [];
    const rawVals: Value[] = [];
    for (let index = 0; index < mapData.length; index++) {
      const entry = mapData[index];
      if (entry === meta.emptyVal || valuesEqual(entry, meta.emptyVal)) continue;
      const entryKey = getRecordField(entry, FIELDS.key);
      const entryVal = getRecordField(entry, TRUE_FIELD);
      if (entryKey === undefined || entryVal === undefined) return undefined;
      rawKeys.push(entryKey);
      rawVals.push(entryVal);
    }
    const loweredKeys: Value[] = [];
    loweredKeys.length = rawKeys.length;
    for (let index = 0; index < rawKeys.length; index++) {
      const lowered = lowerValueFast(lowerCtx, rawKeys[index], depth + 1);
      if (lowered === undefined) return undefined;
      loweredKeys[index] = lowered;
    }
    const loweredVals: Value[] = [];
    loweredVals.length = rawVals.length;
    for (let index = 0; index < rawVals.length; index++) {
      const lowered = lowerValueFast(lowerCtx, rawVals[index], depth + 1);
      if (lowered === undefined) return undefined;
      loweredVals[index] = lowered;
    }
    if (meta.hasSymmetric && rawKeys.length > 0) {
      let symCount = 0;
      const symKeys: Value[] = [];
      for (let index = 0; index < rawKeys.length; index++) {
        const symbol = lookupSymmetricString(meta, rawKeys[index]);
        if (symbol !== undefined) {
          symCount++;
          symKeys.push(symbol);
        }
      }
      if (symCount > 0) {
        if (symCount !== rawKeys.length) return undefined;
        const pairs: [Value, Value][] = [];
        for (let index = 0; index < rawKeys.length; index++) {
          pairs.push([symKeys[index], loweredVals[index]]);
        }
        return shapes.lsymMap(["lsymmap", createFunction(pairs)]);
      }
    }
    return shapes.lmap(["lmap", createTuple(loweredKeys), createTuple(loweredVals)]);
  }

  return undefined;
};

const createLowerContext = (
  state: FunctionValue,
  meta: LoweredMeta,
  shouldCollectIds: boolean,
): LowerContext | undefined => {
  const objs = getRecordField(state, FIELDS.objs);
  if (objs === undefined) return undefined;
  const isSameRealm = getRecordField(state, FIELDS.realm) === meta.baseRealm;
  if (isSameRealm) {
    return {
      state,
      objs,
      meta,
      objectProto: meta.objectProto,
      arrayProto: meta.arrayProto,
      setProto: meta.setProto,
      mapProto: meta.mapProto,
      ids: shouldCollectIds ? [] : undefined,
      seenIds: undefined,
    };
  }
  const intrinsics = getIntrinsicsFromState(state);
  if (intrinsics === undefined) return undefined;
  const shapes = meta.shapes;
  const objectProto = getIntrinsic(intrinsics, "ObjectPrototype", shapes);
  const arrayProto = getIntrinsic(intrinsics, "ArrayPrototype", shapes);
  const setProto = getIntrinsic(intrinsics, "SetPrototype", shapes);
  const mapProto = getIntrinsic(intrinsics, "MapPrototype", shapes);
  if (
    objectProto === undefined ||
    arrayProto === undefined ||
    setProto === undefined ||
    mapProto === undefined
  ) {
    return undefined;
  }
  return {
    state,
    objs,
    meta,
    objectProto,
    arrayProto,
    setProto,
    mapProto,
    ids: shouldCollectIds ? [] : undefined,
    seenIds: undefined,
  };
};

const isEnvKeptIgnoringLowered = (
  stateEnv: FunctionValue,
  meta: LoweredMeta,
  bindings: BindingInfo[],
  bindingSlots: Uint8Array,
): boolean => {
  const baseEnv = meta.baseEnv;
  if (stateEnv.domain.length !== baseEnv.domain.length) return false;
  for (let index = 0; index < baseEnv.domain.length; index++) {
    if (stateEnv.domain[index] !== baseEnv.domain[index]) return false;
    if (index === meta.baseEnvBFieldIndex) continue;
    const baseField = baseEnv.range[index];
    const stateField = stateEnv.range[index];
    if (baseField !== stateField && !valuesEqual(baseField, stateField)) return false;
  }
  const stateEnvB = stateEnv.range[meta.baseEnvBFieldIndex];
  if (!isFunctionValue(stateEnvB)) return false;
  const baseEnvB = meta.baseEnvB;
  if (stateEnvB.domain.length !== baseEnvB.domain.length) return false;
  const isSameDomain = stateEnvB.domain === baseEnvB.domain;
  for (let index = 0; index < baseEnvB.domain.length; index++) {
    if (!isSameDomain && !valuesEqual(stateEnvB.domain[index], baseEnvB.domain[index])) {
      return false;
    }
    if (bindingSlots[index] !== 0) continue;
    const baseBinding = baseEnvB.range[index];
    const stateBinding = stateEnvB.range[index];
    if (baseBinding !== stateBinding && !valuesEqual(baseBinding, stateBinding)) return false;
  }
  for (let index = 0; index < bindings.length; index++) {
    const info = bindings[index];
    const stateBinding = stateEnvB.range[info.envSlot];
    if (!isRecordValue(stateBinding)) return false;
    const baseBinding = info.baseBinding;
    if (stateBinding.domain.length !== baseBinding.domain.length) return false;
    const isSameBindingDomain = stateBinding.domain === baseBinding.domain;
    for (let fieldIdx = 0; fieldIdx < baseBinding.domain.length; fieldIdx++) {
      if (!isSameBindingDomain && stateBinding.domain[fieldIdx] !== baseBinding.domain[fieldIdx]) {
        return false;
      }
      if (fieldIdx === info.valueSlot) {
        const baseVal = baseBinding.range[fieldIdx];
        if (baseVal !== meta.undefinedVal && !valuesEqual(baseVal, meta.undefinedVal)) {
          return false;
        }
        continue;
      }
      const baseField = baseBinding.range[fieldIdx];
      const stateField = stateBinding.range[fieldIdx];
      if (baseField !== stateField && !valuesEqual(baseField, stateField)) return false;
    }
  }
  return true;
};

export interface LoweredEngine {
  materializeValue: (state: Value, value: Value, context: Context | undefined) => Value | undefined;
  lowerValue: (
    state: Value,
    value: Value,
    depth: Value,
    context: Context | undefined,
  ) => Value | undefined;
  modelState: (model: Value, context: Context | undefined) => Value | undefined;
  lowerModel: (state: Value, context: Context | undefined) => Value | undefined;
}

export const createLoweredEngine = (): LoweredEngine => {
  const metas = new WeakMap<Environment, LoweredMeta | null>();
  const getMeta = (context: Context | undefined): LoweredMeta | undefined => {
    if (context === undefined || context.environment.callStack !== undefined) return undefined;
    const environment = context.environment;
    const cached = metas.get(environment);
    if (cached !== undefined) return cached ?? undefined;
    if (
      !environment.definitions.has("ModelBase@ProgramCode") &&
      !environment.replacedDefinitions.has("ModelBase@ProgramCode")
    ) {
      metas.set(environment, null);
      return undefined;
    }
    if (getStartup(environment, "ModelBase@ProgramCode") === undefined) return undefined;
    const built = buildLoweredMeta(context);
    metas.set(environment, built);
    return built ?? undefined;
  };

  return {
    materializeValue: (state, value, context) => {
      if (!isRecordValue(state)) return undefined;
      const meta = getMeta(context);
      if (meta === undefined) return undefined;
      const builder = createObjectBuilder(state, meta);
      if (builder === undefined) return undefined;
      const materialized = materializeValueInto(builder, value);
      if (materialized === undefined) return undefined;
      if (builder.added.length === 0) return meta.shapes.stateVal([state, materialized]);
      const objsFieldIndex = getFieldIndex(state, FIELDS.objs);
      const envsHeldFieldIndex = getFieldIndex(state, FIELDS.envsHeld);
      const envs = getRecordField(state, FIELDS.envs);
      const envsSize = getRecordField(envs, FIELDS.size);
      if (objsFieldIndex === -1 || envsHeldFieldIndex === -1 || typeof envsSize !== "number") {
        return undefined;
      }
      const objs = state.range[objsFieldIndex];
      if (!isRecordValue(objs)) return undefined;
      const sizeFieldIndex = getFieldIndex(objs, FIELDS.size);
      const pagesFieldIndex = getFieldIndex(objs, FIELDS.pages);
      if (sizeFieldIndex === -1 || pagesFieldIndex === -1) return undefined;
      const existingSize = objs.range[sizeFieldIndex];
      const existingPages = getSequenceElements(objs.range[pagesFieldIndex]);
      if (typeof existingSize !== "number" || existingPages === undefined) return undefined;
      const nextObjs = appendObjectsToHeap(
        objs,
        sizeFieldIndex,
        pagesFieldIndex,
        existingSize,
        existingPages,
        builder.added,
      );
      const nextStateRange = state.range.slice();
      nextStateRange[objsFieldIndex] = nextObjs;
      nextStateRange[envsHeldFieldIndex] = envsSize;
      return meta.shapes.stateVal([createChangedFunction(state, nextStateRange), materialized]);
    },

    lowerValue: (state, value, depth, context) => {
      if (!isRecordValue(state) || typeof depth !== "number") return undefined;
      const meta = getMeta(context);
      if (meta === undefined) return undefined;
      const lowerCtx = createLowerContext(state, meta, true);
      if (lowerCtx === undefined) return undefined;
      const lowered = lowerValueFast(lowerCtx, value, depth);
      if (lowered === undefined) return undefined;
      const ids = lowerCtx.ids;
      return meta.shapes.valIds([
        lowered,
        ids === undefined || ids.length === 0 ? EMPTY_TUPLE : createTuple(ids),
      ]);
    },

    modelState: (model, context) => {
      if (!isRecordValue(model)) return undefined;
      const meta = getMeta(context);
      if (meta === undefined || meta.bindings === undefined) return undefined;
      const bindings = meta.bindings;
      const builder = createObjectBuilder(meta.base, meta);
      if (builder === undefined) return undefined;
      const nextBRange = meta.baseEnvB.range.slice();
      for (let index = 0; index < bindings.length; index++) {
        const info = bindings[index];
        const modelVal = getRecordField(model, info.field);
        if (modelVal === undefined) return undefined;
        const materialized = materializeValueInto(builder, modelVal);
        if (materialized === undefined) return undefined;
        const bindingRange = info.baseBinding.range.slice();
        bindingRange[info.valueSlot] = materialized;
        nextBRange[info.envSlot] = createChangedFunction(info.baseBinding, bindingRange);
      }
      const nextEnvB = createChangedFunction(meta.baseEnvB, nextBRange);
      const nextEnvRange = meta.baseEnv.range.slice();
      nextEnvRange[meta.baseEnvBFieldIndex] = nextEnvB;
      const nextEnv = createChangedFunction(meta.baseEnv, nextEnvRange);
      const nextEnvs = setHeapSlot(
        meta.baseEnvs,
        meta.baseEnvsPagesFieldIndex,
        meta.baseEnvsPages,
        meta.envPageIndex,
        meta.envPageSlot,
        nextEnv,
      );
      const nextStateRange = meta.base.range.slice();
      nextStateRange[meta.baseEnvsFieldIndex] = nextEnvs;
      if (builder.added.length > 0) {
        nextStateRange[meta.baseObjsFieldIndex] = appendObjectsToHeap(
          meta.baseObjs,
          meta.baseObjsSizeFieldIndex,
          meta.baseObjsPagesFieldIndex,
          meta.baseObjsSize,
          meta.baseObjsPages,
          builder.added,
        );
        nextStateRange[meta.baseEnvsHeldFieldIndex] = meta.baseEnvsSize;
      }
      return createChangedFunction(meta.base, nextStateRange);
    },

    lowerModel: (state, context) => {
      if (!isRecordValue(state)) return undefined;
      const meta = getMeta(context);
      if (
        meta === undefined ||
        meta.bindings === undefined ||
        meta.bindingEnvSlotMask === undefined ||
        meta.modelShape === undefined
      ) {
        return undefined;
      }
      const stateTime = getRecordField(state, TIME_FIELD);
      const stateTimeNodes = getRecordField(stateTime, NODES_FIELD);
      if (
        stateTimeNodes === undefined ||
        (stateTimeNodes !== meta.baseTimeNodes && !valuesEqual(stateTimeNodes, meta.baseTimeNodes))
      ) {
        return undefined;
      }
      const stateEnvs = getRecordField(state, FIELDS.envs);
      if (stateEnvs === undefined) return undefined;
      const stateEnv = getHeapRecord(stateEnvs, meta.modelEnvId);
      if (stateEnv === undefined || !isRecordValue(stateEnv)) return undefined;
      if (!isEnvKeptIgnoringLowered(stateEnv, meta, meta.bindings, meta.bindingEnvSlotMask)) {
        return undefined;
      }
      const heapsKept = checkBaseStateFieldsAndHeaps(meta.base, meta.modelEnvId, state);
      if (heapsKept !== true) return undefined;
      const stateEnvB = toFiniteFunction(stateEnv.range[meta.baseEnvBFieldIndex]);
      const lowerCtx = createLowerContext(state, meta, false);
      if (lowerCtx === undefined) return undefined;
      const bindings = meta.bindings;
      const values: Value[] = [];
      values.length = bindings.length;
      for (let index = 0; index < bindings.length; index++) {
        const info = bindings[index];
        const bindingRecord = stateEnvB.range[info.envSlot];
        const rawVal = getRecordField(bindingRecord, TRUE_FIELD);
        if (rawVal === undefined) return undefined;
        const lowered = lowerValueFast(lowerCtx, rawVal, 0);
        if (lowered === undefined) return undefined;
        values[index] = lowered;
      }
      return meta.modelShape(values);
    },
  };
};
