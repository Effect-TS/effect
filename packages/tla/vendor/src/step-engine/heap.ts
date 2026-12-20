import {
  applyFunction,
  CanonicalPage,
  combineFunctions,
  compareValues,
  createFunction,
  createSortedRecord,
  findKeyPosition,
  getFieldSlots,
  getRecordShape,
  getShape,
  getSequenceElements,
  hashInsertedEntry,
  insertSortedEntry,
  isElementOf,
  TextUnits,
  type FunctionValue,
  type Value,
} from "../values";
import { TlaStepEngineFallback } from "../errors";

export const createShape = (written: string[]) => {
  const order = written
    .map((_entry, index) => index)
    .sort((left, right) => compareValues(written[left], written[right]));
  const names = order.map((index) => written[index]);
  const shape = getRecordShape(names);
  const writtenKeys = names.some((name, index) => name !== written[index]) ? written : undefined;
  const length = order.length;
  const make =
    writtenKeys === undefined
      ? (values: Value[]) => createSortedRecord(names, values.slice(), shape)
      : (values: Value[]) => {
          const range: Value[] = [];
          range.length = length;
          for (let index = 0; index < length; index++) range[index] = values[order[index]];
          const record = createSortedRecord(names, range, shape);
          record.writtenKeys = writtenKeys;
          return record;
        };
  return Object.assign(make, { names, shape, writtenKeys });
};

export type Shape = ReturnType<typeof createShape>;

export const getBuiltNames = (names: string[], hasBindings: boolean) => {
  if (!hasBindings) return names;
  const built = names.slice();
  built.splice(names.indexOf("outer") + 1, 0, "b");
  return built;
};

export interface EnvironmentLayout {
  readonly names: string[];
  readonly builtShape: Shape;
}

export const createEnvironmentLayout = (names: string[]): EnvironmentLayout => ({
  names,
  builtShape: createShape(getBuiltNames(names, true)),
});

export const DECLARATIVE_KINDS = new Set(["declarative", "catch", "function", "module"]);

export const isFunctionValue = (value: Value | undefined): value is FunctionValue =>
  typeof value === "object" && value.kind === "Function";

export interface Field {
  readonly name: string;
  readonly slots: number[];
}

export const createField = (name: string): Field => ({ name, slots: getFieldSlots(name) });

export const FIELDS = {
  a: createField("a"),
  args: createField("args"),
  arrayLength: createField("arrayLength"),
  arrayLike: createField("arrayLike"),
  awaited: createField("awaited"),
  b: createField("b"),
  bare: createField("bare"),
  base: createField("base"),
  body: createField("body"),
  boundCompare: createField("boundCompare"),
  boundFormat: createField("boundFormat"),
  buffer: createField("buffer"),
  byteOffset: createField("byteOffset"),
  c: createField("c"),
  callable: createField("callable"),
  called: createField("called"),
  callers: createField("callers"),
  cap: createField("cap"),
  capability: createField("capability"),
  cell: createField("cell"),
  cells: createField("cells"),
  class: createField("class"),
  classCtor: createField("classCtor"),
  cleanupCallback: createField("cleanupCallback"),
  cm: createField("cm"),
  code: createField("code"),
  collection: createField("collection"),
  comb: createField("comb"),
  completion: createField("completion"),
  configurable: createField("configurable"),
  constant: createField("constant"),
  constructor: createField("constructor"),
  contextFrame: createField("contextFrame"),
  ctorKind: createField("ctorKind"),
  cs: createField("cs"),
  ctx: createField("ctx"),
  data: createField("data"),
  deadline: createField("deadline"),
  declRec: createField("declRec"),
  decorators: createField("decorators"),
  deferred: createField("deferred"),
  deferredNamespace: createField("deferredNamespace"),
  deletable: createField("deletable"),
  description: createField("description"),
  destroy: createField("destroy"),
  detached: createField("detached"),
  dir: createField("dir"),
  disposables: createField("disposables"),
  done: createField("done"),
  e: createField("e"),
  elems: createField("elems"),
  enumerable: createField("enumerable"),
  env: createField("env"),
  environments: createField("environments"),
  envs: createField("envs"),
  envsHeld: createField("envsHeld"),
  error: createField("error"),
  exitCode: createField("exitCode"),
  exponentBits: createField("exponentBits"),
  exportName: createField("exportName"),
  exports: createField("exports"),
  ext: createField("ext"),
  extra: createField("extra"),
  f: createField("f"),
  fields: createField("fields"),
  file: createField("file"),
  flags: createField("flags"),
  fn: createField("fn"),
  foldedSingles: createField("foldedSingles"),
  forced: createField("forced"),
  form: createField("form"),
  frame: createField("frame"),
  frames: createField("frames"),
  fulfillReactions: createField("fulfillReactions"),
  gen: createField("gen"),
  generator: createField("generator"),
  get: createField("get"),
  globalEnv: createField("globalEnv"),
  groups: createField("groups"),
  handler: createField("handler"),
  has: createField("has"),
  home: createField("home"),
  host: createField("host"),
  hostHandler: createField("hostHandler"),
  hostImport: createField("hostImport"),
  hostName: createField("hostName"),
  i: createField("i"),
  ic: createField("ic"),
  id: createField("id"),
  immutable: createField("immutable"),
  imports: createField("imports"),
  in: createField("in"),
  index: createField("index"),
  init: createField("init"),
  initializers: createField("initializers"),
  inner: createField("inner"),
  input: createField("input"),
  intrinsics: createField("intrinsics"),
  invert: createField("invert"),
  isConst: createField("isConst"),
  isHandled: createField("isHandled"),
  it: createField("it"),
  items: createField("items"),
  iterable: createField("iterable"),
  iterated: createField("iterated"),
  iterationKind: createField("iterationKind"),
  iterator: createField("iterator"),
  jobs: createField("jobs"),
  k: createField("k"),
  key: createField("key"),
  keys: createField("keys"),
  kind: createField("kind"),
  labels: createField("labels"),
  legacy: createField("legacy"),
  length: createField("length"),
  left: createField("left"),
  lets: createField("lets"),
  lex: createField("lex"),
  list: createField("list"),
  loaded: createField("loaded"),
  localExports: createField("localExports"),
  localName: createField("localName"),
  m: createField("m"),
  mapData: createField("mapData"),
  mag: createField("mag"),
  mapped: createField("mapped"),
  mapper: createField("mapper"),
  meta: createField("meta"),
  method: createField("method"),
  mode: createField("mode"),
  module: createField("module"),
  moduleSource: createField("moduleSource"),
  modules: createField("modules"),
  mutable: createField("mutable"),
  n: createField("n"),
  name: createField("name"),
  names: createField("names"),
  namespace: createField("namespace"),
  neg: createField("neg"),
  newTarget: createField("newTarget"),
  next: createField("next"),
  node: createField("node"),
  nodes: createField("nodes"),
  obj: createField("obj"),
  object: createField("object"),
  objects: createField("objects"),
  objRec: createField("objRec"),
  objs: createField("objs"),
  onFinally: createField("onFinally"),
  onFulfilled: createField("onFulfilled"),
  onRejected: createField("onRejected"),
  out: createField("out"),
  outer: createField("outer"),
  owner: createField("owner"),
  p: createField("p"),
  pages: createField("pages"),
  parts: createField("parts"),
  precision: createField("precision"),
  priv: createField("priv"),
  privateCount: createField("privateCount"),
  privateMethods: createField("privateMethods"),
  privs: createField("privs"),
  promise: createField("promise"),
  props: createField("props"),
  proto: createField("proto"),
  queue: createField("queue"),
  r: createField("r"),
  randomKeys: createField("randomKeys"),
  realm: createField("realm"),
  realmId: createField("realmId"),
  realms: createField("realms"),
  reject: createField("reject"),
  rejectReactions: createField("rejectReactions"),
  remaining: createField("remaining"),
  required: createField("required"),
  resolve: createField("resolve"),
  result: createField("result"),
  right: createField("right"),
  run: createField("run"),
  s: createField("s"),
  segmenter: createField("segmenter"),
  set: createField("set"),
  setData: createField("setData"),
  size: createField("size"),
  slot: createField("slot"),
  slots: createField("slots"),
  source: createField("source"),
  sourceText: createField("sourceText"),
  stackGet: createField("stackGet"),
  stackSet: createField("stackSet"),
  state: createField("state"),
  step: createField("step"),
  storage: createField("storage"),
  strict: createField("strict"),
  symbol: createField("symbol"),
  sync: createField("sync"),
  symbolRegistry: createField("symbolRegistry"),
  syms: createField("syms"),
  taken: createField("taken"),
  target: createField("target"),
  task: createField("task"),
  tasks: createField("tasks"),
  templates: createField("templates"),
  text: createField("text"),
  this: createField("this"),
  thisArg: createField("thisArg"),
  thisMode: createField("thisMode"),
  time: createField("time"),
  type: createField("type"),
  units: createField("units"),
  v: createField("v"),
  vals: createField("vals"),
  value: createField("value"),
  values: createField("values"),
  visited: createField("visited"),
  visitedKeys: createField("visitedKeys"),
  var: createField("var"),
  vi: createField("vi"),
  waiters: createField("waiters"),
  weakMapData: createField("weakMapData"),
  weakRefTarget: createField("weakRefTarget"),
  weakSetData: createField("weakSetData"),
  withEnv: createField("withEnv"),
  writable: createField("writable"),
  writeMark: createField("writeMark"),
  written: createField("written"),
};

export const getField = (record: Value | undefined, field: Field): Value | undefined => {
  if (typeof record !== "object") return undefined;
  if (record.kind === "LazyFunction" && !record.isApplicationObserved) {
    return isElementOf(field.name, record.domain) ? applyFunction(record, field.name) : undefined;
  }
  if (record.kind !== "Function") return undefined;
  let shape = record.shape;
  if (shape > 0) {
    const slot = field.slots[shape];
    return slot >= 0 ? record.range[slot] : undefined;
  }
  if (record.functionClass === "tuple") return undefined;
  if (record.functionClass === "record") {
    shape = getShape(record);
    if (shape > 0) {
      const slot = field.slots[shape];
      return slot >= 0 ? record.range[slot] : undefined;
    }
  }
  const domain = record.domain;
  for (let index = 0; index < domain.length; index++) {
    if (domain[index] === field.name) return record.range[index];
  }
  return undefined;
};

export const getFieldOf = (record: Value | undefined, field: Field): Value => {
  const value = getField(record, field);
  if (value === undefined) throw new TlaStepEngineFallback(`a record without ${field.name}`);
  return value;
};

export const getList = (value: Value): Value[] => {
  const elements = isFunctionValue(value) ? getSequenceElements(value) : undefined;
  if (elements === undefined) throw new TlaStepEngineFallback("a list that isn't a tuple");
  return elements;
};

export const getNumber = (value: unknown): number => {
  if (typeof value !== "number") throw new TlaStepEngineFallback("a number that isn't an integer");
  return value;
};

export const getString = (value: unknown): string => {
  if (typeof value !== "string") throw new TlaStepEngineFallback("a string that isn't one");
  return value;
};

export const getFunction = (value: Value | undefined): FunctionValue => {
  if (!isFunctionValue(value)) throw new TlaStepEngineFallback("a lazy function");
  return value;
};

export const lookup = (value: Value, key: Value): Value | undefined => {
  if (typeof value === "object" && value.kind === "LazyFunction" && !value.isApplicationObserved) {
    return isElementOf(key, value.domain) ? applyFunction(value, key) : undefined;
  }
  if (!isFunctionValue(value)) throw new TlaStepEngineFallback("a lazy function");
  if (value.domain.length === 0) return undefined;
  const position = findKeyPosition(value, key);
  return position === -1 ? undefined : value.range[position];
};

const isFlatRecord = (record: FunctionValue) => {
  if (record.writtenKeys !== undefined) return false;
  for (let index = 0; index < record.domain.length; index++) {
    const field = record.range[index];
    if (
      typeof record.domain[index] !== "string" ||
      (typeof field !== "number" && typeof field !== "string")
    ) {
      return false;
    }
  }
  return true;
};

const compareFlatRecords = (left: Value, right: Value) => {
  if (left === right) {
    return isFunctionValue(left) && isFlatRecord(left) ? compareValues(left, right) : undefined;
  }
  if (
    !isFunctionValue(left) ||
    !isFunctionValue(right) ||
    left.writtenKeys !== undefined ||
    right.writtenKeys !== undefined ||
    left.costModel !== undefined ||
    right.costModel !== undefined ||
    left.domain.length !== right.domain.length ||
    (left.domain !== right.domain && !(getShape(left) > 0 && getShape(left) === getShape(right)))
  ) {
    return undefined;
  }
  const leftRange = left.range;
  const rightRange = right.range;
  for (let index = 0; index < leftRange.length; index++) {
    const leftField = leftRange[index];
    const rightField = rightRange[index];
    if (typeof leftField === "number" && typeof rightField === "number") {
      const difference = leftField - rightField;
      if (difference !== 0) return difference;
    } else if (leftField !== rightField || typeof leftField !== "string") {
      return undefined;
    }
  }
  return 0;
};

const hasFieldNames = (value: Value) =>
  isFunctionValue(value) &&
  value.domain.length > 0 &&
  typeof value.domain[value.domain.length - 1] === "string";

export const findRecordKey = (map: Value, key: Value) => {
  if (!isFunctionValue(map) || map instanceof CanonicalPage || !hasFieldNames(key)) {
    return undefined;
  }
  const domain = map.domain;
  if (domain.length === 0) return -1;
  if (typeof domain[0] !== "object" || (domain.length <= 8 && domain.includes(key))) {
    return undefined;
  }
  let low = 0;
  let high = domain.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const comparison = compareFlatRecords(domain[middle], key);
    if (comparison === undefined) return undefined;
    if (comparison === 0) return middle;
    if (comparison < 0) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
};

const findRecordInsertion = (map: FunctionValue, key: Value) => {
  const domain = map.domain;
  if (domain.length === 0) return 0;
  if (domain.length === 1) {
    const comparison = compareFlatRecords(key, domain[0]);
    return comparison === undefined || comparison === 0 ? undefined : comparison < 0 ? 0 : 1;
  }
  let low = 0;
  let high = domain.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const comparison = compareFlatRecords(domain[middle], key);
    if (comparison === undefined || comparison === 0) return undefined;
    if (comparison < 0) low = middle + 1;
    else high = middle;
  }
  return low;
};

export const insertRecordKey = (holder: Value, map: FunctionValue, key: Value, value: Value) => {
  const position = findRecordInsertion(map, key);
  const inserted =
    position === undefined ? undefined : insertSortedEntry(map, position, key, value);
  if (inserted === undefined) return combineFunctions(createFunction([[key, value]]), map);
  hashInsertedEntry(holder, map, inserted, key, value);
  return inserted;
};

const compareUnits = (units: Value, text: string) => {
  if (units instanceof TextUnits) {
    const unitText = units.text;
    const lenDiff = unitText.length - text.length;
    if (lenDiff !== 0) return lenDiff;
    return unitText === text ? 0 : unitText < text ? -1 : 1;
  }
  if (
    !isFunctionValue(units) ||
    units.functionClass !== "tuple" ||
    units.writtenKeys !== undefined
  ) {
    return undefined;
  }
  const elements = units.range;
  if (elements.length !== text.length) return elements.length - text.length;
  for (let index = 0; index < elements.length; index++) {
    const unit = elements[index];
    if (typeof unit !== "number") return undefined;
    const difference = unit - text.charCodeAt(index);
    if (difference !== 0) return difference;
  }
  return 0;
};

export const findUnitsPosition = (
  map: Value,
  text: string,
  typedShape: number,
  typeSlot = 0,
  valueSlot = 1,
) => {
  if (!isFunctionValue(map)) return Number.NaN;
  const domain = map.domain;
  let low = 0;
  let high = domain.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    let key = domain[middle];
    if (typedShape > 0) {
      if (
        !isFunctionValue(key) ||
        key.writtenKeys !== undefined ||
        (key.shape > 0 ? key.shape : getShape(key)) !== typedShape ||
        key.range[typeSlot] !== "string"
      ) {
        return Number.NaN;
      }
      key = key.range[valueSlot];
    }
    const comparison = compareUnits(key, text);
    if (comparison === undefined) return Number.NaN;
    if (comparison === 0) return middle;
    if (comparison < 0) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
};
